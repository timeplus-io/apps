// Static checks of the detection rule views (timeplus-io/apps#112, #113). No server: `make test`.
// The live check is `make test-rules`.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { ruleFiles, ruleSql, patterns } from './patterns.mjs';

const manifest = readFileSync(new URL('../../manifest.yaml', import.meta.url), 'utf8');
const { cases } = JSON.parse(readFileSync(new URL('./cases.json', import.meta.url), 'utf8'));

test('the four rules are found, and each view file is in the manifest', () => {
  const files = ruleFiles();
  const ids = new Set(files.map(f => ruleSql(f).match(/'(rp-\d+)'\s+AS rule_id/)[1]));
  assert.deepEqual([...ids].sort(), ['rp-001', 'rp-002', 'rp-003', 'rp-004']);
  for (const f of files) assert.ok(manifest.includes(`file: ddl/${f}\n`), `${f} is not listed in manifest.yaml`);
});

test('a regex escape in a rule is written with two backslashes (#113)', () => {
  // In a SQL string '\b' is a backspace character, so a pattern written with one backslash never
  // matches and nothing reports it. Every backslash in a rule must come in a pair; \' is a quote.
  for (const f of ruleFiles()) {
    const single = ruleSql(f).replaceAll('\\\\', '').replaceAll("\\'", '').match(/\\./g);
    assert.equal(single, null, `${f}: single backslash in ${single}`);
  }
});

test('every pattern of a rule can be read, and none uses an escape RE2 does not have (#112)', () => {
  for (const f of ruleFiles()) {
    const { found, calls } = patterns(f);
    assert.equal(found.length, calls, `${f}: ${calls} match() calls, ${found.length} patterns read`);
    for (const p of found) {
      // RE2 has no \uXXXX (write \x{XXXX}), no backreference and no lookaround. One such pattern
      // stops the whole view on the first row that reaches it.
      assert.equal(/\\u|\\[1-9]|\(\?[=!<]/.test(p.regex.replaceAll('\\\\', '')), false, `${f}: RE2 cannot compile ${p.regex}`);
      assert.equal(/[\x00-\x1f]/.test(p.regex), false, `${f}: control character in ${p.literal}`);
    }
  }
});

test('the cases cover every rule, with benign cases beside them', () => {
  const rp003 = JSON.parse(readFileSync(new URL('./cases-rp003.json', import.meta.url), 'utf8')).cases;
  const own = id => JSON.parse(readFileSync(new URL(`./cases-${id.replace('-', '')}.json`, import.meta.url), 'utf8')).cases;
  const expected = new Set([...cases.flatMap(c => c.expect), ...(rp003.some(c => c.tier) ? ['rp-003'] : []), ...['rp-001', 'rp-002', 'rp-004'].filter(id => own(id).some(c => c.severity || c.flow))]);
  for (const f of ruleFiles()) {
    const id = ruleSql(f).match(/'(rp-\d+)'\s+AS rule_id/)[1];
    assert.ok(expected.has(id), `no case expects ${id}`);
  }
  assert.ok(cases.filter(c => c.expect.length === 0).length >= 4, 'benign cases');
  assert.equal(new Set(cases.map(c => c.id)).size, cases.length, 'case ids are unique');
});

test('rp-003: every tier and every setting list has a case, benign cases beside them (#118)', async () => {
  const { rows, TIERS } = await import('../../rules/rp003.mjs');
  const rp003 = JSON.parse(readFileSync(new URL('./cases-rp003.json', import.meta.url), 'utf8')).cases;
  for (const t of TIERS) assert.ok(rp003.some(c => c.tier === t), `no case for tier ${t}`);
  assert.ok(rp003.filter(c => c.tier === null).length >= 15, 'benign cases');
  assert.equal(new Set(rp003.map(c => c.id)).size, rp003.length, 'case ids are unique');
  // Every seeded pattern is a regular expression JavaScript compiles: a bad one would match nothing.
  for (const [key, value] of rows) {
    if (!/^(pattern_|deny_command|allow_command)/.test(key)) continue;
    assert.doesNotThrow(() => new RegExp(value.replace(/^\(\?i\)/, '')), `${key}: ${value}`);
  }
  assert.deepEqual(rows.filter(r => r[0] === 'tier').map(r => r[1]).sort(), [...TIERS].sort(), 'a switch for every tier');
});

test('the seed of each rule is what its source gives (make seeds)', async () => {
  const { DEFAULTS: SEEDS, render } = await import('../../rules/build.mjs');
  for (const s of SEEDS) assert.equal(readFileSync(new URL(`../../ddl/${s.file}`, import.meta.url), 'utf8'), render(s), `ddl/${s.file}: run \`make seeds\``);
});

test('the cleanup of old findings names only rules that no longer write (0.16.1)', () => {
  const current = new Set(ruleFiles().map(f => ruleSql(f).match(/'([^']+)' AS rule_name/)[1]));
  for (const f of ['121_delete_old_rule_events.sql', '122_delete_old_rule_threats.sql']) {
    const sql = readFileSync(new URL(`../../ddl/${f}`, import.meta.url), 'utf8');
    assert.ok(manifest.includes(`file: ddl/${f}\n`), `${f} is not in the manifest`);
    const names = [...sql.split('IN (')[1].matchAll(/'([^']+)'/g)].map(m => m[1]);
    assert.equal(names.length, 4);
    for (const n of names) assert.ok(!current.has(n), `${n} is a current rule: its findings would be deleted at every upgrade`);
  }
});

test('no rule and no setting names a response: the app raises alerts and stops no agent', async () => {
  for (const f of ruleFiles()) assert.equal(/"response"|'block'|'ask'/.test(ruleSql(f)), false, `${f} writes a response`);
  for (const id of ['rp001', 'rp002', 'rp003', 'rp004']) {
    const { rows } = await import(`../../rules/${id}.mjs`);
    for (const r of rows) {
      assert.ok(!/response/.test(r[0]), `${id}: setting ${r[0]}`);
      assert.ok(!['block', 'ask'].includes(r[3]), `${id}: ${r[0]} ${r[1]} is ${r[3]}`);
    }
  }
});
