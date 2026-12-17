-- How well tool calls are understood, per agent type and tool (timeplus-io/apps#117): the tools
-- nobody has categorized (`other`), shell calls where no command was found, and commands the
-- parser gave up on. A new agent or MCP server shows up here first.
CREATE VIEW IF NOT EXISTS {{ .DB }}.v_tool_coverage AS
SELECT
  e.agent_type AS agent_type,
  e.tool_name AS tool_name,
  if(m.tool_category != '', m.tool_category, any(e.tool_category)) AS tool_category,
  count() AS calls,
  count_if(e.tool_category = 'shell' AND e.command = '') AS shell_without_command,
  count_if(e.command_kind = 'shell' AND NOT e.cmd_parse_ok) AS commands_not_parsed,
  min(e.event_time) AS first_seen,
  max(e.event_time) AS last_seen
FROM table({{ .DB }}.agentguard_tool_event) AS e
LEFT JOIN table({{ .DB }}.agentguard_tool_map) AS m ON e.agent_type = m.agent_type AND e.tool_name = m.tool_name
WHERE e.event_type = 'tool_invoke'
GROUP BY e.agent_type, e.tool_name, m.tool_category
