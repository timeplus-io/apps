-- Fills the inventory of installs (agentguard_installs) with ag_installs_v2 (timeplus-io/apps#167):
-- the installers are the shared list role_install ("prefix<TAB>ecosystem/kind" per row), and a script
-- install is Download and run as rp-003 reads it, from role_fetch, download_program and role_run.
-- Replaces mv_installs_v4, whose installers were fixed in ag_installs.
CREATE MATERIALIZED VIEW IF NOT EXISTS {{ .DB }}.mv_installs_v5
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
  SELECT e.*, ag_installs_v2(e.cmd_lines, e.cmd_pipelines, e.write_paths, e.content, c.lists['popular_package'],
                        array_map(v -> concat(v, '\t', c.texts[concat('role_install:', v)]), c.lists['role_install']),
                        array_concat(c.lists['role_fetch'], c.lists['download_program']), c.lists['role_run'], c.nums['download_any_url'] > 0) AS found
  FROM (SELECT *, 'rp-004' AS rule_key FROM {{ .DB }}.agentguard_tool_event WHERE event_type = 'tool_invoke') AS e
  JOIN {{ .DB }}.agentguard_rule_config_current AS c ON e.rule_key = c.rule_id
)
ARRAY JOIN found AS i
