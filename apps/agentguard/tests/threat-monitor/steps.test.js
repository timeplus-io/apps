// The check of the views that run the rules (steps.js, timeplus-io/apps#136). Every rule of the rule framework runs
// on the same views, those of the three steps of #217; the notice leads a rule's Settings tab.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { VIEWS, viewsOf, viewState, viewNotice } from '../../web/threat-monitor/src/steps.js';

const read = f => readFileSync(new URL(`../../${f}`, import.meta.url), 'utf8');
const manifest = read('manifest.yaml');

test('the views of every rule are those of the three steps of the framework (#217), and the manifest installs each', () => {
  assert.deepEqual(VIEWS, ['mv_tool_event', 'mv_call', 'mv_action', 'mv_pattern_start', 'mv_pattern_step', 'mv_rule_match', 'mv_finding', 'mv_security_event']);
  for (const rule of ['rp-001', 'rp-004', 'my-001']) assert.deepEqual(viewsOf(rule), VIEWS, rule);
  for (const v of VIEWS) {
    assert.ok(manifest.includes(`name: ${v}\n`), `${v} is not installed`);
  }
});

test('a view that is missing or stopped is said at the top of Settings', () => {
  const sql = 'CREATE MATERIALIZED VIEW ag.mv_finding AS SELECT 1';
  const running = Object.fromEntries(VIEWS.map(v => [v, v === 'mv_finding' ? sql : 'SELECT ' + v]));
  const ok = { loaded: true, running, stopped: {} };
  assert.equal(viewNotice('rp-003', viewState('rp-003', ok)), '');
  assert.equal(viewNotice('rp-003', viewState('rp-003', { loaded: false })), '', 'nothing is said before the views are read');
  assert.equal(viewNotice('rp-003', null), '');
  const gone = name => { const r = { ...running }; delete r[name]; return viewState('rp-003', { ...ok, running: r }); };
  assert.match(viewNotice('rp-003', gone('mv_security_event')), /not running[\s\S]*no finding of this rule is written/, 'a view that writes the findings');
  assert.match(viewNotice('rp-003', gone('mv_action')), /does not get what this view prepares/, 'a feeding view');
  assert.match(viewNotice('rp-003', viewState('rp-003', { ...ok, stopped: { mv_pattern_step: 'Error' } })), /reports the state “Error”/);
  assert.match(viewNotice('rp-001', viewState('rp-001', { loaded: true, running: { mv_finding: '<x>' } })), /<code>mv_tool_event<\/code>/, 'the first view missing is named');
});

test('no page links to the removed tab', () => {
  for (const f of ['main.js', 'evidence.js', 'observed.js', 'lineage.js', 'finding.js', 'steps.js']) {
    const src = read(`web/threat-monitor/src/${f}`);
    assert.equal(/#\$\{[^}]*\}\/how\b|\/how['"`]|'How it works'/.test(src), false, f);
  }
  assert.match(read('web/threat-monitor/src/evidence.js'), /href="#\$\{esc\(e\.rule_id\)\}\/settings">See the patterns of/);
});
