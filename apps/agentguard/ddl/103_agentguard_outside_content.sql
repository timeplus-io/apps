-- Outside content that entered a session (timeplus-io/apps#115): what a tool returned from the
-- web, an MCP server, an issue or pull request, or an instruction file or README of a repository.
-- This is where an indirect prompt injection comes from. `marker` is the instruction marker of
-- rp-001 that the content matched, if any: text that reads as instructions to an agent.
CREATE STREAM IF NOT EXISTS {{ .DB }}.agentguard_outside_content
(
  event_time    datetime64(3),
  agent_type    low_cardinality(string),
  agent_id      string,
  deployment_id low_cardinality(string),
  session_id    string,
  run_id        string,
  tool_name     string,
  source_kind   low_cardinality(string),
  source_ref    string,
  source_hosts  array(string),
  marker        string,
  content       string,
  event_id      string
)
