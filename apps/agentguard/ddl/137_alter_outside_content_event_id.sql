-- Event ids (timeplus-io/apps#124): `event_id` on an installed agentguard_outside_content. A fresh install has
-- the column from the start, and this adds nothing.
ALTER STREAM {{ .DB }}.agentguard_outside_content ADD COLUMN IF NOT EXISTS event_id string
