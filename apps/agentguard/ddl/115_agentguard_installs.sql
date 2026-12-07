-- What agents installed (timeplus-io/apps#119): one row per package, MCP server, plugin,
-- extension or downloaded script that a tool call installs or runs, for any agent. This is the
-- bill of materials of a session; rp-004 judges each row. An install that is only mentioned in
-- text (a heredoc, a commit message, an issue body) is not here.
--   method       install | ephemeral_exec (npx pkg@1, npx -y, uvx, dlx) | npx_run (`npx tool`: the
--                project's own copy, or a download when it has none) | mcp_add | plugin_add |
--                extension_add | script (curl … | sh) | lockfile_edit | manifest_install (npm ci, pip -r)
--   source_kind  registry | local_or_registry (npx_run) | custom_index | git | url | script_url | local
--   version      an exact version bare (2.31), a range as typed (>=7.0.1), empty when none was named
--   lookalike    the well-known package this name is one or two edits away from
CREATE STREAM IF NOT EXISTS {{ .DB }}.agentguard_installs
(
  event_time    datetime64(3),
  agent_type    low_cardinality(string),
  agent_id      string,
  deployment_id low_cardinality(string),
  session_id    string,
  run_id        string,
  tool_name     string,
  raw_hook_name low_cardinality(string),
  ecosystem     low_cardinality(string),
  package       string,
  version       string,
  method        low_cardinality(string),
  source_kind   low_cardinality(string),
  source        string,
  source_host   string,
  is_global     bool,
  is_sudo       bool,
  is_yes        bool,
  lookalike     string,
  segment       string,
  event_id      string
)
