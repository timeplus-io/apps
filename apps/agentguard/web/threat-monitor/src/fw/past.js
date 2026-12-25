// The draft on the screen as tables for the app's own views (timeplus-io/apps#224): "Try a command" reads a command with
// what is not saved yet. Nothing is written.
import { q as lit, ident } from '../queries.js';

const strings = a => a.length ? `[${a.map(lit).join(', ')}]` : "cast([], 'array(string)')";
const line = r => [r.kind, r.name, r.part, r.op, r.value, r.gives || '', r.needs || ''].join('\t');      // a definition row as the roll-up `fit` holds it

/** What a change of the definitions is to the roll-up: { add, remove }, rows of agentguard_vocab. `changed` are the entries
 *  of draft.js, `stored(row)` the row as it is saved. Only rows that look at a part of an event are in `fit`. */
export function changeOf(changed, stored) {
  const add = [], remove = [];
  for (const { row } of changed) if (['action', 'fact'].includes(row.kind) && row.op) { const s = stored(row); if (s && s.enabled) remove.push(s); if (row.enabled) add.push(row); }
  return { add, remove };
}

/** The roll-up of the definitions with those of the draft, as a table: what mv_call and mv_action read. */
const vocab = (db, { add = [], remove = [] }) => `(SELECT id, array_string_concat(array_concat(array_filter(l -> l NOT IN (${lit('')}${remove.map(r => ', ' + lit(line(r))).join('')}), split_by_char('\\n', fit)), ${strings(add.map(line))}), '\\n') AS fit, scan, parse, about, known FROM table(${ident(db)}.agentguard_vocab_current))`;
/** The transition rows of the draft as a table: what mv_pattern_start and mv_pattern_step read. */
const pattern = rows => `(SELECT ${lit(rows[0].pattern)} AS pattern, r.1 AS from_state, r.2 AS to_state, r.3 AS final, r.4 AS action, r.5 AS needs, r.6 AS within_s, r.7 AS link, true AS enabled FROM (SELECT array_join([${
  rows.map(r => `(to_uint8(${Number(r.from_state)}), to_uint8(${Number(r.to_state)}), ${r.final ? 'true' : 'false'}, ${lit(r.action)}, ${strings(r.needs)}, to_uint32(${Number(r.within_s)}), ${strings(r.link)})`).join(', ')}]) AS r))`;
/** The draft for `trial()`, so that "Try a command" reads a command with what is on the screen. */
export const draft = (db, rows, change = {}) => ({ agentguard_vocab_current: vocab(db, change), agentguard_pattern: pattern(rows) });
