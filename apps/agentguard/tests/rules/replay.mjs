// Live check of the detection rules (timeplus-io/apps#112, #113). Needs a Timeplus with this app
// installed.
//
// 1. Every regex of every rule is compiled by the server, with the SQL text the rule file holds. A
//    pattern RE2 rejects stops its whole view on the first row that reaches it, and nothing says so
//    at install (#112).
// 2. cases.json holds prompts, tool calls and tool results with the rules each one must raise. Each
//    is written to agentguard_cim_event, the stream the rule views read, and the rules that fired
//    are compared with the expected ones. A benign case that raises a rule fails as much as a
//    missed one. A pattern that can never match (#113) fails its case.
//
//   TIMEPLUS_URL=http://localhost:8123 TIMEPLUS_USER=... TIMEPLUS_PASSWORD=... make test-rules
//
// It leaves its rows (and the detections and threats they raise) in the target, under session ids
// that start with `rules-`. Run it against a development instance.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { ruleFiles, patterns } from './patterns.mjs';

const URL_ = (process.env.TIMEPLUS_URL || 'http://localhost:8123').replace(/\/$/, '');
const DB = process.env.TIMEPLUS_DB || 'ag';
const USER = process.env.TIMEPLUS_USER || 'default', PASSWORD = process.env.TIMEPLUS_PASSWORD || '';
const TAG = 'rules-' + Date.now().toString(36);

async function post(sql, body = '') {
  const res = await fetch(URL_ + '/?query=' + encodeURIComponent(sql), {
    method: 'POST', body: body || undefined,
    headers: { Authorization: 'Basic ' + Buffer.from(USER + ':' + PASSWORD).toString('base64') },
  });
  const text = await res.text();
  if (!res.ok) throw new Error(text.trim() + '\n  in: ' + sql.slice(0, 300));
  return text;
}
const rows = async sql => (await post(sql + ' FORMAT JSONEachRow')).split('\n').filter(Boolean).map(l => JSON.parse(l));

// ---- 1. the server compiles every pattern, and receives it as the rule file means it ----
const broken = [];
let compiled = 0;
for (const f of ruleFiles()) for (const p of patterns(f).found) {
  compiled++;
  try {
    const [r] = await rows(`SELECT match('', '${p.literal}') AS m, hex('${p.literal}') AS h`);
    if (Buffer.from(r.h, 'hex').toString('utf8') !== p.regex) broken.push(`${f}: the server reads ${p.literal} as ${JSON.stringify(Buffer.from(r.h, 'hex').toString('utf8'))}`);
  } catch (e) { broken.push(`${f}: ${p.literal}\n    ${e.message.split('\n')[0].slice(0, 200)}`); }
}
assert.deepEqual(broken, [], 'patterns the server cannot use');

// ---- 2. the installed views raise the expected rules ----
const installed = (await rows(`SELECT name FROM system.tables WHERE database = '${DB}' AND name LIKE 'mv_rule_%'`)).map(r => r.name).sort();
const { cases } = JSON.parse(readFileSync(new URL('./cases.json', import.meta.url), 'utf8'));
const COLS = ['event_time', 'event_type', 'agent_type', 'agent_id', 'deployment_id', 'session_id', 'run_id', 'tool_name', 'tool_input', 'tool_result', 'user_message', 'raw_hook_name', 'raw_event_data'];
let clock = Date.now() - 60000;
const stamp = () => new Date(clock += 10).toISOString().replace('T', ' ').replace('Z', '');
const out = [], expected = new Map();
// Benign rows go first: a view that stops on a pattern stops on the first row that reaches it.
for (const c of [...cases].sort((a, b) => a.expect.length - b.expect.length)) {
  const session = `${TAG}-${c.id}`;
  expected.set(session, c.expect);
  const row = (type, tool, input, result, prompt) => out.push(JSON.stringify([stamp(), type, 'claudecode', 'rules-test', 'test', session, 'r1', tool, input, result, prompt, type, '{}']));
  if (c.prompt !== undefined) { row('user_input', '', '', '', c.prompt); continue; }
  row('tool_invoke', c.tool, c.input, '', '');
  if (c.result !== undefined) row('tool_complete', c.tool, c.input, c.result, '');
}
await post(`INSERT INTO ${DB}.agentguard_cim_event (${COLS.join(', ')}) FORMAT JSONCompactEachRow`, out.join('\n'));

// Wait until every expected rule has fired, then a little longer for anything unexpected.
const fired = async () => {
  const got = new Map([...expected.keys()].map(s => [s, new Set()]));
  for (const r of await rows(`SELECT session_id, rule_id FROM table(${DB}.agentguard_security_events) WHERE session_id LIKE '${TAG}-%'`)) got.get(r.session_id)?.add(r.rule_id);
  return got;
};
const complete = got => [...expected].every(([s, want]) => want.every(r => got.get(s).has(r)));
let got = await fired();
for (let i = 0; i < 40 && !complete(got); i++) { await new Promise(r => setTimeout(r, 500)); got = await fired(); }
await new Promise(r => setTimeout(r, 1500));
got = await fired();

const wrong = [];
for (const [session, want] of expected) {
  const have = [...got.get(session)].sort(), need = [...want].sort();
  if (have.join() !== need.join()) wrong.push(`${session.slice(TAG.length + 1)}: expected [${need}] got [${have}]`);
}
assert.deepEqual(wrong, [], `rules fired per case (installed views: ${installed.join(', ')})`);

console.log(`ok: ${compiled} patterns compile; ${cases.length} cases (${out.length} rows) raised the expected rules (${installed.join(', ')})`);
