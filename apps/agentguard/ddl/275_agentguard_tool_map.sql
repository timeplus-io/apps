-- Categories an analyst gave to tools (timeplus-io/apps#117). ag_tool_extract labels every tool by
-- its name and the shape of its arguments; a row here replaces that label in v_tool_coverage and
-- on dashboards. It never changes what the rules check: an unknown tool has its command, URL,
-- paths and content checked like any other.
CREATE MUTABLE STREAM IF NOT EXISTS {{ .DB }}.agentguard_tool_map
(
  agent_type    string,
  tool_name     string,
  tool_category string,
  note          string DEFAULT '',
  updated_by    string DEFAULT 'default',
  updated_at    datetime64(3) DEFAULT now64(3)
)
PRIMARY KEY (agent_type, tool_name)
