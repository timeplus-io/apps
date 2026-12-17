CREATE STREAM IF NOT EXISTS {{ .DB }}.agentguard_security_events
(
  detected_at   datetime64(3),
  rule_id       low_cardinality(string),
  rule_name     low_cardinality(string),
  severity      low_cardinality(string),
  agent_id      string,
  deployment_id low_cardinality(string),
  session_id    string,
  run_id        string,
  hook_name     low_cardinality(string),
  tool_name     string,
  message       string,
  event_data    string,
  event_id      string,
  evidence      array(tuple(string, string)),
  agent_type    low_cardinality(string),
  row_id        low_cardinality(string),
  row_label     string,
  subject       low_cardinality(string)
)
