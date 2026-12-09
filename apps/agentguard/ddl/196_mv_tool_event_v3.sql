-- Fills agentguard_tool_event: one call of ag_tool_extract_v2 per tool row of agentguard_cim_event,
-- for every agent type. The result of a tool is read only on its tool_complete row.
-- The argument names, the programs that run code, the tools internal to the agent and the name form
-- of an outside tool come from the shared settings (rule_id 'shared', timeplus-io/apps#162), handed
-- over as "key<TAB>value<TAB>text" rows; a saved change applies to the next tool call.
-- `event_id` is the id of the CIM row: the same expression gives it wherever that row is read.
CREATE MATERIALIZED VIEW IF NOT EXISTS {{ .DB }}.mv_tool_event_v3
INTO {{ .DB }}.agentguard_tool_event AS
SELECT
  event_time, event_type, agent_type, agent_id, deployment_id, session_id, run_id, tool_name,
  json_extract_string(x, 'mcp_server')                    AS mcp_server,
  json_extract_string(x, 'mcp_tool')                      AS mcp_tool,
  json_extract_string(x, 'tool_category')                 AS tool_category,
  json_extract_string(x, 'command')                       AS command,
  json_extract_string(x, 'command_kind')                  AS command_kind,
  json_extract(x, 'cmd_programs', 'array(string)')        AS cmd_programs,
  json_extract(x, 'cmd_lines', 'array(string)')           AS cmd_lines,
  json_extract(x, 'cmd_seg_program', 'array(string)')     AS cmd_seg_program,
  json_extract(x, 'cmd_seg_raw', 'array(string)')         AS cmd_seg_raw,
  json_extract(x, 'cmd_seg_args', 'array(string)')        AS cmd_seg_args,
  json_extract(x, 'cmd_seg_op', 'array(string)')          AS cmd_seg_op,
  json_extract(x, 'cmd_seg_depth', 'array(uint8)')        AS cmd_seg_depth,
  json_extract(x, 'cmd_seg_sudo', 'array(bool)')          AS cmd_seg_sudo,
  json_extract(x, 'cmd_pipelines', 'array(string)')       AS cmd_pipelines,
  json_extract(x, 'cmd_pipes', 'array(tuple(string, string))') AS cmd_pipes,
  json_extract_string(x, 'cmd_cwd')                       AS cmd_cwd,
  json_extract(x, 'cmd_env', 'array(string)')             AS cmd_env,
  json_extract(x, 'cmd_code', 'array(string)')            AS cmd_code,
  json_extract_bool(x, 'cmd_parse_ok')                    AS cmd_parse_ok,
  json_extract_string(x, 'url')                           AS url,
  json_extract(x, 'urls', 'array(string)')                AS urls,
  json_extract(x, 'url_hosts', 'array(string)')           AS url_hosts,
  json_extract(x, 'file_paths', 'array(string)')          AS file_paths,
  json_extract(x, 'write_paths', 'array(string)')         AS write_paths,
  json_extract_string(x, 'content')                       AS content,
  json_extract_string(x, 'tool_args_flat')                AS tool_args_flat,
  json_extract_string(x, 'result_text')                   AS result_text,
  tool_success, tool_duration_ms, hook_decision, block_reason, raw_hook_name,
  event_id, tool_call_id
FROM (
  SELECT e.*,
    lower(hex(city_hash64(agent_type, session_id, event_type, to_string(event_time), raw_hook_name, tool_name, raw_event_data))) AS event_id,
    multi_if(json_value(raw_event_data, '$.tool_use_id') != '', json_value(raw_event_data, '$.tool_use_id'),
             json_value(raw_event_data, '$.call_id') != '', json_value(raw_event_data, '$.call_id'),
             json_value(raw_event_data, '$.tool_call_id') != '', json_value(raw_event_data, '$.tool_call_id'),
             json_value(raw_event_data, '$.toolCallId')) AS tool_call_id,
    ag_tool_extract_v2(tool_name, tool_input, if(event_type = 'tool_complete', tool_result, ''),
      -- a list whose values were all deleted is sent as one empty row, so that it reads as empty and not as "use the defaults"
      array_flatten(array_map(k -> if(empty(c.lists[k]), [concat(k, '\t\t')], array_map(v -> concat(k, '\t', v, '\t', c.texts[concat(k, ':', v)]), c.lists[k])),
                              array_filter(k -> position(k, ':') = 0, map_keys(c.lists))))) AS x
  FROM (SELECT *, 'shared' AS rule_key FROM {{ .DB }}.agentguard_cim_event
        WHERE event_type IN ('tool_invoke', 'tool_complete', 'permission_request')) AS e
  JOIN {{ .DB }}.agentguard_rule_config_current AS c ON e.rule_key = c.rule_id
)
