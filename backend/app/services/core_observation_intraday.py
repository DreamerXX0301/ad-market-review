"""SQLite projection shared by the core observation page and sole worker."""
import json

from app.core import digest
from app.services import core_observation_alert_rules as rules
from app.services import core_observation_sampling as sampling


def windows_at(c, day, observed):
    if day > observed.date().isoformat():
        return []
    if day < observed.date().isoformat():
        return rules.WINDOWS
    stamp = int(observed.timestamp() * 1000)
    slots = {row[0] for row in c.execute('''SELECT slot_key FROM core_observation_sample_batch
        WHERE trade_date=? AND status IN ('succeeded','partial') AND completed_at_ms<=?
        AND substr(slot_key,-1,1) IN ('4','9')''', (day, stamp))}
    return rules.closed_windows(observed.strftime('%H:%M'), slots)


def _samples(c, day, stamp, session, candidates, active, calendar_sha):
    by_symbol = {}
    rows = c.execute('''SELECT s.*,b.slot_key,b.scheduled_at_ms,b.completed_at_ms,j.parameters_json,j.parameters_hash
        FROM core_observation_sample_batch b JOIN core_observation_sample s USING(batch_id)
        JOIN job j USING(job_id) WHERE b.trade_date=? AND b.status IN ('succeeded','partial')
        AND b.scheduled_at_ms>=? AND b.completed_at_ms<=? ORDER BY b.slot_key DESC''',
        (day, session['published_at_ms'], stamp))
    contexts = {}
    parameters = {}
    for row in rows:
        symbol = row['instrument_id']
        if symbol not in candidates:
            continue
        if row['batch_id'] not in parameters:
            params = json.loads(row['parameters_json'])
            parameters[row['batch_id']] = params if digest(params) == row['parameters_hash'] else {}
        params = parameters[row['batch_id']]
        head = params.get('head') or {}
        state = json.loads(row['state_json'])
        if (params.get('operation') != sampling.OPERATION or params.get('version') != sampling.VERSION
                or params.get('date') != day
                or params.get('slot_key') != row['slot_key'] or state.get('valid') is not True
                or state.get('clock_quality') not in ('security_time', 'batch_time_only')
                or head.get('business_date') != session['basis_date']
                or head.get('market_snapshot_id') != session['market_snapshot_id']
                or head.get('primary_snapshot_id') != session['primary_snapshot_id']
                or calendar_sha and params.get('calendar_sha256') != calendar_sha
                or not params.get('source_signature')):
            continue
        if active and (params.get('config'), params.get('source_signature'), params.get('calendar_sha256'),
                       params.get('members')) != active:
            continue
        member = next((m for m in params.get('members', []) if m['instrument_id'] == symbol), None)
        if not member or any(member[field] != candidates[symbol].get(field) for field in ('candidate_id', 'revision')):
            continue
        quote = json.loads(row['quote_json'])
        if (quote.get('trade_date') != day or quote.get('instrument_id') != symbol
                or quote.get('price_basis') != 'none' or quote.get('source_id') != 'fuyao'):
            continue
        context = (params['source_signature'], params.get('plan_signature'),
                   params.get('calendar_sha256'), state.get('config_revision'))
        if contexts.setdefault(symbol, context) != context:
            continue
        by_symbol.setdefault(symbol, {})[row['slot_key']] = {
            **{key: row[key] for key in ('sample_id', 'batch_id', 'slot_key', 'scheduled_at_ms',
                                        'completed_at_ms', 'source_time_ms', 'received_at_ms', 'quote_time_ms')},
            'clock_quality': state['clock_quality'], 'source_id': quote['source_id'],
            'latest_price': quote['latest_price'], 'previous_close': quote.get('previous_close'),
            'source_sha256': quote.get('source_sha256'),
        }
    return by_symbol


def project(c, day, observed, session, members, *, windows=None, active=None, unavailable=None):
    windows = windows_at(c, day, observed) if windows is None else windows
    plan = json.loads(session['projection_json']) if session and members else {}
    candidates = {item['instrument_id']: item for item in plan.get('candidates', [])}
    sections = (plan.get('briefing') or {}).get('sections', {})
    judgments = {item['instrument_id']: item.get('primary_judgment') or {}
                 for item in [*sections.get('after_close', {}).get('items', []),
                              *(plan.get('briefing') or {}).get('retained_risks', [])]}
    known = {m['instrument_id']: candidates[m['instrument_id']] for m in members
             if m['instrument_id'] in candidates}
    calendar_sha = (plan.get('source') or {}).get('calendar_sha256')
    samples = _samples(c, day, int(observed.timestamp() * 1000), session, known, active, calendar_sha) if known else {}
    items = []
    for member in members:
        symbol = member['instrument_id']
        frozen = known.get(symbol, {})
        judgment = frozen.get('primary_judgment') or judgments.get(symbol, {})
        references = rules.daily_references(frozen, judgment, session['basis_date']) if frozen else {}
        state = rules.evaluate(windows, samples.get(symbol, {}), references,
                               frozen.get('intraday_5m_action_check') or {}, trade_date=day,
                               unavailable=unavailable or ('当日冻结计划待就绪' if not frozen else None))
        items.append({'candidate_id': member['candidate_id'], 'instrument_id': symbol, 'name': member['name'],
                      'primary_judgment': judgment.get('label'), **state})
    return {'version': rules.VERSION, 'date': day, 'basis_date': session['basis_date'] if session else None,
            'session_plan_id': session['snapshot_id'] if session else None,
            'latest_window_end': windows[-1][0] if windows else None, 'items': items}


def record_confirmation(c, day, projection, item, stamp, baseline, record):
    confirmation = item['confirmation']
    if item['state'] != 'triggered' or not confirmation:
        return
    first, second = confirmation['windows']
    if second['window_end'] != item['window_end'] or first['sample']['scheduled_at_ms'] < baseline:
        return
    source = second['sample']['source_id']
    kind = confirmation['kind']
    label = {'breakout': '站上关键位', 'prior_high': '站上前日高点', 'pullback': '站回保持位'}[kind]
    strength = 'security_time' if all(w['sample']['clock_quality'] == 'security_time'
                                     for w in (first, second)) else 'batch_time_only'
    event = {
        'type': 'core_5m_trigger', 'severity': 'watch',
        'title': f'{item["name"]} · 5分钟观察已触发',
        'detail': f'连续两个5分钟窗口{label} {confirmation["reference"]["price"]:.2f} 元',
        'evidence': {'version': rules.VERSION, 'basis_date': projection['basis_date'],
                     'session_plan_id': projection['session_plan_id'], 'source_id': source,
                     'source_label': '冻结日线关键位与5分钟窗口', 'evidence_strength': strength,
                     **confirmation},
        'dedupe_key': f'{day}:{item["instrument_id"]}:{source}:core_5m_trigger',
    }
    record(c, day, event, source_key=second['sample']['sample_id'], stamp=stamp, candidate=item)
