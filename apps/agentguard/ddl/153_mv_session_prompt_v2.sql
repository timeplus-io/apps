CREATE MATERIALIZED VIEW IF NOT EXISTS {{ .DB }}.mv_session_prompt_v2
INTO {{ .DB }}.agentguard_session_prompt AS
SELECT session_id, event_time AS at, substring(user_message, 1, 20000) AS prompt,
  lower(hex(city_hash64(agent_type, session_id, event_type, to_string(event_time), raw_hook_name, tool_name, raw_event_data))) AS event_id
FROM {{ .DB }}.agentguard_cim_event
WHERE event_type = 'user_input' AND user_message != '' AND session_id != ''
