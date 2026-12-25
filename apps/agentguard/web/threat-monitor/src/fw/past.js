// The last 7 days under a draft (timeplus-io/apps#224): what a pattern would have matched, what a change would have added
// to the findings, what the agents ran and how often each known action happened. For the Match line, the rows of a rule,
// "Watching since", the save bar and the search of New rule.
//
// The matches are found by the query of the SQL tab (patternsql.js) over the actions the running views recorded. An action
// that is changed on the page, or was within these days, would read some calls differently: those are read again with the
// app's own view (mv_action), read from the server, and only the events whose actions are other ones then take the place
// of the recorded ones, in the query. Every statement is a SELECT over the last 7 days that stops after 60 seconds or at
// 2 GB of memory, and nothing is written.
import { q as lit, ident } from '../queries.js';
import { parseView } from './trial.js';
import { matches as matchesOf, looksAt, slotOf, SLOTS, DAYS, SECONDS, MEMORY } from './patternsql.js';

export { DAYS, SECONDS, MEMORY };
export const SHOWN = 200, LONGEST = 240000;      // LONGEST: the server takes a statement of at most 256 KB
// Events that are read again and written into a query: how many at most, how long in one statement, how long times how often a pattern reads
// them there, how many statements they are shared out over, and how long they are kept. EVENTS: those of a pattern that are compared at most
const MANY = 20000, ROOM = 100000, READS = 1.5e6, SHARES = 40, FRESH = 60000, EVENTS = 200000, size = s => new TextEncoder().encode(s).length;
/** A question that another try does not answer. */
const tooMany = () => Object.assign(new Error('Too many events are read in another way after this change.'), { final: true });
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

/** `query(sql)` answers with rows as objects. Read once and keep: the view only changes with an update of the app. */
export async function past({ db, query, days = DAYS }) {
  const V = {}, view = 'mv_action', since = `now64(3) - to_interval_day(${Number(days)})`;
  for (const r of await query(`SELECT name, create_table_query AS query FROM system.tables WHERE database = ${lit(ident(db))} AND name = ${lit(view)}`)) V[r.name] = parseView(r.query);
  if (!V[view]) throw new Error(`The view ${view} is not on this server.`);

  const swap = (body, name, table, view) => {
    const out = body.replace(new RegExp(`\\b${db}\\.${name}\\b`, 'g'), () => table);
    if (out === body) throw new Error(`The view ${view} is not as this page expects it.`);
    return out;
  };
  const tables = body => body.replace(new RegExp(`\\b(FROM|JOIN)(\\s+)(${db}\\.agentguard_\\w+)`, 'g'), '$1$2table($3)');
  const COLS = Object.keys(V.mv_action.columns).join(', ');
  const recorded = `SELECT ${COLS} FROM table(${db}.agentguard_action) WHERE event_time > ${since}`;
  const bounded = sql => { if (size(sql) > LONGEST) throw new Error('The question is too long for the server.'); return `${sql} SETTINGS max_execution_time = ${SECONDS}, max_memory_usage = ${MEMORY}`; };

  /** The actions of the last days as a table. `add`, `remove`: definition rows of agentguard_vocab (kind action or fact, with
   *  an op) that the draft has more or less than what is saved. `touched`: rows that were saved within these days, as the
   *  running views read the calls before that with the definitions of then. Only the calls that can differ are read again: those
   *  that hold the longest word of a name that is on, and those that have the action now, with their results.
   *  `saved: true` reads the same calls with what is saved, to compare a draft with. */
  function actions(change, how) { return reread(change, how).table; }
  function reread(change = {}, how = {}, slot = null) {
    const { add = [], remove = [], touched = [] } = change, { saved = false } = how, own = slot === null ? '' : ` AND ${slotOf} = ${slot}`, stored = recorded + own;
    const all = saved ? touched : [...add, ...remove, ...touched], plain = { table: `(SELECT ${COLS}, event_time AS _tp_time FROM (${stored}))` };
    if (!all.length) return plain;
    const again = where => `SELECT ${COLS} FROM (${tables(swap(swap(V.mv_action.body, 'agentguard_vocab_current', vocab(db, saved ? {} : { add, remove }), 'mv_action'), 'agentguard_call', `(SELECT * FROM table(${db}.agentguard_call) WHERE event_time > ${since}${own}${where})`, 'mv_action'))})`;
    if (all.some(r => !moves(r))) return { table: `(SELECT ${COLS}, event_time AS _tp_time FROM (${again('')}))`, ids: '', again: again('') };      // a fact of every action
    const names = strings([...new Set(all.map(moves))]);
    // a regular expression has no word to look for: then every call is read. A fact lands only where its action is
    const words = [...add, ...touched.filter(r => r.enabled !== false)].filter(r => r.kind === 'action').map(r => (r.op === 'matches' ? '' : (r.value.toLowerCase().match(/[a-z0-9_.-]{2,}/g) || ['']).sort((a, b) => b.length - a.length)[0]));
    const has = `SELECT event_id FROM table(${db}.agentguard_action) WHERE event_time > ${since}${own} AND (has(${names}, action) OR has_any(facts['of'], ${names}))`;
    const holds = words.includes('') ? 'true' : words.length ? `array_exists(t -> multi_search_any(lower(t), ${strings([...new Set(words)])}), part_text)` : 'false';
    const ids = `(SELECT event_id FROM table(${db}.agentguard_call) WHERE event_time > ${since}${own} AND (${holds} OR event_id IN (${has})))`;
    return { table: `(SELECT ${COLS}, event_time AS _tp_time FROM (${stored} AND event_id NOT IN ${ids} UNION ALL ${again(` AND event_id IN ${ids}`)}))`, ids, again: again(` AND event_id IN ${ids}`) };
  }
  /** The events that these transition rows see in another way under the change: { events, ids, rows, each, table }, or null when there is
   *  none. `ids` leave the recorded actions, `rows` take their place; `each`: [slot, length, rows] of an event; `table`: all actions, read
   *  again in place, and only that when the events are too many; `of(slot)`: the same for the sessions of one slot. `ask(sql)` as `query`. So the calls are read again once, and not
   *  for each step of a pattern. The answer is kept for a minute, as the parts of a page ask the same. */
  const kept = new Map();
  async function read(change, rows, ask = query, how = {}) {
    const r = reread(change, how); if (!r.again) return null;
    const { where, row } = looksAt(rows), side = (fresh, from, more = '') => `SELECT event_id AS id, ${slotOf} AS slot, ${fresh} AS fresh, ${row} AS row FROM (${from}) WHERE ${where}${more}`;
    const sql = bounded(`SELECT /* past again */ id, any(slot) AS slot, array_sort(group_uniq_array_if(row, fresh)) AS rows, array_sort(group_uniq_array_if(row, NOT fresh)) AS were
FROM (${side('true', r.again)} UNION ALL ${side('false', recorded, r.ids && ` AND event_id IN ${r.ids}`)}) GROUP BY id HAVING rows != were LIMIT ${MANY + 1}`);
    for (const [k, v] of kept) if (Date.now() - v.at > FRESH) kept.delete(k); const old = kept.get(sql); if (old) return old.data;
    const got = (await ask(sql)).sort((a, b) => a.id < b.id ? -1 : 1);
    const data = !got.length ? null : { events: got.length, table: r.table, of: slot => reread(change, how, slot).table, ...(got.length > MANY ? {} : { ids: got.map(x => x.id), rows: got.flatMap(x => x.rows), each: got.map(x => [Number(x.slot), size(x.id + x.rows.join()) + 20, x.rows]) }) };
    kept.set(sql, { at: Date.now(), data }); return data;
  }

  /** The matches of one pattern, or of several, as SELECTs of pattern, event_time, event_id and segment, which together give all of them and no
   *  event twice. One, unless the events that are read again are too many for a statement: then they are shared out by their
   *  sessions, and a session that is too long alone is read again in place. `rows`: the transition rows, as ag_compile gives them for the text of the draft. `again`: what `read` gave.
   *  `names`: { isAction, isGroup } of patternsql.js. `sides`: how many of them stand in one statement. */
  function matches(rows, again = null, names = {}, sides = 1) {
    const by = {}; for (const r of rows) (by[r.pattern] ||= []).push(r); const all = Object.entries(by);
    const write = (again, slots) => { const l = all.map(([pattern, own]) => { const m = matchesOf(own, { db, ...names, again, slots, columns: ['event_time', 'event_id', 'segment'] }); return [m.reads, `SELECT ${lit(pattern)} AS pattern, event_time, event_id, segment FROM (${m.sql}\n)`]; }); return { reads: Math.max(...l.map(x => x[0])), sql: l.map(x => x[1]).join(' UNION ALL ') }; };
    if (!again) return [write(null).sql];
    const { reads } = write(null), room = Math.min(ROOM / sides / all.length, READS / reads);
    if (again.rows && again.each.reduce((n, e) => n + e[1], 0) <= room) return [write(again).sql];
    if (reads === 1 && all.length === 1) return [write({ table: again.table }).sql];      // the calls are read again in one place
    if (!again.rows) throw tooMany();
    const out = [], slots = Array.from({ length: SLOTS }, () => [0, []]); again.each.forEach((e, i) => { slots[e[0]][0] += e[1]; slots[e[0]][1].push(i); });
    for (let from = 0; from < SLOTS;) {
      let to = from, n = slots[from][0], own = [...slots[from][1]]; if (out.length === SHARES) throw tooMany();
      if (n > room) { out.push(write({ table: again.of(from) }).sql); from++; continue; }      // a long session: few enough calls to read them again in place
      while (to + 1 < SLOTS && n + slots[to + 1][0] <= room) { to++; n += slots[to][0]; own.push(...slots[to][1]); }
      out.push(write(own.length ? { ids: own.map(i => again.ids[i]), rows: own.flatMap(i => again.each[i][2]) } : null, [from, to]).sql); from = to + 1;
    }
    return out;
  }

  /** How many events a pattern matched. */
  async function count(rows, again, ask = query, names) {
    let n = 0; for (const m of matches(rows, again, names)) n += Number((await ask(bounded(`SELECT /* past counts */ count_distinct(event_id) AS n FROM (${m})`)))[0].n); return n;
  }
  /** The events that were matched, by any of the patterns: { n, last } with the newest 200, [[ts, event_id, segment]]. */
  async function found(rows, again, ask = query, names) {
    const out = { n: 0, last: [] };
    for (const m of matches(rows, again, names)) { const [r] = await ask(bounded(`SELECT /* past found */ count() AS n, to_json_string(array_slice(array_reverse_sort(t -> t.1, group_array((ts, id, seg))), 1, ${SHOWN})) AS last FROM (
  SELECT event_id AS id, max(to_unix_timestamp64_milli(event_time)) AS ts, max(segment) AS seg FROM (${m}) GROUP BY event_id)`)); if (r) { out.n += Number(r.n); out.last.push(...JSON.parse(r.last)); } }
    out.last = out.last.sort((a, b) => b[0] - a[0]).slice(0, SHOWN); return out;
  }
  /** What these events were: { event_id, row } with row = JSON [agent, tool, fed, [[part, text, segment]]]. `last`: as `found` gives it. */
  const called = last => bounded(`SELECT /* past called */ event_id, to_json_string((agent_id, tool_name, array_map(f -> array_map(j -> to_uint16(j), f), fed),
  array_filter(p -> p.1 IN ('line', 'reads', 'writes', 'tool', 'host', 'text') OR starts_with(p.1, 'arg:'), array_map((k, t, s) -> (k, substring_utf8(t, 1, 300), s), part_kind, part_text, part_seg)))) AS row
FROM table(${db}.agentguard_call) WHERE event_time >= from_unix_timestamp64_milli(to_int64(${Math.min(...last.map(l => Number(l[0]))) - 1000})) AND event_id IN (${last.map(l => lit(l[1])).join(', ')}) LIMIT ${SHOWN * 2}`);

  /** What a change does to the findings of each rule: { [rule]: { added, gone, was } }, counted in events, as a rule makes one finding of
   *  an event. A side is { rows, again, rules: [[pattern, rule]] }; one with no rows found nothing. One pattern after the other, each read
   *  once where both sides are the same; a rule of several patterns needs the events themselves, as two of them can find the same. */
  async function effect(before, after, ask = query, names = {}) {
    const rules = {}, sides = [[2, before], [1, after]]; for (const [, s] of sides) for (const [p, r] of s.rules) (rules[r] ||= new Set()).add(p);
    const got = {}; for (const p of new Set(Object.values(rules).flatMap(l => [...l]))) {
      const by = new Map(); got[p] = [];
      const read = sides.map(([bit, s]) => { const own = s.rows.filter(r => r.pattern === p); return own.length ? [bit, matches(own, s.again, names, 2)] : [bit, []]; });
      for (const [bit, l] of read) for (const m of l) by.set(m, by.get(m) | bit); if (!by.size) continue;
      // both sides in one statement, or, shared out, each part in its own
      const apart = read.some(([, l]) => l.length > 1), several = apart || Object.values(rules).some(l => l.has(p) && l.size > 1), parts = apart ? [...by].map(x => [x]) : [[...by]];
      for (const part of parts) got[p].push(...await ask(bounded(`SELECT /* past effect */ sides, count() AS n, ${several ? `group_array(${EVENTS + 1})(hex(city_hash64(event_id)))` : "cast([], 'array(string)')"} AS ids FROM (SELECT event_id, group_bit_or(side) AS sides FROM (${
        part.map(([m, bits]) => `SELECT to_uint8(${bits}) AS side, event_id FROM (${m})`).join(' UNION ALL ')}) GROUP BY event_id) GROUP BY sides`)));
      if (got[p].some(x => x.ids.length > EVENTS)) throw tooMany();
      if (apart) { const seen = new Map(); for (const x of got[p]) for (const id of x.ids) seen.set(id, seen.get(id) | x.sides); got[p] = [1, 2, 3].map(sides => { const ids = [...seen].filter(x => x[1] === sides).map(x => x[0]); return { sides, n: ids.length, ids }; }); }
    }
    const on = s => { const out = {}; for (const [p, r] of s.rules) (out[r] ||= new Set()).add(p); return out; }, was = on(before), now = on(after);
    return Object.fromEntries(Object.entries(rules).map(([r, list]) => {
      const bits = p => (was[r] && was[r].has(p) ? 2 : 0) | (now[r] && now[r].has(p) ? 1 : 0), n = [0, 0, 0, 0];      // a pattern that is in the rule on one side only
      if (list.size === 1) { const [p] = list; for (const x of got[p]) n[x.sides & bits(p)] += Number(x.n); }
      else { const seen = new Map(); for (const p of list) for (const x of got[p]) for (const id of x.ids) seen.set(id, seen.get(id) | (x.sides & bits(p))); for (const b of seen.values()) n[b]++; }
      return [r, { added: n[1], gone: n[2], was: n[2] + n[3] }];
    }));
  }

  /** How many events each action, group and name had: { name, n }. `defines`: the names written with DEFINE, [{ name, action, needs }]. */
  const known = (defines = [], table = `table(${db}.agentguard_action)`) => bounded(`SELECT /* past known */ name, count_distinct(event_id) AS n FROM (SELECT event_id, array_join(array_distinct(array_concat([action, 'any'], groups${
    defines.map(d => `, if(${[`action = ${lit(d.action)}`, ...d.needs.map(n => `ag_has(facts, ${lit(n)})`)].join(' AND ')}, [${lit(d.name)}], [])`).join('')}))) AS name FROM ${table} WHERE event_time > ${since}) GROUP BY name`);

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

  return { actions, read, bounded, matches, count, found, called, effect, known, ran, draft: (rows, change) => draft(db, rows, change), since };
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
