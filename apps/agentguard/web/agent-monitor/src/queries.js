// SQL for the streaming queries behind both views, and the one bounded query of the span detail.
// The backfill window and the JSON helpers are the ones Agent Rooms uses.
import { ident, jv, firstArg } from '../../agent-rooms/src/queries.js';

const SESSION = /^[A-Za-z0-9._:@-]{1,128}$/;
/** A session id is put into SQL text, so only plain ids are accepted. */
export const validSession = id => SESSION.test(String(id || ''));
const one = id => { if (!validSession(id)) throw new Error('Invalid session id'); return ` AND session_id = '${id}'`; };
/** `bounded` reads what is stored and ends; otherwise the query stays open and streams. */
const from = (db, stream, bounded) => { const t = `${ident(db, 'database')}.${stream}`; return bounded ? `table(${t})` : t; };
const at = ms => `to_datetime64(${(Number(ms) / 1000).toFixed(3)}, 3, 'UTC')`;
/**
 * The time range of a query, as `r = { from, to, after, session, bounded }` (epoch ms):
 * rows after `from`, up to `to` when the range ends in the past, and after `after` instead of
 * `from` when a streaming query resumes. `col` is the column the upper end applies to.
 */
function range(r, col = '_tp_time') {
  if (!(Number(r.from) > 0)) throw new Error('Invalid time range');
  return `_tp_time > ${at(r.after || r.from)}` + (r.to ? ` AND ${col} <= ${at(r.to)}` : '') + (r.session ? one(r.session) : '');
}
const lit = s => "'" + String(s).replace(/\\/g, '\\\\').replace(/'/g, "\\'") + "'";

/** Sessions, prompts, tool calls, answers and waits. With `r.session`, the rows of that session only. */
export function eventsSQL(db, r) {
  return `SELECT to_unix_timestamp64_milli(event_time) AS ts, event_type, agent_type, agent_id, session_id, tool_name, ` +
    `substring(${firstArg('tool_input')}, 1, 240) AS tool_arg, tool_success, tool_duration_ms, raw_hook_name, ` +
    `substring(user_message, 1, 4000) AS user_message, substring(assistant_message, 1, 4000) AS assistant_message, ` +
    `substring(if(json_value(tool_input, '$.questions[0].question') != '', json_value(tool_input, '$.questions[0].question'), ${jv('tool_input', 'question')}), 1, 200) AS ask_text, ` +
    `substring(json_value(raw_event_data, '$.message'), 1, 200) AS note, ` +
    `json_value(raw_event_data, '$.cwd') AS cwd, json_value(raw_event_data, '$.source') AS source, json_value(raw_event_data, '$.tool_use_id') AS call_id, ` +
    `if(json_value(raw_event_data, '$.agent_id') != '', json_value(raw_event_data, '$.agent_id'), json_extract_string(raw_event_data, 'agentguard.subagent.id')) AS sub_id, ` +
    `if(json_value(raw_event_data, '$.agent_type') != '', json_value(raw_event_data, '$.agent_type'), json_extract_string(raw_event_data, 'agentguard.subagent.type')) AS sub_name ` +
    `FROM ${from(db, 'agentguard_cim_event', r.bounded)} ` +
    `WHERE event_type IN ('session_start', 'session_end', 'user_input', 'llm_response', 'tool_invoke', 'tool_complete', 'notification', 'permission_request') ` +
    `AND ${range(r)}`;
}

/** One row per metric of each LLM call. The rows of a call share `ts`, which is the time of the response. */
export function metricsSQL(db, r) {
  return `SELECT to_unix_timestamp64_milli(event_time) AS ts, session_id, agent_type, metric_name, metric_value, ` +
    `tags['model'] AS model, tags['provider'] AS provider, tags['sidechain'] AS side ` +
    `FROM ${from(db, 'agentguard_cim_metrics', r.bounded)} ` +
    `WHERE metric_name IN ('llm.call', 'llm.latency_ms', 'llm.input_tokens', 'llm.output_tokens', 'llm.cache_read_tokens', 'llm.cache_write_tokens') ` +
    // Claude Code stores the calls of a turn when the turn ends: a stored range is cut by the time of the call
    `AND ${range(r, 'event_time')}` + (r.bounded ? ` AND event_time > ${at(r.from)}` : '');
}

/** Compaction, which the CIM stream does not carry. */
export function hooksSQL(db, r) {
  return `SELECT to_unix_timestamp64_milli(event_time) AS ts, session_id, hook_name, agent_type ` +
    `FROM ${from(db, 'agentguard_hook_events', r.bounded)} ` +
    `WHERE hook_name IN ('pre_compact', 'post_compact') AND ${range(r)}`;
}

/** Input and result of one tool call (bounded). `callId` is empty when the agent reported none. */
export function detailSQL(db, session, span) {
  const from = ((span.start - 5000) / 1000).toFixed(3), to = (((span.end || span.start) + 5000) / 1000).toFixed(3);
  return `SELECT to_unix_timestamp64_milli(event_time) AS ts, event_type, raw_hook_name, tool_name, tool_success, tool_duration_ms, ` +
    `substring(tool_input, 1, 6000) AS tool_input, length(tool_input) AS input_chars, ` +
    `substring(tool_result, 1, 6000) AS tool_result, length(tool_result) AS result_chars ` +
    `FROM table(${ident(db, 'database')}.agentguard_cim_event) ` +
    `WHERE event_type IN ('tool_invoke', 'tool_complete')${one(session)} AND tool_name = ${lit(span.tool)} ` +
    `AND _tp_time >= to_datetime64(${from}, 3, 'UTC') AND _tp_time <= to_datetime64(${to}, 3, 'UTC') ` +
    (span.callId ? `AND json_value(raw_event_data, '$.tool_use_id') = ${lit(span.callId)} ` : '') +
    `ORDER BY event_time LIMIT 4`;
}
