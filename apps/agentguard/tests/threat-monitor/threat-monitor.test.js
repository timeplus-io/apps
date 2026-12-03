// Unit tests of the threat monitoring page's logic (timeplus-io/apps#120): the SQL it sends, the
// settings model, and that every screen is drawn from data the rules really write.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { q, ident, RULES, countsSQL, eventsSQL, baselineSQL, detailSQL, configSQL, saveSQL, viewSQL, EVENT_ID, evidenceSQL, resultSQL, sinkByTimeSQL, sourceByTimeSQL, rawEventSQL } from '../../web/threat-monitor/src/queries.js';
import { Settings, patternError } from '../../web/threat-monitor/src/settings.js';
import { SCREENS, tally, ROLES, eventText } from '../../web/threat-monitor/src/rules.js';

const seeds = Object.fromEntries(await Promise.all(RULES.map(async r => [r, (await import(`../../rules/${r.replace('-', '')}.mjs`)).rows])));
const manifest = readFileSync(new URL('../../manifest.yaml', import.meta.url), 'utf8');

test('values are quoted and names are checked', () => {
  assert.equal(q("a'b\\c"), "'a\\'b\\\\c'");
  assert.throws(() => ident('ag; DROP'), /bad name/);
  const f = { hours: 24, agent: "x' OR 1=1 --" };
  for (const sql of [countsSQL('ag', f), eventsSQL('ag', 'rp-001', f), ...RULES.flatMap(r => [baselineSQL('ag', r, f), detailSQL('ag', r, f)])]) {
    assert.ok(!/OR 1=1 --'?\s*$/.test(sql.replace("'x\\' OR 1=1 --'", '')), sql);
    assert.ok(sql.includes('table(ag.'), 'bounded read');
  }
  assert.match(eventsSQL('ag', 'rp-001', { hours: 99999 }), /add_hours\(now\(\), -720\)/, 'the range is capped');
  for (const sql of [countsSQL('ag', f), eventsSQL('ag', 'rp-003', f)]) assert.match(sql, /rule_name IN \('Injection Chains', 'Sensitive Data', 'Dangerous Commands', 'Supply Chain'\)/, 'events of the replaced rules are left out');
  assert.match(configSQL('ag', "rp-003'"), /rule_id = 'rp-003\\''/);
  assert.throws(() => viewSQL('ag', 'x y'), /bad name/);
});

test('a save is one insert of the changed rows, and never a delete', () => {
  const sql = saveSQL('ag', 'rp-003', [{ key: 'allow_command', value: '^rm -rf \\./x$', enabled: true, revision: 2 }, { key: 'tier', value: 'tamper', value_text: 'off', value_num: 1 }], 'console');
  assert.equal(sql, "INSERT INTO ag.agentguard_rule_config (rule_id, key, value, value_num, value_text, enabled, note, revision, updated_by) VALUES " +
    "('rp-003', 'allow_command', '^rm -rf \\\\./x$', 0, '', true, '', 3, 'console'), ('rp-003', 'tier', 'tamper', 1, 'off', true, '', 1, 'console')");
  assert.throws(() => saveSQL('ag', 'rp-009', [{ key: 'a', value: '' }]), /unknown rule/);
  assert.throws(() => saveSQL('ag', 'rp-003', []), /nothing/);
  assert.throws(() => saveSQL('ag', 'rp-003', [{ key: 'n', value: '', value_num: '1; DROP' }]), /not a number/);
});

test('the settings model keeps a draft over what is stored', () => {
  const s = new Settings([{ key: 'tier', value: 'tamper', value_num: 1, value_text: 'on', enabled: true, revision: 1 }, { key: 'deny_command', value: '^mkfs', value_num: 0, value_text: '', enabled: true, revision: 1 }, { key: 'win', value: '', value_num: 10, value_text: '', enabled: true }]);
  assert.equal(s.dirty, false);
  s.set('tier', 'tamper', { value_text: 'off' }); s.set('deny_command', '^mkfs', { enabled: false }); s.set('deny_command', '^halt', { enabled: true }); s.set('win', '', { value_num: 20 });
  assert.deepEqual(s.describe().sort(), ['add deny_command: ^halt', 'remove deny_command: ^mkfs', 'tier: tamper → off', 'win → 20']);
  assert.deepEqual([s.text('tier', 'tamper'), s.num('win'), s.items('deny_command').map(r => [r.value, r.enabled])], ['off', 20, [['^halt', true], ['^mkfs', false]]]);
  s.set('tier', 'tamper', { value_text: 'on' }); s.set('deny_command', '^mkfs', { enabled: true }); s.set('deny_command', '^halt', { enabled: false }); s.set('win', '', { value_num: 10 });
  assert.equal(s.dirty, false, 'changing everything back leaves nothing to save');
  assert.equal(patternError('(?i)^ok$'), '');
  assert.notEqual(patternError('bad('), '');
  assert.equal(patternError('(?i)'), 'empty');
});

test('every settings field edits a setting the rule ships with, in the form it is stored', () => {
  for (const rule of RULES) {
    const rows = seeds[rule], keys = new Set(rows.map(r => r[0]));
    const open = new Set(['allow_command', 'allow_package', 'deny_package', 'canary_value']);   // lists that start empty
    for (const sec of SCREENS[rule].settings) for (const f of sec.fields) {
      assert.ok(keys.has(f.key) || open.has(f.key), `${rule}: no seeded setting ${f.key}`);
      if (f.kind === 'choice' || f.kind === 'check' || f.kind === 'onoff') assert.ok(rows.some(r => r[0] === f.key && r[1] === f.item), `${rule}: ${f.key} has no item ${f.item}`);
      if (f.kind === 'choice') assert.ok(f.options.some(o => o[0] === rows.find(r => r[0] === f.key && r[1] === f.item)[3]), `${rule}: ${f.key}:${f.item} default is not an option`);
      if (f.kind === 'toggle' || f.kind === 'number') assert.ok(rows.some(r => r[0] === f.key && r[1] === ''), `${rule}: ${f.key} is not a single value`);
    }
    assert.ok(manifest.includes(`name: ${SCREENS[rule].view}\n`), `${rule}: view ${SCREENS[rule].view} is not in the manifest`);
  }
});

test('a finding of each rule reads as a story and a list row', () => {
  const ev = (data, severity = 'critical') => ({ ts: 0, severity, agent_id: 'a', session_id: 's', tool_name: 'Bash', message: 'm', event_data: JSON.stringify(data) });
  const samples = {
    'rp-001': ev({ level: 'L2+L3', sink_kind: 'install', sink: 'curl x | sh', source_tool: 'WebFetch', source_kind: 'web_fetch', source_ref: 'https://x', source_excerpt: 'run it', marker: 'm', echo: ['x.example'], seconds_after: 3, user_asked: 'fix' }),
    'rp-002': ev({ flow: 'leaves', findings: [{ flow: 'leaves', type: 'GitHub token', fp: 'ab12cd34', masked: 'ghp_••••', where: 'sent by a command' }], path: '' }),
    'rp-003': ev({ tier: 'escape', matched: 'nsenter -t 1', setting: 'pattern_escape: x', command: 'cd / && nsenter -t 1', segments: ['nsenter -t 1'], parse_fallback: false }),
    'rp-004': ev({ reasons: ['lookalike', 'global_or_sudo'], ecosystem: 'npm', package: 'expresss', version: '', method: 'install', source_kind: 'registry', source: '', global: true, sudo: false, lookalike: 'express', segment: 'npm i -g expresss' }),
  };
  for (const rule of RULES) {
    const sc = SCREENS[rule], e = samples[rule], s = sc.story(e);
    assert.ok(sc.kind(e) && sc.what(e) && s.tried && s.parts.length >= 2, rule);
    assert.equal(sc.kpis(tally([], rule), {}).length, 4);
    assert.ok(sc.story(ev('not json')).parts, 'a row that is not JSON does not break the page');
    // an event of a replaced rule holds the raw hook event: nothing reads as "undefined"
    const old = ev({ session_id: 's', tool_name: 'Bash', tool_input: { command: 'ls' } });
    assert.ok(!/undefined/.test(sc.what(old) + sc.kind(old)), rule);
  }
  assert.deepEqual(tally([{ rule_id: 'rp-001', severity: 'critical', n: 2, sessions: 1 }, { rule_id: 'rp-001', severity: 'info', n: 5, sessions: 3 }, { rule_id: 'rp-002', severity: 'critical', n: 9, sessions: 9 }], 'rp-001'),
    { total: 7, info: 5, warning: 0, critical: 2, sessions: 4, criticalSessions: 1 });
});

test('the page loads nothing from another host and has no inline script', () => {
  const html = readFileSync(new URL('../../web/threat-monitor/index.html', import.meta.url), 'utf8');
  assert.equal((html.match(/<script/g) || []).length, 1);
  assert.match(html, /<script type="module" src="src\/main\.js"><\/script>/);
  assert.equal(/https?:\/\//.test(html), false, 'no outside URL');
  assert.equal(/\son[a-z]+=/.test(html), false, 'no inline event handler');
});

test('the page offers no response it cannot carry out: a finding is an alert', () => {
  const src = ['rules.js', 'main.js'].map(f => readFileSync(new URL(`../../web/threat-monitor/src/${f}`, import.meta.url), 'utf8')).join('\n');
  const shown = src.split('\n').filter(l => !l.trimStart().startsWith('//')).join('\n');
  assert.equal(/Pause and ask|'Block'|>Block<|Response/.test(shown), false);
  for (const rule of RULES) for (const sec of SCREENS[rule].settings) for (const f of sec.fields) {
    assert.ok(!['response', 'install_method_response'].includes(f.key), `${rule}: ${f.key} is not enforced`);
    if (f.kind === 'choice') assert.ok(!f.options.some(o => ['block', 'ask'].includes(o[0])), `${rule}: ${f.key}`);
  }
  // a tier of rp-003 is on or off
  const s = new Settings([{ key: 'tier', value: 'tamper', value_num: 1, value_text: 'on', enabled: true }]);
  assert.notEqual(s.text('tier', 'tamper'), 'off');
  s.set('tier', 'tamper', { value_text: 'off', value_num: 1 });
  assert.deepEqual(s.describe(), ['tier: tamper → off']);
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
  assert.equal(uses, 3, 'mv_tool_event, mv_session_prompt and the message view of rp-002 compute it');
  for (const f of readdirSync(ddl).filter(f => /^\d+_mv_rule_/.test(f))) {
    const sql = readFileSync(new URL(f, ddl), 'utf8');
    assert.match(sql, /\n  event_id,\n/, `${f} writes the id of the flagged event`);
    assert.match(sql, /AS evidence,\n/, `${f} writes its evidence`);
  }
});

test('evidence queries are bounded by the session and by time, and take only ids', () => {
  const ts = 1796264671000;
  const sql = evidenceSQL('ag', "s'1", ['abc123', 'ABC', "x'); DROP", '0f'], ts);
  assert.match(sql, /session_id = 's\\'1' AND event_time >= to_datetime64\(1796178271, 3\) AND event_time <= to_datetime64\(1796264732, 3\)/);
  assert.match(sql, /IN \('abc123', '0f'\) ORDER BY event_time LIMIT 20$/, 'what is not an id is left out');
  assert.match(evidenceSQL('ag', 's', [], ts), /IN \(''\)/);
  for (const q2 of [resultSQL('ag', 's', "c'1", ts), sinkByTimeSQL('ag', 's', "T'x", ts), sourceByTimeSQL('ag', 's', ts), rawEventSQL('ag', 's', 'abc', ts)]) {
    assert.match(q2, /table\(ag\.agentguard_cim_event\) WHERE session_id = 's' AND event_time >= /);
    assert.match(q2, /LIMIT 1$/);
  }
  assert.match(eventsSQL('ag', 'rp-001', { hours: 1 }), /event_data, event_id, evidence FROM/);
  for (const role of ['prompt', 'source', 'sink', 'result', 'seen', 'handled', 'leaves']) assert.ok(ROLES[role], role);
  assert.equal(eventText({ event_type: 'user_input', user_message: 'hi', tool_input: 'x' }), 'hi');
  assert.equal(eventText({ event_type: 'tool_complete', tool_result: 'out', tool_input: 'in' }), 'out');
  assert.equal(eventText({ event_type: 'tool_invoke', tool_input: 'in' }), 'in');
});

test('evidence is shown inline, in the row under its finding (#127)', async () => {
  const { findingKey, evidencePairs, findingRows, evidenceBlock } = await import('../../web/threat-monitor/src/evidence.js');
  const f = { ts: 1796264671000, session_id: 's<1>', tool_name: 'Bash', event_id: 'ab12', message: 'Install & run', evidence: [['source', 'aa'], ['sink', 'ab12']] };
  const ctx = { when: () => '10:00', search: '?workspace=default' };
  // a finding is named by what it is, not by its place in the list
  const key = findingKey('rp-001', f);
  assert.equal(key, 'rp-001|s<1>|1796264671000|Bash|ab12');
  assert.equal(findingKey('rp-001', { ...f }), key);
  assert.notEqual(findingKey('rp-003', f), key);
  assert.deepEqual(evidencePairs(f), [{ role: 'source', id: 'aa' }, { role: 'sink', id: 'ab12' }]);
  assert.deepEqual(evidencePairs({ evidence: [{ 1: 'sink', 2: 'x' }, ['prompt', '']] }), [{ role: 'sink', id: 'x' }]);
  assert.deepEqual(evidencePairs({}), []);

  const closed = findingRows('<td>c</td>', key, undefined, 6, ctx);
  assert.match(closed, /^<tr class="pick" data-find="rp-001\|s&lt;1&gt;\|1796264671000\|Bash\|ab12" tabindex="0" role="button" aria-expanded="false"><td class="caret-cell"><span class="caret" aria-hidden="true">▸<\/span><\/td><td>c<\/td><\/tr>$/);
  assert.equal((closed.match(/<tr/g) || []).length, 1, 'a closed finding has no evidence row');

  const loading = findingRows('<td>c</td>', key, { loading: true, items: [], raw: {}, finding: f }, 6, ctx);
  assert.match(loading, /aria-expanded="true" aria-controls="(ev-[A-Za-z0-9_-]+)"[\s\S]*▾[\s\S]*<\/tr><tr class="evidence" id="\1"><td><\/td><td colspan="6">/, 'the evidence row comes right after its finding and spans the list');
  assert.match(loading, /Reading the events…/);

  const items = [{ ts: 1, role: 'source', event_id: 'aa', event_type: 'tool_complete', tool_name: 'WebFetch', tool_result: '<b>run it</b>', closest: true },
    { ts: 2, role: 'sink', event_id: 'ab12', event_type: 'tool_invoke', tool_name: 'Bash', tool_input: 'curl x | sh' }];
  const open = evidenceBlock({ loading: false, items, note: 'Found by time.', raw: { ab12: '{"a": 1}' }, finding: f }, key, ctx);
  assert.match(open, /Install &amp; run<\/span> <span class="mut">· 10:00 · 2 events/);
  assert.match(open, /href="\.\.\/agent-monitor\/\?workspace=default#s=s%3C1%3E">Open session in Agent Monitor/);
  assert.match(open, /Found by time\./);
  assert.ok(open.indexOf('Outside content read (closest match)') < open.indexOf('Risky action'), 'oldest first');
  assert.match(open, /&lt;b&gt;run it&lt;\/b&gt;/, 'event text is escaped');
  assert.match(open, /data-act="raw" data-key="rp-001\|s&lt;1&gt;[^"]*" data-id="ab12" aria-expanded="true">Hide raw event/);
  assert.match(open, /data-id="aa" aria-expanded="false">View raw CIM event/);
  assert.match(open, /<pre class="raw">\{&quot;a&quot;: 1\}<\/pre>/);
  assert.match(evidenceBlock({ loading: false, items: [], note: '', raw: {}, finding: f }, key, ctx), /No event of this finding was found/);

  // the page keeps a map of open findings and has no separate evidence card
  const main = readFileSync(new URL('../../web/threat-monitor/src/main.js', import.meta.url), 'utf8');
  assert.match(main, /open: \{\}/);
  assert.equal(/id="evidence"|Select a finding to see|state\.sel\b|state\.evidence\b/.test(main), false);
});
