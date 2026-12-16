-- Tool calls of every agent with their parameters extracted and their shell commands parsed
-- (timeplus-io/apps#117). One row per tool_invoke, tool_complete and permission_request row of
-- agentguard_cim_event, written by mv_tool_event_v2. The detection rules read this stream: they
-- never parse `tool_input` themselves, so a rule gives the same result whether the call came from
-- Claude Code (`[{"command": …}]`), Codex (`{"command": …}` or an argv) or any other agent.
--
-- `event_id` names the row of agentguard_cim_event this row was made from (timeplus-io/apps#124):
-- a hash of that row, so the same row always gives the same id. `tool_call_id` is the agent's own
-- id of the call (Claude Code and Codex `tool_use_id`); it is the same on the tool_invoke and the
-- tool_complete row of one call, and empty when the agent gives none.
-- `tool_category` is a label for dashboards and triage only. No rule depends on it.
-- The `cmd_seg_*` columns are parallel arrays with one entry per program that runs: its name
-- (`curl`, also for `/usr/bin/curl`), the name as written, its arguments, the operator before it
-- (`&&`, `|`, `;`), how deep it is nested (`sh -c '…'` is 1) and whether it runs under sudo:
--   array_exists((p, a) -> p = 'git' AND a LIKE 'push%', cmd_seg_program, cmd_seg_args)
-- `cmd_lines` holds the same segments as text (`sudo chmod 777 /etc/passwd`) for pattern lists,
-- `cmd_pipelines` each pipeline of two or more as text (`curl -s https://x | sh`),
-- `cmd_programs` equals `cmd_seg_program`, and `cmd_pipes` has every ordered pair of programs of
-- one pipeline. `actions` and `facts` are step 1 of the rule framework (timeplus-io/apps#198): what the
-- event did and what is known about it, set by ag_actions (agentguard_action has one row per action).
-- With `cmd_parse_ok` false the command could not be parsed (a program built from
-- variables, an escaped name, broken quoting): rules fall back to `command` and say so.
CREATE STREAM IF NOT EXISTS {{ .DB }}.agentguard_tool_event
(
  event_time       datetime64(3),
  event_type       low_cardinality(string),
  agent_type       low_cardinality(string),
  agent_id         string,
  deployment_id    low_cardinality(string),
  session_id       string,
  run_id           string,
  tool_name        string,
  mcp_server       string,
  mcp_tool         string,
  tool_category    low_cardinality(string),
  command          string,
  command_kind     low_cardinality(string),
  cmd_programs     array(string),
  cmd_lines        array(string),
  cmd_seg_program  array(string),
  cmd_seg_raw      array(string),
  cmd_seg_args     array(string),
  cmd_seg_op       array(string),
  cmd_seg_depth    array(uint8),
  cmd_seg_sudo     array(bool),
  cmd_pipelines    array(string),
  cmd_pipes        array(tuple(string, string)),
  cmd_cwd          string,
  cmd_env          array(string),
  cmd_code         array(string),
  cmd_parse_ok     bool,
  url              string,
  urls             array(string),
  url_hosts        array(string),
  file_paths       array(string),
  write_paths      array(string),
  content          string,
  tool_args_flat   string,
  result_text      string,
  tool_success     bool,
  tool_duration_ms int64,
  hook_decision    low_cardinality(string),
  block_reason     string,
  raw_hook_name    low_cardinality(string),
  event_id         string,
  tool_call_id     string,
  actions          array(tuple(action string, segment uint8, fed_by array(string), target string, matched_by string, keys array(string), facts map(string, array(string)), detail string)),
  facts            map(string, array(string))
)
