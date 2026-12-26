"""One immutable BaoStock trading session, independent from daily_raw."""

from __future__ import annotations

from decimal import Decimal
from functools import lru_cache
import os
import re
import stat
import uuid

from app.adapters.baostock_public import DAY_FIELDS
from app.core import digest, hash_file, published_dir

VERSION = 'stock-turnover-v1'
LOOKUP = 'stock-turnover-lookup-v1'
GROUP_SIZE = 20
QUOTES = ('open', 'high', 'low', 'close', 'volume', 'amount')
COLUMNS = ('instrument_id', *QUOTES, 'turnover_pct')
SOURCE = 'BaoStock'
MAX_BYTES = 8 * 1024 * 1024


class IncompleteDay(ValueError):
    """Right session, but not enough rows to accept it as a market-wide day."""


def reconcile(day, rows, local):
    """A missing/invalid rate can never turn into zero or pass via another ticker."""
    import numpy as np
    import pandas as pd

    if (
        not isinstance(rows, list)
        or not 0 < len(rows) <= 10000
        or any(
            not isinstance(r, list)
            or len(r) != len(DAY_FIELDS)
            or any(not isinstance(x, str) or len(x) > 48 for x in r)
            for r in rows
        )
    ):
        raise ValueError('BaoStock 未返回有效日线')
    frame = pd.DataFrame(rows, columns=DAY_FIELDS)
    if (
        not frame['date'].eq(day).all()
        or not frame['adjustflag'].eq('3').all()
        or not frame['code'].str.fullmatch(r'(?:sh|sz)\.[0-9]{6}').all()
        or not frame['tradestatus'].isin(['0', '1']).all()
        or frame['code'].duplicated().any()
    ):
        raise ValueError('BaoStock 证券、日期、复权口径或交易状态不符')
    valid = frame[frame.tradestatus == '1'].copy()
    valid['instrument_id'] = valid.code.str[3:] + '.' + valid.code.str[:2].str.upper()
    valid['turnover_pct'] = pd.to_numeric(valid.turn, errors='coerce')
    for col in QUOTES:
        valid[col] = pd.to_numeric(valid[col], errors='coerce')
    valid = valid.loc[:, list(COLUMNS)].sort_values('instrument_id', ignore_index=True)
    ref = local[local.instrument_id.str.endswith(('.SH', '.SZ'))]
    if (
        ref.empty
        or not ref.date.eq(day).all()
        or not ref.price_basis.eq('none').all()
        or ref.instrument_id.duplicated().any()
    ):
        raise ValueError('缺少唯一、同日、未复权的本地沪深日线')
    joined = valid.merge(ref, on='instrument_id', suffixes=('', '_local'), validate='one_to_one')
    good = joined.turnover_pct.between(0, 100) & np.isfinite(joined.turnover_pct)
    for col in QUOTES:
        good &= np.isfinite(joined[col]) & joined[col].gt(0)
        diff = (joined[col] - joined[col + '_local']).abs()
        if col == 'volume':
            good &= joined.volume.mod(1).eq(0) & diff.le(50)
        elif col == 'amount':
            good &= diff.le((joined.amount_local * 1e-6).clip(lower=1))
        else:
            good &= diff.lt(1e-6)
    # A successful transport response alone does not prove a full market day.
    # Reject a truncated response that misses an entire venue or most quotes.
    if not valid.empty and not good.any():
        raise ValueError('沪深证券、日线量价或换手率未通过核验')
    if (
        len(joined) < len(ref) * 0.90
        or set(joined.instrument_id.str[-2:]) != set(ref.instrument_id.str[-2:])
    ):
        raise IncompleteDay('沪深换手未覆盖本地交易市场或返回条数明显不足')
    if (good.sum() < len(ref) * 0.90
            or set(joined.loc[good, 'instrument_id'].str[-2:]) != set(ref.instrument_id.str[-2:])):
        # A broad response with contradictory quotes must not release a denial
        # or be treated as a publishing delay merely because one row matched.
        raise ValueError('沪深日线量价及换手率核验通过不足九成或缺少交易所')
    # Keep even the rejected/suspended original fields for later verification.
    return frame.sort_values('code', ignore_index=True), {
        'day': day,
        'source_rows': len(rows),
        'trading': len(valid),
        'local_count': len(ref),
        'matched': int(good.sum()),
        'source_sha256': digest(rows),
    }


def directory():
    root = published_dir() / VERSION
    if root.is_symlink():
        raise ValueError('不接受换手目录符号链接')
    return root


def _path(object_id, root=None):
    if not isinstance(object_id, str) or not re.fullmatch('[0-9a-f]{64}', object_id):
        raise ValueError('换手原件编号错误')
    path = (root or directory()) / (object_id + '.parquet')
    # Batch readers check the directory once and lstat the file in _stamp.
    if root is None and path.is_symlink():
        raise ValueError('不接受换手原件符号链接')
    return path


def _stamp(path):
    info = path.lstat()
    if not stat.S_ISREG(info.st_mode) or not 0 < info.st_size <= MAX_BYTES:
        raise ValueError('换手原件大小异常')
    return info.st_dev, info.st_ino, info.st_size, info.st_mtime_ns, info.st_ctime_ns


@lru_cache(maxsize=1024)
def _verified(path, checksum, signature):
    if hash_file(path) != checksum or _stamp(path) != signature:
        raise ValueError('换手原件 SHA 校验失败')
    return signature


def verify(proof, *, directory=None):
    key = proof['sha256']
    path = _path(proof.get('object_id', key), directory)
    return path, _verified(path, key, _stamp(path))


def store(day, rows, local):
    import pyarrow as pa

    frame, proof = reconcile(day, rows, local)
    table = pa.Table.from_pandas(frame, preserve_index=False).replace_schema_metadata(
        {'version': VERSION, 'day': day, 'source_sha256': proof['source_sha256']}
    )
    return _publish(table, proof, 512)


def _publish(table, proof, group_size):
    import pyarrow.parquet as pq

    folder = directory()
    folder.mkdir(exist_ok=True, parents=True)
    temp = folder / (uuid.uuid4().hex + '.partial')
    try:
        with temp.open('xb') as output:
            pq.write_table(table, output, compression='zstd', row_group_size=group_size)
            output.flush()
            os.fsync(output.fileno())
        _stamp(temp)
        checksum = hash_file(temp)
        path = _path(checksum)
        if path.exists() and hash_file(path) != checksum:
            proof['object_id'] = digest([checksum, uuid.uuid4().hex])
            path = _path(proof['object_id'])
        if not path.exists():
            os.replace(temp, path)
            fd = os.open(folder, os.O_RDONLY)
            try:
                os.fsync(fd)
            finally:
                os.close(fd)
        proof['sha256'] = checksum
        verify(proof)
        return proof
    finally:
        temp.unlink(missing_ok=True)


def _original(path, stamp, day, source_sha):
    import pyarrow.parquet as pq

    with pq.ParquetFile(path) as parquet:
        table = parquet.read(use_threads=False)
    meta = table.schema.metadata or {}
    if (
        table.column_names != list(DAY_FIELDS)
        or meta.get(b'version') != VERSION.encode()
        or meta.get(b'day') != day.encode()
        or meta.get(b'source_sha256') != source_sha.encode()
        or _stamp(path) != stamp
    ):
        raise ValueError('换手原件与来源回执不一致')
    return table


def halt_record(row):
    """Only an explicit full-day status can explain a gap. Never use the flat quote."""
    return (
        row['tradestatus'] == '0' and row['adjustflag'] == '3'
        and all(isinstance(row[k], str) and (not row[k] or re.fullmatch(r'0+(?:\.0+)?', row[k]))
                for k in ('volume', 'amount', 'turn'))
        and all(isinstance(row[k], str) and re.fullmatch(r'[0-9]+(?:\.[0-9]+)?', row[k]) for k in QUOTES[:4])
        and len({Decimal(row[k]) for k in QUOTES[:4]}) == 1
    )


@lru_cache(maxsize=512)
def _halts(path, stamp, day, source_sha):
    """The v1 security lookup omitted non-trading rows. Recheck only missing sessions."""
    import pyarrow.compute as pc

    table = _original(path, stamp, day, source_sha)
    if pc.count_distinct(table['code']).as_py() != table.num_rows:
        raise ValueError('换手原件证券身份不唯一')
    rows = table.filter(pc.equal(table['tradestatus'], '0')).to_pylist()
    return frozenset(r['code'] for r in rows if r['date'] == day and halt_record(r))


def suspended(symbol, proof, *, directory=None):
    path, stamp = verify(proof, directory=directory)
    return symbol[-2:].lower() + '.' + symbol[:6] in _halts(path, stamp, proof['day'], proof['source_sha256'])


@lru_cache(maxsize=48)
def _page(path, stamp, day, source_sha):
    """Keep only compact numeric rows, keyed by the verified file identity.

    Quoted decimals are preserved in the Parquet columns. Do not retain pandas
    frames, strings, file descriptors or a separate per-stock history copy.
    """
    import numpy as np
    import pyarrow.compute as pc
    import pyarrow as pa

    table = _original(path, stamp, day, source_sha)
    table = table.filter(pc.and_(pc.equal(table['tradestatus'], '1'), pc.equal(table['date'], day)))
    codes = table['code'].combine_chunks()
    keys = (
        pc.add(
            pc.cast(pc.utf8_slice_codeunits(codes, 3), pa.int32()),
            pc.if_else(pc.starts_with(codes, 'sz.'), 1000000, 0),
        )
        .to_numpy()
        .astype(np.int32)
    )
    if not (np.diff(keys) > 0).all():
        raise ValueError('换手原件证券顺序不符')

    # Invalid decimals are isolated to the affected stock, including absent turn.
    def numeric(col):
        raw = table[col].combine_chunks()
        number = pc.match_substring_regex(raw, r'^[0-9]+(?:\.[0-9]+)?$')
        return pc.cast(pc.if_else(number, raw, None), pa.float64()).to_numpy()

    columns = tuple(numeric(col) for col in (*QUOTES, 'turn'))
    return keys, columns


def read(symbol, proof, *, directory=None):
    path, stamp = verify(proof, directory=directory)
    keys, columns = _page(path, stamp, proof['day'], proof['source_sha256'])
    key = int(symbol[:6]) + (1000000 if symbol.endswith('.SZ') else 0)
    i = keys.searchsorted(key)
    if i == len(keys) or keys[i] != key:
        return None
    return dict(
        date=proof['day'], **{col: float(values[i]) for col, values in zip(COLUMNS[1:], columns, strict=True)}
    )


def build_lookup(originals):
    """Worker-only, disposable projection sorted by security for fast cold reads.

    A 420-day estimate then needs just one small row group per 20 sessions.
    The original day files remain the authority, including after a repair.
    """
    import numpy as np
    import pyarrow as pa

    if len(originals) != GROUP_SIZE:
        raise ValueError('日换手索引批次不完整')
    keys, sessions, arrays = [], [], [[] for _ in COLUMNS[1:]]
    members = []
    for i, proof in enumerate(originals):
        path, stamp = verify(proof)
        codes, values = _page(path, stamp, proof['day'], proof['source_sha256'])
        keys.append(codes)
        sessions.append(np.full(len(codes), i, dtype=np.uint8))
        for batch, col in zip(arrays, values, strict=True):
            batch.append(col)
        members.append([proof['day'], proof['sha256'], proof['source_sha256']])
    codes = np.concatenate(keys)
    order = np.argsort(codes, kind='stable')
    table = pa.table(
        {
            'key': codes[order],
            'session': np.concatenate(sessions)[order],
            **{k: np.concatenate(batch)[order] for k, batch in zip(COLUMNS[1:], arrays, strict=True)},
        }
    )
    table = table.replace_schema_metadata({'version': LOOKUP, 'members': digest(members)})
    return _publish(table, {'members': members}, 2048)


@lru_cache(maxsize=512)
def _lookup(path, stamp, members_digest, symbol):
    """Read all row groups that contain the key, including boundary splits."""
    import pyarrow.parquet as pq

    key = int(symbol[:6]) + (1000000 if symbol.endswith('.SZ') else 0)
    result = {}
    with pq.ParquetFile(path) as parquet:
        meta = parquet.schema_arrow.metadata or {}
        if meta.get(b'version') != LOOKUP.encode() or meta.get(b'members') != members_digest.encode():
            raise ValueError('换手索引来源已变化')
        for i in range(parquet.num_row_groups):
            stats = parquet.metadata.row_group(i).column(0).statistics
            if not stats or not stats.has_min_max:
                raise ValueError('缺少证券范围')
            if not stats.min <= key <= stats.max:
                continue
            table = parquet.read_row_group(i, use_threads=False)
            keys = table['key'].to_numpy()
            start, end = int(keys.searchsorted(key)), int(keys.searchsorted(key + 1))
            for row in table.slice(start, end - start).to_pylist():
                n = row.pop('session')
                if row.pop('key') != key or not 0 <= n < GROUP_SIZE or n in result:
                    raise ValueError('换手索引证券或交易日异常')
                result[n] = row
    if _stamp(path) != stamp:
        raise ValueError('换手索引读取时已变化')
    return result


def lookup(symbol, proof, directory):
    path, stamp = verify(proof, directory=directory)
    values = _lookup(path, stamp, digest(proof['members']), symbol)
    return {proof['members'][n][0]: dict(row, date=proof['members'][n][0]) for n, row in values.items()}
