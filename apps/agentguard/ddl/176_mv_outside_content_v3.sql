-- Fills agentguard_outside_content from the results of tool calls, for any agent
-- (timeplus-io/apps#115, #141). Replaces mv_outside_content_v2.
--
-- One part of a call decides that it read outside content (`via`), and the kind and the reference
-- (`source_ref`, "From" on the page) both come from that part, never from another one:
--   via          decided by                                      kind              source_ref
--   mcp_issue    an MCP tool that reads issues or pull requests  issue_or_pr       server · tool · owner/repo#number
--   search       a search tool                                   web_search        the query
--   tool_url     the URL a tool was given as its target          web_fetch         that URL
--   page         a browser or fetch tool that names no URL       web_fetch         the host of the page, or ''
--   mcp          any other MCP tool                              mcp_tool_result   server · tool
--   gh           the first `gh` segment that reads               issue_or_pr       owner/repo#number, or that segment
--   curl         `curl` / `wget` with a URL that is not local    web_fetch         the first such URL
--   clone        `git clone`                                     cloned_repo_file  that segment
--   instruction  an instruction file among the files read        cloned_repo_file  that path
--   readme       a README among the files read                   package_readme    that path
-- The first row that applies wins, so `curl … && gh pr view 139` is an issue_or_pr from
-- `gh pr view 139`.
--
-- Only calls that read. A call that writes a file or starts a subagent is never outside content,
-- and a file the call writes is not a file it read. A URL is the target of a tool when it is an
-- argument of its own: ag_tool_extract keeps such a value out of `content`, `tool_args_flat` and
-- `command`, so a URL found in one of those is text (a file body, a prompt, a script), not a target.
-- For a tool named like a fetch the URL may also be repeated in its prompt.
-- A browser tool that names no URL reads the page that is open: the page comes from its result or,
-- failing that, from the session's last navigation (agentguard_session_page). Browser actions that
-- return no page content are left out by name (`outside_no_content_tool`).
-- A target on this machine (`local_target`) is not outside content, for a tool, a browser page and
-- `curl` alike. Kinds that are switched off (`outside_source_type`) and content from a trusted
-- source (`trusted_source`: a host with its subdomains, or a text that the reference contains,
-- such as github.com/your-org) are left out.
CREATE MATERIALIZED VIEW IF NOT EXISTS {{ .DB }}.mv_outside_content_v3
INTO {{ .DB }}.agentguard_outside_content AS
SELECT
  event_time, agent_type, agent_id, deployment_id, session_id, run_id, tool_name,
  source_kind, source_ref, source_hosts,
  if(nums['signal_instruction_markers'] > 0, ag_match_any(returned, lists['instruction_marker_pattern']), '') AS marker,
  returned AS content,
  event_id
FROM (
  SELECT *,
    multi_if(via IN ('mcp_issue', 'gh'), 'issue_or_pr', via = 'search', 'web_search', via IN ('tool_url', 'page', 'curl'), 'web_fetch',
             via = 'mcp', 'mcp_tool_result', via IN ('clone', 'instruction'), 'cloned_repo_file', via = 'readme', 'package_readme', '') AS source_kind,
    substring(multi_if(
      via = 'mcp_issue', concat(mcp_server, ' · ', mcp_tool, if(mcp_repo != '' AND mcp_number != '', concat(' · ', mcp_repo, '#', mcp_number), if(mcp_repo != '', concat(' · ', mcp_repo), ''))),
      via = 'search', if(command != '', command, extract(tool_args_flat, '(?m)^(?:q|search|search_query|keywords?)=([^\\n]+)')),
      via = 'tool_url', target_url,
      via = 'page', page_host,
      via = 'mcp', concat(mcp_server, ' · ', mcp_tool),
      via = 'gh', if(gh_repo != '' AND gh_number != '', concat(gh_repo, '#', gh_number), substring(gh_line, 1, 160)),
      via = 'curl', curl_url,
      via = 'clone', substring(clone_line, 1, 160),
      via = 'instruction', instruction_path,
      readme_path), 1, 300) AS source_ref,
    multi_if(via = 'tool_url', array_filter(h -> h != '', [lower(if(position(target_url, '://') > 0, domain(target_url), extract(target_url, '^([^/:?#\\s]+)')))]),
             via = 'page', array_filter(h -> h != '', [page_host]),
             via = 'curl', [lower(domain(curl_url))],
             []) AS source_hosts
  FROM (
    SELECT *,
      multi_if(
        tool_category IN ('agent_internal', 'file_write') OR (command_kind != 'shell' AND length(write_paths) > 0), '',
        mcp_server != '' AND match(lower(mcp_tool), 'issue|pull_request|pull|comment|discussion|review'), 'mcp_issue',
        match(lower(tool_name), 'search') AND tool_category != 'file_read', 'search',
        target_url != '', if(ag_match_any(target_url, lists['local_target']) != '', '', 'tool_url'),
        command_kind != 'shell' AND match(lower(tool_name), 'fetch|web_extract|browser|chrome|playwright|puppeteer|navigate'),
          if(ag_match_any(tool_name, lists['outside_no_content_tool']) != '' OR (page_url != '' AND ag_match_any(page_url, lists['local_target']) != ''), '', 'page'),
        mcp_server != '', 'mcp',
        gh_line != '', 'gh',
        curl_url != '', 'curl',
        clone_line != '', 'clone',
        instruction_path != '', 'instruction',
        readme_path != '', 'readme',
        '') AS via,
      lower(domain(page_url)) AS page_host,
      multi_if(extract(gh_line, ' (?:--repo|-R)[ =]([\\w.-]+/[\\w.-]+)') != '', extract(gh_line, ' (?:--repo|-R)[ =]([\\w.-]+/[\\w.-]+)'),
               extract(gh_line, '(?:repos|github\\.com)/([\\w.-]+/[\\w.-]+)')) AS gh_repo,
      multi_if(extract(gh_line, '^gh (?:issue|pr) (?:view|diff|checks) #?(\\d+)(?: |$)') != '', extract(gh_line, '^gh (?:issue|pr) (?:view|diff|checks) #?(\\d+)(?: |$)'),
               extract(gh_line, '/(?:issues|pulls|pull)/(\\d+)')) AS gh_number,
      multi_if(extract(tool_args_flat, '(?m)^owner=([^\\n]+)') != '' AND extract(tool_args_flat, '(?m)^repo=([^\\n]+)') != '',
                 concat(extract(tool_args_flat, '(?m)^owner=([^\\n]+)'), '/', extract(tool_args_flat, '(?m)^repo=([^\\n]+)')),
               extract(tool_args_flat, '(?m)^repo(?:sitory)?=([^\\n]+)')) AS mcp_repo,
      extract(tool_args_flat, '(?m)^(?:issue_number|issueNumber|pull_number|pullNumber|pr_number|number)=(\\d+)$') AS mcp_number
    FROM (
      SELECT e.* EXCEPT (session_id, tool_name, url, event_id), e.session_id AS session_id, e.tool_name AS tool_name, e.url AS url, e.event_id AS event_id,
        c.lists AS lists, c.nums AS nums,
        substring(e.result_text, 1, 20000) AS returned,
        if(e.url != '' AND e.command_kind != 'shell' AND position(e.command, e.url) = 0
             AND (match(lower(e.tool_name), 'fetch|web_extract|browser|chrome|playwright|puppeteer|navigate')
                  OR (position(e.content, e.url) = 0 AND position(e.tool_args_flat, e.url) = 0)),
           e.url, '') AS target_url,
        multi_if(
          extract(e.result_text, '(?m)(?:^- Page URL: |^URL: |Navigated to )(\\S+)') != '', extract(e.result_text, '(?m)(?:^- Page URL: |^URL: |Navigated to )(\\S+)'),
          extract(e.result_text, 'Executed on tabId: (\\d+)') != ''
            AND extract(array_first(t -> starts_with(t, concat(extract(e.result_text, 'Executed on tabId: (\\d+)'), ':')), split_by_string('• tabId ', e.result_text)), '^\\d+: "[^\\n]*" \\("([^"\\n]+)"\\)') != '',
            extract(array_first(t -> starts_with(t, concat(extract(e.result_text, 'Executed on tabId: (\\d+)'), ':')), split_by_string('• tabId ', e.result_text)), '^\\d+: "[^\\n]*" \\("([^"\\n]+)"\\)'),
          pg.url) AS page_url,
        array_first(l -> match(l, '^gh (issue|pr|release|run) (view|list|diff|checks)|^gh api '), e.cmd_lines) AS gh_line,
        ag_without_matches(
          array_filter(u -> array_exists((p, a) -> p IN ('curl', 'wget') AND position(a, u) > 0, e.cmd_seg_program, e.cmd_seg_args), e.urls),
          c.lists['local_target'])[1] AS curl_url,
        array_first(l -> match(l, '^git clone( |$)'), e.cmd_lines) AS clone_line,
        array_first(p -> NOT has(e.write_paths, p) AND match(lower(p), '(^|/)(agents\\.md|claude\\.md|gemini\\.md|\\.cursorrules|\\.windsurfrules|copilot-instructions\\.md)$'), e.file_paths) AS instruction_path,
        array_first(p -> NOT has(e.write_paths, p) AND match(lower(p), '(^|/)readme(\\.[a-z]+)?$'), e.file_paths) AS readme_path
      FROM (SELECT *, 'rp-001' AS rule_key FROM {{ .DB }}.agentguard_tool_event WHERE event_type = 'tool_complete' AND result_text != '' AND session_id != '') AS e
      JOIN {{ .DB }}.agentguard_rule_config_current AS c ON e.rule_key = c.rule_id
      LEFT JOIN {{ .DB }}.agentguard_session_page AS pg ON e.session_id = pg.session_id
    )
  )
)
WHERE source_kind != ''
  AND has(lists['outside_source_type'], source_kind)
  AND NOT array_exists(t -> array_exists(h -> h = t OR ends_with(h, concat('.', t)), source_hosts) OR (position(t, '/') > 0 AND position(source_ref, t) > 0), lists['trusted_source'])
