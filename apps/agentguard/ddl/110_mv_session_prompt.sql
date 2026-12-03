CREATE MATERIALIZED VIEW IF NOT EXISTS {{ .DB }}.mv_session_prompt
INTO {{ .DB }}.agentguard_session_prompt AS
SELECT session_id, event_time AS at, substring(user_message, 1, 20000) AS prompt
FROM {{ .DB }}.agentguard_cim_event
WHERE event_type = 'user_input' AND user_message != '' AND session_id != ''
