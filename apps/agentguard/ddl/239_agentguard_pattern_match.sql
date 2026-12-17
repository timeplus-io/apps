-- Step 2 of the rule framework (timeplus-io/apps#198): one row per pair of actions a pattern matched, from
-- mv_pattern_match. One B can match several A (every A inside the window is paired with it), so one
-- event can give several rows; reducing findings is a later, separate step.
--   link              the link that held: same_call, same_file or '' (none)
--   named_by_content  B's target is in what A returned, and the user did not name it in the prompt
--   seconds_after     from A to B
CREATE STREAM IF NOT EXISTS {{ .DB }}.agentguard_pattern_match
(
  event_time       datetime64(3),
  session_id       string,
  agent_type       low_cardinality(string),
  agent_id         string,
  deployment_id    low_cardinality(string),
  run_id           string,
  tool_name        string,
  pattern          low_cardinality(string),
  link             low_cardinality(string),
  named_by_content bool,
  seconds_after    int32,
  a_event_id       string,
  a_action         string,
  a_target         string,
  a_facts          map(string, array(string)),
  b_event_id       string,
  b_action         string,
  b_target         string,
  b_facts          map(string, array(string)),
  b_detail         string
)
