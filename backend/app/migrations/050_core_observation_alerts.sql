-- Research notifications are independent of sampling evidence and orders.
CREATE TABLE core_observation_alert_event (
    sequence INTEGER PRIMARY KEY AUTOINCREMENT,
    event_id TEXT NOT NULL UNIQUE,
    trade_date TEXT NOT NULL CHECK(date(trade_date,'+0 days') IS trade_date),
    candidate_id TEXT REFERENCES core_observation_candidate(candidate_id),
    instrument_id TEXT,
    name TEXT NOT NULL,
    type TEXT NOT NULL CHECK(length(type) BETWEEN 1 AND 80),
    severity TEXT NOT NULL CHECK(severity IN ('info','watch','risk','data')),
    title TEXT NOT NULL CHECK(length(title) BETWEEN 1 AND 240),
    detail TEXT NOT NULL CHECK(length(detail) BETWEEN 1 AND 4000),
    watch_next_json TEXT NOT NULL CHECK(json_valid(watch_next_json) AND json_type(watch_next_json)='array' AND length(CAST(watch_next_json AS BLOB))<=8192),
    evidence_json TEXT NOT NULL CHECK(json_valid(evidence_json) AND json_type(evidence_json)='object' AND length(CAST(evidence_json AS BLOB))<=32768),
    source_key TEXT NOT NULL CHECK(length(source_key) BETWEEN 1 AND 300),
    dedupe_key TEXT NOT NULL UNIQUE CHECK(length(dedupe_key) BETWEEN 1 AND 512),
    observed_at_ms INTEGER NOT NULL CHECK(observed_at_ms>0),
    created_at_ms INTEGER NOT NULL CHECK(created_at_ms>0)
) STRICT;
CREATE INDEX core_observation_alert_day ON core_observation_alert_event(trade_date,sequence DESC);
CREATE INDEX core_observation_alert_stock ON core_observation_alert_event(instrument_id,trade_date,sequence DESC);
CREATE TRIGGER core_observation_alert_immutable_update BEFORE UPDATE ON core_observation_alert_event
BEGIN SELECT RAISE(ABORT,'core observation alerts are immutable'); END;
CREATE TRIGGER core_observation_alert_immutable_delete BEFORE DELETE ON core_observation_alert_event
BEGIN SELECT RAISE(ABORT,'core observation alerts must be retained'); END;
CREATE TABLE core_observation_alert_read (
    event_id TEXT PRIMARY KEY REFERENCES core_observation_alert_event(event_id),
    read_at_ms INTEGER NOT NULL CHECK(read_at_ms>0)
) STRICT;
CREATE TRIGGER core_observation_alert_read_monotonic BEFORE UPDATE ON core_observation_alert_read
WHEN NEW.event_id IS NOT OLD.event_id OR NEW.read_at_ms<OLD.read_at_ms
BEGIN SELECT RAISE(ABORT,'core observation alert acknowledgement cannot move backwards'); END;
-- Replaceable worker cursors are cleared on restore; old events/acks remain.
CREATE TABLE core_observation_alert_state (
    key TEXT PRIMARY KEY CHECK(length(key) BETWEEN 1 AND 160),
    value_json TEXT NOT NULL CHECK(json_valid(value_json) AND length(CAST(value_json AS BLOB))<=262144),
    updated_at_ms INTEGER NOT NULL CHECK(updated_at_ms>0)
) STRICT;
