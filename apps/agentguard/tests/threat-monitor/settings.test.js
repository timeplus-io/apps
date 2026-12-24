// How a tool call is read, as the full definitions of Call and Run show it (timeplus-io/apps#212, #217): the argument names and the
// MCP name form are rows of kind call, the programs that run code are rows of the action Run, each a shell or an
// interpreter. Their editing is in editor.test.js,
// the rest of the definitions in framework.test.js, Try a command in trial.test.js.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync, readdirSync } from 'node:fs';
import { ARGS, RUN } from '../../rules/shared.mjs';
import { Framework, CALL_LISTS } from '../../web/threat-monitor/src/fw/model.js';
import { draw } from '../../web/threat-monitor/src/fw/view.js';
import { placeOf, hrefOf } from '../../web/threat-monitor/src/frame.js';
import { seeds } from './fixtures/seeds.mjs';

const read = f => readFileSync(new URL(`../../${f}`, import.meta.url), 'utf8');
const shipped = () => new Framework(seeds());
const page = (fw, open, more = {}) => draw({ page: 'action', action: open.split(':')[1] }, fw, { more }).body;

test('Call holds how a call is read: the argument names and the MCP name form AgentGuard ships', () => {
  const lists = shipped().lists().filter(l => l.kind === 'call');
  assert.deepEqual(CALL_LISTS.map(l => l[0]), [...Object.keys(ARGS), 'mcp_name']);
  assert.deepEqual(lists.map(l => l.name).sort(), CALL_LISTS.map(l => l[0]).sort(), 'Call has no other list');
  for (const [form, names] of Object.entries(ARGS)) assert.deepEqual(lists.find(l => l.name === form).rows.map(r => r.value), names, form);
  assert.deepEqual(lists.find(l => l.name === 'mcp_name').rows.map(r => r.value), ['^mcp__(.+?)__(.+)$']);
});

test('the full definition: Call shows How a call is read, a list per kind of argument', () => {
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
    assert.match(line.replace(/<[^>]*>/g, ''), /only when code_given = yes or piped = yes/);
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

test('a link to a rule or a pattern there is none of leads to the start page, or to the rule', () => {
  const main = read('web/threat-monitor/src/main.js');
  assert.match(main, /if \(!r && !state\.findings\.some\(e => e\.rule_id === at\.rule\)\) \{ location\.replace\('#attention'\)/);
  assert.match(main, /location\.replace\(hrefOf\(at\.page, at\.rule\)\)/);
});

test('the addresses: the places of the page, and where those of 0.27.0 lead (#224)', () => {
  const of = h => { const { lead, ...p } = placeOf(h, 'rp-001'); return lead || Object.entries(p).filter(e => e[1]).map(e => e.join('=')).join(' '); };
  const want = { '': 'page=attention', '#attention': 'page=attention', '#attention/unknown': 'page=unknown', '#new': 'page=new', '#rp-002': 'page=findings rule=rp-002', '#rp-002/findings': 'page=findings rule=rp-002', '#rp-002/definition': 'page=definition rule=rp-002', '#rp-002/lineage': 'page=lineage rule=rp-002',
    '#rp-002/pattern/secret_seen': 'page=findings rule=rp-002 pattern=secret_seen', '#rp-002/pattern/secret_seen/definition': 'page=definition rule=rp-002 pattern=secret_seen', '#settings/actions/read_secrets': 'page=action action=read_secrets', '#rp-002/findings/rp-002%7Cab12': 'page=findings rule=rp-002 finding=rp-002|ab12', '#my-rule/definition': 'page=definition rule=my-rule',
    // 0.27.0
    '#attention/findings': 'page=attention', '#rp-002/observed': '#rp-002/definition', '#rp-002/settings': '#rp-002/definition', '#settings': '#attention/unknown', '#settings/actions': '#attention/unknown', '#settings/patterns': '#rp-001/definition', '#settings/rules': '#rp-001/definition', '#settings/rules/rp-003': '#rp-003/definition', '#settings/test': '#attention', '#no such place': '#attention' };
  for (const [hash, to] of Object.entries(want)) assert.equal(of(hash), to, hash);
  assert.equal(hrefOf('definition', 'rp-002', 'secret_seen'), '#rp-002/pattern/secret_seen/definition'); assert.equal(hrefOf('findings', 'rp-002'), '#rp-002/findings');
});
