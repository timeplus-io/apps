-- The page a session's browser is on (timeplus-io/apps#141): the latest URL a browser tool went
-- to or reported. A browser call that names no URL (a snapshot, a click, a script) reads this page,
-- so mv_outside_content_v3 takes the page from here when the call's own result does not say it.
-- Written by mv_session_page. Local pages are kept too: they are how a later call is known to
-- read this machine and not the outside.
CREATE MUTABLE STREAM IF NOT EXISTS {{ .DB }}.agentguard_session_page
(
  session_id  string,
  at          datetime64(3),
  tool_name   string,
  url         string,
  event_id    string
)
PRIMARY KEY (session_id)
