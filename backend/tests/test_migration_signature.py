"""Repeated connection guards still see every changed migration and atomic failure."""
from contextlib import contextmanager
import os
import shutil
import sqlite3

import pytest

from app.infrastructure import database


def test_signature_matches_the_original_glob_and_stats_each_file_once(tmp_path,monkeypatch):
    for name in ('10_ten.sql','01_first.sql','2.sql','17.SQL','123.sql.bak','_not.sql','.3.sql','王.sql'):
        (tmp_path/name).write_text(name)
    target = tmp_path/'target'
    target.write_text('old')
    (tmp_path/'4_link.sql').symlink_to(target)
    original = tuple((f.name,f.stat().st_mtime_ns,f.stat().st_size)
                     for f in sorted(tmp_path.glob('[0-9]*.sql')))
    monkeypatch.setattr(database, 'MIGRATIONS_DIR', tmp_path)
    count=[]
    scan = os.scandir
    class Item:
        def __init__(self, entry):
            self.name, self.entry = entry.name, entry
        def stat(self):
            count.append(self.name)
            return self.entry.stat()
    @contextmanager
    def observed(path):
        with scan(path) as entries:
            yield (Item(entry) for entry in entries)
    with monkeypatch.context() as mp:
        mp.setattr(os,'scandir',observed)
        assert database._migration_signature()==original
    assert sorted(count)==[s[0] for s in original]
    target.write_text('still must follow existing link')
    assert database._migration_signature()!=original
    target.unlink()
    with pytest.raises(FileNotFoundError):
        database._migration_signature()


@pytest.fixture
def tree(tmp_path,monkeypatch):
    monkeypatch.setenv('SHIXU_DATA_DIR',str(tmp_path/'local'))
    for key in ('SHIXU_SQLITE_PATH','SHIXU_PUBLISHED_DIR','SHIXU_RAW_DIR','SHIXU_WORK_DIR'):
        monkeypatch.delenv(key,raising=False)
    staging=tmp_path/'migrations'
    shutil.copytree(database.MIGRATIONS_DIR,staging)
    monkeypatch.setattr(database,'MIGRATIONS_DIR',staging)
    database.ensure_ready()
    return staging


@pytest.mark.parametrize('field',['mtime','size'])
def test_each_reused_phase_still_refuses_changed_checksum(tree,field):
    file=sorted(tree.glob('[0-9]*.sql'))[-1]
    stamp=file.stat()
    before=file.read_bytes()
    with database.round_connections() as phase:
        with phase() as c:
            first=c.execute('PRAGMA user_version').fetchone()[0]
        if field=='mtime':
            file.write_bytes((b'!' if before[:1]!=b'!' else b'?')+before[1:])
            os.utime(file,ns=(stamp.st_atime_ns,stamp.st_mtime_ns+2_000_000_000))
        else:
            file.write_bytes(before+b'\n')
            os.utime(file,ns=(stamp.st_atime_ns,stamp.st_mtime_ns))
        with pytest.raises(RuntimeError,match='校验和变化'):
            with phase():
                pytest.fail('guard did not reject the changed file')
        file.write_bytes(before)
        with phase() as c:
            assert c.execute('PRAGMA user_version').fetchone()[0]==first


def test_new_file_after_readiness_runs_atomically_and_a_failed_step_can_be_fixed(tree):
    f=tree/'700_fixture.sql'
    f.write_text('CREATE TABLE only_here (id INTEGER);\nSELECT * FROM missing_fixture;\n')
    with pytest.raises(sqlite3.OperationalError,match='missing_fixture'):
        database.ensure_ready()
    c=database._raw_connection(database.sqlite_path())
    try:
        assert not c.execute("SELECT 1 FROM sqlite_master WHERE name='only_here'").fetchone()
        assert not c.execute("SELECT 1 FROM _schema_migration WHERE name=?",(f.name,)).fetchone()
        assert c.execute('PRAGMA user_version').fetchone()[0]==database.SCHEMA_VERSION
    finally:
        c.close()
    f.write_text('CREATE TABLE only_here (id INTEGER);\n')
    for _ in range(2):
        with database.connect() as c:
            assert c.execute('PRAGMA user_version').fetchone()[0]==700
            assert c.execute('SELECT COUNT(*) FROM only_here').fetchone()[0]==0
            assert c.execute('SELECT sha256 FROM _schema_migration WHERE name=?',(f.name,)).fetchone()[0]==database.hash_file(f)
            assert [c.execute('PRAGMA '+k).fetchone()[0] for k in
                    ['foreign_keys','recursive_triggers','busy_timeout','synchronous']]==[1,1,10000,2]
