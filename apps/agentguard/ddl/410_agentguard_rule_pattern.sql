-- timeplus-io/apps#217: the SQL of the issue, one statement per file.
-- The patterns of a rule, and the severity the user gives each one. A pattern can be in more than one rule.
CREATE MUTABLE STREAM IF NOT EXISTS {{ .DB }}.agentguard_rule_pattern (
  rule_id  string,
  pattern  string,
  severity string,             -- info, warning, critical, or off (the rule leaves this pattern out)
  label    string DEFAULT '',  -- what a finding of this pattern is called: 'Lookalike name'
  updated_by string DEFAULT 'default', updated_at datetime64(3) DEFAULT now64(3)
) PRIMARY KEY (rule_id, pattern)
