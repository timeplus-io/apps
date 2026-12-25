// Live check of the SQL tab of a pattern (timeplus-io/apps#224): the query it shows (web/threat-monitor/src/fw/patternsql.js),
// run as it stands, finds the events that the app's own views find when their bodies run over the same actions (views.mjs), that the
// Match line below it finds (past.js), and for the shipped patterns those that the running views found. For every shipped pattern, every example of the language, and patterns with many steps.
//
// The actions are written straight into agentguard_action, made from the rows of each pattern: every way through it, and the
// same way with one thing wrong at its end. They are taken away at the end.
//
//   TIMEPLUS_URL=http://localhost:8123 TIMEPLUS_USER=... TIMEPLUS_PASSWORD=... make test-trial
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { client, cleanup } from '../lib/agents.mjs';
import { SENTENCES, DEFINES, compile, sentences } from '../../rules/patterns.mjs';
import { past } from '../../web/threat-monitor/src/fw/past.js';
import { matchSQL, calledIn } from '../../web/threat-monitor/src/fw/patternsql.js';
import { toForm, inOrder } from '../../web/threat-monitor/src/fw/language.js';
import { byViews } from './views.mjs';
import { ACTIONS } from '../../web/threat-monitor/src/fw/model.js';

const api = client(), { rows: query, db } = api, TAG = 'psql-' + Date.now().toString(36), sleep = ms => new Promise(r => setTimeout(r, ms));
const read = f => sentences(readFileSync(new URL(f, import.meta.url), 'utf8')), acts = new Set(ACTIONS.map(a => a[0])), GROUPS = ['risky', 'leaves', 'public', 'call', 'any'];
const own = (name, text) => ({ kind: 'pattern', name, text: `PATTERN ${name}: ${text}` });
const LIST = [...SENTENCES, ...read('../patterns/examples.agp'), ...read('../threat-monitor/fixtures/more.agp'),
  own('secret_theft', 'page THEN WITHIN 10m run WHERE named_by_user = no THEN WITHIN 10m read_secrets OR vault_yml THEN WITHIN 5m send WHERE target = page.names OR post'),
  own('every_part', 'page AS first THEN WITHIN 10m (read_secrets THEN WITHIN 5m send WHERE target = first.names) OR ALL(post, push) WITHIN 5m THEN WITHIN 10m fetch WHERE named_by_user = no TIMES 3 WITHIN 1m'),
  own('names_that_are_words', 'fetch AS any THEN WITHIN 1m run AS session_id WHERE host = any.host THEN WITHIN 1m send AS left WHERE uses = session_id.gives AND target != "it\'s \\\\ -- not"'),
  own('either_name', 'fetch AS x OR read_secrets AS x THEN WITHIN 1m risky WHERE target = x.names THEN any WHERE uses = x.names')].filter(s => s.kind === 'pattern').map(s => ({ ...s, both: true }));
const LONG = [own('all_of_four', 'ALL(run, fetch, send, install) WITHIN 5m THEN WITHIN 5m destroy').text.replace(', install', ''), own('twenty_steps', Array(5).fill('run TIMES 4 WITHIN 5m').join(' THEN WITHIN 5m ')).text, own('all_64', 'ALL(run, fetch, send, install)').text]
  .map(text => ({ name: /PATTERN (\w+)/.exec(text)[1], text }));      // the most rows a pattern can have is 64: here only the query that is shown
let n = 0; const ends = new Map(), lines = [], ways = [];

/** Every way through the rows of a pattern. */
const through = (rows, s = 0) => rows.filter(r => r.from_state === s).flatMap(r => r.final ? [[r]] : through(rows, r.to_state).map(w => [r, ...w]));
/** The actions that go a way: one of each row, with the facts it asks for. `how`: what is wrong, or other, at the end. */
function walk(name, way, how) {
  const session = `${TAG}-${name}-${++n}`, list = way.map(r => ({ action: acts.has(r.action) ? r.action : r.action === 'any' ? 'message' : r.action === 'call' || GROUPS.includes(r.action) ? 'zz_test' : r.action, groups: GROUPS.includes(r.action) && r.action !== 'any' ? [r.action] : [], facts: {} }));
  way.forEach((r, i) => {
    const f = list[i].facts, last = i === way.length - 1;
    for (const c of r.needs) { const not = c.indexOf('!='), at = not > 0 ? not : c.indexOf('='), k = c.slice(0, at), v = c.slice(at + (not > 0 ? 2 : 1)); if (not > 0 ? last && how === 'need' : !(last && how === 'need' && c === r.needs[r.needs.length - 1])) (f[k] ||= []).push(v); }
    for (const l of r.link) { const at = l.indexOf('='), key = l.slice(at + 1), [state, k] = l.includes('.') ? [Number(key.split('.')[0]), key.slice(key.indexOf('.') + 1)] : [r.from_state, key], from = list[way.findIndex(x => x.to_state === state)], v = `v${n}-${state}-${k}`;
      (from.facts[k] ||= []).push(last && how === 'capitals' ? v.toUpperCase() : v); (f[l.slice(0, at)] ||= []).push(last && how === 'link' ? 'another' : v); }
  });
  if (how === 'capitals') { const x = list[list.length - 1]; if (x.action === 'zz_test' || x.action === 'message') { x.action = 'install'; } }
  const w = way[way.length - 1].within_s, end = Date.now() - 3000, at = way.map((_, i) => end - (way.length - 1 - i) * 1000 - (how === 'late' && i < way.length - 1 ? (w || 1800) * 1000 : 0)), ids = way.map((_, i) => `${session}-${i}`);
  // the last action as a part of the call before it: a later part, or an earlier one
  if (how === 'part' || how === 'before') { ids[ids.length - 1] = ids[ids.length - 2]; at[at.length - 1] = at[at.length - 2]; }
  list.forEach((x, i) => lines.push([new Date(at[i]).toISOString().replace('T', ' ').replace('Z', ''), session, 'claudecode', 'test', '', '', ids[i], 'Bash', ids[i], x.action, x.groups, how === 'part' && i === list.length - 1 ? 2 : how === 'before' && i === list.length - 2 ? 2 : 1, 'test', x.facts]));
  ways.push(how); return ids[ids.length - 1];
}

let failure;
try {
  // a shipped pattern as it is stored there: that is what the running views read
  const stored = await query(`SELECT pattern, from_state, to_state, final, action, needs, within_s, link FROM table(${db}.agentguard_pattern) WHERE enabled`);
  for (const s of [...LIST, ...LONG]) {
    const c = compile(s.text, DEFINES), there = stored.filter(r => r.pattern === s.name); assert.ok(c.ok, c.error); s.rows = inOrder(there.length ? there : c.rows);
    const form = toForm(s.text).patterns[0]; s.sql = matchSQL(s.rows, { db, title: s.name, called: calledIn(form, toForm(DEFINES).defines), isAction: a => acts.has(a), isGroup: g => GROUPS.includes(g) });
    const all = through(s.rows), found = [];
    for (const way of s.both ? all : all.slice(0, 3)) {
      const end = way[way.length - 1]; found.push(walk(s.name, way, ''));
      if (!s.both || way !== all[0] && way !== all[all.length - 1]) continue;
      if (end.needs.length) walk(s.name, way, 'need'); if (end.link.length) walk(s.name, way, 'link'); if (end.link.some(l => l.startsWith('target=')) && !(acts.has(end.action) && end.action !== 'install')) found.push(walk(s.name, way, 'capitals'));
      if (way.length > 1) { found.push(walk(s.name, way, 'part')); walk(s.name, way, 'before'); walk(s.name, way, 'late'); }
    }
    ends.set(s.name, found);
  }
  for (const how of ['need', 'link', 'capitals', 'part', 'before', 'late']) assert.ok(ways.includes(how), how);
  await api.insert('agentguard_action', ['event_time', 'session_id', 'agent_type', 'agent_id', 'deployment_id', 'run_id', 'event_id', 'tool_name', 'call_id', 'action', 'groups', 'segment', 'matched_by', 'facts'], lines);
  for (let i = 0; i < 40; i++) { await sleep(500); if (Number((await query(`SELECT count() AS n FROM table(${db}.agentguard_action) WHERE session_id LIKE '${TAG}-%'`))[0].n) === lines.length) break; }
  await sleep(6000);                                                    // the running views

  const P = await past({ db, query }), views = await byViews({ db, query, P }), took = [], todo = [...LIST, ...LONG], shipped = new Set(SENTENCES.map(s => s.name)), only = l => new Set(l.map(r => r.event_id)), minus = (a, b) => [...a].filter(x => !b.has(x));
  const live = await query(`SELECT DISTINCT pattern, event_id FROM table(${db}.agentguard_pattern_match) WHERE final AND session_id LIKE '${TAG}-%'`); let events = 0;
  const work = async () => { for (let s; (s = todo.shift());) {
    const t = Date.now(), rows = await query(s.sql), shown = only(rows); took.push([Date.now() - t, s.name]); events += shown.size;
    assert.equal(shown.size, rows.length, `${s.name}: one row of an event`); assert.deepEqual(ends.get(s.name).filter(e => !shown.has(e)), [], `${s.name}: the ways through it`);
    if (!s.both) continue;
    const ask = async m => only(await query(P.bounded(`SELECT DISTINCT event_id FROM (${m})`))), line = await ask(P.matches(s.rows)[0]), old = await ask(views(s.rows));
    assert.deepEqual([minus(shown, old), minus(old, shown)], [[], []], `${s.name}: the query that is shown, and the bodies of the views\n${s.sql}`);
    assert.deepEqual([minus(shown, line), minus(line, shown)], [[], []], `${s.name}: the query that is shown, and the Match line`);
    if (shipped.has(s.name)) { const mine = new Set([...shown].filter(e => e.startsWith(TAG))), ran = only(live.filter(r => r.pattern === s.name)); assert.deepEqual([minus(mine, ran), minus(ran, mine)], [[], []], `${s.name}: the running views`); }
  } };
  await Promise.all([work(), work()]); took.sort((a, b) => b[0] - a[0]);
  console.log(`ok: the SQL of ${LIST.length + LONG.length} patterns finds what the Match line, the bodies of the views and the running views find (${events} events; the slowest: ${took.slice(0, 3).map(([ms, w]) => `${w} ${ms} ms`).join(', ')})`);
} catch (e) { failure = e; }
await cleanup(api, TAG);
if (failure) throw failure;
