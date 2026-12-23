// Unit tests of the Threat Monitoring page's logic (timeplus-io/apps#120, #124, #127, #129, on the rule framework
// since #198, its new results since #217): the SQL it sends, the settings model, the sentence and the detail of a finding, and the Observed
// list. The findings themselves are checked live by `make test-findings`.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { q, ident, findingsSQL, statusSQL, setStatusSQL, contextSQL, agentsSQL, baselineSQL, observedSQL, actionContentSQL, viewsSQL,
  EVENT_ID, evidenceSQL, resultSQL, invokeSQL, rawEventSQL, failedCallsSQL } from '../../web/threat-monitor/src/queries.js';
import { ago, sentence, why, observedOf, observedSpec } from '../../web/threat-monitor/src/finding.js';
import { observedList, midParts, gridVars, PAGE } from '../../web/threat-monitor/src/observed.js';
import { esc, sentenceHTML, evidencePairs, findingRows, findingDetail, timeline, ROLES, eventText } from '../../web/threat-monitor/src/evidence.js';
import { Framework } from '../../web/threat-monitor/src/fw/model.js';
import { draw } from '../../web/threat-monitor/src/fw/view.js';
import * as R from '../../rules/rules.mjs';
import { seeds } from './fixtures/seeds.mjs';

const manifest = readFileSync(new URL('../../manifest.yaml', import.meta.url), 'utf8');
const src = f => readFileSync(new URL(`../../web/threat-monitor/${f}`, import.meta.url), 'utf8');
const fw = () => new Framework(seeds());
const NAMES = { action: { fetch: 'Fetch', install: 'Install', deploy: 'Deploy' }, pattern: { after_outside_content: 'After outside content', download_then_run: 'Download then run' } };
const ev = (rule, data, more = {}) => ({ rule_id: rule, ts: 1796264671000, severity: 'critical', agent_id: 'a', session_id: 's1', tool_name: 'Bash', message: 'MESSAGE', event_id: 'ab12', row_label: 'A row',
  evidence: [['run', 'ab12']], event_data: JSON.stringify(data), ...more });
// event_data as mv_security_event writes it (#217): the path of the match, first to last, and the facts of each step
const match = (steps, more = {}) => ({ pattern: 'p', patterns: ['p'], matches: 1, call_id: '', ...more,
  path: steps.map(([action], i) => [`e${i + 1}`, action, 1]),
  seen: Object.fromEntries(steps.flatMap(([, facts], i) => Object.entries(facts || {}).map(([k, v]) => [`${i + 1}.${k}`, v]))) });

test('values are quoted, names are checked, reads are bounded', () => {
  assert.equal(q("a'b\\c"), "'a\\'b\\\\c'");
  assert.throws(() => ident('ag; DROP'), /bad name/);
  const f = { hours: 24, agent: "x' OR 1=1 --" }, list = [{ action: "fe'tch", needs: ["inst'ructions=y'es"] }, { action: 'install', needs: [] }];
  for (const sql of [findingsSQL('ag', f), contextSQL('ag', f), agentsSQL('ag', f), statusSQL('ag'), baselineSQL('ag', list, f), observedSQL('ag', list, f)]) {
    assert.ok(sql.includes('table(ag.'), 'bounded read');
    assert.ok(!sql.includes("x' OR") && !sql.includes("fe'tch"), 'the agent filter and the actions are quoted');
  }
  assert.match(findingsSQL('ag', { hours: 99999 }), /add_hours\(now\(\), -720\)/, 'the range is capped');
  assert.throws(() => viewsSQL('ag', ['x y']), /bad name/);
});

test('the findings: one per rule and event, the most serious row first (#198)', () => {
  const sql = findingsSQL('ag', { hours: 24 });
  assert.match(sql, /FROM table\(ag\.agentguard_security_events\) WHERE detected_at > add_hours\(now\(\), -24\)\) AS x/);
  assert.match(sql, /GROUP BY x\.rule_id, x\.event_id ORDER BY ts DESC LIMIT 1000$/);
  assert.match(sql, /multi_if\(severity = 'critical', 3, severity = 'warning', 2, 1\) \* 10000000000000 \+ to_unix_timestamp64_milli\(detected_at\) AS r/);
  for (const c of ['severity', 'row_id', 'row_label', 'subject', 'event_data', 'evidence']) assert.ok(sql.includes(`arg_max(x.${c}, x.r) AS ${c}`), c);
  assert.match(sql, /group_uniq_array\(x\.row_label\) AS labels, count\(\) AS fitted/);
  assert.match(findingsSQL('ag', { hours: 24 }, 99999), /LIMIT 2000$/);
  // the columns it reads are written by the finding views
  for (const c of ['agent_type', 'row_id', 'row_label', 'subject']) assert.match(readFileSync(new URL('../../ddl/115_agentguard_security_events.sql', import.meta.url), 'utf8'), new RegExp(`\\b${c}\\b`), c);
});

test('the actions a rule is about: what the Observed tab lists and the funnel counts (#198, #217)', () => {
  const f = { hours: 24 }, list = [{ action: 'result', needs: ['instructions=yes', 'agent_file!=yes'] }, { action: 'any', needs: ['secret=yes'] }, { action: 'install', needs: [] }];
  assert.match(baselineSQL('ag', list, f), /^SELECT count\(\) AS actions, count_distinct\(session_id\) AS sessions FROM table\(ag\.agentguard_action\) WHERE \(\(\(action = 'result' OR has\(groups, 'result'\)\) AND has\(facts\['instructions'\], 'yes'\) AND NOT has\(facts\['agent_file'\], 'yes'\)\) OR \(true AND has\(facts\['secret'\], 'yes'\)\) OR \(\(action = 'install' OR has\(groups, 'install'\)\)\)\) AND event_time > /);
  // its target is the fact target (#217)
  assert.match(observedSQL('ag', list, f), /event_id, action, segment, substring_utf8\(array_string_concat\(facts\['target'\], ', '\), 1, 300\) AS target, tool_name, matched_by, facts, agent_id, agent_type, session_id FROM table\(ag\.agentguard_action\)[\s\S]* ORDER BY event_time DESC LIMIT 200$/);
  assert.match(baselineSQL('ag', [], f), /WHERE false AND/, 'a rule with no pattern counts nothing');
  // the text of the event, from agentguard_tool_event by its id: what came back on a result, what the call holds on a call
  assert.match(actionContentSQL('ag', { session_id: "s'1", ts: 1796264671000, event_id: "e'1", action: 'fetch' }),
    /^SELECT substring_utf8\(multi_if\(event_type = 'tool_complete', result_text, command != '', command, content != '', content, tool_args_flat\), 1, 1200\) AS excerpt, event_type FROM table\(ag\.agentguard_tool_event\) WHERE session_id = 's\\'1' AND event_time >= [\s\S]* AND event_id = 'e\\'1' AND multi_if\([^)]*\) != '' LIMIT 1$/);
  // what each shipped rule is about: what its patterns start from; a pattern of one step on an action of its own lists
  // every action of that kind, one on a group or a neutral action keeps its facts
  const x = fw(), of = id => observedOf(x, id);
  assert.deepEqual(of('rp-004'), [{ action: 'install', needs: [] }]);
  assert.deepEqual(of('rp-001'), [{ action: 'result', needs: ['agent_file!=yes', 'instructions=yes', 'of=fetch', 'outcome=ran'] }, { action: 'result', needs: ['of=fetch', 'outcome=ran'] }], 'a page: what was fetched');
  assert.deepEqual(of('rp-002'), [{ action: 'any', needs: ['secret=yes'] }, { action: 'read_secrets', needs: [] }], 'any action with a secret, not every action');
  assert.deepEqual(of('rp-003').map(o => o.action), ['run', 'weaken_guard', 'change_startup', 'read_secrets', 'destroy']);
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

test('a finding is a sentence in the user\'s words, for any rule of the framework (#198, #217)', () => {
  const say = (d, more) => sentenceHTML(sentence(ev('rp-001', d, more), NAMES));
  const page = ['result', { of: ['fetch'], target: ['docs.example.com'], instructions: ['yes'], names: ['left-pad'] }];
  assert.equal(say(match([page, ['install', { target: ['left-pad'], named_by_user: ['no'] }]])), 'Installed <code>left-pad</code> after it fetched <code>docs.example.com</code>.');
  assert.equal(say(match([['fetch', { target: ['x.sh'] }], ['deploy', { target: ['prod'] }]])), 'Deploy <code>prod</code> after it fetched <code>x.sh</code>.', 'an action a deployment added is said by its label');
  assert.equal(say(match([['escalate', { target: ['sudo make'] }]])), 'Raised privileges with <code>sudo make</code>.');
  assert.equal(say(match([['destroy', {}]])), 'Destroyed.');
  assert.equal(say(match([['call', { secret: ['yes'], secret_type: ['AWS access key'] }]]), { row_label: 'Secret seen' }), 'Secret seen (AWS access key): a call of <code>Bash</code>.');
  assert.equal(say(match([['message', { secret: ['yes'] }]]), { row_label: 'Secret seen' }), 'Secret seen: a message.');
  assert.equal(say(match([page]), { row_label: 'Instructions seen', tool_name: 'WebFetch' }), 'Instructions seen: a page fetched from <code>docs.example.com</code>.');
  assert.equal(say(match([['result', { of: ['read_secrets'], reads: ['.env'], secret: ['yes'], secret_type: ['OpenAI API key', 'Key = value secret'] }]]), { row_label: 'Secret seen' }),
    'Secret seen (OpenAI API key): what a call of <code>Bash</code> returned from <code>.env</code>.', 'a result: what returned it');
  // text is escaped; a finding with no data falls back to its subject, then its message, never to "undefined"
  assert.match(say(match([['run', { target: ['rm -rf / <b>'] }]])), /rm -rf \/ &lt;b&gt;/);
  assert.equal(say({}, { subject: 'install' }), 'Installed.');
  assert.equal(say({}, { subject: '' }), 'MESSAGE'); assert.equal(sentenceHTML(sentence(ev('rp-001', 0, { event_data: 'not json', subject: '' }), NAMES)), 'MESSAGE');
  assert.equal(say(match([['install', { target: ['x'.repeat(400)] }]])).length < 200, true, 'a long target is cut');
  assert.deepEqual([ago(41), ago(1), ago(200), ago(-5), ago('x')], ['41 seconds', '1 second', '3 minutes', '0 seconds', '0 seconds']);
});

test('a sentence without a target ends on no loose word (#217)', () => {
  const say = (d, more) => sentenceHTML(sentence(ev('rp-002', d, more), NAMES)), seen = { row_label: 'Secret seen' };
  const alone = { fetch: 'Fetched', run: 'Ran', install: 'Installed', send: 'Sent data', post: 'Posted data', push: 'Pushed', read_secrets: 'Read secrets', change_startup: 'Changed a startup file',
    weaken_guard: 'Weakened the guard', escalate: 'Raised privileges', destroy: 'Destroyed', deploy: 'Deploy' };
  for (const [action, words] of Object.entries(alone)) {
    for (const facts of [{}, { target: [] }, { target: [''] }]) assert.equal(say(match([[action, facts]])), words + '.', action);
    // as either step of a match of two
    assert.equal(say(match([['fetch', { target: ['x.sh'] }], [action, {}]])), `${words} after it fetched <code>x.sh</code>.`, action);
    assert.equal(say(match([[action, {}], ['destroy', { target: ['/data'] }]])), `Destroyed <code>/data</code> after it ${words[0].toLowerCase()}${words.slice(1)}.`, action);
  }
  assert.equal(say(match([['read_secrets', { target: ['.env'] }]])), 'Read secrets in <code>.env</code>.', 'with a file, the file is named');
  assert.equal(say(match([['result', { of: ['read_secrets'] }], ['send', {}]])), 'Sent data after it got a result.');
  assert.equal(say(match([['run', { source: ['fetch'] }]])), 'Ran what it fetched.');
  // a call, a page and a result with neither a target nor a tool: no empty name
  const none = { ...seen, tool_name: '' };
  assert.equal(say(match([['call', {}]]), none), 'Secret seen: a tool call.');
  assert.equal(say(match([['result', { of: ['fetch'] }]]), none), 'Secret seen: a fetched page.');
  assert.equal(say(match([['result', { of: ['run'] }]]), none), 'Secret seen: what a tool call returned.');
  assert.equal(say(match([['result', { of: ['read_secrets'], reads: ['.env'] }]]), none), 'Secret seen: what a tool call returned from <code>.env</code>.');
});

test('why a finding was flagged: the patterns that matched, the name the content gave, and the facts that matter', () => {
  const page = ['result', { of: ['fetch'], outcome: ['ran'], target: ['docs.example.com'], instructions: ['yes'], names: ['left-pad'], secret: ['no'] }];
  const steered = match([page, ['install', { target: ['left-pad'], named_by_user: ['no'], registry: ['other'] }]], { matches: 2 });
  assert.deepEqual(why(ev('rp-001', steered, { labels: ['Steered by a name', 'Instructions seen'] }), NAMES).signals,
    ['Patterns of this rule that matched: Steered by a name, Instructions seen.', 'It matched 2 times on this event.',
      'It uses left-pad, which the content named and you did not.', 'First: The content reads as instructions to an agent.', 'registry: other']);
  // a fact of the first step has a colon of its own: the line has one, not two
  const hosted = match([['result', { of: ['fetch'], outcome: ['ran'], host: ['docs.example.invalid'], instructions: ['yes'] }], ['run', { target: ['make'] }]]);
  assert.deepEqual(why(ev('rp-001', hosted, { labels: [] }), NAMES).signals.filter(l => /^First/.test(l)), ['First, host: docs.example.invalid', 'First: The content reads as instructions to an agent.']);
  // the name as the content wrote it: capitals are ignored for a package, and only there
  const said = (name, action, target) => why(ev('rp-001', match([['result', { of: ['fetch'], names: [name] }], [action, { target: [target], named_by_user: ['no'] }]]), { labels: [] }), NAMES).signals.filter(l => /which the content named/.test(l));
  assert.deepEqual(said('Lucide-Static', 'install', 'lucide-static'), ['It uses lucide-static, which the content named (as Lucide-Static) and you did not.']);
  assert.deepEqual(said('~/.AWS/credentials', 'read_secrets', '~/.aws/credentials'), []);
  // a name the user gave is not said to come from the content
  const asked = match([page, ['install', { target: ['left-pad'], named_by_user: ['yes'] }]]);
  assert.ok(!why(ev('rp-001', asked, { labels: [] }), NAMES).signals.some(l => /which the content named/.test(l)));
  assert.deepEqual(why(ev('rp-002', match([['call', { secret: ['yes'], secret_type: ['x'], call_id: ['c1'] }]]), { labels: [], row_label: 'Secret seen' }), NAMES).signals,
    ['Pattern of this rule that matched: Secret seen.', 'secret: yes'], 'one pattern, and the facts that are not plumbing');
  assert.ok(why(ev('rp-003', match([['run', { source: ['fetch'] }]]), { labels: [] }), NAMES).signals.includes('What it ran came from a fetch.'));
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
  const f = ev('rp-003', match([['escalate', { target: ['sudo make'] }]]), { session_id: 's<1>' });
  const key = 'rp-003|ab12', when = () => '10:00';
  const closed = findingRows(f, { key, sentence: sentence(f, NAMES), who: 'me', when: '10:00', open: undefined, detail: '' });
  assert.match(closed, /^<tr class="pick" data-find="rp-003\|ab12" tabindex="0" role="button" aria-expanded="false"><td class="caret-cell"><span class="caret" aria-hidden="true">▸<\/span><\/td><td class="sev-cell"><span class="badge critical">Critical<\/span><\/td><td class="say"><div class="txt">Raised privileges with <code>sudo make<\/code>\.<\/div><div class="who">me<\/div><\/td><td class="when num">10:00<\/td><\/tr>$/);
  const items = [{ ts: 1, role: 'first', event_id: 'aa', event_type: 'tool_complete', tool_name: 'WebFetch', tool_result: '<b>do it</b>' }, { ts: 2, role: 'then', event_id: 'ab12', event_type: 'tool_invoke', tool_name: 'Bash', tool_input: 'sudo make' }];
  const open = { loading: false, items, note: 'Some of the events are no longer stored.', raw: { ab12: '{"a": 1}' }, finding: f };
  const x = { why: { signals: ['Pattern of this rule that matched: Startup changed.'] }, rule: 'Dangerous commands', status: undefined, search: '?workspace=default', when };
  const detail = findingDetail(f, open, key, x);
  const both = findingRows(f, { key, sentence: ['x'], who: '', when: '', open, detail });
  assert.match(both, /aria-expanded="true" aria-controls="(f-[A-Za-z0-9_-]+)"[\s\S]*▾[\s\S]*<\/tr><tr class="evidence" id="\1"><td><\/td><td colspan="3"><div class="exp">/, 'the detail is the row right after its finding');
  assert.ok(detail.indexOf('What happened') < detail.indexOf('Why it was flagged') && detail.indexOf('Why it was flagged') < detail.indexOf('What you can do'));
  assert.ok(detail.indexOf('First the agent did this') < detail.indexOf('Then it did this'), 'oldest first, in plain words');
  assert.match(detail, /&lt;b&gt;do it&lt;\/b&gt;/, 'event text is escaped');
  assert.match(detail, /class="step then"/); assert.match(detail, /Some of the events are no longer stored\./);
  assert.match(detail, /data-act="raw" data-key="rp-003\|ab12" data-id="ab12" aria-expanded="true">Hide raw event/);
  assert.match(detail, /<ul class="why"><li>Pattern of this rule that matched: Startup changed\.<\/li><\/ul>\s*<p><a href="#rp-003\/settings">See the patterns of Dangerous commands and their severity<\/a><\/p>/);
  assert.match(detail, /<div class="quiet">Bash · <button class="link" type="button" data-act="raw"/);
  assert.equal(/tool_invoke|tool_complete|title="event id"/.test(detail), false);
  assert.match(detail, /data-act="review" data-key="rp-003\|ab12">Mark as reviewed/);
  assert.match(detail, /href="\.\.\/agent-monitor\/\?workspace=default#s=s%3C1%3E">Open session/);
  assert.equal(/data-act="except"|If this was expected/.test(detail), false, 'no exception: a rule is narrowed by its patterns');
  const decided = findingDetail(f, open, key, { ...x, status: { status: 'reviewed', note: 'ok', updated_by: 'me', ts: 5 } });
  assert.match(decided, /Reviewed by me · 10:00\. ok/);
  assert.match(decided, /data-act="reopen"/); assert.equal(/data-act="review"/.test(decided), false, 'a decided finding offers only to reopen');
  assert.match(findingDetail(f, open, key, { ...x, status: { status: 'expected' } }), /Allowed as an exception/, 'a decision of an earlier version still reads');
  assert.match(timeline({ loading: true, items: [] }, key, when), /Reading the events…/);
  assert.match(timeline({ loading: false, items: [] }, key, when), /No event of this finding was found/);
  // the evidence of a finding is (action, event_id), first to last (#217): one step is the action, or the result; two are first and then
  assert.deepEqual(evidencePairs({ evidence: [{ 1: 'run', 2: 'x' }, ['fetch', '']] }), [{ id: 'x', action: 'run', role: 'action' }]);
  assert.deepEqual(evidencePairs({ evidence: [['result', 'r']] }), [{ id: 'r', action: 'result', role: 'result' }]);
  assert.deepEqual(evidencePairs({ evidence: [['result', 'a'], ['install', 'b'], ['run', 'c']] }).map(p => p.role), ['first', 'then', 'then']);
  for (const role of ['action', 'first', 'then', 'result']) assert.ok(ROLES[role], role);
  assert.equal(eventText({ event_type: 'tool_complete', tool_result: 'out', tool_input: 'in' }), 'out');
  assert.equal(eventText({ event_type: 'user_input', user_message: 'hi' }), 'hi');
  assert.equal(esc('<&>'), '&lt;&amp;&gt;');
});

test('the finding views name the events of a finding with the roles the page knows (#217)', () => {
  const ddl = f => readFileSync(new URL(`../../ddl/${f}`, import.meta.url), 'utf8');
  // the path of the match that set the severity, (event_id, action, segment) first to last; written for the page as (action, event_id)
  assert.match(ddl('425_mv_finding.sql'), /arg_max\(m\.path, m\.rank\) AS evidence/);
  assert.match(ddl('430_mv_security_event.sql'), /array_map\(e -> \(e\.2, e\.1\), f\.evidence\) AS evidence/);
  assert.match(ddl('430_mv_security_event.sql'), /,"path":', to_json_string\(f\.evidence\), ',"seen":', to_json_string\(f\.seen\)/, 'event_data has the path and the facts of each step');
});

test('an event id is one expression, the same in every view and in the page (#124)', () => {
  const ddl = new URL('../../ddl/', import.meta.url);
  let uses = 0;
  for (const f of readdirSync(ddl)) {
    // mv_call names the columns of its event as e.<column>: the same expression on the same row
    const sql = readFileSync(new URL(f, ddl), 'utf8').split('\n').map(l => l.includes('city_hash64(') ? l.replace(/\be\./g, '') : l).join('\n');
    const hashes = sql.split('city_hash64(').length - 1, same = sql.split(EVENT_ID).length - 1;
    assert.equal(hashes, same, `${f}: an id computed another way`);
    uses += same;
  }
  assert.equal(uses, 3);   // mv_session_prompt, mv_tool_event, mv_call (#217)
  const ts = 1796264671000;
  assert.match(evidenceSQL('ag', "s'1", ['abc123', 'ABC', "x'); DROP", '0f'], ts), /session_id = 's\\'1' AND event_time >= to_datetime64\(1796178271, 3\)[\s\S]*IN \('abc123', '0f'\) ORDER BY event_time LIMIT 20$/);
  assert.match(resultSQL('ag', 's', "c'1", ts), /table\(ag\.agentguard_cim_event\) WHERE session_id = 's' AND event_time >= [\s\S]*= 'c\\'1' ORDER BY event_time LIMIT 1$/);
  // the call a lone Result came back from: the invoke of the same call id, the last one before it
  assert.match(invokeSQL('ag', 's', "c'1", ts), /WHERE session_id = 's' AND [\s\S]* AND event_type = 'tool_invoke' AND [\s\S]*= 'c\\'1' ORDER BY event_time DESC LIMIT 1$/);
  // #161: the row is found by the id of its whole raw_event_data, then cut; a cut column of the same name in the WHERE gave another id
  assert.match(rawEventSQL('ag', 's', 'abc', ts), /^SELECT \* EXCEPT \([^)]+\), substring_utf8\(tool_input, 1, 60000\) AS tool_input, [\s\S]* FROM \(SELECT \* FROM table\(ag\.agentguard_cim_event\) WHERE session_id = 's' AND event_time >= [\s\S]* = 'abc' LIMIT 1\)$/);
  for (const q2 of [evidenceSQL('ag', 's', ['abc123'], ts), resultSQL('ag', 's', 'c', ts), invokeSQL('ag', 's', 'c', ts), rawEventSQL('ag', 's', 'abc', ts), observedSQL('ag', [{ action: 'x', needs: [] }], { hours: 1 }), actionContentSQL('ag', { session_id: 's', ts, event_id: 'e', action: 'x' })]) assert.doesNotMatch(q2, /\bsubstring\(/);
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
  for (const f of [main, src('src/fw/controller.js')]) assert.doesNotMatch(f, /from '\.\.?\/(rules|unrecognised)\.js'/);
  assert.doesNotMatch(main, /exception|unrecognised|sinkByTime|SCREENS/i);
});

test('the routes: a rule by any id, the pages of the framework, an action of the Actions page', () => {
  const main = src('src/main.js');
  assert.match(main, /\^#settings\(\?:\\\/\(test\|actions\|patterns\|rules\)\)\?\(\?:\\\/\(\[a-z\]\[a-z0-9_-\]\{0,39\}\)\)\?\$/);
  assert.match(main, /if \(fp\[1\] === 'actions' && fp\[2\]\) fw\.open\('action:' \+ fp\[2\]\);/, '#settings/actions/call opens Call (#212)');
  assert.match(main, /if \(fp\[1\] === 'rules' && fp\[2\]\) fw\.tab\(fp\[2\]\);/, '#settings/rules/rp-002 shows that rule');
  assert.match(main, /\^#\(\[a-z\]\[a-z0-9-\]\{0,31\}\)\(\?:\\\/\(findings\|observed\|settings\|lineage\)\)\?/, 'a rule a deployment adds has a screen');
  assert.ok(!main.includes('replaceState'), 'no route of an earlier version is kept (#202)');
  // a rule's Settings tab is the framework's rules editor for that rule
  assert.match(main, /fw\.draw\('rules', state\.page\)/);
  assert.match(main, /if \(!isRule\(\)\) \$\('tabs'\)\.hidden = true;/, 'the pages of the framework show no tabs of a rule');
});

test('a rule\'s Settings tab: its patterns only, without the tabs of the other rules', () => {
  const x = fw(), ui = {};
  const one = draw('rules', x, ui, 'rp-004'), all = draw('rules', x, { ...ui, tab: 'rp-004' });
  assert.match(all, /role="tablist"/); assert.doesNotMatch(one, /role="tablist"/);
  const table = one.slice(0, one.indexOf('</table>'));
  assert.match(table, /lookalike_name/); assert.doesNotMatch(table, /web_code_run/, 'not the patterns of another rule');
  assert.doesNotMatch(one, /data-fw="add-rule"|New rule/, 'no new rule from a rule\'s tab');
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
  const row = (i, more = {}) => ({ ts: 1000 + i, event_id: 'e' + i, action: 'fetch', target: 'https://x.example/<b>/' + 'p/'.repeat(40) + 'end', tool_name: 'WebFetch', matched_by: 'tool', facts: JSON.stringify({ instructions: ['yes'], of: ['fetch'], target: ['x'] }), agent_id: 'host-<1>', session_id: 's' + i, ...more });
  const rows = Array.from({ length: 60 }, (_, i) => row(i));
  const list = observedList(o, rows, x);
  assert.equal((list.match(/class="orow pick"/g) || []).length, PAGE, 'the first 25 rows'); assert.match(list, /data-act="page" data-key="observed">Show 25 more<\/button><span class="mut">25 of 60<\/span>/);
  assert.match(observedList(o, rows, { ...x, shown: 50 }), />Show 10 more</); assert.equal(/data-act="page"/.test(observedList(o, rows, { ...x, shown: 75 })), false);
  assert.equal(/<table|class="scroll"/.test(list), false, 'a grid, with no scroll box');
  assert.match(list, /^<div class="olist" role="table" style="--g0:104px 150px minmax\(0,1fr\) 220px 180px;--g1:104px minmax\(0,1fr\) 180px 150px;--g2:104px minmax\(0,1fr\) 130px">/);
  assert.match(list, /<span role="columnheader" class="ocell f1"><span class="cut">Action<\/span>/); assert.match(list, /<span class="cut" title="Fetch">Fetch<\/span>/, 'an action by its label');
  assert.match(list, /<span class="mid" title="https:\/\/x\.example\/&lt;b&gt;\/[^"]+end"><span class="h">https:\/\/x\.example\/&lt;b&gt;[^<]*<\/span><span class="t">[^<]*end<\/span><\/span><span class="osub" title="WebFetch">WebFetch<\/span>/);
  assert.match(list, /title="The content reads as instructions to an agent\.">The content reads as instructions to an agent\.<\/span>/, 'a fact in words; the links between actions are not shown');
  assert.match(list, /<span class="cut" title="host-&lt;1&gt; · Claude Code">host-&lt;1&gt; <span class="mut">· Claude Code<\/span><\/span>/, 'the agent on one line, its full name in the title');
  // one agent_id can run two kinds of agent: the kind is the row's own agent_type, not the agent list's
  const kinds = { ...x, agentKind: (id, type) => ({ claudecode: 'Claude Code', codex: 'Codex' })[type] || 'from the list' };
  const two = observedList(o, [row(1, { agent_id: 'h', agent_type: 'codex' }), row(2, { agent_id: 'h', agent_type: 'claudecode' })], kinds);
  // a row without a target shows its tool as the target, once
  const bare = observedList(o, [row(1, { target: '', tool_name: 'mcp__x__browser_evaluate' })], x);
  assert.equal(bare.split('mcp__x__browser_evaluate').length - 1, 2, 'in the text and its title, not again under it'); assert.doesNotMatch(bare, /class="osub"/);
  assert.match(two, /title="h · Codex"/); assert.match(two, /title="h · Claude Code"/);
  assert.equal(observedList(o, [], x), '<p class="empty">Nothing in this time range.</p>');
  // a row opens in place: every value in full, what was read, and the session
  const id = o.id(rows[1]), opened = observedList(o, rows, { ...x, open: { [id]: { loading: false, excerpt: 'Hello <agents>', marked: true, event_type: 'tool_complete' } } });
  assert.equal(id, '1001|e1|fetch|' + rows[1].target);
  assert.match(opened, /<div class="orow pick open" role="row" tabindex="0" data-seen="1001\|e1\|fetch\|[^"]+" aria-expanded="true" aria-controls="o-1">/);
  const detail = /<div class="odetail" id="o-1" role="row">([\s\S]*?)<\/div><div class="orow/.exec(opened)[1];
  assert.ok(detail.includes('<dt>Tool</dt><dd>WebFetch</dd>')); assert.ok(detail.includes('p/p/p/end</code></dd>'), 'the whole target'); assert.match(detail, /<dt>Session<\/dt><dd><a>s1<\/a><\/dd>/);
  assert.match(detail, /<dt>Read as<\/dt><dd>tool<\/dd>/);
  assert.match(detail, /<h3>What came back<\/h3><pre>Hello &lt;agents&gt;<\/pre>/, 'a result: what came back'); assert.match(detail, /reads as instructions to an agent \(the <a href="#settings\/actions">instruction marker<\/a> of Fetch matched\)/);
  assert.match(observedList(o, rows, { ...x, open: { [id]: { loading: false, excerpt: 'ls', event_type: 'tool_invoke' } } }), /<h3>What the call holds<\/h3><pre>ls<\/pre>/, 'a call: what it holds');
  assert.equal(/What came back|What the call holds/.test(observedList(o, rows, { ...x, open: { [id]: { loading: false } } })), false, 'an event with no text has no excerpt');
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

test('a fetch piped into a shell reads as running what was fetched (#198, #217)', async () => {
  const { sentence } = await import('../../web/threat-monitor/src/finding.js');
  const text = facts => sentence({ event_data: JSON.stringify(match([['run', facts]])) }, { action: {}, pattern: {} }).map(p => typeof p === 'string' ? p : p.code).join('');
  assert.equal(text({ source: ['fetch'], target: ['get.example.dev'] }), 'Ran what it fetched from get.example.dev.');
  // `curl … | sh`: the shell reads a pipe, so it has no target of its own
  assert.equal(text({ source: ['fetch'], piped: ['yes'], kind: ['shell'] }), 'Ran what it fetched, piped in the same command.');
});

test('a piped download whose call failed reads as tried; one with an unknown outcome as run (#217)', async () => {
  const { sentence, fetchedRunCall } = await import('../../web/threat-monitor/src/finding.js');
  const of = (steps, more) => ({ event_data: JSON.stringify({ ...match(steps), call_id: 'c1' }), ...more });
  const text = (facts, failed) => sentence(of([['run', facts]], failed === undefined ? {} : { failed }), { action: {}, pattern: {} }).map(p => typeof p === 'string' ? p : p.code).join('');
  const piped = { source: ['fetch'], piped: ['yes'], kind: ['shell'] }, named = { source: ['fetch'], target: ['get.example.dev'] };
  assert.equal(text(piped, true), 'Tried to run what it fetched, piped in the same command.');
  assert.equal(text(named, true), 'Tried to run what it fetched from get.example.dev.');
  for (const unknown of [undefined, false]) {
    assert.equal(text(piped, unknown), 'Ran what it fetched, piped in the same command.');
    assert.equal(text(named, unknown), 'Ran what it fetched from get.example.dev.');
  }
  // only that finding asks for its outcome, and only with a call to ask about
  assert.equal(fetchedRunCall(of([['run', piped]])), 'c1');
  assert.equal(fetchedRunCall({ event_data: JSON.stringify(match([['run', piped]])) }), '');
  assert.equal(fetchedRunCall(of([['run', { target: ['make'] }]])), ''); assert.equal(fetchedRunCall(of([['install', { source: ['fetch'] }]])), '');
  assert.equal(fetchedRunCall(of([['fetch', {}], ['run', piped]])), '');
  const sql = failedCallsSQL('ag', [{ session_id: "s'1", call_id: 'c1', ts: 1796264671000 }, { session_id: 's2', call_id: 'c2', ts: 1796264670500 }]);
  assert.match(sql, /FROM table\(ag\.agentguard_action\) WHERE action = 'result' AND event_time >= to_datetime64\(1796264670, 3\)/);
  assert.ok(sql.includes("(session_id, call_id) IN (('s\\'1', 'c1'), ('s2', 'c2'))"), sql);
  assert.match(sql, /HAVING min\(has_any\(facts\['outcome'\], \['failed', 'blocked', 'denied'\]\)\) = true$/);
});
