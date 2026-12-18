// Writes the settings AgentGuard ships from their sources in this directory: `make seeds`.
// `--check` writes nothing and fails when a ddl file is not what the source gives (unit test).
//
// Until the official release AgentGuard is installed clean (#202): every seed writes all its rows, and
// nothing reads what an earlier version stored.
import { readFileSync, writeFileSync } from 'node:fs';
import * as actions from './actions.mjs';
import * as patterns from './patterns.mjs';
import * as fwrules from './rules.mjs';

const here = new URL('.', import.meta.url);

// A SQL string literal: every backslash doubled (a regex escape survives), quotes escaped.
const lit = s => "'" + String(s).replaceAll('\\', '\\\\').replaceAll("'", "\\'") + "'";

// The names the rule framework ships with (#198, rules/actions.mjs), in agentguard_vocab.
export const VOCAB_FILE = '340_seed_vocab.sql';
export function renderVocab() {
  const seen = new Set();
  for (const [key, value, form, text, note] of actions.rows) {
    const k = [key, value, form].join('\u0000');
    if (seen.has(k)) throw new Error(`vocab: ${key} / ${value} / ${form} is listed twice`);
    seen.add(k);
    if (String(value + text + note).includes('{{')) throw new Error(`vocab: {{ is read as a template by the installer`);
    if (!/^(action|fact):[a-z][a-z0-9_]*$/.test(key)) throw new Error(`vocab: ${key} is not action:<name> or fact:<name>`);
  }
  const tuples = actions.rows.map(([key, value, form, text, note, enabled = true]) => `    (${lit(key)}, ${lit(value)}, ${lit(form)}, ${lit(text)}, ${lit(note)}, ${enabled})`);
  return `-- Generated from rules/actions.mjs by \`make seeds\`. Edit the source, not this file.\n` +
    `-- The names the rule framework ships with (timeplus-io/apps#198).\n` +
    `INSERT INTO {{ .DB }}.agentguard_vocab (key, value, form, value_text, note, enabled, updated_by)\n` +
    `SELECT s.1, s.2, s.3, s.4, s.5, s.6, 'install'\nFROM (SELECT array_join([\n${tuples.join(',\n')}\n  ]) AS s)\n`;
}

// The patterns the rule framework ships with (#198, rules/patterns.mjs), in agentguard_pattern.
export const PATTERN_FILE = '390_seed_patterns.sql';
const mapLit = m => `map_from_arrays([${Object.keys(m).map(lit).join(', ')}], [${Object.values(m).map(lit).join(', ')}])`;
export function renderPatterns() {
  const known = new Set(actions.ACTIONS.map(a => a[0])), facts = new Set(actions.FACTS.map(f => f[0])), seen = new Set();
  for (const [b, name, , a, aw, bw, win, link] of patterns.rows) {
    if (seen.has(b + '|' + name)) throw new Error(`pattern ${name}: ${b} is listed twice`);
    seen.add(b + '|' + name);
    for (const x of [a, b]) if (!known.has(x)) throw new Error(`pattern ${name}: ${x} is not an action`);
    for (const f of [...Object.keys(aw), ...Object.keys(bw)]) if (!facts.has(f)) throw new Error(`pattern ${name}: ${f} is not a fact`);
    if (!(win > 0 && win <= 1800)) throw new Error(`pattern ${name}: window ${win} is not 1..1800 seconds`);
    if (!patterns.LINKS.includes(link)) throw new Error(`pattern ${name}: link ${link}`);
  }
  const tuples = patterns.rows.map(([b, name, label, a, aw, bw, win, link, note]) =>
    `    (${lit(b)}, ${lit(name)}, ${lit(label)}, ${lit(a)}, ${mapLit(aw)}, ${mapLit(bw)}, ${win}, ${lit(link)}, ${lit(note)})`);
  return `-- Generated from rules/patterns.mjs by \`make seeds\`. Edit the source, not this file.\n` +
    `-- The patterns the rule framework ships with (timeplus-io/apps#198).\n` +
    `INSERT INTO {{ .DB }}.agentguard_pattern (then_action, pattern, label, first_action, first_where, then_where, window_s, link, note, enabled, updated_by)\n` +
    `SELECT s.1, s.2, s.3, s.4, s.5, s.6, s.7, s.8, s.9, true, 'install'\nFROM (SELECT array_join([\n${tuples.join(',\n')}\n  ]) AS s)\n`;
}

// The rules of the framework and their rows (#198, rules/rules.mjs).
export const RULE_FILE = '415_seed_rules.sql', RULE_ROW_FILE = '420_seed_rule_rows.sql';
const arrLit = a => `cast([${a.map(lit).join(', ')}], 'array(string)')`;
export function renderRules() {
  const acts = new Set(actions.ACTIONS.map(a => a[0])), facts = new Set(actions.FACTS.map(f => f[0]));
  const pats = new Map(), seen = new Set();
  for (const [b, name] of patterns.rows) pats.set(name, [...(pats.get(name) || []), b]);
  for (const [s, rule, row, , bActs, link, named, where, sev] of fwrules.rows) {
    const id = `${rule} ${row} ${s}`;
    if (seen.has(id)) throw new Error(`rule row ${id} is listed twice`);
    seen.add(id);
    if (!acts.has(s) && !pats.has(s)) throw new Error(`${id}: ${s} is neither an action nor a pattern`);
    if (!fwrules.SEVERITIES.includes(sev)) throw new Error(`${id}: severity ${sev}`);
    for (const f of Object.keys(where)) if (!facts.has(f)) throw new Error(`${id}: ${f} is not a fact`);
    if ((bActs.length || link || named) && !pats.has(s)) throw new Error(`${id}: B actions, a link or named by content need a pattern`);
    for (const b of bActs) if (!pats.get(s).includes(b)) throw new Error(`${id}: ${b} is not a B of ${s}`);
    if (!patterns.LINKS.includes(link)) throw new Error(`${id}: link ${link}`);
  }
  const head = `-- Generated from rules/rules.mjs by \`make seeds\`. Edit the source, not this file.\n`;
  const rules = fwrules.RULES.map(r => `    (${lit(r.id)}, ${lit(r.name)}, ${lit(r.description)})`);
  const rows = fwrules.rows.map(([s, rule, row, label, bActs, link, named, where, sev]) =>
    `    (${lit(s)}, ${lit(rule)}, ${lit(row)}, ${lit(label)}, ${arrLit(bActs)}, ${lit(link)}, ${named}, ${mapLit(where)}, ${lit(sev)})`);
  return {
    [RULE_FILE]: head + `INSERT INTO {{ .DB }}.agentguard_rule (rule_id, name, description, shipped, enabled, updated_by)\n` +
      `SELECT s.1, s.2, s.3, true, true, 'install'\nFROM (SELECT array_join([\n${rules.join(',\n')}\n  ]) AS s)\n`,
    [RULE_ROW_FILE]: head + `INSERT INTO {{ .DB }}.agentguard_rule_row (subject, rule_id, row_id, label, b_actions, link, named_by_content, b_where, severity, updated_by)\n` +
      `SELECT s.1, s.2, s.3, s.4, s.5, s.6, s.7, s.8, s.9, 'install'\nFROM (SELECT array_join([\n${rows.join(',\n')}\n  ]) AS s)\n`,
  };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  let stale = 0;
  for (const s of [{ file: VOCAB_FILE, sql: renderVocab() }, { file: PATTERN_FILE, sql: renderPatterns() }, ...Object.entries(renderRules()).map(([file, sql]) => ({ file, sql }))]) {
    const path = new URL(`../ddl/${s.file}`, here), sql = s.sql;
    if (process.argv.includes('--check')) {
      let have = ''; try { have = readFileSync(path, 'utf8'); } catch {}
      if (have !== sql) { console.error(`ddl/${s.file} is not up to date: run \`make seeds\``); stale++; }
    } else { writeFileSync(path, sql); console.log(`ddl/${s.file}`); }
  }
  process.exit(stale ? 1 : 0);
}
