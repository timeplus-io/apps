CREATE MATERIALIZED VIEW IF NOT EXISTS {{ .DB }}.mv_session_marked_source
INTO {{ .DB }}.agentguard_session_marked_source AS
SELECT session_id, event_time AS at, tool_name, source_kind, source_ref, marker, content
FROM {{ .DB }}.agentguard_outside_content
WHERE marker != ''
