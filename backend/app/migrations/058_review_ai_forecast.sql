-- One opt-in, pre-outcome answer per model and close. Session deletion owns its lifetime.
CREATE TABLE review_ai_forecast (
    trade_date TEXT NOT NULL,
    provider_id TEXT NOT NULL,
    model TEXT NOT NULL,
    message_id TEXT NOT NULL UNIQUE REFERENCES ai_message(message_id) ON DELETE CASCADE,
    payload_json TEXT NOT NULL CHECK(json_valid(payload_json) AND length(payload_json)<=4096),
    content_sha256 TEXT NOT NULL CHECK(length(content_sha256)=64),
    PRIMARY KEY (trade_date, provider_id, model)
) STRICT;

CREATE TRIGGER review_ai_forecast_frozen BEFORE UPDATE ON review_ai_forecast
BEGIN
    SELECT RAISE(ABORT, '首次复盘预测已留存');
END;
