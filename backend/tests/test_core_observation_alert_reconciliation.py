"""Keep legacy ledger evidence readable while system status writes are retired."""
from app import core
from app.services import core_observation as domain
from app.services import core_observation_alerts as alerts
from test_core_observation_alerts import alert_env, freeze_close, read, tick
from test_core_observation_sampling import pilot, research
from test_intraday_monitor import monitored, set_clock, SYMBOL
from test_workspace import ws


def test_missing_assessment_holds_existing_focus_only_at_daily_close(alert_env):
    env = alert_env
    env.assessed_focus.add(SYMBOL)
    tick(env)
    env.assessed_focus.clear()
    domain.create_candidate(research(env.day, '002001.SZ'))
    tick(env, '17:00:00')
    freeze_close(env)
    assert tick(env)['events_created'] == 0
    with core.connect() as c:
        items = {p['instrument_id']: p for p in alerts._load(c, 'membership')['items'].values()}
    assert items[SYMBOL]['assessment_state'] == 'insufficient'
    assert items[SYMBOL]['priority_held'] and items[SYMBOL]['system_observation_priority'] == 'focus'
    assert items['002001.SZ']['system_observation_priority'] == 'retained'


def test_legacy_corrections_and_reads_stay_immutable_without_new_system_events(alert_env):
    env = alert_env
    tick(env)
    set_clock(env, '10:00:00')
    stamp = int(env.clock[0].timestamp() * 1000)
    with core.connect() as c:
        candidate = domain.pool_at(c, env.day)[0]
        old = {'type': 'core_downgraded', 'severity': 'risk', 'title': '旧名单记录',
               'detail': '旧记录详情', 'dedupe_key': 'synthetic-old'}
        alerts._record(c, env.day, old, candidate=candidate, source_key='fixture', stamp=stamp)
        identifier = c.execute('SELECT event_id FROM core_observation_alert_event').fetchone()[0]
        reconciled = {'type': 'membership_reconciled', 'severity': 'data', 'title': '旧版更正',
                      'detail': '旧更正详情', 'dedupe_key': 'synthetic-reconciled',
                      'evidence': {'supersedes_event_ids': [identifier]}}
        alerts._record(c, env.day, reconciled, source_key='fixture', stamp=stamp)
        alerts._save(c, 'membership', {'version': 'legacy', 'items': {}}, stamp)
        before = [tuple(row) for row in c.execute('SELECT * FROM core_observation_alert_event ORDER BY sequence')]
    alerts.mark_read({'event_ids': [identifier]})
    assert tick(env)['events_created'] == 0
    correction, original = read(env)['items']
    assert correction['type'] == 'membership_reconciled'
    assert original['superseded_by']['event_id'] == correction['event_id']
    assert original['read_at_ms'] and not original['unread']
    assert env.client.get('/api/v1/core-observation/alerts/summary').json()['unread_count'] == 0
    with core.connect() as c:
        assert [tuple(row) for row in c.execute('SELECT * FROM core_observation_alert_event ORDER BY sequence')] == before
