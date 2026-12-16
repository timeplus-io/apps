-- The rule framework (timeplus-io/apps#198): `facts` on an installed agentguard_tool_event. A fresh install
-- has the column from the start, and this adds nothing.
ALTER STREAM {{ .DB }}.agentguard_tool_event ADD COLUMN IF NOT EXISTS facts map(string, array(string))
