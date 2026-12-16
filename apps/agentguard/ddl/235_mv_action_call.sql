-- Step 1 of the rule framework (timeplus-io/apps#198): one row of agentguard_action per action of a tool
-- call event, from the `actions` mv_tool_event_v4 sets. The facts of the event and of the action are
-- merged, the action's own winning. An install of a package in agentguard_pkg_malicious gets the fact
-- malicious = yes, any other install malicious = no. The first 20,000 characters of what a fetch
-- returned are kept for the patterns that look into it.
CREATE MATERIALIZED VIEW IF NOT EXISTS {{ .DB }}.mv_action_call
INTO {{ .DB }}.agentguard_action AS
SELECT
  x.event_time AS event_time, x.session_id AS session_id, x.agent_type AS agent_type, x.agent_id AS agent_id,
  x.deployment_id AS deployment_id, x.run_id AS run_id, x.event_id AS event_id, x.tool_call_id AS tool_call_id,
  x.phase AS phase, x.tool_name AS tool_name, x.action AS action, x.segment AS segment, x.fed_by AS fed_by,
  x.target AS target, x.matched_by AS matched_by, x.keys AS keys,
  if(x.action = 'install', map_update(x.facts, map_from_arrays(['malicious'], [[if(m.package != '', 'yes', 'no')]])), x.facts) AS facts,
  x.content AS content, x.detail AS detail
FROM (
  SELECT event_time, session_id, agent_type, agent_id, deployment_id, run_id, event_id, tool_call_id,
         if(event_type = 'tool_complete', 'complete', 'invoke') AS phase, tool_name,
         a.action AS action, a.segment AS segment, a.fed_by AS fed_by, a.target AS target, a.matched_by AS matched_by, a.keys AS keys,
         map_update(e.facts, a.facts) AS facts,
         if(a.action = 'fetch', substring_utf8(result_text, 1, 20000), '') AS content, a.detail AS detail,
         if(a.action = 'install', a.facts['ecosystem'][1], '') AS ecosystem
  FROM {{ .DB }}.agentguard_tool_event AS e
  ARRAY JOIN actions AS a
  WHERE event_type IN ('tool_invoke', 'tool_complete')
) AS x
LEFT JOIN {{ .DB }}.agentguard_pkg_malicious AS m ON x.ecosystem = m.ecosystem AND x.target = m.package
