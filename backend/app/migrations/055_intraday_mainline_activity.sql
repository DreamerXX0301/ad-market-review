CREATE TABLE intraday_mainline_activity_frame (
    version TEXT NOT NULL,
    trade_date TEXT NOT NULL,
    ordinal INTEGER NOT NULL,
    published_at_ms INTEGER NOT NULL,
    PRIMARY KEY (version, trade_date, ordinal),
    FOREIGN KEY (version, trade_date, ordinal)
        REFERENCES intraday_mainline_frame(version, trade_date, ordinal) ON DELETE CASCADE
) STRICT;

CREATE TABLE intraday_mainline_activity_day (
    version TEXT NOT NULL,
    trade_date TEXT NOT NULL,
    topic_key TEXT NOT NULL,
    ordinal INTEGER NOT NULL,
    anchor_date TEXT NOT NULL,
    repeat_date TEXT,
    evidence_json TEXT NOT NULL CHECK (json_valid(evidence_json)),
    PRIMARY KEY (version, trade_date, topic_key),
    FOREIGN KEY (version, trade_date, ordinal)
        REFERENCES intraday_mainline_activity_frame(version, trade_date, ordinal) ON DELETE CASCADE,
    CHECK (anchor_date <= trade_date),
    CHECK (repeat_date IS NULL OR (anchor_date < repeat_date AND repeat_date <= trade_date))
) STRICT;

CREATE INDEX intraday_mainline_activity_day_frame
    ON intraday_mainline_activity_day(version, trade_date, ordinal);
