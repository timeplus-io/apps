// Reads the regex patterns out of the detection rule views (ddl/*_mv_rule_*.sql).
import { readFileSync, readdirSync } from 'node:fs';

const DDL = new URL('../../ddl/', import.meta.url);
export const ruleFiles = () => readdirSync(DDL).filter(f => /^\d+_mv_rule_/.test(f)).sort();
// The SQL of a rule file without its comment lines.
export const ruleSql = f => readFileSync(new URL(f, DDL), 'utf8').split('\n').filter(l => !l.trimStart().startsWith('--')).join('\n');

// Every pattern of a match(expr, 'pattern') call: `literal` as written between the quotes of the
// SQL string, `regex` as the regex engine receives it.
export function patterns(f) {
  const sql = ruleSql(f);
  const found = [...sql.matchAll(/match\(.*?, '((?:[^'\\\n]|\\.)*)'\)/g)].map(m => ({
    file: f, literal: m[1], regex: m[1].replace(/\\([\\'])/g, '$1'),
  }));
  return { found, calls: (sql.match(/\bmatch\(/g) || []).length };
}
