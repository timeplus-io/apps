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
import * as rp001 from './rp001.mjs';
import * as rp002 from './rp002.mjs';
import * as rp003 from './rp003.mjs';
import * as rp004 from './rp004.mjs';

const here = new URL('.', import.meta.url);
export const RULES = [shared, rp001, rp002, rp003, rp004];
export const DEFAULTS = [
  { rule: shared, file: '183_rule_defaults_shared.sql' },
  { rule: rp001, file: '184_rule_defaults_rp001.sql' },
  { rule: rp002, file: '185_rule_defaults_rp002.sql' },
  { rule: rp003, file: '186_rule_defaults_rp003.sql' },
  { rule: rp004, file: '187_rule_defaults_rp004.sql' },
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

if (import.meta.url === `file://${process.argv[1]}`) {
  let stale = 0;
  for (const s of DEFAULTS) {
    const path = new URL(`../ddl/${s.file}`, here), sql = render(s);
    if (process.argv.includes('--check')) {
      let have = ''; try { have = readFileSync(path, 'utf8'); } catch {}
      if (have !== sql) { console.error(`ddl/${s.file} is not up to date: run \`make seeds\``); stale++; }
    } else { writeFileSync(path, sql); console.log(`ddl/${s.file}`); }
  }
  process.exit(stale ? 1 : 0);
}
