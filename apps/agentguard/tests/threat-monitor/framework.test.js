// The Settings pages of the rule framework (timeplus-io/apps#217): the model the pages read, and what the pages
// draw. The fixtures are the rows AgentGuard ships, made from rules/*.mjs as `make seeds` writes them.
// Read only in this version: the editor of the new settings is step 6 of #217, whose design is not settled. The
// tests of the editor of 0.26.2 (and of its Test page, which ran ag_actions) are listed at the end as todo, each
// with what replaces it; they are not deleted, so step 6 starts from them.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as A from '../../rules/actions.mjs';
import * as P from '../../rules/patterns.mjs';
import * as R from '../../rules/rules.mjs';
import { seeds } from './fixtures/seeds.mjs';
import { Framework, ACTIONS, SEVERITIES } from '../../web/threat-monitor/src/fw/model.js';
import { draw, head, PAGES, READ_ONLY } from '../../web/threat-monitor/src/fw/view.js';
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

test('the Actions page: an action opens to its definitions, Call to Known and how a call is read', () => {
  const closed = page('actions');
  for (const [, label] of A.ACTIONS) assert.ok(closed.includes(`<b>${label}</b>`), label);
  const call = page('actions', shipped(), { open: 'action:call' });
  assert.match(call, /<b>Known<\/b> <span class="mut">Tools and programs that count as recognised\. They do not make an action\.<\/span>/);
  assert.match(call, /<code>Glob<\/code>/);
  assert.match(call, /and \d+ more/, 'a long list shows its first values');
  assert.match(page('actions', shipped(), { open: 'action:call', more: { 'action:call|known': true } }), /<code>whoami<\/code>/);
  assert.match(call, /How a call is read: Command/);
  assert.match(call, /<code>\^mcp__\(\.\+\?\)__\(\.\+\)\$<\/code>/);
  const fetch = page('actions', shipped(), { open: 'action:fetch' });
  assert.match(fetch, /<h3>Recognised by <span class="mut">Any one of these makes the call Fetch<\/span><\/h3>/);
  assert.match(fetch, /<b>Programs<\/b>/);
  assert.match(page('actions', shipped(), { open: 'action:install' }), /Packages: install/);
});

test('the Patterns page: every sentence AgentGuard ships, as it is written, with the rules that use it', () => {
  const html = page('patterns');
  for (const s of P.SENTENCES) assert.ok(html.includes(s.text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')), s.name);
  assert.match(html, /<b>Web code run<\/b>[\s\S]*?In Dangerous commands: Critical/);
  assert.match(html, /<b>Secret seen<\/b>[\s\S]*?In Sensitive data: Warning/);
  // what a pattern starts from, as the Observed tab reads it
  assert.deepEqual(shipped().starts('web_code_run'), [{ action: 'run', needs: ['source=fetch'], alone: true }]);
  assert.deepEqual(shipped().starts('steered_by_a_name'), [{ action: 'result', needs: ['of=fetch', 'outcome=ran'], alone: false }]);
});

test('the Rules page: a tab per rule, its patterns and their severity; a rule\'s own Settings tab has no tabs', () => {
  const fw = shipped();
  assert.deepEqual(fw.ruleList().map(r => [r.id, r.patterns.length]), R.RULES.map(r => [r.id, r.patterns.length]));
  const html = page('rules', fw, { tab: 'rp-004' });
  assert.match(html, /Supply chain <span class="mut">5<\/span>/);
  assert.match(html, /<td>Lookalike name<\/td><td><code>install WHERE lookalike = yes<\/code><\/td><td><span class="badge critical">Critical<\/span><\/td>/);
  assert.match(html, /<p class="mut fwabout">The agent installs something, graded by what it is and where it comes from\.<\/p>/);
  const own = draw('rules', fw, {}, 'rp-002');
  assert.doesNotMatch(own, /role="tablist"/);
  assert.match(own, /Secret file read/);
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
    const html = head(p) + page(p, shipped(), { open: p === 'actions' ? 'action:call' : '' });
    assert.ok(html.startsWith(head(p) + `<p class="mut fwro" role="note">${READ_ONLY}</p>`), p);
    assert.doesNotMatch(html, /<input|<select|<textarea|data-fwin|savebar|>Save</, p);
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
  assert.equal(c.st.ui.open, 'action:run');
  c.click({ dataset: { fw: 'save' } });
  assert.equal(drawn, 2, 'a control the page does not know is ignored');
  assert.equal(c.dirty, false);
  assert.deepEqual(c.pages.map(p => p[0]), ['actions', 'patterns', 'rules']);
});

// ---- the editor of 0.26.2: replaced by step 6 of #217 (the Settings editor), whose design is not settled ----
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
  ['a tool named after the target does not name it (#198)', 'named_by_user is set by mv_action now and tests/findings checks the pattern on it; the case of a tool named after the target has no test of its own now (open point)'],
  ['a shipped rule has no text box of its own; a rule a user adds has a name and a description, changed with Rename (#213)', 'adding and renaming a rule is the editor; a description shown as plain text is tested above'],
  ['two rules never show the same name (#213)', 'checked when a rule is added or renamed: the editor'],
  ['the forms of a rule start clean (#213)', 'the forms of the editor'],
]) test.todo(`${name}: ${STEP6}. ${why}`);
