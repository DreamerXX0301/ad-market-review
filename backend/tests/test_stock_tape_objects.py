"""Immutable stock evidence. Only the test directory receives these objects."""
import gzip
import hashlib

import pytest

from app.core import atomic_json, digest, dumps, published_dir
from app.services import stock_tape as tape, stock_view_cache as cache
from test_platform import isolated as isolated


def test_mixed_raw_and_gzip_archive_reuses_original_bytes_and_receipts(isolated):
    original = {'intraday': ['历史原件'] * 2000}
    key = digest(original)
    plain = published_dir() / tape.VERSION / (key + '.json')
    atomic_json(plain, original)
    prior = plain.read_bytes(), plain.stat().st_mtime_ns
    assert tape._store(original, 'first') == {'sha256': key}
    assert (plain.read_bytes(), plain.stat().st_mtime_ns) == prior
    assert not plain.with_suffix('.json.gz').exists()
    assert tape._read_object(key) == original

    body = {'trends': ['测试成交量与成交额'] * 2400}
    small = {'trade_date': '2026-10-21'}
    proof = tape._store(body, 'second')
    assert proof == {'sha256': digest(body)}
    compressed = tape._object_path(proof['sha256'])
    assert compressed.name == digest(body) + '.json.gz'
    packed = compressed.read_bytes()
    assert gzip.decompress(packed) == dumps(body).encode() + b'\n'
    assert len(packed) + 4096 <= len(gzip.decompress(packed))
    assert tape._read_object(proof['sha256']) == body
    assert tape._store(body, 'third') == proof
    assert compressed.read_bytes() == packed
    tiny = tape._store(small, 'fourth')
    short = tape._object_path(tiny['sha256'])
    assert short.suffix == '.json' and tape._read_object(tiny['sha256']) == small
    assert not list(plain.parent.glob('*.tmp'))
    usage = cache.usage()['tape']
    assert usage['count'] == 3 and usage['bytes'] == sum(p.stat().st_size for p in (short, plain, compressed))
    assert usage['allocated'] >= usage['bytes']
    cache.trim('history', through=cache.now_ms())
    assert cache.usage()['tape'] == usage


@pytest.mark.parametrize('issue', ['truncated', 'trailing', 'second-member', 'digest', 'oversized', 'newline'])
def test_corrupt_compressed_archive_fails_closed_and_is_not_replaced(isolated, issue):
    raw = {'rows': ['x' * 110] * 90}
    data = dumps(raw).encode()
    proof = tape._store(raw, 'original')
    key = hashlib.sha256(data).hexdigest()
    assert proof == {'sha256': key}
    path = tape._object_path(key)
    assert path.suffix == '.gz'
    encoded = path.read_bytes()
    if issue == 'truncated':
        damaged = encoded[:-4]
    elif issue == 'trailing':
        damaged = encoded + b'junk'
    elif issue == 'second-member':
        damaged = encoded + gzip.compress(b'{}')
    elif issue == 'digest':
        damaged = gzip.compress(b'{}\n')
    elif issue == 'newline':
        damaged = gzip.compress(data)
    else:
        damaged = gzip.compress(b'a' * (12 * 1024**2) + b'\n', compresslevel=1)
    path.write_bytes(damaged)
    with pytest.raises(ValueError, match='SHA|上限'):
        tape._read_object(key)
    replacement = tape._store(raw, 'explicit_repair')
    assert replacement['sha256'] == key and replacement['object_id'] != key
    assert tape._read_object(key, replacement['object_id']) == raw
    assert path.read_bytes() == damaged


def test_invalid_paths_and_oversize_never_create_a_receipt(isolated):
    data = {'notes': ['a' * 1024] * 12_288}
    with pytest.raises(ValueError, match='上限'):
        tape._store(data, 'oversized')
    assert cache.usage()['tape']['count'] == 0
    with pytest.raises(ValueError):
        tape._read_object('../elsewhere')
    key = digest({'not_a_file': True})
    root = published_dir() / tape.VERSION
    root.mkdir(parents=True, exist_ok=True)
    link = root / (key + '.json.gz')
    link.symlink_to(root / 'not-present')
    with pytest.raises(ValueError, match='符号链接'):
        tape._read_object(key)
    with pytest.raises(ValueError, match='符号链接'):
        tape._store({'not_a_file': True}, 'wrong-link')
    assert link.is_symlink() and not (root / 'not-present').exists()


def test_repair_of_plain_evidence_retains_its_damaged_file_and_reuses_repair(isolated):
    raw = {'note': '以前的手动留档' * 900}
    key = digest(raw)
    path = published_dir() / tape.VERSION / (key + '.json')
    atomic_json(path, {'changed': True})
    old = path.read_bytes()
    with pytest.raises(ValueError, match='SHA'):
        tape._read_object(key)
    proof = tape._store(raw, 'repair')
    assert path.read_bytes() == old
    assert not path.with_suffix('.json.gz').exists()
    assert tape._object_path(proof['object_id']).suffix == '.gz'
    assert tape._read_object(key, proof['object_id']) == raw
    assert tape._store(raw, 'repair') == proof and cache.usage()['tape']['count'] == 2


def test_failed_publish_cleans_temporary_file_and_no_savings_keeps_plain(isolated, monkeypatch):
    from app.services import stock_tape_objects as objects

    small_gain = {'value': 'x' * 4085}
    key = tape._store(small_gain, 'small')['sha256']
    path = tape._object_path(key)
    assert path.stat().st_size > 4096 and path.suffix == '.json'

    def no_link(*args):
        raise OSError('publish interrupted')

    body = {'value': 'x' * 30000}
    with monkeypatch.context() as patch:
        patch.setattr(objects.os, 'link', no_link)
        with pytest.raises(OSError, match='publish interrupted'):
            tape._store(body, 'large')
    assert list(path.parent.iterdir()) == [path]
    with pytest.raises(ValueError, match='缺失'):
        tape._read_object(digest(body))
    assert tape._read_object(tape._store(body, 'large')['sha256']) == body
