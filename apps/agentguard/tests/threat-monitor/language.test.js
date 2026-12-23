// The pattern language on the Patterns page (timeplus-io/apps#217): a sentence as text, as a form and back, and the rows it
// compiles to as SQL and as a state machine. ag_compile (udf/ag_compile.js, the function of the server) is the judge: the
// text the form writes must compile to the rows of the text it was read from.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as P from '../../rules/patterns.mjs';
import { pieces, oneLine, hasComments, toForm, toText, patternText, machine, rowsSQL, inOrder, itemsOf, timeSaid } from '../../web/threat-monitor/src/fw/language.js';

const EXAMPLES = P.sentences(readFileSync(new URL('../patterns/examples.agp', import.meta.url), 'utf8'));
// parts of the language that neither the shipped patterns nor the examples of #217 use
const MORE = P.sentences(readFileSync(new URL('./fixtures/more.agp', import.meta.url), 'utf8'));
const rowsOf = text => { const a = P.compile(text, P.DEFINES); assert.ok(a.ok, a.error + '\n' + text); return a.rows; };
const NAMES = [{ name: 'page', action: 'result', tests: ['of=fetch', 'outcome=ran'] }];
const all = [...P.SENTENCES, ...EXAMPLES, ...MORE], patterns = all.filter(s => s.kind === 'pattern');

test('every shipped pattern, every example of #217 and the rest of the language: text to form to text, the same form and the same rows', () => {
  assert.equal(patterns.length, 14 + 7 + 4);
  for (const s of all) {
    const form = toForm(s.text), text = toText(form);
    assert.deepEqual(toForm(text), form, s.name);
    if (s.kind === 'pattern') assert.deepEqual(rowsOf(text), rowsOf(s.text), s.name);
  }
  // the form of a longer one, part by part
  const [{ steps }] = toForm(EXAMPLES.find(s => s.name === 'leak_after_page').text).patterns;
  assert.deepEqual(steps.map(s => [s.within, s.alts.map(a => a.kind)]), [['', ['action']], ['10m', ['action', 'sequence']]]);
  assert.deepEqual(steps[1].alts[0].where, [{ fact: 'secret', op: '=', value: 'yes', from: '' }]);
  assert.deepEqual(toForm(MORE[1].text).patterns[0].steps[0].alts[0], { kind: 'action', action: 'fetch', label: '', where: [], times: 3, times_within: '1m' });
  assert.equal(patternText(toForm(MORE[0].text).patterns[0]), 'PATTERN both_in_any_order:\n  ALL(fetch AS first, run WHERE kind = shell) WITHIN 5m');
});

test('made-up forms: form to text to form is the same, also with a value that needs quotes', () => {
  let seed = 7; const r = () => (seed = seed * 16807 % 2147483647) / 2147483647, of = l => l[Math.floor(r() * l.length)];
  const T = ['', '10m', '90s', '5m', '30m'], C = [['secret', '=', 'yes', ''], ['host', '!=', 'a.example.com', ''], ['uses', '=', 'gives', 'first'], ['note', '=', "two words # and 'quotes' \\", ''], ['size', '=', '1.5', ''], ['k', '=', 'THEN', '']];
  const item = () => { const times = of([1, 1, 1, 2, 4]); return { kind: 'action', action: of(['fetch', 'run', 'risky', 'page']), label: of(['', '', 'x1']), where: Array.from({ length: of([0, 0, 1, 2]) }, () => { const [fact, op, value, from] = of(C); return { fact, op, value, from }; }), times, times_within: times > 1 ? of(T) : '' }; };
  const steps = d => Array.from({ length: of([1, 2, 3]) }, (_, i) => ({ within: i ? of(T) : '', alts: Array.from({ length: of([1, 1, 2, 3]) }, () => d < 3 && r() < 0.2 ? { kind: 'sequence', steps: steps(d + 1) } : r() < 0.15 ? { kind: 'all', items: Array.from({ length: of([1, 2, 3]) }, item), within: of(T) } : item()) }));
  const seen = { sequence: 0, all: 0, TIMES: 0 };
  for (let i = 0; i < 1500; i++) {
    const f = { defines: [], patterns: [{ name: 'p' + i, steps: steps(0) }] }, t = toText(f);
    assert.deepEqual(toForm(t), f, t);
    for (const k of Object.keys(seen)) seen[k] += JSON.stringify(f).includes(`"${k}"`) || t.includes(k);
  }
  assert.ok(Object.values(seen).every(n => n > 100), JSON.stringify(seen));
});

test('a mistake in the text has its line; what only the compiler judges does not stop the form', () => {
  const bad = (t, re) => assert.throws(() => toForm(t), re);
  bad('PATTERN p:\n  fetch\n  THEN WITHIN soon run', /^Error: line 3: a time is like 90s or 10m, not "soon"/);
  bad('PATTERN p:\n  fetch THEN', /line 2: expected an action, and the text ends here/); bad('PATTERN p:\n  (fetch THEN run', /line 2: expected "\)"/);
  bad('PATTERN p:\n  fetch TIMES 5', /TIMES is 1 to 4/); bad('PATTERN p:\n  fetch THEN NOT run', /NOT is not supported yet/); bad('RULE p: fetch', /expected DEFINE or PATTERN/);
  bad('PATTERN p:\n  run WHERE a > 1', /fact = value/); bad('PATTERN p:\n  run WHERE a != b.c', /a link is/);
  // whatever the form refuses, the compiler refuses too
  for (const t of ['PATTERN p:\n fetch THEN', 'PATTERN p:\n (a THEN b', 'PATTERN p:\n a TIMES 5', 'RULE p: a', 'PATTERN p:\n a WHERE b > 1', 'PATTERN p: then']) assert.equal(P.compile(t, '').ok, false, t);
  assert.equal(toForm('PATTERN p:\n  a\n  THEN WITHIN 45m b').patterns[0].steps[1].within, '45m');
});

test('comments and keywords in the text', () => {
  assert.ok(hasComments(MORE[3].text)); assert.ok(!hasComments('PATTERN p: a WHERE b = "x # y"'));
  assert.equal(pieces(MORE[3].text).map(p => p[0]).join(''), MORE[3].text);
  assert.equal(oneLine('PATTERN x:   # why\n  a WHERE b = "#1"\n  THEN c'), 'a WHERE b = "#1" THEN c');
});

// the machine in short: 'start page 1 risky[a = b, within 10 min] match'
const drawn = (text, names = NAMES) => { const f = toForm(text), m = machine(rowsOf(text), { names, steps: f.patterns[0].steps });
  return [m.ways.map(w => [w.from || 'start', ...w.steps.map(s => `${s.action}${s.says.length ? `[${s.says.join(', ')}]` : ''} ${s.final ? 'match' : s.to}`)].join(' ')), m.matches]; };
test('the state machine: the ways through a pattern, each transition once, with the names the sentence uses', () => {
  const of = n => drawn(patterns.find(s => s.name === n).text);
  assert.deepEqual(of('steered_by_a_name'), [['start page 1 risky[named_by_user = no, target = page.names, within 10 min] match'], 1]);
  assert.deepEqual(of('secret_to_the_source'), [['start page 1 read_secrets[within 10 min] 2 leaves[host = page.host, within 10 min] match'], 1]);
  assert.deepEqual(of('leak_after_page'), [['start page 1 read_secrets[within 10 min] 2 leaves[within 10 min] match', '1 leaves[secret = yes, within 10 min] match'], 2]);
  assert.deepEqual(of('after_outside_content')[0], ['start page 1 public[within 10 min] match', '1 risky[within 10 min] match']);
  assert.deepEqual(of('instructions_seen')[0], ['start page[instructions = yes, agent_file != yes] match']);
  assert.deepEqual(of('both_in_any_order'), [['start fetch 1 run[kind = shell, within 5 min] match', 'start run[kind = shell] 2 fetch[within 5 min] match'], 2]);
  assert.deepEqual(of('three_fetches')[0], ['start fetch 1 fetch[within 1 min] 2 fetch[within 1 min] 3 send[host != a.example.com, note = x, within 90 s] match']);
  assert.match(of('deep')[0].join(), /send\[host = f\.host, within 30 min\] match/, 'the label of a step');
  // a pattern that asks for the action itself does not get the name of a DEFINE it does not use
  assert.deepEqual(drawn('PATTERN p: result WHERE of = fetch AND outcome = ran')[0], ['start result[of = fetch, outcome = ran] match']);
  for (const s of patterns) { const rows = rowsOf(s.text), m = machine(rows, { names: NAMES, steps: toForm(s.text).patterns[0].steps });
    assert.equal(m.ways.flatMap(w => w.steps).length, rows.length, s.name); assert.equal(m.ways[0].from, 0); assert.ok(m.ways.every(w => w.steps.at(-1).final), s.name); }
});

test('the rows as SQL: every column of agentguard_pattern, aligned, in the order of the states', () => {
  const rows = inOrder(rowsOf(EXAMPLES.find(s => s.name === 'secret_to_the_source').text)), sql = rowsSQL(rows).map(p => p[0]).join('');
  assert.equal(sql, `-- The rows this pattern compiles to, one per transition. Nothing here is edited by hand.
INSERT INTO agentguard_pattern
  (pattern, from_state, to_state, final, action, needs, within_s, link, enabled)
VALUES
  ('secret_to_the_source', 0, 1, false, 'result',       ['of=fetch', 'outcome=ran'], 0,   [],              true),
  ('secret_to_the_source', 1, 2, false, 'read_secrets', [],                          600, [],              true),
  ('secret_to_the_source', 2, 3, true,  'leaves',       [],                          600, ['host=1.host'], true);`);
  const ddl = readFileSync(new URL('../../ddl/385_agentguard_pattern.sql', import.meta.url), 'utf8');
  assert.deepEqual([...ddl.matchAll(/^ {2}(\w+) +(?:string|uint8|uint32|bool|array)/gm)].map(m => m[1]), sql.match(/\(pattern,[^)]*\)/)[0].slice(1, -1).split(', '), 'the columns of the stream');
  assert.match(rowsSQL(inOrder(rowsOf("PATTERN p: run WHERE k = \"it's \\\\\"")))[4][0], /'k=it\\'s \\\\\\\\'/);
  assert.equal(timeSaid(600) + timeSaid(90), '10 min90 s'); assert.equal(itemsOf(toForm(MORE[2].text).patterns[0].steps).length, 7);
});
