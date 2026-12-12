-- 原有采样授权没有节奏记录，始终按手动池、五分钟执行。恢复副本撤销授权时也会更新 sampling_revision。
CREATE TABLE core_manual_sampling_policy (
    sampling_revision INTEGER PRIMARY KEY REFERENCES core_manual_settings_revision(revision),
    interval_minutes INTEGER NOT NULL CHECK(interval_minutes IN (1,5)),
    include_hot INTEGER NOT NULL CHECK(include_hot IN (0,1))
) STRICT;
CREATE TRIGGER core_manual_policy_immutable_update BEFORE UPDATE ON core_manual_sampling_policy
BEGIN SELECT RAISE(ABORT,'sampling policy is immutable'); END;
CREATE TRIGGER core_manual_policy_immutable_delete BEFORE DELETE ON core_manual_sampling_policy
BEGIN SELECT RAISE(ABORT,'sampling policy must be retained'); END;

-- 仅唯一 worker 在有效窗口按本地已知证据冻结。不会修改手动池、竞价、策略或跟踪。
CREATE TABLE core_manual_hot_snapshot (
    roster_id TEXT PRIMARY KEY CHECK(length(roster_id)=64),
    trade_date TEXT NOT NULL CHECK(date(trade_date,'+0 days') IS trade_date),
    sampling_revision INTEGER NOT NULL REFERENCES core_manual_sampling_policy(sampling_revision),
    input_sha256 TEXT NOT NULL CHECK(length(input_sha256)=64),
    recorded_at_ms INTEGER NOT NULL CHECK(recorded_at_ms>0),
    payload_json TEXT NOT NULL CHECK(json_valid(payload_json) AND length(CAST(payload_json AS BLOB))<=131072),
    UNIQUE(trade_date,sampling_revision,input_sha256)
) STRICT;
CREATE INDEX core_manual_hot_day ON core_manual_hot_snapshot(trade_date,recorded_at_ms);
CREATE TRIGGER core_manual_hot_immutable_update BEFORE UPDATE ON core_manual_hot_snapshot
BEGIN SELECT RAISE(ABORT,'hot observation scope is immutable'); END;
CREATE TRIGGER core_manual_hot_immutable_delete BEFORE DELETE ON core_manual_hot_snapshot
BEGIN SELECT RAISE(ABORT,'hot observation scope must be retained'); END;

-- 复用当前批次和留样契约。原样拷贝旧版本，保留原范围、唯一时隙、时限与不可变校验。
DROP TRIGGER core_observation_sample_immutable_update;
DROP TRIGGER core_observation_sample_immutable_delete;
DROP TRIGGER core_observation_sample_batch_frozen;
DROP INDEX core_observation_sample_batch_day;
DROP INDEX core_observation_sample_instrument;
ALTER TABLE core_observation_sample RENAME TO core_observation_sample_before_cadence;
ALTER TABLE core_observation_sample_batch RENAME TO core_observation_sample_batch_before_cadence;

CREATE TABLE core_observation_sample_batch (
    batch_id TEXT PRIMARY KEY,
    job_id TEXT NOT NULL UNIQUE REFERENCES job(job_id),
    trade_date TEXT NOT NULL CHECK(date(trade_date,'+0 days') IS trade_date),
    slot_key TEXT NOT NULL,
    scheduled_at_ms INTEGER NOT NULL,
    deadline_at_ms INTEGER NOT NULL CHECK(deadline_at_ms>scheduled_at_ms AND deadline_at_ms-scheduled_at_ms<=20000),
    config_revision INTEGER NOT NULL CHECK(config_revision>=1),
    requested_count INTEGER NOT NULL CHECK(requested_count BETWEEN 1 AND
        CASE sampling_version WHEN 'core-observation-sampling-pilot-v1' THEN 5 ELSE 100 END),
    status TEXT NOT NULL CHECK(status IN ('queued','running','succeeded','partial','skipped','failed')),
    capture_json TEXT CHECK(capture_json IS NULL OR (json_valid(capture_json) AND length(CAST(capture_json AS BLOB))<=
        CASE sampling_version WHEN 'core-observation-sampling-pilot-v1' THEN 524288 ELSE 1048576 END)),
    completed_at_ms INTEGER,
    reason TEXT,
    sampling_version TEXT NOT NULL DEFAULT 'core-observation-sampling-pilot-v1' CHECK(sampling_version IN (
        'core-observation-sampling-pilot-v1','core-observation-manual-5m-v1','core-observation-manual-1m-v1')),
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
    config_revision,requested_count,status,capture_json,completed_at_ms,reason,sampling_version)
SELECT batch_id,job_id,trade_date,slot_key,scheduled_at_ms,deadline_at_ms,
    config_revision,requested_count,status,capture_json,completed_at_ms,reason,sampling_version
FROM core_observation_sample_batch_before_cadence;
INSERT INTO core_observation_sample SELECT * FROM core_observation_sample_before_cadence;
DROP TABLE core_observation_sample_before_cadence;
DROP TABLE core_observation_sample_batch_before_cadence;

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
