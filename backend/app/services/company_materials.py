"""Bounded reads of the existing report and CNInfo receipts, without extending their TTL."""
from __future__ import annotations

from collections import defaultdict
from datetime import datetime
import json

from app.analytics.company_evidence import CHINA, Material, calendar_date
from app.core import digest
from app.services import close_sources, stock_notices, stock_tape_history, stock_tape_objects
from app.services.stock_tape_history import ERRORS


def _iso(stamp):
    return datetime.fromtimestamp(stamp / 1000, CHINA).isoformat(timespec='milliseconds')


def _income(symbol, item, row, as_of):
    # A Q4 amount from a quarterly filter is not proof of a full fiscal year.
    year = row.get('fiscal_year')
    if (type(year) is not int or not 1900 <= year <= 9999
            or row.get('period') != 'annual' or row.get('fiscal_period') not in ('FY', 'Q4')
            or row.get('report_period') != f'{year}-12-31' or item.get('report_period') != row['report_period']
            or row.get('currency') != 'CNY' or row.get('unit') != 'CNY；basic_eps为元/股'
            or row.get('source') != 'fuyao' or row.get('thscode') != symbol
            or row.get('period_end_ms') != datetime(year, 12, 31, tzinfo=CHINA).timestamp() * 1000):
        return None
    published = row.get('published_at_ms')
    if (type(published) not in (float, int) or not float(published).is_integer()
            or row.get('report_date_ms') != published or item.get('published_at_ms') != published
            or not row['period_end_ms'] <= published <= as_of):
        return None
    return {'year': year, 'profit': row.get('parent_holder_net_profit'), 'source': 'fuyao',
            'published_date': _iso(published)[:10], 'fetched_at': _iso(item['fetched_at_ms']),
            'basis': row['fiscal_period']}


def _research(db, symbols, day, now, until, result):
    # Seek one live report per symbol using research_by_instrument. Project
    # only verified v2 evidence, never raw supplier pages or technical charts.
    query = """
        WITH wanted(symbol) AS (VALUES """ + ','.join('(?)' for _ in symbols) + """)
        SELECT r.instrument_id,r.created_at_ms,r.data_cutoff,
               json_extract(r.report_json,'$.schema_version','$.instrument.instrument_id',
                 '$.created_at_ms','$.data_cutoff','$.research_as_of_ms','$.frozen_plan.instrument_id',
                 '$.frozen_plan.target_date','$.announcements.coverage','$.evidence') AS evidence
        FROM wanted w JOIN research_report r ON r.rowid=(
          SELECT rowid FROM research_report WHERE instrument_id=w.symbol AND created_at_ms<=?
             AND expires_at_ms>? AND data_cutoff<=? AND octet_length(report_json)<=8388608
          ORDER BY created_at_ms DESC,rowid DESC LIMIT 1)
    """
    for saved in db.execute(query, [*symbols, until, now, day]).fetchall():
        symbol = saved['instrument_id']
        try:
            version, identity, created, cutoff, as_of, target, target_day, coverage, items = json.loads(saved['evidence'])
            if (version != 2 or identity != symbol or target != symbol or created != saved['created_at_ms']
                    or not calendar_date(target_day) or not calendar_date(cutoff)
                    or cutoff != saved['data_cutoff'] or not cutoff <= target_day <= day
                    or type(as_of) is not int or not 0 < as_of <= created or not isinstance(items, list)):
                continue
            income, notices = [], []
            for item in items:
                if not isinstance(item, dict) or item.get('kind') not in ('financial_income', 'announcement'):
                    continue
                row, fetched = item.get('data'), item.get('fetched_at_ms')
                if (not isinstance(row, dict) or item.get('instrument_id') != symbol
                        or type(fetched) is not int or not as_of <= fetched <= created
                        or item.get('content_hash') != digest(row)):
                    continue
                if item['kind'] == 'financial_income' and item.get('source') == 'fuyao':
                    annual = _income(symbol, item, row, as_of)
                    if annual:
                        income.append(annual)
                elif (item['kind'] == 'announcement' and item.get('source') == 'cninfo'
                      and item.get('official_document') is True and row.get('official_document') is True
                      and row.get('instrument_id') == symbol and row.get('source') == 'cninfo'
                      and item.get('url') == row.get('url') and item.get('title') == row.get('title')
                      and type(row.get('published_at_ms')) is int
                      and item.get('published_at_ms') == row['published_at_ms'] <= fetched
                      and _iso(row['published_at_ms'])[:10] == row.get('published_date')):
                    notices.append(row)
            stamp = _iso(created)
            if income and len({r['basis'] for r in income}) == 1:
                result[symbol].append(Material('fuyao', stamp, annual=income))
            if isinstance(coverage, dict) and coverage.get('requested_end') == target_day:
                result[symbol].append(Material('research', stamp, notices=notices,
                    start=coverage.get('requested_start'), end=target_day,
                    complete=coverage.get('complete') is True and coverage.get('accepted_count') == len(notices)))
        except ERRORS:
            # Do not let one malformed or legacy report suppress other symbols.
            continue


def _archive(db, symbols, day, until, result):
    # Scan the stock_tape operation/time index once for the selected day.
    # A focus/chart job never contains manual disclosures.
    query = """
        WITH ranked AS (
          SELECT j.rowid AS receipt_id,json_extract(j.parameters_json,'$.instrument_id') AS symbol,
                 row_number() OVER (PARTITION BY json_extract(j.parameters_json,'$.instrument_id')
                                    ORDER BY j.created_at_ms DESC,j.rowid DESC) AS position
          FROM job j WHERE j.kind='source_check' AND json_extract(j.parameters_json,'$.operation')='stock_tape'
            AND j.created_at_ms BETWEEN ? AND ? AND j.finished_at_ms<=? AND j.target_date=?
            AND j.status IN ('partial','succeeded') AND json_extract(j.parameters_json,'$.scope') IN ('all','notices')
            AND json_extract(j.parameters_json,'$.instrument_id') IN (""" + ','.join('?' for _ in symbols) + """))
        SELECT r.symbol,j.job_id,j.status,j.phase,j.accepted_batches,j.error_summary,
               j.parameters_json,j.parameters_hash,j.target_date,
               (SELECT details_json FROM job_event e WHERE e.job_id=j.job_id AND e.stage=?
                ORDER BY seq DESC LIMIT 1) AS receipt
        FROM ranked r JOIN job j ON j.rowid=r.receipt_id WHERE r.position<=2 ORDER BY r.position
    """
    start = int(datetime.fromisoformat(day).replace(tzinfo=CHINA).timestamp() * 1000)
    jobs = defaultdict(list)
    for row in db.execute(query, [start, until, until, day, *symbols, stock_tape_history.VERSION]):
        jobs[row['symbol']].append(row)
    for symbol, rows in jobs.items():
        try:
            found, *_ = stock_tape_history.records(db, symbol, day, [day], ('notices',), jobs=rows)
            if found['notices']:
                view = stock_tape_history.merge(db, None, symbol, day, 'notices', found['notices'],
                                                None, None, stock_tape_objects.read_object)
                if view['available']:
                    result[symbol].append(_window('archive', view, view['fetched_at']))
        except ERRORS:
            continue


def _window(source, view, fetched):
    return Material(source, fetched, notices=view['items'], start=view['start'], end=view['end'],
                    complete=view['complete'])


def _recent(db, symbols, day, snapshot, until, result):
    # Both short-lived stores retain the original checked receipt. Reading
    # these proofs does not consult grants or invoke the on-open workflow.
    keys = [stock_notices._key(symbol, day) for symbol in symbols]
    query = """
        SELECT j.request_key,j.parameters_json,j.parameters_hash,
               (SELECT details_json FROM job_event e WHERE e.job_id=j.job_id AND e.stage=?
                ORDER BY seq DESC LIMIT 1) AS receipt
        FROM job j WHERE j.kind='source_check' AND j.target_date=? AND j.status IN ('partial','succeeded')
            AND j.finished_at_ms<=? AND j.request_key IN (""" + ','.join('?' for _ in keys) + ')'
    choices = {}
    for row in db.execute(query, [stock_notices.VERSION, day, until, *keys]).fetchall():
        try:
            params = json.loads(row['parameters_json'])
            symbol = params['instrument_id']
            if (symbol in symbols and row['request_key'] == stock_notices._key(symbol, day)
                    and digest(params) == row['parameters_hash']
                    and params == stock_notices._plan(symbol, day, snapshot, params)):
                choices[symbol] = (stock_notices.VERSION, json.loads(row['receipt']))
        except ERRORS:
            continue
    try:
        for params, batch in close_sources._accepted(db, day, 'evening', close_sources.NOTICES):
            if params.get('generation') != snapshot:
                continue
            for symbol in symbols:
                proof = batch.get('proofs', {}).get(symbol)
                if (symbol in params.get('symbols', []) and isinstance(proof, dict)
                        and type(proof.get('stored_ms')) is int and proof['stored_ms'] <= until
                        and proof['stored_ms'] > choices.get(symbol, ('', {}))[1].get('stored_ms', 0)):
                    choices[symbol] = (day + ':' + params['slot'], proof)
    except ERRORS:
        pass
    for symbol, (key, proof) in choices.items():
        try:
            body = stock_notices.cache.read('notices', symbol, key, proof)
            view = stock_notices._checked(body, symbol, day)
            result[symbol].append(_window('recent', view, _iso(proof['stored_ms'])))
        except ERRORS:
            continue


def verified_notice_symbols(db, symbols, day, snapshot, until):
    """Reuse the bounded official-only lookup before an optional evening fallback."""
    result = defaultdict(list)
    _archive(db, symbols, day, until, result)
    _recent(db, symbols, day, snapshot, until, result)
    return set(result)


def existing(db, symbols, day, snapshot, now, until, *, hosted):
    result = defaultdict(list)
    _research(db, symbols, day, now, until, result)
    _archive(db, symbols, day, until, result)
    if not hosted:
        _recent(db, symbols, day, snapshot, until, result)
    return result
