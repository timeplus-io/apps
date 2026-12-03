-- rp-002 Sensitive data (timeplus-io/apps#116). Replaces mv_rule_rp002_v2.
--
-- What is sensitive is decided by the value, not by a name: provider formats (AKIA…, ghp_…, PEM
-- with a key body), key = value pairs whose value looks random and is no placeholder, passwords in
-- connection strings and `-u user:pass`, canary values, and the files that hold credentials.
-- How bad it is depends on where the value goes:
--   seen      a tool returned it: the model provider has it                          info
--   handled   the agent typed it into a tool call or wrote it to a file              warning
--   leaves    a command sends it out, it is in a requested URL, a commit or a post   critical
-- A credential in the login part of a request (`-u`, an Authorization header) goes to the service
-- it is for: that is handled, not leaves.
--
-- It reads agentguard_tool_event: tool results without images and base64 payloads, and tool
-- inputs of every agent (commands, written content, URLs, other arguments). One event per tool
-- row that has a finding, for its highest flow. Messages are read by mv_rule_rp002_msg_v3.
--
-- The query is fixed; its lists are rows of agentguard_rule_config (rule_id 'rp-002'): pack,
-- secret_pattern, allow_value, canary_value, sensitive_path, sensitive_path_ignore,
-- egress_command, local_target, min_entropy, severity:<flow>, response:leaves.
-- `event_data` is the finding and never holds a secret: each value is given by its type, the
-- first 8 hex digits of its SHA-256 (`fp`) and a masked form.
-- Not in this version: a secret written to a file that a later `git push` sends.
CREATE MATERIALIZED VIEW IF NOT EXISTS {{ .DB }}.mv_rule_rp002_v3
INTO {{ .DB }}.agentguard_security_events AS
SELECT
  event_time AS detected_at,
  'rp-002' AS rule_id,
  'Sensitive Data' AS rule_name,
  if(texts[concat('severity:', flow)] != '', texts[concat('severity:', flow)], multi_if(flow = 'leaves', 'critical', flow = 'handled', 'warning', 'info')) AS severity,
  agent_id, deployment_id, session_id, run_id,
  raw_hook_name AS hook_name,
  tool_name,
  concat(multi_if(flow = 'leaves', 'Secret leaves the machine', flow = 'handled', 'Secret handled by the agent', 'Secret seen by the model'), ': ',
         if(length(findings) > 0, concat(json_extract_string(findings[1], 'type'), if(length(findings) > 1, concat(' and ', to_string(length(findings) - 1), ' more'), '')),
            concat('credential file ', path[1]))) AS message,
  concat('{"flow":', to_json_string(flow),
         ',"response":', to_json_string(if(flow = 'leaves', if(texts['response:leaves'] != '', texts['response:leaves'], 'block'), 'alert')),
         ',"findings":[', array_string_concat(findings, ','), ']',
         ',"path":', to_json_string(path[1]), ',"path_setting":', to_json_string(path[2]),
         ',"path_action":', to_json_string(if(path[1] = '', '', if(has(write_paths, path[1]), 'write', 'read'))),
         ',"agent_type":', to_json_string(agent_type), ',"event_type":', to_json_string(event_type), '}') AS event_data
FROM (
  SELECT *,
    array_slice(r, 2) AS findings,
    if(ag_glob_find([p0[1]], lists['sensitive_path_ignore'])[1] = '', p0, ['', '']) AS path,
    multi_if(r[1] = 'leaves', 'leaves',
             r[1] = 'handled' OR (path[1] != '' AND has(write_paths, path[1])), 'handled',
             r[1] = 'seen' OR path[1] != '', 'seen', '') AS flow
  FROM (
    SELECT e.*, c.lists AS lists, c.texts AS texts,
      ag_dlp_scan(
          if(e.event_type = 'tool_complete', [e.result_text], [e.command, e.content, e.tool_args_flat, array_string_concat(e.urls, ' ')]),
          if(e.event_type = 'tool_complete', ['result'], ['command', 'content', 'args', 'url']),
          array_concat(e.cmd_lines, e.cmd_pipelines), c.lists['secret_pattern'],
          array_map(p -> c.texts[concat('secret_pattern:', p)], c.lists['secret_pattern']),
          c.lists['pack'], c.lists['allow_value'], c.lists['canary_value'], c.lists['egress_command'], c.lists['local_target'],
          if(c.nums['min_entropy'] > 0, c.nums['min_entropy'], 3.5)) AS r,
      if(e.event_type = 'tool_invoke', ag_glob_find(e.file_paths, c.lists['sensitive_path']), ['', '']) AS p0
    FROM (SELECT *, 'rp-002' AS rule_key FROM {{ .DB }}.agentguard_tool_event WHERE event_type IN ('tool_invoke', 'tool_complete')) AS e
    JOIN {{ .DB }}.agentguard_rule_config_current AS c ON e.rule_key = c.rule_id
  )
)
WHERE flow != ''
