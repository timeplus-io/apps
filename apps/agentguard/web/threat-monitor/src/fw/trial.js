// "Try a command": how a made-up call is read, with the settings as they are saved or with a draft. No second engine: each step is the
// statement of the app's own materialized view (mv_call, mv_action, mv_pattern_start, mv_pattern_step, mv_rule_match,
// mv_finding), read from the server, with its source stream replaced by the rows of the step before. Every statement is
// a bounded SELECT and nothing is written.
import { q as lit } from '../queries.js';

export const VIEWS = ['mv_session_prompt', 'mv_call', 'mv_action', 'mv_pattern_start', 'mv_pattern_step', 'mv_rule_match', 'mv_finding'];
export const viewsSQL = db => `SELECT name, create_table_query AS query FROM system.tables WHERE database = ${lit(db)} AND name IN (${VIEWS.map(lit).join(', ')})`;
export const LINES = 40;
const START = Date.UTC(2026, 0, 2);      // when the made-up session ends: no view looks at the clock, so the same calls give the same answer

const EVENT = Object.fromEntries('event_type agent_type agent_id deployment_id session_id run_id tool_name tool_input tool_result user_message assistant_message hook_decision raw_hook_name raw_event_data'
  .split(' ').map(c => [c, 'string']));
const EVENT_TYPES = { event_time: 'datetime64(3)', ...EVENT, tool_success: 'bool' };

/** The lines of the box as events of one session. A line is a shell command; `Tool {json}` is a call of another tool;
 *  `user:` is what the user asks and `result:` what the call above it returned. -> {events, error} */
export function events(text) {
  const out = [], calls = [];
  const lines = String(text).split('\n').map((l, i) => ({ n: i + 1, text: l.trim() })).filter(l => l.text);
  if (!lines.length) return { events: [], error: 'Write a call first.' };
  if (lines.length > LINES) return { events: [], error: `At most ${LINES} lines.` };
  for (const { n, text: t } of lines) {
    const said = /^(user|result):\s*(.*)$/i.exec(t), tool = /^([A-Za-z_][\w.-]*)\s+(\{.*\})$/.exec(t);
    if (said && said[1].toLowerCase() === 'user') { calls.push({ prompt: said[2], text: t, line: n }); continue; }
    if (said) {
      const c = calls.at(-1);
      if (!c || !c.tool) return { events: [], error: `Line ${n}: "result:" comes after the call it belongs to.` };
      c.result = c.result ? `${c.result}\n${said[2]}` : said[2];
      continue;
    }
    if (tool) {
      try { JSON.parse(tool[2]); } catch (e) { return { events: [], error: `Line ${n}: the input of ${tool[1]} is not valid JSON.` }; }
      calls.push({ tool: tool[1], input: tool[2], text: t, line: n });
    } else calls.push({ tool: 'Bash', input: JSON.stringify({ command: t }), text: t, line: n });
  }
  // two seconds apart: each event has a time of its own, by which its rows are found again
  let at = START - calls.length * 2000, turn = 0;
  const base = { agent_type: 'claude_code', agent_id: 'test', deployment_id: '', session_id: 'test', run_id: '', tool_name: '', tool_input: '', tool_result: '',
    user_message: '', assistant_message: '', hook_decision: '', raw_hook_name: '', raw_event_data: '{}', tool_success: true };
  calls.forEach((c, i) => {
    at += 1000;
    if (!c.tool) { turn++; out.push({ ...base, turn, line: c.line, text: c.text, event_time: at, event_type: 'user_input', user_message: c.prompt }); at += 1000; return; }
    const call = { ...base, turn, line: c.line, text: c.text, tool_name: c.tool, tool_input: c.input, raw_event_data: JSON.stringify({ tool_use_id: `call-${i + 1}` }) };
    out.push({ ...call, event_time: at, event_type: 'tool_invoke' });
    out.push({ ...call, event_time: at += 1000, event_type: 'tool_complete', tool_result: c.result || '' });
  });
  return { events: out, error: '' };
}

/** A view of the server as {columns: name -> type, body: its SELECT}. */
export function parseView(query) {
  const m = /\n\)\s+AS\s+(SELECT[\s\S]*)$/.exec(query);
  if (!m) throw new Error('The statement of a view of the app could not be read.');
  const columns = {};
  for (const [, name, type] of query.slice(0, m.index).matchAll(/^\s*`([^`]+)` (.+?),?$/gm)) if (!name.startsWith('_tp_')) columns[name] = type.replace(/ (DEFAULT|CODEC|COMMENT) .*$/, '');
  return { columns, body: m[1].replace(/\s+EMIT TIMEOUT \S+\s*$/, '').replace(/\s+SETTINGS\s+[\w\s=,']+$/, '') };
}

export const isTime = t => /^datetime/.test(t);
/** Rows as a table of a statement. They travel as one quoted JSON text, so no value can change the statement. `name`: the
 *  text is given a name before the statement, which reads it in several places. */
export function tableOf(types, rows, name = '') {
  const names = Object.keys(types);
  const type = `array(tuple(${names.map(n => isTime(types[n]) ? 'int64' : types[n].replace(/low_cardinality\((\w+)\)/, '$1')).join(', ')}))`;
  const cols = names.map((n, i) => isTime(types[n]) ? `from_unix_timestamp64_milli(r.${i + 1}) AS ${n}` : `r.${i + 1} AS ${n}`);
  return `(SELECT ${cols.join(', ')}, event_time AS _tp_time FROM (SELECT array_join(json_extract(${name || lit(JSON.stringify(rows.map(r => names.map(n => r[n]))))}, ${lit(type)})) AS r))`;
}

const swap = (body, from, to, view) => {
  const out = body.replace(from, () => to);
  if (out === body) throw new Error(`The view ${view} is not as this page expects it.`);
  return out;
};

/** Runs events through every step. `query(sql)` answers with rows as objects. `draft`: tables that stand for the saved
 *  settings, by the name of their stream (`draft()` of past.js). */
export async function trial({ db, query, events: given, draft = {} }) {
  const V = {};
  for (const r of await query(viewsSQL(db))) V[r.name] = parseView(r.query);
  for (const v of VIEWS) if (!V[v]) throw new Error(`The view ${v} is not on this server.`);

  // a view with its source given, its settings read as tables, and its times as numbers
  const run = (view, sources, change = b => b) => {
    let body = change(V[view].body);
    for (const [name, table] of Object.entries(sources)) body = swap(body, new RegExp(`\\b${db}\\.${name}\\b`, 'g'), table, view);
    for (const [name, table] of Object.entries(draft)) body = body.replace(new RegExp(`\\b${db}\\.${name}\\b`, 'g'), () => table);
    body = body.replace(new RegExp(`\\b(FROM|JOIN)(\\s+)(${db}\\.agentguard_\\w+)`, 'g'), '$1$2table($3)');
    // one JSON text a row, written by the engine: the endpoint gives an array(array(uint8)) back as base64
    const cols = Object.entries(V[view].columns);
    return query(`SELECT /* ${view} */ to_json_string((${cols.map(([c, t]) => isTime(t) ? `to_unix_timestamp64_milli(${c})` : c).join(', ')})) AS row FROM (${body})`)
      .then(rows => rows.map(r => Object.fromEntries(JSON.parse(r.row).map((v, i) => [cols[i][0], isTime(cols[i][1]) ? Number(v) : v]))));
  };

  // 1  the calls and their actions; a turn is asked for with its own prompt, as mv_call finds it when the call comes
  const calls = [];
  for (const turn of new Set(given.map(e => e.turn))) {
    const of = given.filter(e => e.turn === turn);
    const prompt = swap(V.mv_session_prompt.body, new RegExp(`\\b${db}\\.agentguard_cim_event\\b`), tableOf(EVENT_TYPES, of.filter(e => e.event_type === 'user_input')), 'mv_session_prompt');
    calls.push(...await run('mv_call', { agentguard_cim_event: tableOf(EVENT_TYPES, of), agentguard_session_prompt: `(${prompt})` }));
  }
  const actions = await run('mv_action', { agentguard_call: tableOf(V.mv_call.columns, calls) });

  // 2  the patterns: the first step, then one more step for as long as something moves on
  const A = tableOf(V.mv_action.columns, actions), M = V.mv_pattern_start.columns;
  const matches = await run('mv_pattern_start', { agentguard_action: A });
  for (let last = matches.filter(m => !m.final), i = 0; last.length && i < 20; i++) {
    const next = await run('mv_pattern_step', { agentguard_action: A, agentguard_pattern_match: tableOf(M, last) },
      // the range join is for a stream; the window itself (within_s) is another condition of the same statement
      b => swap(b, /\s+AND date_diff_within\([^()]*\)/, '', 'mv_pattern_step'));
    matches.push(...next);
    last = next.filter(m => !m.final);
  }

  // 3  the rules, and one finding per rule and event
  const ruled = await run('mv_rule_match', { agentguard_pattern_match: tableOf(M, matches) });
  const findings = await run('mv_finding', {}, b => swap(swap(b, new RegExp(`tumble\\(${db}\\.agentguard_rule_match, \\w+\\)`), tableOf(V.mv_rule_match.columns, ruled), 'mv_finding'),
    /m\.window_start,\s*/, '', 'mv_finding'));
  return { events: given, calls, actions, matches, findings };
}

// Facts that only tie events together, or say what the action beside them says
const INNER = ['call_id', 'turn', 'gives', 'uses', 'recognised', 'unknown', 'outcome', 'of'];

/** What was read, one line for each part of the call: [{ text, actions: [label], facts: ['kind = system'], known }]. */
export function parts(r, fw) {
  const at = Object.fromEntries(r.events.map(e => [e.event_time, e])), of = Object.fromEntries(r.calls.map(c => [c.event_id, { ...c, event: at[c.event_time] }])), out = new Map();
  const acts = r.actions.map(a => ({ ...a, call: of[a.event_id] })).filter(a => a.call && a.segment).sort((a, b) => a.event_time - b.event_time || a.segment - b.segment || a.action.localeCompare(b.action));
  for (const a of acts) {
    const key = a.event_id + ' ' + a.segment, e = a.call.event, line = a.call.part_text.find((t, i) => a.call.part_kind[i] === 'line' && Number(a.call.part_seg[i]) === a.segment);
    const p = out.get(key) || out.set(key, { text: line || e.text, actions: [], facts: [], known: false }).get(key), un = a.action === 'call' && (a.facts.recognised || []).includes('no');
    if (!un) { p.known = true; const l = a.action === 'call' ? 'Known' : fw.nameOf(a.action); if (!p.actions.includes(l)) p.actions.push(l); }
    for (const [k, v] of Object.entries(a.facts)) if (!INNER.includes(k)) for (const x of v.filter(Boolean)) { const t = `${k} = ${x}`; if (!p.facts.includes(t)) p.facts.push(t); }
  }
  return [...out.values()];
}
