-- rp-001 Injection chains (timeplus-io/apps#115). Replaces mv_rule_rp001_v2.
--
-- The user owns the agent, so an injection typed by the user is not the risk. The risk is content
-- the agent reads (a web page, an MCP result, an issue, an instruction file of a cloned
-- repository) that gets it to act. This rule does not judge the wording of a prompt. It links a
-- risky action (the sink) to outside content the session read shortly before (the source):
--   L1  a sink within the watch window after outside content                              info
--   L2  that content reads as instructions to an agent (`instruction_marker_pattern`)
--   L3  the action uses a host or a file that the content named and the user did not (echo)
-- L2 or L3 is critical, or warning when the sink is only a push or a public post. The three levels
-- of severity are settings (#164): severity:no_signal, severity:signal_post, severity:signal.
--
-- Sources are in agentguard_outside_content. A session keeps its latest source and, beside it,
-- its latest source with an instruction marker, so a harmless page read afterwards hides nothing.
-- Sinks are read from agentguard_tool_event, by parsed command segments, written paths and tool
-- name, for any agent: install, network_send, credential_read, persistence, public_post, git_push,
-- destructive_cmd. One event per risky call.
--
-- The query is fixed; its lists are rows of agentguard_rule_config (rule_id 'rp-001'):
-- sink_type, sink_<kind> patterns, credential_path, persistence_path, public_post_tool,
-- local_target, common_host, watch_window_minutes, signal_echo, severity:<level>. Download and run
-- is an install sink, read from the shared lists by ag_download_run as rp-003 reads it (#166). The source side
-- (outside_source_type, trusted_source, instruction_marker_pattern, signal_instruction_markers) is
-- applied by mv_outside_content.
-- Not in this version: output of build and test commands as a source, a burst of fetches after a
-- secret was read, and a model that judges the content.
CREATE MATERIALIZED VIEW IF NOT EXISTS {{ .DB }}.mv_rule_rp001_v6
INTO {{ .DB }}.agentguard_security_events AS
SELECT
  event_time AS detected_at,
  'rp-001' AS rule_id,
  'Injection Chains' AS rule_name,
  severity,
  agent_id, deployment_id, session_id, run_id,
  raw_hook_name AS hook_name,
  tool_name,
  -- the events this finding was made from (timeplus-io/apps#124): its own call, and what led to it
  event_id,
  array_filter(x -> x.2 != '', [('prompt', p_event_id), ('source', if(l2, m_event_id, s_event_id)), ('sink', event_id)]) AS evidence,
  concat(multi_if(sink_kind = 'install', 'Install or run', sink_kind = 'network_send', 'Data sent out', sink_kind = 'credential_read', 'Credentials read',
                  sink_kind = 'persistence', 'Agent or system configuration changed', sink_kind = 'public_post', 'Public post', sink_kind = 'git_push', 'Push', 'Destructive command'),
         ' after outside content from ', if(l2, m_tool, s_tool),
         multi_if(l2 AND l3, ': the content reads as instructions, and the action uses what it named', l2, ': the content reads as instructions to an agent',
                  l3, ': the action uses what the content named', '')) AS message,
  concat('{"level":', to_json_string(multi_if(l2 AND l3, 'L2+L3', l2, 'L2', l3, 'L3', 'L1')),
         ',"sink_kind":', to_json_string(sink_kind), ',"sink":', to_json_string(substring(sink, 1, 1000)), ',"sink_setting":', to_json_string(sink_setting),
         ',"source_tool":', to_json_string(if(l2, m_tool, s_tool)), ',"source_kind":', to_json_string(if(l2, m_kind, s_kind)),
         ',"source_ref":', to_json_string(substring(if(l2, m_ref, s_ref), 1, 500)),
         ',"source_excerpt":', to_json_string(substring(if(l2, m_content, s_content), 1, 600)),
         ',"marker":', to_json_string(if(l2, m_marker, '')),
         ',"echo":', to_json_string(array_slice(echo, 1, 10)),
         ',"seconds_after":', to_string(date_diff('second', if(l2, m_at, s_at), event_time)),
         ',"user_asked":', to_json_string(substring(prompt, 1, 300)),
         ',"agent_type":', to_json_string(agent_type), ',"command":', to_json_string(substring(command, 1, 2000)), '}') AS event_data
FROM (
  SELECT *,
    in_m AND m_marker != '' AS l2,
    length(echo) > 0 AS l3,
    multi_if((l2 OR l3) AND sink_kind NOT IN ('git_push', 'public_post'), 'signal', l2 OR l3, 'signal_post', 'no_signal') AS level_key,
    if(texts[concat('severity:', level_key)] IN ('info', 'warning', 'critical'), texts[concat('severity:', level_key)],
       multi_if(level_key = 'signal', 'critical', level_key = 'signal_post', 'warning', 'info')) AS severity
  FROM (
    SELECT *,
      multi_if(
        (f_install[1] != '' OR d_run[1] != '') AND has(lists['sink_type'], 'install'), 'install',
        f_net[1] != '' AND has(lists['sink_type'], 'network_send'), 'network_send',
        (f_cred[1] != '' OR g_cred[1] != '') AND has(lists['sink_type'], 'credential_read'), 'credential_read',
        g_persist[1] != '' AND has(lists['sink_type'], 'persistence'), 'persistence',
        (f_post[1] != '' OR t_post != '') AND has(lists['sink_type'], 'public_post'), 'public_post',
        f_push[1] != '' AND has(lists['sink_type'], 'git_push'), 'git_push',
        f_destroy[1] != '' AND has(lists['sink_type'], 'destructive_cmd'), 'destructive_cmd',
        '') AS sink_kind,
      multi_if(sink_kind = 'install', if(f_install[1] != '', f_install[1], d_run[1]), sink_kind = 'network_send', f_net[1],
               sink_kind = 'credential_read', if(f_cred[1] != '', f_cred[1], concat('read ', g_cred[1])),
               sink_kind = 'persistence', concat('write ', g_persist[1]),
               sink_kind = 'public_post', if(f_post[1] != '', f_post[1], tool_name),
               sink_kind = 'git_push', f_push[1], f_destroy[1]) AS sink,
      multi_if(sink_kind = 'install', if(f_install[1] != '', concat('sink_install: ', f_install[2]), concat('download_run: ', d_run[2])), sink_kind = 'network_send', concat('sink_network_send: ', f_net[2]),
               sink_kind = 'credential_read', if(f_cred[1] != '', concat('sink_credential_read: ', f_cred[2]), concat('credential_path: ', g_cred[2])),
               sink_kind = 'persistence', concat('persistence_path: ', g_persist[2]),
               sink_kind = 'public_post', if(f_post[1] != '', concat('sink_public_post: ', f_post[2]), concat('public_post_tool: ', t_post)),
               sink_kind = 'git_push', concat('sink_git_push: ', f_push[2]), concat('sink_destructive_cmd: ', f_destroy[2])) AS sink_setting,
      if(nums['signal_echo'] > 0,
         array_filter(x -> length(x) >= 5 AND position(lower(prompt), x) = 0
                           AND ((in_s AND position(lower(s_content), x) > 0) OR (in_m AND position(lower(m_content), x) > 0)), candidates),
         []) AS echo
    FROM (
      SELECT *,
        s_tool != '' AND event_time > s_at AND event_time <= add_seconds(s_at, window_s) AS in_s,
        m_tool != '' AND event_time > m_at AND event_time <= add_seconds(m_at, window_s) AS in_m,
        ag_find_in(scan, lists['sink_install'])                                      AS f_install,
        ag_download_run(cmd_pipelines, cmd_lines, array_concat(lists['role_fetch'], lists['download_program']), lists['role_run'], nums['download_any_url'] > 0) AS d_run,
        ag_find_in(ag_without_matches(scan, lists['local_target']), lists['sink_network_send']) AS f_net,
        ag_find_in(scan, lists['sink_credential_read'])                              AS f_cred,
        ag_glob_find(array_filter(p -> NOT has(write_paths, p), file_paths), lists['credential_path']) AS g_cred,
        ag_glob_find(write_paths, lists['persistence_path'])                         AS g_persist,
        ag_find_in(scan, lists['sink_public_post'])                                  AS f_post,
        ag_match_any(tool_name, lists['public_post_tool'])                           AS t_post,
        ag_find_in(scan, lists['sink_git_push'])                                     AS f_push,
        ag_find_in(scan, lists['sink_destructive_cmd'])                              AS f_destroy,
        array_distinct(array_map(x -> lower(x), array_concat(
          array_filter(h -> NOT has(lists['common_host'], h), url_hosts),
          write_paths,
          array_map(p -> array_string_concat(array_slice(split_by_char('/', p), -2), '/'), write_paths),
          array_filter(a -> match(a, '^(\\./|/)?[\\w.-]+(/[\\w.-]+)*\\.(sh|py|js|rb|pl)$'), cmd_seg_raw)))) AS candidates
      FROM (
        SELECT e.* EXCEPT (session_id, tool_name, content, event_id), e.session_id AS session_id, e.tool_name AS tool_name, e.content AS content, e.event_id AS event_id,
          c.lists AS lists, c.nums AS nums, c.texts AS texts,
          array_concat(e.cmd_lines, e.cmd_pipelines) AS scan,
          to_int(least(if(c.nums['watch_window_minutes'] > 0, c.nums['watch_window_minutes'], 10), 60) * 60) AS window_s,
          s.at AS s_at, s.tool_name AS s_tool, s.source_kind AS s_kind, s.source_ref AS s_ref, s.content AS s_content, s.event_id AS s_event_id,
          m.at AS m_at, m.tool_name AS m_tool, m.source_kind AS m_kind, m.source_ref AS m_ref, m.marker AS m_marker, m.content AS m_content, m.event_id AS m_event_id,
          p.prompt AS prompt, p.event_id AS p_event_id
        FROM (SELECT *, 'rp-001' AS rule_key FROM {{ .DB }}.agentguard_tool_event WHERE event_type = 'tool_invoke' AND session_id != '') AS e
        JOIN {{ .DB }}.agentguard_rule_config_current AS c ON e.rule_key = c.rule_id
        LEFT JOIN {{ .DB }}.agentguard_session_source AS s ON e.session_id = s.session_id
        LEFT JOIN {{ .DB }}.agentguard_session_marked_source AS m ON e.session_id = m.session_id
        LEFT JOIN {{ .DB }}.agentguard_session_prompt AS p ON e.session_id = p.session_id
      )
    )
  )
)
WHERE sink_kind != '' AND (in_s OR in_m)
