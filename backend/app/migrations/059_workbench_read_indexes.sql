-- Keep the expression identical to read_revisions. Terminal receipts span
-- all jobs, including those outside the five most recent activity entries.
CREATE INDEX job_domain_status_finished ON job(
    CASE WHEN kind='source_check' THEN CASE json_extract(parameters_json,'$.operation')
        WHEN 'sector_chart' THEN 'sector_charts' WHEN 'sector_charts' THEN 'sector_charts'
        WHEN 'strategy_batch' THEN 'selection' WHEN 'strategy_batch_tracking' THEN 'tracking_review'
        ELSE 'source_check' END ELSE kind END,
    status,finished_at_ms DESC
);
CREATE INDEX job_status ON job(status);
CREATE INDEX job_activity_time ON job(coalesce(finished_at_ms,created_at_ms),created_at_ms);
CREATE INDEX job_created ON job(created_at_ms);
CREATE INDEX job_operation_created ON job(kind,json_extract(parameters_json,'$.operation'),created_at_ms);

-- A terminal job can still hold a lease and block removal of its strategy.
CREATE INDEX job_unfinished_or_leased ON job(job_id)
    WHERE status NOT IN ('succeeded','no_change','partial','failed','cancelled')
       OR lease_owner IS NOT NULL OR lease_expires_at_ms IS NOT NULL;

CREATE INDEX intraday_capture_receipt
    ON market_intraday_capture(trade_date,slot,snapshot_id,content_sha256);

-- Both latest-event and review probes can test the type without opening
-- evidence rows. Keep the rowid tie-break explicit in the queries.
CREATE INDEX tracking_event_round_time
    ON tracking_event(round_id,business_date,recorded_at_ms,event_type);
