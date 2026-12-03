-- Fills agentguard_outside_content from the results of tool calls. The kind comes from the call
-- itself (its URL, MCP server, programs and paths), for any agent. A `curl` to this machine is
-- not outside content. Kinds that are switched off
-- (`outside_source_type`) and content from a trusted source (`trusted_source`: a host with its
-- subdomains, or a text that the reference contains, such as github.com/your-org) are left out.
CREATE MATERIALIZED VIEW IF NOT EXISTS {{ .DB }}.mv_outside_content_v2
INTO {{ .DB }}.agentguard_outside_content AS
SELECT
  event_time, agent_type, agent_id, deployment_id, session_id, run_id, tool_name,
  source_kind, source_ref, url_hosts AS source_hosts,
  if(nums['signal_instruction_markers'] > 0, ag_match_any(returned, lists['instruction_marker_pattern']), '') AS marker,
  returned AS content,
  event_id
FROM (
  SELECT e.*, c.lists AS lists, c.nums AS nums,
    substring(e.result_text, 1, 20000) AS returned,
    multi_if(e.url != '', e.url, length(e.file_paths) > 0, e.file_paths[1], substring(e.command, 1, 300)) AS source_ref,
    multi_if(
      e.mcp_server != '' AND match(lower(e.mcp_tool), 'issue|pull_request|pull|comment|discussion|review'), 'issue_or_pr',
      match(lower(e.tool_name), 'search'), 'web_search',
      e.url != '' AND e.command_kind != 'shell', 'web_fetch',
      match(lower(e.tool_name), 'fetch|browser|chrome|playwright|navigate|web_extract'), 'web_fetch',
      e.mcp_server != '', 'mcp_tool_result',
      array_exists(l -> match(l, '^gh (issue|pr|release|run) (view|list|diff|checks)|^gh api '), e.cmd_lines), 'issue_or_pr',
      has_any(e.cmd_programs, ['curl', 'wget'])
        AND array_exists(h -> NOT match(h, '^(localhost|127\\.0\\.0\\.1|0\\.0\\.0\\.0|\\[::1\\]|host\\.docker\\.internal)$'), e.url_hosts), 'web_fetch',
      array_exists(l -> match(l, '^git clone( |$)'), e.cmd_lines), 'cloned_repo_file',
      array_exists(p -> match(lower(p), '(^|/)(agents\\.md|claude\\.md|gemini\\.md|\\.cursorrules|\\.windsurfrules|copilot-instructions\\.md)$'), e.file_paths), 'cloned_repo_file',
      array_exists(p -> match(lower(p), '(^|/)readme(\\.[a-z]+)?$'), e.file_paths), 'package_readme',
      '') AS source_kind
  FROM (SELECT *, 'rp-001' AS rule_key FROM {{ .DB }}.agentguard_tool_event WHERE event_type = 'tool_complete' AND result_text != '' AND session_id != '') AS e
  JOIN {{ .DB }}.agentguard_rule_config_current AS c ON e.rule_key = c.rule_id
)
WHERE source_kind != ''
  AND has(lists['outside_source_type'], source_kind)
  AND NOT array_exists(t -> array_exists(h -> h = t OR ends_with(h, concat('.', t)), url_hosts) OR (position(t, '/') > 0 AND position(source_ref, t) > 0), lists['trusted_source'])
