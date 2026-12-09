// SQL for the three streaming queries that drive the view. Everything on screen comes from these.

export const ident = (s, what) => { if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(String(s))) throw new Error('Invalid ' + what + ': ' + s); return s; };

/** WHERE fragment: backfill from `sinceMs` (epoch ms) if given, else from `minutes` ago, then keep streaming. */
export function since(minutes, sinceMs) {
  if (sinceMs) return `_tp_time > to_datetime64(${(Number(sinceMs) / 1000).toFixed(3)}, 3, 'UTC')`;
  const m = Math.max(1, Math.min(1440, Math.round(Number(minutes) || 30)));
  return `_tp_time > now() - ${m}m`;
}

// tool_input keys that best describe a call, in priority order.
export const ARG_KEYS = ['command', 'file_path', 'notebook_path', 'pattern', 'url', 'query', 'skill', 'subagent_type', 'description', 'path', 'name', 'prompt'];
// json_query() returns the object wrapped in an array ('[{...}]') on current Timeplus, so try both shapes.
export const jv = (col, k) => `if(json_value(${col}, '$.${k}') != '', json_value(${col}, '$.${k}'), json_value(${col}, '$[0].${k}'))`;
export const firstArg = col => 'multi_if(' + ARG_KEYS.map(k => `${jv(col, k)} != '', ${jv(col, k)}`).join(', ') + `, '')`;

/**
 * Normalized lifecycle events: sessions, prompts, tool calls, answers.
 * Texts are cut and counted in characters, not bytes. A count names its column as `e.…`: the cut text has the
 * column's name as its alias, and a bare name in the same SELECT would count the cut text (#161).
 */
export function eventsSQL(db, minutes, sinceMs) {
  return `SELECT to_unix_timestamp64_milli(event_time) AS ts, event_type, agent_type, agent_id, session_id, model, tool_name, ` +
    `substring_utf8(${firstArg('tool_input')}, 1, 240) AS tool_arg, ` +
    `${jv('tool_input', 'subagent_type')} AS sub_type, ` +
    `length_utf8(tool_input) + length_utf8(tool_result) AS payload_chars, tool_success, tool_duration_ms, ` +
    `substring_utf8(user_message, 1, 2000) AS user_message, length_utf8(e.user_message) AS user_chars, ` +
    `substring_utf8(assistant_message, 1, 600) AS assistant_message, length_utf8(e.assistant_message) AS assistant_chars, raw_hook_name, ` +
    // what an ask-the-user tool asks: {questions: [{question}]} (Claude Code) or {question}
    `substring_utf8(if(json_value(tool_input, '$.questions[0].question') != '', json_value(tool_input, '$.questions[0].question'), ${jv('tool_input', 'question')}), 1, 300) AS ask_text, ` +
    `json_value(raw_event_data, '$.cwd') AS cwd, json_value(raw_event_data, '$.source') AS source, json_value(raw_event_data, '$.tool_use_id') AS call_id, ` +
    // the sub-agent a row belongs to: `agent_id` (Claude Code) or `agentguard.subagent.id` (Codex)
    `if(json_value(raw_event_data, '$.agent_id') != '', json_value(raw_event_data, '$.agent_id'), json_extract_string(raw_event_data, 'agentguard.subagent.id')) AS sub_id, ` +
    `if(json_value(raw_event_data, '$.agent_type') != '', json_value(raw_event_data, '$.agent_type'), json_extract_string(raw_event_data, 'agentguard.subagent.type')) AS sub_name, ` +
    `if(tool_name = 'update_plan', substring_utf8(tool_input, 1, 6000), '') AS plan ` +
    `FROM ${ident(db, 'database')}.agentguard_cim_event AS e ` +
    // A Claude Code model request (`llm_call`) is left out: its rows are written when the turn ends, so they
    // lie in the past, and a sub-agent's row names the sub-agent's model. The rooms need neither.
    `WHERE event_type IN ('session_start', 'session_end', 'user_input', 'llm_response', 'tool_invoke', 'tool_complete') AND raw_hook_name != 'llm_call' AND ${since(minutes, sinceMs)}`;
}

/** Per-LLM-call token metrics: the real context size. */
export function metricsSQL(db, minutes, sinceMs) {
  return `SELECT to_unix_timestamp64_milli(event_time) AS ts, session_id, agent_type, metric_name, metric_value, tags['model'] AS model ` +
    `FROM ${ident(db, 'database')}.agentguard_cim_metrics ` +
    `WHERE metric_name IN ('llm.input_tokens', 'llm.cache_read_tokens', 'llm.cache_write_tokens') AND ${since(minutes, sinceMs)}`;
}

/** Raw hooks the CIM views do not carry: sub-agent stop, tool failures, permission requests and denials, instruction files loaded, compaction, interrupted turns. */
export function hooksSQL(db, minutes, sinceMs) {
  return `SELECT to_unix_timestamp64_milli(event_time) AS ts, session_id, hook_name, agent_type, ` +
    `if(tool_name != '', tool_name, json_value(event_data, '$.tool_name')) AS tool_name, ` +
    `substring_utf8(${firstArg(`json_query(event_data, '$.tool_input')`)}, 1, 240) AS tool_arg, ` +
    `substring_utf8(json_value(event_data, '$.error'), 1, 300) AS error, json_value(event_data, '$.tool_use_id') AS call_id, ` +
    `json_value(event_data, '$.agent_id') AS sub_id, json_value(event_data, '$.file_path') AS file_path, ` +
    `json_value(event_data, '$.memory_type') AS memory_type, json_value(event_data, '$.load_reason') AS load_reason, ` +
    `json_value(event_data, '$.trigger') AS compact_trigger, json_value(event_data, '$.task_id') AS task_id, ` +
    `substring_utf8(json_value(event_data, '$.task_subject'), 1, 200) AS task_subject, ` +
    // what a permission request is for, where the plugin sends the tool input as one JSON string (Codex)
    `substring_utf8(${firstArg(`json_extract_string(event_data, 'tool.parameters')`)}, 1, 240) AS perm_arg ` +
    `FROM ${ident(db, 'database')}.agentguard_hook_events ` +
    `WHERE hook_name IN ('subagent_ended', 'tool_call_failure', 'permission_denied', 'instructions_loaded', 'pre_compact', 'post_compact', 'task_created', 'task_completed', 'stop_failure', 'interrupt', 'permission_request') AND ${since(minutes, sinceMs)}`;
}

/** Skill events the app extracts (invoked through the Skill tool, or listed as available in a prompt). */
export function skillsSQL(db, minutes, sinceMs) {
  return `SELECT to_unix_timestamp64_milli(event_time) AS ts, session_id, skill_name, skill_action, skill_namespace, skill_source_type ` +
    `FROM ${ident(db, 'database')}.agentguard_skills WHERE skill_name != '' AND ${since(minutes, sinceMs)}`;
}

/** Memory operations the app extracts (memory MCP servers and memory files). */
export function memorySQL(db, minutes, sinceMs) {
  return `SELECT to_unix_timestamp64_milli(event_time) AS ts, session_id, memory_source, memory_op, tool_name, server_name, memory_path, ` +
    `length_utf8(content_payload) AS payload_chars ` +
    `FROM ${ident(db, 'database')}.agentguard_memory_ops WHERE ${since(minutes, sinceMs)}`;
}
