-- Replaces mv_cim_claudecode_v3 (#80). It reads from now on, so an upgrade does not write the
-- stored rows again. What is new:
-- - A model request gives an `llm_request` row at its start and an `llm_response` row at its end,
--   as mv_cim_codex_v2 does for Codex. Both come from one `llm_call` row, which the plugin (0.7.0 or
--   later) writes for each request when the turn ends, or when a sub-agent ends. So the two rows
--   arrive late, stamped with the times of the request. A row without `duration_ms` (older Claude
--   Code versions) gives both rows the time of the response.
-- - `assistant_message` stays empty on these rows: `assistant_message != ''` still means the reply
--   that ends a turn (`llm_output`). What the model answered in one request is in `raw_event_data`
--   (`response`, plugin 0.9.0 or later).
-- - Sub-agent requests are included. They have `is_sidechain: true`, `subagent_id` and
--   `subagent_type` in `raw_event_data`.
CREATE MATERIALIZED VIEW IF NOT EXISTS {{ .DB }}.mv_cim_claudecode_v4
INTO {{ .DB }}.agentguard_cim_event AS
SELECT
  if(cim_type = 'llm_request',
     add_milliseconds(h.event_time, -to_int64(to_float64_or_zero(json_value(h.event_data, '$.duration_ms')))),
     h.event_time)                                                  AS event_time,
  cim_type                                                          AS event_type,
  h.agent_type                                                      AS agent_type,
  h.agent_id                                                        AS agent_id,
  h.deployment_id                                                   AS deployment_id,
  h.session_id                                                      AS session_id,
  h.run_id                                                          AS run_id,
  if(h.provider != '', h.provider,
     multi_if(
       position(if(h.model != '', h.model, json_value(h.event_data, '$.model')), '@') > 0, 'vertex',
       match(if(h.model != '', h.model, json_value(h.event_data, '$.model')), '^(us\\.|eu\\.|ap\\.)?anthropic\\.'), 'bedrock',
       if(h.model != '', h.model, json_value(h.event_data, '$.model')) != '', 'anthropic',
       ''
     ))                                                             AS provider,
  if(h.model != '', h.model, json_value(h.event_data, '$.model'))   AS model,
  if(h.tool_name != '', h.tool_name,
     json_value(h.event_data, '$.tool_name'))                       AS tool_name,
  json_query(h.event_data, '$.tool_input')                          AS tool_input,
  if(h.hook_name = 'tool_call_failure', json_value(h.event_data, '$.error'),
     json_query(h.event_data, '$.tool_response'))                   AS tool_result,
  h.hook_name != 'tool_call_failure'
    AND json_value(h.event_data, '$.tool_response.interrupted') != 'true' AS tool_success,
  if(h.hook_name IN ('after_tool_call', 'tool_call_failure'),
     to_int64(to_float64_or_zero(json_value(h.event_data, '$.duration_ms'))), 0) AS tool_duration_ms,
  json_value(h.event_data, '$.prompt')                              AS user_message,
  json_value(h.event_data, '$.last_assistant_message')              AS assistant_message,
  h.hook_decision                                                   AS hook_decision,
  if(h.block_reason = '' AND h.hook_name = 'permission_denied',
     json_value(h.event_data, '$.reason'), h.block_reason)          AS block_reason,
  h.hook_name                                                       AS raw_hook_name,
  h.event_data                                                      AS raw_event_data
FROM {{ .DB }}.agentguard_hook_events AS h
ARRAY JOIN multi_if(
    h.hook_name IN ('session_start', 'subagent_spawning'),   ['session_start'],
    h.hook_name = 'session_end',                             ['session_end'],
    h.hook_name = 'user_prompt_submit',                      ['user_input'],
    h.hook_name = 'llm_output',                              ['llm_response'],
    h.hook_name = 'llm_call',                                ['llm_request', 'llm_response'],
    h.hook_name = 'before_tool_call',                        ['tool_invoke'],
    h.hook_name IN ('after_tool_call', 'tool_call_failure'), ['tool_complete'],
    [h.hook_name])                                                  AS cim_type
WHERE h.agent_type = 'claudecode'
  AND h.hook_name IN (
    'session_start', 'subagent_spawning', 'session_end',
    'user_prompt_submit',
    'before_tool_call', 'after_tool_call', 'tool_call_failure',
    'permission_request', 'permission_denied', 'notification',
    'llm_output', 'llm_call',
    'prompt_context', 'llm_context'
  )
