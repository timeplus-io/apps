-- Event ids (timeplus-io/apps#124): `last_event_id` on an installed agentguard_secret_flows. A fresh install has
-- the column from the start, and this adds nothing.
ALTER STREAM {{ .DB }}.agentguard_secret_flows ADD COLUMN IF NOT EXISTS last_event_id string
