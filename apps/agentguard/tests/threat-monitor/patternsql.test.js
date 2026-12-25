// The SQL tab of a pattern (timeplus-io/apps#224): the text of the query. That it finds the same events as the Match line and the
// running views is checked on a server by tests/findings/patternsql.mjs.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as P from '../../rules/patterns.mjs';
import { matchSQL, calledIn, sqlPieces } from '../../web/threat-monitor/src/fw/patternsql.js';
import { toForm } from '../../web/threat-monitor/src/fw/language.js';

const read = f => P.sentences(readFileSync(new URL(f, import.meta.url), 'utf8')), LIST = [...P.SENTENCES, ...read('../patterns/examples.agp'), ...read('./fixtures/more.agp')].filter(s => s.kind === 'pattern');
const GROUPS = ['risky', 'leaves', 'public', 'call', 'any'], both = ['call', 'odd'];
const sql = (text, more = {}) => { const c = P.compile(text, P.DEFINES); assert.ok(c.ok, c.error); const f = toForm(text).patterns[0];
  return matchSQL(c.rows, { db: 'ag', title: f.name, called: calledIn(f, toForm(P.DEFINES).defines), isAction: a => !GROUPS.includes(a) || both.includes(a), isGroup: g => GROUPS.includes(g) || both.includes(g), ...more }); };
const steps = q => [...q.matchAll(/^ {2}(\w+) AS \($/gm)].map(m => m[1]);

test('Steered by a name, as it is shown', () => {
  assert.equal(sql(LIST.find(s => s.name === 'steered_by_a_name').text, { title: 'Steered by a name' }), String.raw`-- The events of the last 7 days that match Steered by a name.
-- The running views make the same check on each new event.
WITH
  actions AS (
    SELECT event_time, session_id, agent_id, tool_name, event_id, segment, action, groups, facts,
    -- the package an install names, in small letters, as a page may write it with capitals. Not a path, a URL or a file
    if(action = 'install', array_map(t -> lower(t), array_filter(t -> match(t, '^(@[\\w.-]+/)?[\\w.-]+$')
      AND NOT match(t, '\\.(tgz|gz|zip|whl|gem|deb|rpm|vsix)$'), facts['target'])), []) AS packages
    FROM table(ag.agentguard_action)
    WHERE event_time > now64(3) - INTERVAL 7 DAY
  ),
  page AS (
    SELECT DISTINCT session_id, event_time, event_id, segment, facts['names'] AS page_names
    FROM actions
    WHERE action = 'result'
      AND has(facts['of'], 'fetch')
      AND has(facts['outcome'], 'ran')
  )
SELECT DISTINCT later.event_time, later.session_id, later.agent_id, later.tool_name, later.event_id
FROM actions AS later
JOIN page ON later.session_id = page.session_id
WHERE has(later.groups, 'risky')
  AND has(later.facts['named_by_user'], 'no')
  AND (has_any(later.facts['target'], page_names) OR has_any(later.packages, array_map(n -> lower(n), page_names)))
  AND later.event_time >= page.event_time
  AND date_diff('second', page.event_time, later.event_time) <= 600
  AND (later.event_id != page.event_id OR later.segment > page.segment)  -- a later event, or a later part of the same call
ORDER BY event_time DESC
SETTINGS max_execution_time = 60, max_memory_usage = 2000000000`);
});

test('a pattern of one action needs no steps', () => {
  assert.equal(sql('PATTERN web_code_run: run WHERE source = fetch', { title: 'Web code\nrun' }), `-- The events of the last 7 days that match Web code run.
-- The running views make the same check on each new event.
SELECT DISTINCT event_time, session_id, agent_id, tool_name, event_id
FROM table(ag.agentguard_action)
WHERE event_time > now64(3) - INTERVAL 7 DAY
  AND action = 'run'
  AND has(facts['source'], 'fetch')
ORDER BY event_time DESC
SETTINGS max_execution_time = 60, max_memory_usage = 2000000000`);
  assert.match(sql('PATTERN p: any'), /INTERVAL 7 DAY\nORDER BY/); assert.match(sql('PATTERN p: run OR risky WHERE kind = x'), /7 DAY\n  AND \(\(has\(groups, 'risky'\) AND has\(facts\['kind'\], 'x'\)\) OR action = 'run'\)\nORDER/);
});

test('what a name stands for, what a condition asks for', () => {
  assert.match(sql('PATTERN p: odd'), /AND \(action = 'odd' OR has\(groups, 'odd'\)\)/, 'an action and a group: both are looked for');
  assert.match(sql('PATTERN p: run WHERE a != b AND c = "it\'s \\"'), /NOT has\(facts\['a'\], 'b'\)\n {2}AND has\(facts\['c'\], 'it\\'s \\\\'\)/);
  // ag_has takes the first != before the first =
  assert.match(sql('PATTERN p: run WHERE c = "a!=b"'), /NOT has\(facts\['c=a'\], 'b'\)/);
  // only an action that can be an install compares package names
  assert.doesNotMatch(sql('PATTERN p: page THEN send WHERE target = page.names'), /packages/); assert.match(sql('PATTERN p: page THEN install WHERE target = page.names'), /later\.packages/); assert.doesNotMatch(sql('PATTERN p: page THEN install WHERE registry = page.names'), /packages/);
  assert.match(sql('PATTERN p: run THEN send'), /<= 1800 {2}-- no time is written: 30 minutes/); assert.match(sql('PATTERN p: run THEN WITHIN 90s send'), /<= 90\n/);
});

test('the steps: alternatives that go on the same way are one, ways meet after ALL, links reach back', () => {
  const theft = sql('PATTERN p: page THEN WITHIN 10m run THEN WITHIN 10m read_secrets OR vault THEN WITHIN 5m send WHERE target = page.names OR post');
  assert.deepEqual(steps(theft), ['actions', 'page', 'run', 'read_secrets_or_vault']); assert.match(theft, /\(later\.action = 'read_secrets' OR later\.action = 'vault'\)/); assert.equal(theft.match(/, page_names\n/g).length, 2, 'the names of the page are kept on the way');
  assert.match(theft, /WHERE \(later\.action = 'post' OR \(later\.action = 'send' AND has_any\(later\.facts\['target'\], page_names\)\)\)/);
  const all = sql('PATTERN p: ALL(run, send) WITHIN 5m THEN destroy THEN fetch'); assert.deepEqual(steps(all), ['actions', 'run', 'send', 'send_2', 'run_2', 'send_2_or_run_2', 'destroy']); assert.match(all, /SELECT \* FROM send_2\n {4}UNION ALL\n {4}SELECT \* FROM run_2/);
  // alternatives that go on differently stay apart, and a link to the action before the ways meet keeps them apart
  assert.deepEqual(steps(sql('PATTERN p: (run THEN send) OR (fetch THEN destroy)')), ['actions', 'run', 'fetch_step']);
  assert.deepEqual(steps(sql('PATTERN p: ALL(run AS a, send AS b) THEN destroy WHERE uses = b.gives THEN fetch')), ['actions', 'a', 'b', 'b_2', 'destroy', 'a_2', 'destroy_2', 'destroy_or_destroy_2']);
  // words of SQL and names of the query are no names of steps; a name that is not one of a table is made one
  assert.deepEqual(steps(sql('PATTERN p: fetch TIMES 2 THEN run AS session_id THEN send AS left THEN message AS 1-é THEN post')), ['actions', 'fetch_step', 'fetch_step_2', 'session_id_step', 'left_step', '_1_']);
});

test('every pattern has a query: bounded, reads only, each step after those it reads, and quickly for the most rows', () => {
  for (const s of [...LIST, { text: `PATTERN p: ${Array(16).fill('run TIMES 4').join(' THEN ')}` }, { text: 'PATTERN p: ALL(run, fetch, send, install)' }]) {
    const t = Date.now(), q = sql(s.text), names = steps(q); assert.ok(Date.now() - t < 500, s.name);
    assert.match(q, /SETTINGS max_execution_time = 60, max_memory_usage = 2000000000$/); assert.doesNotMatch(q, /\b(INSERT|DELETE|CREATE|undefined|NaN)\b/); assert.equal(new Set(names).size, names.length);
    names.forEach((n, i) => { const body = q.slice(q.indexOf(`\n  ${n} AS (`)).split('\n  )')[0]; for (const m of body.matchAll(/(?:FROM|JOIN) (\w+)(?= |\n|$)/g)) if (m[1] !== 'table') assert.ok(names.slice(0, i).includes(m[1]), `${n} reads ${m[1]}`); });
    assert.equal(sqlPieces(q).map(p => p[0]).join(''), q);
  }
});

test('the comment on top says when the Match line can differ; the words in colour', () => {
  assert.match(sql('PATTERN p: run', { note: 'It differs.' }), /^-- The events[^\n]*\n-- The running[^\n]*\n-- It differs\.\nSELECT/);
  assert.deepEqual(sqlPieces("-- SELECT it\nSELECT 'a AND \\' b' AND x"), [['-- SELECT it\n', false], ['SELECT', true], [" 'a AND \\' b' ", false], ['AND', true], [' x', false]]);
});
