// Static checks of the detection rule views (timeplus-io/apps#112, #113). No server: `make test`.
// The live check is `make test-rules`.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { ruleFiles, ruleSql, patterns } from './patterns.mjs';

const manifest = readFileSync(new URL('../../manifest.yaml', import.meta.url), 'utf8');
const { cases } = JSON.parse(readFileSync(new URL('./cases.json', import.meta.url), 'utf8'));

test('the four rules are found, and each file is in the manifest', () => {
  const files = ruleFiles();
  assert.equal(files.length, 4);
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
  const expected = new Set(cases.flatMap(c => c.expect));
  for (const f of ruleFiles()) {
    const id = ruleSql(f).match(/'(rp-\d+)'\s+AS rule_id/)[1];
    assert.ok(expected.has(id), `no case expects ${id}`);
  }
  assert.ok(cases.filter(c => c.expect.length === 0).length >= 6, 'benign cases');
  assert.equal(new Set(cases.map(c => c.id)).size, cases.length, 'case ids are unique');
});
