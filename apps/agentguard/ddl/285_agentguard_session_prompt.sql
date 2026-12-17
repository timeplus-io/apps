-- What the user last asked in each session (timeplus-io/apps#115). An action that uses a host or
-- a file the user named is the user's idea, not the content's. Written by mv_session_prompt.
CREATE MUTABLE STREAM IF NOT EXISTS {{ .DB }}.agentguard_session_prompt
(
  session_id string,
  at         datetime64(3),
  prompt     string,
  event_id      string
)
PRIMARY KEY (session_id)
