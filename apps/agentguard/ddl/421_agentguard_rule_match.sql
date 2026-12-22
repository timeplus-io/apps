-- timeplus-io/apps#217: the SQL of the issue, one statement per file.
-- Every match of a pattern that a rule uses, at that rule's severity. One event can give several.
-- No event_time_column: the window of mv_finding runs on arrival time, so it closes without waiting for a later event.
CREATE STREAM IF NOT EXISTS {{ .DB }}.agentguard_rule_match (
  event_time datetime64(3), rule_id string, rule_name string, pattern string, label string, severity string, rank uint8,
  session_id string, agent_type string, agent_id string, deployment_id string, run_id string,
  event_id string, tool_name string, call_id string, action string, target string, segment uint8,
  path array(tuple(string, string, uint8)), seen map(string, array(string))
)
