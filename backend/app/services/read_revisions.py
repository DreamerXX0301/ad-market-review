"""Small receipts for revalidating retained pages without reading their contents."""
from datetime import date, datetime
import json

from fastapi import HTTPException

from app.core import digest, published_dir
from . import sync_clock
from .sync_progress import lock_record


_ARCHIVES = {
    'close_frame': """SELECT version,source_id,content_sha256,recorded_at_ms
        FROM intraday_mainline_frame WHERE trade_date=:day AND slot='close'
        UNION ALL SELECT version,archive_version,content_sha256,0 FROM review_ledger_day WHERE trade_date=:day
        UNION ALL SELECT version,archive_version,content_sha256,1 FROM review_ledger_check WHERE next_date=:day
        ORDER BY 1,2,3,4""",
    'auction': '''SELECT s.snapshot_id,s.content_sha256,d.content_sha256 FROM market_auction_snapshot s
        LEFT JOIN market_auction_discovery d USING(trade_date) WHERE s.trade_date=:day''',
    'intraday': '''SELECT slot,snapshot_id,content_sha256,NULL,NULL FROM market_intraday_capture
        WHERE trade_date=:day AND snapshot_id IS NOT NULL
        UNION ALL SELECT slot,NULL,source_sha256,generated_at_ms,model_attempted FROM market_intraday_brief
        WHERE trade_date=:day ORDER BY 1,2''',
    'noon': '''SELECT s.snapshot_id,s.content_sha256,
        (SELECT max(revision) FROM market_noon_note WHERE snapshot_id=s.snapshot_id),
        (SELECT result_sha256 FROM market_noon_close_review WHERE trade_date=s.trade_date
         ORDER BY revision DESC LIMIT 1) FROM market_noon_snapshot s WHERE s.trade_date=:day''',
    'news': '''SELECT stage,status,captured_at,content_sha256 FROM market_news_snapshot
        WHERE trade_date=:day ORDER BY stage''',
    'node_topics': '''SELECT instrument_id,revision FROM market_node_topic_override
        WHERE trade_date=:day ORDER BY instrument_id''',
    # A change to the last edited session may affect the next session's display.
    # The ladder itself always requires the actual immediately preceding trading day.
    'prior_node_topics': '''SELECT trade_date,instrument_id,revision FROM market_node_topic_override
        WHERE trade_date=(SELECT max(trade_date) FROM market_node_topic_override WHERE trade_date<:day)
        ORDER BY instrument_id''',
}


def observation_day(value):
    if value is not None:
        try:
            parsed = date.fromisoformat(value)
            if parsed.isoformat() == value:
                return value
        except (TypeError, ValueError):
            pass
        raise HTTPException(422, '观察日期须为有效的 YYYY-MM-DD')
    return None


def _receipt(connection, query, parameters=()):
    rows = [tuple(row) for row in connection.execute(query, parameters)]
    return digest(rows) if rows else None


def _published_file_receipt(path, identifier):
    # These two publication heads are atomic pointers. The page reader still
    # checks the actual artifact and its SHA. Never expand the CAS here.
    try:
        with path.open('rb') as stream:
            encoded = stream.read(8193)
        if len(encoded) > 8192:
            return None
        head = json.loads(encoded)
        proof = (head.get(identifier), head.get('sha256')) if isinstance(head, dict) else ()
        return digest(proof) if proof and all(isinstance(value, str) and value for value in proof) else None
    except (OSError, ValueError):
        return None


def _historical_reference(connection, root):
    from .market_history import _artifact, _catalog_rows

    limit = 256
    rows = _catalog_rows(connection, limit + 1)
    if not rows or len(rows) > limit:
        return None
    signatures = {}
    for row in rows:
        key = (row['object_key'], row['lineage_json'], row['sha256'], row['byte_count'])
        if key not in signatures:
            artifact = _artifact(row, root)
            if artifact is None:
                return None
            signatures[key] = artifact[2]
    gc = _receipt(connection, '''SELECT g.snapshot_id,g.state,g.changed_at_ms
        FROM snapshot_gc g JOIN dataset_snapshot s USING(snapshot_id)
        WHERE s.module IN ('daily_raw','analysis_bars','topics','market_review')
        ORDER BY g.snapshot_id''')
    return digest(([tuple(row) for row in rows], list(signatures.values()), gc))


def _archive_controls(connection, day):
    from .auction_service import _dates as auction_dates
    from .noon_service import _dates as noon_dates

    # Reuse the metadata that the historical responses actually expose. The
    # snapshot bodies stay out of this receipt, including large intraday rows.
    settings = _receipt(connection, '''SELECT key,value_json,updated_at_ms FROM platform_setting
        WHERE key IN ('automatic-review-config-v1','intraday-automation-v1',
            'auction-discovery-automation-v1') ORDER BY key''')
    auction = _receipt(connection, 'SELECT revision FROM market_auction_automation')
    auction_run = _receipt(connection, '''SELECT state,updated_at_ms
        FROM market_auction_automation_run WHERE trade_date=?''', (day,))
    noon_background = _receipt(connection, '''SELECT s.trade_date,s.content_sha256,r.result_sha256
        FROM market_noon_snapshot s LEFT JOIN market_noon_close_review r ON r.snapshot_id=s.snapshot_id
        WHERE s.trade_date<=? ORDER BY s.trade_date,r.revision''', (day,))
    tasks = _receipt(connection, '''WITH captured(job_id) AS (
        SELECT job_id FROM market_auction_capture WHERE trade_date=:day
        UNION ALL SELECT job_id FROM market_noon_capture WHERE trade_date=:day
        UNION ALL SELECT job_id FROM market_intraday_capture WHERE trade_date=:day
    ) SELECT j.job_id,j.status,j.finished_at_ms,
        (SELECT max(seq) FROM job_event e WHERE e.job_id=j.job_id)
        FROM captured JOIN job j USING(job_id) ORDER BY j.job_id''', {'day': day})
    return digest((settings, auction, auction_run, auction_dates(connection), noon_dates(connection),
                   noon_background, tasks))


def _news_status(connection, now, archives):
    from . import news_events, news_scheduler

    # Keep the archive receipt null until a snapshot exists. Heartbeat times,
    # worker identifiers and task changes must not refresh the page every tick.
    state = news_events.current_status(connection, now)
    calendar = _receipt(connection, '''SELECT key,updated_at_ms FROM platform_setting
        WHERE key IN (?,?,?) ORDER BY key''', news_scheduler.TRADE_CALENDAR_KEYS)
    captured = any(archives[kind] for kind in ('auction', 'intraday', 'noon'))
    return digest((state, news_scheduler.capture_slot(now), calendar, captured))


def _current_windows(connection, day, now, news_status):
    from . import auction_service, intraday_service, noon_service

    def capture_receipt(capture_window):
        window = capture_window(day, now)
        # A response collected inside the window must not pass a proof taken
        # before it and reused after it, even if both outside states look alike.
        return digest((now < datetime.fromisoformat(window['start_at']), window))

    minute = now.strftime('%H:%M')
    started_slots = sum(slot['start'] <= minute for slot in intraday_service.SLOTS)
    return {
        'auction': capture_receipt(auction_service.capture_window),
        'noon': capture_receipt(noon_service.capture_window),
        'intraday': digest((started_slots, intraday_service.slot_for(day, now, creation=True),
                            intraday_service.planned_slots_for_day(connection, day, now=now))),
        'news': news_status,
    }


def read_revisions(connection, observation_date, *, historical=False):
    # The caller's read transaction keeps the lock and the publication heads in
    # the same SQLite snapshot, even when a worker is publishing concurrently.
    now = sync_clock.now_china()
    today = now.date().isoformat()
    lock = lock_record(connection)
    if lock and not lock.get('background'):
        return {'today': today, 'market': None, 'market_locked': True, 'dates': {}, 'domains': {}}

    published = connection.execute('SELECT business_date FROM business_clock WHERE singleton=1').fetchone()
    days = dict.fromkeys(day for day in (today, published[0] if published else None, observation_date) if day)
    market = _receipt(connection, '''SELECT module,scope_key,snapshot_id FROM published_head
        WHERE module IN ('daily_raw','calendar','security_identity','corporate_actions',
            'analysis_bars','indicators','topics','market_review') ORDER BY module,scope_key''')
    dates = {
        day: {kind: _receipt(connection, query, {'day': day})
              for kind, query in _ARCHIVES.items()}
        for day in days
    }
    dates[today]['news_status'] = _news_status(connection, now, dates[today])
    from .close_plan import EVENING, key
    from .close_sources import MONITOR, NOTICES
    from .notice_fallback import VERSION as FALLBACK
    for day, values in dates.items():
        keys = [key(day, 'evening', slot) for slot in EVENING]
        values['supplier_list'] = _receipt(connection, """SELECT j.job_id,e.seq,e.occurred_at_ms
            FROM job j JOIN job_event e USING(job_id) WHERE j.request_key IN (?,?,?)
            AND e.stage=? ORDER BY j.request_key DESC LIMIT 1""", (*keys, MONITOR))
        # A fully unavailable CNInfo batch may only have a fallback receipt.
        # Publish its revision once it becomes readable, not once per ticker.
        values['close_notices'] = _receipt(connection, """SELECT j.job_id,e.seq,e.occurred_at_ms
            FROM job j JOIN job_event e USING(job_id) WHERE j.request_key IN (?,?,?)
            AND (e.stage=? OR (e.stage=? AND j.status IN ('succeeded','partial')))
            ORDER BY j.request_key DESC,e.seq DESC LIMIT 1""", (*keys, NOTICES, FALLBACK))

    # The recent receipt list is capped at five across all kinds. Aggregate
    # compact job metadata independently, so a result cannot age out of its
    # own domain just because other jobs finished later.
    job_rows = [tuple(row) for row in connection.execute('''SELECT
        CASE WHEN kind='source_check' THEN CASE json_extract(parameters_json,'$.operation')
            WHEN 'sector_chart' THEN 'sector_charts' WHEN 'sector_charts' THEN 'sector_charts'
            WHEN 'strategy_batch' THEN 'selection' WHEN 'strategy_batch_tracking' THEN 'tracking_review'
            WHEN 'abnormal_review' THEN 'abnormal_review'
            ELSE 'source_check' END
            ELSE kind END AS domain_kind,status,count(*),max(finished_at_ms)
        FROM job GROUP BY domain_kind,status ORDER BY domain_kind,status''')]
    domains = {'tasks': digest(job_rows),
               'abnormal_review': digest([r for r in job_rows if r[0] == 'abnormal_review'])}
    for domain, kind in (('strategy', 'selection'), ('tracking', 'tracking_review'),
                         ('research', 'research'), ('backtest', 'backtest'),
                         ('sector_charts', 'sector_charts')):
        terminal = [row for row in job_rows if row[0] == kind
                    and row[1] in ('succeeded', 'partial', 'no_change', 'failed', 'cancelled')]
        domains[domain] = digest(terminal) if terminal else None
    root = published_dir()
    domains['supplement'] = _published_file_receipt(root / 'market-supplement' / 'head.json', 'snapshot_id')
    domains['dragon_tiger'] = _published_file_receipt(root / 'dragon-tiger' / 'head.json', 'record_ref')
    from .market_suspensions import suspension_revision
    suspension = suspension_revision()
    domains['suspensions'] = digest(suspension) if suspension else None
    domains['news_calendar'] = _receipt(connection, '''SELECT source,captured_at,content_sha256
        FROM market_news_calendar_archive ORDER BY rowid DESC LIMIT 1''')
    # Monotonic clocks and append-only receipt rowids keep notification reads
    # fresh without scanning each saved rule or loading chart/market data.
    domains['price_alerts'] = _receipt(connection, '''SELECT
        (SELECT revision FROM line_alert_rule_clock WHERE singleton=1),
        (SELECT revision FROM automatic_price_alert_clock WHERE singleton=1),
        (SELECT max(rowid) FROM line_alert_check),
        (SELECT max(rowid) FROM automatic_price_alert_check)''')
    result = {'today': today, 'market': market, 'market_locked': False, 'dates': dates, 'domains': domains}
    if historical and observation_date and observation_date <= today:
        domains['historical_reference'] = _historical_reference(connection, root.resolve())
        domains['archive_controls'] = _archive_controls(connection, observation_date)
        if observation_date == today:
            result['current_windows'] = _current_windows(connection, observation_date, now, dates[today]['news_status'])
    return result
