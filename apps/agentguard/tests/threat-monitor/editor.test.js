// Changing the definition of a rule in the page (timeplus-io/apps#217, #224): what a control changes, what the bar says,
// what a save writes, and what happens when it is refused or half done. The page runs against fixtures/server.mjs, which
// holds the tables, runs the compiler of the app and refuses what the real server refuses.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as A from '../../rules/actions.mjs';
import * as P from '../../rules/patterns.mjs';
import { seeds } from './fixtures/seeds.mjs';
import { Server, literal } from './fixtures/server.mjs';
import { createController } from '../../web/threat-monitor/src/fw/controller.js';
import { Settings, valueError, needsOf, nameIn, rebuildSQL, saveVocabSQL, saveSourcesSQL, checkSQL, inRollup, said, namesOf, usedBy, leaveOut } from '../../web/threat-monitor/src/fw/draft.js';
import { placeOf } from '../../web/threat-monitor/src/frame.js';
import { VIEW_FACTS, FIXED_GROUPS, PARTS, TESTS, ADDS, ADD, Framework, guessOf } from '../../web/threat-monitor/src/fw/model.js';
import { toForm, patternText, edit, condition, earlier, canRemove, timeOf } from '../../web/threat-monitor/src/fw/language.js';


const read = f => readFileSync(new URL('../../' + f, import.meta.url), 'utf8');
const text = html => html.replace(/<option[^>]*>[^<]*<\/option>/g, '').replace(/<[^>]*>/g, ' ').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&').replace(/\s+/g, ' ').replace(/ ([.,:?])/g, '$1').trim();
const has = (row, want) => Object.entries(want).every(([k, v]) => row[k] === v);
/** The page over a server of its own, at an address. */
async function open(hash = '#attention', { server = new Server(), store = null } = {}) {
  const p = { server, hash }, dataset = (fw, id, more) => ({ dataset: { fw, id, ...more } }), go = h => { p.hash = h; const to = placeOf(h, 'rp-001'); if (to.lead) go(to.lead); else p.c.place(to); };
  p.c = createController({ db: 'ag', render() {}, rows: async sql => server.answer(sql) ?? [], store, go, wait: async () => {}, later: () => 1 });
  go(hash); await p.c.load();
  return Object.assign(p, { go, get set() { return placeOf(p.hash).page === 'new' ? p.c.st.make : p.c.st.settings; }, main: p.c.st.settings,
    click: (fw, id = '', more = {}) => p.c.click(dataset(fw, id, more)), type: (fwin, id, value) => p.c.input({ dataset: { fwin, id }, value }), choose: (fwin, id, value) => p.c.change({ dataset: { fwin, id }, value }),
    row: want => p.set.fw.every.find(r => has(r, want)), html: () => p.c.draw().body, body: () => text(p.c.draw().body), bar: () => text(p.c.draw().bar), check: () => p.c.runChecks(), stored: (list, want) => server[list].find(r => has(r, want)) });
}
const rule = (p, id) => p.main.fw.ruleList().find(r => r.id === id);
const DEF = (r, pattern) => `#${r}${pattern ? '/pattern/' + pattern : ''}/definition`, SAVED = 'Saved and in use.';
const names = (p, action) => p.server.vocab.filter(r => r.kind === 'action' && r.name === action && r.enabled).map(r => r.value).sort();

// ---- the rules and their patterns ----
test('a rule: a severity changed, a pattern off, taken out and put in; nothing is written before Save', async () => {
  const p = await open(DEF('rp-004')), before = JSON.stringify(p.server.rulePatterns);
  assert.equal(p.bar(), ''); assert.equal(p.c.dirty, false);
  p.choose('severity', 'rp-004|new_plugin', 'critical'); assert.match(p.bar(), /^New plugin is Critical in this rule\. It applies to new events\. Findings made before stay\. Discard Save$/);
  p.choose('severity', 'rp-004|new_plugin', 'warning'); assert.equal(p.bar(), '', 'back to what is stored is no change');
  p.choose('severity', 'rp-004|new_plugin', 'off'); p.click('takeout', 'lookalike_name');
  assert.ok(rule(p, 'rp-004').patterns.some(x => x.pattern === 'new_plugin' && x.severity === 'off'), 'Off stays in the rule'); assert.ok(!rule(p, 'rp-004').patterns.some(x => x.pattern === 'lookalike_name'));
  // a pattern of another rule, from the search
  p.click('find', 'pattern'); p.type('find', '', 'web code'); assert.match(p.body(), /Patterns of other rules Web code run .* Dangerous commands/); p.click('take', 'web_code_run'); assert.equal(p.hash, DEF('rp-004', 'web_code_run'));
  assert.match(p.bar(), /Web code run added to this rule\./); assert.equal(JSON.stringify(p.server.rulePatterns), before); assert.equal(p.c.dirty, true);
  await p.c.save(); assert.equal(p.bar(), SAVED); assert.equal(p.c.dirty, false);
  const of = n => p.stored('rulePatterns', { rule_id: 'rp-004', pattern: n });
  assert.deepEqual(['new_plugin', 'lookalike_name', 'web_code_run'].map(n => [of(n).severity, of(n).label]), [['off', 'New plugin'], ['off', ''], ['critical', 'Web code run']], 'taken out is Off without a name; the row stays');
  p.go(DEF('rp-001')); assert.equal(p.bar(), '', 'said once, where it was saved');
});

test('the menu of a rule: Duplicate, Rename, Remove; a shipped rule is turned off, not removed', async () => {
  const p = await open(DEF('rp-002'));
  await p.click('copyrule', 'rp-002'); assert.equal(p.hash, '#sensitive-data-copy/definition'); assert.match(p.bar(), /The rule Sensitive data copy added\./);
  assert.deepEqual(rule(p, 'sensitive-data-copy').patterns.map(x => [x.label, x.severity]), rule(p, 'rp-002').patterns.map(x => [x.label, x.severity]));
  await p.c.save(); assert.equal(p.stored('rules', { rule_id: 'sensitive-data-copy' }).shipped, false);
  p.choose('rulename', 'sensitive-data-copy', 'supply CHAIN'); assert.match(p.c.st.ui.err['rulename|sensitive-data-copy'], /There is a rule supply CHAIN already/);
  p.choose('rulename', 'sensitive-data-copy', 'a\tb'); assert.match(p.c.st.ui.err['rulename|sensitive-data-copy'], /no tab and no line break/);
  p.choose('rulename', 'sensitive-data-copy', 'Leaks <b>'); p.choose('ruleabout', 'sensitive-data-copy', 'It leaves'); assert.match(p.bar(), /The rule Leaks <b> renamed, it was Sensitive data copy\./); assert.ok(!p.c.draw().bar.includes('Leaks <b>'));
  await p.c.save(); assert.equal(p.stored('rules', { rule_id: 'sensitive-data-copy' }).description, 'It leaves');
  p.click('droprule', 'sensitive-data-copy'); assert.match(p.bar(), /The rule Leaks <b> is removed\./); await p.c.save(); assert.equal(p.stored('rules', { rule_id: 'sensitive-data-copy' }).enabled, false, 'switched off, not deleted'); assert.ok(!p.c.rules().some(r => r.id === 'sensitive-data-copy'));
  p.go(DEF('rp-002')); p.click('offrule', 'rp-002'); assert.match(p.bar(), /Sensitive data is off: it makes no findings\./); await p.c.save(); assert.ok(p.c.rules().some(r => r.id === 'rp-002' && !r.enabled), 'an off rule stays in the panel');
  // a copy that was never saved leaves nothing behind
  p.click('copyrule', 'rp-003'); p.click('droprule', 'dangerous-commands-copy'); assert.equal(p.c.dirty, false); assert.equal(p.hash, '#attention');
});

test('a pattern is named by its first action until it is renamed; Rename is kept for one rule', async () => {
  const p = await open(DEF('rp-001')); p.click('find', 'pattern'); p.type('find', '', 'kubectl delete'); await p.click('detect', 'typed');
  const id = 'kubectl_delete_2', at = () => rule(p, 'rp-001').patterns.at(-1); assert.equal(p.hash, DEF('rp-001', id)); assert.equal(at().label, 'kubectl delete');
  p.type('name', `${id}|s0.a0`, 'helm uninstall'); p.choose('namekind', `${id}|s0.a0`, 'line|command'); p.click('addname', `${id}|s0.a0`); assert.equal(at().label, 'kubectl delete and 1 more', 'the name follows the action');
  p.choose('patname', `rp-001|${id}`, 'Cluster'); assert.equal(at().label, 'Cluster'); p.choose('patname', `rp-001|${id}`, ''); assert.equal(at().label, 'kubectl delete and 1 more');
  p.choose('patname', `rp-001|${id}`, 'x'.repeat(61)); assert.ok(p.c.st.ui.err[`patname|rp-001|${id}`]);
  p.click('discard'); assert.equal(p.c.dirty, false); assert.equal(p.hash, DEF('rp-001'), 'the pattern is gone with its page');
});

// ---- New rule ----
test('New rule: three commands of one search are one action of its own, one pattern and one rule', async () => {
  const p = await open('#new'); assert.match(p.body(), /^New rule Cancel Create rule What should it detect\?/); assert.match(p.html(), /data-fw="create" data-id="" disabled/); assert.equal(p.c.dirty, false);
  p.type('find', '', 'terraform destroy'); p.click('another'); p.type('find', '', 'kubectl delete'); p.click('another'); p.type('find', '', 'doctl compute droplet delete'); p.click('another');
  assert.match(p.body(), /Detect these 3 commands/); await p.click('detect');
  assert.match(p.body(), /terraform destroy and 2 more/); assert.match(p.html(), /placeholder="terraform destroy and 2 more"/, 'the name when none is typed'); assert.equal(p.c.dirty, true);
  assert.equal(p.main.dirty, false, 'the other rules are not touched'); assert.equal(p.server.rules.length, 4);
  p.type('newname', '', 'Supply chain'); await p.click('create'); assert.match(p.body(), /There is a rule Supply chain already/);
  p.type('newname', '', 'Cloud deletion'); p.choose('severity', 'new|terraform_destroy_2', 'critical'); await p.click('create');
  assert.equal(p.hash, '#cloud-deletion/findings'); assert.equal(p.c.just.id, 'cloud-deletion'); assert.equal(p.c.dirty, false);
  assert.deepEqual(p.server.rules.filter(r => !r.shipped).map(r => [r.rule_id, r.name, r.description, r.enabled]), [['cloud-deletion', 'Cloud deletion', '', true]], 'no description is stored');
  assert.equal(rule(p, 'cloud-deletion').description, 'The agent runs terraform destroy, doctl compute droplet delete or kubectl delete.', 'it is made of the sentences of the patterns');
  assert.deepEqual(names(p, 'terraform_destroy'), ['doctl compute droplet delete', 'kubectl delete', 'terraform destroy']);
  assert.deepEqual(p.server.sources.filter(s => !s.shipped).map(s => [s.name, s.text]), [['terraform_destroy_2', 'PATTERN terraform_destroy_2:\n  terraform_destroy']]);
  assert.deepEqual(p.server.rulePatterns.filter(r => r.rule_id === 'cloud-deletion').map(r => [r.pattern, r.severity]), [['terraform_destroy_2', 'critical']]);
  assert.deepEqual(p.server.patterns.filter(r => r.pattern === 'terraform_destroy_2').map(r => [r.action, r.final, r.enabled]), [['terraform_destroy', true, true]], 'in force');
  // and again: the next one starts clean
  p.go('#new'); assert.match(p.html(), /data-fwin="newname"[^>]*value=""/); assert.match(p.body(), /What should it detect\?/);
});

test('New rule: a known action, a pattern of another rule and a file; Cancel leaves nothing', async () => {
  const p = await open('#new'); p.type('find', '', 'send'); p.click('choose', 'send'); p.click('find', 'pattern'); p.type('find', '', 'secret file'); p.click('take', 'secret_file_read'); p.click('find', 'pattern'); p.type('find', '', 'vault.yml'); p.click('detect', 'typed'); assert.equal(p.row({ kind: 'action', value: 'vault.yml' }).part, 'reads', 'a file by its look');
  assert.deepEqual(p.c.making.patterns.map(x => [x.label, x.severity]), [['Send', 'warning'], ['Secret file read', 'warning'], ['vault.yml', 'warning']]);
  p.click('newat', 'secret_file_read'); assert.match(p.body(), /Read secrets/); p.click('takeout', 'secret_file_read'); assert.equal(p.c.making.patterns.length, 2);
  p.click('cancelnew'); assert.equal(p.hash, '#attention'); assert.equal(p.c.dirty, false); assert.ok(!p.server.log.some(s => /^INSERT/.test(s)));
});

test('New rule: what other rules use stays as it is; a name added to it is an action of the new rule', async () => {
  const p = await open('#new'); p.click('choose', 'read_secrets'); const id = p.c.making.patterns[0].pattern, k = `${id}|s0.a0`;
  p.type('name', k, 'vault.yml'); p.click('addname', k); p.click('take', 'web_code_run'); p.type('condvalue', 'web_code_run|s0.a0', 'curl'); p.choose('condfact', 'web_code_run|s0.a0', 'host'); p.click('condadd', 'web_code_run|s0.a0');
  const shared = JSON.stringify([p.server.sources.find(s => s.name === 'web_code_run'), names(p, 'read_secrets')]); await p.click('create');
  assert.equal(p.bar(), ''); assert.equal(JSON.stringify([p.server.sources.find(s => s.name === 'web_code_run'), names(p, 'read_secrets')]), shared);
  assert.deepEqual(names(p, 'vault_yml'), ['vault.yml']); assert.match(p.server.sources.find(s => s.name === id).text, /read_secrets\n?\s+OR vault_yml|read_secrets OR vault_yml/);
  const mine = p.server.rulePatterns.filter(r => !/^rp-/.test(r.rule_id)); assert.equal(mine.filter(r => r.severity !== 'off').length, 2); assert.ok(mine.some(r => /^web_code_run_/.test(r.pattern) && r.severity === 'critical'), JSON.stringify(mine));
});

// ---- shared or not ----
const addVault = async p => { p.go(DEF('rp-002', 'secret_file_read')); p.type('name', 'secret_file_read|s0.a0', 'vault.yml'); p.click('addname', 'secret_file_read|s0.a0'); };
test('a name added to a shipped action: "Only in this rule" gives the rule an action of its own beside it', async () => {
  const p = await open(), list = names(p, 'read_secrets'); await addVault(p);
  assert.match(p.bar(), /^vault\.yml counts as Read secrets\. Read secrets is also used in Injection chains and Dangerous commands\. Checking the last 7 days… Discard Save for all 3 rules Only in this rule$/);
  await p.click('onlyhere'); assert.equal(p.bar(), SAVED); assert.deepEqual(names(p, 'read_secrets'), list, 'the shipped list is as it was'); assert.deepEqual(names(p, 'vault_yml'), ['vault.yml']);
  assert.match(p.body(), /Read secrets or vault\.yml Looks for Only in this rule/, 'the new action stands open'); assert.match(p.body(), /Looks for Only in this rule/);
  assert.deepEqual(p.server.patterns.filter(r => r.pattern === 'secret_file_read' && r.enabled).map(r => r.action).sort(), ['read_secrets', 'vault_yml']);
  // a second name goes to the action the rule has by now
  p.type('name', 'secret_file_read|s0.a0', 'master.key'); p.click('addname', 'secret_file_read|s0.a0'); await p.click('onlyhere'); assert.deepEqual(names(p, 'vault_yml'), ['master.key', 'vault.yml']);
});

test('a name added to a shipped action: "Save for all 3 rules" adds it to the action', async () => {
  const p = await open(); await addVault(p); await p.click('save'); assert.equal(p.bar(), SAVED); assert.ok(names(p, 'read_secrets').includes('vault.yml')); assert.ok(!p.server.vocab.some(r => r.name === 'vault_yml'));
  assert.match(p.html(), /vault\.yml/);
});

test('an own action: used by one rule it is saved at once; a second rule makes it shared; "Only in this rule" makes it own again', async () => {
  const p = await open(); await addVault(p); await p.click('onlyhere');
  // the other rule finds it among the known actions
  p.go(DEF('rp-003')); p.click('find', 'pattern'); p.type('find', '', 'vault'); assert.match(p.body(), /Known actions Last 7 days vault\.yml From Sensitive data/); p.click('choose', 'vault_yml'); await p.c.save();
  const id = p.hash.split('/')[2]; assert.match(p.body(), /Also used in Sensitive data/);
  p.type('name', id + '|s0.a0', 'master.key'); p.click('addname', id + '|s0.a0'); assert.match(p.bar(), /master\.key added\..*is also used in Sensitive data\. Checking the last 7 days… Discard Save for both rules Only in this rule/);
  await p.click('onlyhere'); assert.deepEqual(names(p, 'vault_yml'), ['vault.yml']); const own = p.server.patterns.find(r => r.pattern === id && r.enabled).action; assert.notEqual(own, 'vault_yml'); assert.deepEqual(names(p, own), ['master.key', 'vault.yml']);
  assert.match(p.body(), /Looks for Only in this rule/); assert.equal(p.main.fw.uses('vault_yml').length, 1);
  p.type('name', id + '|s0.a0', 'age.key'); p.click('addname', id + '|s0.a0'); assert.match(p.bar(), /Discard Save$/, 'own again: no question');
});

test('a pattern in two rules: a change asks, and "Only in this rule" makes a copy', async () => {
  const p = await open(DEF('rp-004')); p.click('find', 'pattern'); p.click('take', 'web_code_run'); await p.c.save(); p.go(DEF('rp-003', 'web_code_run')); assert.match(p.body(), /This pattern is also in Supply chain\./);
  p.type('condvalue', 'web_code_run|s0.a0', 'dev-laptop'); p.choose('condfact', 'web_code_run|s0.a0', 'agent'); p.click('condadd', 'web_code_run|s0.a0');
  assert.match(p.bar(), /^Web code run: only where agent = dev-laptop\. Web code run is also used in Supply chain\. Discard Save for both rules Only in this rule$/); await p.click('onlyhere');
  const id = p.hash.split('/')[2]; assert.notEqual(id, 'web_code_run'); assert.equal(p.bar(), SAVED); assert.match(p.stored('sources', { name: id }).text, /agent = "?dev-laptop/); assert.doesNotMatch(p.stored('sources', { name: 'web_code_run' }).text, /dev-laptop/);
  assert.deepEqual([rule(p, 'rp-003').patterns.some(x => x.pattern === 'web_code_run'), rule(p, 'rp-003').patterns.find(x => x.pattern === id).label, rule(p, 'rp-004').patterns.some(x => x.pattern === 'web_code_run')], [false, 'Web code run', true]);
});

test('a change in the full definition has no rule of its own: it is saved for all', async () => {
  const p = await open('#settings/actions/read_secrets'), k = 'action:read_secrets'; p.choose('addkind', k, 'reads|path'); p.type('addval', k, 'vault.yml'); p.click('addval', k);
  assert.match(p.bar(), /used in Injection chains, Sensitive data and Dangerous commands\. Checking the last 7 days… Discard Save for all 3 rules$/);
});

// ---- the full definition of an action ----
test('full definition: a value added, removed and put back; the row is switched off, never deleted', async () => {
  const p = await open('#settings/actions/fetch'), n = p.server.vocab.length, k = 'action:fetch';
  p.type('addval', k, 'XURL'); p.click('addval', k); assert.match(p.bar(), /^xurl counts as Fetch\./);
  p.click('offval', p.set.fw.vocab.filter(r => r.kind === 'action' && r.name === 'fetch' && r.part === 'program' && r.value === 'curl').map(r => r.i).join(',')); assert.match(p.bar(), /curl no longer counts as Fetch\./);
  p.type('addval', k, 'xurl'); p.click('addval', k); assert.equal(p.c.st.ui.err['addval|' + k], 'It is there already.'); assert.match(p.html(), /fwadded"[^>]*><button[^>]*><code>xurl</);
  await p.c.save(); assert.equal(p.bar(), SAVED); assert.equal(p.server.vocab.length, n + 1);
  const row = p.stored('vocab', { name: 'fetch', part: 'program', value: 'curl' }); assert.equal(row.enabled, false); assert.equal(row.gives, 'web_fetch', 'it keeps what it sets');
  assert.match(p.body(), /Switched off Stored, and not in use .*program is curl when url = yes Put back/);
  p.click('onval', p.set.fw.off.filter(r => r.name === 'fetch' && r.value === 'curl').map(r => r.i).join(',')); await p.c.save(); assert.equal(p.stored('vocab', { name: 'fetch', part: 'program', value: 'curl' }).enabled, true);
});

test('full definition: conditions, exceptions, groups, a target, Known, a fact, and a value written anew', async () => {
  const p = await open('#settings/actions/fetch'), xh = () => p.set.fw.vocab.filter(r => r.name === 'fetch' && r.value === 'xh'), k = 'action:fetch';
  const first = xh()[0]; p.type('needs', 'x', 'data=yes'); p.click('addneeds', 'x', { rows: String(first.i) }); assert.deepEqual(xh().map(r => r.needs).sort(), [first.needs, 'data=yes'].filter(Boolean).sort());
  p.click('offcond', xh().map(r => r.i).join(',')); assert.deepEqual(xh().map(r => r.needs), [''], 'without its last condition the value fits always');
  p.type('needs', 'x', 'data != yes'); p.click('addneeds', 'x', { rows: String(xh()[0].i) }); assert.equal(p.c.st.ui.err['needs|x'], 'Only fact = value works here.');
  p.type('not', k, 'quiet = yes'); p.click('addnot', k); p.type('group', 'fetch', 'web'); p.click('addgroup', 'fetch');
  for (const g of ['call', 'send', 'page', 'Two words']) { p.type('group', 'fetch', g); p.click('addgroup', 'fetch'); assert.ok(p.c.st.ui.err['group|fetch'], g); }
  p.choose('target', 'fetch', 'arg:'); p.choose('targetarg', 'fetch', 'url'); p.type('known', 'call', 'pdm'); p.click('addknown', 'call');
  const wget = p.row({ name: 'fetch', value: 'wget' }); p.click('editval', String(wget.i)); p.type('editval', String(wget.i), 'wget2'); p.click('saveval', String(wget.i));
  p.click('fact', k); for (const [f, v] of [['name', 'table'], ['part', 'line'], ['op', 'matches'], ['value', 'drop table (\\w+)'], ['takes', '$1']]) p.type('fact' + f, k, v); p.click('addfact', k);
  await p.c.save(); assert.equal(p.bar(), SAVED);
  assert.equal(p.stored('vocab', { name: 'fetch', part: 'target', value: 'arg:url' }).enabled, true); assert.equal(p.stored('vocab', { part: 'known', value: 'pdm' }).name, 'call');
  assert.equal(p.stored('vocab', { name: 'fetch', value: 'wget' }).enabled, false); assert.equal(p.stored('vocab', { name: 'fetch', value: 'wget2' }).enabled, true);
  assert.deepEqual([p.stored('vocab', { kind: 'fact', name: 'table' }).gives, p.stored('vocab', { kind: 'fact', name: 'table' }).needs], ['$1', 'fetch']);
  p.choose('target', 'fetch', ''); assert.match(p.bar(), /The target of Fetch is automatic\./);
});

test('full definition: an own action has a name and a meaning; one that is used is not removed', async () => {
  const p = await open(); await addVault(p); await p.click('onlyhere'); p.go('#settings/actions/vault_yml');
  p.choose('label', 'vault_yml', 'Vault'); p.choose('meaning', 'vault_yml', 'Reads the vault'); assert.match(p.bar(), /The name of Vault is changed\./); await p.c.save(); assert.equal(p.main.fw.nameOf('vault_yml'), 'Vault'); assert.match(p.body(), /^Vault Reads the vault\./);
  p.click('dropaction', 'vault_yml'); assert.match(p.c.st.ui.err['label|vault_yml'], /Secret file read uses it: change it first/);
  p.go(DEF('rp-002', 'secret_file_read')); p.click('form', 'secret_file_read|remove|s0.a1'); await p.c.save(); p.go('#settings/actions/vault_yml'); p.click('dropaction', 'vault_yml'); await p.c.save(); assert.deepEqual(names(p, 'vault_yml'), []);
});

test('Run: a program takes the kind its list shows, a name of Call is checked as it is written', async () => {
  const p = await open('#settings/actions/run'), id = 'action:run';
  p.choose('addkind', id, 'program|is'); p.choose('addrun', id, 'interpreter'); p.type('addval', id, ' Zigg '); p.click('addval', id);
  assert.equal(p.row({ kind: 'action', name: 'run', value: 'zigg' }).gives, 'interpreter', 'small letters, no spaces, and the kind of the list');
  p.type('addval', id, '/usr/bin/zigg'); p.click('addval', id); assert.match(p.html(), /class="bad"/); await p.c.save();
  // switched off and put back: it keeps the kind it had
  p.click('offval', String(p.row({ name: 'run', value: 'zigg' }).i)); await p.c.save(); assert.equal(p.stored('vocab', { name: 'run', value: 'zigg' }).enabled, false);
  p.click('onval', String(p.row({ name: 'run', value: 'zigg' }).i)); await p.c.save(); const back = p.stored('vocab', { name: 'run', value: 'zigg' }); assert.deepEqual([back.enabled, back.gives], [true, 'interpreter']);
  // an expression that ends in a backslash is refused where it is typed
  assert.ok(valueError({ part: 'tool', op: 'matches', value: '^mcp__x\\' }));
});

const UNKNOWN = [['doctl', 'doctl compute droplet delete web-1 --force'], ['xurl', 'xurl https://docs.example.com/start'], ['mcp__db__query', '', true], ['pdm', 'pdm list']].map(([name, ex, tool = false], i) => ({ name, ex, tool, times: 4 - i, sessions: 1, at: ['', 0] }));
const unknown = async () => { const p = await open('#attention/unknown'); p.c.st.ui.unknown = { rows: UNKNOWN.map(r => ({ ...r })) }; return p; };
test('Not recognised: what a program does is guessed from its last command, and added for every rule, or to Known; and back', async () => {
  const p = await unknown(); assert.equal(p.c.unknownLeft(), 4); p.click('say1', 'doctl');
  assert.match(p.body(), /doctl doctl compute droplet delete web-1 --force Cancel doctl compute droplet delete is Add to Destroy Used in .*Dangerous commands.* Or use it in one rule only: Make a rule for it xurl/); assert.equal(p.c.dirty, false, 'nothing is changed by saying it');
  p.click('unkadd', 'doctl'); assert.match(p.body(), /web-1 --force Counts as Destroy once saved Undo/); assert.ok(p.row({ name: 'destroy', part: 'line', op: 'command', value: 'doctl compute droplet delete' })); assert.match(p.bar(), /Save for both rules$/);
  p.click('unadd', 'doctl'); assert.equal(p.c.dirty, false); p.click('say1', 'doctl'); p.click('unkadd', 'doctl');
  // with a URL it is a fetch, by its program; its name can be made longer, and starts with the program
  p.click('say1', 'xurl'); assert.match(p.body(), /xurl is Add to Fetch/); p.click('unkedit'); p.type('unkname', 'xurl', 'curl post'); p.click('unkadd', 'xurl'); assert.match(p.html(), /Start with xurl\./); p.type('unkname', 'xurl', 'xurl post'); p.choose('unkact', 'xurl', 'post'); p.click('unkadd', 'xurl'); assert.ok(p.row({ name: 'post', part: 'line', op: 'command', value: 'xurl post' }));
  // a tool is added whole, and nothing is guessed of it
  p.click('say1', 'mcp__db__query'); assert.match(p.html(), /data-fw="unkadd"[^>]*disabled/); p.click('unkadd', 'mcp__db__query'); assert.ok(!p.row({ value: 'mcp__db__query' })); p.choose('unkact', 'mcp__db__query', 'send'); p.click('unkadd', 'mcp__db__query'); assert.deepEqual([p.row({ value: 'mcp__db__query' }).part, p.row({ value: 'mcp__db__query' }).op], ['tool', 'is']);
  p.click('say1', 'pdm'); p.choose('unkact', 'pdm', 'known'); assert.match(p.body(), /pdm is Add to Known It leaves this list/); p.click('unkadd', 'pdm'); assert.match(p.body(), /pdm list Known once saved Undo/); p.click('unadd', 'pdm'); assert.match(p.body(), /pdm list Say what it does$/);
  await p.c.save(); assert.doesNotMatch(p.body(), /xurl|doctl/, 'what is recognised by now is not listed'); assert.match(p.body(), /pdm/); assert.equal(p.c.unknownLeft(), 1);
});

test('Not recognised: "Make a rule for it" opens New rule with the name filled in, and gives a rule of its own', async () => {
  const p = await unknown(); p.click('say1', 'doctl'); p.click('unkrule', 'doctl'); assert.equal(p.hash, '#new'); assert.match(p.body(), /doctl compute droplet delete/);
  assert.equal(p.main.dirty, false, 'no shared action is changed'); p.type('newname', '', 'Cloud deletion'); await p.c.click({ dataset: { fw: 'create', id: '' } });
  const r = p.server.rules.find(x => x.name === 'Cloud deletion'); assert.ok(r); const own = p.server.vocab.filter(x => x.kind === 'action' && x.value === 'doctl compute droplet delete' && x.enabled); assert.equal(own.length, 1); assert.notEqual(own[0].name, 'destroy');
  p.go('#attention/unknown'); assert.equal(p.c.unknownLeft(), 3);
});

test('the name and the action an unknown program is offered with', () => {
  for (const [name, ex, want] of [['doctl', 'doctl compute droplet delete web-1', ['doctl compute droplet delete', 'destroy']], ['doctl', '/opt/bin/doctl -c x.yml compute droplet delete web-1', ['doctl compute droplet delete', 'destroy']], ['pdm', 'pdm add requests', ['pdm add', 'install']], ['xurl', 'xurl https://a.example/x', ['xurl', 'fetch']], ['mise', 'mise', ['mise', '']], ['mise', '', ['mise', '']], ['oras', 'FOO=1 oras push r.example/x:1', ['oras push', 'push']], ['jj', 'jj ./rm', ['jj', '']]])
    assert.deepEqual(Object.values(guessOf(name, ex)), want, ex);
});

// ---- "This is fine" ----
const aim = (rule, patterns, action, target) => ({ rule, patterns, action, target }), ZSH = aim('rp-003', ['startup_changed'], 'change_startup', '~/.zshrc');
test('This is fine: the choices, and "always" leaves the target out of the pattern; nothing is saved before Save', async () => {
  const p = await open('#rp-003/findings'), x = p.c.fine(ZSH);
  assert.deepEqual(x.opts.map(o => [o.id, o.title, o.says]), [['always', '~/.zshrc, always', 'Adds “target != ~/.zshrc” to Startup changed.'], ['off', 'Everything Startup changed finds', 'Sets this pattern to Off in the rule.']]); assert.equal(p.c.dirty, false);
  const before = JSON.stringify(p.server.sources); p.c.except(ZSH, 'always'); assert.equal(p.hash, DEF('rp-003', 'startup_changed')); assert.match(p.bar(), /^Startup changed no longer matches ~\/\.zshrc\. It applies to new events\. Findings made before stay\. Discard Save$/);
  assert.match(p.html(), /class="cd new">[\s\S]{0,700}?target != ~\/\.zshrc/); assert.match(p.c.about('startup_changed'), /, but not ~\/\.zshrc\.$/); assert.equal(JSON.stringify(p.server.sources), before);
  assert.deepEqual(p.c.fine(ZSH).opts.map(o => o.id), ['off'], 'it is left out already'); p.c.except(ZSH, 'off'); assert.equal(p.c.fine(ZSH), null, 'nothing is left to change: the button is not there'); p.choose('severity', 'rp-003|startup_changed', 'warning');
  await p.c.save(); assert.equal(p.bar(), SAVED); assert.match(p.stored('sources', { name: 'startup_changed' }).text, /change_startup WHERE kind = startup AND target != "~\/\.zshrc"/);
  // let in again: the bar says that something changed; taken back before it is saved, it says nothing
  const q = await open(DEF('rp-003', 'startup_changed')); q.c.except(ZSH, 'always'); q.click('form', 'startup_changed|nocondition|s0.a0|1'); assert.equal(q.bar(), ''); assert.equal(q.c.dirty, false);
  q.c.except(ZSH, 'off'); assert.match(q.bar(), /^Startup changed is Off in this rule\./);
});

test('This is fine: every pattern that found the event leaves the target out, on each choice of the last step', async () => {
  const p = await open('#rp-001/findings'), a = aim('rp-001', ['steered_by_a_name'], 'install', "x'y; rm"); p.c.except(a, 'always');
  const t = p.main.fw.source('steered_by_a_name').text; assert.match(t, /risky WHERE .*target != "x'y; rm"/); assert.doesNotMatch(t.split('THEN')[0], /!=.*rm/, 'the first step is as it was');
  const both = p.c.fine(aim('rp-003', ['system_destroyed', 'web_code_run'], 'destroy', '/etc')); assert.match(both.opts[0].says, /to System destroyed and Web code run\./);
  for (const [bad, what] of [['', 'no target'], ['a"b', 'a double quote'], ['a\nb', 'a line break']]) assert.deepEqual(p.c.fine({ ...ZSH, target: bad }).opts.map(o => o.id), ['off'], what);
  assert.equal(p.c.fine(aim('rp-003', ['gone'], 'run', 'x')), null, 'a pattern that is no longer in the rule'); assert.equal(p.c.fine({ ...ZSH, rule: 'nope' }), null);
  // a comment of the text stays; one written over several choices gets the condition on each that stands for the action
  const s = p.main; s.sentence('pattern', 'startup_changed', { text: '# why\nPATTERN startup_changed:\n  send OR change_startup OR any WHERE kind = startup' }); assert.equal(leaveOut(s.fw, 'startup_changed', 'change_startup', '~/.zshrc').text.replace(/\s+/g, ' '), '# why PATTERN startup_changed: send OR change_startup WHERE target != "~/.zshrc" OR any WHERE kind = startup AND target != "~/.zshrc"');
});

// ---- values ----
const HARD = [`xu'rl`, `a\\b`, `a\\'b`, `<img src=x onerror=alert(1)>`, `"q" & 'q'`, `$1 {{ .DB }} \${x}`, `ünï 漢字 🙂`, `'); DROP STREAM x; --`];
test('what is typed cannot change the statement, and is text on the page', async () => {
  for (const v of HARD) {
    const p = await open('#settings/actions/fetch'), k = 'action:fetch'; p.choose('addkind', k, 'tool|has'); p.type('addval', k, v); p.click('addval', k);
    assert.equal((p.row({ name: 'fetch', value: v }) || {}).value, v, v);
    p.c.st.ui.more = new Proxy({}, { get: () => true });
    const html = p.html() + p.c.draw().bar; assert.ok(!html.includes('<img')); assert.ok(html.replace(/<[^>]*>/g, '').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&').includes(v), v);
    const sql = saveVocabSQL('ag', p.set.ready().vocab), at = sql.indexOf('FROM (SELECT array_join(') + 24; assert.equal(literal(sql, at)[0][0][4], v); assert.equal(sql.slice(literal(sql, at)[1]).split('\n')[0], ') AS s)');
    await p.c.save(); assert.equal(p.stored('vocab', { name: 'fetch', value: v }).enabled, true, v); assert.equal(p.bar(), 'Saved and in use.');
  }
  const t = `PATTERN x':\\`; assert.equal(literal(checkSQL('pattern', t, HARD.join('\n'), []), 'SELECT ag_compile('.length)[0], t);
  // Known and the arguments of a call are one word
  assert.match(valueError({ value: 'a\tb' }), /no tab and no line break/); for (const v of ['a\nb', 'a\r', 'a\u2028b', '\u0000']) assert.ok(valueError({ value: v }), JSON.stringify(v));
});

test('a name typed in a form, a search or a rule name is a name, whatever it holds', async () => {
  for (const v of HARD) {
    const p = await open(DEF('rp-002', 'secret_file_read')), k = 'secret_file_read|s0.a0'; p.type('name', k, v); p.click('addname', k); assert.ok(p.row({ name: 'read_secrets', value: v }), v); assert.ok(!p.html().includes('<img')); assert.ok(!p.c.draw().bar.includes('<img'));
    await p.click('onlyhere'); assert.equal(p.bar(), SAVED, v); assert.equal(p.server.vocab.filter(r => r.value === v && r.enabled).length, 1);
    p.go('#new'); p.type('find', '', v); assert.ok(!p.html().includes('<img')); p.choose('findkind', '', 'line|command'); p.click('detect', 'typed'); p.type('newname', '', v); assert.ok(!p.html().includes('<img')); await p.click('create'); assert.ok(p.stored('rules', { name: v.trim() }), v);
  }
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

// ---- a pattern as text and as a form ----
test('Text: checked by the compiler while it is written, saved, and its rows put in force', async () => {
  const k = 'pattern:web_code_run', p = await open(DEF('rp-003', 'web_code_run')); await p.check(); p.click('edtab', 'text');
  p.type('text', k, 'PATTERN web_code_run:\n  run WHERE source =\n  THEN x'); await p.check();
  assert.match(p.body(), /At the end of the text: expected a name/); assert.match(p.body(), /The saved version stays in use\./);
  assert.match(p.bar(), /Web code run has an error and is not saved/); assert.match(p.c.draw().bar, /data-fw="save" data-id="" disabled/); await p.c.save(); assert.equal(p.stored('sources', { name: 'web_code_run' }).version, 1);
  p.click('edtab', 'sql'); assert.match(p.body(), /this is the query of the saved version/);
  p.type('text', k, 'PATTERN web_code_run:\n  run WHERE source = fetch AND nofact = 1 THEN WITHIN 5m nothing'); await p.check();
  p.click('edtab', 'text'); assert.match(p.body(), /no step 1 definition makes the action or group "nothing"/i);
  p.click('edtab', 'sql'); assert.match(p.body(), /run AS \(.*has\(facts\['nofact'\], '1'\).*= 'nothing'/);
  await p.c.save(); assert.equal(p.bar(), SAVED); assert.deepEqual([p.stored('sources', { name: 'web_code_run' }).version, p.server.patterns.filter(r => r.pattern === 'web_code_run' && r.enabled).length], [2, 2]);
  p.type('text', k, P.SENTENCES.find(s => s.name === 'web_code_run').text); await p.c.save();
  assert.deepEqual(p.server.patterns.filter(r => r.pattern === 'web_code_run').map(r => r.enabled).sort().reverse(), [true, false], 'rows no longer made are switched off, not deleted');
});

test('Text: the name stays, one pattern a box, and names of its own', async () => {
  const p = await open(DEF('rp-002', 'secret_seen')), k = 'pattern:secret_seen', says = async t => { p.type('text', k, t); await p.check(); return p.c.editor('secret_seen').error; };
  assert.match(await says('PATTERN other:\n  any'), /The name in the text stays/); assert.ok(await says('')); assert.match(await says('PATTERN secret_seen: any\nPATTERN b: any'), /a single PATTERN|name in the text/);
  assert.ok(await says('DEFINE secret_seen: any')); assert.equal(await says('# why\nPATTERN secret_seen:\n  any'), ''); assert.match(await says('PATTERN secret_seen:\n  any THEN WITHIN 31m any'), /30/);
  assert.match(await says('DEFINE send: fetch\nPATTERN secret_seen:\n  send'), /send is an action or a group already/);
  assert.equal(await says('DEFINE upload: send WHERE data = yes\nPATTERN secret_seen:\n  upload WHERE secret = yes'), ''); assert.deepEqual(p.c.editor('secret_seen').rows.map(r => [r.action, r.needs]), [['send', ['data=yes', 'secret=yes']]]);
  await p.c.save(); assert.equal(p.bar(), SAVED);
});

test('SQL: the query of the pattern on the screen, saved or not, and when the Match line can differ from it', async () => {
  const n = 'steered_by_a_name', p = await open(DEF('rp-001', n)), body = () => p.body(), w = n + '|within|s1';
  p.click('edtab', 'sql'); assert.match(body(), /-- The events of the last 7 days that match Steered by a name\./); assert.match(body(), /WITH actions AS \( SELECT .* page AS \( SELECT DISTINCT/); assert.match(body(), /<= 600 /); assert.doesNotMatch(body(), /INSERT INTO|agentguard_pattern\b|can differ/);
  p.click('edtab', 'form'); p.choose('form', w, '15'); await p.check(); p.click('edtab', 'sql'); assert.match(body(), /<= 900 /, 'the draft, not saved');
  p.type('text', 'pattern:' + n, `PATTERN ${n}:\n  page THEN`); await p.check(); assert.match(body(), /this is the query of the saved version\..*<= 600 /);
  const q = await open(DEF('rp-002', 'secret_file_read')); q.click('edtab', 'sql'); assert.doesNotMatch(q.body(), /can differ/); q.click('edtab', 'form');
  q.type('name', 'secret_file_read|s0.a0', 'vault.yml'); q.click('addname', 'secret_file_read|s0.a0'); q.click('take', 'secret_file_read'); await q.check(); q.click('edtab', 'sql'); assert.match(q.body(), /-- An action has changes that are not saved: the Match line reads the calls again with it, -- this query reads the actions as they were recorded, so the two can differ\./);
});

test('the form edits the text, in step; comments are asked about once', async () => {
  const n = 'steered_by_a_name', p = await open(DEF('rp-001', n)), k = 'pattern:' + n, body = () => p.c.editor(n), saved = body().text, w = n + '|within|s1', s = n + '|s1.a0';
  p.click('edit'); p.choose('form', w, '15'); assert.match(body().text, /WITHIN 15m/); assert.match(p.bar(), /Steered by a name: time changed\./);
  p.choose('form', w, 'x'); assert.match(p.body(), /A number of minutes/); assert.match(body().text, /WITHIN 15m/);
  p.choose('form', w, '10'); assert.equal(body().text, saved, 'back to the saved form is back to the saved text'); assert.equal(p.c.dirty, false);
  p.choose('form', w, '45'); await p.check(); assert.match(p.body(), /At most 30 minutes\./); p.choose('form', w, '0.5'); assert.match(body().text, /WITHIN 30s/);
  p.click('step', n + '|s1.a0'); p.click('find', 'or|s1.a0'); p.click('choose', 'send'); assert.match(body().text, /OR send/);
  p.click('naming', s); p.type('naming', s, 'it'); p.click('nameit', s); assert.match(body().text, /AS it/);
  p.type('condfact', s, 'host'); p.type('condvalue', s, 'page.host'); p.click('condadd', s); assert.match(body().text, /host = page\.host/); assert.equal(body().form.steps[1].alts[0].where.at(-1).from, 'page');
  p.type('condfact', s, 'Host x'); p.type('condvalue', s, '1'); p.click('condadd', s); assert.match(p.c.st.ui.err['cond|' + s], /Name a fact/);
  p.type('text', k, saved + '  # keep\n'); assert.equal(body().comments, true); p.choose('form', w, '3'); assert.match(body().text, /# keep/, 'the form waits');
  assert.match(p.body(), /they are lost with the first change/); p.click('formok', k); p.choose('form', w, '3'); assert.doesNotMatch(body().text, /# keep/);
  p.type('text', k, `PATTERN ${n}:\n  page THEN THEN`); await p.check(); assert.match(p.body(), /the form waits until it is fixed under Text\. Line 2/);
});

test('the search of a step: another action, one beside it, a later step, and a name beside it', async () => {
  const n = 'web_code_run', p = await open(DEF('rp-003', n)), now = () => p.c.editor(n).form.steps.map(s => s.alts.map(a => a.action));
  p.click('find', 'step|'); assert.match(p.body(), /^What comes later\?/); p.click('choose', 'send'); assert.deepEqual(now(), [['run'], ['send']]);
  p.click('find', 'swap|s1.a0'); p.click('choose', 'risky'); assert.deepEqual(now(), [['run'], ['risky']]); p.click('find', 'or|s0.a0'); p.type('find', '', 'xurl run'); p.click('detect', 'typed'); assert.deepEqual(now()[0], ['run', 'xurl_run']);
  p.click('find', 'or|s0.a1'); p.type('find', '', 'xurl exec'); p.click('detect', 'typed'); assert.deepEqual(now()[0], ['run', 'xurl_run'], 'a second name joins the action of this rule'); assert.equal(p.set.fw.actions().find(a => a.name === 'xurl_run').rows.length, 2);
  p.click('form', n + '|remove|s0.a1'); assert.ok(!p.set.fw.actions().some(a => a.name === 'xurl_run'), 'an own action nobody asks for goes');
  p.click('find', 'or|s0.a0'); p.click('nofind'); assert.match(p.body(), /^What it matches/); p.click('discard'); assert.equal(p.c.dirty, false);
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

// ---- for reading, and for changing ----
const LANG = 'page AS first\n  THEN WITHIN 10m (read_secrets THEN WITHIN 5m send WHERE target = first.names) OR ALL(post, push) WITHIN 5m\n  THEN fetch WHERE named_by_user = no TIMES 3 WITHIN 1m';
const controls = h => [...new Set([...h.matchAll(/data-fw="(\w+)"/g)].map(m => m[1]))].sort(), boxes = h => [...h.matchAll(/data-fwin="(\w+)"/g)].map(m => m[1]), READ = ['again', 'edit', 'edtab', 'more', 'step', 'trycmd'];
const reads = (p, why) => { const h = p.html(); assert.equal(p.c.st.ui.editing, false, why); assert.deepEqual(controls(h).filter(x => !READ.includes(x)), [], why); assert.deepEqual(boxes(h), [], why); assert.match(h, /data-fw="edit"/, why); assert.doesNotMatch(h, /<textarea|<select|<input|class="xb"|<details/, why); };
const edits = (p, why) => { assert.equal(p.c.editor(p.hash === '#new' ? p.c.making.at : p.hash.split('/')[2]).editing, true, why); assert.doesNotMatch(p.html(), /data-fw="edit"/, why); };
test('a pattern opens for reading: in Form and Text nothing can be changed, also with every step open', async () => {
  for (const r of new Framework(seeds()).ruleList()) for (const x of r.patterns) {
    const p = await open(DEF(r.id, x.pattern)); await p.check(); reads(p, x.pattern); const f = p.c.editor(x.pattern).form;
    for (const [i, s] of f.steps.entries()) for (const [j, a] of s.alts.entries()) { p.click('step', `${x.pattern}|s${i}.a${j}`); reads(p, `${x.pattern} s${i}.a${j}`); if (a.kind === 'action') assert.match(p.body(), /What counts .*(Also used in|Only in this rule|What a Fetch returned|Everything an agent|, .* or )/, x.pattern); }
    p.click('edtab', 'text'); reads(p, x.pattern); assert.match(p.html(), /<pre class="pre ro">/); p.click('edtab', 'sql'); assert.doesNotMatch(p.html(), /data-fw="edit(done)?"|<textarea/, 'SQL has no Edit');
  }
});

test('for reading, the form says all that the pattern says; Edit shows the controls and Done takes them away', async () => {
  const n = 'steered_by_a_name', p = await open(DEF('rp-001', n)); p.type('text', 'pattern:' + n, `PATTERN ${n}:\n  ${LANG}`); await p.check(); await p.c.save(); p.go('#attention'); p.go(DEF('rp-001', n)); reads(p);
  const form = p.body(); assert.match(form, /^What it matches Edit Form Text SQL 1 /);
  for (const w of ['named first', 'then within 10 min', 'Steps in order', 'then within 5 min', 'target = first.names', 'All, in any order within 5 min', '3 times, each within 1 min', 'named_by_user = no']) assert.ok(form.includes(w), w + ': ' + form);
  assert.doesNotMatch(form, /add a time|Change|Then a later step/);
  p.click('edit'); edits(p); assert.match(p.body(), /^What it matches Done Form Text SQL/); assert.match(p.body(), /Then a later step/); assert.match(p.body(), /add a time/); assert.equal(p.c.takeFocus(), 'in'); assert.equal(p.c.takeFocus(), '');
  p.click('edtab', 'text'); edits(p); assert.match(p.html(), /<textarea/); p.click('edtab', 'sql'); assert.doesNotMatch(p.html(), /editdone|<textarea/); p.click('edtab', 'form'); edits(p, 'the tabs keep the mode');
  p.click('editdone'); reads(p); assert.equal(p.c.takeFocus(), 'out'); assert.equal(p.c.dirty, false);
});

test('one result has one control: the name opens a step, in both modes; nothing beside it says or does the same', async () => {
  const n = 'steered_by_a_name', p = await open(DEF('rp-001', n)); p.type('text', 'pattern:' + n, `PATTERN ${n}:\n  ${LANG}`); await p.check(); await p.c.save(); p.go('#attention'); p.go(DEF('rp-001', n));
  const steps = () => [...p.html().matchAll(/<button type="button" class="act" id="act-([^"]*)" aria-expanded="(\w+)" data-fw="step" data-id="[^"]*">([\s\S]*?)<\/button>/g)].map(m => [m[1], m[2], m[3].replace(/<[^>]*>/g, ''), /<\/b><span class="chev/.test(m[3])]), ids = () => [...p.html().matchAll(/data-fw="([^"]*)" data-id="([^"]*)"/g)].map(m => m[1] + ' ' + m[2]);
  const once = why => { const l = ids(); assert.deepEqual(l.filter((x, i) => l.indexOf(x) !== i), [], why); assert.equal(l.filter(x => x.startsWith('step ')).length, steps().length, why); };
  assert.ok(steps().length >= 6 && steps().every(s => s[3])); assert.ok(!steps().some(s => /in order|in any order/.test(s[2])), 'a group has nothing to open for reading'); once('reading');
  p.click('edit'); const all = steps(); assert.deepEqual(all.filter(s => /order/.test(s[2])).map(s => s[2]), ['Steps in order', 'All, in any order']); once('changing');
  for (const [path, , name] of all) { p.click('step', `${n}|${path}`); once(name); assert.deepEqual(steps().filter(s => s[1] === 'true').map(s => s[0]), [path]); }
  // how often a step happens: its label, or the fields of the open step
  p.click('step', `${n}|s2.a0`); assert.doesNotMatch(p.body(), /3 times, each within/); assert.match(p.body(), /How often/); p.click('step', `${n}|shut`); assert.match(p.body(), /3 times, each within 1 min/);
  // the last name of an own action goes with "Remove", two names have a cross each
  const q = await open(DEF('rp-002', 'secret_file_read')); await addVault(q); await q.click('onlyhere'); q.click('edit'); q.click('step', 'secret_file_read|s0.a1'); assert.doesNotMatch(q.html(), /aria-label="Remove vault\.yml"/); assert.match(q.html(), /data-fw="form" data-id="secret_file_read\|remove\|s0\.a1">Remove</);
  q.type('name', 'secret_file_read|s0.a1', 'master.key'); q.click('addname', 'secret_file_read|s0.a1'); assert.match(q.html(), /aria-label="Remove vault\.yml"/);
});

test('Done is there while there is nothing to save; Save and Discard lead back to reading; a save that fails does not', async () => {
  const n = 'web_code_run', p = await open(DEF('rp-003', n)), s = n + '|s0.a0', add = () => { p.choose('condfact', s, 'agent'); p.type('condvalue', s, 'dev-laptop'); p.click('condadd', s); };
  p.click('edit'); add(); edits(p); assert.doesNotMatch(p.html(), /editdone/, 'the bar has the ways on'); p.click('editdone'); edits(p, 'a change is not left behind');
  p.click('form', `${n}|nocondition|s0.a0|${p.c.editor(n).form.steps[0].alts[0].where.length - 1}`); assert.match(p.html(), /editdone/, 'taken back: nothing to save'); add();
  p.click('discard'); reads(p, 'Discard'); assert.equal(p.c.takeFocus(), 'out');
  p.click('edit'); p.c.takeFocus(); add(); p.server.fail = /INSERT INTO ag\.agentguard_pattern_source/; await p.click('save'); edits(p, 'a save that failed'); assert.equal(p.c.takeFocus(), ''); p.server.fail = null; await p.click('save'); reads(p, 'Save'); assert.match(p.body(), /agent = dev-laptop/); assert.equal(p.c.takeFocus(), 'out');
  // Edit pressed while another change is being saved stays
  p.choose('severity', 'rp-003|' + n, 'info'); const saving = p.c.save(); p.click('edit'); await saving; edits(p, 'pressed during the save'); assert.equal(p.bar(), SAVED);
  // a change of another place does not keep this one open
  p.choose('severity', 'rp-004|new_plugin', 'critical'); assert.match(p.html(), /editdone/); p.click('editdone'); reads(p);
});

test('a pattern opens for changing where a change was asked for: every way in', async () => {
  const p = await open(DEF('rp-003', 'web_code_run'));
  // changes that are not saved, after another place and after a reload; a pattern beside it opens for reading
  p.click('edit'); p.type('text', 'pattern:web_code_run', 'PATTERN web_code_run:\n  run'); p.go(DEF('rp-003', 'startup_changed')); reads(p, 'no change here'); p.go(DEF('rp-003', 'web_code_run')); edits(p, 'back to a change'); p.click('discard');
  p.click('edit'); p.go(DEF('rp-003')); p.go(DEF('rp-003', 'web_code_run')); reads(p, 'Edit without a change is not kept');
  const kept = new Map(), store = { getItem: k => kept.get(k) ?? null, setItem: (k, v) => kept.set(k, v), removeItem: k => kept.delete(k) }, q = await open(DEF('rp-003', 'web_code_run'), { store }); q.click('edit'); reads(await open(DEF('rp-003', 'web_code_run'), { store }), 'a reload'); q.choose('severity', 'rp-003|web_code_run', 'info'); edits(await open(DEF('rp-003', 'web_code_run'), { store }), 'a reload with a change');
  // Add a pattern: a known action, a name, a pattern of another rule; on the tab where it can be changed
  for (const [how, act] of [['known', () => p.click('choose', 'send')], ['name', () => { p.type('find', '', 'xurl post'); p.click('detect', 'typed'); }], ['other rule', () => p.click('take', 'secret_seen')]]) { p.go(DEF('rp-004')); p.c.st.ui.tab = 'sql'; p.click('find', 'pattern'); act(); assert.match(p.hash, /pattern\/\w+\/definition/); edits(p, how); assert.equal(p.c.st.ui.tab, 'form', how); p.click('discard'); }
  // "See the change", both kinds
  for (const how of ['always', 'off']) { p.go('#rp-003/findings'); p.c.except(ZSH, how); assert.equal(p.hash, DEF('rp-003', 'startup_changed')); edits(p, how); p.click('discard'); reads(p, how); }
  // "Add to Destroy" of Not recognised: the pattern that asks for Destroy
  const u = await unknown(); u.click('say1', 'doctl'); u.click('unkadd', 'doctl'); const to = u.main.fw.ruleList().find(r => r.id === 'rp-003').patterns.map(x => x.pattern).find(x => /^\s*destroy/m.test(u.main.fw.source(x).text.split(':')[1])); u.go(DEF('rp-003', to)); edits(u, 'Add to Destroy'); u.go(DEF('rp-004', 'new_plugin')); reads(u);
  // New rule, and "Make a rule for it": there is no reading there
  const w = await unknown(); w.click('say1', 'doctl'); w.click('unkrule', 'doctl'); edits(w, 'Make a rule for it'); assert.doesNotMatch(w.html(), /editdone/); assert.match(w.html(), /data-fwin="severity"/); w.click('cancelnew');
  w.go('#new'); w.click('choose', 'send'); edits(w, 'New rule'); w.click('find', 'pattern'); w.click('take', 'web_code_run'); edits(w, 'a second pattern');
});

// ---- saving ----
test('someone else saved first: the save is refused, their version is shown, the edit stays, and the next save is over it', async () => {
  const p = await open(DEF('rp-002', 'secret_seen')), k = 'pattern:secret_seen', mine = 'PATTERN secret_seen:\n  any WHERE secret = yes AND mine = 1', theirs = 'PATTERN secret_seen:\n  send WHERE theirs = 1';
  p.type('text', k, mine); p.server.someone('pattern_source', { kind: 'pattern', name: 'secret_seen', text: theirs, enabled: true });
  await p.c.save(); assert.match(p.bar(), /Not saved: the patterns and names, because someone else saved this pattern/); assert.match(p.bar(), /Their version is read now, and your changes are kept over it: Save writes yours, Discard keeps theirs\./);
  assert.equal(p.stored('sources', { name: 'secret_seen' }).text, theirs); assert.match(p.body(), /Someone else saved this pattern while you edited it.*theirs = 1/); assert.equal(p.c.editor('secret_seen').text, mine);
  await p.c.save(); assert.equal(p.stored('sources', { name: 'secret_seen' }).text, mine); assert.equal(p.bar(), SAVED);
  // the same for a row, and to take theirs
  p.choose('severity', 'rp-004|new_plugin', 'critical'); p.server.someone('rule_pattern', { rule_id: 'rp-004', pattern: 'new_plugin', severity: 'info', label: 'New plugin' }); await p.c.save(); assert.match(p.bar(), /someone else changed the patterns of this rule/);
  p.click('discard'); assert.equal(rule(p, 'rp-004').patterns.find(x => x.pattern === 'new_plugin').severity, 'info');
});

test('a save that fails half way says what is saved, keeps the rest, and goes on from there', async () => {
  const p = await open(DEF('rp-002', 'secret_seen')), t = more => p.type('text', 'pattern:secret_seen', 'PATTERN secret_seen:\n  any' + more);
  p.type('addval', 'action:fetch', 'xurl'); p.click('addval', 'action:fetch'); t(' WHERE secret = yes AND a = 1'); p.choose('severity', 'rp-004|new_plugin', 'critical');
  p.server.fail = /INSERT INTO ag\.agentguard_pattern_source/; await p.c.save();
  assert.match(p.bar(), /Not saved: the patterns and names, because the server is busy\. Saved before that: the definitions\./); assert.match(p.bar(), /Secret seen changed\. New plugin is Critical in Supply chain\./); assert.equal(p.stored('rulePatterns', { pattern: 'new_plugin' }).severity, 'warning');
  // saved, but not put in force: the page says so and offers to try again
  p.server.fail = /INSERT INTO ag\.agentguard_pattern \(/; await p.c.save(); assert.match(p.bar(), /The patterns are saved, but the rules still run their old version/);
  p.server.fail = null; await p.c.save(); assert.equal(p.bar(), SAVED); assert.ok(p.server.patterns.some(r => r.pattern === 'secret_seen' && r.enabled && r.needs.includes('a=1')));
  p.server.fail = /INSERT INTO ag\.agentguard_pattern \(/; t(''); await p.c.save(); assert.match(p.c.draw().bar, /data-fw="rebuild"/);
  p.server.fail = null; await p.click('rebuild'); assert.equal(p.bar(), SAVED);
});

test('Create rule that fails keeps the new rule, and can be tried again', async () => {
  const p = await open('#new'); p.type('find', '', 'xurl post'); p.click('detect', 'typed'); p.type('newname', '', 'Posts'); p.server.fail = /INSERT INTO ag\.agentguard_rule /; await p.click('create');
  assert.equal(p.hash, '#new'); assert.match(p.bar(), /Not saved: the rules, because the server is busy/); p.server.fail = null; await p.click('create'); assert.equal(p.hash, '#posts/findings');
  assert.equal(p.server.rules.filter(r => !r.shipped).length, 1); assert.equal(p.server.sources.filter(s => !s.shipped).length, 1); assert.deepEqual(names(p, 'xurl_post'), ['xurl post']);
});

test('"in use" is said only when the roll-up holds the definitions', async () => {
  const p = await open(); p.server.rolls = false; const real = Date.now; let t = real(); Date.now = () => (t += 5000);
  try { p.type('addval', 'action:fetch', 'xurl'); p.click('addval', 'action:fetch'); await p.c.save(); } finally { Date.now = real; }
  assert.match(p.bar(), /saved, but the running rules do not read them yet/); assert.doesNotMatch(p.bar(), /in use/);
  const row = { kind: 'action', name: 'fetch', part: 'program', op: 'is', value: 'x', gives: '', needs: '', enabled: true }, roll = { at: 10, fit: 'action\tfetch\tprogram\tis\tx\t\t', scan: '', parse: [], about: [], known: [] };
  assert.equal(inRollup(roll, [row], 9), true); assert.equal(inRollup(roll, [row], 11), false, 'a roll-up from before the save'); assert.equal(inRollup(roll, [{ ...row, enabled: false }], 9), false); assert.equal(inRollup(null, [row], 9), false);
});

test('changes are kept over a reload, also those of a new rule, and nothing typed is lost by a redraw', async () => {
  const kept = new Map(), store = { getItem: k => kept.get(k) ?? null, setItem: (k, v) => kept.set(k, v), removeItem: k => kept.delete(k) }, server = new Server();
  const p = await open(DEF('rp-004'), { server, store }); p.choose('severity', 'rp-004|new_plugin', 'critical'); p.go('#settings/actions/call'); p.type('known', 'call', 'half ty'); assert.match(p.html(), /data-fwin="known" data-id="call"[^>]*value="half ty"/);
  p.go('#new'); p.type('newname', '', 'Mine'); p.type('find', '', 'xurl post'); p.click('detect', 'typed');
  const again = await open('#new', { server, store }); assert.match(again.html(), /data-fwin="newname"[^>]*value="Mine"/); assert.match(again.body(), /xurl post/);
  again.go(DEF('rp-004')); assert.match(again.bar(), /New plugin is Critical in this rule\..*These changes were not saved when the page was left/); again.click('discard'); assert.equal(kept.size, 1, 'the new rule is not discarded with them');
  again.go('#new'); again.click('cancelnew'); assert.equal(kept.size, 0); assert.equal(again.bar(), '');
  for (const bad of ['{"v":1,"changed":', '{"v":1,"changed":{}}', '{"v":2,"changed":{"vocab":1}}']) { kept.set('agentguard.settings.ag', bad); assert.equal((await open('#attention', { server, store })).bar(), '', 'a broken note is left alone'); }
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
