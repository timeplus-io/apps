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

/** Events per rule and severity, for the left navigation. */
export const countsSQL = (db, f) => `SELECT rule_id, severity, count() AS n, count_distinct(session_id) AS sessions FROM table(${ident(db)}.agentguard_security_events) WHERE ${current} AND ${where('detected_at', f)} GROUP BY rule_id, severity`;
/** The agents seen in the range, with their kind. */
export const agentsSQL = (db, f) => `SELECT agent_id, any(agent_type) AS agent_type, count() AS n FROM table(${ident(db)}.agentguard_tool_event) WHERE event_time > add_hours(now(), -${hours(f.hours)}) AND agent_id != '' GROUP BY agent_id ORDER BY n DESC LIMIT 30`;
/** The latest events of one rule, newest first. */
export const eventsSQL = (db, rule, f, limit = 200) => `SELECT ${ms('detected_at')}, severity, agent_id, session_id, tool_name, message, event_data FROM table(${ident(db)}.agentguard_security_events) WHERE rule_id = ${q(rule)} AND ${current} AND ${where('detected_at', f)} ORDER BY detected_at DESC LIMIT ${Math.min(500, limit | 0)}`;

/** The numbers of a rule's overview that are not counts of its events. One row. */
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
  if (rule === 'rp-001') return `SELECT ${ms('event_time')}, source_kind, tool_name, substring(source_ref, 1, 160) AS source_ref, marker != '' AS marked, agent_id, session_id FROM table(${d}.agentguard_outside_content) WHERE ${t} ORDER BY event_time DESC LIMIT 100`;
  if (rule === 'rp-002') return `SELECT ${ms('max(last_seen)')}, any(secret_type) AS secret_type, fingerprint, any(masked) AS masked, array_string_concat(group_uniq_array(flow), ', ') AS flows, array_string_concat(array_slice(group_uniq_array(where_found), 1, 3), ', ') AS where_found, count_distinct(session_id) AS sessions FROM table(${d}.agentguard_secret_flows) WHERE last_seen > add_hours(now(), -${hours(f.hours)})` + (f.agent ? ` AND agent_id = ${q(f.agent)}` : '') + ' GROUP BY fingerprint ORDER BY ts DESC LIMIT 100';
  if (rule === 'rp-003') return `SELECT program, count() AS n FROM (SELECT array_join(cmd_programs) AS program FROM table(${d}.agentguard_tool_event) WHERE event_type = 'tool_invoke' AND command_kind = 'shell' AND ${t}) GROUP BY program ORDER BY n DESC LIMIT 12`;
  return `SELECT ${ms('event_time')}, ecosystem, substring(package, 1, 120) AS package, version, method, source_kind, substring(source, 1, 120) AS source, lookalike, agent_id, session_id FROM table(${d}.agentguard_installs) WHERE ${t} ORDER BY event_time DESC LIMIT 200`;
}

/** The settings of one rule, as stored. */
export const configSQL = (db, rule) => `SELECT key, value, value_num, value_text, enabled, note, revision, updated_by, ${ms('updated_at')} FROM table(${ident(db)}.agentguard_rule_config) WHERE rule_id = ${q(rule)} AND scope = '*' ORDER BY key, value`;
/** Whether the saved settings have reached the running rule. One row with the roll-up time. */
export const inForceSQL = (db, rule) => `SELECT ${ms('updated_at')} FROM table(${ident(db)}.agentguard_rule_config_current) WHERE rule_id = ${q(rule)}`;
/** The query of a running view, as the server holds it. */
export const viewSQL = (db, view) => `SELECT create_table_query AS sql FROM system.tables WHERE database = ${q(ident(db))} AND name = ${q(ident(view))}`;

/**
 * The insert that saves changed settings. A row is { key, value, value_num, value_text, enabled,
 * note, revision }. A setting is never deleted: `enabled: false` takes it out and keeps the row.
 */
export function saveSQL(db, rule, rows, user) {
  if (!RULES.includes(rule)) throw new Error('unknown rule ' + rule);
  if (!rows.length) throw new Error('nothing to save');
  const num = n => { const v = Number(n); if (!Number.isFinite(v)) throw new Error('not a number: ' + n); return String(v); };
  const tuples = rows.map(r => `(${q(rule)}, ${q(r.key)}, ${q(r.value)}, ${num(r.value_num || 0)}, ${q(r.value_text || '')}, ${r.enabled === false ? 'false' : 'true'}, ${q(r.note || '')}, ${num((r.revision || 0) + 1)}, ${q(user || 'console')})`);
  return `INSERT INTO ${ident(db)}.agentguard_rule_config (rule_id, key, value, value_num, value_text, enabled, note, revision, updated_by) VALUES ${tuples.join(', ')}`;
}
