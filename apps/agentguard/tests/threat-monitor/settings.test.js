// How a tool call is read, as the Settings pages show it (timeplus-io/apps#212, #217): the argument names and the
// MCP name form are rows of kind call, the programs that run code are rows of the action Run, each a shell or an
// interpreter. The pages are read only in this version; the editing of these lists is step 6 of #217 and its
// tests of 0.26.2 are listed at the end as todo. The rest of the pages is in framework.test.js.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync, readdirSync } from 'node:fs';
import { ARGS, RUN } from '../../rules/shared.mjs';
import { Framework, CALL_LISTS } from '../../web/threat-monitor/src/fw/model.js';
import { draw } from '../../web/threat-monitor/src/fw/view.js';
import { seeds } from './fixtures/seeds.mjs';

const read = f => readFileSync(new URL(`../../${f}`, import.meta.url), 'utf8');
const shipped = () => new Framework(seeds());
const page = (fw, open, more = {}) => draw('actions', fw, { open: { [open]: true }, more });

test('Call holds how a call is read: the argument names and the MCP name form AgentGuard ships', () => {
  const lists = shipped().lists().filter(l => l.kind === 'call');
  assert.deepEqual(CALL_LISTS.map(l => l[0]), [...Object.keys(ARGS), 'mcp_name']);
  assert.deepEqual(lists.map(l => l.name).sort(), CALL_LISTS.map(l => l[0]).sort(), 'Call has no other list');
  for (const [form, names] of Object.entries(ARGS)) assert.deepEqual(lists.find(l => l.name === form).rows.map(r => r.value), names, form);
  assert.deepEqual(lists.find(l => l.name === 'mcp_name').rows.map(r => r.value), ['^mcp__(.+?)__(.+)$']);
});

test('the Actions page: Call shows How a call is read, a list per kind of argument', () => {
  const html = page(shipped(), 'action:call');
  for (const [, title, says] of CALL_LISTS) assert.ok(html.includes(`<b>${title}</b><span>${says.replace(/'/g, '&#39;')}</span>`), title);
  assert.match(html, /<h3>How a call is read <span>/);
  assert.match(html, /<code>file_path<\/code>/);
  assert.match(html, /<code>\^mcp__\(\.\+\?\)__\(\.\+\)\$<\/code>/);
  assert.match(html, /<h3>Recognised by <span>What makes it a Call<\/span><\/h3><div class="fwlay"><div class="fwlab"><b>Events<\/b><span>What was recorded<\/span><\/div><div class="fwlines"><div class="fwline"><span class="fwval" data-n="1"><code>tool_invoke<\/code><\/span><\/div><\/div><\/div><h3>/, 'no row makes a Call but the event itself');
  assert.doesNotMatch(page(shipped(), 'action:message'), /How a call is read/);
  assert.equal(/agentguard_|\bmv_|arg_[a-z]+</.test(html.replace(/<code[^>]*>[^<]*<\/code>/g, '')), false, 'no stream name or list key in the text');
});

test('Run: its programs, each a shell or an interpreter (#212)', () => {
  const run = shipped().actions().find(a => a.name === 'run');
  const kinds = Object.fromEntries(run.rows.filter(r => r.part === 'program').map(r => [r.value, r.gives]));
  for (const [name, kind] of RUN) assert.equal(kinds[name], kind, name);
  const html = page(shipped(), 'action:run', { 'action:run|program': true });
  // the programs of a kind share a line, with the conditions they need and the kind they set
  for (const kind of ['shell', 'interpreter']) {
    const line = html.split('<div class="fwline">').find(l => l.includes(`>kind = ${kind}<`) && l.includes('only when'));
    for (const [name, k] of RUN) assert.equal(line.includes(`<code>${name}</code>`), k === kind, `${name} ${kind}`);
    assert.match(line, /only when <code class="fwcond">code_given = yes<\/code> or <code class="fwcond">piped = yes<\/code>/);
  }
});

test('Shared settings is gone: no page, no route and no stream (#212)', () => {
  for (const f of ['parts.js', 'settings.js', 'settingsview.js', 'testbox.js', 'fw/match.js']) assert.equal(existsSync(new URL(`../../web/threat-monitor/src/${f}`, import.meta.url)), false, f);
  const main = read('web/threat-monitor/src/main.js');
  assert.doesNotMatch(main, /Shared settings|#shared|drawShared|state\.settings/);
  const ddl = readdirSync(new URL('../../ddl/', import.meta.url)).map(f => read(`ddl/${f}`)).join('\n');
  assert.doesNotMatch(ddl + read('manifest.yaml') + read('web/threat-monitor/src/queries.js'), /agentguard_rule_config|agentguard_rule_defaults/);
  // the views hand ag_tool_extract how a call is read, from the roll-up of the names they already join
  for (const f of ['ddl/365_mv_tool_event.sql', 'ddl/368_mv_call.sql']) assert.match(read(f), /ag_tool_extract\(.*, vc\.parse\) AS x/, f);
});

test('a link to a rule there is none of opens the start page', () => {
  assert.match(read('web/threat-monitor/src/main.js'), /isRule\(\) && FW\(\) && !FW\(\)\.ruleList\(\)\.some\(r => r\.id === state\.page\)[^\n]*location\.hash = '#attention'/);
});

test('the old Test page has no route: a link to it opens Actions', () => {
  assert.match(read('web/threat-monitor/src/main.js'), /state\.fwPage = !fp\[1\] \|\| fp\[1\] === 'test' \? 'actions' : fp\[1\]/);
});

// ---- the editing of these lists in 0.26.2: replaced by step 6 of #217 (the Settings editor) ----
const STEP6 = 'step 6 of #217: the editor of the new settings';
for (const [name, why] of [
  ['a name added to a list of Call, checked as it is written', 'adding a row of kind call is the editor'],
  ['Run: a program added takes the kind its box shows; one put back keeps the kind it had', 'adding a row of Run is the editor; the kinds shipped are tested above'],
  ['a pasted test call: a tool call or a shell command (parseCall)', 'the Test page is gone with ag_actions (open point of #217: the test box)'],
  ['a program of Run takes the kind its box shows, also for one that is there already', 'the controller of the editor'],
  ['a program is written as a command reads it: name alone, lower case, no version (valueError)', 'the check of a value where it is entered: the editor'],
  ['an MCP form that ends in a backslash is reported as a regular expression error (valueError)', 'the check of a value where it is entered: the editor'],
]) test.todo(`${name}: ${STEP6}. ${why}`);
