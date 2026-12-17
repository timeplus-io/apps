-- Step 3 of the rule framework (timeplus-io/apps#198): a finding for each rule row over a single action that
-- fits an action of agentguard_action. The settings are joined directly, so a saved row applies to the next
-- action; a row set to off, or a rule switched off, gives nothing.
CREATE MATERIALIZED VIEW IF NOT EXISTS {{ .DB }}.mv_finding_action
INTO {{ .DB }}.agentguard_security_events AS
SELECT
  x.event_time AS detected_at, r.rule_id AS rule_id, rl.name AS rule_name, r.row_id AS row_id, r.label AS row_label,
  r.severity AS severity, x.agent_type AS agent_type, x.agent_id AS agent_id, x.deployment_id AS deployment_id,
  x.session_id AS session_id, x.run_id AS run_id, x.phase AS hook_name, x.tool_name AS tool_name, x.action AS subject,
  concat(r.label, ': ', if(x.target != '', x.target, if(x.tool_name != '', x.tool_name, x.action))) AS message,
  x.event_id AS event_id, [('action', x.event_id)] AS evidence,
  concat('{"subject":', to_json_string(x.action), ',"phase":', to_json_string(x.phase),
         ',"target":', to_json_string(x.target), ',"matched_by":', to_json_string(x.matched_by),
         ',"segment":', to_string(x.segment), ',"fed_by":', to_json_string(x.fed_by),
         ',"keys":', to_json_string(x.keys), ',"facts":', to_json_string(x.facts),
         ',"detail":', to_json_string(x.detail), '}') AS event_data
FROM {{ .DB }}.agentguard_action AS x
JOIN {{ .DB }}.agentguard_rule_row AS r ON x.action = r.subject
JOIN {{ .DB }}.agentguard_rule AS rl ON r.rule_id = rl.rule_id
WHERE r.severity != 'off' AND rl.enabled
  AND array_all(f -> has(x.facts[f], r.b_where[f]), map_keys(r.b_where))
