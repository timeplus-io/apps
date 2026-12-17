-- Step 3 of the rule framework (timeplus-io/apps#198): a finding for each rule row over a pattern that fits a
-- match of agentguard_pattern_match. The row narrows the match by B's action, the link that held, named by
-- content and B's facts; the conditions on A are the pattern's own.
CREATE MATERIALIZED VIEW IF NOT EXISTS {{ .DB }}.mv_finding_pattern
INTO {{ .DB }}.agentguard_security_events AS
SELECT
  m.event_time AS detected_at, r.rule_id AS rule_id, rl.name AS rule_name, r.row_id AS row_id, r.label AS row_label,
  r.severity AS severity, m.agent_type AS agent_type, m.agent_id AS agent_id, m.deployment_id AS deployment_id,
  m.session_id AS session_id, m.run_id AS run_id, 'pattern' AS hook_name, m.tool_name AS tool_name, m.pattern AS subject,
  concat(r.label, ': ', m.b_action, if(m.b_target != '', concat(' ', m.b_target), ''),
         if(m.link = 'same_call', ' in the same call as ', concat(', ', to_string(m.seconds_after), ' s after ')),
         m.a_action, if(m.a_target != '', concat(' ', m.a_target), '')) AS message,
  m.b_event_id AS event_id, [('first', m.a_event_id), ('then', m.b_event_id)] AS evidence,
  concat('{"subject":', to_json_string(m.pattern), ',"link":', to_json_string(m.link),
         ',"named_by_content":', if(m.named_by_content, 'true', 'false'), ',"seconds_after":', to_string(m.seconds_after),
         ',"a":{"action":', to_json_string(m.a_action), ',"target":', to_json_string(m.a_target), ',"facts":', to_json_string(m.a_facts), '}',
         ',"b":{"action":', to_json_string(m.b_action), ',"target":', to_json_string(m.b_target), ',"facts":', to_json_string(m.b_facts),
         ',"detail":', to_json_string(m.b_detail), '}}') AS event_data
FROM {{ .DB }}.agentguard_pattern_match AS m
JOIN {{ .DB }}.agentguard_rule_row AS r ON m.pattern = r.subject
JOIN {{ .DB }}.agentguard_rule AS rl ON r.rule_id = rl.rule_id
WHERE r.severity != 'off' AND rl.enabled
  AND (empty(r.b_actions) OR has(r.b_actions, m.b_action))
  AND (r.link = '' OR r.link = m.link)
  AND (NOT r.named_by_content OR m.named_by_content)
  AND array_all(f -> has(m.b_facts[f], r.b_where[f]), map_keys(r.b_where))
