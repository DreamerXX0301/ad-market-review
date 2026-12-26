"""Stop obsolete retention scans early without ever granting removal authority."""
from contextlib import nullcontext
from dataclasses import dataclass
from time import monotonic_ns

from app.core import connect

CHECK_ROWS = 256


def _version(connection):
    return connection.execute('PRAGMA data_version').fetchone()[0]


@dataclass
class ReferenceAudit:
    scans: int = 0
    rows: int = 0
    elapsed_ns: int = 0
    reason_code: str | None = None
    minimum_rows: int | None = None
    observer: object = None
    start_version: int | None = None

    def observe(self, label):
        self.rows += 1
        if self.observer is not None and self.rows % CHECK_ROWS == 0:
            if _version(self.observer) != self.start_version:
                self.changed(label)

    def changed(self, label):
        self.reason_code = 'external_commit'
        raise ValueError(label + '业务引用核验期间有外部写入，留待下一次增量重验')

    def message(self, label):
        return {
            'reference_row_limit': f'{label}业务引用行数超出清理预算，本轮保留原件',
            'reference_byte_limit': f'{label}业务引用字节超出清理预算，本轮保留原件',
            'external_commit': f'{label}引用核验期间检测到外部提交，未通过的资料保留到后续重新核验',
        }.get(self.reason_code)

    def report(self):
        return {'scans': self.scans, 'scanned_rows': self.rows,
                'elapsed_ms': self.elapsed_ns // 1_000_000, 'reason_code': self.reason_code,
                'minimum_rows': self.minimum_rows}


def protection_snapshot(connection, snapshots, scan, label, audit=None):
    """A separate query-only handle can reject work while the reader is pinned.

    SQLite data_version is local to a connection and stable in an open read
    transaction. Only the original before/after check can authorize further
    processing. The observer may stop the scan, never validate one.
    """
    started = monotonic_ns()
    if audit is not None:
        audit.scans += 1
    try:
        before = _version(connection)
        with (connect() if audit is not None and snapshots else nullcontext()) as observer:
            if observer is not None:
                observer.execute('PRAGMA query_only=ON')
                audit.observer = observer
                audit.start_version = _version(observer)
            connection.execute('BEGIN')
            try:
                protected, reason = scan(connection, snapshots, audit)
                connection.commit()
            except BaseException:
                connection.rollback()
                raise
        after = _version(connection)
        if before != after:
            if audit is not None:
                audit.changed(label)
            raise ValueError(label + '业务引用核验期间有外部写入，留待下一次增量重验')
        return protected, reason, after
    finally:
        if audit is not None:
            audit.observer = None
            audit.elapsed_ns += monotonic_ns() - started
