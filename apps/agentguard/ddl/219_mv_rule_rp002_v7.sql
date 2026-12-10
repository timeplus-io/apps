-- rp-002 Sensitive data (timeplus-io/apps#116). Replaces mv_rule_rp002_v7: the credential files are the
-- shared list credential_path, which Injection chains and Dangerous commands read too (#174).
--
-- What is sensitive is decided by the value, not by a name: provider formats (AKIA…, ghp_…, PEM
-- with a key body), key = value pairs whose value looks random and is no placeholder, passwords in
-- connection strings and `-u user:pass`, canary values, and the files that hold credentials.
-- How bad it is depends on where the value goes:
--   seen      a tool returned it: the model provider has it                          info
--   handled   the agent typed it into a tool call or wrote it to a file              warning
--   leaves    a command sends it out, it is in a requested URL, a commit or a post   critical
-- A credential in the login part of a request (`-u`, an Authorization header) goes to the service
-- it is for: that is handled, not leaves. A value in the arguments of a tool of `send_tool` (a
-- message, a comment, an upload) leaves: "sent by a tool" (#165).
-- A credential file (credential_path, every kind) is read (file_read, info), written (file_written, warning) or
-- given whole to a command that sends (file_sent, critical). The severity of each outcome is a
-- setting, severity:<outcome>; a finding is as serious as its most serious outcome.
--
-- It reads agentguard_tool_event: tool results without images and base64 payloads, and tool
-- inputs of every agent (commands, written content, URLs, other arguments). One event per tool
-- row that has a finding, for its highest flow. Messages are read by mv_rule_rp002_msg_v3.
--
-- The query is fixed; its lists are rows of agentguard_rule_config (rule_id 'rp-002'): pack,
-- secret_pattern, allow_value, canary_value, send_tool, min_entropy, severity:<outcome>, and the shared
-- lists (rule_id 'shared') credential_path, sensitive_path_ignore, local_target and role_send ("Send",
-- names and patterns).
-- `event_data` is the finding and never holds a secret: each value is given by its type, the
-- first 8 hex digits of its SHA-256 (`fp`) and a masked form.
-- Not in this version: a secret written to a file that a later `git push` sends.
CREATE MATERIALIZED VIEW IF NOT EXISTS {{ .DB }}.mv_rule_rp002_v7
INTO {{ .DB }}.agentguard_security_events AS
SELECT
  event_time AS detected_at,
  'rp-002' AS rule_id,
  'Sensitive Data' AS rule_name,
  multi_if(has([sev_find, sev_file], 'critical'), 'critical', has([sev_find, sev_file], 'warning'), 'warning', 'info') AS severity,
  agent_id, deployment_id, session_id, run_id,
  raw_hook_name AS hook_name,
  tool_name,
  -- the events this finding was made from (timeplus-io/apps#124): its own call, and what led to it
  event_id,
  [(flow, event_id)] AS evidence,
  if(length(findings) = 0 AND file_outcome = 'file_sent', concat('Credential file sent: ', path[1]),
    concat(multi_if(flow = 'leaves', 'Secret leaves the machine', flow = 'handled', 'Secret handled by the agent', 'Secret seen by the model'), ': ',
         if(length(findings) > 0, concat(json_extract_string(findings[1], 'type'), if(length(findings) > 1, concat(' and ', to_string(length(findings) - 1), ' more'), '')),
            concat('credential file ', path[1])))) AS message,
  concat('{"flow":', to_json_string(flow),
         ',"findings":[', array_string_concat(findings, ','), ']',
         ',"path":', to_json_string(path[1]), ',"path_setting":', to_json_string(path[2]),
         ',"path_action":', to_json_string(multi_if(path[1] = '', '', file_outcome = 'file_sent', 'send', has(write_paths, path[1]), 'write', 'read')),
         ',"outcome":', to_json_string(if(file_outcome != '' AND (r[1] = '' OR rank_file >= rank_find), file_outcome, r[1])),
         ',"agent_type":', to_json_string(agent_type), ',"event_type":', to_json_string(event_type), '}') AS event_data
FROM (
  SELECT *,
    array_slice(r, 2) AS findings,
    if(ag_glob_find([p0[1]], lists['sensitive_path_ignore'])[1] = '', p0, ['', '']) AS path,
    -- sent: the path is a whole word of a sending segment (or of the pipeline that feeds it), as an argument,
    -- @file, <file or name=@file. Not read: a quoted text with a space in it, and the text of a message option
    -- (-m, --message, --body, --title) up to the next option, since a segment has lost its quotes
    multi_if(path[1] = '', '',
             array_exists(s -> array_exists(w -> replace_regex(replace_regex(w, '[\'"]', ''), '^([A-Za-z0-9_.-]*=)?[@<]?', '') = replace_regex(path[1], '^[@<]', ''),
                                            extract_all(replace_regex(replace_regex(s, '"[^"]* [^"]*"|\'[^\']* [^\']*\'', ' '),
                                                                     '(^| )(-m|--message|--body|--title)[= ][^ -][^ ]*( [^ -][^ ]*)*', ' '), '[^ ]+')), sends), 'file_sent',
             has(write_paths, path[1]), 'file_written', 'file_read') AS file_outcome,
    multi_if(r[1] = 'leaves' OR file_outcome = 'file_sent', 'leaves',
             r[1] = 'handled' OR file_outcome = 'file_written', 'handled',
             r[1] = 'seen' OR path[1] != '', 'seen', '') AS flow,
    if(r[1] = '', '', if(texts[concat('severity:', r[1])] IN ('info', 'warning', 'critical'), texts[concat('severity:', r[1])], multi_if(r[1] = 'leaves', 'critical', r[1] = 'handled', 'warning', 'info'))) AS sev_find,
    if(file_outcome = '', '', if(texts[concat('severity:', file_outcome)] IN ('info', 'warning', 'critical'), texts[concat('severity:', file_outcome)],
       multi_if(file_outcome = 'file_sent', 'critical', file_outcome = 'file_written', 'warning', 'info'))) AS sev_file,
    multi_if(sev_find = 'critical', 3, sev_find = 'warning', 2, sev_find = 'info', 1, 0) AS rank_find,
    multi_if(sev_file = 'critical', 3, sev_file = 'warning', 2, sev_file = 'info', 1, 0) AS rank_file
  FROM (
    SELECT e.*, c.lists AS lists, c.texts AS texts,
      ag_dlp_scan_v2(
          if(e.event_type = 'tool_complete', [e.result_text], [e.command, e.content, e.tool_args_flat, array_string_concat(e.urls, ' ')]),
          if(e.event_type = 'tool_complete', ['result'], ['command', 'content', 'args', 'url']),
          array_concat(e.cmd_lines, e.cmd_pipelines), c.lists['secret_pattern'],
          array_map(p -> c.texts[concat('secret_pattern:', p)], c.lists['secret_pattern']),
          c.lists['pack'], c.lists['allow_value'], c.lists['canary_value'], c.lists['role_send:name'], c.lists['role_send:pattern'], c.lists['local_target'],
          if(c.nums['min_entropy'] > 0, c.nums['min_entropy'], 3.5),
          e.event_type = 'tool_invoke' AND ag_match_any(e.tool_name, c.lists['send_tool']) != '') AS r,
      if(e.event_type = 'tool_invoke', ag_sends(array_concat(e.cmd_lines, e.cmd_pipelines), c.lists['role_send:name'], c.lists['role_send:pattern'], c.lists['local_target']), []) AS sends,
      if(e.event_type = 'tool_invoke', ag_glob_find(e.file_paths, c.lists['credential_path']), ['', '']) AS p0
    FROM (SELECT *, 'rp-002' AS rule_key FROM {{ .DB }}.agentguard_tool_event WHERE event_type IN ('tool_invoke', 'tool_complete')) AS e
    JOIN {{ .DB }}.agentguard_rule_config_current AS c ON e.rule_key = c.rule_id
  )
)
WHERE flow != ''
