-- The settings this version of AgentGuard ships with, one row per value (timeplus-io/apps#162).
-- Written again at every install and upgrade (ddl/182 to ddl/187), never by a user. Settings reads
-- it to put a list back to what AgentGuard ships ("Reset list"), and ddl/188 adds from it the
-- shipped values a deployment does not have yet. agentguard_rule_config cannot say this itself: the
-- first edit of a row replaces the `updated_by = 'install'` that marked it as shipped.
CREATE MUTABLE STREAM IF NOT EXISTS {{ .DB }}.agentguard_rule_defaults
(
  rule_id     string,
  key         string,
  value       string,
  value_num   float64 DEFAULT 0,
  value_text  string DEFAULT '',
  form        string DEFAULT '',
  note        string DEFAULT '',
  enabled     bool DEFAULT true,
  updated_at  datetime64(3) DEFAULT now64(3)
)
PRIMARY KEY (rule_id, key, value)
