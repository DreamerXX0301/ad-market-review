"""Worker-only, bounded public requests with a single atomic publication."""
from __future__ import annotations

from collections import defaultdict
import json

import duckdb
import httpx

from app import core
from app.adapters import abnormal_public as public
from app.adapters.providers import ProviderError
from app.services import task_service as tasks
from app.services.stock_turnover import check_owner
from . import after_close, notice, retention, rolling
from .evidence import INVALID, leaderboard_events, sse_events
from .jobs import plan_for
from .store import load, publish, save, SOURCES, ROLLING, VERSION


def _events(source, days, missing, guard):
    if source == 'eastmoney_lhb':
        rows, hashes = public.leaderboard(missing, guard=guard)
        verified, events = leaderboard_events(rows)
    else:
        span = [day for day in days if missing[0] <= day <= missing[-1]]
        rows, hashes = public.disclosures(source, span, guard=guard)
        verified, events = sse_events(source, rows, span)
    return [day for day in verified if day in missing], {'events': events, 'response_sha256': hashes}


def _benchmark(market, symbol, days, guard):
    if market.instrument(symbol).get('kind') == 'index':
        try:
            levels = rolling.points(market.bars(symbol, days[-1]), days)
            return {'source': 'published', 'levels': levels}
        except INVALID:
            pass
    rows, sha = public.index_bars(symbol, days, guard=guard)
    return {'source': 'tencent', 'levels': rolling.points(rows, days), 'response_sha256': sha}


def execute(job):
    plan = json.loads(job['parameters_json'])
    day = job['target_date']
    if job['kind'] != 'source_check' or core.digest(plan) != job['parameters_hash']:
        raise ValueError('异动核对的冻结参数不一致')
    scheduled = after_close.GRANT in plan
    try:
        if scheduled:
            with core.connect() as db:
                after_close.guard(db, job, plan)
        market = core.get_market()
        expected = plan_for(market, day)
        if scheduled:
            # Never widen a short calendar or jump across a missing session.
            count = min(len(plan['days']), len(expected['days']))
            if (not count or expected['days'][-count:] != plan['days'][-count:]
                    or {**expected, 'days': plan['days'], after_close.GRANT: plan[after_close.GRANT]} != plan):
                raise after_close.Expired()
            expected['days'] = expected['days'][-count:]
        elif plan != expected:
            raise ValueError('异动核对的日期、行情代际或请求范围已变化')
        _collect(job, market, expected['days'], plan)
    except after_close.Expired:
        message = '本批已中断或时段、授权、日历、行情发生变化，停止核对，保留已核验结果'
        tasks.finish(job['job_id'], 'partial', message, message, lease_owner=job['lease_owner'])


def _collect(job, market, days, plan):
    snapshot, day = plan['snapshot_id'], job['target_date']
    window = days[-30:]
    updates = defaultdict(dict)
    errors = []

    def owned(db):
        if after_close.GRANT in plan:
            after_close.guard(db, job, plan)
        check_owner(db, job, snapshot)
        row = db.execute('SELECT lease_expires_at_ms FROM job WHERE job_id=?', (job['job_id'],)).fetchone()
        remaining = (row[0] or 0) - tasks.now_ms()
        if remaining <= 0:
            raise tasks.TaskCancelled()
        return remaining

    def guard():
        with core.connect() as db:
            db.execute('BEGIN IMMEDIATE')
            if owned(db) < 40_000:
                db.execute("UPDATE job SET lease_expires_at_ms=? WHERE job_id=?",
                           (tasks.now_ms() + 60_000, job['job_id']))

    def progress(percent, text):
        guard()
        tasks.progress(job['job_id'], 'abnormal_review', percent, text, lease_owner=job['lease_owner'])

    if after_close.GRANT in plan:
        with core.connect() as db:
            db.execute('BEGIN IMMEDIATE')
            owned(db)
            after_close.begin(db, job)
    else:
        guard()
    sources, saved_events, prior, _ = load(window, snapshot)
    for i, (source, label) in enumerate(SOURCES.items()):
        missing = [d for d in window if d not in sources[source]]
        if not missing:
            continue
        progress(5 + i * 17, '正在核对' + label + '交易公开信息')
        try:
            valid, data = _events(source, window, missing, guard)
            if valid:
                pointer = save(source, valid, data)
                saved_events.extend(event for event in data['events'] if event['trigger_date'] in valid)
                for d in valid:
                    updates[d][source] = pointer
                sources[source].extend(valid)
            if len(valid) < len(missing):
                errors.append(label + '部分交易日未返回记录')
        except (ProviderError, httpx.HTTPError, *INVALID):
            errors.append(label + '的交易公开信息暂不可核验')
    confirmed = {(e['instrument_id'], e['trigger_date'], e['rule']) for e in saved_events if e['source'] == 'cninfo'}
    pending = [e for e in saved_events if e['direction'] == 'unknown' and e['rule'] in ('bj_10', 'bj_30')
               and (e['instrument_id'], e['trigger_date'], e['rule']) not in confirmed]
    if pending and after_close.GRANT in plan:
        from app.services.stock_notices import _cooldown
        with core.connect() as db:
            cooling = _cooldown(db)
        if cooling:
            errors.append('巨潮公告来源冷却中，北交所方向待核')
            pending = []
    if len(pending) > notice.LIMIT:
        errors.append('北交所双向记录超过单次核对范围，其余方向待核')
    for i, event in enumerate(pending[:notice.LIMIT]):
        progress(48 + i, '正在核对北交所双向记录的同日公告')
        try:
            item = notice.confirm(event, guard)
            key = 'cninfo:' + item['instrument_id'] + ':' + item['rule']
            trigger = item['trigger_date']
            updates[trigger][key] = save(key, [trigger], item)
        except (ProviderError, httpx.HTTPError, *INVALID):
            errors.append(event['trigger_date'] + ' ' + event['code'] + ' 同日公告未核实，保留双向规则')
    # A shortened scheduled window cannot satisfy a later, longer manual calculation.
    if prior and len(prior.get('days', [])) < len(days):
        prior = None
    prior = prior or {}
    benchmarks = dict(prior.get('benchmarks', {}))
    if len(days) >= 11 and (not prior or set(benchmarks) != set(public.BENCHMARKS)):
        for i, (symbol, label) in enumerate(public.BENCHMARKS.items()):
            if symbol in benchmarks:
                continue
            progress(56 + i * 8, '正在核对' + label + '收盘序列')
            try:
                benchmarks[symbol] = _benchmark(market, symbol, days, guard)
            except (ProviderError, httpx.HTTPError, *INVALID):
                errors.append(label + '同期点位缺失或未通过核验')
        if benchmarks and benchmarks != prior.get('benchmarks'):
            progress(90, '正在按不复权原价核算10日和30日参考价')
            try:
                if not market.verify_condition_sources():
                    raise ValueError('主行情原价和公司行动缺少完整清单')
                measured = rolling.calculate(market, days, benchmarks)
                updates[day][ROLLING] = save(ROLLING, [day], {**measured, 'snapshot_id': snapshot, 'days': days})
            except (duckdb.Error, *INVALID):
                errors.append('原价、日历或公司行动不足，未发布新测算')
    if len(days) < 31:
        errors.append('交易日不足31天，未计算不完整窗口')
    guard()
    status = 'succeeded' if not errors else 'partial' if updates or prior or any(sources.values()) else 'failed'
    message = '，'.join(f'{label} {len(sources[key])}/{len(window)} 日' for key, label in SOURCES.items())
    if ROLLING in updates.get(day, {}) or prior:
        message += '。' + day + ' 收盘测算已留存'
    if errors:
        message += '。' + '。'.join(errors)

    def commit(db):
        owned(db)
        publish(db, updates)
        tasks.append_event(db, job['job_id'], VERSION, message, details={'gaps': errors})

    tasks.finish(job['job_id'], status, message, message if errors else None,
                 lease_owner=job['lease_owner'], on_finish=commit)
    if status == 'succeeded' and after_close.GRANT in plan:
        retention.after_success(job, plan)
