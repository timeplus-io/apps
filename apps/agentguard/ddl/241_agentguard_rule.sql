-- The rules of the rule framework (timeplus-io/apps#198, step 3): one sentence each; their rows are in
-- agentguard_rule_row. A rule is switched off with enabled = false, never deleted: a deleted row stays in a
-- running view.
CREATE MUTABLE STREAM IF NOT EXISTS {{ .DB }}.agentguard_rule
(
  rule_id    string,
  name       string,
  sentence   string,
  enabled    bool DEFAULT true,
  note       string DEFAULT '',
  updated_by string DEFAULT 'default',
  updated_at datetime64(3) DEFAULT now64(3)
)
PRIMARY KEY (rule_id)
