-- One seek per worker tick, including when there are no new closes.
CREATE INDEX intraday_mainline_close_days
    ON intraday_mainline_frame(version, trade_date) WHERE slot='close';

-- Keep small sealed decisions beyond the raw V2 frame retention window.
CREATE TABLE review_ledger_day (
    version TEXT NOT NULL,
    archive_version TEXT NOT NULL,
    trade_date TEXT NOT NULL,
    payload_json TEXT NOT NULL CHECK (json_valid(payload_json) AND length(payload_json)<=32768),
    content_sha256 TEXT NOT NULL CHECK (length(content_sha256)=64),
    PRIMARY KEY (version, archive_version, trade_date)
) STRICT;

CREATE TABLE review_ledger_check (
    version TEXT NOT NULL,
    archive_version TEXT NOT NULL,
    trade_date TEXT NOT NULL,
    next_date TEXT NOT NULL CHECK (trade_date < next_date),
    payload_json TEXT NOT NULL CHECK (json_valid(payload_json) AND length(payload_json)<=32768),
    content_sha256 TEXT NOT NULL CHECK (length(content_sha256)=64),
    PRIMARY KEY (version, archive_version, trade_date),
    UNIQUE (version, archive_version, next_date),
    FOREIGN KEY (version, archive_version, trade_date)
        REFERENCES review_ledger_day(version, archive_version, trade_date) ON DELETE CASCADE,
    FOREIGN KEY (version, archive_version, next_date)
        REFERENCES review_ledger_day(version, archive_version, trade_date) ON DELETE CASCADE
) STRICT;

CREATE TRIGGER review_ledger_day_frozen BEFORE UPDATE ON review_ledger_day
BEGIN
    SELECT RAISE(ABORT, '昨日判断已冻结');
END;

CREATE TRIGGER review_ledger_check_frozen BEFORE UPDATE ON review_ledger_check
BEGIN
    SELECT RAISE(ABORT, '次日核验已冻结');
END;
