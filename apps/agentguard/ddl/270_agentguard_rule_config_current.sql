-- The settings in force, one row per rule, as the rule views join them (timeplus-io/apps#117).
-- Written by task_rule_config_current from agentguard_rule_config every few seconds.
--   lists['deny_command']            the enabled items of a list setting
--   nums['watch_window_minutes']     the number of a single-value setting; nums['key:item'] of an item
--   texts['response_critical']       the text of a single-value setting; texts['key:item'] of an item
-- A key that is absent reads as an empty list, 0 or ''. Rule views treat that as "use the built-in
-- default" where a default exists.
CREATE MUTABLE STREAM IF NOT EXISTS {{ .DB }}.agentguard_rule_config_current
(
  rule_id    string,
  lists      map(string, array(string)),
  nums       map(string, float64),
  texts      map(string, string),
  updated_at datetime64(3) DEFAULT now64(3)
)
PRIMARY KEY (rule_id)
