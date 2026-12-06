CREATE TABLE intraday_mainline_frame (
    version TEXT NOT NULL,
    trade_date TEXT NOT NULL,
    ordinal INTEGER NOT NULL,
    slot TEXT NOT NULL,
    source_id TEXT NOT NULL,
    source_sha256 TEXT NOT NULL CHECK (length(source_sha256)=64),
    available_at TEXT,
    recorded_at_ms INTEGER NOT NULL,
    payload_json TEXT NOT NULL CHECK (json_valid(payload_json)),
    content_sha256 TEXT NOT NULL CHECK (length(content_sha256)=64),
    PRIMARY KEY (version, trade_date, ordinal),
    UNIQUE (version, trade_date, slot)
) STRICT;

CREATE TABLE intraday_mainline_participants (
    content_sha256 TEXT PRIMARY KEY CHECK (length(content_sha256)=64),
    payload_gzip BLOB NOT NULL
) STRICT;

CREATE TABLE intraday_mainline_direction (
    version TEXT NOT NULL,
    trade_date TEXT NOT NULL,
    ordinal INTEGER NOT NULL,
    topic_key TEXT NOT NULL,
    topic_name TEXT NOT NULL,
    round_id TEXT NOT NULL,
    status TEXT NOT NULL,
    sort_score REAL NOT NULL,
    event_count INTEGER NOT NULL,
    participants_sha256 TEXT REFERENCES intraday_mainline_participants(content_sha256),
    payload_gzip BLOB NOT NULL,
    content_sha256 TEXT NOT NULL CHECK (length(content_sha256)=64),
    PRIMARY KEY (version, topic_key, trade_date, ordinal),
    FOREIGN KEY (version, trade_date, ordinal)
        REFERENCES intraday_mainline_frame(version, trade_date, ordinal) ON DELETE CASCADE
) STRICT;

CREATE INDEX intraday_mainline_latest_directions
    ON intraday_mainline_direction(version, trade_date, ordinal);

CREATE INDEX intraday_mainline_participant_refs
    ON intraday_mainline_direction(participants_sha256) WHERE participants_sha256 IS NOT NULL;

CREATE TABLE intraday_mainline_membership (
    content_sha256 TEXT PRIMARY KEY CHECK (length(content_sha256)=64),
    payload_json TEXT NOT NULL CHECK (json_valid(payload_json))
) STRICT;
