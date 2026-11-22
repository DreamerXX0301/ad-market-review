-- Frozen core expectations and their later terminal-auction comparisons.
-- Collection remains separately opt-in; neither migration nor reading enables it.
CREATE TABLE core_observation_auction_plan (
    plan_id TEXT PRIMARY KEY,
    candidate_id TEXT NOT NULL REFERENCES core_observation_candidate(candidate_id),
    instrument_id TEXT NOT NULL,
    name TEXT NOT NULL,
    basis_date TEXT NOT NULL CHECK(date(basis_date,'+0 days') IS basis_date),
    target_date TEXT NOT NULL CHECK(date(target_date,'+0 days') IS target_date AND target_date>basis_date),
    generated_date TEXT NOT NULL CHECK(date(generated_date,'+0 days') IS generated_date AND generated_date<=target_date),
    frozen_at_ms INTEGER NOT NULL CHECK(frozen_at_ms>0),
    source_key TEXT NOT NULL CHECK(length(source_key)=64 AND source_key NOT GLOB '*[^0-9a-f]*'),
    content_sha256 TEXT NOT NULL CHECK(length(content_sha256)=64 AND content_sha256 NOT GLOB '*[^0-9a-f]*'),
    payload_json TEXT NOT NULL CHECK(json_valid(payload_json) AND json_type(payload_json)='object' AND length(CAST(payload_json AS BLOB))<=65536),
    UNIQUE(target_date,instrument_id,source_key),
    CHECK(json_extract(payload_json,'$.version') IS 'core-observation-auction-v1'),
    CHECK(json_extract(payload_json,'$.instrument_id') IS instrument_id),
    CHECK(json_extract(payload_json,'$.basis_date') IS basis_date),
    CHECK(json_extract(payload_json,'$.target_date') IS target_date)
) STRICT;
CREATE INDEX core_auction_plan_target ON core_observation_auction_plan(target_date,instrument_id,frozen_at_ms DESC);
CREATE INDEX core_auction_plan_generated ON core_observation_auction_plan(generated_date,target_date);
CREATE TRIGGER core_auction_plan_immutable_update BEFORE UPDATE ON core_observation_auction_plan
BEGIN SELECT RAISE(ABORT,'core auction expectations are immutable'); END;
CREATE TRIGGER core_auction_plan_immutable_delete BEFORE DELETE ON core_observation_auction_plan
BEGIN SELECT RAISE(ABORT,'core auction expectations must be retained'); END;

CREATE TABLE core_observation_auction_result (
    result_id TEXT PRIMARY KEY,
    plan_id TEXT NOT NULL UNIQUE REFERENCES core_observation_auction_plan(plan_id),
    target_date TEXT NOT NULL CHECK(date(target_date,'+0 days') IS target_date),
    instrument_id TEXT NOT NULL,
    source_snapshot_id TEXT,
    source_sha256 TEXT,
    state TEXT NOT NULL CHECK(state IN ('above_reference','within_reference','below_reference','positive_open','flat_open','negative_open','unknown','missed')),
    observed_at_ms INTEGER NOT NULL CHECK(observed_at_ms>0),
    recorded_at_ms INTEGER NOT NULL CHECK(recorded_at_ms>0),
    content_sha256 TEXT NOT NULL CHECK(length(content_sha256)=64 AND content_sha256 NOT GLOB '*[^0-9a-f]*'),
    payload_json TEXT NOT NULL CHECK(json_valid(payload_json) AND json_type(payload_json)='object' AND length(CAST(payload_json AS BLOB))<=65536),
    UNIQUE(target_date,instrument_id),
    CHECK(json_extract(payload_json,'$.plan_id') IS plan_id),
    CHECK(json_extract(payload_json,'$.target_date') IS target_date),
    CHECK(json_extract(payload_json,'$.instrument_id') IS instrument_id)
) STRICT;
CREATE TRIGGER core_auction_result_identity BEFORE INSERT ON core_observation_auction_result
WHEN NOT EXISTS(SELECT 1 FROM core_observation_auction_plan p WHERE p.plan_id=NEW.plan_id
    AND p.target_date=NEW.target_date AND p.instrument_id=NEW.instrument_id)
BEGIN SELECT RAISE(ABORT,'core auction result differs from frozen expectation'); END;
CREATE TRIGGER core_auction_result_immutable_update BEFORE UPDATE ON core_observation_auction_result
BEGIN SELECT RAISE(ABORT,'core auction results are immutable'); END;
CREATE TRIGGER core_auction_result_immutable_delete BEFORE DELETE ON core_observation_auction_result
BEGIN SELECT RAISE(ABORT,'core auction results must be retained'); END;

-- An independently authorized five-stock capture uses the existing permanent
-- market_auction_capture day ledger, never a second collection for the day.
CREATE TABLE core_observation_auction_run (
    target_date TEXT PRIMARY KEY CHECK(date(target_date,'+0 days') IS target_date),
    job_id TEXT UNIQUE REFERENCES job(job_id),
    revision INTEGER NOT NULL CHECK(revision>=0),
    state TEXT NOT NULL CHECK(state IN ('queued','running','waiting_retry','available','failed','paused','cancelled','skipped','expired')),
    attempts INTEGER NOT NULL DEFAULT 0 CHECK(attempts BETWEEN 0 AND 3),
    last_attempt_owner TEXT,
    retry_after_at_ms INTEGER,
    outcome TEXT,
    reason TEXT,
    created_at_ms INTEGER NOT NULL CHECK(created_at_ms>0),
    updated_at_ms INTEGER NOT NULL CHECK(updated_at_ms>0)
) STRICT;
