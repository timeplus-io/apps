// Step 3 of the rule framework (timeplus-io/apps#198): the shipped rules and the finding views' SQL. No
// server: `make test`. The findings themselves are checked live by `make test-findings`.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { RULES, rows } from '../../rules/rules.mjs';
import { renderRules } from '../../rules/build.mjs';
import { SCREENS } from '../../web/threat-monitor/src/rules.js';

const ddl = f => readFileSync(new URL(`../../ddl/${f}`, import.meta.url), 'utf8');

test('the four rules of the design, with the names the page gives them', () => {
  assert.deepEqual(RULES.map(r => r.id), ['rp-001', 'rp-002', 'rp-003', 'rp-004']);
  for (const r of RULES) assert.equal(r.name, SCREENS[r.id].nav, r.id);
  const count = id => RULES.find(r => r.id === id).rows.length;
  assert.deepEqual(['rp-001', 'rp-002', 'rp-003', 'rp-004'].map(count), [4, 6, 7, 5]);
  assert.equal(rows.length, 24, 'Secret sent is one row over Send, Post and Push');
  const sev = (id, row) => RULES.find(r => r.id === id).rows.find(w => w.row === row).severity;
  assert.deepEqual([sev('rp-001', 'steered_named'), sev('rp-002', 'handled'), sev('rp-003', 'destroy'), sev('rp-004', 'outside_registries')], ['critical', 'warning', 'info', 'warning']);   // Data destroyed: info since a week of real sessions (#198)
});

test('the seeds are what rules/rules.mjs gives', () => {
  for (const [file, sql] of Object.entries(renderRules())) assert.equal(ddl(file), sql, `run \`make seeds\`: ${file}`);
});

test('the finding views: settings joined directly, off rows and rules skipped', () => {
  for (const f of ['246_mv_finding_action.sql', '247_mv_finding_pattern.sql']) {
    const sql = ddl(f).replace(/^--.*\n/gm, '');
    assert.match(sql, /INTO \{\{ \.DB \}\}\.agentguard_finding/, f);
    assert.match(sql, /JOIN \{\{ \.DB \}\}\.agentguard_rule_row AS r ON/, f);
    assert.match(sql, /r\.severity != 'off' AND rl\.enabled/, f);
    assert.doesNotMatch(sql, /agentguard_security_events/, `${f}: the page's findings are not written until the framework replaces the rule views`);
  }
  assert.match(ddl('242_agentguard_rule_row.sql'), /PRIMARY KEY \(subject, rule_id, row_id\)/);
});
