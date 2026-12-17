-- The settings of the detection rules, as data (timeplus-io/apps#117). A rule's view has a fixed
-- query and reads its lists, thresholds, toggles and responses from here while it runs, so saving
-- a setting is an insert into this stream: no view is recreated, nothing is paused.
--
-- A list setting is one row per item (`key` = 'trusted_source', `value` = 'docs.python.org'); an
-- item may carry a number or a text of its own (`key` = 'tier_response', `value` = 'privilege',
-- `value_text` = 'ask'). A single-value setting is one row with `value` = '' and the number in
-- `value_num` (a toggle is 1 or 0) or the text in `value_text`. `enabled` = false takes an item
-- out and keeps its history. Only rows with `scope` = '*' are applied; other scopes are kept for
-- per-deployment and per-agent settings.
-- `form` is how a value of a list is written (#162): 'name', 'path' or 'pattern'; '' is the form
-- the list has always had. rule_id 'shared' holds the lists several rules use.
CREATE MUTABLE STREAM IF NOT EXISTS {{ .DB }}.agentguard_rule_config
(
  rule_id     string,
  key         string,
  value       string,
  value_num   float64 DEFAULT 0,
  value_text  string DEFAULT '',
  form        string DEFAULT '',
  scope       string DEFAULT '*',
  enabled     bool DEFAULT true,
  note        string DEFAULT '',
  revision    uint64 DEFAULT 1,
  updated_by  string DEFAULT 'default',
  updated_at  datetime64(3) DEFAULT now64(3)
)
PRIMARY KEY (rule_id, key, value, scope)
