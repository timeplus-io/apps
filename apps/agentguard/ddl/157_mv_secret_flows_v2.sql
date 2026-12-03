CREATE MATERIALIZED VIEW IF NOT EXISTS {{ .DB }}.mv_secret_flows_v2
INTO {{ .DB }}.agentguard_secret_flows AS
SELECT
  session_id,
  json_extract_string(f, 'fp')     AS fingerprint,
  json_extract_string(f, 'flow')   AS flow,
  json_extract_string(f, 'type')   AS secret_type,
  json_extract_string(f, 'pack')   AS pack,
  json_extract_string(f, 'masked') AS masked,
  json_extract_string(f, 'where')  AS where_found,
  agent_id, deployment_id,
  json_extract_string(event_data, 'agent_type') AS agent_type,
  tool_name,
  detected_at AS last_seen,
  event_id AS last_event_id
FROM {{ .DB }}.agentguard_security_events
ARRAY JOIN json_extract_array_raw(event_data, 'findings') AS f
WHERE rule_id = 'rp-002' AND json_extract_string(event_data, 'flow') != ''
