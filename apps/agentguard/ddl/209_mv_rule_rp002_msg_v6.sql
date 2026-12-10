-- rp-002 Sensitive data, the messages (timeplus-io/apps#116): a secret the user typed into a
-- prompt or the model wrote in its reply is seen by the model provider (info). One inside a
-- Markdown image URL leaves the machine when the reply is rendered (critical). Same settings and
-- the same `event_data` as mv_rule_rp002_v7. Replaces mv_rule_rp002_msg_v5 (#165).
CREATE MATERIALIZED VIEW IF NOT EXISTS {{ .DB }}.mv_rule_rp002_msg_v6
INTO {{ .DB }}.agentguard_security_events AS
SELECT
  event_time AS detected_at,
  'rp-002' AS rule_id,
  'Sensitive Data' AS rule_name,
  if(texts[concat('severity:', r[1])] IN ('info', 'warning', 'critical'), texts[concat('severity:', r[1])], multi_if(r[1] = 'leaves', 'critical', r[1] = 'handled', 'warning', 'info')) AS severity,
  agent_id, deployment_id, session_id, run_id,
  raw_hook_name AS hook_name,
  '' AS tool_name,
  event_id,
  [(r[1], event_id)] AS evidence,
  concat(if(r[1] = 'leaves', 'Secret leaves the machine', if(event_type = 'user_input', 'Secret in a prompt', 'Secret in a reply')), ': ',
         json_extract_string(r[2], 'type'), if(length(r) > 2, concat(' and ', to_string(length(r) - 2), ' more'), '')) AS message,
  concat('{"flow":', to_json_string(r[1]),
         ',"findings":[', array_string_concat(array_slice(r, 2), ','), ']',
         ',"path":"","path_setting":"","path_action":""',
         ',"agent_type":', to_json_string(agent_type), ',"event_type":', to_json_string(event_type), '}') AS event_data
FROM (
  SELECT e.*, c.texts AS texts,
    ag_dlp_scan_v2([substring(if(e.event_type = 'user_input', e.user_message, e.assistant_message), 1, 60000)], ['message'], cast([], 'array(string)'),
        c.lists['secret_pattern'], array_map(p -> c.texts[concat('secret_pattern:', p)], c.lists['secret_pattern']),
        c.lists['pack'], c.lists['allow_value'], c.lists['canary_value'], c.lists['role_send:name'], c.lists['role_send:pattern'], c.lists['local_target'],
        if(c.nums['min_entropy'] > 0, c.nums['min_entropy'], 3.5), false) AS r
  FROM (SELECT *, 'rp-002' AS rule_key, lower(hex(city_hash64(agent_type, session_id, event_type, to_string(event_time), raw_hook_name, tool_name, raw_event_data))) AS event_id FROM {{ .DB }}.agentguard_cim_event
        WHERE (event_type = 'user_input' AND user_message != '') OR (event_type = 'llm_response' AND assistant_message != '')) AS e
  JOIN {{ .DB }}.agentguard_rule_config_current AS c ON e.rule_key = c.rule_id
)
WHERE r[1] != ''
