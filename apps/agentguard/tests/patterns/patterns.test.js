// Step 2 of the rule framework (timeplus-io/apps#217): the pattern language, its compiler ag_compile, the shipped
// patterns and the matcher's SQL. No server: `make test`. The matcher itself is checked live by `make test-patterns`.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { SENTENCES, DEFINES, compile, sentences } from '../../rules/patterns.mjs';
import { compiledRows, knownNames, renderPatterns, renderPatternSource, PATTERN_FILE, PATTERN_SOURCE_FILE } from '../../rules/build.mjs';

const ddl = f => readFileSync(new URL(`../../ddl/${f}`, import.meta.url), 'utf8').replace(/^--.*\n/gm, '');
const EXAMPLES = sentences(readFileSync(new URL('./examples.agp', import.meta.url), 'utf8'));
const KNOWN = knownNames();

test('the 14 patterns of the four rules and the 7 examples compile to 32 rows (#217, What ran)', () => {
  const shipped = SENTENCES.filter(s => s.kind === 'pattern');
  assert.equal(shipped.length, 14);
  assert.equal(EXAMPLES.length, 7);
  let n = 0;
  for (const s of [...shipped, ...EXAMPLES]) {
    const r = compile(s.text, DEFINES, KNOWN);
    assert.ok(r.ok, `${s.name}: ${r.error}`);
    assert.deepEqual(r.patterns, [s.name]);
    // without the names of step 1, the rows are the same: the views compile so (v_pattern_compiled)
    assert.deepEqual(compile(s.text, DEFINES).rows, r.rows, s.name);
    n += r.rows.length;
  }
  assert.equal(n, 32);
  assert.equal(compiledRows().length, 15, 'the rows the seed writes: those of the 14 shipped patterns');
});

test('a pattern with no link between its actions is warned about; the shipped ones have links or one action', () => {
  for (const s of SENTENCES.filter(s => s.kind === 'pattern')) assert.deepEqual(compile(s.text, DEFINES, KNOWN).warnings, [], s.name);
  const warned = EXAMPLES.filter(s => compile(s.text, DEFINES, KNOWN).warnings.length).map(s => s.name);
  assert.deepEqual(warned, ['after_outside_content', 'leak_after_page']);
  assert.match(compile('PATTERN p:\n  fetchh THEN run', DEFINES, KNOWN).warnings[0], /no step 1 definition makes the action or group "fetchh"/);
});

test('the texts the language refuses, each with its reason (#217: counting, absence, directly after, across sessions, …)', () => {
  const refused = {
    'PATTERN p:\n  fetch TIMES 3 OR MORE': ['unsupported', /counting/],
    'PATTERN p:\n  fetch TIMES 5': ['unsupported', /counting/],
    'PATTERN p:\n  fetch THEN NOT run': ['unsupported', /absence/],
    'PATTERN p:\n  fetch NEXT run': ['unsupported', /NEXT/],
    'PATTERN p ACROSS SESSIONS:\n  fetch THEN run': ['unsupported', /one session/],
    'PATTERN p:\n  fetch THEN run WHERE host != fetch.host': ['unsupported', /"!=" between two actions/],
    'PATTERN p:\n  fetch WHERE size > 10': ['unsupported', /For ">"/],
    'PATTERN p ONCE:\n  fetch THEN run': ['unsupported', /ONCE/],
    'PATTERN p:\n  fetch THEN WITHIN 45m run': ['unsupported', /30 minutes/],
    'PATTERN p:\n  (fetch OR run OR send OR push) THEN (fetch OR run OR send OR push) THEN (fetch OR run OR send OR push) THEN (fetch OR run OR send OR push)': ['unsupported', /limit is 64/],
    'PATTERN p:\n  fetch THEN WITHIN 10 run': ['bad', /a time is like 90s/],
    'PATTERN p:\n  fetch THEN run WHERE uses = install.gives': ['bad', /names no earlier action/],
    'PATTERN p:\n  fetch THEN WHERE': ['bad', /found the keyword "where"/],
    'PATTERN p: fetch\nPATTERN p: run': ['bad', /written twice/],
    'PATTERN p:\n  fetch WHERE host =': ['bad', /expected a value/],
    'PATTERN p:\n  fetch TIMES 0': ['bad', /times needs a number/],
  };
  for (const [text, [kind, why]] of Object.entries(refused)) {
    const r = compile(text, DEFINES, KNOWN);
    assert.equal(r.ok, false, text);
    assert.equal(r.kind, kind, text);
    assert.match(r.error, why, text);
    assert.deepEqual(r.rows, [], 'nothing is written');
  }
  // fixed on 2026-12-22 (the comment with ag_compile): TIMES 2 OR another action is no counting, a # in quotes is a value
  assert.ok(compile('PATTERN p:\n  fetch TIMES 2 OR run', DEFINES, KNOWN).ok);
  assert.deepEqual(compile('PATTERN p:\n  fetch WHERE host = "a#b"', DEFINES, KNOWN).rows[0].needs, ['host=a#b']);
});

test('the seeds are what rules/patterns.agp gives, and v_pattern_rows makes the same rows', () => {
  assert.equal(readFileSync(new URL(`../../ddl/${PATTERN_SOURCE_FILE}`, import.meta.url), 'utf8'), renderPatternSource(), 'run `make seeds`');
  assert.equal(readFileSync(new URL(`../../ddl/${PATTERN_FILE}`, import.meta.url), 'utf8'), renderPatterns(), 'run `make seeds`');
  // the view compiles each saved sentence with the saved DEFINE sentences and no names, as the test above does
  const v = ddl('391_v_pattern_compiled.sql');
  assert.match(v, /ag_compile\(/);
});

test('the matcher: a start view and a step view, the step a range join of 30 minutes over the matches', () => {
  const start = ddl('400_mv_pattern_start.sql'), step = ddl('401_mv_pattern_step.sql');
  assert.match(start, /INTO \{\{ \.DB \}\}\.agentguard_pattern_match/);
  assert.match(step, /INTO \{\{ \.DB \}\}\.agentguard_pattern_match/);
  assert.match(step, /date_diff_within\(30m/, 'the range condition that matched the right side on 3.5.1');
  // CLAUDE.md: a range join selects _tp_time on each side, or it matches nothing
  assert.ok((step.match(/_tp_time/g) || []).length >= 2, '_tp_time on each side of the range join');
  for (const s of [start, step]) assert.match(s, /\{\{ \.DB \}\}\.agentguard_pattern\b/, 'the settings are joined directly: a saved pattern applies at once');
  assert.match(ddl('385_agentguard_pattern.sql'), /PRIMARY KEY/);
});
