"""SQLite projection shared by the core observation page and sole worker."""
import json

from app.core import digest
from app.services import core_observation_alert_rules as rules
from app.services import core_observation_sampling as sampling
from app.services.core_observation_engine import candidate_primary_judgment


def replay_context(c, day, observed, session, version):
    """Read the newest accepted frozen roster and the plan available to that batch."""
    batches = c.execute('''SELECT b.slot_key,b.scheduled_at_ms,j.parameters_json,j.parameters_hash
        FROM core_observation_sample_batch b JOIN job j USING(job_id)
        WHERE b.trade_date=? AND b.status IN ('succeeded','partial') AND b.completed_at_ms<=?
        ORDER BY b.slot_key DESC,b.completed_at_ms DESC,b.batch_id DESC''',
        (day, int(observed.timestamp() * 1000)))
    for batch in batches:
        params = json.loads(batch['parameters_json'])
        members = params.get('members')
        if (params.get('operation') != sampling.OPERATION or params.get('version') != sampling.VERSION
                or params.get('date') != day or params.get('slot_key') != batch['slot_key']
                or not params.get('source_signature') or not members or digest(params) != batch['parameters_hash']):
            continue
        head = params.get('head') or {}
        plan = c.execute('''SELECT * FROM core_observation_session_plan WHERE session_date=? AND version=?
            AND basis_date=? AND market_snapshot_id=? AND primary_snapshot_id=? AND published_at_ms<=?
            ORDER BY published_at_ms DESC,snapshot_id DESC LIMIT 1''',
            (day, version, head.get('business_date'), head.get('market_snapshot_id'),
             head.get('primary_snapshot_id'), batch['scheduled_at_ms'])).fetchone()
        named_plan = plan or session
        candidates = json.loads(named_plan['projection_json']).get('candidates', []) if named_plan else []
        names = {item['instrument_id']: item.get('name') for item in candidates}
        return plan, [{**member, 'name': names.get(member['instrument_id']) or member['instrument_id']}
                      for member in members]
    return None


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


def _defense_evidence(state, windows, retained, previous_close):
    if (state['state'] != 'invalidated_today' or state['action_verification'] != 'company_action_coverage'
            or len(windows) < 2 or windows[-1][1][0] == '13:00'):
        return None
    defense = state['defense_level']['price']
    evidence = []
    for end, slots in windows[-2:]:
        observed = [retained[slot] for slot in slots if slot in retained]
        if (not observed or any(rules._price(row.get('previous_close')) is None
                                or rules._above(max(row['previous_close'], previous_close),
                                                min(row['previous_close'], previous_close)) for row in observed)
                or not rules._above(defense, observed[-1]['latest_price'])):
            return None
        evidence.append({'window_end': end, 'close_5m': observed[-1]['latest_price'], 'sample': observed[-1]})
    return evidence


def project(c, day, observed, session, members, *, windows=None, active=None, unavailable=None, replay=False,
            read_evidence=False):
    windows = windows_at(c, day, observed) if windows is None else windows
    plan = json.loads(session['projection_json']) if session and members else {}
    candidates = {item['instrument_id']: item for item in plan.get('candidates', [])}
    sections = (plan.get('briefing') or {}).get('sections', {})
    judgments = {item['instrument_id']: item.get('primary_judgment') or {}
                 for item in [*sections.get('after_close', {}).get('items', []),
                              *(plan.get('briefing') or {}).get('retained_risks', [])]}
    known = {symbol: candidates[symbol] for member in members
             if (symbol := member['instrument_id']) in candidates
             and all(member[field] == candidates[symbol].get(field) for field in ('candidate_id', 'revision'))}
    calendar_sha = (plan.get('source') or {}).get('calendar_sha256')
    samples = _samples(c, day, int(observed.timestamp() * 1000), session, known, active, calendar_sha) if known else {}
    items = []
    for member in members:
        symbol = member['instrument_id']
        frozen = known.get(symbol, {})
        judgment = {}
        if frozen:
            basis = session['basis_date']
            judgment = next((value for value in (frozen.get('primary_judgment'), judgments.get(symbol))
                             if value and value.get('basis_date') == basis), None)
            if judgment is None:
                judgment = candidate_primary_judgment(frozen, basis, day)
        references = rules.daily_references(frozen, judgment, session['basis_date']) if frozen else {}
        retained = samples.get(symbol, {})
        item_windows = windows
        if replay:
            # A recap stops at the last retained closed window. Internal gaps
            # still break consecutive-window confirmation.
            last_window = next((end for end, slots in reversed(windows)
                                if any(slot in retained for slot in slots)), None)
            item_windows = [(end, slots) for end, slots in windows if last_window and end <= last_window]
        reason = unavailable
        if not frozen:
            reason = reason or '当日冻结计划待就绪'
        elif replay and not retained:
            reason = reason or '该股没有可核验的留存采样'
        action_check = (frozen['intraday_5m_action_check'] or {}
                        if 'intraday_5m_action_check' in frozen else None)
        state = rules.evaluate(item_windows, retained, references, action_check, trade_date=day, unavailable=reason)
        if read_evidence:
            state['defense_evidence'] = _defense_evidence(state, item_windows, retained, references.get('basis_close'))
        items.append({'candidate_id': member['candidate_id'], 'instrument_id': symbol, 'name': member['name'],
                      'revision': member.get('revision'),
                      'primary_judgment': judgment.get('label'), **state})
    latest_window = (max((item['window_end'] for item in items if item['window_end']), default=None)
                     if replay else windows[-1][0] if windows else None)
    return {'version': rules.VERSION, 'date': day, 'basis_date': session['basis_date'] if session else None,
            'market_snapshot_id': session['market_snapshot_id'] if session else None,
            'primary_snapshot_id': session['primary_snapshot_id'] if session else None,
            'session_plan_id': session['snapshot_id'] if session else None,
            'latest_window_end': latest_window, 'replay': replay, 'items': items}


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
                     'action_verification': item['action_verification'],
                     **confirmation},
        'dedupe_key': f'{day}:{item["instrument_id"]}:{source}:core_5m_trigger',
    }
    record(c, day, event, source_key=second['sample']['sample_id'], stamp=stamp, candidate=item)
