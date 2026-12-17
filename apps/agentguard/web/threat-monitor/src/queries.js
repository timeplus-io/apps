// The SQL of the threat monitoring page (timeplus-io/apps#120). Pure: every function returns a
// string, and every value that comes from the viewer or from data goes through `q` or `ident`.
// Reads are bounded `table()` queries, repeated on a timer: the page holds no streaming query.

/** A SQL string literal. */
export const q = s => "'" + String(s).replace(/\\/g, '\\\\').replace(/'/g, "\\'") + "'";
/** A database or stream name: letters, digits and underscores only. */
export const ident = s => { if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(String(s))) throw new Error('bad name: ' + s); return String(s); };
export const RANGES = [[1, 'Last hour'], [24, 'Last 24 hours'], [168, 'Last 7 days'], [720, 'Last 30 days']];
const hours = h => Math.min(720, Math.max(1, Math.round(Number(h)) || 24));
const where = (col, f) => `${col} > add_hours(now(), -${hours(f.hours)})` + (f.agent ? ` AND agent_id = ${q(f.agent)}` : '');
// The findings of the rule framework (#198) carry the rule row that fitted. The rows the rules of 0.22 wrote,
// with none, are deleted on upgrade (ddl/261); a row left over is not shown.
const current = "row_id != ''";
const ms = col => `to_unix_timestamp64_milli(${col}) AS ts`;

/**
 * The id of a row of agentguard_cim_event (timeplus-io/apps#124): a hash of the row, so the same
 * row gives the same id wherever it is read. The views that carry `event_id` use this very
 * expression (a unit test compares them), and the page uses it to find a row by its id.
 */
export const EVENT_ID = "lower(hex(city_hash64(agent_type, session_id, event_type, to_string(event_time), raw_hook_name, tool_name, raw_event_data)))";
const CALL_ID = "multi_if(json_value(raw_event_data, '$.tool_use_id') != '', json_value(raw_event_data, '$.tool_use_id'), json_value(raw_event_data, '$.call_id') != '', json_value(raw_event_data, '$.call_id'), json_value(raw_event_data, '$.tool_call_id') != '', json_value(raw_event_data, '$.tool_call_id'), json_value(raw_event_data, '$.toolCallId'))";
const HOUR = 3600000;
const BRIEF = `to_unix_timestamp64_milli(event_time) AS ts, ${EVENT_ID} AS event_id, event_type, tool_name, raw_hook_name, substring_utf8(user_message, 1, 800) AS user_message, substring_utf8(assistant_message, 1, 800) AS assistant_message, substring_utf8(tool_input, 1, 1500) AS tool_input, substring_utf8(tool_result, 1, 1500) AS tool_result, ${CALL_ID} AS tool_call_id`;
const within = (session, a, b) => `session_id = ${q(session)} AND event_time >= to_datetime64(${Math.floor(a / 1000)}, 3) AND event_time <= to_datetime64(${Math.ceil(b / 1000) + 1}, 3)`;
const idList = ids => ids.filter(x => /^[0-9a-f]{1,32}$/.test(x)).map(q).join(', ') || "''";

/**
 * The CIM events a finding names, oldest first. Bounded by the finding's session and by time: what
 * led to a finding (the prompt, the outside content) is at most a day before it.
 */
export const evidenceSQL = (db, session, ids, ts) => `SELECT ${BRIEF} FROM table(${ident(db)}.agentguard_cim_event) WHERE ${within(session, ts - 24 * HOUR, ts + 60000)} AND ${EVENT_ID} IN (${idList(ids)}) ORDER BY event_time LIMIT 20`;
/** How the flagged call ended: the tool_complete row with the same call id. */
export const resultSQL = (db, session, callId, ts) => `SELECT ${BRIEF} FROM table(${ident(db)}.agentguard_cim_event) WHERE ${within(session, ts, ts + HOUR)} AND event_type = 'tool_complete' AND ${CALL_ID} = ${q(callId)} ORDER BY event_time LIMIT 1`;
/** One CIM row in full. */
// The row is found in the inner query, by the id of its whole raw_event_data, and cut outside: a cut column
// of the same name beside the WHERE would be what the id is computed from, and a long row was never found (#161).
export const rawEventSQL = (db, session, id, ts) => `SELECT * EXCEPT (_tp_time, _tp_sn, tool_input, tool_result, raw_event_data), substring_utf8(tool_input, 1, 60000) AS tool_input, substring_utf8(tool_result, 1, 60000) AS tool_result, substring_utf8(raw_event_data, 1, 60000) AS raw_event_data FROM (SELECT * FROM table(${ident(db)}.agentguard_cim_event) WHERE ${within(session, ts - 1000, ts + 1000)} AND ${EVENT_ID} = ${q(id)} LIMIT 1)`;

/** The agents seen in the range, with their kind. */
export const agentsSQL = (db, f) => `SELECT agent_id, any(agent_type) AS agent_type, count() AS n FROM table(${ident(db)}.agentguard_tool_event) WHERE event_time > add_hours(now(), -${hours(f.hours)}) AND agent_id != '' GROUP BY agent_id ORDER BY n DESC LIMIT 30`;

/**
 * The findings of every rule in the range, newest first: what the start page, the navigation counts and each
 * rule's lists are made of. One event can fit several rows of a rule (#198): it is one finding, with the most
 * serious row's severity, label and data, and the labels of all of them.
 */
// The rows are read as `x.` columns: an alias named like a column would replace it inside the other aggregates
// (`arg_max(row_label, r) AS row_label` beside `group_uniq_array(row_label)` is an aggregate in an aggregate).
export const findingsSQL = (db, f, limit = 1000) => `SELECT x.rule_id AS rule_id, x.event_id AS event_id, ${ms('max(x.detected_at)')}, arg_max(x.severity, x.r) AS severity, arg_max(x.row_id, x.r) AS row_id,
  arg_max(x.row_label, x.r) AS row_label, arg_max(x.subject, x.r) AS subject, any(x.agent_id) AS agent_id, any(x.session_id) AS session_id, arg_max(x.tool_name, x.r) AS tool_name,
  arg_max(x.message, x.r) AS message, arg_max(x.event_data, x.r) AS event_data, arg_max(x.evidence, x.r) AS evidence, group_uniq_array(x.row_label) AS labels, count() AS fitted
FROM (SELECT *, multi_if(severity = 'critical', 3, severity = 'warning', 2, 1) * 10000000000000 + to_unix_timestamp64_milli(detected_at) AS r
  FROM table(${ident(db)}.agentguard_security_events) WHERE ${current} AND ${where('detected_at', f)}) AS x
GROUP BY x.rule_id, x.event_id ORDER BY ts DESC LIMIT ${Math.min(2000, limit | 0)}`;
/** What people decided about findings. */
export const statusSQL = db => `SELECT finding_id, status, note, updated_by, ${ms('updated_at')} FROM table(${ident(db)}.agentguard_finding_status) LIMIT 5000`;
/** Records a decision about one finding: 'reviewed', 'expected', or '' to reopen it. */
export function setStatusSQL(db, findingId, status, note = '', user = 'console') {
  if (!['reviewed', 'expected', ''].includes(status)) throw new Error('unknown status ' + status);
  return `INSERT INTO ${ident(db)}.agentguard_finding_status (finding_id, status, note, updated_by) VALUES (${q(findingId)}, ${q(status)}, ${q(note)}, ${q(user)})`;
}
/** Sessions seen in the range, for the one line of context. */
export const contextSQL = (db, f) => `SELECT count_distinct(session_id) AS sessions, count_distinct(agent_id) AS agents FROM table(${ident(db)}.agentguard_tool_event) WHERE ${where('event_time', f)}`;

// The actions a rule is about (finding.js observedOf): an action, with the facts it must have, or only its call.
const actionsWhere = list => list.length ? '(' + list.map(o => `(action = ${q(o.action)}${o.invoke ? " AND phase != 'complete'" : ''}${Object.entries(o.where || {}).map(([k, v]) => ` AND has(facts[${q(k)}], ${q(v)})`).join('')})`).join(' OR ') + ')' : 'false';
/** How many of those actions the range has: the first number of a rule's funnel. One row. */
export const baselineSQL = (db, list, f) => `SELECT count() AS actions, count_distinct(session_id) AS sessions FROM table(${ident(db)}.agentguard_action) WHERE ${actionsWhere(list)} AND ${where('event_time', f)}`;
/** The Observed list of a rule: the latest of those actions. */
export const observedSQL = (db, list, f) => `SELECT ${ms('event_time')}, event_id, action, substring_utf8(target, 1, 300) AS target, tool_name, matched_by, facts, agent_id, session_id FROM table(${ident(db)}.agentguard_action) WHERE ${actionsWhere(list)} AND ${where('event_time', f)} ORDER BY event_time DESC LIMIT 200`;

/** What an opened row of the Observed list adds: the first lines of the content its action read, if any. */
export const actionContentSQL = (db, r) => `SELECT substring_utf8(content, 1, 1200) AS excerpt, has(facts['instructions'], 'yes') AS marked FROM table(${ident(db)}.agentguard_action) WHERE ${within(r.session_id, Number(r.ts) - 1000, Number(r.ts) + 1000)} AND event_id = ${q(r.event_id)} AND action = ${q(r.action)} AND content != '' LIMIT 1`;

/** The settings of one rule, as stored, with the shared lists it reads (rule_id 'shared', #162). */
export const configSQL = (db, rule) => `SELECT rule_id, key, value, value_num, value_text, form, enabled, note, revision, updated_by, ${ms('updated_at')} FROM table(${ident(db)}.agentguard_rule_config) WHERE rule_id IN (${q(rule)}, 'shared') AND scope = '*' ORDER BY key, value`;
/**
 * What AgentGuard ships for one rule and the shared lists (#163): "Reset list" puts a list back to
 * these rows, and a value an upgrade brought is one of them. An install from before 0.21 has no such
 * stream; the page then offers no Reset.
 */
export const defaultsSQL = (db, rule) => `SELECT rule_id, key, value, value_num, value_text, form, enabled, note FROM table(${ident(db)}.agentguard_rule_defaults) WHERE rule_id IN (${q(rule)}, 'shared')`;
/** Whether the saved settings have reached the running rule. One row with the roll-up time. */
export const inForceSQL = (db, rule) => `SELECT ${ms('updated_at')} FROM table(${ident(db)}.agentguard_rule_config_current) WHERE rule_id = ${q(rule)}`;
const names = list => list.map(n => q(ident(n))).join(', ');
/** The queries of running views, as the server holds them: one row per view that exists. */
export const viewsSQL = (db, views) => `SELECT name, create_table_query AS sql FROM system.tables WHERE database = ${q(ident(db))} AND name IN (${names(views)})`;
/**
 * The query each view had when AgentGuard recorded it, with the app version that did (timeplus-io/apps#136).
 * The earliest row of a view counts: a later row cannot replace what was installed.
 */
export const installedSQL = (db, views) => `SELECT view, arg_min(query, installed_at) AS sql, arg_min(app_version, installed_at) AS app_version FROM table(${ident(db)}.agentguard_view_installed) WHERE view IN (${names(views)}) GROUP BY view`;
/**
 * The views that are not running, with the state they report. No row for a view that runs. A cluster
 * has `system.v_failed_mat_views` (no node reported Executing in the last five minutes). A single
 * node has no such view; there `stoppedLocalSQL` reads the node's own states. Suspended is left out
 * of that one: it is what a node of a cluster reports for a view that another node runs.
 */
export const stoppedSQL = (db, views) => `SELECT name, any(state) AS state FROM system.v_failed_mat_views WHERE database = ${q(ident(db))} AND name IN (${names(views)}) GROUP BY name`;
export const stoppedLocalSQL = (db, views) => `SELECT name, any(state_string_value) AS state FROM system.local_system_states WHERE database = ${q(ident(db))} AND dimension = 'materialized_view' AND state_name = 'status' AND state_string_value NOT IN ('Executing', 'Suspended') AND name IN (${names(views)}) GROUP BY name`;
/** The findings a rule has written, as a statement to open in the console's SQL editor. */

/**
 * The insert that saves changed settings. A row is { key, value, value_num, value_text, enabled,
 * note, revision }. A setting is never deleted: `enabled: false` takes it out and keeps the row.
 */
export function saveSQL(db, rule, rows, user) {
  if (rule !== 'shared') throw new Error('only the shared lists are saved here, not ' + rule);
  if (!rows.length) throw new Error('nothing to save');
  const num = n => { const v = Number(n); if (!Number.isFinite(v)) throw new Error('not a number: ' + n); return String(v); };
  // a row of a shared list is stored under rule_id 'shared'; any other row under the rule
  const owner = r => { const o = r.rule_id || rule; if (o !== rule && o !== 'shared') throw new Error('a row of ' + o + ' cannot be saved from ' + rule); return o; };
  const form = f => { if (!['', 'name', 'path', 'pattern'].includes(f || '')) throw new Error('unknown form ' + f); return q(f || ''); };
  const tuples = rows.map(r => `(${q(owner(r))}, ${q(r.key)}, ${q(r.value)}, ${num(r.value_num || 0)}, ${q(r.value_text || '')}, ${form(r.form)}, ${r.enabled === false ? 'false' : 'true'}, ${q(r.note || '')}, ${num((r.revision || 0) + 1)}, ${q(user || 'console')})`);
  return `INSERT INTO ${ident(db)}.agentguard_rule_config (rule_id, key, value, value_num, value_text, form, enabled, note, revision, updated_by) VALUES ${tuples.join(', ')}`;
}
