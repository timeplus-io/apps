// The steps of each threat and the check of its views (steps.js). The "How it works" tab that drew them
// was removed in 0.21.0: the steps lead the Settings tab, with what the rule does not catch under them.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { STEPS, viewsOf, viewState, viewNotice, changedTag } from '../../web/threat-monitor/src/steps.js';
import { SCREENS } from '../../web/threat-monitor/src/rules.js';
import { Settings } from '../../web/threat-monitor/src/settings.js';
import { ruleOf } from '../../web/threat-monitor/src/parts.js';
import { drawSettings } from '../../web/threat-monitor/src/settingsview.js';
import { RULES, rowsOf } from '../../rules/build.mjs';

const read = f => readFileSync(new URL(`../../${f}`, import.meta.url), 'utf8');
const manifest = read('manifest.yaml');
const THREATS = ['rp-001', 'rp-002', 'rp-003', 'rp-004'];

test('each threat has four steps of one short sentence, and at most four limits', () => {
  for (const rule of THREATS) {
    const w = STEPS[rule];
    assert.equal(w.steps.length, 4, rule);
    for (const s of w.steps) assert.ok(s.name && s.says.length <= 110 && /\.$/.test(s.says), `${rule}: ${s.name}`);
    assert.ok(w.limits.length >= 1 && w.limits.length <= 4, rule);
  }
});

test('the views of a threat are the ones the manifest installs, the rule view first', () => {
  for (const rule of THREATS) {
    const views = viewsOf(rule);
    assert.equal(views[0], SCREENS[rule].view, rule);
    for (const v of views) {
      assert.ok(manifest.includes(`name: ${v}\n`), `${rule}: ${v} is not installed`);
      assert.ok(!manifest.includes(`name: drop_${v}\n`), `${rule}: ${v} is dropped by an upgrade`);
    }
  }
});

test('a view that is missing, changed or stopped is said at the top of Settings and next to the name', () => {
  const sql = 'CREATE MATERIALIZED VIEW ag.mv_rule_rp003_v6 AS SELECT 1';
  const ok = { loaded: true, running: { mv_rule_rp003_v6: sql }, installed: { mv_rule_rp003_v6: { sql, app_version: '0.21.0' } }, stopped: {} };
  assert.equal(viewNotice('rp-003', viewState('rp-003', ok)), '');
  assert.equal(changedTag(viewState('rp-003', ok)), '');
  assert.equal(viewNotice('rp-003', viewState('rp-003', { loaded: false })), '', 'nothing is said before the views are read');
  const changed = viewState('rp-003', { ...ok, running: { mv_rule_rp003_v6: sql + ' WHERE 1' } });
  assert.match(viewNotice('rp-003', changed), /runs a changed query[\s\S]*<code>mv_rule_rp003_v6<\/code> no longer runs the query AgentGuard 0\.21\.0 installed/);
  assert.match(changedTag(changed), /Query changed/);
  assert.match(viewNotice('rp-003', viewState('rp-003', { loaded: true, running: {} })), /not running[\s\S]*no finding of this threat is written/);
  assert.match(viewNotice('rp-001', viewState('rp-001', { loaded: true, running: { mv_rule_rp001_v6: sql } })), /does not get what this view prepares/, 'a feeding view');
  assert.match(viewNotice('rp-003', viewState('rp-003', { ...ok, stopped: { mv_rule_rp003_v6: 'Error' } })), /reports the state “Error”/);
  // an older install has no record of the installed query: it cannot be compared, so it is not changed
  assert.equal(viewState('rp-003', { ...ok, installed: {} }).changed, null);
});

test('Settings leads with the notice, and says under the steps what the rule does not catch', () => {
  const rows = RULES.flatMap(m => rowsOf(m).map(r => ({ rule_id: m.RULE_ID, key: r.key, value: r.value, value_num: r.num, value_text: r.text, form: r.form, enabled: r.enabled, note: r.note, revision: 1, updated_by: 'install', ts: 1 })));
  const s = new Settings(rows.filter(r => r.rule_id === 'rp-003' || r.rule_id === 'shared'), { defaults: rows, ruleOf: k => ruleOf('rp-003', k) });
  const ui = { rule: 'rp-003', focus: '', editing: '', confirm: '', open: {}, tests: {}, note: '', saving: false, seen: 0, when: () => '' };
  const html = drawSettings(s, ui);
  assert.match(html, /<details class="limits" data-more="limits"><summary>What it does not catch<\/summary><ul><li>Code handed to an interpreter/);
  assert.ok(html.indexOf('What it does not catch') < html.indexOf('data-sec='), 'in the pattern card, before the parts');
  assert.equal(/\/how["'\/]|How it works/.test(html), false, 'nothing links to the removed tab');
  const off = drawSettings(s, { ...ui, views: viewState('rp-003', { loaded: true, running: {} }) });
  assert.ok(off.indexOf('hw-notice') >= 0 && off.indexOf('hw-notice') < off.indexOf('The pattern'));
});

test('no page links to the removed tab', () => {
  for (const f of ['main.js', 'evidence.js', 'observed.js', 'settingsview.js', 'parts.js', 'lineage.js', 'rules.js']) {
    const src = read(`web/threat-monitor/src/${f}`);
    assert.equal(/#\$\{[^}]*\}\/how\b|\/how['"`]|'How it works'/.test(src), false, f);
  }
  assert.match(read('web/threat-monitor/src/evidence.js'), /href="#\$\{esc\(e\.rule_id\)\}\/settings">See the steps of this detection/);
});
