// The definitions of the rule framework in the page (timeplus-io/apps#217, #224): the model the page reads, and what it
// draws. The fixtures are the rows AgentGuard ships, made from rules/*.mjs as `make seeds` writes them.
// What a viewer changes and saves is in editor.test.js.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as A from '../../rules/actions.mjs';
import * as P from '../../rules/patterns.mjs';
import * as R from '../../rules/rules.mjs';
import { seeds } from './fixtures/seeds.mjs';
import { Framework, ACTIONS, SEVERITIES, BASE, SET_FACTS, pieces, oneLine, unknownSQL, UNKNOWN_MAX } from '../../web/threat-monitor/src/fw/model.js';
import { draw } from '../../web/threat-monitor/src/fw/view.js';
import { Server } from './fixtures/server.mjs';
import { placeOf } from '../../web/threat-monitor/src/frame.js';
import { createController } from '../../web/threat-monitor/src/fw/controller.js';
import { Settings } from '../../web/threat-monitor/src/fw/draft.js';

const read = f => readFileSync(new URL('../../' + f, import.meta.url), 'utf8');
const shipped = () => new Framework(seeds());
// a place as the controller draws it, over the rows of `fw`
const control = async (fw = shipped(), hash = '#attention', ui = {}) => { const server = new Server({ vocab: fw.every, sources: fw.sources, patterns: fw.patterns, rules: fw.rules, rulePatterns: fw.rulePatterns }), c = createController({ db: 'ag', render() {}, rows: async sql => server.answer(sql) ?? [], wait: async () => {}, later: () => 1 }); await c.load(); c.place(placeOf(hash, 'rp-001')); Object.assign(c.st.ui, ui); return c; };
const page = async (hash, fw, ui) => (await control(fw, hash, ui)).draw().body;
const flat = html => html.replace(/<option[^>]*>[^<]*<\/option>/g, '').replace(/<[^>]*>/g, ' ').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&').replace(/\s+/g, ' ').replace(/ ([.,])/g, '$1').trim();

test('the page carries the actions of rules/actions.mjs: names, labels and meanings', async () => {
  assert.deepEqual(ACTIONS, A.ACTIONS);
  assert.deepEqual([...SEVERITIES].sort(), [...R.SEVERITIES].sort());
});

test('actions and facts, and the names AgentGuard knows', async () => {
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
  assert.deepEqual(mine.actions().at(-1), { name: 'lookup', label: 'xurl', meaning: '', shipped: false, named: false, rows: [mine.vocab.at(-1)] });
  // a row switched off is not in force
  const off = new Framework({ vocab: seeds().vocab.map(r => r.value === 'curl' ? { ...r, enabled: 'false' } : r) });
  assert.ok(!off.actions().find(a => a.name === 'fetch').rows.some(r => r.value === 'curl'));
});

const all = new Proxy({}, { get: () => true });   // every part open, every list and value in full
const text = html => html.replace(/<[^>]*>/g, '').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&');
const openAction = async (name, fw = shipped(), more = {}) => (await page('#settings/actions/' + name, fw, { more }));
// the lines of an opened action: [title, its hint, each line's values, conditions and facts as one text]
// (what is chosen in a list counts, a control that adds does not)
const lines = html => [...html.replace(/<select[\s\S]*?<option[^>]* selected>([^<]*)<[\s\S]*?<\/select>/g, '$1').replace(/<button class="(lnk|btn)" [^>]*data-fw="(?!more)[\s\S]*?<\/button>/g, '').matchAll(/<div class="fwlay"><div class="fwlab">(.*?)<\/div><div class="fwlines">([\s\S]*?)<\/div><\/div>(?=<div class="fwlay|<h3|<\/div>|<table|$)/g)]
  .map(m => [text(m[1].replace('</b><span>', '</b> | <span>')), m[2].split(/<div class="fwline"[^>]*>/).slice(1).map(l => text(l.replace(/<\/code>/g, '</code> ')).replace(/\s+/g, ' ').trim())]);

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
  test(`every stored definition is in the full definition of an action, once: ${name}`, async () => {
    const fw = new Framework({ ...seeds(), vocab }), stored = [...fw.vocab, ...fw.off];
    assert.equal(stored.length, vocab.length);
    // the model: the rows its values stand for are the stored rows, each once
    const held = [];
    const walk = x => { if (Array.isArray(x)) x.forEach(walk); else if (x && typeof x === 'object') for (const [k, v] of Object.entries(x)) if (k === 'rows') held.push(...v); else walk(v); };
    walk(fw.sections());
    assert.equal(held.length, stored.length, 'as many rows held as stored');
    assert.deepEqual(stored.filter(r => !held.includes(r)), [], 'no row is left out');
    // the pages: the values of an action count to the stored rows that are its own, and each is shown
    const count = h => [...h.matchAll(/data-n="(\d+)"/g)].reduce((n, m) => n + Number(m[1]), 0); let seen = 0;
    for (const action of fw.actions().map(a => a.name)) {
      const html = (await page('#settings/actions/' + action, fw, { more: all })), mine = stored.filter(r => fw.home(r) === action), shown = text(html.replace(/<\/code>/g, '</code>\n')); seen += count(html);
      assert.equal(count(html), mine.length, action);
      for (const r of mine) if (r.op !== 'any') assert.ok(shown.includes(r.part === 'not' ? r.value.replace('=', ' = ') : r.part === 'target' ? r.value.slice(1) : r.value), `${action}: ${r.part} ${r.value}`);
      // folded, a list says how many it does not show, so that nothing is hidden without a word
      const some = (await page('#settings/actions/' + action, fw)), rest = [...some.matchAll(/>and (\d+) more</g)].reduce((n, m) => n + Number(m[1]), 0), chips = h => (h.match(/data-n=/g) || []).length;
      assert.equal(chips(some) + rest, chips(html), action);
    }
    assert.equal(seen, stored.length, 'as many rows shown as stored');
  });

test('the full definition of an action: what it means, which rules use it, and nothing for a name there is none of', async () => {
  assert.match(flat((await page('#settings/actions/read_secrets'))), /^Read secrets .*A change here holds for every rule that uses the action\. Used in Injection chains, Sensitive data, Dangerous commands\./);
  assert.match((await page('#settings/actions/read_secrets')), /<a href="#rp-002\/definition">Sensitive data<\/a>/); assert.match(flat((await page('#settings/actions/page'))), /There is no action of this name/);
  for (const fact of Object.values(SET_FACTS).flat()) assert.ok(A.VIEW_FACTS.includes(fact), fact);
});

test('full definition: programs with the same conditions share one line', async () => {
  const send = lines((await openAction('send', shipped(), all))), get = t => send.find(l => l[0].startsWith(t));
  // the seeds say which: the programs with a condition socket, and those without
  const programs = A.rows.filter(r => r[0] === 'action' && r[1] === 'send' && r[2] === 'program'), socket = new Set(programs.filter(r => r[6] === 'socket=yes').map(r => r[4]));
  const names = want => [...new Set(programs.map(r => r[4]))].filter(n => socket.has(n) === want).sort().join(' ');
  assert.deepEqual(get('Programs'), ['Programs | In a command', [`${names(false)} only when data = yes or piped = yes or remote = yes`, `${names(true)} only when data = yes or piped = yes or remote = yes or socket = yes`]]);
  assert.deepEqual(get('Tool words')[0], "Tool words | In a tool's name");
  assert.deepEqual(get('Not when'), ['Not when | A fact that cancels it', ['agent_tool = yes local = yes']]);
  assert.deepEqual(get('Target'), ['Target | What it is aimed at', ['Host']]);
  assert.match(text((await openAction('send'))), /Recognised by Any one of these makes the segment a Send/);
  assert.match(text((await openAction('send'))), /None of its own\. A Send carries the shared facts, such as host and data\./);
  // a program with and without a condition: both are said
  const both = lines((await openAction('send', new Framework({ vocab: [...seeds().vocab, ...ODD] }), all))).find(l => l[0].startsWith('Programs'))[1];
  assert.equal(both[0], 'curl'); assert.ok(both.some(l => /^curl only when .*secret = yes/.test(l)));
  // the kind an action gets
  assert.match(lines((await openAction('change_startup', shipped(), all))).find(l => l[0].startsWith('Variables'))[1][0], /LD_PRELOAD .*sets kind = startup$/);
});

test('full definition: Call has the list Known, the shared facts, how a call is read and the secrets', async () => {
  const call = (await openAction('call'));
  assert.match(text(call), /Known Harmless tools and programs\. A segment with only these counts as recognised/);
  assert.match(call, /<code>AskUserQuestion<\/code>/); assert.doesNotMatch(call, /<code>whoami<\/code>/); assert.match(call, new RegExp(`>and ${A.KNOWN.length - 12} more<`), 'a long list shows its first values');
  assert.match((await openAction('call', shipped(), { 'action:call|known': true })), /<code>whoami<\/code>/);
  assert.match(text(call), /Shared facts Set on any segment, so every action can carry them/);
  assert.deepEqual([...call.matchAll(/<th>([^<]*)<\/th>/g)].map(m => m[1]), ['Fact', 'Looks at', 'Test', 'Value', 'The fact takes']);
  const facts = [...call.matchAll(/<tr>(<td>(?:<button[^>]*>)?<code>[\s\S]*?)<\/tr>/g)].map(m => m[1].split('</td>').map(text));
  assert.deepEqual(facts.find(f => f[0] === 'host').slice(0, 5), ['host', 'Host', 'any', '', 'the text']);
  assert.deepEqual(facts.find(f => f[0] === 'data').filter((_, i) => i !== 3).slice(0, 4), ['data', 'Command', 'matches', 'yes']);
  assert.match(facts.find(f => f[0] === 'instructions')[3], /and 9 more$/);
  // a value of 2,000 characters shows its start, and all of it when asked
  assert.match((await openAction('fetch')), />all [\d,]+ characters</);
  assert.match(text((await openAction('fetch'))), /the captured piece/);
  assert.match(text((await openAction('install'))), /How an install is read[\s\S]*Popular packagesA name close to one of these is a lookalike/);
});

test('Not recognised: the programs and tools of the last 7 days that fit no action, and the list of them', async () => {
  assert.equal(unknownSQL('ag'), `SELECT name, count() AS times, count_distinct(session_id) AS sessions, to_unix_timestamp64_milli(max(event_time)) AS last, max(name = tool_name) AS tool, arg_max(event_id, event_time) AS last_event, arg_max(segment, event_time) AS last_segment FROM (SELECT session_id, event_time, event_id, segment, tool_name, array_join(facts['unknown']) AS name FROM table(ag.agentguard_action) WHERE event_time > add_hours(now(), -168) AND action = 'call' AND has(facts['recognised'], 'no')) WHERE name != '' GROUP BY name ORDER BY times DESC, name LIMIT ${UNKNOWN_MAX} SETTINGS max_execution_time = 60, max_memory_usage = 2000000000`);
  const seen = async (unknown, more = {}, unk = null) => { const c = await control(shipped(), '#attention/unknown', { unknown, more, unk }); return c.draw().body; };
  const rows = n => ({ rows: Array.from({ length: n }, (_, i) => ({ name: 'p<' + i, times: 1000 - i, sessions: i + 1 })) });
  assert.match(flat((await seen(rows(3)))), /^Programs your agents ran that AgentGuard does not know Last 7 days p<0 Say what it does p<1 Say what it does p<2 Say what it does$/); assert.match((await seen(rows(3))), /title="1,000 times in 1 session"/);
  const said = await seen(rows(3), {}, { of: 'p<1', name: 'p<1', act: '' }); assert.match(said, /<option value="fetch">Fetch</); assert.doesNotMatch(said, /<option value="(call|result|message)"/); assert.match(said, /data-fw="unkadd" data-id="p&lt;1" disabled>Add</);
  assert.equal(((await seen(rows(30))).match(/data-fw="say1"/g) || []).length, 25); assert.match((await seen(rows(30))), />Show all 30</); assert.match((await seen(rows(UNKNOWN_MAX))), />Show all 500 or more</); assert.equal(((await seen(rows(30), { unknown: true })).match(/data-fw="say1"/g) || []).length, 30);
  assert.match(flat((await seen({ rows: [] }))), /None\. Every program is known\./); assert.match(flat((await seen({ error: 'timed <out' }))), /could not be read: timed <out/); assert.match(flat((await seen(null))), /Reading the last 7 days/);
  // read once, for the count in the header and the list; a failure leaves the page
  const sent = [], c = createController({ db: 'ag', render() {}, rows: async sql => { sent.push(sql); if (/array_join/.test(sql)) throw new Error('no stream'); return []; } });
  await c.load(); c.place(placeOf('#attention')); await c.enter(); assert.equal(sent.filter(x => x === unknownSQL('ag')).length, 1); assert.equal(c.unknownLeft(), null, 'no count that is not known');
  c.place(placeOf('#attention/unknown')); assert.match(c.draw().body, /could not be read: no stream/);
});

test('the keywords of a sentence are marked, its text is unchanged', async () => {
  for (const s of P.SENTENCES) assert.equal(pieces(s.text).map(p => p[0]).join(''), s.text, s.name);
  const keys = t => pieces(t).filter(p => p[1]).map(p => p[0]);
  assert.deepEqual(keys('PATTERN x: a THEN WITHIN 10m b AS c WHERE d = "THEN" AND e = c.OR # OR'), ['PATTERN', 'THEN', 'WITHIN', 'AS', 'WHERE', 'AND']);
  assert.equal(oneLine('PATTERN x:   # why\n  a WHERE b = "#1"\n  THEN c'), 'a WHERE b = "#1" THEN c');
});

test('Definition of a rule: its patterns, each with its sentence and its severity', async () => {
  const fw = shipped();
  assert.deepEqual(fw.ruleList().map(r => [r.id, r.patterns.length]), R.RULES.map(r => [r.id, r.patterns.length]));
  for (const r of fw.ruleList()) { const html = (await page(`#${r.id}/definition`)), said = flat(html); let at = -1;
    for (const p of r.patterns) { const i = said.indexOf(p.label, at + 1); assert.ok(i > at, `${r.name}: ${p.label}, in the order of the rule`); at = i; assert.match(html, new RegExp(`data-id="${r.id}\\|${p.pattern}"[^>]*>(?:(?!</select>)[\\s\\S])*<option value="${p.severity}" selected`), p.pattern); assert.ok(html.includes(`#${r.id}/pattern/${p.pattern}/definition`)); } }
  // a pattern a rule sets off stays in the rule, one that was taken out does not
  const off = label => new Framework({ ...seeds(), rulePatterns: seeds().rulePatterns.map(p => p.pattern === 'new_plugin' ? { ...p, severity: 'off', label } : p) });
  assert.match((await page('#rp-004/definition', off('New plugin'))), /new_plugin/); assert.doesNotMatch((await page('#rp-004/definition', off(''))), /new_plugin/);
});

test('Definition of a pattern: every shipped one as a form, with a sentence in plain words', async () => {
  for (const s of P.SENTENCES.filter(x => x.kind === 'pattern')) {
    const [r] = shipped().rulesOf(s.name), c = await control(shipped(), `#${r.id}/pattern/${s.name}/definition`), html = c.draw().body;
    assert.match(flat(html), /^What it matches Edit Form Text SQL 1 /, s.name); assert.doesNotMatch(html, /undefined|NaN|\[object/, s.name);
    assert.match(c.about(s.name), /^[A-Z].{8,}\.$/, s.name); assert.doesNotMatch(c.about(s.name), /WHERE|THEN/, s.name + ': ' + c.about(s.name));
  }
});

const oneSpace = t => t.replace(/\s+/g, ' ');
test('the tabs of a pattern: the whole text with its comments, and the query that finds its matches', async () => {
  for (const s of P.SENTENCES.filter(x => x.kind === 'pattern')) {
    const [r] = shipped().rulesOf(s.name), c = (await control(shipped(), `#${r.id}/pattern/${s.name}/definition`));
    await c.click({ dataset: { fw: 'edtab', id: 'text' } }); assert.ok(oneSpace(text(c.draw().body)).includes(oneSpace(s.text)), s.name);
    await c.click({ dataset: { fw: 'edtab', id: 'sql' } }); assert.match(text(c.draw().body), /-- The events of the last 7 days that match [\s\S]*SELECT DISTINCT [\s\S]*FROM [\s\S]*ORDER BY event_time DESC\s+SETTINGS max_execution_time = 60/);
  }
});

test('a shipped rule stays shipped however the flag arrives (#213)', async () => {
  const rule = (id, shipped) => ({ rule_id: id, name: id, description: '', shipped, enabled: true });
  const fw = new Framework({ rules: [rule('a', true), rule('b', 'true'), rule('c', 1), rule('d', false), rule('e', 'false'), rule('f', 0), rule('g', undefined)] });
  assert.deepEqual(fw.ruleList().map(r => r.shipped), [true, true, true, false, false, false, false]);
});

test('no place has an inline handler or an unfinished text; before the settings are read a place says so', async () => {
  for (const hash of ['#attention/unknown', '#new', '#rp-001/definition', '#rp-003/pattern/web_code_run/definition', ...ACTIONS.map(a => '#settings/actions/' + a[0])]) {
    const html = (await page(hash, shipped(), { more: all }));
    assert.doesNotMatch(html, /\son[a-z]+=/i, hash); assert.doesNotMatch(html, /undefined|NaN|\[object/, hash + ': ' + (/.{60}(undefined|NaN|\[object).{30}/.exec(html) || [])[0]);
  }
  assert.match(draw({ page: 'definition' }, null, { error: 'The settings of the framework could not be read: x.' }).body, /could not be read/);
});

test('#224: the rules that ship come first, and in a rule the most serious pattern; a severity being changed moves no row', () => {
  const stored = seeds(), own = { rule_id: 'a-rule', name: 'A rule', description: '', enabled: true, shipped: false, note: '' }; stored.rules = [own, ...[...stored.rules].reverse()];
  const s = new Settings(stored), order = id => s.fw.ruleList().find(r => r.id === id).patterns.map(p => p.pattern);
  assert.deepEqual(s.fw.ruleList().map(r => r.id), ['rp-001', 'rp-002', 'rp-003', 'rp-004', 'a-rule']);
  assert.deepEqual(order('rp-001'), ['steered_by_a_name', 'instructions_seen']);
  s.severity('rp-001', 'steered_by_a_name', 'off'); assert.deepEqual(order('rp-001'), ['steered_by_a_name', 'instructions_seen']);
});
