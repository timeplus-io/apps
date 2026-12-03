-- The latest outside content of each session (timeplus-io/apps#115): what rp-001 links a risky
-- action to. Written by mv_session_source.
CREATE MUTABLE STREAM IF NOT EXISTS {{ .DB }}.agentguard_session_source
(
  session_id  string,
  at          datetime64(3),
  tool_name   string,
  source_kind string,
  source_ref  string,
  marker      string,
  content     string,
  event_id      string
)
PRIMARY KEY (session_id)
