// Step 3 of the rule framework (timeplus-io/apps#217): the shipped rules and the finding views' SQL. No server:
// `make test`. The findings themselves are checked live by `make test-findings` and `make test-rules`.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { RULES, rows, SEVERITIES } from '../../rules/rules.mjs';
import { SENTENCES } from '../../rules/patterns.mjs';
import { renderRules } from '../../rules/build.mjs';

const ddl = f => readFileSync(new URL(`../../ddl/${f}`, import.meta.url), 'utf8');

test('the four rules of the design: a set of patterns, each at a severity (#217, step 3)', () => {
  assert.deepEqual(RULES.map(r => r.id), ['rp-001', 'rp-002', 'rp-003', 'rp-004']);
  assert.deepEqual(RULES.map(r => r.name), ['Injection chains', 'Sensitive data', 'Dangerous commands', 'Supply chain']);
  for (const r of RULES) assert.ok(r.description && /[.]$/.test(r.description), `${r.id}: a description under its name`);
  assert.equal(rows.length, 14, 'the 14 rule rows of the issue');
  const sev = id => RULES.find(r => r.id === id).patterns.map(p => p[1]);
  // decisions of 2026-12-22: Dangerous commands is five patterns, all critical; Sensitive data is two, both warning
  assert.deepEqual(sev('rp-003'), Array(5).fill('critical'));
  assert.deepEqual(sev('rp-002'), ['warning', 'warning']);
  assert.deepEqual(sev('rp-001'), ['warning', 'critical']);
  assert.deepEqual(sev('rp-004'), ['critical', 'critical', 'critical', 'warning', 'warning']);
  const shipped = SENTENCES.filter(s => s.kind === 'pattern').map(s => s.name);
  for (const [rule, pattern, severity] of rows) {
    assert.ok(shipped.includes(pattern), `${rule}: ${pattern} is a shipped pattern`);
    assert.ok(SEVERITIES.includes(severity), severity);
  }
  assert.deepEqual([...new Set(rows.map(r => r[1]))].sort(), [...shipped].sort(), 'every shipped pattern is in a rule');
});

test('the seeds are what rules/rules.mjs gives', () => {
  for (const [file, sql] of Object.entries(renderRules())) assert.equal(ddl(file), sql, `run \`make seeds\`: ${file}`);
});

test('the finding views: settings joined directly, off rows and rules skipped, one finding per rule and event, written where the pages read', () => {
  const q = f => ddl(f).replace(/^--.*\n/gm, '');
  const match = q('424_mv_rule_match.sql'), finding = q('425_mv_finding.sql'), event = q('430_mv_security_event.sql');
  assert.match(match, /JOIN \{\{ \.DB \}\}\.agentguard_rule_pattern AS rp ON m\.pattern = rp\.pattern/);
  assert.match(match, /WHERE m\.final AND rp\.severity != 'off' AND r\.enabled/);
  assert.match(finding, /GROUP BY m\.window_start, m\.rule_id, m\.session_id, m\.event_id/);
  assert.match(finding, /arg_max\(m\.severity, m\.rank\)/, 'the highest severity among the rule\'s matches');
  assert.match(finding, /EMIT TIMEOUT 2s/);
  assert.match(event, /INTO \{\{ \.DB \}\}\.agentguard_security_events\b/);
  for (const c of ['row_id', 'row_label', 'subject', 'agent_type', 'evidence', 'event_data']) assert.match(event, new RegExp(`AS ${c}\\b`), c);
  assert.match(ddl('410_agentguard_rule_pattern.sql'), /PRIMARY KEY \(rule_id, pattern\)/);
});
