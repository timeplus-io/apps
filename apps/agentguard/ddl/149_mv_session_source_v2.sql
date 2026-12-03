CREATE MATERIALIZED VIEW IF NOT EXISTS {{ .DB }}.mv_session_source_v2
INTO {{ .DB }}.agentguard_session_source AS
SELECT session_id, event_time AS at, tool_name, source_kind, source_ref, marker, content, event_id
FROM {{ .DB }}.agentguard_outside_content
