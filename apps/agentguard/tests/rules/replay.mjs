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

// ---- 3. rp-003, once per agent format (timeplus-io/apps#117, #118) ----
// Each case is replayed as Claude Code, Codex, Hermes and OpenClaw hook rows. The rule must report
// the same tier for every agent, and stay silent for every agent on the benign cases.
const { AGENTS, hookRows, client } = await import('../lib/agents.mjs');
const { insertHooks } = client();
const { withFakes } = await import('../lib/agents.mjs');
const RANK = { seen: 1, handled: 2, leaves: 3, info: 1, warning: 2, critical: 3 };
// Replays the cases of one rule for every agent and compares, per session, the value of `field`
// in the rule's findings (for flows, the highest one of the session) with what the case expects.
async function matrix(rule, file, field, ready, stepwise = false) {
  const list = JSON.parse(readFileSync(new URL(file, import.meta.url), 'utf8')).cases;
  const mark = rule.replace('-', ''), want = new Map();
  const lines = [];
  for (const c of list) for (const agent of AGENTS) {
    const session = `${TAG}-${mark}-${c.id}-${agent}`;
    want.set(session, c[field]);
    lines.push(...hookRows(agent, session, withFakes(c.actions)));
  }
  for (let i = 0; i < 40; i++) {   // the rule joins its settings: wait until they are in force
    const [r] = await rows(`SELECT count() AS n FROM table(${DB}.agentguard_rule_config_current) WHERE rule_id = '${rule}' AND ${ready}`);
    if (r.n > 0) break;
    await new Promise(r => setTimeout(r, 500));
  }
  if (stepwise) {
    // A chain rule looks up what the session read before: write the actions one after the other.
    for (let step = 0; lines.some(l => l.step === step); step++) {
      await insertHooks(lines.filter(l => l.step === step));
      await new Promise(r => setTimeout(r, 2500));
    }
  } else await insertHooks(lines);
  const read = async () => {
    const m = new Map();
    for (const r of await rows(`SELECT session_id, ${field === 'severity' ? 'severity' : `json_extract_string(event_data, '${field}')`} AS v FROM table(${DB}.agentguard_security_events) WHERE rule_id = '${rule}' AND session_id LIKE '${TAG}-${mark}-%'`)) {
      if (!m.has(r.session_id) || (RANK[r.v] ?? 0) > (RANK[m.get(r.session_id)] ?? 0)) m.set(r.session_id, r.v);
    }
    return m;
  };
  const done = m => [...want].every(([s, v]) => v === null || m.get(s) === v);
  let got = await read();
  for (let i = 0; i < 60 && !done(got); i++) { await new Promise(r => setTimeout(r, 500)); got = await read(); }
  await new Promise(r => setTimeout(r, 2000));
  got = await read();
  const wrong = [];
  for (const [session, v] of want) {
    const have = got.get(session) ?? null;
    if (have !== v) wrong.push(`${session.slice(TAG.length + mark.length + 2)}: expected ${v} got ${have}`);
  }
  assert.deepEqual(wrong, [], `${rule} ${field} per case and agent`);
  return list.length;
}
const n3 = await matrix('rp-003', './cases-rp003.json', 'tier', `length(lists['pattern_escape']) > 0`);
const n1 = await matrix('rp-001', './cases-rp001.json', 'severity', `length(lists['sink_install']) > 0`, true);
const n4 = await matrix('rp-004', './cases-rp004.json', 'severity', `length(lists['popular_package']) > 0`, true);
const n2 = await matrix('rp-002', './cases-rp002.json', 'flow', `length(lists['secret_pattern']) > 0`);

// ---- 4. a saved setting changes the running rule, with no restart (#117) ----
// An exception takes one command out; switching a tier off silences it. Both are rows written to
// agentguard_rule_config, and both are taken back at the end.
const setting = (key, value, text, enabled) => post(`INSERT INTO ${DB}.agentguard_rule_config (rule_id, key, value, value_num, value_text, enabled, note, updated_by) VALUES ('rp-003', '${key}', '${value}', 1, '${text}', ${enabled}, 'make test-rules', 'test')`);
const inForce = async cond => {
  for (let i = 0; i < 40; i++) {
    const [r] = await rows(`SELECT count() AS n FROM table(${DB}.agentguard_rule_config_current) WHERE rule_id = 'rp-003' AND ${cond}`);
    if (r.n > 0) return;
    await new Promise(r => setTimeout(r, 500));
  }
  throw new Error('setting not in force: ' + cond);
};
const exception = `^chmod 777 ${TAG}\\.sh$`;
try {
  await setting('allow_command', exception.replaceAll('\\', '\\\\'), '', true);
  await setting('tier', 'tamper', 'off', true);
  await inForce(`has(lists['allow_command'], '${exception.replaceAll('\\', '\\\\')}') AND texts['tier:tamper'] = 'off'`);
  const live = [
    ['allowed', [{ kind: 'shell', command: `chmod 777 ${TAG}.sh` }], null],
    ['still-flagged', [{ kind: 'shell', command: `chmod 777 other.sh` }], 'escalation'],
    ['tier-off', [{ kind: 'shell', command: 'git config core.hooksPath /tmp/hooks' }], null],
  ];
  for (const [id, actions] of live) await insertHooks(hookRows('claudecode', `${TAG}-s-${id}`, actions));
  const seen = async () => new Map((await rows(`SELECT session_id, json_extract_string(event_data, 'tier') AS tier FROM table(${DB}.agentguard_security_events) WHERE rule_id = 'rp-003' AND session_id LIKE '${TAG}-s-%'`)).map(r => [r.session_id.slice(TAG.length + 3), r.tier]));
  let m = await seen();
  for (let i = 0; i < 40 && !m.has('still-flagged'); i++) { await new Promise(r => setTimeout(r, 500)); m = await seen(); }
  await new Promise(r => setTimeout(r, 1500));
  m = await seen();
  assert.deepEqual(live.map(([id]) => [id, m.get(id) ?? null]), live.map(([id, , tier]) => [id, tier]), 'settings applied to the running rule');
} finally {
  await setting('allow_command', exception.replaceAll('\\', '\\\\'), '', false);
  await setting('tier', 'tamper', 'block', true);
  await inForce(`texts['tier:tamper'] = 'block'`);
}

console.log(`ok: for ${AGENTS.join(', ')} alike, rp-003 gives the same tier on ${n3} cases, rp-002 the same flow on ${n2} rp-001 the same severity on ${n1} and rp-004 on ${n4}; an exception and a tier switch reach the running rule`);
console.log(`ok: ${compiled} patterns compile; ${cases.length} cases (${out.length} rows) raised the expected rules (${installed.join(', ')})`);
