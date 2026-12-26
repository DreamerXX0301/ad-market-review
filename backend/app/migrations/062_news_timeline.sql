-- A reservation is a durable rate-limit debit, never evidence of coverage.
-- All query extents are Beijing instants in Unix seconds, (start_at, end_at].
CREATE TABLE market_news_check (
    check_id INTEGER PRIMARY KEY AUTOINCREMENT,
    revision INTEGER NOT NULL CHECK(revision>=0),
    kind TEXT NOT NULL CHECK(kind IN ('live','repair')),
    attempted_at INTEGER NOT NULL,
    tracking_start INTEGER NOT NULL,
    target_start INTEGER NOT NULL,
    start_at INTEGER NOT NULL,
    end_at INTEGER NOT NULL,
    verified_from INTEGER,
    recovery_id TEXT,
    recovery_start INTEGER,
    recovery_end INTEGER,
    page_count INTEGER NOT NULL CHECK(page_count BETWEEN 0 AND 20),
    state TEXT NOT NULL CHECK(state IN ('reserved','complete','partial','unavailable','interrupted')),
    finished_at INTEGER,
    reason TEXT,
    CHECK(start_at<=target_start AND target_start<end_at AND end_at<=attempted_at),
    CHECK(verified_from IS NULL OR (state IN ('complete','partial') AND verified_from>=start_at AND verified_from<end_at)),
    CHECK((state='reserved')=(finished_at IS NULL)),
    CHECK((recovery_id IS NULL AND recovery_start IS NULL AND recovery_end IS NULL)
        OR (recovery_id IS NOT NULL AND recovery_start IS NOT NULL AND recovery_end IS NOT NULL
            AND recovery_start<recovery_end))
) STRICT;
CREATE INDEX market_news_check_time ON market_news_check(attempted_at DESC);
CREATE INDEX market_news_check_recovery ON market_news_check(recovery_id,check_id);

CREATE TABLE market_news_version (
    version_id INTEGER PRIMARY KEY AUTOINCREMENT,
    check_id INTEGER NOT NULL REFERENCES market_news_check(check_id) ON DELETE CASCADE,
    source TEXT NOT NULL,
    source_id TEXT NOT NULL,
    published_at INTEGER NOT NULL,
    archived_at TEXT NOT NULL,
    recovery_id TEXT,
    payload_json TEXT NOT NULL CHECK(json_valid(payload_json) AND json_type(payload_json)='object'
        AND length(CAST(payload_json AS BLOB))<=65536),
    content_sha256 TEXT NOT NULL CHECK(length(content_sha256)=64 AND content_sha256 NOT GLOB '*[^0-9a-f]*'),
    UNIQUE(check_id,source,source_id)
) STRICT;
CREATE INDEX market_news_version_id ON market_news_version(source,source_id,version_id DESC);
CREATE INDEX market_news_version_publish ON market_news_version(published_at DESC);
CREATE INDEX market_news_version_recovery ON market_news_version(recovery_id,check_id);
CREATE TRIGGER market_news_version_no_update BEFORE UPDATE ON market_news_version
BEGIN SELECT RAISE(ABORT, '快讯修订留存后不可修改'); END;
