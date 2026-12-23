-- timeplus-io/apps#217: the SQL of the issue, one statement per file.
-- A rule: a name and one sentence. What it finds is said by its patterns, in agentguard_rule_pattern.
CREATE MUTABLE STREAM IF NOT EXISTS {{ .DB }}.agentguard_rule (
  rule_id     string,
  name        string,
  description string,          -- the sentence shown under the name
  enabled     bool DEFAULT true,
  shipped     bool DEFAULT false, note string DEFAULT '', updated_by string DEFAULT 'default', updated_at datetime64(3) DEFAULT now64(3)   -- as in 0.26.2
) PRIMARY KEY (rule_id)
