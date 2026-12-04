// Live check of the brief's statements (#133): builds the briefs of a real session the way the page does
// and runs every statement, as Tabby's run_sql would, against the workspace.
//   TIMEPLUS_APP_URL (default http://localhost:8000), TIMEPLUS_WORKSPACE (default), TIMEPLUS_USER, TIMEPLUS_PASSWORD,
//   AGENTGUARD_DB (ag); SESSION=<id> picks the session, otherwise the one with the most tool calls in 14 days.
// Reads only. Fails when a statement is refused, fails, or returns more than Tabby's defaults allow.
import { Fleet, byTime, turnsOf } from '../../web/agent-monitor/src/model.js';
import { eventsSQL, metricsSQL, briefSQL } from '../../web/agent-monitor/src/queries.js';
import { turnBrief, sessionBrief, briefText, QUESTIONS, CAP } from '../../web/agent-monitor/src/brief.js';

const env = process.env, url = (env.TIMEPLUS_APP_URL || env.AGENTGUARD_TIMEPLUS_URL || 'http://localhost:8000').replace(/\/$/, ''), ws = env.TIMEPLUS_WORKSPACE || 'default', db = env.AGENTGUARD_DB || env.AGENTGUARD_DATABASE || 'ag';
const user = env.TIMEPLUS_USER || env.AGENTGUARD_USERNAME, pass = env.TIMEPLUS_PASSWORD || env.AGENTGUARD_PASSWORD;
const MAX_ROWS = 1000, MAX_BYTES = 16384; // Tabby's defaults: sql_max_rows, tool_result_max_bytes

async function query(sql) {
  const res = await fetch(`${url}/${ws}/api/v1beta2/queries`, { method: 'POST', body: JSON.stringify({ sql }),
    headers: { 'Content-Type': 'application/json', Accept: 'text/event-stream', ...(user ? { Authorization: 'Basic ' + Buffer.from(user + ':' + pass).toString('base64') } : {}) } });
  if (!res.ok) throw new Error(`${res.status} ${(await res.text()).slice(0, 400)}`);
  let cols = [], rows = [], ev = '';
  for (const line of (await res.text()).split('\n')) {
    if (!line.trim()) ev = ''; else if (line.startsWith('event:')) ev = line.slice(6).trim();
    else if (line.startsWith('data:')) { let d; try { d = JSON.parse(line.slice(5)); } catch { continue; }
      if (ev === 'query') { cols = (d.result && d.result.header) || cols; if (d.status === 'failed') throw new Error(d.message); } else if (ev === 'error') throw new Error(JSON.stringify(d)); else if (!ev && Array.isArray(d)) rows.push(...d); }
  }
  return { cols, rows };
}
const objects = ({ cols, rows }) => rows.map(r => Object.fromEntries(cols.map((c, i) => [c.name, r[i]])));
// what run_sql refuses outside a string, and its result as it reaches the model
const refused = sql => /\b(INSERT|OUTFILE|SETTINGS)\b/i.test(sql.replace(/'(?:[^'\\]|\\.)*'/g, "''")) || /;/.test(sql) || !/^\s*SELECT\b/i.test(sql);

let session = env.SESSION;
if (!session) session = (await query(`SELECT session_id, count_if(event_type = 'tool_invoke') AS calls FROM table(${db}.agentguard_cim_event) WHERE _tp_time > now() - 14d GROUP BY session_id ORDER BY calls DESC LIMIT 1`)).rows[0][0];
const from = Date.now() - 30 * 86400000, f = new Fleet();
const events = objects(await query(eventsSQL(db, { from, session, bounded: true }))); for (const r of events) r.ts = Number(r.ts) || 0;
events.sort(byTime).forEach(r => f.event(r));
for (const r of objects(await query(metricsSQL(db, { from, session, bounded: true })))) f.metric(r);
const s = f.sessions.get(session), now = Date.now(), turns = turnsOf(s, now);
const size = t => s.tools.filter(c => c.start >= t.start && c.start < t.end).length, big = turns.reduce((a, t) => size(t) > size(a) ? t : a, turns[0]);
console.log(`session ${session} (${s.agent}): ${turns.length} turns, ${s.tools.length} tool calls; largest turn ${big.n} with ${size(big)} calls`);

let bad = 0; const ran = new Set();
async function check(what, brief, statements) {
  const chars = briefText(brief).length; console.log(`\n${what}: ${chars} characters`);
  if (chars > CAP) { bad++; console.log(`  FAIL over ${CAP} characters`); }
  for (const [name, sql] of statements) {
    if (!brief.context.includes(sql) || ran.has(sql)) continue; ran.add(sql); // only what this brief gives, each statement once
    if (refused(sql)) { bad++; console.log(`  FAIL ${name}: run_sql would refuse it`); continue; }
    const t = Date.now();
    try {
      const r = await query(sql), bytes = Buffer.byteLength(JSON.stringify({ sql, columns: r.cols, rows: r.rows, row_count: r.rows.length }));
      const over = r.rows.length > MAX_ROWS || bytes > MAX_BYTES; if (over) bad++;
      console.log(`  ${over ? 'FAIL' : 'ok  '} ${name.padEnd(9)} ${String(r.rows.length).padStart(4)} rows ${String(bytes).padStart(6)} bytes ${String(Date.now() - t).padStart(5)} ms`);
    } catch (e) { bad++; console.log(`  FAIL ${name}: ${e.message.slice(0, 300)}`); }
  }
}
const lastTurn = turns[turns.length - 1];
for (const q of Object.keys(QUESTIONS)) {
  for (const [label, t] of [['largest turn', big], ['last turn', lastTurn]]) { const b = turnBrief(s, t, now, t === lastTurn, { db, question: q }); await check(`${label} ${t.n} · ${q}`, b, Object.entries(briefSQL(db, { session, from: b.from, to: b.to }))); }
  const b = sessionBrief(s, now, { db, question: q }); await check(`session · ${q}`, b, Object.entries(briefSQL(db, { session, from: b.from, to: b.to })));
}
if (env.PRINT) console.log('\n' + briefText(turnBrief(s, big, now, false, { db })) + '\n\n' + briefText(sessionBrief(s, now, { db })));
console.log(bad ? `\n${bad} FAILED` : '\nall statements ran within the caps'); process.exit(bad ? 1 : 0);
