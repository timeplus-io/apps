-- Replaces mv_installs_v3, which keeps the ag_installs it started with (timeplus-io/apps#147): that
-- version read the options of the command after `npx` as npx's own (package "." for `npx tsc -p .`),
-- wrote every `npx tool` as a download, a wheel file as a package with no version, and a version
-- range as an exact version. The query is the same; only the function it calls is newer.
CREATE MATERIALIZED VIEW IF NOT EXISTS {{ .DB }}.mv_installs_v4
INTO {{ .DB }}.agentguard_installs AS
SELECT
  event_time, agent_type, agent_id, deployment_id, session_id, run_id, tool_name, raw_hook_name,
  json_extract_string(i, 'ecosystem')   AS ecosystem,
  json_extract_string(i, 'package')     AS package,
  json_extract_string(i, 'version')     AS version,
  json_extract_string(i, 'method')      AS method,
  json_extract_string(i, 'source_kind') AS source_kind,
  json_extract_string(i, 'source')      AS source,
  lower(extract(json_extract_string(i, 'source'), '://(?:[^@/\\s]*@)?([^/:?#\\s]+)')) AS source_host,
  json_extract_bool(i, 'global')        AS is_global,
  json_extract_bool(i, 'sudo')          AS is_sudo,
  json_extract_bool(i, 'yes')           AS is_yes,
  json_extract_string(i, 'lookalike')   AS lookalike,
  json_extract_string(i, 'segment')     AS segment,
  event_id
FROM (
  SELECT e.*, ag_installs(e.cmd_lines, e.cmd_pipelines, e.write_paths, e.content, c.lists['popular_package']) AS found
  FROM (SELECT *, 'rp-004' AS rule_key FROM {{ .DB }}.agentguard_tool_event WHERE event_type = 'tool_invoke') AS e
  JOIN {{ .DB }}.agentguard_rule_config_current AS c ON e.rule_key = c.rule_id
)
ARRAY JOIN found AS i
