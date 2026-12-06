"""Exercise source-bound stock badges through the same local readers as the API."""
from datetime import datetime, timedelta

from app import core
from app.services import intraday_mainline as mainline, intraday_mainline_sources as sources
from app.services import intraday_service as intraday
from test_core_observation_manual import (
    B_STOCK, add_stock, call, manual_env, monitored, sample, set_clock, settings, ws,
)
from test_intraday_board_changes import A, B, C, D, frame, raw_row


def _save_capture(connection, value):
    raw = raw_row(value)
    day, slot = value['date'], value['slot']
    started = datetime.fromisoformat(value['collected_start_at'])
    finished = datetime.fromisoformat(value['collected_end_at']) + timedelta(seconds=1)
    window = next(item for item in intraday.slots_for_version(value['version']) if item['key'] == slot)
    job_id = intraday._enqueue(connection, f'board-test:{slot}', day, window, started)
    params = {'operation': 'intraday_snapshot', 'source_id': 'fuyao', 'date': day,
              'version': value['version'], 'slot': slot}
    connection.execute('''UPDATE job SET status='succeeded',finished_at_ms=?,parameters_json=?,parameters_hash=?
        WHERE job_id=?''', (int(finished.timestamp() * 1000), core.dumps(params), core.digest(params), job_id))
    connection.execute('''UPDATE market_intraday_capture SET snapshot_id=?,payload_json=?,content_sha256=?
        WHERE job_id=?''', (raw['snapshot_id'], raw['payload_json'], raw['content_sha256'], job_id))
    return sources.capture_record(connection, day, slot)


def _board_frame(day, slot, up, *, broken=()):
    value = frame(slot, up=up.keys(), broken=broken)
    for field in ('date', 'collected_start_at', 'collected_end_at'):
        value[field] = day + value[field][10:]
    for check in value['source_checks']:
        check['source_time'] = day + check['source_time'][10:]
    value['source_checks'].extend({'domain': domain, 'state': 'accepted', 'response_sha256': '1' * 64}
                                  for domain in ('calendar', 'stocks_page_1'))
    for row in value['board_pool_evidence']['limit_up']['items']:
        row['continue_day_cnt'] = up[row['instrument_id']]
    return value


def test_mainline_badges_use_each_stock_last_response_and_original_sha(ws):
    market, _ = ws
    day = market.days[71]
    with core.connect() as connection:
        points = {}
        for value in (_board_frame(day, '1000', {A: 1, C: None, D: 3}, broken=(D,)),
                      _board_frame(day, '1030', {A: 4, B: 2})):
            raw = _save_capture(connection, value)
            _, point, source = sources.capture_input(raw)
            points[point['slot']] = point
            content, checksum = mainline._pack({'point': point, 'source': source}, mainline.MAX_FRAME)
            connection.execute('INSERT INTO intraday_mainline_frame VALUES (?,?,?,?,?,?,?,?,?,?)', (
                mainline.VERSION, day, sources.SLOTS.index(point['slot']), point['slot'], point['snapshot_id'],
                raw['content_sha256'], point['available_at'], raw['finished_at_ms'], content, checksum))

        original, cutoff = points['1000'], points['1030']
        stocks = [{'instrument_id': code, 'last_at': point, 'change_pct': change}
                  for code, point, change in ((A, original, 10), (C, original, 10), (D, original, 10),
                                              (B, original, 10), (A, cutoff, 10), (B, cutoff, 9))]
        direction = {'representatives': stocks}
        mainline._attach_representative_boards(connection, [direction], cutoff)
        boards = [row.get('board') for row in direction['representatives']]
        assert boards == [{'state': 'sealed', 'count': 1}, {'state': 'sealed', 'count': None},
                          None, None, {'state': 'sealed', 'count': 4}, None]

        connection.execute("UPDATE market_intraday_capture SET payload_json=payload_json||' ' WHERE slot='1000'")
        direction = {'representatives': stocks}
        mainline._attach_representative_boards(connection, [direction], cutoff)
        assert len([row for row in direction['representatives'] if row.get('board')]) == 1


def test_core_hand_sample_requires_same_source_clock_and_quote(manual_env, monkeypatch):
    env, symbol = manual_env, B_STOCK
    add_stock(env, symbol, [], 0)
    settings(env, 0, sampling_enabled=True)
    sample(env, '10:00:05', monkeypatch, {symbol: 16.5})
    sample(env, '10:30:05', monkeypatch, {symbol: 16.5})
    set_clock(env, '10:31:00')
    with core.connect() as connection:
        first = _board_frame(env.day, '1000', {symbol: 1})
        later = _board_frame(env.day, '1030', {symbol: 4})
        for value in (first, later):
            quote = next(row for row in value['comparison_input']['stocks'] if row['instrument_id'] == symbol)
            quote.update(latest_price=16.5, prev_close=15)
        later['source_checks'][0]['source_time'] = f'{env.day}T10:30:06+08:00'
        _save_capture(connection, first)
        _save_capture(connection, later)

    view = call(env, 'GET', '/manual-session', params={'date': env.day})
    by_slot = {slot['slot']: slot for slot in view['slots']}
    assert by_slot['10:00']['items'][0]['intraday_board']['board_count'] == 1
    assert 'intraday_board' not in by_slot['10:30']['items'][0]
    assert 'quote_board' not in view['items'][0]
    assert view['items'][0]['intraday_board']['board_count'] == 4

    with core.connect() as connection:
        connection.execute("UPDATE market_intraday_capture SET payload_json=payload_json||' ' WHERE slot='1000'")
    view = call(env, 'GET', '/manual-session', params={'date': env.day})
    matched_slot = next(slot for slot in view['slots'] if slot['slot'] == '10:00')
    assert 'intraday_board' not in matched_slot['items'][0]
