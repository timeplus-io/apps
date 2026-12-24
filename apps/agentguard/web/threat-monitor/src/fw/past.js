// The last 7 days under a draft (timeplus-io/apps#224): what a pattern would have matched, what a change would have added
// to the findings, what the agents ran and how often each known action happened. For the Match line, the rows of a rule,
// "Watching since", the save bar and the search of New rule.
//
// No second engine, as in trial.js: each step is the statement of the app's own materialized view (mv_action,
// mv_pattern_start, mv_pattern_step), read from the server, with its source stream replaced by a table of the past or by
// the draft. Every statement is a SELECT over the last 7 days that stops after 60 seconds or at 2 GB of memory, and
// nothing is written.
import { q as lit, ident } from '../queries.js';
import { parseView, tableOf, isTime } from './trial.js';

export const DAYS = 7, SHOWN = 200, SECONDS = 60, MEMORY = 2e9, LONGEST = 240000;      // LONGEST: the server takes a statement of at most 256 KB
const VIEWS = ['mv_action', 'mv_pattern_start', 'mv_pattern_step'];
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
const pattern = rows => `(SELECT r.8 AS pattern, r.1 AS from_state, r.2 AS to_state, r.3 AS final, r.4 AS action, r.5 AS needs, r.6 AS within_s, r.7 AS link, true AS enabled FROM (SELECT array_join([${
  rows.map(r => `(to_uint8(${Number(r.from_state)}), to_uint8(${Number(r.to_state)}), ${isTrue(r.final) ? 'true' : 'false'}, ${lit(r.action)}, ${strings(r.needs)}, to_uint32(${Number(r.within_s)}), ${strings(r.link)}, ${lit(r.pattern)})`).join(', ')}]) AS r))`;
const isTrue = v => v === true || v === 1 || v === 'true' || v === '1';
/** The draft for `trial()`, so that "Try a command" reads a command with what is on the screen. */
export const draft = (db, rows, change = {}) => ({ agentguard_vocab_current: vocab(db, change), agentguard_pattern: pattern(rows) });

/** The action a changed row can move: its own, or the one its fact belongs to; '' when every call can be read differently. */
const moves = r => r.kind === 'fact' ? r.needs : r.name;

/** `query(sql)` answers with rows as objects. Read once and keep: the views only change with an update of the app. */
export async function past({ db, query, days = DAYS }) {
  const V = {}, since = `now64(3) - to_interval_day(${Number(days)})`;
  for (const r of await query(`SELECT name, create_table_query AS query FROM system.tables WHERE database = ${lit(ident(db))} AND name IN (${VIEWS.map(lit).join(', ')})`)) V[r.name] = parseView(r.query);
  for (const v of VIEWS) if (!V[v]) throw new Error(`The view ${v} is not on this server.`);

  const swap = (body, name, table, view) => {
    const out = body.replace(new RegExp(`\\b${db}\\.${name}\\b`, 'g'), () => table);
    if (out === body) throw new Error(`The view ${view} is not as this page expects it.`);
    return out;
  };
  const tables = body => body.replace(new RegExp(`\\b(FROM|JOIN)(\\s+)(${db}\\.agentguard_\\w+)`, 'g'), '$1$2table($3)');
  const COLS = Object.keys(V.mv_action.columns).join(', '), MATCH = Object.keys(V.mv_pattern_start.columns).join(', ');
  const stored = `SELECT ${COLS} FROM table(${db}.agentguard_action) WHERE event_time > ${since}`;
  // rows that were read again stand in a statement under a name until it is sent, and are written in their places then; not
  // before it with WITH, as the engine copies such a text into every step below it. When they make the statement too long,
  // it reads the calls again itself.
  const held = new Map(); let kept = 0;
  const written = (sql, how) => sql.replace(/\bpast_rows_\d+\b/g, n => held.get(n)[how]);
  const bounded = sql => { let out = written(sql, 'rows'); if (new TextEncoder().encode(out).length > LONGEST) out = written(sql, 'inside');
    return `${out} SETTINGS max_execution_time = ${SECONDS}, max_memory_usage = ${MEMORY}`; };

  /** The actions of the last days as a table. `add`, `remove`: definition rows of agentguard_vocab (kind action or fact, with
   *  an op) that the draft has more or less than what is saved. `touched`: rows that were saved within these days, as the
   *  running views read the calls before that with the definitions of then. Only the calls that can differ are read again: those
   *  that hold the longest word of a name that is on, and those that have the action now, with their results.
   *  `saved: true` reads the same calls with what is saved, to compare a draft with. */
  function actions(change, how) { return reread(change, how).table; }
  function reread({ add = [], remove = [], touched = [] } = {}, { saved = false } = {}) {
    const all = saved ? touched : [...add, ...remove, ...touched], plain = { table: `(SELECT ${COLS}, event_time AS _tp_time FROM (${stored}))` };
    if (!all.length) return plain;
    const again = where => `SELECT ${COLS} FROM (${tables(swap(swap(V.mv_action.body, 'agentguard_vocab_current', vocab(db, saved ? {} : { add, remove }), 'mv_action'), 'agentguard_call', `(SELECT * FROM table(${db}.agentguard_call) WHERE event_time > ${since}${where})`, 'mv_action'))})`;
    if (all.some(r => !moves(r))) return { table: `(SELECT ${COLS}, event_time AS _tp_time FROM (${again('')}))` };      // a fact of every action
    const names = strings([...new Set(all.map(moves))]);
    // a regular expression has no word to look for: then every call is read. A fact lands only where its action is
    const words = [...add, ...touched.filter(r => r.enabled !== false)].filter(r => r.kind === 'action').map(r => (r.op === 'matches' ? '' : (r.value.toLowerCase().match(/[a-z0-9_.-]{2,}/g) || ['']).sort((a, b) => b.length - a.length)[0]));
    const has = `SELECT event_id FROM table(${db}.agentguard_action) WHERE event_time > ${since} AND (has(${names}, action) OR has_any(facts['of'], ${names}))`;
    const holds = words.includes('') ? 'true' : words.length ? `array_exists(t -> multi_search_any(lower(t), ${strings([...new Set(words)])}), part_text)` : 'false';
    const ids = `(SELECT event_id FROM table(${db}.agentguard_call) WHERE event_time > ${since} AND (${holds} OR event_id IN (${has})))`;
    return { table: `(SELECT ${COLS}, event_time AS _tp_time FROM (${stored} AND event_id NOT IN ${ids} UNION ALL ${again(` AND event_id IN ${ids}`)}))`, ids, again: again(` AND event_id IN ${ids}`) };
  }
  /** The same table for the patterns with these transition rows, with the calls read again once: a statement that asks for the
   *  actions in many places (a step of a pattern, a side of a comparison) would read them again in each. `ask(sql)` as `query`.
   *  Too many for a statement: the table of `actions`, which is as right and slower. */
  async function read(change, rows, ask = query, how = {}) {
    const r = reread(change, how); if (!r.again) return r.table;
    const names = [...new Set(rows.map(x => x.action))], asked = names.includes('any') ? 'true' : `(action IN (${names.map(lit).join(', ')}) OR has_any(groups, ${strings(names)}))`, types = Object.entries(V.mv_action.columns);
    const got = await ask(bounded(`SELECT /* past again */ new, row FROM (
  SELECT true AS new, to_json_string((${types.map(([c, t]) => isTime(t) ? `to_unix_timestamp64_milli(${c})` : c).join(', ')})) AS row FROM (${r.again}) WHERE ${asked}
  UNION ALL SELECT DISTINCT false AS new, event_id AS row FROM (${stored}) WHERE ${asked} AND event_id IN ${r.ids}) LIMIT 5001`));
    const now = `[${got.filter(x => isTrue(x.new)).map(x => x.row).join(',')}]`, was = JSON.stringify(got.filter(x => !isTrue(x.new)).map(x => x.row));
    if (got.length > 5000 || now.length + was.length > LONGEST / 2) return r.table;
    const name = `past_rows_${++kept}`; for (const k of held.keys()) if (held.size > 40) held.delete(k);
    held.set(name, { inside: r.table, rows: `(SELECT ${COLS}, event_time AS _tp_time FROM (${stored} AND event_id NOT IN (SELECT array_join(json_extract(${lit(was)}, 'array(string)'))) UNION ALL SELECT ${COLS} FROM ${tableOf(V.mv_action.columns, [], now)}))` });
    return name;
  }

  /** The matches of one pattern, or of several, as a SELECT. `rows`: their transition rows, as ag_compile gives them for the text of the draft. */
  function matches(rows, table = actions()) {
    // one more step for each state of the pattern. The range join is for a stream: here its 30 minutes, the longest a step
    // waits, are a plain condition beside the window itself (within_s). agentguard_pattern_match is replaced last, as its
    // table holds the other two.
    const next = V.mv_pattern_step.body.replace(/\s+AND date_diff_within\((\d+)m, ([^(),]+), ([^(),]+)\)([\s\S]*?\bWHERE\b)/, (_, m, a, b, rest) => `${rest} date_diff('second', ${a}, ${b}) <= ${m * 60} AND `), by = {}, all = [];
    if (next === V.mv_pattern_step.body) throw new Error('The view mv_pattern_step is not as this page expects it.');
    for (const r of rows) (by[r.pattern] = by[r.pattern] || []).push(r);
    // the numbers of steps a pattern can end after: only these are asked for, each with the patterns that do
    const ends = {};
    for (const own of Object.values(by)) for (let at = new Set([0]), n = 1; at.size && n <= own.length; n++) {
      const go = own.filter(r => at.has(Number(r.from_state))); if (go.some(r => isTrue(r.final))) (ends[n] = ends[n] || []).push(...own); at = new Set(go.map(r => Number(r.to_state))); }
    for (const [n, some] of Object.entries(ends)) {
      const pat = pattern(some); let last = swap(swap(V.mv_pattern_start.body, 'agentguard_action', table, 'mv_pattern_start'), 'agentguard_pattern', pat, 'mv_pattern_start');
      for (let i = 1; i < n; i++) last = swap(swap(swap(next, 'agentguard_action', table, 'mv_pattern_step'), 'agentguard_pattern', pat, 'mv_pattern_step'), 'agentguard_pattern_match', `(SELECT *, event_time AS _tp_time FROM (${last}))`, 'mv_pattern_step');
      all.push(last);
    }
    return `SELECT ${MATCH} FROM (${all.map(s => `SELECT ${MATCH} FROM (${s})`).join(' UNION ALL ')}) WHERE final`;
  }

  /** How many events each pattern matched: a row { pattern, n }, none for a pattern without a match. */
  const counts = (rows, table) => bounded(`SELECT /* past counts */ pattern, count_distinct(event_id) AS n FROM (${matches(rows, table)}) GROUP BY pattern`);
  /** The events that were matched, by any of the patterns: { n, last } with the newest 200 as JSON [[ts, event_id, segment]]. */
  const found = (rows, table) => bounded(`SELECT /* past found */ count() AS n, to_json_string(array_slice(array_reverse_sort(t -> t.1, group_array((ts, id, seg))), 1, ${SHOWN})) AS last FROM (
  SELECT event_id AS id, max(to_unix_timestamp64_milli(event_time)) AS ts, max(segment) AS seg FROM (${matches(rows, table)}) GROUP BY event_id)`);
  /** What these events were: { event_id, row } with row = JSON [agent, tool, fed, [[part, text, segment]]]. `last`: as `found` gives it. */
  const called = last => bounded(`SELECT /* past called */ event_id, to_json_string((agent_id, tool_name, array_map(f -> array_map(j -> to_uint16(j), f), fed),
  array_filter(p -> p.1 IN ('line', 'reads', 'writes', 'tool', 'host', 'text') OR starts_with(p.1, 'arg:'), array_map((k, t, s) -> (k, substring_utf8(t, 1, 300), s), part_kind, part_text, part_seg)))) AS row
FROM table(${db}.agentguard_call) WHERE event_time >= from_unix_timestamp64_milli(to_int64(${Math.min(...last.map(l => Number(l[0]))) - 1000})) AND event_id IN (${last.map(l => lit(l[1])).join(', ')}) LIMIT ${SHOWN * 2}`);

  /** What a change does to the findings of each rule: { rule, added, gone, was }, counted in events, as a rule makes one finding of an
   *  event. A side is { rows, table, rules: [[pattern, rule]] }; one with no rows found nothing. */
  function effect(before, after) {
    const side = (bit, s) => !s.rows.length ? '' : `SELECT to_uint8(${bit}) AS side, event_id, array_join(array_map(r -> r.2, array_filter(r -> r.1 = pattern, [${s.rules.map(([p, r]) => `(${lit(p)}, ${lit(r)})`).join(', ')}]))) AS rule FROM (${matches(s.rows, s.table)})`;
    return bounded(`SELECT /* past effect */ rule, count_if(sides = 1) AS added, count_if(sides = 2) AS gone, count_if(sides >= 2) AS was FROM (SELECT rule, event_id, group_bit_or(side) AS sides FROM (${[side(2, before), side(1, after)].filter(Boolean).join(' UNION ALL ')}) GROUP BY rule, event_id) GROUP BY rule`);
  }

  /** How many events each action, group and name had: { name, n }. `defines`: the names written with DEFINE, [{ name, action, needs }]. */
  const known = (defines = [], table = actions()) => bounded(`SELECT /* past known */ name, count_distinct(event_id) AS n FROM (SELECT event_id, array_join(array_distinct(array_concat([action, 'any'], groups${
    defines.map(d => `, if(${[`action = ${lit(d.action)}`, ...d.needs.map(n => `ag_has(facts, ${lit(n)})`)].join(' AND ')}, [${lit(d.name)}], [])`).join('')}))) AS name FROM ${table}) GROUP BY name`);

  /** What the agents ran, for the search of New rule: [{kind: line | reads | writes | tool, name, times}].
   *  A command is cut to what a name of an action can be: the program, without sudo and its folder, and the plain words
   *  as far as the search text reaches, else only the first of them. Options are stepped over as ag_fit does for
   *  the op `command`, so `git -C /repo push` is listed as `git push`. A command with no plain word keeps its first option
   *  if a known action fits it by more than its program: `rm -rf`. A shell is not listed as a tool: its commands are.
   *  A call and its result are one time. `actions`: the actions whose name, meaning or names hold the search text; what they fit is listed too. */
  function ran(text = '', actions = [], limit = 9) {
    const t = lit(text.toLowerCase());
    const found = !text ? 'true' : `(position(lower(name), ${t}) > 0${actions.length ? ` OR array_exists(f -> f.1 IN (${actions.map(lit).join(', ')}) AND (f.2 = kind OR (kind = 'line' AND f.2 = 'program')), fits)` : ''})`;
    return bounded(`SELECT /* past ran */ kind, name, count_distinct(call) AS times FROM (
  SELECT call, p.1 AS kind, fits,
    split_by_char(' ', replace_regexp_one(p.2, '^(sudo )?([^ =]*/)?', '')) AS w,
    array_filter((x, i) -> i > 1 AND NOT starts_with(x, '-') AND NOT (i > 2 AND starts_with(w[i - 1], '-') AND position(w[i - 1], '=') = 0), w, array_enumerate(w)) AS words,
    array_first_index(x -> NOT match(x, '^[A-Za-z][A-Za-z0-9_-]*$'), words) AS stop,
    if(stop = 0, words, array_slice(words, 1, to_int64(stop) - 1)) AS plain,
    array_first_index(i -> ${text ? `position(lower(array_string_concat(array_concat([w[1]], array_slice(plain, 1, i)), ' ')), ${t}) > 0` : 'false'}, array_enumerate(plain)) AS hit,
    multi_if(kind = 'line', array_string_concat(array_concat([w[1]], multi_if(hit > 0, array_slice(plain, 1, hit), NOT empty(plain), [plain[1]],
        starts_with(w[2], '-') AND array_exists(f -> f.2 = 'line', fits), [w[2]], [])), ' '),
      kind = 'tool', p.2, replace_regexp_one(p.2, '^(.*/|@)', '')) AS name
  FROM (
    SELECT c.call AS call, p, a.fits AS fits
    FROM (SELECT event_id, if(call_id = '', event_id, concat(session_id, call_id)) AS call, array_join(array_filter(x -> x.1 IN ('line', 'reads', 'writes') OR (x.1 = 'tool' AND NOT has(part_kind, 'line')), array_zip(part_kind, part_text, part_seg))) AS p
      FROM table(${db}.agentguard_call) WHERE event_time > ${since} AND tool_name != '') AS c
    LEFT JOIN (SELECT event_id, segment, group_uniq_array((action, split_by_char(' ', matched_by)[1])) AS fits FROM table(${db}.agentguard_action)
      WHERE event_time > ${since} AND action NOT IN ('call', 'result', 'message') GROUP BY event_id, segment) AS a
      ON c.event_id = a.event_id AND to_uint8(greatest(p.3, 1)) = a.segment
  )
) WHERE match(name, '[A-Za-z0-9]') AND ${found} GROUP BY kind, name ORDER BY times DESC, name LIMIT ${Number(limit)}`);
  }

  return { actions, read, bounded, matches, counts, found, called, effect, known, ran, draft: (rows, change) => draft(db, rows, change), since };
}

const cut = (s, n = 200) => { s = String(s ?? '').replace(/\s+/g, ' ').trim(); return s.length > n ? s.slice(0, n - 1) + '…' : s; };
const home = p => p.replace(/^\/(home|Users)\/[^/]+(?=\/|$)/, '~');
/** An event in one line, from the parts of its call: the command with what is piped into it, else the tool and its file, host or
 *  argument, else the message. */
export function lineOf([, tool, fed, parts], segment) {
  const of = kind => parts.filter(p => p[0] === kind), lines = of('line'), at = s => lines.find(l => Number(l[2]) === s);
  if (lines.length) {
    const s = at(Number(segment)) ? Number(segment) : Number(lines[0][2]), into = ((fed || [])[s - 1] || []).map(Number).filter(i => i < s && at(i)).sort((a, b) => a - b);
    return cut([...into, s].map(i => at(i)[1]).join(' | '));
  }
  const what = [...of('arg:url'), ...of('writes').map(p => ['', home(p[1])]), ...of('reads').map(p => ['', home(p[1])]), ...of('host'), ...parts.filter(p => p[0].startsWith('arg:'))][0];
  return tool ? cut(what ? `${tool} ${what[1]}` : tool) : cut((of('text')[0] || ['', ''])[1]);
}
/** The command of one segment of a call, else what lineOf says of it. */
export function commandOf(row, segment) { const l = row[3].find(p => p[0] === 'line' && Number(p[2]) === Number(segment)); return l ? cut(l[1]) : lineOf(row, segment); }
