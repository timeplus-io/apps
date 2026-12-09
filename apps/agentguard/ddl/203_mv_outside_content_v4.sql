-- Fills agentguard_outside_content from the results of tool calls, for any agent
-- (timeplus-io/apps#115, #141, #164). Replaces mv_outside_content_v3.
--
-- One part of a call decides that it read outside content (`via`), and the kind and the reference
-- (`source_ref`, "From" on the page) both come from that part, never from another one. What each
-- part recognises is a list of the settings of rp-001 (#164); value_text of a value is its kind:
--   via          decided by                                                  kind               source_ref
--   mcp_issue    an outside tool with a word of outside_issue_word           issue_or_pr        server · tool · owner/repo#number
--   search       a tool with a word of outside_tool of kind web_search        web_search         the query
--   tool_url     the URL a tool was given as its target                       web_fetch          that URL
--   page         a tool with a word of outside_tool of kind web_fetch,         web_fetch          the host of the page, or ''
--                that names no URL
--   named        a tool with a word of outside_tool of any other kind          that kind          the tool
--   mcp          any other tool from outside the agent (role_mcp_form)         mcp_tool_result    server · tool
--   gh           the first segment of an outside_command of kind issue_or_pr  issue_or_pr        owner/repo#number, or that segment
--   curl         a program of role_fetch given a URL that is not local, or     web_fetch          the first such URL
--                any program with outside_any_url
--   command      the first segment of another outside_command                  its kind           that segment
--   file         a file read that matches outside_file                         its kind           that path
-- The first row that applies wins, so `curl … && gh pr view 139` is an issue_or_pr from
-- `gh pr view 139`. `clone`, `instruction` and `readme` are `command` and `file` of the kinds
-- cloned_repo_file and package_readme, as before.
--
-- Only calls that read. A call that writes a file or starts a subagent (a tool of role_internal,
-- the shared list) is never outside content, and a file the call writes is not a file it read.
-- A URL is the target of a tool when it is an argument of its own: ag_tool_extract keeps such a
-- value out of `content`, `tool_args_flat` and `command`, so a URL found in one of those is text (a
-- file body, a prompt, a script), not a target. For a tool named like a fetch the URL may also be
-- repeated in its prompt.
-- A browser tool that names no URL reads the page that is open: the page comes from its result or,
-- failing that, from the last navigation of the session (agentguard_session_page). Browser actions that
-- return no page content are left out by name (`outside_no_content_tool`).
-- A target on this machine (`local_target`) is not outside content, for a tool, a browser page and
-- a command alike. Kinds that are switched off (`outside_source_type`) and content from a trusted
-- source (`trusted_source`: a host with its subdomains, or a text that the reference contains,
-- such as github.com/your-org) are left out. The first 20,000 characters of a result are kept.
CREATE MATERIALIZED VIEW IF NOT EXISTS {{ .DB }}.mv_outside_content_v4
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
             via = 'mcp', 'mcp_tool_result', via = 'named', texts[concat('outside_tool:', named_word)],
             via = 'command', texts[concat('outside_command:', other_cmd[2])], via = 'file', texts[concat('outside_file:', read_file[2])], '') AS source_kind,
    substring_utf8(multi_if(
      via = 'mcp_issue', concat(mcp_server, ' · ', mcp_tool, if(mcp_repo != '' AND mcp_number != '', concat(' · ', mcp_repo, '#', mcp_number), if(mcp_repo != '', concat(' · ', mcp_repo), ''))),
      via = 'search', if(command != '', command, extract(tool_args_flat, '(?m)^(?:q|search|search_query|keywords?)=([^\\n]+)')),
      via = 'tool_url', target_url,
      via = 'page', page_host,
      via = 'mcp', concat(mcp_server, ' · ', mcp_tool),
      via = 'named', tool_name,
      via = 'gh', if(gh_repo != '' AND gh_number != '', concat(gh_repo, '#', gh_number), substring(gh_line, 1, 160)),
      via = 'curl', curl_url,
      via = 'command', substring_utf8(other_cmd[1], 1, 160),
      read_file[1]), 1, 300) AS source_ref,
    multi_if(via = 'tool_url', array_filter(h -> h != '', [lower(if(position(target_url, '://') > 0, domain(target_url), extract(target_url, '^([^/:?#\\s]+)')))]),
             via = 'page', array_filter(h -> h != '', [page_host]),
             via = 'curl', [lower(domain(curl_url))],
             []) AS source_hosts
  FROM (
    SELECT *,
      multi_if(
        has(lists['role_internal'], lower(tool_name)) OR tool_category IN ('agent_internal', 'file_write') OR (command_kind != 'shell' AND length(write_paths) > 0), '',
        mcp_server != '' AND array_exists(w -> position(lower(mcp_tool), lower(w)) > 0, lists['outside_issue_word']), 'mcp_issue',
        array_exists(w -> position(lower(tool_name), lower(w)) > 0, search_words) AND tool_category != 'file_read', 'search',
        target_url != '', if(ag_match_any(target_url, lists['local_target']) != '', '', 'tool_url'),
        command_kind != 'shell' AND fetch_tool,
          if(ag_match_any(tool_name, lists['outside_no_content_tool']) != '' OR (page_url != '' AND ag_match_any(page_url, lists['local_target']) != ''), '', 'page'),
        command_kind != 'shell' AND named_word != '', 'named',
        mcp_server != '', 'mcp',
        gh_line != '', 'gh',
        curl_url != '', 'curl',
        other_cmd[1] != '', 'command',
        read_file[1] != '', 'file',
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
        c.lists AS lists, c.nums AS nums, c.texts AS texts,
        substring(e.result_text, 1, 20000) AS returned,
        -- the words of outside_tool by kind (#164): search, fetch (a page), and any other kind
        array_filter(w -> c.texts[concat('outside_tool:', w)] = 'web_search', c.lists['outside_tool']) AS search_words,
        array_exists(w -> c.texts[concat('outside_tool:', w)] = 'web_fetch' AND position(lower(e.tool_name), lower(w)) > 0, c.lists['outside_tool']) AS fetch_tool,
        array_first(w -> c.texts[concat('outside_tool:', w)] NOT IN ('web_fetch', 'web_search') AND position(lower(e.tool_name), lower(w)) > 0, c.lists['outside_tool']) AS named_word,
        if(e.url != '' AND e.command_kind != 'shell' AND position(e.command, e.url) = 0
             AND (array_exists(w -> c.texts[concat('outside_tool:', w)] = 'web_fetch' AND position(lower(e.tool_name), lower(w)) > 0, c.lists['outside_tool'])
                  OR (position(e.content, e.url) = 0 AND position(e.tool_args_flat, e.url) = 0)),
           e.url, '') AS target_url,
        multi_if(
          extract(e.result_text, '(?m)(?:^- Page URL: |^URL: |Navigated to )(\\S+)') != '', extract(e.result_text, '(?m)(?:^- Page URL: |^URL: |Navigated to )(\\S+)'),
          extract(e.result_text, 'Executed on tabId: (\\d+)') != ''
            AND extract(array_first(t -> starts_with(t, concat(extract(e.result_text, 'Executed on tabId: (\\d+)'), ':')), split_by_string('• tabId ', e.result_text)), '^\\d+: "[^\\n]*" \\("([^"\\n]+)"\\)') != '',
            extract(array_first(t -> starts_with(t, concat(extract(e.result_text, 'Executed on tabId: (\\d+)'), ':')), split_by_string('• tabId ', e.result_text)), '^\\d+: "[^\\n]*" \\("([^"\\n]+)"\\)'),
          pg.url) AS page_url,
        ag_find_in(e.cmd_lines, array_filter(p -> c.texts[concat('outside_command:', p)] = 'issue_or_pr', c.lists['outside_command']))[1] AS gh_line,
        ag_without_matches(
          array_filter(u -> array_exists((p, a) -> (has(c.lists['role_fetch'], p) OR c.nums['outside_any_url'] > 0) AND position(a, u) > 0, e.cmd_seg_program, e.cmd_seg_args), e.urls),
          c.lists['local_target'])[1] AS curl_url,
        ag_find_in(e.cmd_lines, array_filter(p -> c.texts[concat('outside_command:', p)] != 'issue_or_pr', c.lists['outside_command'])) AS other_cmd,
        ag_glob_find(array_filter(p -> NOT has(e.write_paths, p), e.file_paths), c.lists['outside_file']) AS read_file
      FROM (SELECT *, 'rp-001' AS rule_key FROM {{ .DB }}.agentguard_tool_event WHERE event_type = 'tool_complete' AND result_text != '' AND session_id != '') AS e
      JOIN {{ .DB }}.agentguard_rule_config_current AS c ON e.rule_key = c.rule_id
      LEFT JOIN {{ .DB }}.agentguard_session_page AS pg ON e.session_id = pg.session_id
    )
  )
)
WHERE source_kind != ''
  AND has(lists['outside_source_type'], source_kind)
  AND NOT array_exists(t -> array_exists(h -> h = t OR ends_with(h, concat('.', t)), source_hosts) OR (position(t, '/') > 0 AND position(source_ref, t) > 0), lists['trusted_source'])
