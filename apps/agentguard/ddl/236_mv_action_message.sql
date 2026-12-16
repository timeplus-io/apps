-- Step 1 of the rule framework (timeplus-io/apps#198): one `message` row of agentguard_action per prompt
-- and model reply, with the facts of a message (secret: none or message, and the kinds found), set by
-- ag_actions from the same names as a tool call. `event_id` is the id of the CIM row.
CREATE MATERIALIZED VIEW IF NOT EXISTS {{ .DB }}.mv_action_message
INTO {{ .DB }}.agentguard_action AS
SELECT
  event_time, session_id, agent_type, agent_id, deployment_id, run_id, event_id, '' AS tool_call_id,
  'message' AS phase, '' AS tool_name, 'message' AS action, to_uint8(0) AS segment, cast([], 'array(string)') AS fed_by,
  '' AS target, '' AS matched_by, cast([], 'array(string)') AS keys,
  json_extract(y, 'facts', 'map(string, array(string))') AS facts,
  '' AS content, '' AS detail
FROM (
  SELECT e.* EXCEPT (session_id), e.session_id AS session_id,
    lower(hex(city_hash64(agent_type, session_id, event_type, to_string(event_time), raw_hook_name, tool_name, raw_event_data))) AS event_id,
    ag_actions(event_type, '', substring_utf8(if(event_type = 'user_input', user_message, assistant_message), 1, 60000), '', false, '', vc.conf) AS y
  FROM (SELECT *, 'all' AS vocab_key FROM {{ .DB }}.agentguard_cim_event
        WHERE (event_type = 'user_input' AND user_message != '') OR (event_type = 'llm_response' AND assistant_message != '')) AS e
  JOIN {{ .DB }}.agentguard_vocab_current AS vc ON e.vocab_key = vc.id
)
