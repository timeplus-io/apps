-- The latest outside content of each session that reads as instructions to an agent
-- (timeplus-io/apps#115). Kept beside agentguard_session_source so that a harmless page read
-- afterwards does not hide it. Written by mv_session_marked_source.
CREATE MUTABLE STREAM IF NOT EXISTS {{ .DB }}.agentguard_session_marked_source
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
