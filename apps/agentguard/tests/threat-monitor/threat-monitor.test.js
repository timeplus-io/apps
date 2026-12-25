// Unit tests of the Threat Monitoring page's logic (timeplus-io/apps#120, #124, #127, #129, on the rule framework
// since #198, its new results since #217, built around the rules since #224): the SQL it sends, the sentence, the reasons
// and the detail of a finding, the panel, the headers and the lists. The findings themselves are checked live by `make test-findings`.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { q, ident, findingsSQL, statusSQL, setStatusSQL, agentsSQL, viewsSQL,
  EVENT_ID, evidenceSQL, askedSQL, resultSQL, invokeSQL, rawEventSQL, failedCallsSQL, calledSQL } from '../../web/threat-monitor/src/queries.js';
import { ago, sentence, flagged, patternsOf, addedCalls } from '../../web/threat-monitor/src/finding.js';
import { PAGE, placeOf, drawPanel, homeHead, ruleHead, findingList, quietList } from '../../web/threat-monitor/src/frame.js';
import { esc, said, sentenceHTML, evidencePairs, findingRow, quietRow, findingDetail, timeline, eventText } from '../../web/threat-monitor/src/evidence.js';

const manifest = readFileSync(new URL('../../manifest.yaml', import.meta.url), 'utf8');
const src = f => readFileSync(new URL(`../../web/threat-monitor/${f}`, import.meta.url), 'utf8');
const NAMES = { action: { fetch: 'Fetch', install: 'Install', deploy: 'Deploy' }, pattern: { after_outside_content: 'After outside content', download_then_run: 'Download then run' } };
const ev = (rule, data, more = {}) => ({ rule_id: rule, ts: 1796264671000, severity: 'critical', agent_id: 'a', session_id: 's1', tool_name: 'Bash', message: 'MESSAGE', event_id: 'ab12', row_label: 'A row',
  evidence: [['run', 'ab12']], event_data: JSON.stringify(data), ...more });
// a row ends without the full stop of its sentence
const said1 = e => { const parts = sentence(e, NAMES), html = sentenceHTML(parts); assert.ok(!html.endsWith('.')); return /\.$/.test(parts.at(-1)) ? html + '.' : html; };
// event_data as mv_security_event writes it (#217): the path of the match, first to last, and the facts of each step
const match = (steps, more = {}) => ({ pattern: 'p', patterns: ['p'], matches: 1, call_id: '', ...more,
  path: steps.map(([action], i) => [`e${i + 1}`, action, 1]),
  seen: Object.fromEntries(steps.flatMap(([, facts], i) => Object.entries(facts || {}).map(([k, v]) => [`${i + 1}.${k}`, v]))) });

test('values are quoted, names are checked, reads are bounded', () => {
  assert.equal(q("a'b\\c"), "'a\\'b\\\\c'");
  assert.throws(() => ident('ag; DROP'), /bad name/);
  const f = { hours: 24, agent: "x' OR 1=1 --" };
  for (const sql of [findingsSQL('ag', f), agentsSQL('ag', f), statusSQL('ag')]) {
    assert.ok(sql.includes('table(ag.'), 'bounded read');
    assert.ok(!sql.includes("x' OR"), 'the agent filter is quoted');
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


test('a decision about a finding is one row, and only a known status', () => {
  assert.equal(setStatusSQL('ag', "rp-003|ab'12", 'reviewed', "it's fine", 'me'),
    "INSERT INTO ag.agentguard_finding_status (finding_id, status, note, updated_by) VALUES ('rp-003|ab\\'12', 'reviewed', 'it\\'s fine', 'me')");
  assert.match(setStatusSQL('ag', 'x', ''), /VALUES \('x', '', '', 'console'\)$/, 'an empty status reopens');
  assert.throws(() => setStatusSQL('ag', 'x', 'blocked'), /unknown status/);
  assert.ok(manifest.includes('name: agentguard_finding_status\n'));
});

test('a finding is a sentence in the user\'s words, for any rule of the framework (#198, #217)', () => {
  const say = (d, more) => said1(ev('rp-001', d, more));
  const page = ['result', { of: ['fetch'], target: ['docs.example.com'], instructions: ['yes'], names: ['left-pad'] }];
  assert.equal(say(match([page, ['install', { target: ['left-pad'], named_by_user: ['no'] }]])), 'Installed <span class="mono">left-pad</span> after it fetched <span class="mono">docs.example.com</span>.');
  assert.equal(say(match([['fetch', { target: ['x.sh'] }], ['deploy', { target: ['prod'] }]])), 'Deploy <span class="mono">prod</span> after it fetched <span class="mono">x.sh</span>.', 'an action a deployment added is said by its label');
  assert.equal(say(match([['escalate', { target: ['sudo make'] }]])), 'Raised privileges with <span class="mono">sudo make</span>.');
  assert.equal(say(match([['destroy', {}]])), 'Destroyed.');
  assert.equal(say(match([['call', { secret: ['yes'], secret_type: ['AWS access key'] }]]), { row_label: 'Secret seen' }), 'Secret seen (AWS access key): a call of <span class="mono">Bash</span>.');
  assert.equal(say(match([['message', { secret: ['yes'] }]]), { row_label: 'Secret seen' }), 'Secret seen: a message.');
  assert.equal(say(match([page]), { row_label: 'Instructions seen', tool_name: 'WebFetch' }), 'Instructions seen: a page fetched from <span class="mono">docs.example.com</span>.');
  assert.equal(say(match([['result', { of: ['read_secrets'], reads: ['.env'], secret: ['yes'], secret_type: ['OpenAI API key', 'Key = value secret'] }]]), { row_label: 'Secret seen' }),
    'Secret seen (OpenAI API key): what a call of <span class="mono">Bash</span> returned from <span class="mono">.env</span>.', 'a result: what returned it');
  // text is escaped; a finding with no data falls back to its subject, then its message, never to "undefined"
  assert.match(say(match([['run', { target: ['rm -rf / <b>'] }]])), /rm -rf \/ &lt;b&gt;/);
  assert.equal(say({}, { subject: 'install' }), 'Installed.');
  assert.equal(say({}, { subject: '' }), 'MESSAGE'); assert.equal(sentenceHTML(sentence(ev('rp-001', 0, { event_data: 'not json', subject: '' }), NAMES)), 'MESSAGE');
  assert.equal(say(match([['install', { target: ['x'.repeat(400)] }]])).length < 200, true, 'a long target is cut');
  assert.deepEqual([ago(41), ago(1), ago(200), ago(-5), ago('x')], ['41 seconds', '1 second', '3 minutes', '0 seconds', '0 seconds']);
});

test('a sentence without a target ends on no loose word (#217)', () => {
  const say = (d, more) => said1(ev('rp-002', d, more)), seen = { row_label: 'Secret seen' };
  const alone = { fetch: 'Fetched', run: 'Ran', install: 'Installed', send: 'Sent data', post: 'Posted data', push: 'Pushed', read_secrets: 'Read secrets', change_startup: 'Changed a startup file',
    weaken_guard: 'Weakened the guard', escalate: 'Raised privileges', destroy: 'Destroyed', deploy: 'Deploy' };
  for (const [action, words] of Object.entries(alone)) {
    for (const facts of [{}, { target: [] }, { target: [''] }]) assert.equal(say(match([[action, facts]])), words + '.', action);
    // as either step of a match of two
    assert.equal(say(match([['fetch', { target: ['x.sh'] }], [action, {}]])), `${words} after it fetched <span class="mono">x.sh</span>.`, action);
    assert.equal(say(match([[action, {}], ['destroy', { target: ['/data'] }]])), `Destroyed <span class="mono">/data</span> after it ${words[0].toLowerCase()}${words.slice(1)}.`, action);
  }
  assert.equal(say(match([['read_secrets', { target: ['.env'] }]])), 'Read secrets in <span class="mono">.env</span>.', 'with a file, the file is named');
  assert.equal(say(match([['result', { of: ['read_secrets'] }], ['send', {}]])), 'Sent data after it got a result.');
  assert.equal(say(match([['run', { source: ['fetch'] }]])), 'Ran what it fetched.');
  // a call, a page and a result with neither a target nor a tool: no empty name
  const none = { ...seen, tool_name: '' };
  assert.equal(say(match([['call', {}]]), none), 'Secret seen: a tool call.');
  assert.equal(say(match([['result', { of: ['fetch'] }]]), none), 'Secret seen: a fetched page.');
  assert.equal(say(match([['result', { of: ['run'] }]]), none), 'Secret seen: what a tool call returned.');
  assert.equal(say(match([['result', { of: ['read_secrets'], reads: ['.env'] }]]), none), 'Secret seen: what a tool call returned from <span class="mono">.env</span>.');
});

test('why a finding was flagged: the patterns that matched, their steps, and the facts that matter', () => {
  const rows = (d, more) => flagged(ev('rp-001', d, { labels: [], ...more }), NAMES).map(r => `${r.level} ${r.kind} ${r.text}${r.value ? ' | ' + r.value : ''}`);
  const page = ['result', { of: ['fetch'], outcome: ['ran'], target: ['docs.example.com'], instructions: ['yes'], names: ['left-pad'], secret: ['no'] }];
  const steered = match([page, ['install', { target: ['left-pad'], named_by_user: ['no'], registry: ['other'] }]], { pattern: 'after_outside_content', patterns: [['download_then_run', 'warning'], ['after_outside_content', 'critical']], matches: 2 });
  assert.deepEqual(rows(steered), ['1 pattern After outside content | 2 times', '2 action Page | docs.example.com', '3 fact instructions = yes | written to an agent', '2 action Install | left-pad', '3 fact named_by_user = no | only the page named it', '3 fact registry = other', '1 pattern Download then run'], 'the pattern that set the severity first; links between the steps are not shown');
  assert.deepEqual(patternsOf(ev('rp-001', steered)), ['after_outside_content', 'download_then_run']);
  // the name as the content wrote it: capitals are ignored for a package, and only there
  const said = (name, action, target) => rows(match([['result', { of: ['fetch'], names: [name] }], [action, { target: [target], named_by_user: ['no'] }]])).at(-1);
  assert.equal(said('Lucide-Static', 'install', 'lucide-static'), '3 fact named_by_user = no | only the page named it (as Lucide-Static)');
  assert.equal(said('~/.AWS/credentials', 'read_secrets', '~/.aws/credentials'), '3 fact named_by_user = no | you did not name it');
  assert.ok(rows(match([page, ['install', { target: ['left-pad'], named_by_user: ['yes'] }]])).includes('3 fact named_by_user = yes | you named it'));
  assert.deepEqual(rows(match([['call', { secret: ['yes'], secret_type: ['x'], call_id: ['c1'] }]]), { row_label: 'Secret seen' }), ['1 pattern Secret seen', '2 action call', '3 fact secret = yes']);
  assert.ok(rows(match([['run', { source: ['fetch'] }]])).includes('3 fact source = fetch | came from a fetch'));
  assert.deepEqual(rows({}, { row_label: '', subject: '' })[0], '1 pattern Flagged');
});

test('what is to review and how findings are named: in main.js', () => {
  const main = src('src/main.js');
  assert.match(main, /const findingId = e => `\$\{e\.rule_id\}\|\$\{e\.event_id\}`;/, 'a finding is its rule and its event');
  assert.match(main, /const needsLook = e => e\.severity !== 'info' && !\(\(state\.statuses\.get\(findingId\(e\)\) \|\| \{\}\)\.status\);/);
  assert.match(main, /fw\.load\(\)\.then\(\(\) => \{ follow\(\); enter\(\); return load\(\); \}\)/, 'the rules come from the settings of the framework, read before the findings');
  assert.match(main, /hours: 168/, 'the last 7 days');
});

test('the finding row and its detail (#127, #129, #224)', () => {
  const f = ev('rp-003', match([['escalate', { target: ['sudo make'] }]]), { session_id: 's<1>' }), key = 'rp-003|ab12', when = () => '10:00', clock = when;
  const v = { key, sentence: sentence(f, NAMES), who: 'me', when: '10:00', full: 'all of it' }, closed = findingRow(f, v);
  assert.match(closed, /^<div class="fw1" id="f-rp-003_ab12"><button type="button" class="fr" data-find="rp-003\|ab12" aria-expanded="false">[\s\S]*<span class="sev critical">Critical<\/span><span class="say"><span class="s">Raised privileges with <span class="mono">sudo make<\/span><\/span><span class="w">me<\/span><\/span><span class="sm mut at" title="all of it">10:00<\/span><\/button><\/div>$/);
  const items = [{ ts: 1, role: 'first', event_id: 'aa', event_type: 'tool_complete', tool_name: 'WebFetch', tool_result: '<b>do it</b>' }, { ts: 2, role: 'then', event_id: 'ab12', event_type: 'tool_invoke', tool_name: 'Bash', tool_input: '{"command": "sudo make"}' }];
  const open = { loading: false, items, note: 'Some of the events are no longer stored.', raw: { ab12: '{"a": 1}' }, finding: f };
  const x = { why: flagged(f, NAMES), status: undefined, search: '?workspace=default', when, clock, href: p => `#rp-003/pattern/${p}/definition` };
  const detail = findingDetail(f, open, key, x);
  assert.match(findingRow(f, { ...v, open, detail }), /aria-expanded="true" aria-controls="(f-[A-Za-z0-9_-]+)"[\s\S]*<\/button><div class="fd" id="\1">/, 'the detail is right under its finding'); assert.match(quietRow(f, { ...v, open, detail }), /aria-expanded="true" aria-controls="(f-[A-Za-z0-9_-]+)"[\s\S]*<div class="fd" id="\1">/);
  assert.ok(detail.indexOf('What happened') < detail.indexOf('Why it was flagged') && detail.indexOf('Why it was flagged') < detail.indexOf('What you can do'));
  assert.ok(detail.indexOf('The agent got this back') < detail.indexOf('The agent ran this command'), 'oldest first, in plain words');
  assert.match(detail, /&lt;b&gt;do it&lt;\/b&gt;/, 'event text is escaped'); assert.match(detail, /<pre class="pre">sudo make<\/pre>/, 'the command, not its JSON'); assert.match(detail, /Some of the events are no longer stored\./);
  assert.match(detail, /data-act="raw" data-key="rp-003\|ab12" data-id="ab12" aria-expanded="true">Hide raw event/);
  assert.deepEqual([...detail.matchAll(/class="tn[\s\S]*?<\/div>/g)].map(m => (/<a href="([^"]*)">([^<]*)/.exec(m[0]) || []).slice(1).join(' ')), ['#rp-003/pattern/p/definition ' + flagged(f, NAMES)[0].text, ''], 'the name of the pattern leads to it, its action is text');
  const fine = opts => findingDetail(f, open, key, { ...x, can: true, fine: { opts, at: opts[0].id } }), O = [{ id: 'always', title: 'A', says: 'a' }, { id: 'off', title: 'B', says: 'b' }];
  assert.match(fine(O), /value="always" data-fine="[^"]*" checked>[\s\S]*value="off"[\s\S]*See the change/); assert.doesNotMatch(fine(O), /Mark as reviewed|Only this one/); assert.doesNotMatch(fine(O.slice(1)), /type="radio"/, 'one answer is not a choice'); assert.doesNotMatch(findingDetail(f, open, key, { ...x, can: false }), /This is fine/);
  assert.equal(/tool_invoke|tool_complete|title="event id"/.test(detail), false);
  assert.match(detail, /data-act="review" data-key="rp-003\|ab12">Mark as reviewed/); assert.match(detail, /href="\.\.\/agent-monitor\/\?workspace=default#s=s%3C1%3E">Open the session/);
  const decided = findingDetail(f, open, key, { ...x, status: { status: 'reviewed', note: 'ok <b>', updated_by: 'me', ts: 5 } });
  assert.match(decided, /Reviewed by me · 10:00\. ok &lt;b&gt;/); assert.match(decided, /data-act="reopen"/); assert.equal(/data-act="review"/.test(decided), false, 'a decided finding offers only to reopen');
  assert.match(findingDetail(f, open, key, { ...x, status: { status: 'expected' } }), /Allowed as an exception/, 'a decision of an earlier version still reads');
  assert.match(timeline({ loading: true, items: [] }, key, when), /Reading the events…/); assert.match(timeline({ loading: false, items: [] }, key, when), /No event of this finding was found/);
  // the evidence of a finding is (action, event_id), first to last (#217): one step is the action, or the result; two are first and then
  assert.deepEqual(evidencePairs({ evidence: [{ 1: 'run', 2: 'x' }, ['fetch', '']] }), [{ id: 'x', action: 'run', role: 'action' }]);
  assert.deepEqual(evidencePairs({ evidence: [['result', 'r']] }), [{ id: 'r', action: 'result', role: 'result' }]);
  assert.deepEqual(evidencePairs({ evidence: [['result', 'a'], ['install', 'b'], ['run', 'c']] }).map(p => p.role), ['first', 'then', 'then']);
  assert.deepEqual([{ event_type: 'user_input' }, { event_type: 'llm_response' }, { event_type: 'tool_complete', role: 'result' }, { event_type: 'tool_invoke', tool_name: 'WebFetch', tool_input: '{"url": "x"}' }].map(said), ['The user asked', 'The agent wrote', 'What came back', 'The agent called WebFetch']);
  const list = { event_type: 'tool_invoke', tool_name: 'Bash', tool_input: JSON.stringify([{ command: 'ls -a', description: 'Look' }]) };
  assert.equal(eventText(list), 'ls -a', 'Claude Code hands its input over as a list of one'); assert.equal(said(list), 'The agent ran this command');
  assert.equal(eventText({ event_type: 'tool_complete', tool_result: 'out', tool_input: 'in' }), 'out'); assert.equal(eventText({ event_type: 'user_input', user_message: 'hi' }), 'hi'); assert.equal(esc('<&>'), '&lt;&amp;&gt;');
});

test('the panel: what is to review, the rules, the patterns of the open rule, and New rule (#224)', () => {
  const rule = (id, name, n, more = {}) => ({ id, name, enabled: true, shipped: true, n, patterns: [{ pattern: 'a_b', label: 'A <b>', severity: 'critical', n: 2 }, { pattern: 'c_d', label: 'C', severity: 'off', n: 0 }], ...more });
  const draw = (hash, more = {}) => drawPanel({ at: placeOf(hash), tab: 'definition', total: 12, rules: [rule('rp-001', 'One', 3), rule('mine', 'Mine', 0, { enabled: false })], making: { patterns: [], at: '' }, shut: false, ...more });
  const html = draw('#rp-001/pattern/a_b/definition');
  assert.match(html, /<a class="nb" id="nav-attention" href="#attention"[^>]*>[\s\S]*?Needs attention<\/span><span class="cnt">12<\/span>/);
  assert.match(html, /<a class="nb cur" href="#rp-001\/definition" aria-expanded="true"/, 'the tab that is open is kept'); assert.match(html, /<a class="nb sub on" id="nav-rp-001-a_b" href="#rp-001\/pattern\/a_b\/definition" aria-current="page"/); assert.match(html, /A &lt;b&gt;<\/span><span class="n">2<\/span>/);
  assert.match(html, /class="nb sub off" id="nav-rp-001-c_d"[\s\S]*?<span class="n"><\/span>/, 'a pattern with none shows no number'); assert.match(html, /class="nb off" href="#mine\/definition"[^>]*title="This rule is off"/); assert.doesNotMatch(html, /nav-mine-/, 'only the open rule shows its patterns');
  assert.match(draw('#attention/unknown'), /class="nb on" id="nav-attention"/); assert.match(draw('#new'), /class="nb new on"/);
  assert.match(draw('#new', { making: { patterns: [{ pattern: 'x', label: 'X' }], at: 'x' } }), /class="nb new cur"[\s\S]*data-fw="newat" data-id="x"/); assert.match(draw('#attention', { shut: true }), /data-act="panel"[^>]*aria-expanded="false"/);
});

test('the headers: two tabs, the severity of a pattern (a list only while it is edited), and what a rule can do (#224)', () => {
  assert.match(homeHead(placeOf('#attention'), 12, null), /Findings 12<\/a>[\s\S]*>Not recognised<\/a>/); assert.match(homeHead(placeOf('#attention/unknown'), 12, 3), /aria-selected="true" href="#attention\/unknown">Not recognised 3</);
  const rule = { id: 'rp-001', name: 'One <b>', shipped: true, enabled: true, description: '', patterns: [{ pattern: 'a_b', label: 'A', severity: 'critical' }] }, head = (hash, more = {}, ui = {}, edit = false) => ruleHead({ at: placeOf(hash), rule: { ...rule, ...more }, n: 4, about: 'Why <b>', ui, edit });
  const acts = h => [...h.matchAll(/data-fw="(\w+)"/g)].map(m => m[1]), one = head('#rp-001/findings');
  assert.match(one, /Findings 4<\/a><a role="tab" class="sg" aria-selected="false" href="#rp-001\/definition">Definition</); assert.match(one, /Why &lt;b&gt;/); assert.deepEqual(acts(one), ['copyrule', 'offrule']); assert.match(one, /href="#rp-001\/lineage">Lineage</);
  assert.deepEqual(acts(head('#rp-001', { shipped: false })), ['rename', 'copyrule', 'droprule']); assert.match(head('#rp-001', { enabled: false }), /<span class="sev off">Off<\/span>[\s\S]*data-fw="onrule"/);
  for (const h of ['#rp-001/pattern/a_b/definition', '#rp-001/pattern/a_b']) { assert.match(head(h), /<span class="sev critical">Critical<\/span>/); assert.doesNotMatch(head(h), /<select/); }
  const p = head('#rp-001/pattern/a_b/definition', {}, {}, true); assert.doesNotMatch(p, /class="sev/); assert.match(p, /href="#rp-001\/definition">[\s\S]*One &lt;b&gt;<\/a>/); assert.match(p, /<option value="critical" selected>/); assert.deepEqual(acts(p), ['rename', 'takeout']);
  assert.match(head('#rp-001/pattern/a_b', {}, { renaming: 'rp-001|a_b' }), /data-fwin="patname" data-id="rp-001\|a_b"[^>]*value="A"/); assert.ok(!acts(head('#rp-001/pattern/a_b', {}, { renaming: 'rp-001|a_b' })).includes('rename'), 'Done closes the box, the menu has no second way'); assert.doesNotMatch(one + p, /undefined|\son[a-z]+=/);
});

test('the lists: 25 findings and 25 more; what needs nothing is folded with its number (#142, #224)', () => {
  const list = Array.from({ length: 60 }, (_, i) => ev('rp-003', match([['escalate', { target: ['x' + i] }]]), { event_id: 'e' + i })), row = e => ({ key: 'rp-003|' + e.event_id, sentence: sentence(e, NAMES), who: '', when: '' }), n = h => (h.match(/class="fw1"/g) || []).length;
  assert.equal(PAGE, 25); assert.equal(n(findingList(list, row, 0, 'review')), 25); assert.match(findingList(list, row, 0, 'review'), /data-act="page" data-key="review">Show 25 more<\/button><span class="sm mut">25 of 60<\/span>/); assert.match(findingList(list, row, 50, 'review'), />Show 10 more</); assert.doesNotMatch(findingList(list, row, 75, 'review'), /data-act="page"/);
  const quiet = open => quietList('Already reviewed', 'reviewed', list, row, open); assert.match(quiet(false), /Already reviewed 60<\/h3><button[^>]*data-act="more" data-key="reviewed" aria-expanded="false">Show</); assert.equal(n(quiet(false)), 0); assert.equal(n(quiet(true)), 25); assert.equal(quietList('x', 'y', [], row, true), '');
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
  // what the user asked before it: the last prompt of the session
  assert.match(askedSQL('ag', "s'1", ts), /session_id = 's\\'1' AND [\s\S]*event_type = 'user_input' ORDER BY event_time DESC LIMIT 1$/);
  // #161: the row is found by the id of its whole raw_event_data, then cut; a cut column of the same name in the WHERE gave another id
  assert.match(rawEventSQL('ag', 's', 'abc', ts), /^SELECT \* EXCEPT \([^)]+\), substring_utf8\(tool_input, 1, 60000\) AS tool_input, [\s\S]* FROM \(SELECT \* FROM table\(ag\.agentguard_cim_event\) WHERE session_id = 's' AND event_time >= [\s\S]* = 'abc' LIMIT 1\)$/);
  for (const q2 of [evidenceSQL('ag', 's', ['abc123'], ts), askedSQL('ag', 's', ts), resultSQL('ag', 's', 'c', ts), invokeSQL('ag', 's', 'c', ts), rawEventSQL('ag', 's', 'abc', ts)]) assert.doesNotMatch(q2, /\bsubstring\(/);
});

test('the page: no script from elsewhere, no response it cannot carry out, no rule ids in its words', () => {
  const html = src('index.html'), main = src('src/main.js'), finding = src('src/finding.js'), evidence = src('src/evidence.js');
  assert.equal((html.match(/<script/g) || []).length, 1);
  assert.match(html, /<script type="module" src="src\/main\.js"><\/script>/);
  assert.equal(/https?:\/\//.test(html), false, 'no outside URL');
  assert.equal(/\son[a-z]+=/.test(html), false, 'no inline event handler');
  const shown = [main, finding, evidence].join('\n').split('\n').filter(l => !l.trimStart().startsWith('//')).join('\n');
  assert.equal(/Pause and ask|'Block'|>Block<|RP-00/.test(shown), false);
  assert.match(main, /#attention/); assert.match(main, /Nothing needs attention/);
  assert.doesNotMatch(main, /['"]sessionStorage\.|innerHTML \+=/);
  assert.equal(/id="agents"|data-agent=/.test(html + main), false, 'the agent list left the navigation: the header filter does that job');
  // the modules of the rules of 0.22 are gone, and nothing imports them
  for (const f of [main, src('src/fw/controller.js')]) assert.doesNotMatch(f, /from '\.\.?\/(rules|unrecognised)\.js'/);
  assert.doesNotMatch(main, /exception|unrecognised|sinkByTime|SCREENS/i);
});





// timeplus-io/apps#150: text is about the viewer's task, not about how the app is built.
test('no stream, view or setting key is in the text of a screen, and no tile or funnel is left', () => {
  const main = src('src/main.js'), html = src('index.html'), frame = src('src/frame.js');
  assert.equal(/agentguard_|\bmv_|\brp-?00\d/.test(frame), false);
  assert.equal(/This finding was written|last checked|Kept for the record|became findings|class="tile/.test(main + frame), false); assert.equal(/\.tiles?\{|pill live/.test(html + main), false);
  assert.match(main, /className = 'sm mut'; \$\('conn-t'\)\.textContent = 'Updated '/); assert.match(main, /'Not updating since ' \+ when\(readAt\)/);
  assert.equal(/\.scroll\{|max-height:640px/.test(html), false, 'no list scrolls inside the page');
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

test('#224: a finding of an action of this workspace says what was called', () => {
  const names = { action: { terraform_destroy: 'terraform destroy and 2 more', vault_yml: 'vault.yml' }, pattern: {} }, text = e => sentence(e, names).map(p => typeof p === 'string' ? p : p.code).join('');
  const e = { event_id: 'b2', event_data: JSON.stringify({ pattern: 'p', path: [['a1', 'result', 0], ['b2', 'terraform_destroy', 2]], seen: { '1.of': ['fetch'], '1.target': ['docs.example.com'] } }) };
  const one = { event_id: 'b2', event_data: JSON.stringify({ pattern: 'p', path: [['b2', 'terraform_destroy', 2]], seen: {} }) };
  assert.deepEqual(addedCalls(e), ['b2']); assert.deepEqual(addedCalls({ event_data: JSON.stringify({ path: [['b2', 'destroy', 1]] }) }), [], 'a shipped action has its target');
  assert.equal(text(one), 'terraform destroy and 2 more.', 'until the call is read');
  const called = { b2: [['tool', 'Bash', 0], ['line', 'cd infra', 1], ['line', 'kubectl delete ns demo', 2]] };
  assert.equal(text({ ...one, called }), 'Ran kubectl delete ns demo.'); assert.equal(text({ ...e, called }), 'Ran kubectl delete ns demo after it fetched docs.example.com.');
  assert.ok(flagged({ ...one, called }, names).some(r => r.kind === 'action' && r.value === 'kubectl delete ns demo'));
  const file = { event_id: 'c3', event_data: JSON.stringify({ path: [['c3', 'vault_yml', 0]] }) };
  assert.equal(text({ ...file, called: { c3: [['tool', 'Read', 0], ['reads', 'config/vault.yml', 0]] } }), 'Read config/vault.yml.'); assert.equal(text({ ...file, called: { c3: [['tool', 'web_extract', 0]] } }), 'Called web_extract.');
  const sql = calledSQL('ag', [{ event_id: 'b2', ts: 1796264671000 }, { event_id: "x'y", ts: 1796264671000 }]); assert.match(sql, /event_id IN \('b2'\)/); assert.match(sql, /to_datetime64\(1796261071, 3\)/);
});
