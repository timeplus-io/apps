-- timeplus-io/apps#217: the SQL of the issue, one statement per file.
-- Step 1's result: one row per action of an event.
CREATE STREAM IF NOT EXISTS {{ .DB }}.agentguard_action (
  event_time datetime64(3), session_id string,
  agent_type string, agent_id string, deployment_id string, run_id string,   -- who ran it, kept for investigation
  event_id string, tool_name string,
  call_id string,                                                             -- the tool call this row belongs to: all its segments and its result share it
  action string, groups array(string), segment uint8, matched_by string,
  facts map(string, array(string))
) SETTINGS event_time_column='event_time'
