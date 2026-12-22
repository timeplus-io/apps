-- timeplus-io/apps#217: the SQL of the issue, one statement per file.
-- A match of a pattern becomes a match of every enabled rule that uses the pattern, at that rule's severity.
CREATE MATERIALIZED VIEW IF NOT EXISTS {{ .DB }}.mv_rule_match INTO {{ .DB }}.agentguard_rule_match AS
SELECT m.event_time AS event_time, rp.rule_id AS rule_id, r.name AS rule_name, m.pattern AS pattern, if(rp.label != '', rp.label, m.pattern) AS label, rp.severity AS severity,
       to_uint8(multi_if(rp.severity = 'critical', 3, rp.severity = 'warning', 2, 1)) AS rank,
       m.session_id AS session_id, m.agent_type AS agent_type, m.agent_id AS agent_id, m.deployment_id AS deployment_id, m.run_id AS run_id,
       m.event_id AS event_id, m.tool_name AS tool_name, m.call_id AS call_id, m.action AS action,
       m.seen[concat(to_string(m.state), '.target')][1] AS target, m.segment AS segment, m.path AS path, m.seen AS seen
FROM {{ .DB }}.agentguard_pattern_match AS m
JOIN {{ .DB }}.agentguard_rule_pattern AS rp ON m.pattern = rp.pattern
JOIN {{ .DB }}.agentguard_rule AS r ON rp.rule_id = r.rule_id
WHERE m.final AND rp.severity != 'off' AND r.enabled
