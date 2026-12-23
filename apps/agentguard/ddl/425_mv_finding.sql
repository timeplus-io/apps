-- timeplus-io/apps#217: the SQL of the issue, one statement per file.
-- One finding per rule and event: the highest severity among the rule's matches on that event.
-- The matches of one event arrive together, so a 2-second window on arrival time collects them.
-- EMIT TIMEOUT closes the last window when nothing more arrives: a finding does not wait for a later event.
CREATE MATERIALIZED VIEW IF NOT EXISTS {{ .DB }}.mv_finding INTO {{ .DB }}.agentguard_finding AS
SELECT min(m.event_time) AS event_time, m.rule_id AS rule_id, any(m.rule_name) AS rule_name,
       arg_max(m.severity, m.rank) AS severity, arg_max(m.pattern, m.rank) AS pattern, arg_max(m.label, m.rank) AS label,
       array_sort(group_uniq_array((m.pattern, m.severity))) AS patterns, to_uint32(count()) AS matches,
       m.session_id AS session_id, any(m.agent_type) AS agent_type, any(m.agent_id) AS agent_id,
       any(m.deployment_id) AS deployment_id, any(m.run_id) AS run_id,
       m.event_id AS event_id, any(m.tool_name) AS tool_name, arg_max(m.call_id, m.rank) AS call_id, arg_max(m.action, m.rank) AS action,
       arg_max(m.target, m.rank) AS target, arg_max(m.path, m.rank) AS evidence, arg_max(m.seen, m.rank) AS seen
FROM tumble({{ .DB }}.agentguard_rule_match, 2s) AS m
GROUP BY m.window_start, m.rule_id, m.session_id, m.event_id
EMIT TIMEOUT 2s
