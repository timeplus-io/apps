-- Step 1 of the rule framework (timeplus-io/apps#198): one row per action of an event. Every tool call
-- event has its `call` row and every prompt or model reply its `message` row; the other actions (fetch,
-- run, install, send, post, push, read_secrets, change_startup, weaken_guard, escalate, destroy and the
-- actions users add) are what the event did. The patterns and the rules read this stream.
--   phase     invoke, complete or message. The invoke event has every action of the call; the complete
--             event has call and fetch, with what the call returned
--   segment   the place of the command segment (1 for the first), 0 when the action is not a segment
--   fed_by    the actions of this event whose output it reads (a pipe, `<(…)`, `$(…)`)
--   keys      link keys: 'file:<path>', 'host:<host>', 'package:<ecosystem>:<name>'
--   facts     the facts of the event and of the action, merged (an action's own fact wins)
--   content   the first 20,000 characters of what a fetch returned (complete event only)
CREATE STREAM IF NOT EXISTS {{ .DB }}.agentguard_action
(
  event_time    datetime64(3),
  session_id    string,
  agent_type    low_cardinality(string),
  agent_id      string,
  deployment_id low_cardinality(string),
  run_id        string,
  event_id      string,
  tool_call_id  string,
  phase         low_cardinality(string),
  tool_name     string,
  action        low_cardinality(string),
  segment       uint8,
  fed_by        array(string),
  target        string,
  matched_by    string,
  keys          array(string),
  facts         map(string, array(string)),
  content       string,
  detail        string
)
