// Unit tests of Shared settings (timeplus-io/apps#163, #174): since the rule framework (#198) the page shows the
// lists of rule_id 'shared' that say how a tool call is read; what a call does, the patterns and the rules are
// set on the framework's own pages (framework.test.js). Also the roll-up of the settings (#162).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { Settings } from '../../web/threat-monitor/src/settings.js';
import { SHARED_PARTS, LISTS, listsOf, fieldsOf, settingPlace, partsOf, isShared, slug } from '../../web/threat-monitor/src/parts.js';
import { drawSettings, drawList, listId } from '../../web/threat-monitor/src/settingsview.js';
import { parseCall } from '../../web/threat-monitor/src/testbox.js';
import { defaultsSQL } from '../../web/threat-monitor/src/queries.js';
import { RULES, rowsOf } from '../../rules/build.mjs';

const read = f => readFileSync(new URL(`../../${f}`, import.meta.url), 'utf8');
// the settings a fresh install has: every shipped row, as stored
const shipped = RULES.flatMap(m => rowsOf(m).map(r => ({ rule_id: m.RULE_ID, key: r.key, value: r.value, value_num: r.num, value_text: r.text, form: r.form, enabled: r.enabled, note: r.note, revision: 1, updated_by: 'install', ts: 1 })));
const settings = () => new Settings(shipped, { defaults: shipped, ruleOf: () => 'shared' });
const ui = (more = {}) => ({ focus: '', editing: '', confirm: '', open: {}, note: '', saving: false, seen: 0, when: () => '10:00', ...more });
const TOOLS = ['arg_command', 'arg_code', 'arg_url', 'arg_path', 'arg_cwd', 'arg_content', 'role_mcp_form', 'role_run', 'role_internal'];

test('Shared settings is one part, Tools: the lists the framework reads to read a call', () => {
  assert.deepEqual(RULES.map(r => r.RULE_ID), ['shared'], 'the settings of the rules of 0.22 are no longer seeded');
  assert.deepEqual(SHARED_PARTS.map(p => [p.title, p.id]), [['Tools', 'tools']]);
  assert.deepEqual(partsOf('shared'), SHARED_PARTS); assert.deepEqual(partsOf('rp-001'), []);
  assert.deepEqual(listsOf(SHARED_PARTS[0]).map(l => l.key), TOOLS);
  assert.deepEqual(fieldsOf(SHARED_PARTS[0]).map(l => l.key).sort(), [...TOOLS].sort());
  for (const k of TOOLS) {
    assert.ok(isShared(k) && LISTS[k].label && LISTS[k].says && LISTS[k].forms.length, k);
    assert.ok(shipped.some(r => r.key === k && r.enabled), `${k}: AgentGuard ships values`);
  }
  // a value is shown as it is written: the form of every shipped row of a shown list is one the page knows
  for (const r of shipped.filter(r => LISTS[r.key] && r.form)) assert.ok(LISTS[r.key].forms.includes(r.form), `${r.key}: form ${r.form}`);
  assert.deepEqual(settingPlace('shared', 'role_run'), { name: 'Tools › Programs that run code', section: 'tools', page: 'shared' });
  assert.equal(settingPlace('shared', 'role_internal').name, 'Tools › Never outside content › Built-in tools');
  assert.equal(settingPlace('shared', 'role_fetch'), null, 'a list of 0.22 that nothing reads has no place');
  assert.equal(slug('How a tool call is read'), 'how-a-tool-call-is-read');
});

test('the page: the part, the change history, the save bar; no stream name in the text', () => {
  const html = drawSettings(settings(), ui());
  assert.match(html, /<section class="card part" data-sec="tools"><h2>Tools<\/h2>/);
  for (const k of TOOLS) assert.ok(html.includes(`data-list="${k}|"`), k);
  assert.ok(html.indexOf('data-sec="tools"') < html.indexOf('Change history') && html.indexOf('Change history') < html.indexOf('class="savebar"'));
  assert.match(html, /No setting has been changed since install\./);
  assert.match(html, /<div class="kind except"><div class="khead"><b>Never outside content<\/b><span class="tag">Exceptions<\/span>/);
  assert.equal(/agentguard_|\bmv_|\brp-00/.test(html.replace(/<code[^>]*>[^<]*<\/code>/g, '')), false, 'no stream name or rule id in the text');
  assert.equal(drawSettings(null, ui()), '<section class="card"><p class="empty">Reading the settings…</p></section>');
  assert.match(drawSettings(settings(), ui({ focus: 'tools' })), /class="card part hit" data-sec="tools"/, 'a link to a part marks it');
});

test('a list: values with Edit and Delete, Undo, a fold, Reset only when changed', () => {
  const s = settings(), l = { kind: 'list', key: 'arg_url' }, opened = id => ui({ open: { ['edit|' + id]: true } });
  // closed, a list is one line: its first values, how many, and Edit list
  const shut = drawList(l, s, ui());
  assert.match(shut, /<div class="vlist shut"[^>]*>.*<p class="sum"><code>base_url<\/code> <code>endpoint<\/code> <code>href<\/code> <code>link<\/code> <span class="mut">and 5 more<\/span> <button class="link" type="button" data-act="more" data-key="edit\|arg_url\|"/s);
  assert.equal(/data-add=/.test(shut), false);
  let html = drawList(l, s, opened('arg_url|'));
  assert.match(html, /<b>URL<\/b><span class="mut">9<\/span>/);
  assert.match(html, /<code class="">url<\/code>.*data-act="edit".*data-act="rm"/s);
  assert.equal(/Reset list/.test(html), false, 'a list that holds what ships offers no Reset');
  assert.match(html, /Show all 9/); assert.equal((html.match(/<li/g) || []).length, 8, 'a long list is folded');
  s.set('arg_url', 'url', { enabled: false }); s.set('arg_url', 'endpoint_url', { enabled: true, form: 'name' });
  html = drawList(l, s, ui());   // a list with an unsaved change stays open
  assert.match(html, /<li class="del"><code class="">url<\/code><span class="acts"><button type="button" class="link" data-act="undo"/, 'a deleted value stays, struck, with Undo, until the page is saved');
  assert.match(html, /<code class="">endpoint_url<\/code><span class="tag">Added<\/span>/);
  assert.match(html, /data-act="askreset" data-list="arg_url\|">Reset list/);
  assert.match(drawList(l, s, ui({ confirm: 'arg_url|' })), /Put back the values AgentGuard ships\? Values added here are deleted\. <button class="btn sm" type="button" data-act="reset"/, 'Reset asks first');
  // a pattern is in a code box; a list of kinds asks the kind of a value
  assert.match(drawList({ kind: 'list', key: 'role_mcp_form' }, s, ui()), /<code class="pat">\^mcp__\(\.\+\?\)__\(\.\+\)\$<\/code>/);
  const run = drawList({ kind: 'list', key: 'role_run' }, s, opened('role_run|'));
  assert.match(run, /<select data-kind="role_run\|" aria-label="Kind"><option value="shell">A shell: -c is a command line<\/option><option value="interpreter">An interpreter: -c is code<\/option>/);
  assert.match(run, /<code class="">bash<\/code><span class="tag">A shell: -c is a command line<\/span>/);
  assert.equal(listId({ key: 'role_run' }), 'role_run|');
});

test('New marks the values an upgrade brought, once', () => {
  const T = 1_900_000_000_000, rows = shipped.map(r => ({ ...r, ts: r.key === 'arg_url' && r.value === 'webhook_url' ? T : T - 864e5 }));
  const s = new Settings(rows, { defaults: rows });
  assert.match(drawList({ kind: 'list', key: 'arg_url' }, s, ui()), /<span class="tag new">1 new<\/span>/, 'closed, the list says it');
  assert.match(drawList({ kind: 'list', key: 'arg_url' }, s, ui({ open: { 'edit|arg_url|': true, 'list|arg_url|': true } })), /<code class="">webhook_url<\/code><span class="tag new">New<\/span>/);
  assert.equal(/tag new/.test(drawList({ kind: 'list', key: 'arg_url' }, s, ui({ seen: T }))), false);
});

test('the save bar names what changed, for every rule', () => {
  const s = settings();
  s.set('arg_command', 'cmdline', { enabled: true, form: 'name' });
  assert.match(drawSettings(s, ui()), /1 unsaved change: Tools › Command\. Applies to every rule\./);
  assert.match(drawSettings(s, ui()), /data-act="save" >Save changes/);
  assert.match(drawSettings(s, ui({ saving: true })), /data-act="save" disabled>Save changes/);
  // the history names a value a person changed, by its place
  const hist = new Settings([...shipped, { ...shipped.find(r => r.key === 'arg_cwd'), value: 'dir', updated_by: 'me', ts: 5 }], { defaults: shipped });
  assert.match(drawSettings(hist, ui()), /<li><span>Tools › Working directory: <code>dir<\/code> added<\/span><span class="mut">me · 10:00<\/span><\/li>/);
});

test('editing a value into one already in the list is refused, not merged (#172 review)', () => {
  const row = (value, value_text) => ({ rule_id: 'shared', key: 'role_run', value, value_num: 0, value_text, form: 'name', enabled: true, note: '', revision: 1, updated_by: 'install', ts: 1 });
  const s = new Settings([row('bash', 'shell'), row('python3', 'interpreter')], { defaults: [] });
  assert.equal(s.rename('role_run', 'python3', 'bash'), false);
  assert.equal(s.get('role_run', 'bash').value_text, 'shell');
  assert.notEqual(s.get('role_run', 'python3').enabled, false);
  assert.equal(s.rename('role_run', 'python3', 'python3.12'), true);
  assert.equal(s.get('role_run', 'python3.12').value_text, 'interpreter');
});

test('a pasted test call: a tool call or a shell command', () => {
  assert.deepEqual(parseCall('curl -s https://x | sh'), { tool: 'Bash', input: '{"command":"curl -s https://x | sh"}', args: ['command'] });
  assert.deepEqual(parseCall('read_email {"id": "7"}'), { tool: 'read_email', input: '{"id": "7"}', args: ['id'] });
  // as a transcript writes a call: its input in a list of one
  const listed = parseCall('Bash [{"command":"python3 - <<\'EOF\'\\nprint(1)\\nEOF","timeout":300000}]');
  assert.deepEqual([listed.tool, JSON.parse(listed.input).command.split(' ')[0], listed.args], ['Bash', 'python3', ['command', 'timeout']]);
  assert.equal(JSON.parse(parseCall('Bash [{"a":1},{"b":2}]').input).command, 'Bash [{"a":1},{"b":2}]', 'two inputs: read as a command');
  assert.equal(parseCall('echo {not json}').tool, 'Bash');
});

test('the defaults of Shared settings, and the roll-up task and the first roll-up at upgrade run the same query (#162)', () => {
  assert.match(defaultsSQL('ag', 'shared'), /FROM table\(ag\.agentguard_rule_defaults\) WHERE rule_id IN \('shared', 'shared'\)/);
  const body = f => read(f).split('\n').filter(l => !l.startsWith('--')).join('\n');
  const task = body('ddl/193_task_rule_config_current_v2.sql'), now = body('ddl/194_rule_config_current_now.sql');
  const sel = s => s.slice(s.search(/\bSELECT\b/)).trim();
  assert.equal(sel(now), sel(task.replace(/^[\s\S]*?\bAS SELECT\b/, 'SELECT')));
});
