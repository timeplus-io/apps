// Writes the settings AgentGuard ships from their sources in this directory: `make seeds`.
// `--check` writes nothing and fails when a ddl file is not what the source gives (unit test).
//
// Until the official release AgentGuard is installed clean (#202, ddl/001): every seed writes all its rows, and
// nothing reads what an earlier version stored. The one exception is the seed of the definitions, which leaves out a
// row that is stored already: run over an install in use it adds what is new, and a row that a user changed or
// switched off stays as it is (rows are switched off, never deleted). Every seed writes its rows from its source: an
// INSERT … SELECT that reads what an earlier file of the same install wrote may read none.
import { readFileSync, writeFileSync } from 'node:fs';
import * as actions from './actions.mjs';
import * as patterns from './patterns.mjs';
import * as fwrules from './rules.mjs';

const here = new URL('.', import.meta.url);

// A SQL string literal: every backslash doubled (a regex escape survives), quotes escaped.
const lit = s => "'" + String(s).replaceAll('\\', '\\\\').replaceAll("'", "\\'") + "'";
const arrLit = a => `cast([${a.map(lit).join(', ')}], 'array(string)')`;
const head = src => `-- Generated from rules/${src} by \`make seeds\`. Edit the source, not this file.\n`;
const noTemplate = (what, ...v) => { if (v.join('').includes('{{')) throw new Error(`${what}: {{ is read as a template by the installer`); };

// The definitions of actions and facts (#217, step 1, rules/actions.mjs), in agentguard_vocab.
export const VOCAB_FILE = '340_seed_vocab.sql';
export function renderVocab() {
  const seen = new Set();
  for (const r of actions.rows) {
    const [kind, name, part, op, value, gives, needs] = r;
    const what = `vocab ${r.join(' / ')}`;
    if (r.length !== 7 || r.some(v => typeof v !== 'string')) throw new Error(`${what}: a row is seven texts`);
    const k = [kind, name, part, op, value, needs].join('\u0000');          // the primary key of agentguard_vocab
    if (seen.has(k)) throw new Error(`${what}: listed twice`);
    seen.add(k);
    if (r.some(v => /[\t\n]/.test(v))) throw new Error(`${what}: a tab or a line break, which the roll-up joins the rows with`);
    noTemplate(what, ...r);
    if (!actions.KINDS.includes(kind)) throw new Error(`${what}: kind ${kind}`);
    if (!/^[a-z][a-z0-9_]*$/.test(name)) throw new Error(`${what}: name ${name}`);
    if (kind === 'action' || kind === 'fact') {
      const about = kind === 'action' && actions.ABOUT.includes(part);
      if (!about && !actions.PARTS.includes(part) && !/^arg:[\w-]+$/.test(part)) throw new Error(`${what}: part ${part}`);
      if (about ? op !== '' : !actions.OPS.includes(op)) throw new Error(`${what}: op ${op}`);
      if (op === 'matches' || (kind === 'fact' && gives === '$1')) {
        try { new RegExp(value.replace(/^\(\?i\)/, ''), /^\(\?i\)/.test(value) ? 'i' : ''); } catch (e) { throw new Error(`${what}: ${e.message}`); }
      }
    }
  }
  const tuples = actions.rows.map(r => `    (${r.map(lit).join(', ')})`);
  const key = c => `concat(${c.join(", '\\t', ")})`;       // the primary key; no value holds a tab
  return head('actions.mjs') + `-- The definitions of actions and facts the rule framework ships with (timeplus-io/apps#217).\n` +
    `-- A row that is stored already is left as it is: a user may have changed it or switched it off.\n` +
    `INSERT INTO {{ .DB }}.agentguard_vocab (kind, name, part, op, value, gives, needs, enabled, updated_by)\n` +
    `SELECT s.1, s.2, s.3, s.4, s.5, s.6, s.7, true, 'install'\nFROM (SELECT array_join([\n${tuples.join(',\n')}\n  ]) AS s)\n` +
    `WHERE NOT has((SELECT group_array(${key(['kind', 'name', 'part', 'op', 'value', 'needs'])}) FROM table({{ .DB }}.agentguard_vocab)), ${key(['s.1', 's.2', 's.3', 's.4', 's.5', 's.7'])})\n`;
}

// The names step 1 makes, as ag_compile checks them: 'action:fetch', 'group:leaves', 'fact:secret'.
export function knownNames() {
  const A = actions.rows.filter(r => r[0] === 'action');
  return [...new Set([
    ...A.map(r => `action:${r[1]}`),
    ...A.filter(r => r[2] === 'group').map(r => `group:${r[4]}`), ...actions.GROUPS.map(g => `group:${g}`),
    ...actions.rows.filter(r => r[0] === 'fact').map(r => `fact:${r[1]}`), ...actions.VIEW_FACTS.map(f => `fact:${f}`),
  ])];
}

// The sentences of the patterns (#217, step 2, rules/patterns.agp) and the rows ag_compile makes of them.
export const PATTERN_SOURCE_FILE = '387_seed_pattern_source.sql', PATTERN_FILE = '390_seed_patterns.sql';
export function compiledRows() {
  const known = knownNames(), seen = new Set(), rows = [];
  for (const s of patterns.SENTENCES) {
    if (seen.has(s.kind + ' ' + s.name)) throw new Error(`${s.kind} ${s.name}: written twice`);
    seen.add(s.kind + ' ' + s.name);
    noTemplate(`${s.kind} ${s.name}`, s.text);
    if (s.kind !== 'pattern') continue;
    const a = patterns.compile(s.text, patterns.DEFINES, known);
    if (!a.ok) throw new Error(`pattern ${s.name}: ${a.error}`);
    if (a.warnings.length) throw new Error(`pattern ${s.name}: ${a.warnings.join('; ')}`);
    // the views compile with no names to check (v_pattern_compiled): the rows must be the same
    if (JSON.stringify(patterns.compile(s.text, patterns.DEFINES).rows) !== JSON.stringify(a.rows)) throw new Error(`pattern ${s.name}: the rows depend on the names`);
    rows.push(...a.rows);
  }
  return rows;
}
export function renderPatternSource() {
  const named = patterns.SENTENCES.filter(s => s.kind === 'pattern').map(s => s.name), without = named.filter(n => !patterns.SAYS[n]), loose = Object.keys(patterns.SAYS).filter(n => !named.includes(n));
  if (without.length || loose.length) throw new Error(`the sentences for people (SAYS, rules/patterns.mjs) do not fit the patterns: ${[...without, ...loose].join(', ')}`);
  const tuples = patterns.SENTENCES.map(s => `    (${lit(s.kind)}, ${lit(s.name)}, ${lit(s.text)}, ${lit(s.kind === 'pattern' ? patterns.SAYS[s.name] : '')})`);
  return head('patterns.agp') + `-- The sentences of the patterns the rule framework ships with (timeplus-io/apps#217), as they are written, and what each finds, for people (note, #224).\n` +
    `INSERT INTO {{ .DB }}.agentguard_pattern_source (kind, name, text, version, enabled, note, shipped, updated_by)\n` +
    `SELECT s.1, s.2, s.3, 1, true, s.4, true, 'install'\nFROM (SELECT array_join([\n${tuples.join(',\n')}\n  ]) AS s)\n`;
}
export function renderPatterns() {
  const tuples = compiledRows().map(r => `    (${[lit(r.pattern), r.from_state, r.to_state, r.final, lit(r.action), arrLit(r.needs), r.within_s, arrLit(r.link)].join(', ')})`);
  return head('patterns.agp') + `-- The rows ag_compile (udf/ag_compile.js) makes of the shipped patterns (timeplus-io/apps#217): what the rebuild\n` +
    `-- writes from agentguard_pattern_source, written here from the source because the install does not run the rebuild.\n` +
    `INSERT INTO {{ .DB }}.agentguard_pattern (pattern, from_state, to_state, final, action, needs, within_s, link, enabled)\n` +
    `SELECT s.1, s.2, s.3, s.4, s.5, s.6, s.7, s.8, true\nFROM (SELECT array_join([\n${tuples.join(',\n')}\n  ]) AS s)\n`;
}

// The rules and the severity each gives its patterns (#217, step 3, rules/rules.mjs).
export const RULE_FILE = '415_seed_rules.sql', RULE_PATTERN_FILE = '420_seed_rule_patterns.sql';
export function renderRules() {
  const pats = new Set(compiledRows().map(r => r.pattern)), seen = new Set();
  for (const [rule, pattern, severity, label] of fwrules.rows) {
    const id = `${rule} ${pattern}`;
    if (seen.has(id)) throw new Error(`rule pattern ${id} is listed twice`);
    seen.add(id);
    if (!pats.has(pattern)) throw new Error(`${id}: ${pattern} is not a shipped pattern`);
    if (!fwrules.SEVERITIES.includes(severity)) throw new Error(`${id}: severity ${severity}`);
    noTemplate(id, label);
  }
  const rules = fwrules.RULES.map(r => `    (${lit(r.id)}, ${lit(r.name)}, ${lit(r.description)})`);
  const rows = fwrules.rows.map(r => `    (${r.map(lit).join(', ')})`);
  return {
    [RULE_FILE]: head('rules.mjs') + `INSERT INTO {{ .DB }}.agentguard_rule (rule_id, name, description, enabled, shipped, updated_by)\n` +
      `SELECT s.1, s.2, s.3, true, true, 'install'\nFROM (SELECT array_join([\n${rules.join(',\n')}\n  ]) AS s)\n`,
    [RULE_PATTERN_FILE]: head('rules.mjs') + `INSERT INTO {{ .DB }}.agentguard_rule_pattern (rule_id, pattern, severity, label, updated_by)\n` +
      `SELECT s.1, s.2, s.3, s.4, 'install'\nFROM (SELECT array_join([\n${rows.join(',\n')}\n  ]) AS s)\n`,
  };
}

export const render = () => ({ [VOCAB_FILE]: renderVocab(), [PATTERN_SOURCE_FILE]: renderPatternSource(), [PATTERN_FILE]: renderPatterns(), ...renderRules() });

if (import.meta.url === `file://${process.argv[1]}`) {
  let stale = 0;
  for (const [file, sql] of Object.entries(render())) {
    const path = new URL(`../ddl/${file}`, here);
    if (process.argv.includes('--check')) {
      let have = ''; try { have = readFileSync(path, 'utf8'); } catch {}
      if (have !== sql) { console.error(`ddl/${file} is not up to date: run \`make seeds\``); stale++; }
    } else { writeFileSync(path, sql); console.log(`ddl/${file}`); }
  }
  process.exit(stale ? 1 : 0);
}
