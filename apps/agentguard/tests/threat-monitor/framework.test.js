// The Settings pages of the rule framework (timeplus-io/apps#217): the model the pages read, and what the pages
// draw. The fixtures are the rows AgentGuard ships, made from rules/*.mjs as `make seeds` writes them.
// Read only in this version: the layout is that of step 6 of #217, its editing comes later. The
// tests of the editor of 0.26.2 (and of its Test page, which ran ag_actions) are listed at the end as todo, each
// with what replaces it; they are not deleted, so step 6 starts from them.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as A from '../../rules/actions.mjs';
import * as P from '../../rules/patterns.mjs';
import * as R from '../../rules/rules.mjs';
import { seeds } from './fixtures/seeds.mjs';
import { Framework, ACTIONS, SEVERITIES, BASE, SET_FACTS, pieces, oneLine, unknownSQL, UNKNOWN_MAX } from '../../web/threat-monitor/src/fw/model.js';
import { draw, head, PAGES, READ_ONLY, ONE_FINDING } from '../../web/threat-monitor/src/fw/view.js';
import { createController } from '../../web/threat-monitor/src/fw/controller.js';

const read = f => readFileSync(new URL('../../' + f, import.meta.url), 'utf8');
const shipped = () => new Framework(seeds());
const page = (p, fw = shipped(), ui = {}) => draw(p, fw, { ...ui });

test('the page carries the actions of rules/actions.mjs: names, labels and meanings', () => {
  assert.deepEqual(ACTIONS, A.ACTIONS);
  assert.deepEqual([...SEVERITIES].sort(), [...R.SEVERITIES].sort());
});

test('actions and facts as the Actions page lists them', () => {
  const fw = shipped(), acts = fw.actions();
  assert.deepEqual(acts.map(a => a.name), A.ACTIONS.map(a => a[0]), 'no action is defined but those shipped');
  const fetch = acts.find(a => a.name === 'fetch');
  assert.ok(fetch.rows.some(r => r.part === 'program' && r.value === 'curl'), 'curl makes a Fetch');
  // facts are kept with the action they belong to; '' is every action of a segment
  const on = name => fw.facts().find(f => f.name === name).on;
  assert.ok(on('code_given').includes('run'));
  assert.ok(on('secret').includes(''));
  // the list Known of Call: its own list, not rows that make an action
  assert.deepEqual(fw.known(), [...A.KNOWN].sort());
  // a user-defined action is listed after those shipped, under its name
  const mine = new Framework({ vocab: [...seeds().vocab, { kind: 'action', name: 'lookup', part: 'program', op: 'is', value: 'xurl', gives: '', needs: '', enabled: true }] });
  assert.deepEqual(mine.actions().at(-1), { name: 'lookup', label: 'lookup', meaning: 'An action defined in this workspace', shipped: false, rows: [mine.vocab.at(-1)] });
  // a row switched off is not in force
  const off = new Framework({ vocab: seeds().vocab.map(r => r.value === 'curl' ? { ...r, enabled: 'false' } : r) });
  assert.ok(!off.actions().find(a => a.name === 'fetch').rows.some(r => r.value === 'curl'));
});

const all = new Proxy({}, { get: () => true });   // every part open, every list and value in full
const text = html => html.replace(/<[^>]*>/g, '').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&');
const openAction = (name, fw = shipped(), more = {}) => {
  const html = page('actions', fw, { open: { ['action:' + name]: true }, more });
  return html.slice(html.indexOf(`data-id="action:${name}"`)).split('<div class="fwitem')[0];
};
// the lines of an opened action: [title, its hint, each line's values, conditions and facts as one text]
const lines = html => [...html.matchAll(/<div class="fwlay"><div class="fwlab">(.*?)<\/div><div class="fwlines">([\s\S]*?)<\/div><\/div>(?=<div class="fwlay|<h3|<\/div>|<table|$)/g)]
  .map(m => [text(m[1].replace('</b><span>', '</b> | <span>')), m[2].split('<div class="fwline">').slice(1).map(l => text(l.replace(/<\/code>/g, '</code> ')).replace(/\s+/g, ' ').trim())]);

// rows AgentGuard does not ship, one for each way a definition could fall between the lists
const row = (kind, name, part, op, value, gives = '', needs = '', enabled = true) => ({ kind, name, part, op, value, gives, needs, enabled, note: '' });
const ODD = [
  row('action', 'lookup', 'program', 'is', 'xurl'), row('action', 'lookup', 'group', '', 'risky'),       // an action of this workspace
  row('fact', 'table', 'arg:query', 'matches', 'table (\\w+)', '$1', 'lookup'),                          // a fact of that action
  row('fact', 'lost', 'line', 'has', 'x', 'yes', 'no_such_action'),                                      // a fact of an action there is none of
  row('action', 'send', 'code', 'sounds_like', 'post it', 'odd'), row('action', 'send', 'colour', '', 'red'),   // a part, a test and a setting the page does not know
  row('action', 'run', 'known', '', 'thing'), row('action', 'call', 'colour', '', 'blue'),
  row('action', 'send', 'program', 'is', 'curl'),                                                        // curl without a condition beside curl with some
  row('action', 'send', 'program', 'is', 'curl', '', 'secret=yes'),
  row('install', 'denied', 'package', 'is', 'npm:evil', 'yes'), row('call', 'call', 'arg_new', '', 'q'), row('secret', 'secret', 'secret', 'canary', 'tok'),
  row('kind_new', 'n', 'p', 'is', 'v'),
  row('action', 'fetch', 'program', 'is', 'lynx', '', '', false), row('fact', 'gone', 'line', 'has', 'y', '', 'also_gone', false),   // switched off: stored, not in use
];
for (const [name, vocab] of [['shipped', seeds().vocab], ['with rows of this workspace', [...seeds().vocab, ...ODD]]])
  test(`every stored definition is on the Actions page, once: ${name}`, () => {
    const fw = new Framework({ ...seeds(), vocab }), stored = [...fw.vocab, ...fw.off];
    assert.equal(stored.length, vocab.length);
    // the model: the rows its values stand for are the stored rows, each once
    const held = [];
    const walk = x => { if (Array.isArray(x)) x.forEach(walk); else if (x && typeof x === 'object') for (const [k, v] of Object.entries(x)) if (k === 'rows') held.push(...v); else walk(v); };
    walk(fw.sections());
    assert.equal(held.length, stored.length, 'as many rows held as stored');
    assert.deepEqual(stored.filter(r => !held.includes(r)), [], 'no row is left out');
    // the page: opened in full, its values count to the stored rows, and every action shows the values of its own rows
    const html = page('actions', fw, { open: all, more: all }), count = h => [...h.matchAll(/data-n="(\d+)"/g)].reduce((n, m) => n + Number(m[1]), 0);
    assert.equal(count(html), stored.length, 'as many rows shown as stored');
    for (const part of html.split('<div class="fwitem').slice(1)) {
      const action = /data-id="action:(\w+)"/.exec(part)[1], mine = stored.filter(r => fw.home(r) === action), shown = text(part.replace(/<\/code>/g, '</code>\n'));
      assert.equal(count(part), mine.length, action);
      for (const r of mine) if (r.op !== 'any') assert.ok(shown.includes(r.part === 'not' ? r.value.replace('=', ' = ') : r.part === 'target' ? r.value.slice(1) : r.value), `${action}: ${r.part} ${r.value}`);
    }
    // closed, a list says how many it does not show, so that nothing is hidden without a word
    const some = page('actions', fw, { open: all });
    const rest = [...some.matchAll(/>and (\d+) more</g)].reduce((n, m) => n + Number(m[1]), 0), chips = h => h.match(/data-n=/g).length;
    assert.equal(chips(some) + rest, chips(html));
  });

test('the Actions page: two sections, one line a row with its meaning, groups and count', () => {
  const html = page('actions'), rows = [...html.matchAll(/data-id="action:(\w+)"/g)].map(m => m[1]);
  assert.deepEqual([...html.matchAll(/<h2>([^<]*)<\/h2>/g)].map(m => m[1]), ['Actions', 'Base actions']);
  assert.deepEqual(rows, ACTIONS.map(a => a[0]), 'in the order of ACTIONS, the base actions last');
  assert.deepEqual(rows.slice(-3), BASE);
  const said = name => text(html.slice(html.indexOf(`data-id="action:${name}"`)).split('<div class="fwitem')[0].replace(/^[^>]*>/, '').replace(/<\/(b|span)>/g, ' ')).replace(/\s+/g, ' ').trim();
  assert.match(said('send'), /^Send Data leaves the machine leaves risky \d+ names/);
  assert.match(said('call'), new RegExp(`^Call Neutral: .* call ${A.KNOWN.length} known · 17 shared facts`));
  assert.match(said('install'), /risky \d+ names · 7 facts/); assert.match(said('run'), /\d+ names · 1 fact$/);
  assert.match(said('result'), /outcome, of/); assert.match(said('message'), /kind/);
  for (const fact of Object.values(SET_FACTS).flat()) assert.ok(A.VIEW_FACTS.includes(fact), fact);
  assert.doesNotMatch(html, /fwbody/, 'nothing is open');
});

test('the Actions page: programs with the same conditions share one line', () => {
  const send = lines(openAction('send', shipped(), all)), get = t => send.find(l => l[0].startsWith(t));
  // the seeds say which: the programs with a condition socket, and those without
  const programs = A.rows.filter(r => r[0] === 'action' && r[1] === 'send' && r[2] === 'program'), socket = new Set(programs.filter(r => r[6] === 'socket=yes').map(r => r[4]));
  const names = want => [...new Set(programs.map(r => r[4]))].filter(n => socket.has(n) === want).sort().join(' ');
  assert.deepEqual(get('Programs'), ['Programs | In a command', [`${names(false)} only when data = yes or piped = yes or remote = yes`, `${names(true)} only when data = yes or piped = yes or remote = yes or socket = yes`]]);
  assert.deepEqual(get('Tool words')[0], "Tool words | In a tool's name");
  assert.deepEqual(get('Not when'), ['Not when | A fact that cancels it', ['agent_tool = yes local = yes']]);
  assert.deepEqual(get('Target'), ['Target | What it is aimed at', ['Host']]);
  assert.match(text(openAction('send')), /Recognised by Any one of these makes the segment a Send/);
  assert.match(text(openAction('send')), /None of its own\. A Send carries the shared facts, such as host and data\./);
  // a program with and without a condition: both are said
  const both = lines(openAction('send', new Framework({ vocab: [...seeds().vocab, ...ODD] }), all)).find(l => l[0].startsWith('Programs'))[1];
  assert.equal(both[0], 'curl'); assert.ok(both.some(l => /^curl only when .*secret = yes/.test(l)));
  // the kind an action gets
  assert.match(lines(openAction('change_startup', shipped(), all)).find(l => l[0].startsWith('Variables'))[1][0], /LD_PRELOAD .*sets kind = startup$/);
});

test('the Actions page: Call has the list Known, the shared facts, how a call is read and the secrets', () => {
  const call = openAction('call');
  assert.match(text(call), /Known Harmless tools and programs\. A segment with only these counts as recognised/);
  assert.match(call, /<code>AskUserQuestion<\/code>/); assert.doesNotMatch(call, /<code>whoami<\/code>/); assert.match(call, />and 66 more</, 'a long list shows its first values');
  assert.match(openAction('call', shipped(), { 'action:call|known': true }), /<code>whoami<\/code>/);
  assert.match(text(call), /Shared facts Set on any segment, so every action can carry them/);
  assert.deepEqual([...call.matchAll(/<th>([^<]*)<\/th>/g)].map(m => m[1]), ['Fact', 'Looks at', 'Test', 'Value', 'The fact takes']);
  const facts = [...call.matchAll(/<tr>(<td><code>[\s\S]*?)<\/tr>/g)].map(m => m[1].split('</td>').map(text));
  assert.deepEqual(facts.find(f => f[0] === 'host').slice(0, 5), ['host', 'Host', 'any', '', 'the text']);
  assert.deepEqual(facts.find(f => f[0] === 'data').filter((_, i) => i !== 3).slice(0, 4), ['data', 'Command', 'matches', 'yes']);
  assert.match(facts.find(f => f[0] === 'instructions')[3], /and 9 more$/);
  // a value of 2,000 characters shows its start, and all of it when asked
  assert.match(openAction('fetch'), />all [\d,]+ characters</);
  assert.match(text(openAction('fetch')), /the captured piece/);
  assert.match(text(openAction('install')), /How an install is read[\s\S]*Popular packagesA name close to one of these is a lookalike/);
});

test('Not recognised: the programs and tools of the last 7 days that fit no action, and the list of them', async () => {
  assert.equal(unknownSQL('ag'), `SELECT name, count() AS times, count_distinct(session_id) AS sessions, max(event_time) AS last FROM (SELECT session_id, event_time, array_join(facts['unknown']) AS name FROM table(ag.agentguard_action) WHERE event_time > add_hours(now(), -168) AND action = 'call' AND has(facts['recognised'], 'no')) WHERE name != '' GROUP BY name ORDER BY times DESC, name LIMIT ${UNKNOWN_MAX}`);
  const seen = (unknown, open = {}) => { const h = page('actions', shipped(), { unknown, open }); return h.slice(h.indexOf('fwunknown'), h.indexOf('</section>')); };
  const rows = n => ({ rows: Array.from({ length: n }, (_, i) => ({ name: 'p<' + i, times: 1000 - i, sessions: 2 })) });
  assert.match(text(seen(rows(3))), /Not recognised3 programs and tools in the last 7 days fit no action:\s*p<0p<1p<2Review/);
  assert.match(text(seen(rows(1))), /1 program or tool in the last 7 days fits no action/);
  assert.match(text(seen(rows(9))), /and 4 more/); assert.match(text(seen(rows(UNKNOWN_MAX))), /500 or more programs and tools/);
  assert.match(text(seen({ rows: [] })), /Every program and tool of the last 7 days fits an action, or is Known\./);
  assert.match(text(seen({ error: 'timed out' })), /could not be read: timed out/); assert.match(text(seen(null)), /Reading the last 7 days/);
  const list = seen(rows(30), { unknown: true });
  assert.match(list, /<td><code>p&lt;0<\/code><\/td><td data-h="Times">1,000<\/td><td data-h="Sessions">2<\/td>/);
  assert.match(list, />and 5 more</); assert.match(list, />Close</);
  // read when Actions is opened, not with the settings; a failure leaves the page
  const sent = [], c = createController({ db: 'ag', render() {}, rows: async sql => { sent.push(sql); if (/array_join/.test(sql)) throw new Error('no stream'); return []; } });
  await c.load(); await c.enter('patterns'); assert.equal(sent.length, 5);
  await c.enter('actions'); assert.equal(sent.at(-1), unknownSQL('ag'));
  assert.match(c.draw('actions'), /could not be read: no stream/); assert.match(c.draw('actions'), /<h2>Base actions<\/h2>/);
});

test('the keywords of a sentence are marked, its text is unchanged', () => {
  for (const s of P.SENTENCES) assert.equal(pieces(s.text).map(p => p[0]).join(''), s.text, s.name);
  const keys = t => pieces(t).filter(p => p[1]).map(p => p[0]);
  assert.deepEqual(keys('PATTERN x: a THEN WITHIN 10m b AS c WHERE d = "THEN" AND e = c.OR # OR'), ['PATTERN', 'THEN', 'WITHIN', 'AS', 'WHERE', 'AND']);
  assert.equal(oneLine('PATTERN x:   # why\n  a WHERE b = "#1"\n  THEN c'), 'a WHERE b = "#1" THEN c');
});

test('the Patterns page: the syntax, one line a pattern, the names after them; an opened one has its text and its rules', () => {
  const html = page('patterns'), rows = [...html.matchAll(/data-id="(pattern|define):(\w+)"/g)].map(m => m[2]);
  assert.deepEqual([...html.matchAll(/<h2>([^<]*)<\/h2>/g)].map(m => m[1]), ['How a pattern is written', 'Patterns', 'Names']);
  assert.deepEqual([...rows].sort(), P.SENTENCES.map(s => s.name).sort());
  assert.deepEqual(rows.slice(0, 4), ['steered_by_a_name', 'instructions_seen', 'secret_file_read', 'secret_seen'], 'in the order of the rules');
  assert.equal(rows.at(-1), 'page'); assert.match(html, /Used by 2 patterns/);
  assert.match(html, /page <b class="fwkey">THEN<\/b> <b class="fwkey">WITHIN<\/b> 10m risky <b class="fwkey">WHERE<\/b> named_by_user = no <b class="fwkey">AND<\/b> target = page\.names/);
  assert.doesNotMatch(page('patterns', new Framework({ ...seeds(), sources: seeds().sources.map(s => ({ ...s, shipped: false })) })), /Added here/);
  // the full text of every sentence, comment included
  const opened = page('patterns', shipped(), { open: all });
  for (const s of P.SENTENCES) assert.ok(text(opened).includes(s.text), s.name);
  assert.match(text(opened.slice(opened.indexOf('pattern:web_code_run'))), /Used inDangerous commands · CriticalA finding calls it “Web code run”\./);
  assert.match(opened, /href="#settings\/rules\/rp-002">Sensitive data · Warning</);
  const none = new Framework({ ...seeds(), rulePatterns: [], sources: seeds().sources.map(s => ({ ...s, enabled: false })) });
  assert.match(text(page('patterns', none, { open: all })), /Off[\s\S]*In no rule[\s\S]*Used inno rule, so it makes no finding/);
  // what a pattern starts from, as the Observed tab reads it
  assert.deepEqual(shipped().starts('web_code_run'), [{ action: 'run', needs: ['source=fetch'], alone: true }]);
  assert.deepEqual(shipped().starts('steered_by_a_name'), [{ action: 'result', needs: ['of=fetch', 'outcome=ran'], alone: false }]);
});

test('the Rules page: a tab per rule, its patterns and their severity; a rule\'s own Settings tab has no tabs', () => {
  const fw = shipped();
  assert.deepEqual(fw.ruleList().map(r => [r.id, r.patterns.length]), R.RULES.map(r => [r.id, r.patterns.length]));
  const html = page('rules', fw, { tab: 'rp-004' });
  assert.match(html, /Supply chain <span class="mut">5<\/span>/);
  assert.match(html, /<code class="fwname">lookalike_name<\/code><\/td><td data-h="Sentence"><code>install <b class="fwkey">WHERE<\/b> lookalike = yes<\/code><\/td><td data-h="Severity"><span class="badge critical">Critical<\/span><\/td>/);
  assert.match(html, /<p class="fwabout">The agent installs something, graded by what it is and where it comes from\.<\/p>/);
  // one finding per rule and event (mv_security_event), not one per pattern
  assert.equal(ONE_FINDING, 'An event gets one finding per rule, at the highest severity among the patterns that match. A pattern can be in more than one rule.');
  assert.ok(html.includes(ONE_FINDING)); assert.doesNotMatch(head('rules') + html, /Each pattern that matches/);
  const own = draw('rules', fw, {}, 'rp-002');
  assert.doesNotMatch(own, /role="tablist"/);
  assert.match(own, /secret_file_read/);
  // a pattern a rule sets off is not in it
  const off = new Framework({ ...seeds(), rulePatterns: seeds().rulePatterns.map(p => p.pattern === 'new_plugin' ? { ...p, severity: 'off' } : p) });
  assert.ok(!off.ruleList().find(r => r.id === 'rp-004').patterns.some(p => p.pattern === 'new_plugin'));
});

test('a shipped rule stays shipped however the flag arrives (#213)', () => {
  const rule = (id, shipped) => ({ rule_id: id, name: id, description: '', shipped, enabled: true });
  const fw = new Framework({ rules: [rule('a', true), rule('b', 'true'), rule('c', 1), rule('d', false), rule('e', 'false'), rule('f', 0), rule('g', undefined)] });
  assert.deepEqual(fw.ruleList().map(r => r.shipped), [true, true, true, false, false, false, false]);
});

test('read only: every page says so, and none has a box, a switch, a Save or an inline handler', () => {
  for (const [p] of PAGES) {
    const html = head(p) + page(p, shipped(), { open: all });
    assert.ok(html.startsWith(head(p) + `<p class="mut fwro" role="note">${READ_ONLY}</p>`), p);
    assert.doesNotMatch(html, /<input|<select|<textarea|data-fwin|savebar|>(Save|Add|Remove|New [a-z]+|Form|SQL|Full syntax)</, p);
    assert.doesNotMatch(html, /\son[a-z]+=/i, p);
    assert.doesNotMatch(html, /undefined|NaN|\[object/, p);
  }
  assert.match(draw('actions', null, { error: 'The settings of the framework could not be read: x.' }), /could not be read/);
});

test('read only: the settings code writes nothing, and its controls only open and close', async () => {
  const src = ['model.js', 'view.js', 'controller.js'].map(f => read(`web/threat-monitor/src/fw/${f}`)).join('\n');
  assert.doesNotMatch(src, /INSERT|ALTER|DELETE|saveSQL|updated_by/);
  const sent = [];
  let drawn = 0;
  const c = createController({ db: 'ag', render: () => drawn++, rows: async sql => { sent.push(sql); return []; } });
  await c.load();
  assert.equal(sent.length, 5);
  for (const sql of sent) assert.match(sql, /^SELECT [\s\S]* FROM table\(ag\.agentguard_(vocab|pattern_source|pattern|rule|rule_pattern)\)$/);
  c.click({ dataset: { fw: 'open', id: 'action:run' } });
  assert.equal(c.st.ui.open['action:run'], true);
  c.click({ dataset: { fw: 'open', id: 'action:call' } });
  assert.deepEqual(Object.values(c.st.ui.open), [true, true], 'more than one can be open');
  c.click({ dataset: { fw: 'save' } });
  assert.equal(drawn, 3, 'a control the page does not know is ignored');
  assert.equal(c.dirty, false);
  assert.deepEqual(c.pages.map(p => p[0]), ['actions', 'patterns', 'rules']);
});

// ---- the editor of 0.26.2: replaced by step 6 of #217 (the Settings editor) ----
const STEP6 = 'step 6 of #217: the editor of the new settings';
for (const [name, why] of [
  ['a value added, removed and put back; the draft and its statement', 'the rows of agentguard_vocab have a new shape (kind, name, part, op, value, gives, needs); nothing is edited in this version'],
  ['a new action and a new fact', 'an action or fact is now rows of agentguard_vocab; adding one is the editor'],
  ['patterns: a B removed is switched off, never deleted; the window is at most 30 minutes', 'a pattern is now a sentence of agentguard_pattern_source, compiled by ag_compile; editing one is the editor'],
  ['rules: the rows per rule, a severity changed, a row removed as off, a row added', 'a rule is now its patterns (agentguard_rule_pattern); changing a severity is the editor'],
  ['the Test page: download then run is found, as the views find it; outside its window it is not', 'the Test page ran ag_actions and the matcher of 0.26.2 in the browser; both are gone (open point of #217: the test box)'],
  ['the test query reads each call as it starts and as it completes, with the names in force', 'the same Test page'],
  ['the pages draw, with no inline handler, and what is typed survives a redraw', 'nothing is typed; drawing without inline handlers is tested above'],
  ['a pattern cannot start with Call or Message: the matcher does not keep them (#198)', 'checked by ag_compile when a sentence is saved; the editor shows its error'],
  ['a shipped rule has no text box of its own; a rule a user adds has a name and a description, changed with Rename (#213)', 'adding and renaming a rule is the editor; a description shown as plain text is tested above'],
  ['two rules never show the same name (#213)', 'checked when a rule is added or renamed: the editor'],
  ['the forms of a rule start clean (#213)', 'the forms of the editor'],
]) test.todo(`${name}: ${STEP6}. ${why}`);
