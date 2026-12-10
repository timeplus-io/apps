// The SQL of the threat monitoring page (timeplus-io/apps#120). Pure: every function returns a
// string, and every value that comes from the viewer or from data goes through `q` or `ident`.
// Reads are bounded `table()` queries, repeated on a timer: the page holds no streaming query.

/** A SQL string literal. */
export const q = s => "'" + String(s).replace(/\\/g, '\\\\').replace(/'/g, "\\'") + "'";
/** A database or stream name: letters, digits and underscores only. */
export const ident = s => { if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(String(s))) throw new Error('bad name: ' + s); return String(s); };
export const RULES = ['rp-001', 'rp-002', 'rp-003', 'rp-004'];
export const RANGES = [[1, 'Last hour'], [24, 'Last 24 hours'], [168, 'Last 7 days'], [720, 'Last 30 days']];
const hours = h => Math.min(720, Math.max(1, Math.round(Number(h)) || 24));
const where = (col, f) => `${col} > add_hours(now(), -${hours(f.hours)})` + (f.agent ? ` AND agent_id = ${q(f.agent)}` : '');
// The rules of this version, by the name they write. Events of the rules they replaced are in the
// same stream under other names (Privilege Guard, DLP Sentinel, …) and hold the raw hook event, not
// a finding: the page leaves them out.
export const RULE_NAMES = { 'rp-001': 'Injection Chains', 'rp-002': 'Sensitive Data', 'rp-003': 'Dangerous Commands', 'rp-004': 'Supply Chain' };
const current = `rule_name IN (${Object.values(RULE_NAMES).map(n => "'" + n + "'").join(', ')})`;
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
/** For a finding written before events had ids: the row of that session, tool and instant. */
export const sinkByTimeSQL = (db, session, tool, ts) => `SELECT ${BRIEF} FROM table(${ident(db)}.agentguard_cim_event) WHERE ${within(session, ts - 1000, ts + 1000)} AND to_unix_timestamp64_milli(event_time) = ${Math.round(ts)} AND tool_name = ${q(tool)} AND event_type IN ('tool_invoke', 'user_input', 'llm_response') LIMIT 1`;
/** For such a finding of rp-001: the tool result closest to the time its source was read. */
export const sourceByTimeSQL = (db, session, ts) => `SELECT ${BRIEF} FROM table(${ident(db)}.agentguard_cim_event) WHERE ${within(session, ts - 3000, ts + 3000)} AND event_type = 'tool_complete' ORDER BY abs(to_unix_timestamp64_milli(event_time) - ${Math.round(ts)}) LIMIT 1`;
/** One CIM row in full. */
// The row is found in the inner query, by the id of its whole raw_event_data, and cut outside: a cut column
// of the same name beside the WHERE would be what the id is computed from, and a long row was never found (#161).
export const rawEventSQL = (db, session, id, ts) => `SELECT * EXCEPT (_tp_time, _tp_sn, tool_input, tool_result, raw_event_data), substring_utf8(tool_input, 1, 60000) AS tool_input, substring_utf8(tool_result, 1, 60000) AS tool_result, substring_utf8(raw_event_data, 1, 60000) AS raw_event_data FROM (SELECT * FROM table(${ident(db)}.agentguard_cim_event) WHERE ${within(session, ts - 1000, ts + 1000)} AND ${EVENT_ID} = ${q(id)} LIMIT 1)`;

/** Events per rule and severity, for the left navigation. */
export const countsSQL = (db, f) => `SELECT rule_id, severity, count() AS n, count_distinct(session_id) AS sessions FROM table(${ident(db)}.agentguard_security_events) WHERE ${current} AND ${where('detected_at', f)} GROUP BY rule_id, severity`;
/** The agents seen in the range, with their kind. */
export const agentsSQL = (db, f) => `SELECT agent_id, any(agent_type) AS agent_type, count() AS n FROM table(${ident(db)}.agentguard_tool_event) WHERE event_time > add_hours(now(), -${hours(f.hours)}) AND agent_id != '' GROUP BY agent_id ORDER BY n DESC LIMIT 30`;
/** The latest events of one rule, newest first. */
export const eventsSQL = (db, rule, f, limit = 200) => `SELECT ${ms('detected_at')}, severity, agent_id, session_id, tool_name, message, event_data, event_id, evidence FROM table(${ident(db)}.agentguard_security_events) WHERE rule_id = ${q(rule)} AND ${current} AND ${where('detected_at', f)} ORDER BY detected_at DESC LIMIT ${Math.min(500, limit | 0)}`;

/**
 * The findings of every current rule in the range, newest first: what the start page, the
 * navigation counts and each threat's lists are made of.
 */
export const findingsSQL = (db, f, limit = 1000) => `SELECT rule_id, ${ms('detected_at')}, severity, agent_id, session_id, tool_name, message, event_data, event_id, evidence FROM table(${ident(db)}.agentguard_security_events) WHERE ${current} AND ${where('detected_at', f)} ORDER BY detected_at DESC LIMIT ${Math.min(2000, limit | 0)}`;
/** What people decided about findings. */
export const statusSQL = db => `SELECT finding_id, status, note, updated_by, ${ms('updated_at')} FROM table(${ident(db)}.agentguard_finding_status) LIMIT 5000`;
/** Records a decision about one finding: 'reviewed', 'expected', or '' to reopen it. */
export function setStatusSQL(db, findingId, status, note = '', user = 'console') {
  if (!['reviewed', 'expected', ''].includes(status)) throw new Error('unknown status ' + status);
  return `INSERT INTO ${ident(db)}.agentguard_finding_status (finding_id, status, note, updated_by) VALUES (${q(findingId)}, ${q(status)}, ${q(note)}, ${q(user)})`;
}
/**
 * How many findings of the last 7 days an exception would also have hidden. `same` is a condition
 * on a finding's `event_data` that the rule's own code built (rules.js), with its values quoted.
 */
export const sameCountSQL = (db, rule, same) => `SELECT count() AS n FROM table(${ident(db)}.agentguard_security_events) WHERE rule_id = ${q(rule)} AND ${current} AND detected_at > add_hours(now(), -168) AND severity != 'info' AND (${same})`;
/** Sessions seen in the range, for the one line of context. */
export const contextSQL = (db, f) => `SELECT count_distinct(session_id) AS sessions, count_distinct(agent_id) AS agents FROM table(${ident(db)}.agentguard_tool_event) WHERE ${where('event_time', f)}`;

/** The numbers of a rule's funnel that are not counts of its findings. One row. */
export function baselineSQL(db, rule, f) {
  const d = ident(db), t = where('event_time', f);
  if (rule === 'rp-001') return `SELECT count() AS sources, count_if(marker != '') AS marked, count_distinct(session_id) AS sessions FROM table(${d}.agentguard_outside_content) WHERE ${t}`;
  if (rule === 'rp-002') return `SELECT count_distinct(fingerprint) AS secrets, count_distinct(if(flow = 'handled', fingerprint, null)) AS handled, count_distinct(if(flow = 'leaves', fingerprint, null)) AS leaves, count_distinct(session_id) AS sessions FROM table(${d}.agentguard_secret_flows) WHERE last_seen > add_hours(now(), -${hours(f.hours)})` + (f.agent ? ` AND agent_id = ${q(f.agent)}` : '');
  if (rule === 'rp-003') return `SELECT count() AS shell_calls, count_if(length(cmd_programs) > 1) AS chained, count_if(length(cmd_programs) >= 6) AS long_chains, count_if(NOT cmd_parse_ok) AS not_parsed FROM table(${d}.agentguard_tool_event) WHERE event_type = 'tool_invoke' AND command_kind = 'shell' AND ${t}`;
  return `SELECT count() AS installs, count_if(source_kind = 'registry') AS from_registry, count_if(method IN ('mcp_add', 'plugin_add', 'extension_add')) AS extensions, count_distinct(session_id) AS sessions FROM table(${d}.agentguard_installs) WHERE ${t}`;
}

/** The second list of a rule's Activity tab. */
export function detailSQL(db, rule, f) {
  const d = ident(db), t = where('event_time', f);
  if (rule === 'rp-001') return `SELECT ${ms('event_time')}, source_kind, tool_name, substring_utf8(source_ref, 1, 300) AS source_ref, marker != '' AS marked, agent_id, session_id FROM table(${d}.agentguard_outside_content) WHERE ${t} ORDER BY event_time DESC LIMIT 100`;
  if (rule === 'rp-002') return `SELECT ${ms('max(last_seen)')}, any(secret_type) AS secret_type, fingerprint, any(masked) AS masked, array_string_concat(group_uniq_array(flow), ', ') AS flows, array_string_concat(array_slice(group_uniq_array(where_found), 1, 3), ', ') AS where_found, count_distinct(session_id) AS sessions FROM table(${d}.agentguard_secret_flows) WHERE last_seen > add_hours(now(), -${hours(f.hours)})` + (f.agent ? ` AND agent_id = ${q(f.agent)}` : '') + ' GROUP BY fingerprint ORDER BY ts DESC LIMIT 100';
  if (rule === 'rp-003') return `SELECT program, count() AS n FROM (SELECT array_join(cmd_programs) AS program FROM table(${d}.agentguard_tool_event) WHERE event_type = 'tool_invoke' AND command_kind = 'shell' AND ${t}) GROUP BY program ORDER BY n DESC LIMIT 12`;
  return `SELECT ${ms('event_time')}, ecosystem, substring_utf8(package, 1, 120) AS package, version, method, source_kind, substring_utf8(source, 1, 120) AS source, lookalike, agent_id, session_id FROM table(${d}.agentguard_installs) WHERE ${t} ORDER BY event_time DESC LIMIT 200`;
}

/**
 * What an opened row of the Observed list of rp-001 adds (timeplus-io/apps#142): the first lines of what was
 * read, and the instruction marker it matched. `r` is a row of `detailSQL`: its session, instant and tool.
 */
export const outsideMoreSQL = (db, r) => `SELECT substring_utf8(content, 1, 1200) AS excerpt, marker FROM table(${ident(db)}.agentguard_outside_content) WHERE ${within(r.session_id, Number(r.ts) - 1000, Number(r.ts) + 1000)} AND to_unix_timestamp64_milli(event_time) = ${Math.round(Number(r.ts))} AND tool_name = ${q(r.tool_name)} LIMIT 1`;

/** The settings of one rule, as stored, with the shared lists it reads (rule_id 'shared', #162). */
export const configSQL = (db, rule) => `SELECT rule_id, key, value, value_num, value_text, form, enabled, note, revision, updated_by, ${ms('updated_at')} FROM table(${ident(db)}.agentguard_rule_config) WHERE rule_id IN (${q(rule)}, 'shared') AND scope = '*' ORDER BY key, value`;
/** The rows of the four rules, for the test of Shared settings: what each rule makes of a call (#174). */
export const rulesConfigSQL = db => `SELECT rule_id, key, value, value_num, value_text, form, enabled, note, revision, updated_by, ${ms('updated_at')} FROM table(${ident(db)}.agentguard_rule_config) WHERE rule_id IN (${RULES.map(q).join(', ')}) AND scope = '*' ORDER BY key, value`;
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
  if (!RULES.includes(rule) && rule !== 'shared') throw new Error('unknown rule ' + rule);
  if (!rows.length) throw new Error('nothing to save');
  const num = n => { const v = Number(n); if (!Number.isFinite(v)) throw new Error('not a number: ' + n); return String(v); };
  // a row of a shared list is stored under rule_id 'shared'; any other row under the rule
  const owner = r => { const o = r.rule_id || rule; if (o !== rule && o !== 'shared') throw new Error('a row of ' + o + ' cannot be saved from ' + rule); return o; };
  const form = f => { if (!['', 'name', 'path', 'pattern'].includes(f || '')) throw new Error('unknown form ' + f); return q(f || ''); };
  const tuples = rows.map(r => `(${q(owner(r))}, ${q(r.key)}, ${q(r.value)}, ${num(r.value_num || 0)}, ${q(r.value_text || '')}, ${form(r.form)}, ${r.enabled === false ? 'false' : 'true'}, ${q(r.note || '')}, ${num((r.revision || 0) + 1)}, ${q(user || 'console')})`);
  return `INSERT INTO ${ident(db)}.agentguard_rule_config (rule_id, key, value, value_num, value_text, form, enabled, note, revision, updated_by) VALUES ${tuples.join(', ')}`;
}

/** Recent tool calls to test a part of Settings with (#163): the last distinct ones, newest first. */
export const recentCallsSQL = db => `SELECT tool_name, any(substring_utf8(tool_input, 1, 4000)) AS input, max(event_time) AS t FROM table(${ident(db)}.agentguard_cim_event) WHERE event_type = 'tool_invoke' AND event_time > add_hours(now(), -24) GROUP BY tool_name, city_hash64(tool_input) ORDER BY t DESC LIMIT 12`;

// ---- "Not recognised" on the Observed tab (#163): what passed a recognise step unrecognised ----
// The hints only rank a list. They raise no finding. `known` and `internal` are the values the page has.
const strs = list => `[${list.map(q).join(', ')}]`;
/** Programs no list knows, with how often each was given a URL that is not local, or an install word. */
export const unknownProgramsSQL = (db, f, known) => `SELECT program, count() AS n, count_if(position(args, '://') > 0 AND NOT match(args, '://(localhost|127\\\\.|\\\\[::1\\\\])')) AS with_url,
  count_if(match(args, '(^| )(install|add)( |$)')) AS installs, any(substring_utf8(concat(program, ' ', args), 1, 200)) AS example
FROM (SELECT array_join(array_zip(cmd_seg_program, cmd_seg_args)) AS p, p.1 AS program, p.2 AS args FROM table(${ident(db)}.agentguard_tool_event) WHERE event_type = 'tool_invoke' AND command_kind = 'shell' AND ${where('event_time', f)})
WHERE program != '' AND NOT has(${strs(known)}, program)
GROUP BY program ORDER BY with_url + installs DESC, n DESC LIMIT 25`;
/** Tools that returned a long text that was not treated as outside content, and are not part of the agent. */
export const notOutsideToolsSQL = (db, f, internal) => `SELECT tool_name, count() AS n, to_int64(avg(length_utf8(result_text))) AS chars
FROM table(${ident(db)}.agentguard_tool_event)
WHERE event_type = 'tool_complete' AND tool_category NOT IN ('shell', 'file_read', 'file_write', 'agent_internal') AND length_utf8(result_text) > 200 AND ${where('event_time', f)}
  AND NOT has(${strs(internal)}, lower(tool_name))
  AND NOT has((SELECT group_uniq_array(tool_name) FROM table(${ident(db)}.agentguard_outside_content) WHERE ${where('event_time', f)}), tool_name)
GROUP BY tool_name ORDER BY n DESC LIMIT 25`;
/** Tool calls where nothing was read (no command, URL, file or content), with the names of their long arguments. */
export const nothingReadSQL = (db, f, internal) => `SELECT tool_name, count() AS n, array_slice(group_uniq_array(arg), 1, 6) AS args
FROM (SELECT tool_name, array_join(if(empty(a), [''], a)) AS arg FROM (SELECT tool_name, extract_all(tool_args_flat, '(?m)^([A-Za-z_][A-Za-z0-9_.]*)=[^\\\\n]{40,}') AS a
  FROM table(${ident(db)}.agentguard_tool_event)
  WHERE event_type = 'tool_invoke' AND command = '' AND url = '' AND empty(file_paths) AND content = '' AND tool_category != 'agent_internal' AND ${where('event_time', f)} AND NOT has(${strs(internal)}, lower(tool_name))))
GROUP BY tool_name ORDER BY n DESC LIMIT 25`;
