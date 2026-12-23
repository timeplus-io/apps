-- timeplus-io/apps#217: the SQL of the issue, one statement per file.
-- The finding as a row of agentguard_security_events, the stream the pages, the dashboards and mv_threats read today.
CREATE MATERIALIZED VIEW IF NOT EXISTS {{ .DB }}.mv_security_event INTO {{ .DB }}.agentguard_security_events AS
SELECT f.event_time AS detected_at, f.rule_id AS rule_id, f.rule_name AS rule_name, f.severity AS severity,
       f.agent_id AS agent_id, f.deployment_id AS deployment_id, f.session_id AS session_id, f.run_id AS run_id, f.agent_type AS agent_type,
       'pattern' AS hook_name, f.tool_name AS tool_name, f.pattern AS row_id, f.label AS row_label, f.action AS subject,
       concat(f.label, ': ', multi_if(f.target != '', f.target, f.tool_name != '', f.tool_name, f.action)) AS message,
       f.event_id AS event_id, array_map(e -> (e.2, e.1), f.evidence) AS evidence,          -- (action, event_id), first to last
       concat('{"pattern":', to_json_string(f.pattern), ',"patterns":', to_json_string(f.patterns), ',"matches":', to_string(f.matches),
              ',"call_id":', to_json_string(f.call_id), ',"path":', to_json_string(f.evidence), ',"seen":', to_json_string(f.seen), '}') AS event_data
FROM {{ .DB }}.agentguard_finding AS f
