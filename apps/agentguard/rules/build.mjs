// Writes the seed of each rule's settings from its source in this directory: `make seeds`.
// `--check` writes nothing and fails when a ddl file is not what the source gives (unit test).
//
// A seed adds the rows a deployment does not have yet. It never changes a row that is there, so a
// reinstall or an upgrade keeps what the user turned off or edited.
import { readFileSync, writeFileSync } from 'node:fs';
import * as rp001 from './rp001.mjs';
import * as rp002 from './rp002.mjs';
import * as rp003 from './rp003.mjs';
import * as rp004 from './rp004.mjs';

const here = new URL('.', import.meta.url);
export const SEEDS = [
  { rule: rp003, file: '093_seed_rule_config_rp003.sql' },
  { rule: rp002, file: '097_seed_rule_config_rp002.sql' },
  { rule: rp001, file: '111_seed_rule_config_rp001.sql' },
  { rule: rp004, file: '118_seed_rule_config_rp004.sql' },
];

// A SQL string literal: every backslash doubled (a regex escape survives), quotes escaped.
const lit = s => "'" + String(s).replaceAll('\\', '\\\\').replaceAll("'", "\\'") + "'";

export function render({ rule }) {
  const id = rule.RULE_ID;
  const seen = new Set();
  for (const r of rule.rows) {
    const k = r[0] + '\u0000' + r[1];
    if (seen.has(k)) throw new Error(`${id}: ${r[0]} / ${r[1]} is listed twice`);
    seen.add(k);
    if (String(r[1] + r[3] + r[4]).includes('{{')) throw new Error(`${id}: {{ is read as a template by the installer`);
  }
  const tuples = rule.rows.map(([key, value, num, text, note, enabled = true]) => `    (${lit(key)}, ${lit(value)}, ${Number(num)}, ${lit(text)}, ${lit(note)}, ${enabled})`);
  return `-- Generated from rules/${id.replace('-', '')}.mjs by \`make seeds\`. Edit the source, not this file.\n` +
    `-- Adds the settings of ${id} that are not in agentguard_rule_config yet; rows that exist are left alone.\n` +
    `INSERT INTO {{ .DB }}.agentguard_rule_config (rule_id, key, value, value_num, value_text, note, enabled, updated_by)\n` +
    `SELECT ${lit(id)}, s.1, s.2, s.3, s.4, s.5, s.6, 'install'\nFROM (SELECT array_join([\n${tuples.join(',\n')}\n  ]) AS s)\n` +
    `WHERE (s.1, s.2) NOT IN (SELECT key, value FROM table({{ .DB }}.agentguard_rule_config) WHERE rule_id = ${lit(id)} AND scope = '*')\n`;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  let stale = 0;
  for (const s of SEEDS) {
    const path = new URL(`../ddl/${s.file}`, here), sql = render(s);
    if (process.argv.includes('--check')) {
      let have = ''; try { have = readFileSync(path, 'utf8'); } catch {}
      if (have !== sql) { console.error(`ddl/${s.file} is not up to date: run \`make seeds\``); stale++; }
    } else { writeFileSync(path, sql); console.log(`ddl/${s.file}`); }
  }
  process.exit(stale ? 1 : 0);
}
