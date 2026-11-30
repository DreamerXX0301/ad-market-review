from app.analytics.zone_watch import project, tracking_notes


DAY = '2026-11-30'


def hit(field, result=True, basis='2026-11-27'):
    return {'field': field, 'result': result, 'period': 'D', 'observed_date': DAY,
            'evidence': {'zone': {'lower_price': 4.65, 'upper_price': 4.67572, 'end_date': basis},
                         'signal_open': 4.72, 'signal_high': 4.8, 'signal_low': 4.65,
                         'signal_close': 4.75, 'previous_close': 4.76}}


def candidate(code, volume_ratio, saved):
    return {'instrument_id': code, 'decision': 'matched',
            'checks': saved, 'metrics': {'volume_ratio': volume_ratio}}


def test_watch_uses_only_fully_matched_paths_and_orders_from_frozen_values():
    support = hit('horizontal_support_test')
    passes = {'result': True, 'checks': [
        {'result': False, 'checks': [hit('horizontal_resistance_rejection')]},
        {'result': True, 'checks': [support]},
        {'result': True, 'checks': [support]},
    ]}
    candidates = [candidate('000002.SZ', 0.8, passes), candidate('000001.SZ', 0.6, passes),
                  candidate('000003.SZ', 0.4, hit('horizontal_support_test', basis=DAY))]
    rejection, support_group, breakout = project(candidates, DAY)['branches']
    assert rejection['items'] == breakout['items'] == []
    assert [item['instrument_id'] for item in support_group['items']] == ['000001.SZ', '000002.SZ']
    assert [item['rank'] for item in support_group['items']] == [1, 2]
    assert '4.67572' in support_group['items'][0]['confirm']
    notes = tracking_notes('000001.SZ', passes, candidates[1]['metrics'], DAY)
    assert len(notes) == 1 and notes[0]['key'] == 'support'
    assert notes[0]['invalidate'] == support_group['items'][0]['invalidate']
