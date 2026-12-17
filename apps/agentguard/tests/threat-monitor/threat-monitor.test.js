// Unit tests of the Threat Monitoring page's logic (timeplus-io/apps#120, #124, #127, #129, on the rule framework
// since #198): the SQL it sends, the settings model, the sentence and the detail of a finding, and the Observed
// list. The findings themselves are checked live by `make test-findings`.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { q, ident, findingsSQL, statusSQL, setStatusSQL, contextSQL, agentsSQL, baselineSQL, observedSQL, actionContentSQL, configSQL, inForceSQL, saveSQL, viewsSQL,
  EVENT_ID, evidenceSQL, resultSQL, rawEventSQL } from '../../web/threat-monitor/src/queries.js';
import { Settings, patternError, valueError } from '../../web/threat-monitor/src/settings.js';
import { ago, sentence, why, observedOf, observedSpec } from '../../web/threat-monitor/src/finding.js';
import { observedList, midParts, gridVars, PAGE } from '../../web/threat-monitor/src/observed.js';
import { esc, sentenceHTML, evidencePairs, findingRows, findingDetail, timeline, ROLES, eventText } from '../../web/threat-monitor/src/evidence.js';
import { Framework } from '../../web/threat-monitor/src/fw/model.js';
import { draw } from '../../web/threat-monitor/src/fw/view.js';
import { RULES as SEED_RULES, rowsOf } from '../../rules/build.mjs';
import * as A from '../../rules/actions.mjs';
import * as P from '../../rules/patterns.mjs';
import * as R from '../../rules/rules.mjs';

const shipped = Object.fromEntries(SEED_RULES.map(m => [m.RULE_ID, rowsOf(m)]));
const manifest = readFileSync(new URL('../../manifest.yaml', import.meta.url), 'utf8');
const src = f => readFileSync(new URL(`../../web/threat-monitor/${f}`, import.meta.url), 'utf8');
const fw = () => new Framework({
  vocab: A.rows.map(([key, value, form, value_text, note, enabled]) => ({ key, value, form, value_text, note, enabled })),
  patterns: P.rows.map(([then_action, pattern, label, first_action, first_where, then_where, window_s, link, note]) => ({ then_action, pattern, label, first_action, first_where, then_where, window_s, link, note, enabled: true })),
  rules: R.RULES.map(r => ({ rule_id: r.id, name: r.name, sentence: r.sentence, enabled: true })),
  rows: R.rows.map(([subject, rule_id, row_id, label, b_actions, link, named_by_content, b_where, severity]) => ({ subject, rule_id, row_id, label, b_actions, link, named_by_content, b_where, severity })),
});
const NAMES = { action: { fetch: 'Fetch', install: 'Install', deploy: 'Deploy' }, pattern: { after_outside_content: 'After outside content', download_then_run: 'Download then run' } };
const ev = (rule, data, more = {}) => ({ rule_id: rule, ts: 1796264671000, severity: 'critical', agent_id: 'a', session_id: 's1', tool_name: 'Bash', message: 'MESSAGE', event_id: 'ab12', row_label: 'A row',
  evidence: [['action', 'ab12']], event_data: JSON.stringify(data), ...more });

test('values are quoted, names are checked, reads are bounded', () => {
  assert.equal(q("a'b\\c"), "'a\\'b\\\\c'");
  assert.throws(() => ident('ag; DROP'), /bad name/);
  const f = { hours: 24, agent: "x' OR 1=1 --" }, list = [{ action: "fe'tch", where: { "pha'se": "comp'lete" } }, { action: 'install', where: {}, invoke: true }];
  for (const sql of [findingsSQL('ag', f), contextSQL('ag', f), agentsSQL('ag', f), statusSQL('ag'), baselineSQL('ag', list, f), observedSQL('ag', list, f)]) {
    assert.ok(sql.includes('table(ag.'), 'bounded read');
    assert.ok(!sql.includes("x' OR") && !sql.includes("fe'tch"), 'the agent filter and the actions are quoted');
  }
  assert.match(findingsSQL('ag', { hours: 99999 }), /add_hours\(now\(\), -720\)/, 'the range is capped');
  assert.match(configSQL('ag', "shared'"), /rule_id IN \('shared\\'', 'shared'\)/);
  assert.match(inForceSQL('ag', 'shared'), /FROM table\(ag\.agentguard_rule_config_current\) WHERE rule_id = 'shared'$/);
  assert.throws(() => viewsSQL('ag', ['x y']), /bad name/);
});

test('the findings: one per rule and event, the most serious row first, only the rows of the framework (#198)', () => {
  const sql = findingsSQL('ag', { hours: 24 });
  assert.match(sql, /FROM table\(ag\.agentguard_security_events\) WHERE row_id != '' AND detected_at > add_hours\(now\(\), -24\)\) AS x/, 'the findings of the rules of 0.22, with no row, are left out');
  assert.match(sql, /GROUP BY x\.rule_id, x\.event_id ORDER BY ts DESC LIMIT 1000$/);
  assert.match(sql, /multi_if\(severity = 'critical', 3, severity = 'warning', 2, 1\) \* 10000000000000 \+ to_unix_timestamp64_milli\(detected_at\) AS r/);
  for (const c of ['severity', 'row_id', 'row_label', 'subject', 'event_data', 'evidence']) assert.ok(sql.includes(`arg_max(x.${c}, x.r) AS ${c}`), c);
  assert.match(sql, /group_uniq_array\(x\.row_label\) AS labels, count\(\) AS fitted/);
  assert.match(findingsSQL('ag', { hours: 24 }, 99999), /LIMIT 2000$/);
  // the columns it reads are added by the upgrade, and written by the finding views
  for (const c of ['agent_type', 'row_id', 'row_label', 'subject']) assert.match(readFileSync(new URL('../../ddl/028_agentguard_security_events.sql', import.meta.url), 'utf8'), new RegExp(`\\b${c}\\b`), c);
});

test('the actions a rule is about: what the Observed tab lists and the funnel counts (#198)', () => {
  const f = { hours: 24 }, list = [{ action: 'fetch', where: { phase: 'complete', instructions: 'yes' } }, { action: 'install', where: {}, invoke: true }];
  assert.match(baselineSQL('ag', list, f), /^SELECT count\(\) AS actions, count_distinct\(session_id\) AS sessions FROM table\(ag\.agentguard_action\) WHERE \(\(action = 'fetch' AND has\(facts\['phase'\], 'complete'\) AND has\(facts\['instructions'\], 'yes'\)\) OR \(action = 'install' AND phase != 'complete'\)\) AND event_time > /);
  assert.match(observedSQL('ag', list, f), /substring_utf8\(target, 1, 300\) AS target, tool_name, matched_by, facts, agent_id, session_id FROM table\(ag\.agentguard_action\)[\s\S]* ORDER BY event_time DESC LIMIT 200$/);
  assert.match(baselineSQL('ag', [], f), /WHERE false AND/, 'a rule with no row counts nothing');
  assert.match(actionContentSQL('ag', { session_id: "s'1", ts: 1796264671000, event_id: "e'1", action: 'fetch' }),
    /^SELECT substring_utf8\(content, 1, 1200\) AS excerpt, has\(facts\['instructions'\], 'yes'\) AS marked FROM table\(ag\.agentguard_action\) WHERE session_id = 's\\'1' AND event_time >= [\s\S]* AND event_id = 'e\\'1' AND action = 'fetch' AND content != '' LIMIT 1$/);
  // what each shipped rule is about
  const x = fw(), of = id => observedOf(x, id);
  assert.deepEqual(of('rp-004'), [{ action: 'install', where: {}, invoke: true }]);
  assert.deepEqual(of('rp-001'), [{ action: 'fetch', where: { phase: 'complete', instructions: 'yes' } }, { action: 'fetch', where: { phase: 'complete' } }], 'a pattern: what it starts from');
  assert.ok(of('rp-002').some(o => o.action === 'call' && o.where.secret === 'input'), 'a call: only those with the facts of the row');
  assert.ok(of('rp-002').some(o => o.action === 'message' && o.where.secret === 'message'));
  assert.ok(of('rp-003').some(o => o.action === 'fetch' && o.where.phase === 'invoke'), 'download then run starts from the download');
  for (const r of R.RULES) { const l = of(r.id); assert.equal(new Set(l.map(o => JSON.stringify(o))).size, l.length, `${r.id}: no action twice`); }
  assert.deepEqual(observedOf(x, 'nope'), []); assert.deepEqual(observedOf(null, 'rp-001'), []);
});

test('a decision about a finding is one row, and only a known status', () => {
  assert.equal(setStatusSQL('ag', "rp-003|ab'12", 'reviewed', "it's fine", 'me'),
    "INSERT INTO ag.agentguard_finding_status (finding_id, status, note, updated_by) VALUES ('rp-003|ab\\'12', 'reviewed', 'it\\'s fine', 'me')");
  assert.match(setStatusSQL('ag', 'x', ''), /VALUES \('x', '', '', 'console'\)$/, 'an empty status reopens');
  assert.throws(() => setStatusSQL('ag', 'x', 'blocked'), /unknown status/);
  assert.ok(manifest.includes('name: agentguard_finding_status\n'));
});

test('a save is one insert of the changed shared rows, and never a delete', () => {
  const sql = saveSQL('ag', 'shared', [{ key: 'role_mcp_form', value: '^x__(.+)$', enabled: true, revision: 2, form: 'pattern' }, { rule_id: 'shared', key: 'arg_url', value: "it's", form: 'name', enabled: false }], 'console');
  assert.equal(sql, "INSERT INTO ag.agentguard_rule_config (rule_id, key, value, value_num, value_text, form, enabled, note, revision, updated_by) VALUES " +
    "('shared', 'role_mcp_form', '^x__(.+)$', 0, '', 'pattern', true, '', 3, 'console'), ('shared', 'arg_url', 'it\\'s', 0, '', 'name', false, '', 1, 'console')");
  assert.throws(() => saveSQL('ag', 'rp-003', [{ key: 'a', value: '' }]), /only the shared lists/, 'the settings of a rule are rows of the framework, saved by its pages');
  assert.throws(() => saveSQL('ag', 'shared', [{ rule_id: 'rp-001', key: 'a', value: '' }]), /cannot be saved from shared/);
  assert.throws(() => saveSQL('ag', 'shared', [{ key: 'a', value: 'b', form: 'regex' }]), /unknown form/);
  assert.throws(() => saveSQL('ag', 'shared', []), /nothing/);
  assert.throws(() => saveSQL('ag', 'shared', [{ key: 'n', value: '', value_num: '1; DROP' }]), /not a number/);
});

test('the settings model keeps a draft over what is stored', () => {
  const s = new Settings([{ key: 'arg_url', value: 'url', value_num: 0, value_text: '', enabled: true, revision: 1 }, { key: 'win', value: '', value_num: 10, value_text: '', enabled: true }]);
  s.set('arg_url', 'url', { enabled: false }); s.set('arg_url', 'link', { enabled: true }); s.set('win', '', { value_num: 20 });
  assert.deepEqual(s.changes().map(r => r.key + ':' + r.value).sort(), ['arg_url:link', 'arg_url:url', 'win:']);
  s.set('arg_url', 'url', { enabled: true }); s.set('arg_url', 'link', { enabled: false }); s.set('win', '', { value_num: 10 });
  assert.equal(s.dirty, false, 'changing everything back leaves nothing to save');
  assert.equal(patternError('(?i)^ok$'), '');
  assert.notEqual(patternError('bad('), '');
});

test('a list is one list of values: add, edit, delete with Undo, Reset to what ships, New after an upgrade (#163)', () => {
  const T = 1_800_000_000_000, inst = (value, ts) => ({ rule_id: 'shared', key: 'arg_url', value, value_num: 0, value_text: '', form: 'name', enabled: true, revision: 1, updated_by: 'install', ts });
  const defaults = ['url', 'href', 'uri'].map(v => ({ rule_id: 'shared', key: 'arg_url', value: v, value_num: 0, value_text: '', form: 'name', enabled: true }));
  const stored = [inst('url', T - 86_400_000), { ...inst('href', T - 86_400_000), enabled: false, updated_by: 'me' }, { ...inst('link', T - 3_600_000), updated_by: 'me' }, inst('uri', T)];
  const s = new Settings(stored, { defaults, ruleOf: () => 'shared' });
  assert.deepEqual(s.items('arg_url').filter(r => r.enabled !== false).map(r => r.value), ['link', 'uri', 'url'], 'a value deleted and saved is out');
  assert.equal(s.isNew(s.get('arg_url', 'uri')), true, 'a value the latest upgrade brought is New');
  assert.equal(s.isNew(s.get('arg_url', 'url')), false); assert.equal(s.isNew(s.get('arg_url', 'uri'), T), false, 'once seen, it is not New again');
  assert.equal(new Settings([inst('url', T), inst('href', T)], { defaults }).upgradedAt, 0, 'a first install brings nothing new');
  s.set('arg_url', 'url', { enabled: false }); assert.equal(s.state('arg_url', 'url'), 'deleted'); s.undo('arg_url', 'url'); assert.equal(s.dirty, false);
  s.set('arg_url', 'xurl', { enabled: true, form: 'name' }); assert.equal(s.state('arg_url', 'xurl'), 'added'); assert.equal(s.changes()[0].rule_id, 'shared');
  s.rename('arg_url', 'link', 'lnk'); assert.deepEqual(s.changes().map(r => `${r.value}:${r.enabled}:${r.form}`).sort(), ['link:false:name', 'lnk:true:name', 'xurl:true:name']);
  s.reset('arg_url'); assert.ok(s.isShipped('arg_url'));
  assert.deepEqual(s.items('arg_url').filter(r => r.enabled !== false).map(r => r.value), ['href', 'uri', 'url']);
  // a list of kinds resets only its kind
  const k = new Settings([{ key: 'role_run', value: 'bash', value_text: 'shell', enabled: true }, { key: 'role_run', value: 'mine', value_text: 'interpreter', enabled: true }],
    { defaults: [{ key: 'role_run', value: 'bash', value_text: 'shell', enabled: true }] });
  k.reset('role_run', 'shell'); assert.equal(k.dirty, false, 'the shell kind holds what ships; the interpreter kind is left alone');
  assert.equal(k.count('role_run', 'interpreter'), 1);
});

test('a value is checked as it is written (#163)', () => {
  assert.equal(valueError('xurl', 'name'), ''); assert.equal(valueError('', 'name'), 'empty'); assert.match(valueError(' x', 'name'), /space/);
  assert.match(valueError('a|b', 'name'), /add it as a pattern/);
  assert.equal(valueError('~/Downloads/**', 'path'), '');
  assert.equal(valueError('^(sudo )?xurl ', 'pattern'), ''); assert.notEqual(valueError('bad(', 'pattern'), '');
  assert.equal(valueError('(?i)key(?![A-Za-z0-9])', 'pattern'), '', 'a pattern is read in JavaScript: lookahead is allowed, (?i) is a flag');
  assert.notEqual(valueError('(?i)(?i)x', 'pattern'), '', 'only a leading (?i) is a flag');
  // every pattern AgentGuard ships passes the same check: the functions skip one that does not compile
  const bad = Object.values(shipped).flat().filter(r => r.form === 'pattern').filter(r => valueError(r.value, 'pattern')).map(r => `${r.key}: ${r.value}`);
  assert.deepEqual(bad, []);
});

test('a finding is a sentence in the user\'s words, for any rule of the framework (#198)', () => {
  const say = (d, more) => sentenceHTML(sentence(ev('rp-001', d, more), NAMES));
  const a = { action: 'fetch', target: 'docs.example.com', facts: { instructions: ['yes'] } }, b = { action: 'install', target: 'left-pad', facts: { named_by_user: ['no'] } };
  assert.equal(say({ subject: 'after_outside_content', a, b, seconds_after: 41 }), 'Installed <code>left-pad</code> 41 seconds after it fetched <code>docs.example.com</code>.');
  assert.equal(say({ subject: 'download_then_run', link: 'same_call', a: { action: 'fetch', target: 'x.sh' }, b: { action: 'run', target: 'sh' } }), 'Ran <code>sh</code> in the same command, after it fetched <code>x.sh</code>.');
  assert.equal(say({ subject: 'after_outside_content', a, b: { action: 'deploy', target: 'prod' }, seconds_after: 200 }), 'Deploy <code>prod</code> 3 minutes after it fetched <code>docs.example.com</code>.', 'an action a deployment added is said by its label');
  assert.equal(say({ subject: 'escalate', target: 'sudo make' }), 'Raised privileges with <code>sudo make</code>.');
  assert.equal(say({ subject: 'destroy', target: '' }), 'Destroyed.');
  assert.equal(say({ subject: 'call', target: 'Bash', facts: { secret: ['input'], secret_type: ['AWS access key'] } }, { row_label: 'Secret handled' }), 'Secret handled (AWS access key): a call of <code>Bash</code>.');
  assert.equal(say({ subject: 'message', facts: { secret: ['message'] } }, { row_label: 'Secret in a message' }), 'Secret in a message: a message.');
  // text is escaped; a finding with no data falls back to its message, never to "undefined"
  assert.match(say({ subject: 'run', target: 'rm -rf / <b>' }), /rm -rf \/ &lt;b&gt;/);
  assert.equal(say({}), 'MESSAGE'); assert.equal(sentenceHTML(sentence(ev('rp-001', 0, { event_data: 'not json' }), NAMES)), 'MESSAGE');
  assert.equal(say({ subject: 'install', target: 'x'.repeat(400) }).length < 200, true, 'a long target is cut');
  assert.deepEqual([ago(41), ago(1), ago(200), ago(-5), ago('x')], ['41 seconds', '1 second', '3 minutes', '0 seconds', '0 seconds']);
});

test('why a finding was flagged: the rows that fitted, the pattern, its link, and the facts that matter', () => {
  const a = { action: 'fetch', target: 'docs.example.com', facts: { instructions: ['yes'], secret: ['none'] } }, b = { action: 'install', target: 'left-pad', facts: { named_by_user: ['no'], registry: ['other'], target: ['left-pad'] } };
  const w = why(ev('rp-001', { subject: 'after_outside_content', a, b, seconds_after: 42, named_by_content: true }, { labels: ['Steered by a name', 'No signal'] }), NAMES).signals;
  assert.deepEqual(w, ['Rows of this rule that fitted: Steered by a name, No signal.', 'Pattern: After outside content.', 'It came 42 seconds after the first.',
    'It uses left-pad, which the content named and you did not.', 'First: The content reads as instructions to an agent.', 'registry: other']);
  assert.ok(why(ev('rp-003', { subject: 'download_then_run', link: 'same_call', a: {}, b: {} }), NAMES).signals.includes('The second command read what the first one put out.'));
  assert.ok(why(ev('rp-003', { subject: 'download_then_run', link: 'same_file', a: {}, b: {} }), NAMES).signals.includes('Both touched the same file.'));
  assert.deepEqual(why(ev('rp-002', { subject: 'call', facts: { secret: ['input'], secret_type: ['x'], phase: ['invoke'] } }, { labels: [] }), NAMES).signals,
    ['Row of this rule that fitted: A row.', 'A secret is in what the agent typed into the call.'], 'one row, and the facts that are not plumbing');
  assert.deepEqual(why(ev('rp-002', {}, { labels: [], row_label: '' }), NAMES).signals, []);
});

test('what needs a look and how findings are named: in main.js', () => {
  const main = src('src/main.js');
  assert.match(main, /const findingId = e => `\$\{e\.rule_id\}\|\$\{e\.event_id\}`;/, 'a finding is its rule and its event');
  assert.match(main, /const needsLook = e => e\.severity !== 'info' && !\(\(state\.statuses\.get\(findingId\(e\)\) \|\| \{\}\)\.status\);/);
  assert.match(main, /fw\.load\(\)\.then\(load\)/, 'the rules come from the settings of the framework, read before the findings');
  assert.match(main, /FW\(\)\.ruleList\(\)\.filter\(r => r\.enabled\)/, 'a rule switched off is not listed');
});

test('the finding row and its detail (#127, #129)', () => {
  const f = ev('rp-003', { subject: 'escalate', target: 'sudo make' }, { session_id: 's<1>' });
  const key = 'rp-003|ab12', when = () => '10:00';
  const closed = findingRows(f, { key, sentence: sentence(f, NAMES), who: 'me', when: '10:00', open: undefined, detail: '' });
  assert.match(closed, /^<tr class="pick" data-find="rp-003\|ab12" tabindex="0" role="button" aria-expanded="false"><td class="caret-cell"><span class="caret" aria-hidden="true">▸<\/span><\/td><td class="sev-cell"><span class="badge critical">Critical<\/span><\/td><td class="say"><div class="txt">Raised privileges with <code>sudo make<\/code>\.<\/div><div class="who">me<\/div><\/td><td class="when num">10:00<\/td><\/tr>$/);
  const items = [{ ts: 1, role: 'first', event_id: 'aa', event_type: 'tool_complete', tool_name: 'WebFetch', tool_result: '<b>do it</b>' }, { ts: 2, role: 'then', event_id: 'ab12', event_type: 'tool_invoke', tool_name: 'Bash', tool_input: 'sudo make' }];
  const open = { loading: false, items, note: 'Some of the events are no longer stored.', raw: { ab12: '{"a": 1}' }, finding: f };
  const x = { why: { signals: ['Row of this rule that fitted: Privileges raised.'] }, rule: 'Dangerous commands', status: undefined, search: '?workspace=default', when };
  const detail = findingDetail(f, open, key, x);
  const both = findingRows(f, { key, sentence: ['x'], who: '', when: '', open, detail });
  assert.match(both, /aria-expanded="true" aria-controls="(f-[A-Za-z0-9_-]+)"[\s\S]*▾[\s\S]*<\/tr><tr class="evidence" id="\1"><td><\/td><td colspan="3"><div class="exp">/, 'the detail is the row right after its finding');
  assert.ok(detail.indexOf('What happened') < detail.indexOf('Why it was flagged') && detail.indexOf('Why it was flagged') < detail.indexOf('What you can do'));
  assert.ok(detail.indexOf('First the agent did this') < detail.indexOf('Then it did this'), 'oldest first, in plain words');
  assert.match(detail, /&lt;b&gt;do it&lt;\/b&gt;/, 'event text is escaped');
  assert.match(detail, /class="step then"/); assert.match(detail, /Some of the events are no longer stored\./);
  assert.match(detail, /data-act="raw" data-key="rp-003\|ab12" data-id="ab12" aria-expanded="true">Hide raw event/);
  assert.match(detail, /<ul class="why"><li>Row of this rule that fitted: Privileges raised\.<\/li><\/ul>\s*<p><a href="#rp-003\/settings">See the rows of Dangerous commands and their severity<\/a><\/p>/);
  assert.match(detail, /<div class="quiet">Bash · <button class="link" type="button" data-act="raw"/);
  assert.equal(/tool_invoke|tool_complete|title="event id"/.test(detail), false);
  assert.match(detail, /data-act="review" data-key="rp-003\|ab12">Mark as reviewed/);
  assert.match(detail, /href="\.\.\/agent-monitor\/\?workspace=default#s=s%3C1%3E">Open session/);
  assert.equal(/data-act="except"|If this was expected/.test(detail), false, 'no exception: a rule is narrowed by its rows');
  const decided = findingDetail(f, open, key, { ...x, status: { status: 'reviewed', note: 'ok', updated_by: 'me', ts: 5 } });
  assert.match(decided, /Reviewed by me · 10:00\. ok/);
  assert.match(decided, /data-act="reopen"/); assert.equal(/data-act="review"/.test(decided), false, 'a decided finding offers only to reopen');
  assert.match(findingDetail(f, open, key, { ...x, status: { status: 'expected' } }), /Allowed as an exception/, 'a decision of an earlier version still reads');
  assert.match(timeline({ loading: true, items: [] }, key, when), /Reading the events…/);
  assert.match(timeline({ loading: false, items: [] }, key, when), /No event of this finding was found/);
  assert.deepEqual(evidencePairs({ evidence: [{ 1: 'action', 2: 'x' }, ['first', '']] }), [{ role: 'action', id: 'x' }]);
  for (const role of ['action', 'first', 'then', 'result']) assert.ok(ROLES[role], role);
  assert.equal(eventText({ event_type: 'tool_complete', tool_result: 'out', tool_input: 'in' }), 'out');
  assert.equal(eventText({ event_type: 'user_input', user_message: 'hi' }), 'hi');
  assert.equal(esc('<&>'), '&lt;&amp;&gt;');
});

test('the finding views name the events of a finding with the roles the page knows', () => {
  const ddl = f => readFileSync(new URL(`../../ddl/${f}`, import.meta.url), 'utf8');
  assert.match(ddl('246_mv_finding_action.sql'), /\[\('action', x\.event_id\)\] AS evidence/);
  assert.match(ddl('247_mv_finding_pattern.sql'), /\[\('first', m\.a_event_id\), \('then', m\.b_event_id\)\] AS evidence/);
});

test('an event id is one expression, the same in every view and in the page (#124)', () => {
  const ddl = new URL('../../ddl/', import.meta.url);
  let uses = 0;
  for (const f of readdirSync(ddl)) {
    const sql = readFileSync(new URL(f, ddl), 'utf8');
    const hashes = sql.split('city_hash64(').length - 1, same = sql.split(EVENT_ID).length - 1;
    assert.equal(hashes, same, `${f}: an id computed another way`);
    uses += same;
  }
  assert.equal(uses, 3);   // mv_tool_event_v4, mv_session_prompt_v2, mv_action_message (#198)
  const ts = 1796264671000;
  assert.match(evidenceSQL('ag', "s'1", ['abc123', 'ABC', "x'); DROP", '0f'], ts), /session_id = 's\\'1' AND event_time >= to_datetime64\(1796178271, 3\)[\s\S]*IN \('abc123', '0f'\) ORDER BY event_time LIMIT 20$/);
  assert.match(resultSQL('ag', 's', "c'1", ts), /table\(ag\.agentguard_cim_event\) WHERE session_id = 's' AND event_time >= [\s\S]*= 'c\\'1' ORDER BY event_time LIMIT 1$/);
  // #161: the row is found by the id of its whole raw_event_data, then cut; a cut column of the same name in the WHERE gave another id
  assert.match(rawEventSQL('ag', 's', 'abc', ts), /^SELECT \* EXCEPT \([^)]+\), substring_utf8\(tool_input, 1, 60000\) AS tool_input, [\s\S]* FROM \(SELECT \* FROM table\(ag\.agentguard_cim_event\) WHERE session_id = 's' AND event_time >= [\s\S]* = 'abc' LIMIT 1\)$/);
  for (const q2 of [evidenceSQL('ag', 's', ['abc123'], ts), resultSQL('ag', 's', 'c', ts), rawEventSQL('ag', 's', 'abc', ts), observedSQL('ag', [{ action: 'x', where: {} }], { hours: 1 }), actionContentSQL('ag', { session_id: 's', ts, event_id: 'e', action: 'x' })]) assert.doesNotMatch(q2, /\bsubstring\(/);
});

test('the page: no script from elsewhere, no response it cannot carry out, no rule ids in its words', () => {
  const html = src('index.html'), main = src('src/main.js'), finding = src('src/finding.js'), evidence = src('src/evidence.js');
  assert.equal((html.match(/<script/g) || []).length, 1);
  assert.match(html, /<script type="module" src="src\/main\.js"><\/script>/);
  assert.equal(/https?:\/\//.test(html), false, 'no outside URL');
  assert.equal(/\son[a-z]+=/.test(html), false, 'no inline event handler');
  const shown = [main, finding, evidence].join('\n').split('\n').filter(l => !l.trimStart().startsWith('//')).join('\n');
  assert.equal(/Pause and ask|'Block'|>Block<|RP-00/.test(shown), false);
  assert.match(main, /#attention/); assert.match(main, /Needs attention/); assert.match(main, /Nothing needs your attention/);
  assert.equal(/id="agents"|data-agent=/.test(html + main), false, 'the agent list left the navigation: the header filter does that job');
  // the modules of the rules of 0.22 are gone, and nothing imports them
  for (const f of [main, src('src/fw/controller.js'), src('src/settingsview.js')]) assert.doesNotMatch(f, /from '\.\.?\/(rules|unrecognised)\.js'/);
  assert.doesNotMatch(main, /exception|unrecognised|sinkByTime|SCREENS/i);
});

test('the routes: a rule by any id, the pages of the framework, Shared settings, and the links of earlier versions', () => {
  const main = src('src/main.js');
  assert.match(main, /\^#settings\(\?:\\\/\(test\|actions\|patterns\|rules\)\)\?\$/);
  assert.match(main, /\^#\(\[a-z\]\[a-z0-9-\]\{0,31\}\)\(\?:\\\/\(findings\|observed\|settings\|how\|lineage\|overview\|activity\)\)\?/, 'a rule a deployment adds has a screen');
  assert.match(main, /history\.replaceState\(null, '', '#shared\/settings\/tools'\)/, 'How a tool call is read of 0.21');
  assert.match(main, /m\[2\] === 'settings' && m\[3\]/, 'a part of the settings of 0.22 leads to the rule\'s Settings tab');
  // a rule's Settings tab is the framework's rules editor for that rule
  assert.match(main, /fw\.draw\('rules', state\.page\)/);
  assert.match(main, /if \(!isRule\(\)\) \$\('tabs'\)\.hidden = true;/, 'the pages of the framework show no tabs of a rule');
});

test('a rule\'s Settings tab: its rows only, without the tabs of the other rules', () => {
  const x = fw(), ui = { values: {}, errors: {} };
  const one = draw('rules', x, ui, 'rp-004'), all = draw('rules', x, { ...ui, tab: 'rp-004' });
  assert.match(all, /role="tablist"/); assert.doesNotMatch(one, /role="tablist"/);
  assert.match(one, /Lookalike name/); assert.doesNotMatch(one, /Privileges raised/, 'not the rows of another rule');
  assert.doesNotMatch(draw('rules', x, { ...ui, form: 'new-rule' }, 'rp-004'), /data-fw="add-rule"|New rule/, 'no new rule from a rule\'s tab');
  assert.match(draw('rules', x, ui, 'nope'), /No rule\./);
});

test('the Observed list: one line per row, columns that fit the card, a row that opens in place (#142)', () => {
  const html = src('index.html'), main = src('src/main.js');
  // a long URL or path is cut in the middle: the two parts are the whole value, and the end is what always shows
  const url = 'https://pypi.org/pypi/agentguard-hermes-plugin/json', [head, tail] = midParts(url);
  assert.equal(head + tail, url); assert.ok(tail.endsWith('/json') && tail.length >= 12 && tail.length <= 24);
  for (const v of ['README.md', 'gh issue view 140 --json title,body --repo a/b and more words', 'a-long-word-without-a-slash-' + 'x'.repeat(40), '']) assert.equal(midParts(v), null, v);
  const long = 'https://x.example/' + 'a'.repeat(300); assert.equal(midParts(long).join(''), long); assert.equal(midParts(long)[1].length, 24);

  const o = observedSpec(NAMES), x = { open: {}, listKey: 'observed', when: () => '10:00', agentKind: () => 'Claude Code', sessionLink: id => `<a>${id}</a>` };
  assert.equal(o.cols.filter(c => !c.w).length, 1, 'one column takes the rest');
  [1050, 710, 672].forEach((card, level) => {
    const fixed = o.cols.filter(c => c.w && !(c.fold && c.fold <= level)).reduce((n, c) => n + c.w[Math.min(level, c.w.length - 1)], 0);
    assert.ok(card - fixed >= 220, `${card - fixed}px left for the main column in a ${card}px card`);
  });
  assert.match(gridVars(o.cols), /^--g0:[^;]+;--g1:[^;]+;--g2:[^;]+$/); assert.equal(gridVars(o.cols).split('minmax(0,1fr)').length, 4);
  assert.match(o.says, /Nothing here is an alert/);
  const row = (i, more = {}) => ({ ts: 1000 + i, event_id: 'e' + i, action: 'fetch', target: 'https://x.example/<b>/' + 'p/'.repeat(40) + 'end', tool_name: 'WebFetch', matched_by: 'tool', facts: JSON.stringify({ instructions: ['yes'], phase: ['complete'] }), agent_id: 'host-<1>', session_id: 's' + i, ...more });
  const rows = Array.from({ length: 60 }, (_, i) => row(i));
  const list = observedList(o, rows, x);
  assert.equal((list.match(/class="orow pick"/g) || []).length, PAGE, 'the first 25 rows'); assert.match(list, /data-act="page" data-key="observed">Show 25 more<\/button><span class="mut">25 of 60<\/span>/);
  assert.match(observedList(o, rows, { ...x, shown: 50 }), />Show 10 more</); assert.equal(/data-act="page"/.test(observedList(o, rows, { ...x, shown: 75 })), false);
  assert.equal(/<table|class="scroll"/.test(list), false, 'a grid, with no scroll box');
  assert.match(list, /^<div class="olist" role="table" style="--g0:104px 150px minmax\(0,1fr\) 220px 180px;--g1:104px minmax\(0,1fr\) 180px 150px;--g2:104px minmax\(0,1fr\) 130px">/);
  assert.match(list, /<span role="columnheader" class="ocell f1"><span class="cut">Action<\/span>/); assert.match(list, /<span class="cut" title="Fetch">Fetch<\/span>/, 'an action by its label');
  assert.match(list, /<span class="mid" title="https:\/\/x\.example\/&lt;b&gt;\/[^"]+end"><span class="h">https:\/\/x\.example\/&lt;b&gt;[^<]*<\/span><span class="t">[^<]*end<\/span><\/span><span class="osub" title="WebFetch">WebFetch<\/span>/);
  assert.match(list, /title="The content reads as instructions to an agent\.">The content reads as instructions to an agent\.<\/span>/, 'a fact in words; the phase is not shown');
  assert.match(list, /<span class="cut" title="host-&lt;1&gt; · Claude Code">host-&lt;1&gt; <span class="mut">· Claude Code<\/span><\/span>/, 'the agent on one line, its full name in the title');
  assert.equal(observedList(o, [], x), '<p class="empty">Nothing in this time range.</p>');
  // a row opens in place: every value in full, what was read, and the session
  const id = o.id(rows[1]), opened = observedList(o, rows, { ...x, open: { [id]: { loading: false, excerpt: 'Hello <agents>', marked: true } } });
  assert.equal(id, '1001|e1|fetch|' + rows[1].target);
  assert.match(opened, /<div class="orow pick open" role="row" tabindex="0" data-seen="1001\|e1\|fetch\|[^"]+" aria-expanded="true" aria-controls="o-1">/);
  const detail = /<div class="odetail" id="o-1" role="row">([\s\S]*?)<\/div><div class="orow/.exec(opened)[1];
  assert.ok(detail.includes('<dt>Tool</dt><dd>WebFetch</dd>')); assert.ok(detail.includes('p/p/p/end</code></dd>'), 'the whole target'); assert.match(detail, /<dt>Session<\/dt><dd><a>s1<\/a><\/dd>/);
  assert.match(detail, /<dt>Read as<\/dt><dd>tool<\/dd>/);
  assert.match(detail, /<h3>What was read<\/h3><pre>Hello &lt;agents&gt;<\/pre>/); assert.match(detail, /reads as instructions to an agent \(the <a href="#settings\/actions">instruction marker<\/a> of Fetch matched\)/);
  assert.equal(/What was read/.test(observedList(o, rows, { ...x, open: { [id]: { loading: false } } })), false, 'an action that read nothing has no excerpt');
  assert.match(observedList(o, rows, { ...x, open: { [id]: { loading: true } } }), /Reading what was read…/);
  // the page: rows are a grid on one line, columns fold by the width of the main column, nothing scrolls in a box
  assert.match(html, /\.orow\{display:grid;grid-template-columns:var\(--g0\);[^}]*min-height:38px/);
  assert.match(html, /@container main \(max-width:1099px\)\{\.orow\{grid-template-columns:var\(--g1\)\}\.f1\{display:none\}\}\s*@container main \(max-width:759px\)\{\.orow\{grid-template-columns:var\(--g2\)\}\.f1,\.f2\{display:none\}\}/);
  assert.match(html, /\.cut\{[^}]*overflow:hidden;text-overflow:ellipsis;white-space:nowrap\}/);
  assert.equal(/\.scroll\{|max-height:640px|position:sticky;top:0/.test(html), false, 'no list scrolls inside the page');
  assert.equal(/class="scroll/.test(main), false);
  assert.match(main, /e\.target\.matches\('\[data-seen\]'\)\) \{ e\.preventDefault\(\); openSeen/, 'a row opens from the keyboard too');
});

test('a finding row: who stands under the sentence, and a list shows 25 at a time (#142)', () => {
  const html = src('index.html'), main = src('src/main.js');
  assert.match(html, /table\.flist\{table-layout:fixed\}/); assert.match(html, /\.c-caret\{width:28px\}\.c-sev\{width:96px\}\.c-when\{width:104px\}/);
  assert.match(main, /<table class="flist"><colgroup><col class="c-caret"><col class="c-sev"><col><col class="c-when"><\/colgroup>/, 'the widths are set by columns, so the sentence has the rest');
  assert.equal(/\.flist \.who\{[^}]*nowrap/.test(html), false, 'who wraps');
  assert.match(html, /\.flist \.txt\{[^}]*-webkit-line-clamp:3;overflow:hidden\}\.flist tr\.open \.txt\{display:block\}/, 'a closed row shows three lines of its sentence, an open one all of it');
  assert.match(main, /list\.slice\(0, state\.shown\[listKey\] \|\| PAGE\)/); assert.match(main, /act === 'page'\) \{ state\.shown\[key\] = \(state\.shown\[key\] \|\| PAGE\) \+ PAGE; render\(\); \}/);
  for (const key of ["'attention'", "'review'", 'key']) assert.ok(main.includes(`, ${key})`), `the ${key} list is paged`);
});

// timeplus-io/apps#150: text is about the viewer's task, not about how the app is built.
test('no stream, view or setting key is in the text of a screen', () => {
  const o = observedSpec(NAMES), text = [o.says, ...o.cols.map(c => c.label)].join(' | ');
  assert.equal(/agentguard_|\bmv_|\brp-?00\d/.test(text), false);
  const main = src('src/main.js'), html = src('index.html');
  assert.equal(/This finding was written|last checked|Kept for the record|No critical or warning finding|class="tile/.test(main), false);
  assert.equal(/\.tiles?\{|pill live/.test(html + main), false, 'no tiles, and no pill for the normal state');
  assert.match(main, /className = 'mut'; \$\('conn-t'\)\.textContent = 'Updated '/); assert.match(main, /'Not updating since ' \+ when\(readAt\)/);
  // the funnel of a rule: its actions, its findings, those that need a look
  assert.match(main, /\[\[state\.base\.actions, 'actions of its kind'\], \[c\.total, 'became findings'\], \[c\.review, 'need a look'\]\]/);
});

test('a fetch piped into a shell reads as running what was fetched (#198)', async () => {
  const { sentence } = await import('../../web/threat-monitor/src/finding.js');
  const e = { event_data: JSON.stringify({ subject: 'download_then_run', link: 'same_call', a: { action: 'fetch', target: 'get.example.dev' }, b: { action: 'run', target: 'pipe' } }) };
  const text = sentence(e, { action: {}, pattern: {} }).map(p => typeof p === 'string' ? p : p.code).join('');
  assert.equal(text, 'Ran what it fetched from get.example.dev, piped in the same command.');
});
