-- Event ids (timeplus-io/apps#124): `evidence` on an installed agentguard_security_events. A fresh install has
-- the column from the start, and this adds nothing.
ALTER STREAM {{ .DB }}.agentguard_security_events ADD COLUMN IF NOT EXISTS evidence array(tuple(string, string))
