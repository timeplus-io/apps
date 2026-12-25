// A stand-in for the server behind the Settings pages (timeplus-io/apps#217): it holds the five tables, answers the pages'
// statements, runs the pattern compiler of the app (udf/ag_compile.js) and applies an INSERT by reading its literals, with
// the refusals the statement asks for (someone else saved first; a sentence that does not compile). The statements
// themselves run on a real server in the end-to-end check; this is for the behaviour of the pages.
import * as P from '../../../rules/patterns.mjs';
import { readFileSync } from 'node:fs';
import { seeds } from './seeds.mjs';
import { past } from './past.mjs';

// what a real server answered to the statements of the Test page for two texts (make test-trial with RECORD=1)
export const TRIAL = JSON.parse(readFileSync(new URL('./trial.json', import.meta.url), 'utf8'));

const TABLE = { vocab: ['vocab', ['kind', 'name', 'part', 'op', 'value', 'needs']], pattern_source: ['sources', ['kind', 'name']], rule: ['rules', ['rule_id']], rule_pattern: ['rulePatterns', ['rule_id', 'pattern']] };
const on = r => r.enabled !== false;

/** The SQL literal that starts at `i`: [value, the index after it]. Strings, numbers, booleans, tuples and arrays. */
export function literal(sql, i) {
  while (/\s/.test(sql[i])) i++;
  const c = sql[i];
  if (c === "'") { let out = ''; for (i++; sql[i] !== "'"; i++) { if (i >= sql.length) throw new Error('a string without an end'); if (sql[i] === '\\') { i++; out += { n: '\n', t: '\t', r: '\r', b: '\b', 0: '\0' }[sql[i]] ?? sql[i]; } else out += sql[i]; } return [out, i + 1]; }
  if (c === '(' || c === '[') { const out = [], end = c === '(' ? ')' : ']'; i++; for (;;) { while (/[\s,]/.test(sql[i])) i++; if (sql[i] === end) return [out, i + 1]; const [v, n] = literal(sql, i); out.push(v); i = n; } }
  let m = /^to_int64\((\d+)\)/.exec(sql.slice(i, i + 40)); if (m) return [Number(m[1]), i + m[0].length];
  m = /^(true|false|-?\d+(\.\d+)?)/.exec(sql.slice(i, i + 40)); if (!m) throw new Error('not a literal: ' + sql.slice(i, i + 60));
  return [m[1] === 'true' ? true : m[1] === 'false' ? false : Number(m[1]), i + m[0].length];
}
const after = (sql, text, from = 0) => { const i = sql.indexOf(text, from); if (i < 0) throw new Error('no ' + text); return i + text.length; };

export class Server {
  constructor(data = seeds()) { this.t = Date.now(); Object.assign(this, structuredClone(data)); for (const l of [this.vocab, this.rules, this.rulePatterns]) for (const r of l) r.at = 1; for (const r of this.vocab) r.mine ??= false; this.log = []; this.fail = null; this.rolls = true; }
  refuse(text) { throw new Error(`code: 395, message: ${text}: while executing 'FUNCTION throw_if(…)'`); }
  defines(sources = this.sources) { return sources.filter(s => s.kind === 'define' && on(s)).map(s => s.text).join('\n'); }
  compiled() { return this.sources.filter(s => s.kind === 'pattern' && on(s)).flatMap(s => { const a = P.compile(s.text, this.defines()); if (!a.ok) this.refuse('a saved pattern does not compile: read v_pattern_compiled'); return a.rows; }); }
  /** Another viewer saves a row. */
  someone(table, row) { this.write(TABLE[table][0], TABLE[table][1], row); }
  write(list, key, row) {
    const old = this[list].find(r => key.every(k => r[k] === row[k])), at = ++this.t;
    if (list === 'sources') row = { ...row, version: old && !row.version ? old.version + 1 : row.version || 1 };
    if (list === 'vocab') row = { ...row, mine: true };
    if (old) Object.assign(old, row, { at }); else this[list].push({ ...row, at });
  }
  rebuild() {
    const rows = this.compiled(), k = r => [r.pattern, r.from_state, r.to_state, r.action].join('|'), keep = new Set(rows.map(k)), mine = new Set(this.sources.filter(s => s.kind === 'pattern').map(s => s.name));
    this.patterns = [...this.patterns.filter(r => !keep.has(k(r))).map(r => mine.has(r.pattern) ? { ...r, enabled: false } : r), ...rows.map(r => ({ ...r, enabled: true }))];
  }
  insert(sql) {
    const table = /^INSERT INTO \w+\.agentguard_(\w+) \(([^)]*)\)/.exec(sql);
    if (table[1] === 'pattern') { this.rebuild(); return []; }
    const [list, key] = TABLE[table[1]], cols = table[2].split(', ').filter(c => !/^updated_/.test(c));
    const rows = literal(sql, after(sql, 'FROM (SELECT array_join('))[0].map(t => { if (t.length !== cols.length) throw new Error('a tuple does not fit the columns'); return Object.fromEntries(cols.map((c, i) => [c, t[i]])); });
    // as many stored as the page knew, each as it was
    const same = sql.indexOf(') AS stored') + 1, base = /AS same/.test(sql) && /SELECT count/.test(sql.slice(same, sql.indexOf('AS same'))) ? literal(sql, after(sql, ') IN ', same))[0] : [];
    const stored = rows.filter(r => this[list].some(s => key.every(k => s[k] === r[k]))).length;
    const fits = base.filter(b => this[list].some(s => key.every((k, i) => s[k] === b[i]) && (list === 'sources' ? s.version : s.at) === b[key.length])).length;
    if (stored !== base.length || fits !== base.length) this.refuse(literal(sql, sql.indexOf("'someone else"))[0]);
    if (list === 'sources') {
      const will = [...this.sources.filter(s => !rows.some(r => key.every(k => s[k] === r[k]))), ...rows], defines = this.defines(will);
      for (const s of will.filter(s => s.kind === 'pattern' && on(s))) if (!P.compile(s.text, defines).ok) this.refuse(rows.includes(s) ? 'the pattern does not compile: run the check to see why' : 'another pattern does not compile with this name');
    }
    for (const r of rows) this.write(list, key, r);
    return [];
  }
  roll() {
    const v = this.vocab.filter(on), T = '\t';
    return { at: this.t + 1, fit: v.filter(r => ['action', 'fact'].includes(r.kind) && r.op !== '').map(r => [r.kind, r.name, r.part, r.op, r.value, r.gives, r.needs].join(T)).sort().join('\n'),
      scan: v.filter(r => ['install', 'secret'].includes(r.kind)).map(r => [r.name, r.part, r.op, r.value, r.gives].join(T)).sort().join('\n'),
      parse: v.filter(r => r.kind === 'call').map(r => ['action:call', r.value, r.part, ''].join(T)), about: v.filter(r => r.kind === 'action' && r.op === '' && r.part !== 'known').map(r => [r.name, r.part, r.value].join(T)),
      known: v.filter(r => r.kind === 'action' && ['known', 'program'].includes(r.part)).map(r => r.value) };
  }
  /** The Test page: the recorded answer of a view for the text whose calls are asked for. */
  trial(sql) {
    if (/create_table_query AS query/.test(sql)) return TRIAL.views.filter(v => sql.includes(`'${v.name}'`));
    const view = /^SELECT \/\* (\w+) \*\//.exec(sql); if (!view) return null;
    const got = TRIAL.runs[/evil-helper/.test(sql) ? 1 : 0].answers.filter(a => a[0] === view[1]); if (got.length !== 1) throw new Error(`${got.length} recorded answers of ${view[1]}`);
    return got[0][1].map(row => ({ row }));
  }
  /** The rows of one of the pages' statements, or null when it is not one of theirs. */
  answer(sql) {
    this.log.push(sql);
    if (this.fail && this.fail.test(sql)) throw new Error('code: 1, message: the server is busy: while executing');
    if (/^INSERT/.test(sql)) return this.insert(sql);
    const before = past(sql, this.vocab, this.long); if (before) return before;
    const tried = this.trial(sql); if (tried) return tried;
    if (/^SELECT ag_compile\(/.test(sql)) { const a = [], n = 3; let i = 'SELECT ag_compile('.length; for (let k = 0; k < n; k++) { const [v, e] = literal(sql, i); a.push(v); i = e + 1; } return [{ answer: JSON.stringify(P.compile(...a)) }]; }
    if (/v_pattern_rows/.test(sql)) return this.compiled();
    if (/agentguard_vocab_current\)/.test(sql)) return this.rolls ? [this.roll()] : [];
    const m = /FROM table\(\w+\.agentguard_(vocab|pattern_source|pattern|rule|rule_pattern)\)/.exec(sql);
    return m ? structuredClone(m[1] === 'pattern' ? this.patterns : this[TABLE[m[1]][0]]) : null;
  }
}
