// The check of the views that run the rules (steps.js, timeplus-io/apps#136). Since the rule framework (#198) every
// rule runs on the same six views; the notice leads a rule's Settings tab and the tag stands next to its name.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { VIEWS, viewsOf, viewState, viewNotice, changedTag } from '../../web/threat-monitor/src/steps.js';

const read = f => readFileSync(new URL(`../../${f}`, import.meta.url), 'utf8');
const manifest = read('manifest.yaml');

test('the views of every rule are the six of the framework, and the manifest installs each', () => {
  assert.deepEqual(VIEWS, ['mv_tool_event_v4', 'mv_action_call', 'mv_action_message', 'mv_pattern_match', 'mv_finding_action', 'mv_finding_pattern']);
  for (const rule of ['rp-001', 'rp-004', 'my-001']) assert.deepEqual(viewsOf(rule), VIEWS, rule);
  for (const v of VIEWS) {
    assert.ok(manifest.includes(`name: ${v}\n`), `${v} is not installed`);
    assert.ok(!manifest.includes(`name: drop_${v}\n`), `${v} is dropped by an upgrade`);
  }
});

test('a view that is missing, changed or stopped is said at the top of Settings and next to the name', () => {
  const sql = 'CREATE MATERIALIZED VIEW ag.mv_finding_action AS SELECT 1';
  const running = Object.fromEntries(VIEWS.map(v => [v, v === 'mv_finding_action' ? sql : 'SELECT ' + v]));
  const ok = { loaded: true, running, installed: { mv_finding_action: { sql, app_version: '0.23.0' } }, stopped: {} };
  assert.equal(viewNotice('rp-003', viewState('rp-003', ok)), '');
  assert.equal(changedTag(viewState('rp-003', ok)), '');
  assert.equal(viewNotice('rp-003', viewState('rp-003', { loaded: false })), '', 'nothing is said before the views are read');
  assert.equal(viewNotice('rp-003', null), '');
  const changed = viewState('rp-003', { ...ok, running: { ...running, mv_finding_action: sql + ' WHERE 1' } });
  assert.match(viewNotice('rp-003', changed), /runs a changed query[\s\S]*<code>mv_finding_action<\/code> no longer runs the query AgentGuard 0\.23\.0 installed/);
  assert.match(changedTag(changed), /Query changed/);
  const gone = name => { const r = { ...running }; delete r[name]; return viewState('rp-003', { ...ok, running: r }); };
  assert.match(viewNotice('rp-003', gone('mv_finding_pattern')), /not running[\s\S]*no finding of this rule is written/, 'a view that writes the findings');
  assert.match(viewNotice('rp-003', gone('mv_action_call')), /does not get what this view prepares/, 'a feeding view');
  assert.match(viewNotice('rp-003', viewState('rp-003', { ...ok, stopped: { mv_pattern_match: 'Error' } })), /reports the state “Error”/);
  // an older install has no record of the installed query: it cannot be compared, so it is not changed
  assert.equal(viewState('rp-003', { ...ok, installed: {} }).changed, null);
  assert.match(viewNotice('rp-001', viewState('rp-001', { loaded: true, running: { mv_finding_action: '<x>' } })), /<code>mv_tool_event_v4<\/code>/, 'the first view missing is named');
});

test('no page links to the removed tab', () => {
  for (const f of ['main.js', 'evidence.js', 'observed.js', 'settingsview.js', 'parts.js', 'lineage.js', 'finding.js', 'steps.js']) {
    const src = read(`web/threat-monitor/src/${f}`);
    assert.equal(/#\$\{[^}]*\}\/how\b|\/how['"`]|'How it works'/.test(src), false, f);
  }
  assert.match(read('web/threat-monitor/src/evidence.js'), /href="#\$\{esc\(e\.rule_id\)\}\/settings">See the rows of/);
});
