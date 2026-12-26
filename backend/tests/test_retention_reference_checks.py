"""No application inputs. Each case uses a fresh migrated synthetic business database."""
import json
import sqlite3

import pytest

from app import core
from app.services import auction_retention, noon_retention, retention_references as checks
from test_noon_retention import local
import test_noon_retention as noon
import test_auction_retention as auction


def fixture(mod):
    data = noon if mod is noon_retention else auction
    task = data.job('demo-increment')
    data.publication(task['job_id'])
    identifier, *rest = data.capture()
    return task, identifier, (rest[-1] if data is noon else None)


def add_rows(count):
    with core.connect() as c:
        c.execute('CREATE TABLE bounded_fixture (body TEXT)')
        c.executemany('INSERT INTO bounded_fixture VALUES(?)', [('harmless',)] * count)


@pytest.mark.parametrize('mod', [auction_retention, noon_retention])
@pytest.mark.parametrize('late',[False,True])
def test_an_external_commit_always_preserves_originals_and_ends_an_obsolete_scan(local,monkeypatch,mod,late):
    task, identifier, path = fixture(mod)
    add_rows(3000)
    writes = []
    calls = []
    def commit():
        with core.connect() as writer:
            writer.execute("INSERT INTO platform_setting VALUES('synthetic-heartbeat','{}',1)")
        writes.append(True)
    original = mod.reference_scan_rows
    def scanned(*args,**kwargs):
        for row in original(*args,**kwargs):
            if args[1]=='bounded_fixture':
                calls.append(True)
                if len(calls)==3 and not late:
                    commit()
            yield row
    monkeypatch.setattr(mod,'reference_scan_rows',scanned)
    probe = mod._protected
    def checked(c,rows,audit):
        assert c.in_transaction and audit.observer is not c
        assert [audit.observer.execute('PRAGMA '+key).fetchone()[0]
                for key in ['query_only','foreign_keys','recursive_triggers','busy_timeout']] == [1,1,1,10000]
        result = probe(c,rows,audit)
        if late:
            commit()
        return result
    monkeypatch.setattr(mod,'_protected',checked)
    report = mod.after_increment(task)
    assert writes == [True]
    assert (len(calls)==3000 if late else 3<=len(calls)<=3+checks.CHECK_ROWS)
    assert report['status']=='warning' and report['purged_snapshots']==0
    assert report['reference_check']['reason_code']=='external_commit' and '外部提交' in report['reason']
    assert report['reference_check']['scans']==1
    if path is not None:assert path.is_file()
    table = 'market_noon_snapshot' if path is not None else 'market_auction_snapshot'
    with core.connect() as c:
        assert c.execute('SELECT 1 FROM '+table+' WHERE snapshot_id=?',(identifier,)).fetchone()
        assert c.execute('SELECT status FROM job WHERE job_id=?',(task['job_id'],)).fetchone()[0]=='succeeded'
        event = c.execute('SELECT message,details_json FROM job_event WHERE job_id=? ORDER BY seq DESC',
                          (task['job_id'],)).fetchone()
        assert '外部提交' in event[0] and json.loads(event[1])['reference_check']==report['reference_check']
        assert identifier not in event[1]
    monkeypatch.setattr(mod,'_protected',probe)
    monkeypatch.setattr(mod,'reference_scan_rows',original)
    assert mod.after_increment(task)['purged_snapshots']==1


def test_auction_row_lower_bound_only_rejects_and_never_overrides_backup(local,monkeypatch):
    task, identifier, _ = fixture(auction_retention)
    with core.connect() as c:
        raw = c.execute("SELECT snapshot_id FROM published_head WHERE module='daily_raw'").fetchone()[0]
        c.executemany("INSERT INTO retention_pin VALUES(?,?,'manual',?,1,NULL)",
                      [(f'pin-{i}', raw, f'item-{i}') for i in range(41)])
    monkeypatch.setattr(auction_retention,'MAX_REFERENCE_ROWS',40)
    with monkeypatch.context() as probe:
        probe.setattr(auction_retention,'reference_scan_rows',lambda *a,**kw:pytest.fail('budget already exceeded'))
        report = auction_retention.after_increment(task)
    assert report['status']=='warning' and auction.exists(identifier)
    audit = report['reference_check']
    assert audit['reason_code']=='reference_row_limit' and audit['minimum_rows']==41
    assert audit['scanned_rows']==0
    with core.connect() as c:
        c.execute("INSERT INTO retention_pin VALUES('backup',?,'backup','test',1,NULL)",(raw,))
    assert auction_retention.after_increment(task)['protected_snapshots']==1
    assert auction.exists(identifier)


def test_byte_budget_remains_fail_closed(local,monkeypatch):
    task, identifier, _ = fixture(auction_retention)
    monkeypatch.setattr(auction_retention,'MAX_REFERENCE_BYTES',1)
    report = auction_retention.after_increment(task)
    assert report['reference_check']['reason_code']=='reference_byte_limit'
    assert auction.exists(identifier)


@pytest.mark.parametrize('target,body,blocked',[
    ('noon_internal','text noon_internal more',True), ('noon_internal','ordinary text',False),
    ('noon_internal',r'\u006eested',True), ('legacy-id','prefix legacy-id',True),
    ('legacy-id','a different target',False), ('noon_internal','prefix\x00noon_internal',True),
])
def test_noon_literal_filter_never_loses_nonstandard_or_escaped_identifiers(local,target,body,blocked):
    with core.connect() as connection:
        connection.execute("CREATE TABLE bounded_probe (value TEXT)")
        connection.execute('INSERT INTO bounded_probe VALUES(?)',(body,))
        snapshots=[dict(snapshot_id=target,job_id='synthetic',sources_json='[]')]
        assert (target in noon_retention._protected(connection,snapshots)[0]) is blocked


def test_observer_failure_does_not_authorize_removal(local,monkeypatch):
    task, identifier, path = fixture(noon_retention)
    def fault():
        raise sqlite3.OperationalError('synthetic failure')
    monkeypatch.setattr(checks,'connect',fault)
    report=noon_retention.after_increment(task)
    assert report['status']=='warning' and report['purged_snapshots']==0 and path.is_file()
    with core.connect() as c:
        assert c.execute("SELECT 1 FROM market_noon_snapshot WHERE snapshot_id=?",(identifier,)).fetchone()
