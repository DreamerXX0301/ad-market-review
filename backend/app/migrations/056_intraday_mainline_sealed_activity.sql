-- The activity ledger and cursor are derived from retained V2 frames.
-- Replaying them applies the same two-day seal criterion to old and new dates.
DELETE FROM intraday_mainline_activity_day;
DELETE FROM intraday_mainline_activity_frame;
