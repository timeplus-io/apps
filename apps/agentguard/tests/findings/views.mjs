// The matches of a pattern over the last 7 days, found with the bodies of the app's own views (mv_pattern_start, mv_pattern_step), read
// from the server, with their source streams replaced by tables (timeplus-io/apps#224). Slower than the query of the page
// (web/threat-monitor/src/fw/patternsql.js) and written apart from it: what its answers are compared with.
import { q as lit } from '../../web/threat-monitor/src/queries.js';
import { parseView } from '../../web/threat-monitor/src/fw/trial.js';
import { draft } from '../../web/threat-monitor/src/fw/past.js';

const isTrue = v => v === true || Number(v) === 1 || v === 'true';

/** `P`: past(). Answers with matches(rows, table): a SELECT as the views write their rows. `table`: P.actions(change). */
export async function byViews({ db, query, P }) {
  const V = {}, names = ['mv_pattern_start', 'mv_pattern_step']; for (const r of await query(`SELECT name, create_table_query AS query FROM system.tables WHERE database = ${lit(db)} AND name IN (${names.map(lit).join(', ')})`)) V[r.name] = parseView(r.query);
  const swap = (body, name, table) => { const out = body.replace(new RegExp(`\\b${db}\\.${name}\\b`, 'g'), () => table); if (out === body) throw new Error(`no ${name} in the view`); return out; };
  const MATCH = Object.keys(V.mv_pattern_start.columns).join(', '), pattern = rows => draft(db, rows).agentguard_pattern;
  // the range join is for a stream: here its 30 minutes are a plain condition beside the window itself (within_s)
  const next = V.mv_pattern_step.body.replace(/\s+AND date_diff_within\((\d+)m, ([^(),]+), ([^(),]+)\)([\s\S]*?\bWHERE\b)/, (_, m, a, b, rest) => `${rest} date_diff('second', ${a}, ${b}) <= ${m * 60} AND `);
  if (next === V.mv_pattern_step.body) throw new Error('no range join in mv_pattern_step');
  return function matches(rows, table = P.actions()) {
    const by = {}, ends = {}, all = []; for (const r of rows) (by[r.pattern] ||= []).push(r);
    // the numbers of steps a pattern can end after: one more reading of the actions for each step
    for (const own of Object.values(by)) for (let at = new Set([0]), n = 1; at.size && n <= own.length; n++) {
      const go = own.filter(r => at.has(Number(r.from_state))); if (go.some(r => isTrue(r.final))) (ends[n] ||= []).push(...own); at = new Set(go.map(r => Number(r.to_state))); }
    for (const [n, some] of Object.entries(ends)) {
      const pat = pattern(some); let last = swap(swap(V.mv_pattern_start.body, 'agentguard_action', table), 'agentguard_pattern', pat);
      for (let i = 1; i < n; i++) last = swap(swap(swap(next, 'agentguard_action', table), 'agentguard_pattern', pat), 'agentguard_pattern_match', `(SELECT *, event_time AS _tp_time FROM (${last}))`);
      all.push(last);
    }
    return `SELECT ${MATCH} FROM (${all.map(s => `SELECT ${MATCH} FROM (${s})`).join(' UNION ALL ')}) WHERE final`;
  };
}
