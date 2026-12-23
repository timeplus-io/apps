// Editing on the Settings pages (timeplus-io/apps#217): what a control changes, what the bar says, what a save writes, and
// what happens when it is refused or half done. The pages run against fixtures/server.mjs, which holds the tables, runs the
// compiler of the app and refuses what the real server refuses. The same on a real server: the end-to-end check of the PR.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as A from '../../rules/actions.mjs';
import * as P from '../../rules/patterns.mjs';
import { seeds } from './fixtures/seeds.mjs';
import { Server, literal } from './fixtures/server.mjs';
import { createController } from '../../web/threat-monitor/src/fw/controller.js';
import { Settings, valueError, needsOf, nameIn, rebuildSQL, saveVocabSQL, saveSourcesSQL, checkSQL, inRollup, said, namesOf, usedBy } from '../../web/threat-monitor/src/fw/draft.js';
import { VIEW_FACTS, FIXED_GROUPS, PARTS, TESTS, ADDS, ADD, Framework } from '../../web/threat-monitor/src/fw/model.js';
import { toForm, patternText, edit, condition, earlier, canRemove, timeOf } from '../../web/threat-monitor/src/fw/language.js';

const read = f => readFileSync(new URL('../../' + f, import.meta.url), 'utf8');
const text = html => html.replace(/<option[^>]*>[^<]*<\/option>/g, '').replace(/<[^>]*>/g, '').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&');
/** The pages over a server of its own. */
async function open({ server = new Server(), store = null } = {}) {
  const c = createController({ db: 'ag', render() {}, rows: async sql => server.answer(sql) ?? [], store, wait: async () => {}, later: () => 1 });
  await c.load();
  const p = { c, server, set: c.st.settings, click: (fw, id = '', more = {}) => c.click({ dataset: { fw, id, ...more } }), type: (fwin, id, value) => c.input({ dataset: { fwin, id }, value }), choose: (fwin, id, value) => c.change({ dataset: { fwin, id }, value }),
    row: want => p.set.fw.every.find(r => Object.entries(want).every(([k, v]) => r[k] === v)), bar: page => { const h = c.draw(page || 'rules'), i = h.indexOf('savebar'); return i < 0 ? '' : text(h.slice(h.indexOf('>', i) + 1)); }, check: () => c.runChecks(), stored: (list, want) => server[list].find(r => Object.entries(want).every(([k, v]) => r[k] === v)) };
  return p;
}

// ---- rules ----
test('rules: a severity changed, a pattern taken out and put back, one added; nothing is written before Save', async () => {
  const p = await open(), before = JSON.stringify(p.server.rulePatterns);
  assert.equal(p.bar(), ''); assert.equal(p.c.dirty, false);
  p.choose('severity', 'rp-004|new_plugin', 'critical');
  assert.match(p.bar(), /1 change: new_plugin in Supply chain set to Critical\./);
  p.choose('severity', 'rp-004|new_plugin', 'warning'); assert.equal(p.bar(), '', 'back to what is stored is no change');
  p.choose('severity', 'rp-004|new_plugin', 'off'); assert.match(p.c.draw('rules', 'rp-004'), /<tr class="fwoff"><td><code class="fwname">new_plugin/, 'Off stays in the table until it is saved');
  p.click('offpattern', 'rp-004|lookalike_name');
  assert.doesNotMatch(p.c.draw('rules', 'rp-004').split('</table>')[0], /lookalike_name/); assert.match(text(p.c.draw('rules', 'rp-004')), /Off in this rule: lookalike_name Put back/);
  p.type('addpattern', 'rp-004', ''); p.click('addpattern', 'rp-004'); assert.match(p.c.draw('rules', 'rp-004'), /Choose a pattern first\./);
  p.choose('addpattern', 'rp-004', 'web_code_run'); p.click('addpattern', 'rp-004');
  assert.match(p.bar(), /3 changes:.*web_code_run added to Supply chain as Critical/);
  assert.equal(JSON.stringify(p.server.rulePatterns), before); assert.equal(p.c.dirty, true); assert.deepEqual([...p.c.unsaved()], ['rules']);
  await p.c.save();
  assert.match(p.bar(), /^Saved and in use\.$/);
  const of = n => p.stored('rulePatterns', { rule_id: 'rp-004', pattern: n });
  assert.deepEqual(['new_plugin', 'lookalike_name', 'web_code_run'].map(n => of(n).severity), ['off', 'off', 'critical'], 'taken out is Off, the row stays');
  assert.equal(of('web_code_run').label, 'Web code run', 'the words of a finding come along');
  p.click('putpattern', 'rp-004|lookalike_name'); await p.c.save(); assert.equal(of('lookalike_name').severity, 'critical');
});

test('rules: a rule a user adds has a name and a description; a shipped rule has no text box of its own (#213)', async () => {
  const p = await open();
  assert.doesNotMatch(p.c.draw('rules', 'rp-001'), /data-fwin="rule(name|about)"/); assert.doesNotMatch(p.c.draw('rules'), /data-fw="droprule"/);
  p.click('newrule'); p.type('newrulename', '', '  Leaks <b>  '); p.type('newruleabout', '', 'It leaves'); p.click('addrule');
  assert.equal(p.c.st.ui.tab, 'leaks-b'); assert.ok(p.c.draw('rules').includes('Leaks &lt;b&gt;')); assert.doesNotMatch(p.c.draw('rules'), /<b>\s*<span class="mut">/);
  p.choose('addpattern', 'leaks-b', 'secret_seen'); p.click('addpattern', 'leaks-b'); await p.c.save();
  assert.equal(p.stored('rules', { rule_id: 'leaks-b' }).name, 'Leaks <b>'); assert.equal(p.stored('rules', { rule_id: 'leaks-b' }).shipped, false);
  p.choose('rulename', 'leaks-b', 'Leaving'); assert.match(p.bar(), /rule Leaving renamed, it was Leaks <b>/);
  p.click('droprule', 'leaks-b'); await p.c.save();
  assert.equal(p.stored('rules', { rule_id: 'leaks-b' }).enabled, false, 'switched off, not deleted'); assert.doesNotMatch(p.c.draw('rules'), /leaks-b/);
  // the same name again brings the rule back
  p.click('newrule'); p.type('newrulename', '', 'Leaks b'); p.click('addrule'); await p.c.save();
  assert.equal(p.stored('rules', { rule_id: 'leaks-b' }).enabled, true);
});

test('rules: two rules never show the same name, and the form of a new rule starts clean (#213)', async () => {
  const p = await open();
  p.click('newrule'); p.type('newrulename', '', 'supply CHAIN'); p.click('addrule');
  assert.match(p.c.draw('rules'), /There is a rule supply CHAIN already/); assert.equal(p.c.dirty, false);
  p.click('newrule'); p.click('newrule'); assert.match(p.c.draw('rules'), /data-fwin="newrulename" data-id="" value=""/); assert.doesNotMatch(p.c.draw('rules'), /already\. Choose/);
  p.type('newrulename', '', 'Settings'); p.click('addrule'); assert.equal(p.c.st.ui.tab, 'rule-settings', 'not an address of the page');
  p.choose('rulename', 'rule-settings', 'Supply chain'); assert.match(p.c.draw('rules'), /already/); assert.equal(p.set.fw.rules.at(-1).name, 'Settings');
  p.choose('rulename', 'rule-settings', 'a\tb'); assert.match(p.c.draw('rules'), /no tab and no line break/);
});

// ---- actions ----
test('actions: a value added, removed and put back; the row is switched off, never deleted', async () => {
  const p = await open(), n = p.server.vocab.length, k = 'action:fetch';
  p.type('addval', k, 'XURL'); p.click('addval', k);
  assert.match(p.bar(), /1 change: xurl added to Fetch\./);
  const curl = p.set.fw.vocab.filter(r => r.kind === 'action' && r.name === 'fetch' && r.part === 'program' && r.value === 'curl').map(r => r.i).join(',');
  p.click('offval', curl); assert.match(p.bar(), /curl removed from Fetch/);
  p.type('addval', k, 'xurl'); p.click('addval', k); assert.match(p.c.draw('actions'), /savebar/); p.click('open', k); assert.equal((p.c.draw('actions').match(/fwadded/g) || []).length, 1); assert.match(p.c.draw('actions'), /fwadded"[^>]*><button[^>]*><code>xurl</); p.click('open', k); assert.equal(p.c.st.ui.err['addval|' + k], 'It is there already.');
  await p.c.save(); assert.match(p.bar(), /^Saved and in use\.$/);
  assert.match(p.c.draw('actions'), /Saved and in use/); p.c.leave(); assert.equal(p.bar('patterns'), '', 'said once, on the page of the save');
  assert.equal(p.stored('vocab', { name: 'fetch', value: 'xurl' }).part, 'program'); assert.equal(p.server.vocab.length, n + 1);
  const row = p.stored('vocab', { name: 'fetch', part: 'program', value: 'curl' }); assert.equal(row.enabled, false); assert.equal(row.gives, 'web_fetch', 'it keeps what it sets');
  const off = p.set.fw.off.filter(r => r.name === 'fetch' && r.value === 'curl').map(r => r.i).join(',');
  p.c.st.ui.open[k] = true; assert.match(text(p.c.draw('actions')), /Switched off Stored, and not in use[\s\S]*program is curl when url = yes\s*Put back/);
  p.click('onval', off); await p.c.save(); assert.equal(p.stored('vocab', { name: 'fetch', part: 'program', value: 'curl' }).enabled, true);
});

test('actions: conditions, exceptions, groups, a target, Known, and a value written anew', async () => {
  const p = await open(), xh = () => p.set.fw.vocab.filter(r => r.name === 'fetch' && r.value === 'xh');
  const first = xh()[0]; p.type('needs', 'x', 'data=yes'); p.click('addneeds', 'x', { rows: String(first.i) });
  assert.deepEqual(xh().map(r => r.needs).sort(), [first.needs, 'data=yes'].filter(Boolean).sort());
  p.click('offcond', xh().map(r => r.i).join(',')); assert.deepEqual(xh().map(r => r.needs), [''], 'without its last condition the value fits always');
  p.type('needs', 'x', 'data != yes'); p.click('addneeds', 'x', { rows: String(xh()[0].i) }); assert.equal(p.c.st.ui.err['needs|x'], 'Only fact = value works here.');
  p.type('not', 'action:fetch', 'quiet = yes'); p.click('addnot', 'action:fetch'); p.type('group', 'fetch', 'web'); p.click('addgroup', 'fetch');
  for (const g of ['call', 'send', 'page', 'Two words']) { p.type('group', 'fetch', g); p.click('addgroup', 'fetch'); assert.ok(p.c.st.ui.err['group|fetch'], g); }
  p.choose('target', 'fetch', 'arg:'); p.choose('targetarg', 'fetch', 'url'); p.type('known', 'call', 'pdm'); p.click('addknown', 'call');
  const wget = p.row({ name: 'fetch', value: 'wget' }); p.click('editval', String(wget.i)); p.type('editval', String(wget.i), 'wget2'); p.click('saveval', String(wget.i));
  assert.match(p.bar('actions'), /7 changes: wget2 added to Fetch\. wget removed from Fetch\..*group web added to Fetch\. not when quiet = yes added to Fetch\. the target of Fetch set to Argument url\. And 1 more\./);
  await p.c.save();
  assert.equal(p.stored('vocab', { name: 'fetch', part: 'target', value: 'arg:url' }).enabled, true); assert.equal(p.stored('vocab', { part: 'known', value: 'pdm' }).name, 'call');
  assert.equal(p.stored('vocab', { name: 'fetch', value: 'wget' }).enabled, false); assert.equal(p.stored('vocab', { name: 'fetch', value: 'wget2' }).enabled, true);
  p.choose('target', 'fetch', ''); assert.match(p.bar('actions'), /the target of Fetch is automatic/);
});

test('actions: a new action with its values and a fact, made from its name; one that is used stays', async () => {
  const p = await open();
  p.click('newaction'); assert.equal(p.c.takeGoto(), 'fwnew'); assert.equal(p.c.dirty, false, 'an empty form is no change');
  p.choose('actname', 'new', 'DB change'); p.choose('actmeaning', 'new', 'Drops or deletes data');
  assert.match(p.bar(), /action DB change is not saved: say what the action is recognised by/);
  const k = 'action:db_change'; p.choose('addkind', k, 'program|is'); p.type('addval', k, 'psql'); p.click('addval', k);
  p.click('fact', k); for (const [f, v] of [['name', 'table'], ['part', 'line'], ['op', 'matches'], ['value', 'drop table (\\w+)'], ['takes', '$1']]) p.type('fact' + f, k, v); p.click('addfact', k);
  assert.match(p.bar(), /action DB change added, with fact table\./);
  await p.c.save(); assert.match(p.bar(), /^Saved and in use\.$/); assert.equal(p.set.action, null);
  assert.deepEqual({ ...p.stored('vocab', { kind: 'fact', name: 'table' }), at: 0, note: '' }, { kind: 'fact', name: 'table', part: 'line', op: 'matches', value: 'drop table (\\w+)', gives: '$1', needs: 'db_change', enabled: true, at: 0, note: '' });
  assert.equal(p.set.fw.actions().at(-1).label, 'DB change'); assert.equal(p.set.fw.actions().at(-1).meaning, 'Drops or deletes data');
  // the name of one there is, or of a group
  for (const n of ['Send', 'risky']) { p.click('newaction'); p.choose('actname', 'new', n); assert.match(p.bar(), /There is an action or a group|there is an action or a group/); p.click('dropaction', p.set.action.name); }
  // a pattern that uses it keeps it
  p.click('newpattern'); const id = p.set.fresh[0].id; p.type('text', id, 'PATTERN drops:\n  db_change'); p.click('dropaction', 'db_change'); assert.match(p.c.st.ui.err['label|db_change'], /drops uses it: change it first/);
  p.click('dropfresh', id); p.click('dropaction', 'db_change'); assert.match(p.bar(), /action DB change removed/); await p.c.save();
  assert.ok(p.server.vocab.filter(r => r.name === 'db_change' || r.needs === 'db_change').every(r => r.enabled === false));
});

test('Not recognised: to an action, to Known, to a new action, and back', async () => {
  const p = await open(), page = () => { p.c.st.ui.open.unknown = true; const h = p.c.draw('actions'); return text(h.slice(h.indexOf('fwunknown'), h.indexOf('</section>'))); };
  p.c.st.ui.unknown = { rows: [{ name: 'xurl', times: 3, sessions: 1, tool: false }, { name: 'mcp__db__query', times: 2, sessions: 1, tool: true }, { name: 'pdm', times: 1, sessions: 1, tool: false }] };
  p.choose('unknownto', 'xurl', 'fetch'); assert.match(page(), /xurl31Goes to Fetch once savedUndo/); assert.deepEqual([p.row({ value: 'xurl' }).part, p.row({ value: 'xurl' }).op], ['program', 'is']);
  p.click('unknownknown', 'pdm'); assert.match(page(), /pdm11Goes to Known once saved/); p.click('unadd', 'pdm'); assert.match(page(), /pdm11New actionKnown/);
  p.click('unknownnew', 'mcp__db__query'); assert.deepEqual([p.row({ value: 'mcp__db__query' }).name, p.row({ value: 'mcp__db__query' }).part], ['new_action', 'tool']);
  p.choose('actname', 'new', 'Database'); assert.equal(p.row({ value: 'mcp__db__query' }).name, 'database', 'its rows follow the name');
  await p.c.save(); assert.doesNotMatch(page(), /xurl/, 'what is recognised by now is not listed'); assert.match(page(), /pdm/);
});

// ---- values ----
const HARD = [`xu'rl`, `a\\b`, `a\\'b`, `<img src=x onerror=alert(1)>`, `"q" & 'q'`, `$1 {{ .DB }} \${x}`, `ünï 漢字 🙂`, `'); DROP STREAM x; --`];
test('what is typed cannot change the statement, and is text on the page', async () => {
  for (const v of HARD) {
    const p = await open(), k = 'action:fetch'; p.choose('addkind', k, 'tool|has'); p.type('addval', k, v); p.click('addval', k);
    assert.equal((p.row({ name: 'fetch', value: v }) || {}).value, v, v);
    p.c.st.ui.open[k] = true; p.c.st.ui.more = new Proxy({}, { get: () => true });
    const html = p.c.draw('actions'); assert.ok(!html.includes('<img')); assert.ok(text(html).includes(v), v);
    const sql = saveVocabSQL('ag', p.set.ready().vocab), at = sql.indexOf('FROM (SELECT array_join(') + 24; assert.equal(literal(sql, at)[0][0][4], v); assert.equal(sql.slice(literal(sql, at)[1]).split('\n')[0], ') AS s)');
    await p.c.save(); assert.equal(p.stored('vocab', { name: 'fetch', value: v }).enabled, true, v); assert.equal(p.bar(), 'Saved and in use.');
  }
  const t = `PATTERN x':\\`; assert.equal(literal(checkSQL('pattern', t, HARD.join('\n'), []), 'SELECT ag_compile('.length)[0], t);
  // Known and the arguments of a call are one word
  assert.match(valueError({ value: 'a\tb' }), /no tab and no line break/); for (const v of ['a\nb', 'a\r', 'a\u2028b', '\u0000']) assert.ok(valueError({ value: v }), JSON.stringify(v));
});

test('a value is checked as the server reads it: a regular expression, a program, a number', () => {
  const bad = (op, value, part = 'line') => valueError({ part, op, value });
  assert.match(bad('matches', '(a'), /Not a regular expression/); assert.equal(bad('matches', '(?i)a(?!b)'), ''); assert.match(bad('matches', '(?i)'), /after \(\?i\)/); assert.ok(bad('finds', '[')); assert.equal(bad('has', '(a'), '');
  assert.ok(bad('is', '/usr/bin/x', 'program')); assert.ok(bad('is', '')); assert.ok(bad('is', '   ')); assert.ok(valueError({ op: 'min_entropy', value: 'x' })); assert.equal(valueError({ op: 'min_entropy', value: '3.5' }), '');
  assert.equal(needsOf(' data=yes '), 'data=yes'); assert.throws(() => needsOf('data')); assert.throws(() => needsOf('a = b\tc'));
});

test('the page offers what the server knows: facts of the views, tests and parts of ag_fit', () => {
  assert.deepEqual([...VIEW_FACTS].sort(), [...A.VIEW_FACTS].sort());
  const fit = read('udf/ag_fit.js') + read('ddl/368_mv_call.sql'); for (const t of TESTS) assert.ok(fit.includes(`'${t}'`) || fit.includes(`"${t}"`), t);
  const parts = new Set(A.rows.filter(r => ['action', 'fact'].includes(r[0])).map(r => r[2])); for (const x of PARTS) assert.ok(parts.has(x) || fit.includes(`('${x}',`), x);
  const known = new Set(namesOf(new Framework(seeds()), VIEW_FACTS)); for (const g of FIXED_GROUPS) assert.ok(known.has('group:' + g));
  for (const s of P.SENTENCES.filter(s => s.kind === 'pattern')) assert.deepEqual(P.compile(s.text, P.DEFINES, [...known]).warnings, [], s.name);
  // every kind of row the page can add is one AgentGuard ships
  const kinds = new Set(A.rows.map(r => [r[0], r[2], r[3]].join('|'))); for (const [, , row] of Object.values(ADDS).flat()) assert.ok([...kinds].some(x => x.startsWith(row.kind + '|')), JSON.stringify(row));
  assert.ok(ADD.length);
});

// ---- patterns ----
test('patterns: a text is checked by the compiler while it is written, saved, and its rows put in force', async () => {
  const p = await open(), k = 'pattern:web_code_run'; p.click('open', k); await p.check(); p.click('edtab', k + '|text');
  assert.match(text(p.c.draw('patterns')), /Compiles to 1 transition\. No warnings\./);
  p.type('text', k, 'PATTERN web_code_run:\n  run WHERE source =\n  THEN x'); await p.check();
  assert.match(text(p.c.draw('patterns')), /At the end of the text: expected a name/); assert.match(text(p.c.draw('patterns')), /The saved version stays in use\./); assert.match(text(p.c.draw('patterns')), /Saved version/);
  assert.match(p.bar(), /web_code_run has an error and is not saved/); await p.c.save(); assert.match(p.bar(), /Nothing can be saved yet/); assert.equal(p.stored('sources', { name: 'web_code_run' }).version, 1);
  p.type('text', k, 'PATTERN web_code_run:\n  run WHERE source = fetch AND nofact = 1 THEN WITHIN 5m nothing'); await p.check();
  assert.match(text(p.c.draw('patterns')), /Compiles to 2 transitions\./); assert.match(text(p.c.draw('patterns')), /no step 1 definition makes the action or group "nothing"/);
  p.click('edtab', k + '|sql'); assert.match(text(p.c.draw('patterns')), /'web_code_run', +0, +1, +false, 'run'/);
  await p.c.save(); assert.equal(p.bar(), 'Saved and in use.');
  assert.deepEqual([p.stored('sources', { name: 'web_code_run' }).version, p.server.patterns.filter(r => r.pattern === 'web_code_run' && r.enabled).length], [2, 2]);
  p.type('text', k, P.SENTENCES.find(s => s.name === 'web_code_run').text); await p.c.save();
  assert.deepEqual(p.server.patterns.filter(r => r.pattern === 'web_code_run').map(r => r.enabled).sort().reverse(), [true, false], 'rows no longer made are switched off, not deleted');
});

test('patterns: the name stays, one sentence a box, and a name is not taken twice', async () => {
  const p = await open(), k = 'pattern:secret_seen', says = async t => { p.type('text', k, t); await p.check(); return p.c.editor('pattern', 'secret_seen').error; };
  assert.match(await says('PATTERN other:\n  any'), /The name of a saved pattern stays/); assert.match(await says(''), /Start with PATTERN and a name/); assert.match(await says('PATTERN secret_seen: any\nPATTERN b: any'), /a single PATTERN/);
  assert.match(await says('DEFINE secret_seen: any'), /single PATTERN|Start with/); assert.equal(await says('# why\nPATTERN secret_seen:\n  any'), '');
  assert.match(await says('PATTERN secret_seen:\n  any THEN WITHIN 31m any'), /30/);
  p.click('newpattern'); const id = p.set.fresh[0].id, of = async t => { p.type('text', id, t); await p.check(); return p.c.editor('pattern', id).error; };
  assert.match(await of('PATTERN web_code_run: run'), /There is a web_code_run already/); assert.match(await of('PATTERN Web: run'), /small letters/); assert.equal(await of('PATTERN mine: run'), '');
  p.click('newname'); const d = p.set.fresh[1].id; p.type('text', d, 'DEFINE send: fetch'); await p.check(); assert.match(p.c.editor('define', d).error, /send is an action or a group already/);
});

test('patterns: a new pattern, switched off and on, and in a rule before it is saved', async () => {
  const p = await open(); p.click('newpattern'); const id = p.set.fresh[0].id;
  assert.equal(p.c.dirty, false, 'the example is no change yet'); assert.match(p.c.draw('patterns'), /New pattern<\/h2>/);
  p.type('text', id, 'PATTERN after_page:\n  page\n  THEN WITHIN 10m risky'); await p.check(); assert.match(text(p.c.draw('patterns')), /Compiles to 2 transitions/);
  p.choose('addpattern', 'rp-001', 'after_page'); p.click('addpattern', 'rp-001');
  p.type('text', id, 'PATTERN after_pages:\n  page\n  THEN WITHIN 10m risky'); assert.ok(p.set.fw.ruleList()[0].patterns.some(x => x.pattern === 'after_pages'), 'the rule follows the name');
  await p.c.save(); assert.equal(p.bar(), 'Saved and in use.'); assert.equal(p.set.fresh.length, 0);
  assert.equal(p.stored('rulePatterns', { pattern: 'after_pages' }).severity, 'critical'); assert.equal(p.server.patterns.filter(r => r.pattern === 'after_pages' && r.enabled).length, 2);
  p.click('flip', 'after_pages'); assert.match(p.bar(), /pattern after_pages switched off/); await p.c.save();
  assert.equal(p.server.patterns.filter(r => r.pattern === 'after_pages' && r.enabled).length, 0); assert.match(p.c.draw('rules'), /Switched off/);
  p.click('flip', 'after_pages'); await p.c.save(); assert.equal(p.server.patterns.filter(r => r.pattern === 'after_pages' && r.enabled).length, 2);
});

test('names: a pattern is checked with the names of this page; a name in use is not saved broken', async () => {
  const p = await open(); p.click('newname'); const d = p.set.fresh[0].id; p.type('text', d, 'DEFINE upload: send WHERE data = yes');
  p.type('text', 'pattern:secret_seen', 'PATTERN secret_seen:\n  upload WHERE secret = yes'); await p.check();
  assert.deepEqual(p.c.editor('pattern', 'secret_seen').rows.map(r => [r.action, r.needs]), [['send', ['data=yes', 'secret=yes']]]);
  await p.c.save(); assert.equal(p.bar(), 'Saved and in use.');
  // the change of a name reaches the patterns that use it
  p.type('text', 'define:page', 'DEFINE page: result WHERE of = fetch'); await p.c.save();
  assert.ok(p.server.patterns.filter(r => r.enabled && r.pattern === 'instructions_seen').every(r => !r.needs.includes('outcome=ran')));
  assert.doesNotMatch(p.c.draw('patterns'), /data-fw="flipname" data-id="page"/, 'a name in use has no Remove');
  p.type('text', 'define:page', 'DEFINE page: result WHERE'); await p.check(); assert.match(p.bar(), /page has an error and is not saved/);
});

test('the form edits the text, in step; comments are asked about once', async () => {
  const p = await open(), k = 'pattern:steered_by_a_name', body = () => p.c.editor('pattern', 'steered_by_a_name'), saved = body().text;
  p.choose('form', k + '|within|s1', '15'); assert.match(body().text, /WITHIN 15m/);
  p.choose('form', k + '|within|s1', 'x'); assert.match(p.c.draw('patterns') + JSON.stringify(p.c.st.ui.err), /A number of minutes/); assert.match(body().text, /WITHIN 15m/);
  p.choose('form', k + '|within|s1', '10'); assert.equal(body().text, saved, 'back to the saved form is back to the saved text'); assert.equal(p.c.dirty, false);
  p.choose('form', k + '|within|s1', '45'); p.click('open', k); await p.check(); assert.match(text(p.c.draw('patterns')), /At most 30 minutes: the join keeps 30\./);
  p.choose('form', k + '|within|s1', '0.5'); assert.match(body().text, /WITHIN 30s/);
  p.click('form', k + '|or|s1.a0'); p.click('menu', k + '|s1.a0'); p.click('naming', k + '|s1.a0'); p.type('naming', k + '|s1.a0', 'it'); p.click('nameit', k + '|s1.a0'); assert.match(body().text, /AS it/);
  p.click('cond', k + '|s1.a0'); for (const [f, v] of [['fact', 'host'], ['value', 'page.host']]) p.type('cond' + f, k + '|s1.a0', v); p.click('condadd', k + '|s1.a0'); assert.match(body().text, /host = page\.host/); assert.equal(body().form.steps[1].alts[0].where.at(-1).from, 'page');
  p.type('condfact', k + '|s1.a0', 'Host x'); p.click('condadd', k + '|s1.a0'); assert.match(p.c.st.ui.err['cond|' + k + '|s1.a0'], /Name a fact/);
  p.type('text', k, saved + '  # keep\n'); assert.equal(body().comments, true); p.choose('form', k + '|within|s1', '3'); assert.match(body().text, /# keep/, 'the form waits');
  assert.match(text(p.c.draw('patterns')), /they are lost with the first change/); p.click('formok', k); p.choose('form', k + '|within|s1', '3'); assert.doesNotMatch(body().text, /# keep/);
  p.type('text', k, 'PATTERN steered_by_a_name:\n  page THEN THEN'); await p.check(); p.click('edtab', k + '|form'); assert.match(text(p.c.draw('patterns')), /the form waits until it is fixed\.Line 2/);
});

test('the form: every change writes a text that reads back as that form', () => {
  const of = t => toForm(t).patterns[0], same = f => { assert.deepEqual(of(patternText(f)), f, patternText(f)); return f; };
  let f = of('PATTERN x:\n  page');
  f = same(edit(f, 'step', '')); assert.equal(f.steps.length, 2); f = same(edit(f, 'or', 's1.a0')); f = same(edit(f, 'action', 's1.a1', '(steps)')); assert.equal(f.steps[1].alts[1].kind, 'sequence');
  f = same(edit(f, 'step', 's1.a1')); f = same(edit(f, 'action', 's1.a0', '(all)')); assert.equal(f.steps[1].alts[0].kind, 'all'); f = same(edit(f, 'item', 's1.a0')); f = same(edit(f, 'within', 's1.a0', '5m'));
  f = same(edit(f, 'times', 's0.a0', '3')); f = same(edit(f, 'timeswithin', 's0.a0', '1m')); assert.match(patternText(f), /page TIMES 3 WITHIN 1m/);
  f = same(edit(f, 'condition', 's0.a0', condition('host', '!=', 'two words', []))); assert.match(patternText(f), /host != "two words"/); f = same(edit(f, 'nocondition', 's0.a0', 0)); assert.equal(f.steps[0].alts[0].where.length, 0);
  assert.equal(canRemove(f, 's1.a0'), true); f = same(edit(f, 'remove', 's1.a0')); f = same(edit(f, 'remove', 's1.a0')); assert.equal(f.steps.length, 1, 'the last choice takes its step along'); assert.equal(canRemove(f, 's0.a0'), false);
  assert.deepEqual(earlier(of('PATTERN x:\n  page AS p THEN run'), 's1.a0'), ['p']); assert.deepEqual([timeOf(''), timeOf('10'), timeOf('-1')], ['', '10m', null]);
  assert.throws(() => condition('host', '=', '', []), /value/i);
});

// ---- saving ----
test('someone else saved first: the save is refused, their version is shown, the edit stays, and the next save is over it', async () => {
  const p = await open(), k = 'pattern:secret_seen', mine = 'PATTERN secret_seen:\n  any WHERE secret = yes AND mine = 1', theirs = 'PATTERN secret_seen:\n  send WHERE theirs = 1';
  p.type('text', k, mine); p.server.someone('pattern_source', { kind: 'pattern', name: 'secret_seen', text: theirs, enabled: true });
  await p.c.save(); assert.match(p.bar(), /Not saved: the patterns and names, because someone else saved this pattern/); assert.match(p.bar(), /Their version is read now, and your changes are kept over it: Save writes yours, Discard keeps theirs\./);
  assert.equal(p.stored('sources', { name: 'secret_seen' }).text, theirs); p.click('open', k); assert.match(text(p.c.draw('patterns')), /Someone else saved this pattern while you edited it[\s\S]*theirs = 1/); assert.equal(p.c.editor('pattern', 'secret_seen').text, mine);
  await p.c.save(); assert.equal(p.stored('sources', { name: 'secret_seen' }).text, mine); assert.equal(p.bar(), 'Saved and in use.');
  // the same for a row, and to take theirs
  p.choose('severity', 'rp-004|new_plugin', 'critical'); p.server.someone('rule_pattern', { rule_id: 'rp-004', pattern: 'new_plugin', severity: 'info', label: 'New plugin' }); await p.c.save(); assert.match(p.bar(), /someone else changed the patterns of this rule/);
  p.click('discard'); assert.equal(p.set.fw.ruleList()[3].patterns.find(x => x.pattern === 'new_plugin').severity, 'info');
});

test('Run: a program takes the kind its list shows, a name of Call is checked as it is written', async () => {
  const p = await open(), id = 'action:run';
  p.choose('addkind', id, 'program|is'); p.choose('addrun', id, 'interpreter'); p.type('addval', id, ' Zigg '); p.click('addval', id);
  const mine = p.row({ kind: 'action', name: 'run', value: 'zigg' }); assert.equal(mine.gives, 'interpreter', 'small letters, no spaces, and the kind of the list');
  p.type('addval', id, '/usr/bin/zigg'); p.click('addval', id); p.click('open', id); assert.match(p.c.draw('actions'), /class="bad"/);
  await p.c.save(); assert.equal(p.stored('vocab', { name: 'run', value: 'zigg' }).gives, 'interpreter');
  // switched off and put back: it keeps the kind it had
  p.click('offval', String(p.row({ name: 'run', value: 'zigg' }).i)); await p.c.save(); assert.equal(p.stored('vocab', { name: 'run', value: 'zigg' }).enabled, false);
  p.click('onval', String(p.row({ name: 'run', value: 'zigg' }).i)); await p.c.save(); const back = p.stored('vocab', { name: 'run', value: 'zigg' }); assert.deepEqual([back.enabled, back.gives], [true, 'interpreter']);
  // an expression that ends in a backslash is refused where it is typed
  assert.ok(valueError({ part: 'tool', op: 'matches', value: '^mcp__x\\' }));
});

test('a save that fails half way says what is saved, keeps the rest, and goes on from there', async () => {
  const p = await open(); p.type('addval', 'action:fetch', 'xurl'); p.click('addval', 'action:fetch'); p.type('text', 'pattern:secret_seen', 'PATTERN secret_seen:\n  any WHERE secret = yes AND a = 1'); p.choose('severity', 'rp-004|new_plugin', 'critical');
  p.server.fail = /INSERT INTO ag\.agentguard_pattern_source/; await p.c.save();
  assert.match(p.bar(), /2 changes:/); assert.match(p.bar(), /Not saved: the patterns and names, because the server is busy\. Saved before that: the definitions\./); assert.equal(p.stored('rulePatterns', { pattern: 'new_plugin' }).severity, 'warning');
  // saved, but not put in force: the page says so and offers to try again
  p.server.fail = /INSERT INTO ag\.agentguard_pattern \(/; await p.c.save(); assert.match(p.bar(), /The patterns are saved, but the rules still run their old version/); assert.match(p.c.draw('patterns'), /1 change/);
  p.server.fail = null; await p.c.save(); assert.equal(p.bar(), 'Saved and in use.'); assert.ok(p.server.patterns.some(r => r.pattern === 'secret_seen' && r.enabled && r.needs.includes('a=1')));
  p.server.fail = /INSERT INTO ag\.agentguard_pattern \(/; p.type('text', 'pattern:secret_seen', 'PATTERN secret_seen:\n  any'); await p.c.save(); assert.match(p.c.draw('patterns'), /data-fw="rebuild"/);
  p.server.fail = null; await p.click('rebuild'); assert.equal(p.bar(), 'Saved and in use.'); await p.c.save(); assert.match(p.bar(), /Nothing can be saved yet|^$/);
});

test('"in use" is said only when the roll-up holds the definitions', async () => {
  const p = await open(); p.server.rolls = false; p.c.st.settings; const real = Date.now; let t = real(); Date.now = () => (t += 5000);
  try { p.type('addval', 'action:fetch', 'xurl'); p.click('addval', 'action:fetch'); await p.c.save(); } finally { Date.now = real; }
  assert.match(p.bar(), /saved, but the running rules do not read them yet/); assert.doesNotMatch(p.bar(), /in use/);
  const row = { kind: 'action', name: 'fetch', part: 'program', op: 'is', value: 'x', gives: '', needs: '', enabled: true }, roll = { at: 10, fit: 'action\tfetch\tprogram\tis\tx\t\t', scan: '', parse: [], about: [], known: [] };
  assert.equal(inRollup(roll, [row], 9), true); assert.equal(inRollup(roll, [row], 11), false, 'a roll-up from before the save'); assert.equal(inRollup(roll, [{ ...row, enabled: false }], 9), false); assert.equal(inRollup(null, [row], 9), false);
});

test('changes are kept over a reload, and nothing typed is lost by a redraw', async () => {
  const kept = new Map(), store = { getItem: k => kept.get(k) ?? null, setItem: (k, v) => kept.set(k, v), removeItem: k => kept.delete(k) }, server = new Server();
  const p = await open({ server, store }); p.choose('severity', 'rp-004|new_plugin', 'critical'); p.type('text', 'pattern:secret_seen', 'PATTERN secret_seen:\n  any THEN');
  p.type('known', 'call', 'half ty'); p.c.st.ui.open['action:call'] = true; assert.match(p.c.draw('actions'), /data-fwin="known" data-id="call" value="half ty"/);
  const again = await open({ server, store }); assert.match(again.bar(), /2 changes:/); assert.match(again.bar(), /These changes were not saved when the page was left/); assert.equal(again.c.editor('pattern', 'secret_seen').text, 'PATTERN secret_seen:\n  any THEN');
  again.click('discard'); assert.equal(kept.size, 0); assert.equal(again.bar(), '');
  kept.set('agentguard.settings.ag', '{"v":1,"changed":'); assert.equal((await open({ server, store })).bar(), '', 'a broken note is left alone');
});

test('the statements: the rebuild of rules/rebuild.sql, no row deleted, no stream altered', () => {
  const plain = s => s.replace(/--.*$/gm, '').replace(/\{\{ ?\.DB ?\}\}|DB_NAME|\$\{db\}/g, 'ag').replace(/\s+/g, ' ').replace(/;\s*$/, '').trim();
  assert.equal(plain(rebuildSQL('ag')), plain(read('rules/rebuild.sql')));
  const src = ['draft.js', 'controller.js', 'model.js'].map(f => read('web/threat-monitor/src/fw/' + f)).join('\n'); assert.doesNotMatch(src, /DELETE FROM|ALTER STREAM|DROP |TRUNCATE/);
  const s = saveSourcesSQL('ag', [{ base: 3, row: { kind: 'define', name: 'page', text: 'DEFINE page: result', enabled: true } }]); assert.match(s, /AS broken/); assert.match(s, /\('define', 'page', 'DEFINE page: result', 4, true/);
  assert.equal(said(new Error("code: 395, message: someone else saved this pattern: load it again: while executing 'x'")), 'someone else saved this pattern: load it again');
  assert.equal(nameIn('# c\nPATTERN a_b: x'), 'a_b'); assert.deepEqual(usedBy(new Framework(seeds()), ['page']).sort(), ['instructions_seen', 'steered_by_a_name']);
  assert.equal(new Settings(seeds()).dirty, false);
});
