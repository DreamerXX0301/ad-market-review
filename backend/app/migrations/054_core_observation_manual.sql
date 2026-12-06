-- Independent, append-only manual pool and two explicitly granted switches.
CREATE TABLE core_manual_pool_revision (
    revision INTEGER PRIMARY KEY CHECK(revision>0),
    recorded_at_ms INTEGER NOT NULL CHECK(recorded_at_ms>0),
    payload_json TEXT NOT NULL CHECK(json_valid(payload_json)
        AND json_type(payload_json,'$.items') IS 'array' AND json_array_length(payload_json,'$.items')<=100
        AND json_type(payload_json,'$.groups') IS 'array' AND json_array_length(payload_json,'$.groups')<=100
        AND length(CAST(payload_json AS BLOB))<=1048576)
) STRICT;
CREATE INDEX core_manual_pool_clock ON core_manual_pool_revision(recorded_at_ms DESC,revision DESC);
CREATE TRIGGER core_manual_pool_immutable_update BEFORE UPDATE ON core_manual_pool_revision
BEGIN SELECT RAISE(ABORT,'manual pool history is immutable'); END;
CREATE TRIGGER core_manual_pool_immutable_delete BEFORE DELETE ON core_manual_pool_revision
BEGIN SELECT RAISE(ABORT,'manual pool history must be retained'); END;

CREATE TABLE core_manual_settings_revision (
    revision INTEGER PRIMARY KEY CHECK(revision>0),
    recorded_at_ms INTEGER NOT NULL CHECK(recorded_at_ms>0),
    sampling_enabled INTEGER NOT NULL CHECK(sampling_enabled IN (0,1)),
    auction_enabled INTEGER NOT NULL CHECK(auction_enabled IN (0,1)),
    sampling_revision INTEGER NOT NULL CHECK(sampling_revision BETWEEN 0 AND revision),
    auction_revision INTEGER NOT NULL CHECK(auction_revision BETWEEN 0 AND revision)
) STRICT;
CREATE INDEX core_manual_settings_clock ON core_manual_settings_revision(recorded_at_ms DESC,revision DESC);
CREATE TRIGGER core_manual_settings_immutable_update BEFORE UPDATE ON core_manual_settings_revision
BEGIN SELECT RAISE(ABORT,'manual settings history is immutable'); END;
CREATE TRIGGER core_manual_settings_immutable_delete BEFORE DELETE ON core_manual_settings_revision
BEGIN SELECT RAISE(ABORT,'manual settings history must be retained'); END;

-- Preserve each original row and its five-stock constraint. The new format
-- uses the same worker, cancel/lease path and exact original slot identity.
DROP TRIGGER core_observation_sample_immutable_update;
DROP TRIGGER core_observation_sample_immutable_delete;
DROP TRIGGER core_observation_sample_batch_frozen;
DROP INDEX core_observation_sample_batch_day;
DROP INDEX core_observation_sample_instrument;
ALTER TABLE core_observation_sample RENAME TO core_observation_sample_before_manual;
ALTER TABLE core_observation_sample_batch RENAME TO core_observation_sample_batch_before_manual;

CREATE TABLE core_observation_sample_batch (
    batch_id TEXT PRIMARY KEY,
    job_id TEXT NOT NULL UNIQUE REFERENCES job(job_id),
    trade_date TEXT NOT NULL CHECK(date(trade_date,'+0 days') IS trade_date),
    slot_key TEXT NOT NULL,
    scheduled_at_ms INTEGER NOT NULL,
    deadline_at_ms INTEGER NOT NULL CHECK(deadline_at_ms>scheduled_at_ms AND deadline_at_ms-scheduled_at_ms<=20000),
    config_revision INTEGER NOT NULL CHECK(config_revision>=1),
    requested_count INTEGER NOT NULL CHECK(requested_count BETWEEN 1 AND
        CASE sampling_version WHEN 'core-observation-manual-5m-v1' THEN 100 ELSE 5 END),
    status TEXT NOT NULL CHECK(status IN ('queued','running','succeeded','partial','skipped','failed')),
    capture_json TEXT CHECK(capture_json IS NULL OR (json_valid(capture_json) AND length(CAST(capture_json AS BLOB))<=
        CASE sampling_version WHEN 'core-observation-manual-5m-v1' THEN 1048576 ELSE 524288 END)),
    completed_at_ms INTEGER,
    reason TEXT,
    sampling_version TEXT NOT NULL DEFAULT 'core-observation-sampling-pilot-v1' CHECK(sampling_version IN (
        'core-observation-sampling-pilot-v1','core-observation-manual-5m-v1')),
    UNIQUE(trade_date,slot_key)
) STRICT;
CREATE TABLE core_observation_sample (
    sample_id TEXT PRIMARY KEY,
    batch_id TEXT NOT NULL REFERENCES core_observation_sample_batch(batch_id),
    instrument_id TEXT NOT NULL,
    source_time_ms INTEGER,
    received_at_ms INTEGER,
    quote_time_ms INTEGER,
    quote_json TEXT NOT NULL CHECK(json_valid(quote_json) AND length(CAST(quote_json AS BLOB))<=8192),
    state_json TEXT NOT NULL CHECK(json_valid(state_json) AND length(CAST(state_json AS BLOB))<=16384),
    observed_at_ms INTEGER NOT NULL CHECK(observed_at_ms>0),
    UNIQUE(batch_id,instrument_id)
) STRICT;

INSERT INTO core_observation_sample_batch(batch_id,job_id,trade_date,slot_key,scheduled_at_ms,deadline_at_ms,
    config_revision,requested_count,status,capture_json,completed_at_ms,reason)
SELECT batch_id,job_id,trade_date,slot_key,scheduled_at_ms,deadline_at_ms,
    config_revision,requested_count,status,capture_json,completed_at_ms,reason
FROM core_observation_sample_batch_before_manual;
INSERT INTO core_observation_sample SELECT * FROM core_observation_sample_before_manual;
DROP TABLE core_observation_sample_before_manual;
DROP TABLE core_observation_sample_batch_before_manual;

CREATE INDEX core_observation_sample_batch_day ON core_observation_sample_batch(trade_date,slot_key);
CREATE INDEX core_observation_sample_instrument ON core_observation_sample(instrument_id,observed_at_ms DESC);
CREATE TRIGGER core_observation_sample_immutable_update BEFORE UPDATE ON core_observation_sample
BEGIN SELECT RAISE(ABORT,'core observation samples are immutable'); END;
CREATE TRIGGER core_observation_sample_immutable_delete BEFORE DELETE ON core_observation_sample
BEGIN SELECT RAISE(ABORT,'core observation samples must be retained'); END;
CREATE TRIGGER core_observation_sample_batch_frozen BEFORE UPDATE ON core_observation_sample_batch
WHEN NEW.job_id IS NOT OLD.job_id OR NEW.trade_date IS NOT OLD.trade_date OR NEW.slot_key IS NOT OLD.slot_key
  OR NEW.scheduled_at_ms IS NOT OLD.scheduled_at_ms OR NEW.deadline_at_ms IS NOT OLD.deadline_at_ms
  OR NEW.config_revision IS NOT OLD.config_revision OR NEW.requested_count IS NOT OLD.requested_count
  OR NEW.sampling_version IS NOT OLD.sampling_version OR (OLD.capture_json IS NOT NULL AND NEW.capture_json IS NOT OLD.capture_json)
BEGIN SELECT RAISE(ABORT,'core observation sampling source and schedule are frozen'); END;

-- One durable reference for the manual auction scope, including shared
-- global capture and expiry/failures. Its groups have no FK to the live pool.
CREATE TABLE core_manual_auction_scope (
    trade_date TEXT PRIMARY KEY CHECK(date(trade_date,'+0 days') IS trade_date),
    job_id TEXT NOT NULL UNIQUE REFERENCES job(job_id),
    scope_json TEXT NOT NULL CHECK(json_valid(scope_json) AND json_extract(scope_json,'$.date') IS trade_date
        AND length(CAST(scope_json AS BLOB))<=1048576)
) STRICT;
CREATE TRIGGER core_manual_auction_scope_immutable_update BEFORE UPDATE ON core_manual_auction_scope
BEGIN SELECT RAISE(ABORT,'manual auction scope is immutable'); END;
CREATE TRIGGER core_manual_auction_scope_immutable_delete BEFORE DELETE ON core_manual_auction_scope
BEGIN SELECT RAISE(ABORT,'manual auction scope must be retained'); END;
