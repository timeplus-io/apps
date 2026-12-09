// SQL for the streaming queries behind both views, and the two bounded queries of the span detail.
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
 * The time range of a query, as `r = { from, after, session, bounded }` (epoch ms): rows after
 * `from`, or after `after` when a streaming query resumes from the last row it has seen.
 */
function range(r) {
  if (!(Number(r.from) > 0)) throw new Error('Invalid time range');
  return `_tp_time > ${at(r.after || r.from)}` + (r.session ? one(r.session) : '');
}
const lit = s => "'" + String(s).replace(/\\/g, '\\\\').replace(/'/g, "\\'") + "'";

/** `agentguard.response.tool_calls` of a Codex span: `[{id, name}]` as text. Empty on every other row. */
const OTEL_CALLS = `json_extract_string(raw_event_data, 'agentguard.response.tool_calls')`;
const EVENT_TYPES = `'session_start', 'session_end', 'user_input', 'llm_response', 'tool_invoke', 'tool_complete', 'notification', 'permission_request'`;
const EVENT_COLS = `to_unix_timestamp64_milli(event_time) AS ts, event_type, agent_type, agent_id, session_id, tool_name, ` +
  `substring_utf8(${firstArg('tool_input')}, 1, 240) AS tool_arg, tool_success, tool_duration_ms, raw_hook_name, ` +
  `substring_utf8(user_message, 1, 4000) AS user_message, substring_utf8(assistant_message, 1, 4000) AS assistant_message, ` +
  `substring_utf8(if(json_value(tool_input, '$.questions[0].question') != '', json_value(tool_input, '$.questions[0].question'), ${jv('tool_input', 'question')}), 1, 200) AS ask_text, ` +
  `substring_utf8(json_value(raw_event_data, '$.message'), 1, 200) AS note, ` +
  `json_value(raw_event_data, '$.cwd') AS cwd, json_value(raw_event_data, '$.source') AS source, json_value(raw_event_data, '$.tool_use_id') AS call_id, ` +
  `if(json_value(raw_event_data, '$.agent_id') != '', json_value(raw_event_data, '$.agent_id'), json_extract_string(raw_event_data, 'agentguard.subagent.id')) AS sub_id, ` +
  `if(json_value(raw_event_data, '$.agent_type') != '', json_value(raw_event_data, '$.agent_type'), json_extract_string(raw_event_data, 'agentguard.subagent.type')) AS sub_name, ` +
  // one model request: the ids of the tool calls its response asked for, as a JSON list, and whether a sub-agent made it.
  // A Codex session on the OTel export has the list as a JSON string in one span attribute.
  `if(event_type = 'llm_response', if(${OTEL_CALLS} != '', json_query(${OTEL_CALLS}, '$[*].id'), json_query(raw_event_data, '$.response.tool_calls[*].id')), '') AS asked, json_value(raw_event_data, '$.is_sidechain') AS side`;
/** The newest `r.limit` rows of a bounded query, so a very busy range cannot fill the browser. */
const newest = r => r.bounded && r.limit ? ` ORDER BY event_time DESC LIMIT ${Math.round(r.limit)}` : '';
/** Rows whose own time is at or after `r.floor`: older ones are read as counts per bucket instead. */
const floor = r => r.floor ? ` AND event_time >= ${at(r.floor)}` : '';

/** Sessions, prompts, tool calls, answers and waits. With `r.session`, the rows of that session only. */
export function eventsSQL(db, r) {
  return `SELECT ${EVENT_COLS} FROM ${from(db, 'agentguard_cim_event', r.bounded)} WHERE event_type IN (${EVENT_TYPES}) AND ${range(r)}${floor(r)}${newest(r)}`;
}

/**
 * The rows of each session from its last prompt on (bounded). The state of a session depends only
 * on these, so a session that has been waiting or running for hours is still shown as it is.
 */
export function lastTurnSQL(db, r) {
  const t = `table(${ident(db, 'database')}.agentguard_cim_event)`;
  return `SELECT ${EVENT_COLS} FROM ${t} AS e INNER JOIN (SELECT session_id AS sid, max(event_time) AS since FROM ${t} ` +
    `WHERE event_type = 'user_input' AND ${range(r)} GROUP BY session_id) AS p ON e.session_id = p.sid ` +
    `WHERE event_type IN (${EVENT_TYPES}) AND ${range(r)} AND event_time >= p.since AND event_time < ${at(r.floor)}${newest({ ...r, bounded: true })}`;
}

// ---- counts per bucket for the part of the window that lies before `r.floor` (bounded) ----
const bucket = r => { const n = Math.round(Number(r.size)); if (!(n > 0)) throw new Error('Invalid bucket size'); return `int_div(to_unix_timestamp64_milli(event_time), ${n}) AS b`; };
const before = r => `${range(r)} AND event_time >= ${at(r.from)} AND event_time < ${at(r.floor)}`;

/** Per session and bucket: events, tool calls, failed tool calls; and who the session is. */
export function sessionBucketsSQL(db, r) {
  return `SELECT session_id, any(agent_type) AS atype, any(agent_id) AS host, arg_min(json_value(raw_event_data, '$.cwd'), event_time) AS dir, ${bucket(r)}, ` +
    `count_if(event_type IN ('tool_invoke', 'tool_complete', 'user_input', 'llm_response')) AS events, count_if(event_type = 'tool_invoke') AS calls, ` +
    `count_if(event_type = 'tool_complete' AND (raw_hook_name = 'tool_call_failure' OR tool_success = false)) AS fails, ` +
    `to_unix_timestamp64_milli(min(event_time)) AS first_ts, to_unix_timestamp64_milli(max(event_time)) AS last_ts ` +
    `FROM table(${ident(db, 'database')}.agentguard_cim_event) WHERE event_type IN (${EVENT_TYPES}) AND ${before(r)} GROUP BY session_id, b`;
}

/** Per tool name and bucket: tool calls. The page maps names to tool types. */
export function toolBucketsSQL(db, r) {
  return `SELECT tool_name, any(agent_type) AS atype, ${bucket(r)}, count() AS calls ` +
    `FROM table(${ident(db, 'database')}.agentguard_cim_event) WHERE event_type = 'tool_invoke' AND ${before(r)} GROUP BY tool_name, b`;
}

/** Per bucket: LLM calls, new tokens (input + output + cache write) and the median latency. */
export function llmBucketsSQL(db, r) {
  return `SELECT ${bucket(r)}, count_if(metric_name = 'llm.call') AS calls, ` +
    `sum_if(metric_value, metric_name IN ('llm.input_tokens', 'llm.output_tokens', 'llm.cache_write_tokens')) AS tokens, ` +
    `quantile_if(0.5)(metric_value, metric_name = 'llm.latency_ms') AS p50, count_if(metric_name = 'llm.latency_ms') AS timed ` +
    `FROM table(${ident(db, 'database')}.agentguard_cim_metrics) WHERE metric_name IN ('llm.call', 'llm.latency_ms', 'llm.input_tokens', 'llm.output_tokens', 'llm.cache_write_tokens') ` +
    `AND ${before(r)} GROUP BY b`;
}

/** Per session: the context window of its latest LLM call and the largest one (main agent only). */
export function contextSQL(db, r) {
  return `SELECT session_id, arg_max(used, call_ts) AS ctx, max(used) AS top, max(call_ts) AS last_ts, arg_max(model, call_ts) AS model, arg_max(provider, call_ts) AS provider, any(atype) AS atype FROM (` +
    `SELECT session_id, to_unix_timestamp64_milli(event_time) AS call_ts, any(agent_type) AS atype, any(tags['model']) AS model, any(tags['provider']) AS provider, ` +
    `sum_if(metric_value, metric_name = 'llm.input_tokens' OR (agent_type != 'codex' AND metric_name != 'llm.input_tokens')) AS used ` +
    `FROM table(${ident(db, 'database')}.agentguard_cim_metrics) WHERE metric_name IN ('llm.input_tokens', 'llm.cache_read_tokens', 'llm.cache_write_tokens') ` +
    `AND tags['sidechain'] != 'true' AND ${before(r)} GROUP BY session_id, event_time) GROUP BY session_id`;
}

/** One row per metric of each LLM call. The rows of a call share `ts`, which is the time of the response. */
export function metricsSQL(db, r) {
  return `SELECT to_unix_timestamp64_milli(event_time) AS ts, session_id, agent_type, metric_name, metric_value, ` +
    `tags['model'] AS model, tags['provider'] AS provider, tags['sidechain'] AS side ` +
    `FROM ${from(db, 'agentguard_cim_metrics', r.bounded)} ` +
    `WHERE metric_name IN ('llm.call', 'llm.latency_ms', 'llm.input_tokens', 'llm.output_tokens', 'llm.cache_read_tokens', 'llm.cache_write_tokens') ` +
    // Claude Code stores the calls of a turn when the turn ends, so a row can be newer than its call
    `AND ${range(r)}` + (r.bounded ? ` AND event_time > ${at(r.from)}` : '') + floor(r) + newest(r);
}

/** Compaction, which the CIM stream does not carry. */
export function hooksSQL(db, r) {
  return `SELECT to_unix_timestamp64_milli(event_time) AS ts, session_id, hook_name, agent_type ` +
    `FROM ${from(db, 'agentguard_hook_events', r.bounded)} ` +
    `WHERE hook_name IN ('pre_compact', 'post_compact') AND ${range(r)}`;
}

/**
 * Input and result of one tool call (bounded). `callId` is empty when the agent reported none.
 * Texts are cut and counted in characters: the plain substring and length functions count bytes,
 * which cuts inside a character and gives a count the page cannot compare with (#161).
 * The counts name the column as `e.…`: the cut text has the column's name as its alias, and a bare
 * `length_utf8(tool_result)` would count the cut text, so a long text never said that it was cut.
 */
export function detailSQL(db, session, span) {
  const from = ((span.start - 5000) / 1000).toFixed(3), to = (((span.end || span.start) + 5000) / 1000).toFixed(3);
  return `SELECT to_unix_timestamp64_milli(event_time) AS ts, event_type, raw_hook_name, tool_name, tool_success, tool_duration_ms, ` +
    `substring_utf8(tool_input, 1, 6000) AS tool_input, length_utf8(e.tool_input) AS input_chars, ` +
    `substring_utf8(tool_result, 1, 6000) AS tool_result, length_utf8(e.tool_result) AS result_chars ` +
    `FROM table(${ident(db, 'database')}.agentguard_cim_event) AS e ` +
    `WHERE event_type IN ('tool_invoke', 'tool_complete')${one(session)} AND tool_name = ${lit(span.tool)} ` +
    `AND _tp_time >= to_datetime64(${from}, 3, 'UTC') AND _tp_time <= to_datetime64(${to}, 3, 'UTC') ` +
    (span.callId ? `AND json_value(raw_event_data, '$.tool_use_id') = ${lit(span.callId)} ` : '') +
    `ORDER BY event_time LIMIT 4`;
}

/**
 * What the model answered in one LLM call (bounded), found by the session and the time of the
 * response, which the metrics of the call carry as well.
 * - Claude Code: the `llm_call` row of the plugin. Plugin 0.9.0 or later sends `response` and
 *   `request`; an older row has the stop reason only.
 * - Codex: the `llm_response` row of its `post_model_request`, see codexLlmDetailSQL.
 */
export function llmDetailSQL(db, session, c, agentType = 'claudecode') {
  if (agentType === 'codex') return codexLlmDetailSQL(db, session, c);
  const j = (path, as) => `json_value(event_data, '$.${path}') AS ${as}`;
  return `SELECT ${j('stop_reason', 'stop_reason')}, ${j('message_id', 'message_id')}, substring_utf8(json_value(event_data, '$.response.text'), 1, 6000) AS text, ${j('response.text_chars', 'text_chars')}, ` +
    `json_query(event_data, '$.response.tool_calls[*].name') AS tool_names, json_query(event_data, '$.response.tool_calls[*].id') AS tool_ids, ` +
    `${j('response.thinking_tokens', 'thinking_tokens')}, ${j('response.thinking_duration_ms', 'thinking_ms')}, ` +
    `${j('request.effort', 'effort')}, ${j('request.thinking', 'thinking')}, ${j('request.max_tokens', 'max_tokens')}, ${j('request.query_source', 'query_source')}, ` +
    `${j('usage.cache_creation.ephemeral_1h_input_tokens', 'write_1h')}, ${j('usage.cache_creation.ephemeral_5m_input_tokens', 'write_5m')}, ${j('subagent_type', 'sub_name')} ` +
    `FROM table(${ident(db, 'database')}.agentguard_hook_events) ` +
    // the row is written when the turn ends, so it is never older than the response
    `WHERE hook_name = 'llm_call'${one(session)} AND _tp_time >= ${at(c.ts - 1000)} AND to_unix_timestamp64_milli(event_time) = ${Math.round(c.ts)} ` +
    `AND json_value(event_data, '$.is_sidechain') ${c.side ? '=' : '!='} 'true' LIMIT 1`;
}

/**
 * The same for Codex (plugin 0.4.1 or later): the `llm_response` row a `post_model_request` gives in
 * the CIM stream, which keeps what the plugin sent in `raw_event_data`. The `hooks` export nests it
 * under `response` and `request`; the `otel` export has one span attribute each, as flat keys.
 * A failed attempt, and a request the plugin did not find in the Codex session file, have neither.
 */
function codexLlmDetailSQL(db, session, c) {
  const flat = key => `json_extract_string(raw_event_data, '${key}')`;
  const v = (path, key) => `if(${flat(key)} != '', ${flat(key)}, json_value(raw_event_data, '$.${path}'))`;
  const calls = field => `if(${OTEL_CALLS} != '', json_query(${OTEL_CALLS}, '$[*].${field}'), json_query(raw_event_data, '$.response.tool_calls[*].${field}'))`;
  return `SELECT ${v('status', 'codex.request.status')} AS status, substring_utf8(${v('error', 'codex.request.error')}, 1, 400) AS error, ${v('attempt_number', 'codex.request.attempt')} AS attempt, ` +
    `substring_utf8(${v('response.text', 'agentguard.response.text')}, 1, 6000) AS text, ${v('response.text_chars', 'agentguard.response.text_chars')} AS text_chars, ` +
    `${calls('name')} AS tool_names, ${calls('id')} AS tool_ids, ${v('response.phase', 'agentguard.response.phase')} AS phase, ` +
    `${v('request.effort', 'agentguard.request.effort')} AS effort, ${v('request.summary', 'agentguard.request.summary')} AS summary, ${v('agent_type', 'agentguard.subagent.type')} AS sub_name ` +
    `FROM table(${ident(db, 'database')}.agentguard_cim_event) ` +
    // the row is written as the request ends; a minute allows for a clock that differs from the server's
    `WHERE event_type = 'llm_response' AND raw_hook_name = 'post_model_request'${one(session)} AND _tp_time >= ${at(c.ts - 60000)} AND to_unix_timestamp64_milli(event_time) = ${Math.round(c.ts)} LIMIT 1`;
}

// ---- the statements of a brief for Tabby (#133) ----
// The page hands a turn or a session to Tabby as a brief (brief.js): what to do, the scope, and these
// statements with the database, the session and the time range filled in. Tabby runs them with its
// run_sql tool, so each one is a single bounded SELECT that stays under Tabby's defaults: 1,000 rows
// and 16,384 bytes per result, the echoed statement included. They hold no word run_sql refuses
// outside a string (INSERT, OUTFILE, SETTINGS). Every one was run against real sessions; run a
// changed one again before it ships (tests/agent-monitor/brief-live.mjs).
const when = ms => `to_datetime64('${new Date(Math.round(Number(ms))).toISOString().slice(0, 23).replace('T', ' ')}', 3, 'UTC')`;
/**
 * The WHERE condition of a brief: one session, from `r.from` on when given, and before `r.to` when
 * the range is closed (epoch ms). A whole session has neither.
 */
export function briefScope(r) {
  if (!validSession(r.session)) throw new Error('Invalid session id');
  return `session_id = '${r.session}'` + (r.from ? ` AND event_time >= ${when(r.from)}` : '') + (r.to ? ` AND event_time < ${when(r.to)}` : '');
}
// every agent's mapping view gives a failed call `tool_success = false`, also the Claude Code tool_call_failure row
const FAILED = `event_type = 'tool_complete' AND tool_success = false`;
/** Statements by name, for the range `r = { session, from, to }`. brief.js picks the ones a question needs. */
export function briefSQL(db, r) {
  const d = ident(db, 'database'), W = briefScope(r), ev = `table(${d}.agentguard_cim_event)`;
  return {
    // one row: what the range holds, the prompt it starts with and the last reply in it
    overview: `SELECT max(event_time) AS last_event, count_if(event_type = 'user_input') AS prompts, count_if(event_type = 'tool_invoke') AS tool_calls, count_if(${FAILED}) AS failed, ` +
      `substring_utf8(arg_min_if(user_message, event_time, event_type = 'user_input'), 1, 1500) AS prompt, substring_utf8(arg_max_if(assistant_message, event_time, assistant_message != ''), 1, 2500) AS last_reply FROM ${ev} WHERE ${W}`,
    tools: `SELECT tool_name, count_if(event_type = 'tool_invoke') AS calls, count_if(${FAILED}) AS failed, sum_if(tool_duration_ms, event_type = 'tool_complete') AS ms FROM ${ev} WHERE ${W} AND event_type IN ('tool_invoke', 'tool_complete') GROUP BY tool_name ORDER BY calls DESC LIMIT 40`,
    // 70 rows of 80 characters stay under the result size also when every character is escaped
    steps: `SELECT event_time, tool_name, substring_utf8(tool_input, 1, 80) AS input FROM ${ev} WHERE ${W} AND event_type = 'tool_invoke' ORDER BY event_time LIMIT 70`,
    failed: `SELECT event_time, tool_name, substring_utf8(tool_input, 1, 300) AS input, substring_utf8(tool_result, 1, 600) AS result FROM ${ev} WHERE ${W} AND ${FAILED} ORDER BY event_time DESC LIMIT 12`,
    // one row per model and metric: `n` rows, `total` is tokens, or milliseconds for llm.latency_ms
    llm: `SELECT tags['model'] AS model, metric_name, count() AS n, sum(metric_value) AS total FROM table(${d}.agentguard_cim_metrics) WHERE ${W} AND metric_name LIKE 'llm.%' GROUP BY model, metric_name`,
    // agentguard_tool_event has the parameters of each call extracted, the same for every agent
    changes: `SELECT event_time, tool_name, tool_category, substring_utf8(command, 1, 110) AS command, write_paths, url FROM table(${d}.agentguard_tool_event) WHERE ${W} AND event_type = 'tool_invoke' ` +
      `AND (length(write_paths) > 0 OR command != '' OR url != '') ORDER BY event_time LIMIT 80`,
    // prompts and replies of a session in one list: the time of a prompt is the start of its turn
    dialogue: `SELECT event_time, event_type, substring_utf8(if(event_type = 'user_input', user_message, assistant_message), 1, 180) AS text FROM ${ev} WHERE ${W} ` +
      `AND (event_type = 'user_input' OR (event_type = 'llm_response' AND assistant_message != '')) ORDER BY event_time DESC LIMIT 60`
  };
}
