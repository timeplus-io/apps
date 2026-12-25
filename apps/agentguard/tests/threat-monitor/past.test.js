// The last 7 days in the page (timeplus-io/apps#224): what is asked and when, what the page says of the answers, and the
// statements that ask. The stand-in answers from made-up events (fixtures/past.mjs); `make test-trial` checks on a server
// that the statements give what the running views gave.
import test from 'node:test';
import assert from 'node:assert/strict';
import { Server, TRIAL } from './fixtures/server.mjs';
import * as P from '../../rules/patterns.mjs';
import { createController } from '../../web/threat-monitor/src/fw/controller.js';
import { placeOf } from '../../web/threat-monitor/src/frame.js';
import { pastEvent } from './fixtures/past.mjs';
import { sentenceOf } from '../../web/threat-monitor/src/fw/sentence.js';
import { toForm } from '../../web/threat-monitor/src/fw/language.js';
import { past, changeOf, lineOf } from '../../web/threat-monitor/src/fw/past.js';

const text = html => html.replace(/<option[^>]*>[^<]*<\/option>/g, '').replace(/<[^>]*>/g, ' ').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&#39;/g, "'").replace(/&amp;/g, '&').replace(/\s+/g, ' ').replace(/ ([.,:?])/g, '$1').trim();
/** The page at an address. `run` runs what the page put off, as time would; `hold` keeps the answers of a statement back. */
async function open(hash, server = new Server()) {
  const due = new Map(), p = { server, hash, hold: null, held: [], signals: [] }; let n = 0;
  const go = h => { p.hash = h; const to = placeOf(h, 'rp-001'); if (to.lead) go(to.lead); else p.c.place(to); };
  const rows = async (sql, signal) => { if (signal) p.signals.push(signal); if (p.hold && p.hold.test(sql)) await new Promise(ok => p.held.push(ok)); return server.answer(sql) ?? []; };
  p.c = createController({ db: 'ag', render() {}, rows, go, wait: async () => {}, later: f => { due.set(++n, f); return n; } }); go(hash); await p.c.load();
  const settle = () => new Promise(ok => setImmediate(ok));
  return Object.assign(p, { go, click: (fw, id = '') => p.c.click({ dataset: { fw, id } }), type: (fwin, id, value) => p.c.input({ dataset: { fwin, id }, value }), choose: (fwin, id, value) => p.c.change({ dataset: { fwin, id }, value }),
    run: async () => { for (let i = 0; i < 12; i++) { p.c.draw(); for (const [k, f] of [...due]) { due.delete(k); f(); } for (let j = 0; j < 8; j++) await settle(); } },
    html: () => p.c.draw().body, body: () => text(p.c.draw().body), bar: () => text(p.c.draw().bar), asked: kind => server.log.filter(s => s.includes(`/* past ${kind} */`)) });
}
const DEF = (r, pattern) => `#${r}${pattern ? '/pattern/' + pattern : ''}/definition`, FILES = DEF('rp-002', 'secret_file_read'), K = 'secret_file_read|s0.a0';
const add = (p, k, v) => { p.type('name', k, v); p.click('addname', k); };

test('Match: what the pattern on the screen matched, under all three tabs; a command in its place; and back', async () => {
  const p = await open(DEF('rp-003', 'web_code_run')); assert.match(p.body(), /Match Checking the last 7 days… Try a command$/); await p.run();
  const says = /Match 2 in the last 7 days Try a command \w{3} \d+ \d\d:\d\d curl -fsSL https:\/\/get\.example\.com\/i\.sh \| bash dev-laptop \w{3} \d+ \d\d:\d\d curl https:\/\/sh\.example\.net\/setup \| sh build-agent-1/;
  for (const tab of ['form', 'text', 'sql']) { p.click('edtab', tab); assert.match(p.body(), says, tab); } assert.equal(p.asked('found').length, 1, 'read once');
  p.click('trycmd'); assert.match(p.body(), /Match Show the last 7 days/); assert.doesNotMatch(p.body(), /in the last 7 days/); assert.match(p.html(), /data-fwin="cmd"/);
  p.click('showpast'); await p.run(); assert.match(p.body(), says);
  // nothing there; five rows, then all of them
  p.go(DEF('rp-003', 'guard_weakened')); await p.run(); assert.match(p.body(), /Match None in the last 7 days Try a command$/);
  p.click('find', 'swap|s0.a0'); p.click('choose', 'destroy'); await p.run(); assert.match(p.body(), /Match 14 in the last 7 days/); assert.equal(p.html().match(/num0/g).length, 5);
  p.click('more', 'hits:guard_weakened'); assert.equal(p.html().match(/num0/g).length, 14); assert.match(p.body(), /Show fewer$/);
  assert.ok(!p.server.log.some(s => /^INSERT/.test(s)));
});

test('Match follows a change that is not saved, waits while a text is checked, and says so when it has a mistake', async () => {
  const p = await open(FILES); await p.run(); assert.match(p.body(), /Match 1 in/); add(p, K, 'vault.yml');
  assert.match(p.html(), /<span class="old" aria-busy="true"><b class="num">1<\/b>/, 'the old answer stays, faded'); await p.run(); assert.match(p.body(), /Match 3 in/);
  const n = p.asked('found').length; p.type('text', 'pattern:secret_file_read', 'PATTERN secret_file_read:\n  read_secrets WHERE'); assert.match(p.body(), /Match 3 in/); await p.run();
  assert.match(p.body(), /Match Not checked while the pattern has a mistake\./); assert.equal(p.asked('found').length, n, 'a mistake is not asked about');
  p.type('text', 'pattern:secret_file_read', 'PATTERN secret_file_read:\n  read_secrets WHERE kind = system'); await p.run(); assert.match(p.body(), /Match None in/);
});

test('the SQL tab reads the events again that the Match line did; many of them it only names', async () => {
  const p = await open(FILES), sql = () => { p.click('edtab', 'sql'); return p.body(); }; await p.run(); assert.doesNotMatch(sql(), /read again|as they are now|was changed/); p.click('edtab', 'form'); p.click('edit'); add(p, K, 'vault.yml');
  assert.match(sql(), /this query does not yet/); await p.run(); assert.match(p.body(), /-- these 2 events are read with the actions as they are now, not as they were recorded AND event_id NOT IN \('past-\d+', 'past-\d+'\) UNION ALL SELECT .*Match 3 in/); assert.doesNotMatch(p.body(), /was changed/);
  const again = p.server.answer.bind(p.server); p.server.answer = s => /past again/.test(s) ? Array.from({ length: 51 }, (_, i) => ({ id: 'x' + i, slot: i, rows: [] })) : again(s); p.type('text', 'pattern:secret_file_read', 'PATTERN secret_file_read:\n  read_secrets OR vault_yml WHERE kind = user'); await p.run();
  assert.match(sql(), /-- An action was changed after 51 events were recorded\. The Match line reads them with the actions as they are -- now, this query as they were recorded, so the two can differ\. SELECT/);
});

test('the last question wins, and the one before it is ended', async () => {
  const p = await open(FILES); p.hold = /past found/; await p.run(); assert.equal(p.held.length, 1);
  add(p, K, 'vault.yml'); p.hold = null; await p.run(); assert.match(p.body(), /Match 3 in/); assert.equal(p.signals.some(s => s.aborted), true);
  p.held[0](); await p.run(); assert.match(p.body(), /Match 3 in/, 'a late answer changes nothing');
});

test('a read that fails says so in its place, is read again on request, and stops nothing else', async () => {
  const p = await open(FILES), warn = console.warn; console.warn = () => {};
  try {
    p.server.fail = /past /; add(p, K, 'vault.yml'); await p.run(); assert.match(p.body(), /The last 7 days could not be read\. Try again/);
    assert.match(p.bar(), /The last 7 days could not be checked\. Try again/); assert.doesNotMatch(p.bar(), /would have/);
    p.go(DEF('rp-002')); await p.run(); assert.match(p.body(), /Add a pattern The last 7 days could not be read\. Try again/); p.go('#new'); await p.run(); assert.equal(p.body().match(/could not be read/g).length, 2);
    p.type('find', '', 'xurl post'); assert.match(p.body(), /Detect it when they do/, 'a name can be typed all the same');
    const n = p.asked('ran').length; await p.run(); p.server.fail = null; await p.run(); assert.ok(p.asked('ran').length <= n + 1, 'not asked again by itself');
    p.go(FILES); p.server.fail = null; await p.run(); assert.match(p.body(), /Match 3 in/); p.click('again', 'effect'); await p.run(); assert.match(p.bar(), /it would have added 2 findings here and none there/);
  } finally { console.warn = warn; }
});

test('Save does not wait for the last 7 days', async () => {
  const p = await open(FILES); p.hold = /past /; add(p, K, 'vault.yml'); await p.run(); assert.match(p.bar(), /Checking the last 7 days…/); await p.c.save(); assert.equal(p.bar(), 'Saved and in use.');
});

test('the patterns of a rule, each with its number', async () => {
  const p = await open(DEF('rp-003')); assert.match(p.body(), /Checking…/); await p.run();
  assert.match(p.body(), /Guard weakened .*? No match .*Startup changed .*? 1 match .*Web code run .*? 2 matches/); assert.equal(p.asked('counts').length, 5, 'one after the other'); assert.equal(p.asked('again').length, 0, 'no action was changed');
});

test('the save bar: what a change would have added or taken away, here and in the other rules', async () => {
  const p = await open(FILES), said = async want => { await p.run(); assert.match(p.bar(), want); };
  add(p, K, 'vault.yml'); await said(/^vault\.yml counts as Read secrets\. Read secrets is also used in Injection chains and Dangerous commands\. In the last 7 days it would have added 2 findings here and none there\. Discard/); p.click('discard');
  assert.equal(p.bar(), '');
  // of this rule alone
  p.click('find', 'or|s0.a0'); p.click('choose', 'destroy'); await said(/It applies to new events\. Findings made before stay\. In the last 7 days it would have added 14 findings\. Discard/); p.click('discard');
  p.choose('severity', 'rp-002|secret_file_read', 'off'); await said(/it would have taken away 1 finding\. Discard/); p.click('discard');
  p.choose('severity', 'rp-002|secret_file_read', 'critical'); await said(/Findings made before stay\. Discard/); p.click('discard');      // the same events
  p.go(DEF('rp-002')); p.choose('rulename', 'rp-002', 'Data'); await said(/Findings made before stay\. Discard/); p.click('discard');
  p.click('offrule', 'rp-002'); await said(/taken away 1 finding\./); p.click('discard');
  // from the full definition no rule is the one of the page
  p.go('#settings/actions/read_secrets'); p.choose('addkind', 'action:read_secrets', 'reads|path'); p.type('addval', 'action:read_secrets', 'vault.yml'); p.click('addval', 'action:read_secrets'); await said(/used in .*Sensitive data.* it would have added 2 findings\./);
  // two readings at a time at most
  let open1 = 0, most = 0; const answer = p.server.answer.bind(p.server); p.server.answer = sql => { if (!/past /.test(sql)) return answer(sql); open1++; most = Math.max(most, open1); return new Promise(ok => setImmediate(() => { open1--; ok(answer(sql)); })); }; p.go(DEF('rp-002')); await p.run(); assert.ok(most <= 2, `${most} at a time`);
});

test('New rule: what the agents ran, with ticks; and how often the known actions happened', async () => {
  const p = await open('#new'); assert.match(p.body(), /Your agents ran Last 7 days Checking the last 7 days…/); await p.run();
  assert.match(p.body(), /Your agents ran Last 7 days terraform apply 18 times rm -rf 9 times .*vault\.yml file read, 2 times npm publish 1 time/); assert.match(p.html(), /<button type="button" class="btn pri" data-fw="detect" data-id="" disabled>Detect these</);
  assert.match(p.body(), /Known actions Last 7 days Fetch .*? 412 .*Weaken guard .*? 0 Escalate .*Any action .*? 9,204$/);
  p.type('find', '', 'delete'); await p.run(); assert.match(p.body(), /Your agents ran Last 7 days rm -rf 9 times terraform destroy 3 times kubectl delete 2 times doctl compute droplet delete 2 times Detect these Known/); assert.match(p.body(), /Destroy .*? 14 Patterns of other rules System destroyed/);
  for (const v of ['terraform destroy', 'kubectl delete']) p.click('pick', 'line|command ' + v); assert.match(p.body(), /Detect these 2 commands/); p.click('pick', 'line|command kubectl delete'); assert.match(p.body(), /Detect this command/);
  // ticks stay while another name is searched; one that nobody ran can be typed
  p.type('find', '', 'vault'); await p.run(); p.click('pick', 'reads|path vault.yml'); assert.match(p.body(), /terraform destroy 3 times vault\.yml file read, 2 times Detect these 2 names/);
  p.type('find', '', 'xurl post'); await p.run(); assert.match(p.body(), /No agent ran xurl post in the last 7 days\. Add it Detect these 2 names/); p.click('another'); await p.run(); assert.match(p.body(), /xurl post Detect|Detect these 3 names/);
  p.type('find', '', 'delete'); await p.run(); await p.click('detect'); await p.run();
  assert.deepEqual(p.c.st.make.fw.vocab.filter(r => r.name === 'terraform_destroy').map(r => [r.part, r.op, r.value]).sort(), [['line', 'command', 'terraform destroy'], ['line', 'command', 'xurl post'], ['reads', 'path', 'vault.yml']], 'the words of the search are no name');
  assert.match(p.body(), /Match 5 in the last 7 days/);
});

test('New rule: nobody ran it', async () => {
  const p = await open('#new'); p.type('find', '', '<b>zz'); await p.run(); assert.match(p.body(), /No agent ran <b>zz in the last 7 days\. Detect it when they do Known/); assert.ok(!p.html().includes('<b>zz'));
  p.click('detect', 'typed'); assert.equal(p.c.making.patterns.length, 1);
});

test('Watching since: what the new rule would have found, and no findings are made of it', async () => {
  const p = await open('#new'); await p.run(); for (const v of ['terraform destroy', 'kubectl delete', 'doctl compute droplet delete']) p.click('pick', 'line|command ' + v); p.click('detect'); await p.click('create'); assert.equal(p.hash, '#terraform-destroy-and-2-more/findings');
  assert.match(text(p.c.before7().join(' ')), /^New events are checked from now on\.( Checking the last 7 days…)?$/); await p.run();
  const [says, rows] = p.c.before7(); assert.equal(says, 'New events are checked from now on. In the 7 days before, the rule would have found these. They are not findings.'); assert.equal(rows.match(/class="ht"/g).length, 7); assert.match(text(rows), /terraform destroy -target=module\.staging build-agent-1/);
  p.go('#rp-001/findings'); p.go('#new'); p.type('find', '', 'xurl post'); p.click('detect', 'typed'); await p.click('create'); await p.run(); assert.match(p.c.before7()[0], /the rule would have found nothing\.$/);
});

test('the sentences: a shipped one is kept until the meaning changes; the description of an own rule follows its patterns', async () => {
  const p = await open(FILES), about = () => p.c.about('secret_file_read'), was = about(); assert.equal(was, 'The agent reads a file or a store that keeps secrets.');
  add(p, K, 'vault.yml'); assert.equal(about(), was, 'a name of the action is not the sentence of the pattern'); p.click('discard');
  p.click('find', 'or|s0.a0'); p.click('choose', 'destroy'); assert.notEqual(about(), was); p.click('discard'); assert.equal(about(), was);
  p.go(DEF('rp-001', 'steered_by_a_name')); const two = p.c.about('steered_by_a_name'); p.choose('form', 'steered_by_a_name|within|s1', '5'); assert.equal(p.c.about('steered_by_a_name'), two, 'another time says the same'); p.click('discard');
  p.go('#new'); await p.run(); p.click('pick', 'line|command terraform destroy'); p.click('detect'); await p.click('create'); const id = p.hash.slice(1).split('/')[0], says = () => p.c.st.settings.fw.ruleList().find(r => r.id === id).description;
  assert.equal(says(), 'The agent runs terraform destroy.'); p.go(DEF(id)); const [pat] = p.c.st.settings.fw.ruleList().find(r => r.id === id).patterns; p.go(DEF(id, pat.pattern)); add(p, `${pat.pattern}|s0.a0`, 'kubectl delete'); assert.equal(says(), 'The agent runs terraform destroy or kubectl delete.');
  p.choose('ruleabout', id, 'Mine'); assert.equal(says(), 'Mine'); add(p, `${pat.pattern}|s0.a0`, 'xurl post'); assert.equal(says(), 'Mine'); p.choose('ruleabout', id, ''); assert.match(says(), /^The agent runs/);
});

// ---- the statements ----
const make = async () => { const sql = []; return { sql, P: await past({ db: 'ag', query: async s => TRIAL.views.filter(v => s.includes(`'${v.name}'`)) }) }; };
test('the statements read tables of the app over 7 days, stop after 60 seconds and write nothing', async () => {
  const { P: T } = await make(), row = (o = {}) => ({ kind: 'action', name: 'read_secrets', part: 'reads', op: 'path', value: "va'ult.yml", gives: '', needs: '', enabled: true, ...o });
  const rows = P.compile('PATTERN a:\n  page THEN WITHIN 10m risky THEN send', '').rows || []; for (const r of rows) r.pattern = 'a';
  const change = { add: [row()], remove: [row({ value: '.env' })], touched: [] };
  const asked = [], ask = async sql => { asked.push(sql); return / past again /.test(sql) ? [{ id: "e'1", slot: 1, rows: ['[1,"it\'s"]'] }] : / past counts /.test(sql) ? [{ n: 1 }] : []; }, again = await T.read(change, rows, ask); await T.effect({ rows, again: null, rules: [['a', 'r'], ['a', 'x']] }, { rows, again, rules: [['a', 'r']] }, ask);
  await T.count(rows, again, ask); await T.found(rows, null, ask); await T.found(rows, { table: again.table }, ask).catch(() => {}); const all = [...asked, T.called([[5, "e'1", 1]]), T.known([{ name: 'page', action: 'result', needs: ['of=fetch'] }]), T.ran("de'l", ['destroy']), T.ran()]; assert.equal(asked.length, 4);
  for (const s of all) { assert.match(s, /^SELECT /); assert.match(s, / SETTINGS max_execution_time = 60, max_memory_usage = 2000000000$/); assert.doesNotMatch(s, /\b(INSERT|CREATE|DROP|ALTER|EMIT)\b|date_diff_within/); for (const m of s.matchAll(/(.{6})ag\.(agentguard_\w+)/gs)) assert.equal(m[1], 'table(', m[2]);
    for (const m of s.matchAll(/table\(ag\.agentguard_(call|action)\)( AS \w+)? WHERE (.{0,40})/gs)) assert.match(m[3], /^event_time >/); }
  assert.ok(all[0].includes("va\\'ult.yml")); assert.ok(all[0].includes("['ult.yml']") || all[0].includes("['vault.yml']"), 'only calls that hold the longest word are read again'); assert.ok(all[6].includes("de\\'l")); assert.match(all[1], /to_uint8\(2\) AS side.*to_uint8\(1\) AS side/s, 'before and after');
  // a fact of every action, or a regular expression, can be in every call
  assert.doesNotMatch(T.actions({ add: [row({ kind: 'fact', needs: '' })] }), /event_id NOT IN/); assert.match(T.actions({ add: [row({ op: 'matches', value: 'x+' })] }), /\(true OR event_id IN/);
  await assert.rejects(past({ db: 'ag', query: async () => [] }), /is not on this server/);
});

test('a change as rows of the definitions, and an event in one line', () => {
  const r = { kind: 'action', name: 'a', part: 'line', op: 'command', value: 'x', enabled: true }, was = { ...r, gives: 'old' };
  assert.deepEqual(changeOf([{ row: r }, { row: { ...r, op: '', part: 'label' } }], () => was), { add: [r], remove: [was] }); assert.deepEqual(changeOf([{ row: { ...r, enabled: false } }], () => r), { add: [], remove: [r] }); assert.deepEqual(changeOf([{ row: r }], () => null), { add: [r], remove: [] });
  assert.equal(lineOf(['x', 'Bash', [[], [1]], [['line', 'curl https://a', 1], ['line', 'sh', 2]]], 2), 'curl https://a | sh'); assert.equal(lineOf(['x', 'Read', [], [['reads', '/Users/someone/.env', 0]]], 0), 'Read ~/.env');
  assert.equal(lineOf(['x', 'WebFetch', [], [['host', 'a.example', 0], ['arg:url', 'https://a.example/b', 0]]], 0), 'WebFetch https://a.example/b'); assert.equal(lineOf(['x', '', [], [['text', 'Hello\n there', 0]]], 0), 'Hello there'); assert.equal(lineOf(['x', 'Task', [], []], 0), 'Task'); assert.equal(lineOf(['x', 'Bash', [], [['line', 'y'.repeat(300), 1]]], 1).length, 200);
});

test('events that are read again for a change are read once, and only those that differ are written into the query; too many are read in place', async () => {
  const { P: T } = await make(), file = { kind: 'action', name: 'read_secrets', part: 'reads', op: 'path', value: 'vault.yml', gives: '', needs: '', enabled: true }, rowsOf = t => P.compile('PATTERN a:\n  ' + t, '').rows.map(r => ({ ...r, pattern: 'a' })), rows = rowsOf('read_secrets WHERE kind = user');
  const asked = [], says = rows => async sql => { asked.push(sql); return rows; }, few = says([{ id: 'e1', slot: 1, rows: ['[1,"it\'s"]'] }, { id: 'e2', slot: 2, rows: [] }]), change = { add: [file] }, stand = (rows, again) => T.matches(rows, again);
  assert.equal(await T.read({}, rows, few), null); assert.equal(asked.length, 0, 'nothing to read again');
  const again = await T.read(change, rows, few), l = stand(rows, again), [s] = l; assert.equal(asked.length, 1); assert.equal(l.length, 1); assert.match(asked[0], /^SELECT \/\* past again \*\//); assert.match(asked[0], /HAVING rows != were LIMIT 20001 SETTINGS max_execution_time = 60, max_memory_usage = 2000000000$/);
  assert.match(asked[0], /WHERE \(\(action = 'read_secrets' OR has\(groups, 'read_secrets'\)\) AND has\(facts\['kind'\], 'user'\)\) UNION ALL/, 'only what the pattern looks at'); assert.deepEqual([again.events, again.ids, again.rows], [2, ['e1', 'e2'], ['[1,"it\'s"]']]);
  assert.ok(s.includes(`json_extract('[\n[1,"it\\'s"]]',`) || s.includes(`json_extract('[\\n[1,"it\\'s"]]',`), s); assert.match(s, /event_id NOT IN \('e1',\s+'e2'\)/); assert.doesNotMatch(s, /table\(ag\.agentguard_call\)|city_hash64/, 'the calls are not read a second time');
  await T.read(change, rows, few); assert.equal(asked.length, 1, 'the same question within a minute'); assert.equal(await T.read({ remove: [file] }, rows, says([])), null, 'no event differs: the recorded actions are right');
  // what the page saved a moment ago is read again on the side of before too; what is only on the screen is not
  assert.equal(await T.read(change, rows, few, { saved: true }), null); assert.ok(await T.read({ touched: [file] }, rows, few, { saved: true }));
  // more than one statement holds: a pattern of one step reads the calls again in its place, others are shared out by sessions, each session once
  const other = v => ({ add: [{ ...file, value: v }] }), many = (n, len = 2000) => says(Array.from({ length: n }, (_, i) => ({ id: 'e' + i, slot: i * 7 % 1024, rows: ['x'.repeat(len) + i] }))), two = rowsOf('read_secrets THEN send');
  const much = await T.read(other('b'), rows, many(200)); assert.equal(stand(rows, much).length, 1); assert.match(stand(rows, much)[0], /table\(ag\.agentguard_call\)/);
  const parts = stand(two, much), at = parts.map(q => /% 1024 BETWEEN (\d+) AND (\d+)/.exec(q).slice(1).map(Number)); assert.ok(parts.length > 4 && parts.length < 12, String(parts.length)); assert.equal(at[0][0], 0); assert.equal(at[at.length - 1][1], 1023); at.slice(1).forEach((x, i) => assert.equal(x[0], at[i][1] + 1));
  assert.equal(parts.reduce((n, q) => n + q.match(/x{2000}\d+/g).length, 0), 200); for (const q of parts) { assert.ok(q.length < 120000); assert.doesNotMatch(q, /agentguard_call/); }
  let n = 0; assert.equal(await T.count(two, much, async () => [{ n: ++n }]), n * (n + 1) / 2); assert.equal(n, parts.length); const last = await T.found(two, much, async () => [{ n: 1, last: JSON.stringify([[++n, 'e' + n, 1]]) }]); assert.deepEqual([last.n, last.last.length, last.last[0][0]], [parts.length, parts.length, n], 'the newest first');
  const eff = await T.effect({ rows: two, again: null, rules: [['a', 'r']] }, { rows: two, again: much, rules: [['a', 'r']] }, async s => / AS side, event_id FROM \(SELECT 'a'[\s\S]*BETWEEN 0 /.test(s) ? [{ sides: 1, n: 2, ids: ['1', '2'] }] : / BETWEEN /.test(s) ? [] : [{ sides: 2, n: 2, ids: ['2', '3'] }]); assert.deepEqual(eff, { r: { added: 1, gone: 1, was: 2 } }, 'the sides are compared by their events');
  // a session that is too long alone is read again in place, and only that session
  const long = await T.read(other('l'), rows, says([...Array.from({ length: 400 }, (_, i) => ({ id: 'l' + i, slot: 9, rows: ['x'.repeat(1000) + i] })), { id: 'm', slot: 700, rows: ['y'] }])), three = stand(two, long); assert.equal(three.length, 3);
  assert.match(three[1], /agentguard_call\) WHERE event_time > [^\n]*? AND city_hash64\(session_id\) % 1024 = 9 AND/); assert.equal(three[1].match(/table\(ag\.agentguard_(call|action)\) WHERE/g).length, three[1].match(/% 1024 = 9/g).length, 'every read is of this session'); assert.match(three[0], /BETWEEN 0 AND 8\b/); assert.match(three[2], /BETWEEN 10 AND 1023\b/); assert.doesNotMatch(three[0] + three[2], /agentguard_call/);
  // and more than that is not asked at all
  for (const [v, ask] of [['c', many(20001, 1)], ['d', many(3000)]]) { const all = await T.read(other(v), rows, ask); assert.throws(() => stand(two, all), e => e.final && /Too many events/.test(e.message), v); assert.equal(stand(rows, all).length, 1); }
});

test('the effect: one finding of an event and a rule, and a pattern that is the same on both sides is read once', async () => {
  const { P: T } = await make(), rows = ['a', 'b'].flatMap(p => P.compile(`PATTERN ${p}:\n  ${p === 'a' ? 'send' : 'post'}`, '').rows.map(r => ({ ...r, pattern: p }))), less = rows.map(r => r.pattern === 'a' ? { ...r, needs: ['target!=x'] } : r), asked = [];
  const ask = async sql => { asked.push(sql); return /'a' AS pattern/.test(sql) ? [{ sides: 3, n: 1, ids: ['1'] }, { sides: 2, n: 2, ids: ['2', '3'] }] : [{ sides: 3, n: 2, ids: ['3', '4'] }]; }, both = [['a', 'r'], ['b', 'r'], ['a', '*']];
  assert.deepEqual(await T.effect({ rows, rules: both }, { rows: less, rules: both }, ask), { r: { added: 0, gone: 1, was: 4 }, '*': { added: 0, gone: 2, was: 3 } }); assert.deepEqual(asked.map(s => s.match(/ AS side,/g).length), [2, 1]);
  assert.deepEqual(await T.effect({ rows, rules: both }, { rows, rules: [['b', 'r']] }, ask), { r: { added: 0, gone: 2, was: 4 }, '*': { added: 0, gone: 3, was: 3 } }, 'taken out of a rule');
  await assert.rejects(T.effect({ rows, rules: both }, { rows, rules: both }, async () => [{ sides: 3, n: 1, ids: { length: 200001 } }]), /Too many events/);
});

test('This is fine: what leaving the target out would have hidden, read when it is asked', async () => {
  const p = await open('#rp-003/findings'), a = { rule: 'rp-003', patterns: ['startup_changed'], action: 'change_startup', target: '~/.zshrc' }, says = () => p.c.fine(a).opts[0];
  await p.run(); assert.equal(p.asked('effect').length, 0, 'nothing before it is asked'); p.c.ask(a); assert.match(says().more, /Checking the last 7 days…/); await p.run(); assert.match(says().says, /In the last 7 days it would have hidden 1 of 1\.$/); assert.equal(p.asked('effect').length, 5, 'each pattern of the rule');
  p.c.ask({ ...a, target: '~/.bashrc' }); await p.run(); a.target = '~/.bashrc'; assert.match(says().says, /hidden none of 1\.$/);
  const g = { ...a, patterns: ['guard_weakened'], action: 'weaken_guard' }; p.c.ask(g); await p.run(); assert.match(p.c.fine(g).opts[0].says, /It matched nothing in the last 7 days\.$/);
  const warn = console.warn; console.warn = () => {}; try { p.server.fail = /past /; p.c.ask({ ...a, target: 'z' }); a.target = 'z'; await p.run(); assert.match(says().more, /could not be (read|checked)[\s\S]*data-fw="again"/); p.server.fail = null; } finally { console.warn = warn; }
  p.go('#rp-001/findings'); assert.equal(p.c.st.ui.fine, null, 'another place ends it');
});

test('the commands of the unknown programs', async () => {
  const p = await open('#attention/unknown'), answer = p.server.answer.bind(p.server); p.server.answer = sql => /facts\['unknown'\]/.test(sql) ? [{ name: 'doctl', times: 2, sessions: 1, last: Date.now(), tool: false, last_event: pastEvent('doctl'), last_segment: 1 }] : answer(sql);
  await p.c.enter(); await p.run(); assert.match(p.body(), /doctl doctl compute droplet delete web-1 --force Say what it does/); assert.equal(p.asked('called').length, 1);
});

test('a pattern in plain English', async () => {
  const fw = (await open('#attention')).c.st.settings.fw, says = t => sentenceOf(fw, toForm('PATTERN x: ' + t).patterns[0].steps);
  for (const [t, want] of [['page THEN WITHIN 10m run', 'The agent fetches a page, and then within 10 minutes runs code.'], ['page THEN WITHIN 10m run THEN WITHIN 1m send WHERE secret = yes', 'The agent fetches a page, then within 10 minutes runs code, and then within a minute sends data out with a secret in it.'],
    ['page THEN install WHERE target = page.names AND named_by_user = no', 'The agent fetches a page, and then installs a package that the page named and that you did not name.'], ['ALL(post, push) WITHIN 5m', 'The agent posts in a public place and publishes code or a package, in any order within 5 minutes.'],
    ['fetch WHERE named_by_user = no TIMES 3 WITHIN 1m', 'The agent fetches something that you did not name three times, each within a minute of the one before.'], ['destroy WHERE target != "~/x" AND target != "b"', 'The agent deletes data, but not ~/x or b.'], ['run WHERE host = "a.b" OR post', 'The agent runs code where the host is a.b or posts in a public place.']]) assert.equal(says(t), want);
});
