ALTER TABLE tracking_policy_version ADD COLUMN level_prune_json TEXT NOT NULL DEFAULT '{}'
  CHECK(json_valid(level_prune_json) AND json_type(level_prune_json)='object');

-- NULL marks rounds created before this migration. Their first new replay
-- starts at the current business date rather than at their entry date.
ALTER TABLE tracking_round ADD COLUMN level_prune_state_json TEXT
  CHECK(level_prune_state_json IS NULL OR (json_valid(level_prune_state_json) AND json_type(level_prune_state_json)='object'));
ALTER TABLE tracking_round ADD COLUMN level_prune_silent INTEGER GENERATED ALWAYS AS
  (json_type(coalesce(level_prune_state_json,'{}'),'$.watch') IS 'object') VIRTUAL;
ALTER TABLE tracking_event ADD COLUMN event_code TEXT CHECK(event_code IS NULL OR
  (event_type='note' AND event_code IN ('level_prune_started','level_watch_started','level_recovered',
    'resistance_watch_started','resistance_recovered','resistance_watch_to_level_watch')));
