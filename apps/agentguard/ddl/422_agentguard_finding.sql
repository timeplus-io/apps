-- timeplus-io/apps#217: the SQL of the issue, one statement per file.
-- Step 3's result: one finding per rule and event, at the highest severity among the rule's matches on that event.
CREATE STREAM IF NOT EXISTS {{ .DB }}.agentguard_finding (
  event_time datetime64(3), rule_id string, rule_name string, severity string,
  pattern  string, label string,                     -- the pattern that set the severity
  patterns array(tuple(string, string)),             -- every pattern of the rule that matched on this event: (pattern, severity)
  matches  uint32,                                   -- how many matches the finding stands for
  session_id string, agent_type string, agent_id string, deployment_id string, run_id string,
  event_id string, tool_name string, call_id string, action string, target string,
  evidence array(tuple(string, string, uint8)),      -- the actions of the match that set the severity: (event_id, action, segment)
  seen map(string, array(string))                    -- the facts of those actions, as '<state>.<fact>'
) SETTINGS event_time_column='event_time'
