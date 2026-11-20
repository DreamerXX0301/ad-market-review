-- Independent research pool and immutable worker-prepared daily projections.
CREATE TABLE core_observation_candidate (
    candidate_id TEXT PRIMARY KEY,
    instrument_id TEXT NOT NULL UNIQUE,
    scope TEXT NOT NULL CHECK(scope IN ('mainboard_core','growth_arbitrage')),
    first_observed_date TEXT NOT NULL CHECK(date(first_observed_date,'+0 days') IS first_observed_date),
    created_at_ms INTEGER NOT NULL CHECK(created_at_ms>0),
    revision INTEGER NOT NULL CHECK(revision>=1)
) STRICT;
CREATE TABLE core_observation_event (
    event_id TEXT PRIMARY KEY,
    candidate_id TEXT NOT NULL REFERENCES core_observation_candidate(candidate_id),
    revision INTEGER NOT NULL CHECK(revision>=1),
    effective_date TEXT NOT NULL CHECK(date(effective_date,'+0 days') IS effective_date),
    knowledge_date TEXT NOT NULL CHECK(date(knowledge_date,'+0 days') IS knowledge_date),
    recorded_at_ms INTEGER NOT NULL CHECK(recorded_at_ms>0),
    payload_json TEXT NOT NULL CHECK(json_valid(payload_json) AND length(CAST(payload_json AS BLOB))<=32768),
    UNIQUE(candidate_id,revision)
) STRICT;
CREATE INDEX core_observation_event_asof ON core_observation_event(candidate_id,effective_date,knowledge_date,revision);
CREATE TRIGGER core_observation_event_immutable_update BEFORE UPDATE ON core_observation_event
BEGIN SELECT RAISE(ABORT,'core observation evidence is immutable'); END;
CREATE TRIGGER core_observation_event_immutable_delete BEFORE DELETE ON core_observation_event
BEGIN SELECT RAISE(ABORT,'core observation archives must be retained'); END;
CREATE TRIGGER core_observation_candidate_retain BEFORE DELETE ON core_observation_candidate
BEGIN SELECT RAISE(ABORT,'core observation candidates must be archived'); END;
CREATE TABLE core_observation_snapshot (
    snapshot_id TEXT PRIMARY KEY,
    trade_date TEXT NOT NULL CHECK(date(trade_date,'+0 days') IS trade_date),
    version TEXT NOT NULL,
    market_snapshot_id TEXT NOT NULL,
    primary_snapshot_id TEXT NOT NULL,
    pool_sha256 TEXT NOT NULL CHECK(length(pool_sha256)=64),
    input_sha256 TEXT NOT NULL CHECK(length(input_sha256)=64),
    source_fingerprint TEXT NOT NULL CHECK(length(source_fingerprint)=64),
    file_json TEXT NOT NULL CHECK(json_valid(file_json) AND length(file_json)<=2048),
    projection_json TEXT NOT NULL CHECK(json_valid(projection_json) AND length(CAST(projection_json AS BLOB))<=4194304),
    published_at_ms INTEGER NOT NULL CHECK(published_at_ms>0),
    UNIQUE(trade_date,version,input_sha256)
) STRICT;
CREATE INDEX core_observation_snapshot_day ON core_observation_snapshot(trade_date,published_at_ms DESC,snapshot_id);
CREATE TRIGGER core_observation_snapshot_immutable_update BEFORE UPDATE ON core_observation_snapshot
BEGIN SELECT RAISE(ABORT,'core observation snapshots are immutable'); END;
CREATE TRIGGER core_observation_snapshot_immutable_delete BEFORE DELETE ON core_observation_snapshot
BEGIN SELECT RAISE(ABORT,'core observation snapshots must be retained'); END;
-- Independent, opt-in validation-only sampling. Never shares ten-minute batches.
CREATE TABLE core_observation_sample_batch (
    batch_id TEXT PRIMARY KEY,
    job_id TEXT NOT NULL UNIQUE REFERENCES job(job_id),
    trade_date TEXT NOT NULL CHECK(date(trade_date,'+0 days') IS trade_date),
    slot_key TEXT NOT NULL,
    scheduled_at_ms INTEGER NOT NULL,
    deadline_at_ms INTEGER NOT NULL CHECK(deadline_at_ms>scheduled_at_ms AND deadline_at_ms-scheduled_at_ms<=20000),
    config_revision INTEGER NOT NULL CHECK(config_revision>=1),
    requested_count INTEGER NOT NULL CHECK(requested_count BETWEEN 1 AND 5),
    status TEXT NOT NULL CHECK(status IN ('queued','running','succeeded','partial','skipped','failed')),
    capture_json TEXT CHECK(capture_json IS NULL OR (json_valid(capture_json) AND length(CAST(capture_json AS BLOB))<=524288)),
    completed_at_ms INTEGER,
    reason TEXT,
    UNIQUE(trade_date,slot_key)
) STRICT;
CREATE INDEX core_observation_sample_batch_day ON core_observation_sample_batch(trade_date,slot_key);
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
CREATE INDEX core_observation_sample_instrument ON core_observation_sample(instrument_id,observed_at_ms DESC);
CREATE TRIGGER core_observation_sample_immutable_update BEFORE UPDATE ON core_observation_sample
BEGIN SELECT RAISE(ABORT,'core observation samples are immutable'); END;
CREATE TRIGGER core_observation_sample_immutable_delete BEFORE DELETE ON core_observation_sample
BEGIN SELECT RAISE(ABORT,'core observation samples must be retained'); END;
-- Today's conditions use previous-session facts; never overwrite a daily close.
CREATE TABLE core_observation_session_plan (
    snapshot_id TEXT PRIMARY KEY,
    session_date TEXT NOT NULL CHECK(date(session_date,'+0 days') IS session_date),
    basis_date TEXT NOT NULL CHECK(date(basis_date,'+0 days') IS basis_date AND basis_date<session_date),
    version TEXT NOT NULL,
    market_snapshot_id TEXT NOT NULL,
    primary_snapshot_id TEXT NOT NULL,
    pool_sha256 TEXT NOT NULL CHECK(length(pool_sha256)=64),
    input_sha256 TEXT NOT NULL CHECK(length(input_sha256)=64),
    source_fingerprint TEXT NOT NULL CHECK(length(source_fingerprint)=64),
    file_json TEXT NOT NULL CHECK(json_valid(file_json) AND length(file_json)<=2048),
    projection_json TEXT NOT NULL CHECK(json_valid(projection_json) AND length(CAST(projection_json AS BLOB))<=4194304),
    created_at_ms INTEGER NOT NULL CHECK(created_at_ms>0),
    published_at_ms INTEGER NOT NULL CHECK(published_at_ms>=created_at_ms),
    UNIQUE(session_date,version,input_sha256)
) STRICT;
CREATE INDEX core_observation_session_plan_day ON core_observation_session_plan(session_date,published_at_ms DESC,snapshot_id);
CREATE TRIGGER core_observation_session_plan_immutable_update BEFORE UPDATE ON core_observation_session_plan
BEGIN SELECT RAISE(ABORT,'core observation session plans are immutable'); END;
CREATE TRIGGER core_observation_session_plan_immutable_delete BEFORE DELETE ON core_observation_session_plan
BEGIN SELECT RAISE(ABORT,'core observation session plans must be retained'); END;
CREATE TRIGGER core_observation_sample_batch_frozen BEFORE UPDATE ON core_observation_sample_batch
WHEN NEW.job_id IS NOT OLD.job_id OR NEW.trade_date IS NOT OLD.trade_date OR NEW.slot_key IS NOT OLD.slot_key
  OR NEW.scheduled_at_ms IS NOT OLD.scheduled_at_ms OR NEW.deadline_at_ms IS NOT OLD.deadline_at_ms
  OR NEW.config_revision IS NOT OLD.config_revision OR NEW.requested_count IS NOT OLD.requested_count
  OR (OLD.capture_json IS NOT NULL AND NEW.capture_json IS NOT OLD.capture_json)
BEGIN SELECT RAISE(ABORT,'core observation sampling source and schedule are frozen'); END;
CREATE TRIGGER core_observation_candidate_identity_frozen BEFORE UPDATE ON core_observation_candidate
WHEN NEW.candidate_id IS NOT OLD.candidate_id OR NEW.instrument_id IS NOT OLD.instrument_id
  OR NEW.scope IS NOT OLD.scope OR NEW.first_observed_date IS NOT OLD.first_observed_date
  OR NEW.created_at_ms IS NOT OLD.created_at_ms
BEGIN SELECT RAISE(ABORT,'core observation candidate identity is immutable'); END;
-- Offline suggestions and market context; accepting a suggestion is explicit.
CREATE TABLE core_observation_discovery (
    discovery_id TEXT PRIMARY KEY,
    basis_date TEXT NOT NULL CHECK(date(basis_date,'+0 days') IS basis_date),
    version TEXT NOT NULL,
    market_snapshot_id TEXT NOT NULL,
    primary_snapshot_id TEXT NOT NULL,
    input_sha256 TEXT NOT NULL CHECK(length(input_sha256)=64),
    source_fingerprint TEXT NOT NULL CHECK(length(source_fingerprint)=64),
    file_json TEXT NOT NULL CHECK(json_valid(file_json) AND length(file_json)<=2048),
    market_json TEXT NOT NULL CHECK(json_valid(market_json) AND length(CAST(market_json AS BLOB))<=524288),
    payload_json TEXT NOT NULL CHECK(json_valid(payload_json) AND length(CAST(payload_json AS BLOB))<=524288),
    created_at_ms INTEGER NOT NULL CHECK(created_at_ms>0),
    UNIQUE(basis_date,version,input_sha256)
) STRICT;
CREATE INDEX core_observation_discovery_date ON core_observation_discovery(basis_date,created_at_ms DESC,discovery_id);
CREATE TRIGGER core_observation_discovery_immutable_update BEFORE UPDATE ON core_observation_discovery
BEGIN SELECT RAISE(ABORT,'core observation discovery is immutable'); END;
CREATE TRIGGER core_observation_discovery_immutable_delete BEFORE DELETE ON core_observation_discovery
BEGIN SELECT RAISE(ABORT,'core observation discovery evidence must be retained'); END;
