-- The rules of the rule framework (timeplus-io/apps#198, step 3): a name each; their rows are in
-- agentguard_rule_row, and only those say what a rule finds. `description` is a note shown under the name: of a
-- rule AgentGuard ships (`shipped`) it describes the rows that ship and the page does not edit it (#213). A rule is switched off with enabled = false, never deleted: a deleted row stays in a
-- running view.
CREATE MUTABLE STREAM IF NOT EXISTS {{ .DB }}.agentguard_rule
(
  rule_id    string,
  name       string,
  description string DEFAULT '',
  shipped    bool DEFAULT false,
  enabled    bool DEFAULT true,
  note       string DEFAULT '',
  updated_by string DEFAULT 'default',
  updated_at datetime64(3) DEFAULT now64(3)
)
PRIMARY KEY (rule_id)
