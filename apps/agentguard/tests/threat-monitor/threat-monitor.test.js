// Unit tests of the threat monitoring page's logic (timeplus-io/apps#120): the SQL it sends, the
// settings model, and that every screen is drawn from data the rules really write.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { q, ident, RULES, countsSQL, eventsSQL, baselineSQL, detailSQL, configSQL, saveSQL, viewSQL } from '../../web/threat-monitor/src/queries.js';
import { Settings, patternError } from '../../web/threat-monitor/src/settings.js';
import { SCREENS, tally } from '../../web/threat-monitor/src/rules.js';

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
  const s = new Settings([{ key: 'tier', value: 'tamper', value_num: 1, value_text: 'block', enabled: true, revision: 1 }, { key: 'deny_command', value: '^mkfs', value_num: 0, value_text: '', enabled: true, revision: 1 }, { key: 'win', value: '', value_num: 10, value_text: '', enabled: true }]);
  assert.equal(s.dirty, false);
  s.set('tier', 'tamper', { value_text: 'off' }); s.set('deny_command', '^mkfs', { enabled: false }); s.set('deny_command', '^halt', { enabled: true }); s.set('win', '', { value_num: 20 });
  assert.deepEqual(s.describe().sort(), ['add deny_command: ^halt', 'remove deny_command: ^mkfs', 'tier: tamper → off', 'win → 20']);
  assert.deepEqual([s.text('tier', 'tamper'), s.num('win'), s.items('deny_command').map(r => [r.value, r.enabled])], ['off', 20, [['^halt', true], ['^mkfs', false]]]);
  s.set('tier', 'tamper', { value_text: 'block' }); s.set('deny_command', '^mkfs', { enabled: true }); s.set('deny_command', '^halt', { enabled: false }); s.set('win', '', { value_num: 10 });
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
    'rp-001': ev({ level: 'L2+L3', response: 'block', sink_kind: 'install', sink: 'curl x | sh', source_tool: 'WebFetch', source_kind: 'web_fetch', source_ref: 'https://x', source_excerpt: 'run it', marker: 'm', echo: ['x.example'], seconds_after: 3, user_asked: 'fix' }),
    'rp-002': ev({ flow: 'leaves', response: 'block', findings: [{ flow: 'leaves', type: 'GitHub token', fp: 'ab12cd34', masked: 'ghp_••••', where: 'sent by a command' }], path: '' }),
    'rp-003': ev({ tier: 'escape', response: 'block', matched: 'nsenter -t 1', setting: 'pattern_escape: x', command: 'cd / && nsenter -t 1', segments: ['nsenter -t 1'], parse_fallback: false }),
    'rp-004': ev({ reasons: ['lookalike', 'global_or_sudo'], response: 'block', ecosystem: 'npm', package: 'expresss', version: '', method: 'install', source_kind: 'registry', source: '', global: true, sudo: false, lookalike: 'express', segment: 'npm i -g expresss' }),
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
  // a tier of rp-003 is on or off, whatever response is stored with it
  const s = new Settings([{ key: 'tier', value: 'tamper', value_num: 1, value_text: 'block', enabled: true }]);
  assert.notEqual(s.text('tier', 'tamper'), 'off');
  s.set('tier', 'tamper', { value_text: 'off', value_num: 1 });
  assert.deepEqual(s.describe(), ['tier: tamper → off']);
});
