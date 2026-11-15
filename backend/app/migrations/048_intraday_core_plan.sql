-- Frozen candidate plans and bounded evidence derived from the two intraday streams.
CREATE TABLE intraday_core_plan (
    trade_date TEXT PRIMARY KEY CHECK(date(trade_date, '+0 days') IS trade_date),
    basis_date TEXT NOT NULL CHECK(date(basis_date, '+0 days') IS basis_date AND basis_date < trade_date),
    market_snapshot_id TEXT NOT NULL,
    created_at_ms INTEGER NOT NULL,
    payload_json TEXT NOT NULL CHECK(json_valid(payload_json) AND length(payload_json) <= 16384),
    closing_json TEXT CHECK(closing_json IS NULL OR (json_valid(closing_json) AND length(closing_json) <= 8192))
) STRICT;

CREATE TABLE intraday_core_sample (
    trade_date TEXT NOT NULL REFERENCES intraday_core_plan(trade_date) ON DELETE CASCADE,
    instrument_id TEXT NOT NULL,
    slot_key TEXT NOT NULL,
    payload_json TEXT NOT NULL CHECK(json_valid(payload_json) AND length(payload_json) <= 8192),
    PRIMARY KEY(trade_date, instrument_id, slot_key)
) STRICT;
