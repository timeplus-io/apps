// Writes the settings each rule ships with from its source in this directory: `make seeds`.
// `--check` writes nothing and fails when a ddl file is not what the source gives (unit test).
//
// The shipped values go to agentguard_rule_defaults, which is cleared and written again at every
// install and upgrade, so it always holds what the installed version ships: the page reads it for
// "Reset list" and to mark the values an upgrade brought (#162). One seed then adds to
// agentguard_rule_config the shipped rows a deployment does not have yet. It never changes a row that
// is there, so an upgrade keeps what the user edited, and a value the user deleted (a row kept with
// enabled = false) does not come back.
import { readFileSync, writeFileSync } from 'node:fs';
import * as shared from './shared.mjs';
import * as actions from './actions.mjs';
import * as patterns from './patterns.mjs';
import * as fwrules from './rules.mjs';

const here = new URL('.', import.meta.url);
export const RULES = [shared];   // the settings of the rules of 0.22 went with them (#198, ddl/270)
export const DEFAULTS = [
  { rule: shared, file: '183_rule_defaults_shared.sql' },
];
export const FORMS = ['', 'name', 'path', 'pattern'];

// A SQL string literal: every backslash doubled (a regex escape survives), quotes escaped.
const lit = s => "'" + String(s).replaceAll('\\', '\\\\').replaceAll("'", "\\'") + "'";
const source = id => id === 'shared' ? 'shared' : id.replace('-', '');

/** The rows of a rule as objects: { key, value, num, text, note, enabled, form }. */
export function rowsOf(rule) {
  return rule.rows.map(([key, value, num, text, note, enabled = true, form = '']) => ({ key, value, num: Number(num), text, note, enabled, form }));
}

export function render({ rule }) {
  const id = rule.RULE_ID, seen = new Set(), rows = rowsOf(rule);
  for (const r of rows) {
    const k = r.key + '\u0000' + r.value;
    if (seen.has(k)) throw new Error(`${id}: ${r.key} / ${r.value} is listed twice`);
    seen.add(k);
    if (String(r.value + r.text + r.note).includes('{{')) throw new Error(`${id}: {{ is read as a template by the installer`);
    if (!FORMS.includes(r.form)) throw new Error(`${id}: ${r.key} / ${r.value}: form ${r.form}`);
  }
  const tuples = rows.map(r => `    (${lit(r.key)}, ${lit(r.value)}, ${r.num}, ${lit(r.text)}, ${lit(r.form)}, ${lit(r.note)}, ${r.enabled})`);
  return `-- Generated from rules/${source(id)}.mjs by \`make seeds\`. Edit the source, not this file.\n` +
    `-- The settings ${id} ships with, as this version has them (ddl/182 cleared the ones of the version before).\n` +
    `INSERT INTO {{ .DB }}.agentguard_rule_defaults (rule_id, key, value, value_num, value_text, form, note, enabled)\n` +
    `SELECT ${lit(id)}, s.1, s.2, s.3, s.4, s.5, s.6, s.7\nFROM (SELECT array_join([\n${tuples.join(',\n')}\n  ]) AS s)\n`;
}

// The shipped settings a deployment does not have yet, added to agentguard_rule_config (#162). From the same rows
// as the defaults, not read back from agentguard_rule_defaults: ddl/183 has only just written those, and a
// read right after an insert can miss it. Until 0.23.0 the seeds of four more rules ran in between (#198).
export const SEED_FILE = '188_seed_rule_config.sql';
export function renderSeed() {
  const tuples = rowsOf(shared).map(r => `    (${lit(r.key)}, ${lit(r.value)}, ${r.num}, ${lit(r.text)}, ${lit(r.form)}, ${lit(r.note)}, ${r.enabled})`);
  return `-- Generated from rules/shared.mjs by \`make seeds\`. Edit the source, not this file.\n` +
    `-- Adds the shipped settings a deployment does not have yet (timeplus-io/apps#162). A row that is there is\n` +
    `-- left alone: an edited value keeps the edit, and a value the user deleted (kept with enabled = false) does\n` +
    `-- not come back. A value a new version brings is added, and the page marks it as new once. The rows are the\n` +
    `-- ones ddl/183 writes to agentguard_rule_defaults, written out again: that insert may not be readable yet.\n` +
    `INSERT INTO {{ .DB }}.agentguard_rule_config (rule_id, key, value, value_num, value_text, form, note, enabled, updated_by)\n` +
    `SELECT 'shared', s.1, s.2, s.3, s.4, s.5, s.6, s.7, 'install'\nFROM (SELECT array_join([\n${tuples.join(',\n')}\n  ]) AS s)\n` +
    `WHERE ('shared', s.1, s.2) NOT IN (SELECT rule_id, key, value FROM table({{ .DB }}.agentguard_rule_config) WHERE scope = '*')\n`;
}

// 0.22.0 (#174): the lists that more than one rule reads were moved to rule_id 'shared'. The rows a
// deployment stored under a rule are moved there: ddl/217 copies them, ddl/218 deletes the old rows.
// A value stored under several rules is one shared value, in force when it is in force under any of
// them (a list that drops a value for one rule would otherwise drop it for all). It keeps its time, so
// the page does not mark it New. Its kind is the kind AgentGuard ships the value with, or for a value
// a user added, the kind its old list had: rp-003's credential files are system stores, its
// protected paths startup files and its tamper paths the files of the agent hooks.
const MOVE_FILES = { copy: '217_move_rule_lists_to_shared.sql', drop: '218_delete_moved_rule_rows.sql' };
const FALLBACK_KIND = "multi_if(key = 'credential_path' AND rule_id = 'rp-003', 'system', key IN ('credential_path', 'sensitive_path'), 'user', key = 'protected_path', 'startup', key = 'tamper_path', 'hooks', key = 'persistence_path', 'agent', value_text)";
export function renderMove() {
  const moved = Object.keys(shared.MOVED), keys = moved.map(lit).join(', ');
  const kinded = shared.rows.filter(r => ['credential_path', 'persistence_path'].includes(r[0])), kinds = kinded.map(r => lit(r[0] + ':' + r[1])), kindv = kinded.map(r => lit(r[3]));
  const target = `multi_if(${Object.entries(shared.MOVED).filter(([a, b]) => a !== b).map(([a, b]) => `key = ${lit(a)}, ${lit(b)}`).join(', ')}, key)`;
  const copy = `-- Generated from rules/shared.mjs by \`make seeds\`. Edit the source, not this file.\n` +
    `-- 0.22.0 (timeplus-io/apps#174): the lists more than one rule reads are stored once, under rule_id\n` +
    `-- 'shared', and edited on the Shared settings page. A row a deployment stored under a rule is copied\n` +
    `-- there: in force when it is in force under any rule, with the time it had (not marked New), and the\n` +
    `-- kind AgentGuard ships it with or the kind of the list it was in. ddl/218 then deletes the old rows.\n` +
    `-- After the first upgrade there is no old row, and this copies nothing.\n` +
    `INSERT INTO {{ .DB }}.agentguard_rule_config (rule_id, key, value, value_num, value_text, form, note, enabled, revision, updated_by, updated_at)\n` +
    `SELECT 'shared', nk, value, max(value_num), any(kind), any(form), any(note), max(enabled), max(revision), if(count_if(updated_by != 'install') > 0, 'upgrade', 'install'), max(updated_at)\n` +
    `FROM (\n  WITH map_from_arrays(\n    [${kinds.join(', ')}],\n    [${kindv.join(', ')}]) AS map_kind\n  SELECT ${target} AS nk, value, value_num, form, note, enabled, revision, updated_by, updated_at,\n` +
    `    if(map_kind[concat(nk, ':', value)] != '', map_kind[concat(nk, ':', value)], ${FALLBACK_KIND}) AS kind\n` +
    `  FROM table({{ .DB }}.agentguard_rule_config)\n` +
    `  WHERE rule_id IN ('rp-001', 'rp-002', 'rp-003', 'rp-004') AND scope = '*' AND key IN (${keys})\n)\nGROUP BY nk, value\n`;
  const drop = `-- Generated from rules/shared.mjs by \`make seeds\`. Edit the source, not this file.\n` +
    `-- 0.22.0 (timeplus-io/apps#174): the rows ddl/217 copied to rule_id 'shared' are deleted from the rules,\n` +
    `-- so that a list is stored once. signal_llm_judge, a switch no view ever read, goes with them.\n` +
    `DELETE FROM {{ .DB }}.agentguard_rule_config WHERE rule_id IN ('rp-001', 'rp-002', 'rp-003', 'rp-004') AND key IN (${keys}, 'signal_llm_judge')\n`;
  return { [MOVE_FILES.copy]: copy, [MOVE_FILES.drop]: drop };
}

// The names the rule framework ships with (#198, rules/actions.mjs). Added to agentguard_vocab when a
// deployment does not have the row yet: an edited or switched-off row is left as it is.
export const VOCAB_FILE = '224_seed_vocab.sql';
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
    `-- The names the rule framework ships with (timeplus-io/apps#198). A row a deployment has is left alone: an\n` +
    `-- edited value keeps the edit, and a row the user switched off stays off. A row a new version brings is added.\n` +
    `INSERT INTO {{ .DB }}.agentguard_vocab (key, value, form, value_text, note, enabled, updated_by)\n` +
    `SELECT s.1, s.2, s.3, s.4, s.5, s.6, 'install'\nFROM (SELECT array_join([\n${tuples.join(',\n')}\n  ]) AS s)\n` +
    `WHERE (s.1, s.2, s.3) NOT IN (SELECT key, value, form FROM table({{ .DB }}.agentguard_vocab))\n`;
}

// The patterns the rule framework ships with (#198, rules/patterns.mjs), added to agentguard_pattern when a
// deployment does not have the row yet.
export const PATTERN_FILE = '238_seed_patterns.sql';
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
    `-- The patterns the rule framework ships with (timeplus-io/apps#198). A row a deployment has is left alone: an edited\n` +
    `-- window or a pattern the user switched off stays as it is. A row a new version brings is added.\n` +
    `INSERT INTO {{ .DB }}.agentguard_pattern (then_action, pattern, label, first_action, first_where, then_where, window_s, link, note, enabled, updated_by)\n` +
    `SELECT s.1, s.2, s.3, s.4, s.5, s.6, s.7, s.8, s.9, true, 'install'\nFROM (SELECT array_join([\n${tuples.join(',\n')}\n  ]) AS s)\n` +
    `WHERE (s.1, s.2) NOT IN (SELECT then_action, pattern FROM table({{ .DB }}.agentguard_pattern))\n`;
}

// The rules of the framework and their rows (#198, rules/rules.mjs), added when a deployment does not have them.
export const RULE_FILE = '243_seed_rules.sql', RULE_ROW_FILE = '244_seed_rule_rows.sql';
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
  const head = `-- Generated from rules/rules.mjs by \`make seeds\`. Edit the source, not this file.\n` +
    `-- A row a deployment has is left alone: a changed severity, or a row set to off, stays. A row a new version brings is added.\n`;
  const rules = fwrules.RULES.map(r => `    (${lit(r.id)}, ${lit(r.name)}, ${lit(r.sentence)})`);
  const rows = fwrules.rows.map(([s, rule, row, label, bActs, link, named, where, sev]) =>
    `    (${lit(s)}, ${lit(rule)}, ${lit(row)}, ${lit(label)}, ${arrLit(bActs)}, ${lit(link)}, ${named}, ${mapLit(where)}, ${lit(sev)})`);
  return {
    [RULE_FILE]: head + `INSERT INTO {{ .DB }}.agentguard_rule (rule_id, name, sentence, enabled, updated_by)\n` +
      `SELECT s.1, s.2, s.3, true, 'install'\nFROM (SELECT array_join([\n${rules.join(',\n')}\n  ]) AS s)\n` +
      `WHERE s.1 NOT IN (SELECT rule_id FROM table({{ .DB }}.agentguard_rule))\n`,
    [RULE_ROW_FILE]: head + `INSERT INTO {{ .DB }}.agentguard_rule_row (subject, rule_id, row_id, label, b_actions, link, named_by_content, b_where, severity, updated_by)\n` +
      `SELECT s.1, s.2, s.3, s.4, s.5, s.6, s.7, s.8, s.9, 'install'\nFROM (SELECT array_join([\n${rows.join(',\n')}\n  ]) AS s)\n` +
      `WHERE (s.1, s.2, s.3) NOT IN (SELECT subject, rule_id, row_id FROM table({{ .DB }}.agentguard_rule_row))\n`,
  };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  let stale = 0;
  for (const s of [...DEFAULTS, ...Object.keys(MOVE_FILES).map(k => ({ file: MOVE_FILES[k], sql: renderMove()[MOVE_FILES[k]] })), { file: VOCAB_FILE, sql: renderVocab() }, { file: SEED_FILE, sql: renderSeed() }, { file: PATTERN_FILE, sql: renderPatterns() }, ...Object.entries(renderRules()).map(([file, sql]) => ({ file, sql }))]) {
    const path = new URL(`../ddl/${s.file}`, here), sql = s.sql || render(s);
    if (process.argv.includes('--check')) {
      let have = ''; try { have = readFileSync(path, 'utf8'); } catch {}
      if (have !== sql) { console.error(`ddl/${s.file} is not up to date: run \`make seeds\``); stale++; }
    } else { writeFileSync(path, sql); console.log(`ddl/${s.file}`); }
  }
  process.exit(stale ? 1 : 0);
}
