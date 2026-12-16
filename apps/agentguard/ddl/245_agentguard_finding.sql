-- The findings of the rule framework (timeplus-io/apps#198, step 3): one row per rule row that fits an action
-- (mv_finding_action) or a pattern match (mv_finding_pattern). One event can give several; reducing them is
-- a later, separate step. While the framework is checked against the four rule views, its findings are kept
-- here, beside agentguard_security_events, which the Threat Monitoring page reads.
--   subject     the action or pattern of the row
--   evidence    [('first', id of A), ('then', id of B)] for a pattern, [('then', id)] for an action
--   event_data  JSON: subject, phase, the action (or A and B) with target, facts and keys, the link, detail
CREATE STREAM IF NOT EXISTS {{ .DB }}.agentguard_finding
(
  detected_at   datetime64(3),
  rule_id       low_cardinality(string),
  rule_name     low_cardinality(string),
  row_id        low_cardinality(string),
  row_label     string,
  severity      low_cardinality(string),
  agent_type    low_cardinality(string),
  agent_id      string,
  deployment_id low_cardinality(string),
  session_id    string,
  run_id        string,
  tool_name     string,
  subject       low_cardinality(string),
  message       string,
  event_id      string,
  evidence      array(tuple(string, string)),
  event_data    string
)
