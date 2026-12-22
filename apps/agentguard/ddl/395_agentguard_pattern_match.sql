-- timeplus-io/apps#217: the SQL of the issue, one statement per file.
-- Step 2's result: how far each pattern got. A row with final = true is a match; the others are partial matches.
CREATE STREAM IF NOT EXISTS {{ .DB }}.agentguard_pattern_match (
  event_time datetime64(3), session_id string,
  agent_type string, agent_id string, deployment_id string, run_id string,
  pattern string, state uint8, final bool,
  event_id string, tool_name string, call_id string, action string, segment uint8,   -- the action that made this transition
  path array(tuple(string, string, uint8)),                        -- every action so far: (event_id, action, segment)
  seen map(string, array(string))                                  -- the facts of those actions, as '<state>.<fact>'
) SETTINGS event_time_column='event_time'
