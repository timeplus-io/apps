-- timeplus-io/apps#217: the SQL of the issue, one statement per file.
-- Start: an action that fits a transition out of state 0 starts a partial match (or is a match, when final).
CREATE MATERIALIZED VIEW IF NOT EXISTS {{ .DB }}.mv_pattern_start INTO {{ .DB }}.agentguard_pattern_match AS
SELECT x.event_time AS event_time, x.session_id AS session_id,
       x.agent_type AS agent_type, x.agent_id AS agent_id, x.deployment_id AS deployment_id, x.run_id AS run_id,
       p.pattern AS pattern, p.to_state AS state, p.final AS final,
       x.event_id AS event_id, x.tool_name AS tool_name, x.call_id AS call_id, x.action AS action, x.segment AS segment,
       [(x.event_id, x.action, x.segment)] AS path,
       map_from_arrays(array_map(k -> concat(to_string(p.to_state), '.', k), map_keys(x.facts)), map_values(x.facts)) AS seen
FROM (SELECT event_time, session_id, agent_type, agent_id, deployment_id, run_id, event_id, tool_name, call_id, action, segment, facts, akey
      -- an action answers to its own name, to any, and to each of its groups
      FROM {{ .DB }}.agentguard_action ARRAY JOIN array_concat([action, 'any'], groups) AS akey) AS x
JOIN {{ .DB }}.agentguard_pattern AS p ON x.akey = p.action
WHERE p.enabled AND p.from_state = 0
  AND array_all(n -> ag_has(x.facts, n), p.needs)
