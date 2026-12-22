-- timeplus-io/apps#217: the SQL of the issue, one statement per file.
-- Parse: one event becomes its parts. ag_tool_extract (the shipped JavaScript function) reads the tool's input, ag_scan
-- (JavaScript, made of the shipped ag_installs.js and ag_dlp.js) finds packages and secrets; everything else is SQL.
CREATE MATERIALIZED VIEW IF NOT EXISTS {{ .DB }}.mv_call INTO {{ .DB }}.agentguard_call AS
SELECT event_time, session_id, agent_type, agent_id, deployment_id, run_id, event_id, event_type, tool_name,
  -- the tool call: the agent's own id of it, the same on the call and on its result; else this event
  multi_if(tool_name = '', '', agent_call_id != '', agent_call_id, event_id) AS call_id,
  prompt, turn,
  multi_if(event_type = 'permission_denied', 'denied', event_type != 'tool_complete', '', tool_success, 'ran', hook_decision IN ('deny', 'block'), 'blocked', 'failed') AS outcome,
  array_map(t -> t.1, parts) AS part_kind, array_map(t -> t.2, parts) AS part_text, array_map(t -> t.3, parts) AS part_seg, array_map(t -> t.4, parts) AS part_facts,
  -- what feeds a segment: everything before it in its pipe, and the commands inside its own $(...), <(...) or backticks
  array_map(i -> array_map(j -> to_uint8(j), array_concat(
    array_filter(j -> j < i AND array_all(k -> seg_op[k] = '|' AND seg_depth[k] = seg_depth[k - 1], range(j + 1, i + 1)), array_enumerate(seg_op)),
    array_filter(j -> j > i AND match(seg_line[i], '[$<][(]|`') AND seg_depth[j] = seg_depth[i] + 1
                      AND array_all(k -> seg_depth[k] > seg_depth[i], range(i + 1, j + 1)), array_enumerate(seg_op)))), array_enumerate(seg_op)) AS fed
FROM (
  SELECT *,
    array_map(t -> (t.1, t.2, t.3, cast([], 'array(string)')), array_concat(
      [('event', event_type, to_uint8(0))],
      if(tool_name != '', [('tool', tool_name, to_uint8(0))], []),
      if(mcp_server != '', [('mcp', mcp_server, to_uint8(0))], []),
      array_map(v -> ('env', v, to_uint8(if(length(seg_line) > 0, 1, 0))), env),
      array_map((p, i) -> ('program', p, to_uint8(i)), seg_program, array_enumerate(seg_program)),
      array_filter(t -> position(t.2, '/') > 0, array_map((r, i) -> ('script', r, to_uint8(i)), seg_raw, array_enumerate(seg_raw))),   -- a program given by its path: ./build.sh
      array_map((l, i) -> ('line', l, to_uint8(i)), seg_line, array_enumerate(seg_line)),
      -- a host, a file or inline code belongs to every segment whose line names it
      array_flatten(array_map(h -> array_map(i -> ('host', h, to_uint8(i)), ag_segments_of(h, seg_line)), hosts)),
      array_flatten(array_map(f -> array_map(i -> ('reads', f, to_uint8(i)), ag_segments_of(f, seg_line)), array_filter(f -> NOT has(writes, f), files))),
      -- a file that a request sends: -d @file, -F name=@file
      array_flatten(array_map((l, i) -> array_map(f -> ('reads', f, to_uint8(i)), extract_all(l, '(?:-d|--data[a-z-]*|-F|--form|--json)[ =]?["\']?(?:[A-Za-z0-9_.-]+=)?@([^ "\';,-][^ "\';,]*)')), seg_line, array_enumerate(seg_line))),
      array_flatten(array_map(f -> array_map(i -> ('writes', f, to_uint8(i)), ag_segments_of(f, seg_line)), writes)),
      array_map(a -> (concat('arg:', a.1), a.2, to_uint8(0)), array_filter(a -> length(seg_line) = 0 OR position(a.2, seg_line[1]) = 0, args)),
      array_flatten(array_map(c -> array_map(i -> ('code', c, to_uint8(i)), ag_segments_of(c, seg_line)), code)),
      if(result != '', [('result', result, to_uint8(0))], []),
      if(message != '', [('text', message, to_uint8(0))], [])
    )) AS sql_parts,
    -- what no pattern can find: the packages an event installs, and the secrets in it
    array_concat(sql_parts, json_extract(ag_scan(event_type, x, message, scan_lists), 'array(tuple(string, string, uint8, array(string)))')) AS parts
  FROM (
    SELECT e.event_time AS event_time, e.session_id AS session_id, e.agent_type AS agent_type, e.agent_id AS agent_id, e.deployment_id AS deployment_id, e.run_id AS run_id, e.event_type AS event_type,
      e.tool_name AS tool_name, e.tool_success AS tool_success, e.hook_decision AS hook_decision,
      -- the id of the event: the expression every view and page of the app uses
      lower(hex(city_hash64(e.agent_type, e.session_id, e.event_type, to_string(e.event_time), e.raw_hook_name, e.tool_name, e.raw_event_data))) AS event_id,
      multi_if(json_value(e.raw_event_data, '$.tool_use_id') != '', json_value(e.raw_event_data, '$.tool_use_id'),
               json_value(e.raw_event_data, '$.call_id') != '', json_value(e.raw_event_data, '$.call_id'),
               json_value(e.raw_event_data, '$.tool_call_id') != '', json_value(e.raw_event_data, '$.tool_call_id'),
               json_value(e.raw_event_data, '$.toolCallId')) AS agent_call_id,
      p.prompt AS prompt, p.event_id AS turn,   -- a turn is named by the prompt that starts it
      vc.scan AS scan_lists,
      ag_tool_extract(e.tool_name, e.tool_input, if(e.event_type = 'tool_complete', e.tool_result, ''), vc.parse) AS x,
      json_extract(x, 'cmd_seg_program', 'array(string)') AS seg_program,
      array_slice(json_extract(x, 'cmd_lines', 'array(string)'), 1, length(seg_program)) AS seg_line,
      json_extract(x, 'cmd_seg_raw', 'array(string)') AS seg_raw,
      json_extract(x, 'cmd_seg_op', 'array(string)') AS seg_op,
      json_extract(x, 'cmd_seg_depth', 'array(uint8)') AS seg_depth,
      json_extract(x, 'url_hosts', 'array(string)') AS hosts,
      json_extract(x, 'file_paths', 'array(string)') AS files,
      json_extract(x, 'write_paths', 'array(string)') AS writes,
      json_extract(x, 'cmd_code', 'array(string)') AS code,
      json_extract(x, 'cmd_env', 'array(string)') AS env,
      json_extract_string(x, 'mcp_server') AS mcp_server,
      json_extract_string(x, 'result_text') AS result,
      json_extract_keys_and_values(if(starts_with(e.tool_input, '['), json_extract_array_raw(e.tool_input)[1], e.tool_input), 'string') AS args,
      substring_utf8(multi_if(e.event_type = 'user_input', e.user_message, e.event_type = 'llm_response', e.assistant_message, ''), 1, 60000) AS message
    FROM (SELECT *, 'all' AS k FROM {{ .DB }}.agentguard_cim_event
          WHERE event_type IN ('tool_invoke', 'tool_complete', 'permission_denied', 'user_input', 'llm_response')) AS e
    JOIN {{ .DB }}.agentguard_vocab_current AS vc ON e.k = vc.id
    LEFT JOIN {{ .DB }}.agentguard_session_prompt AS p ON e.session_id = p.session_id
  )
)
