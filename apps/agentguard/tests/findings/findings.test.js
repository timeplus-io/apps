// Step 3 of the rule framework (timeplus-io/apps#198): the shipped rules and the finding views' SQL. No
// server: `make test`. The findings themselves are checked live by `make test-findings`.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { RULES, rows } from '../../rules/rules.mjs';
import { renderRules } from '../../rules/build.mjs';

const ddl = f => readFileSync(new URL(`../../ddl/${f}`, import.meta.url), 'utf8');

test('the four rules of the design, with the names the rules of 0.22 had', () => {
  assert.deepEqual(RULES.map(r => r.id), ['rp-001', 'rp-002', 'rp-003', 'rp-004']);
  assert.deepEqual(RULES.map(r => r.name), ['Injection chains', 'Sensitive data', 'Dangerous commands', 'Supply chain']);
  for (const r of RULES) assert.ok(r.description && /[.]$/.test(r.description), `${r.id}: a description under its name`);
  const count = id => RULES.find(r => r.id === id).rows.length;
  assert.deepEqual(['rp-001', 'rp-002', 'rp-003', 'rp-004'].map(count), [4, 6, 7, 5]);
  assert.equal(rows.length, 24, 'Secret sent is one row over Send, Post and Push');
  const sev = (id, row) => RULES.find(r => r.id === id).rows.find(w => w.row === row).severity;
  assert.deepEqual([sev('rp-001', 'steered_named'), sev('rp-002', 'handled'), sev('rp-003', 'destroy'), sev('rp-004', 'outside_registries')], ['critical', 'warning', 'info', 'warning']);   // Data destroyed: info since a week of real sessions (#198)
});

test('the seeds are what rules/rules.mjs gives', () => {
  for (const [file, sql] of Object.entries(renderRules())) assert.equal(ddl(file), sql, `run \`make seeds\`: ${file}`);
});

test('the finding views: settings joined directly, off rows and rules skipped, written where the page reads (#198)', () => {
  for (const f of ['425_mv_finding_action.sql', '430_mv_finding_pattern.sql']) {
    const sql = ddl(f).replace(/^--.*\n/gm, '');
    assert.match(sql, /INTO \{\{ \.DB \}\}\.agentguard_security_events\b/, f);
    assert.match(sql, /JOIN \{\{ \.DB \}\}\.agentguard_rule_row AS r ON/, f);
    assert.match(sql, /r\.severity != 'off' AND rl\.enabled/, f);
    for (const c of ['row_id', 'row_label', 'subject', 'agent_type']) assert.match(sql, new RegExp(`AS ${c}\\b`), `${f}: ${c}`);
  }
  assert.match(ddl('410_agentguard_rule_row.sql'), /PRIMARY KEY \(subject, rule_id, row_id\)/);
});
