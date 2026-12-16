-- The rule framework (timeplus-io/apps#198): `actions` on an installed agentguard_tool_event. A fresh install
-- has the column from the start, and this adds nothing.
ALTER STREAM {{ .DB }}.agentguard_tool_event ADD COLUMN IF NOT EXISTS actions array(tuple(action string, segment uint8, fed_by array(string), target string, matched_by string, keys array(string), facts map(string, array(string)), detail string))
