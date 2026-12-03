-- Event ids (timeplus-io/apps#124): `tool_call_id` on an installed agentguard_tool_event. A fresh install has
-- the column from the start, and this adds nothing.
ALTER STREAM {{ .DB }}.agentguard_tool_event ADD COLUMN IF NOT EXISTS tool_call_id string
