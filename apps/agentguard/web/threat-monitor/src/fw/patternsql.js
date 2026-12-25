// A pattern as the query that finds its matches (timeplus-io/apps#224): what the SQL tab shows. Pure: the rows ag_compile
// makes of a sentence in, a SELECT out, to be read by a person and to run as it stands in the SQL editor.
//
// The rows are a tree: every state on the way has one row that leads to it. So a state is one step of WITH, joined to
// the step before it on the session, and the rows that end a pattern are the SELECT at the end. States that alternatives lead
// to (`read_secrets OR vault_yml`) and that go on in the same way are one step; ways that part and go on in the same way (ALL in
// any order) meet in one step, the UNION ALL of their last ones. The conditions are those of
// mv_pattern_start and mv_pattern_step, written out for this one pattern; `make test-trial` compares the events.
//
// The numbers of the last 7 days (past.js) are read with the same query, so the Match line and the SQL tab say the same.
import { q as lit, ident } from '../queries.js';
import { inOrder, itemsOf, MAX_MINUTES } from './language.js';
import { FIXED_GROUPS } from './model.js';

export const DAYS = 7, SECONDS = 60, MEMORY = 2e9;
const COLUMNS = ['event_time', 'session_id', 'agent_id', 'tool_name', 'event_id'];
// what an action needs to be read by the next step; `packages` as `package` of mv_pattern_step
const PACKAGES = String.raw`-- the package an install names, in small letters, as a page may write it with capitals. Not a path, a URL or a file
    if(action = 'install', array_map(t -> lower(t), array_filter(t -> match(t, '^(@[\\w.-]+/)?[\\w.-]+$')
      AND NOT match(t, '\\.(tgz|gz|zip|whl|gem|deb|rpm|vsix)$'), facts['target'])), []) AS packages`;
// names a step or a column cannot have: words of SQL, and what the query itself uses
const TAKEN = new Set(('all and anti any array as asc asof between by case cast changelog create cross cte cube date desc describe distinct drop else emit end except exists explain false fetch fill final first following for format from full ' +
  'function global grant group having if ilike in index inf inner insert intersect interval into is join kill last lateral latest left like limit live local map materialized nan natural not null nulls offset on only or order outer over partition preceding prewhere ' +
  'primary range recursive rename replace right rollup row rows sample select semi set settings show some stream system table then ties time timestamp to top totals trailing true truncate tuple unbounded union unique update use using values view watch when where window with ' +
  'actions later facts groups action segment packages event_time session_id agent_id tool_name event_id').split(' '));
const word = (s, taken, more) => {
  let w = String(s).replace(/[^A-Za-z0-9_]+/g, '_').replace(/^(?=\d|$)/, '_'); if (TAKEN.has(w.toLowerCase())) w += more;
  let out = w, n = 1; while (taken.has(out.toLowerCase())) out = `${w}_${++n}`; taken.add(out.toLowerCase()); return out;
};

/** What the actions of a sentence are called there, for the names of the steps: { [action and conditions]: name }. */
export function calledIn(form, defines) {
  const out = {}, own = Object.fromEntries((defines || []).map(d => [d.name, d.item])), needs = i => i.where.filter(c => !c.from).map(c => c.fact + c.op + c.value);
  for (const i of form ? itemsOf(form.steps) : []) { const d = own[i.action]; out[JSON.stringify([d ? d.action : i.action, [...(d ? needs(d) : []), ...needs(i)]])] ||= i.label || i.action; }
  return out;
}

// the links of a row, [fact, state, its fact]: `target=names` is a fact of the step before, `target=1.names` of state 1
const links = r => r.link.map(l => { const at = l.indexOf('='), key = l.slice(at + 1), m = l.includes('.') ? /^(\d+)\.(.*)$/.exec(key) : ['', r.from_state, key]; return [l.slice(0, at), m && Number(m[1]), m && m[2]]; });
/** The rows with fewer states, and the steps where ways meet: { rows, meets: { state: [states] } }. A row that stands for alternatives
 *  holds all of them (`alts`). */
function fewer(all) {
  let rows = all.map(r => ({ ...r, alts: [r] })), next = 1000; const meets = {}, seen = new Map();
  const out = s => rows.filter(r => r.from_state === s), under = s => out(s).filter(r => !r.final).flatMap(r => [r.to_state, ...under(r.to_state)]);
  // how it goes on from a state, whatever the numbers of the states: a link to a state from here on by its place, to one before by its number.
  // Each text is a number: written into the one above it, it would double with every step
  const meet = s => Object.keys(meets).find(m => meets[m].includes(s)), num = t => seen.get(t) || (seen.set(t, seen.size + 1), seen.size);
  const goes = (s, way = [s]) => num(meet(s) ? `meet ${meet(s)}` : JSON.stringify(out(s).map(r => [r.final, r.alts.map(a => [a.action, a.needs, a.within_s, links({ ...a, from_state: s }).map(([f, to, x]) => [f, way.includes(to) ? way.indexOf(to) : `before ${to}`, x])]), r.final ? '' : goes(r.to_state, [...way, r.to_state])])));
  const drop = s => { const gone = new Set([s, ...under(s)]); rows = rows.filter(r => !gone.has(r.from_state)); };
  const same = pick => { const by = new Map(); for (const r of pick) { const k = goes(r.to_state); by.set(k, [...(by.get(k) || []), r]); } return [...by.values()].filter(l => l.length > 1).sort((a, b) => under(b[0].to_state).length - under(a[0].to_state).length)[0]; };      // the longest first: the others may be a part of it
  const one = s => { for (let l; (l = same(out(s).filter(r => !r.final)));) { for (const r of l.slice(1)) { drop(r.to_state); rows = rows.filter(x => x !== r); l[0].alts.push(...r.alts); } } for (const r of out(s)) if (!r.final) one(r.to_state); };
  one(0);
  // a link to the last action before the ways meet would need it under one name: these ways stay apart
  const own = s => [s, ...under(s)].some(x => out(x).some(r => links(r).some(l => l[1] === s)));
  for (let l; (l = same(rows.filter(r => !r.final && !(r.to_state in meets) && out(r.to_state).length && !own(r.to_state))));) {
    const to = ++next; meets[to] = l.map(r => r.to_state); for (const r of l.slice(1)) drop(r.to_state);
    for (const r of rows) if (r.from_state === l[0].to_state) r.from_state = to;
  }
  return { rows, meets };
}

// ---- actions that are read again ----
const PARTS = ['event_time', 'session_id', 'agent_id', 'tool_name', 'event_id', 'segment', 'action', 'groups', 'facts'], TYPE = 'array(tuple(int64, string, string, string, string, uint8, string, array(string), map(string, array(string))))';
const need = n => { const not = n.indexOf('!='), i = not > 0 ? not : n.indexOf('='); return [not > 0, n.slice(0, i), n.slice(i + (not > 0 ? 2 : 1))]; };      // as ag_has: the first != counts before the first =
const holds = (at, n) => { const [not, fact, value] = need(n); return `${not ? 'NOT ' : ''}has(${at}facts[${lit(fact)}], ${lit(value)})`; };
/** The sessions fall into so many slots: a pattern is matched within a session, so each slot can be asked for on its own. */
export const SLOTS = 1024, slotOf = `city_hash64(session_id) % ${SLOTS}`;
/** What the rows look at: { where } the actions that fit one of them, as a condition, and { row } such an action as one JSON text with
 *  the facts and groups they look at. Two readings of an event that give the same rows are the same to these patterns. */
export function looksAt(rows) {
  const names = [...new Set(rows.map(r => r.action))].filter(a => a !== 'any'), facts = [...new Set(rows.flatMap(r => [...r.needs.map(n => need(n)[1]), ...links({ ...r, from_state: Number(r.from_state) }).flatMap(l => [l[0], l[2]])]))].sort();
  const each = [...new Set(rows.map(r => [...(r.action === 'any' ? [] : [`(action = ${lit(r.action)} OR has(groups, ${lit(r.action)}))`]), ...[...new Set(r.needs)].map(n => holds('', n))].join(' AND ')))];
  const list = a => a.length ? `[${a.map(lit).join(', ')}]` : "cast([], 'array(string)')";
  return { where: each.includes('') ? 'true' : `(${each.join(' OR ')})`,
    row: `to_json_string((to_unix_timestamp64_milli(event_time), session_id, agent_id, tool_name, event_id, segment, action, array_sort(array_filter(g -> has(${list(names)}, g), groups)), ${facts.length ? `map_from_arrays(${list(facts)}, [${facts.map(f => `array_sort(facts[${lit(f)}])`).join(', ')}])` : "map_from_arrays(cast([], 'array(string)'), cast([], 'array(array(string))'))"}))` };
}
/** The recorded actions, with those of the events in `again` in place of their own: { ids, rows } with rows as looksAt().row,
 *  or { table }, all actions with those read again, when they are too many to be written down. */
function actionsOf(table, recent, again) {
  if (!again) return `FROM ${table}\n    WHERE ${recent}`;
  if (!again.rows) return `FROM ${again.table}`;
  const list = (l, pad) => l.join(`,\n${pad}`), n = again.ids.length, cols = PARTS.map((c, i) => i ? `r.${i + 1} AS ${c}` : 'from_unix_timestamp64_milli(r.1) AS event_time');
  return `FROM (
      SELECT ${PARTS.join(', ')}
      FROM ${table}
      WHERE ${recent}
        -- ${n === 1 ? 'this event is' : `these ${n.toLocaleString('en-US')} events are`} read with the actions as they are now, not as they were recorded
        AND event_id NOT IN (${list(again.ids.map(lit), '          ')})${again.rows.length ? `
      UNION ALL
      SELECT ${cols.join(', ')}
      FROM (SELECT array_join(json_extract(${lit(`[\n${list(again.rows, '')}]`)},
        ${lit(TYPE)})) AS r)` : ''}
    )`;
}

/** What a name in a pattern can be, by the definitions of the page: { isAction, isGroup }. */
export function naming(fw) {
  const all = [...fw.vocab, ...fw.off].filter(r => r.kind === 'action'), acts = new Set([...fw.actions(), ...all].map(r => r.name)), groups = new Set([...FIXED_GROUPS, ...all.filter(r => r.part === 'group').map(r => r.value)]);
  return { isAction: n => acts.has(n), isGroup: n => groups.has(n) };
}

/** `rows`: as ag_compile gives them. `called`: calledIn(). `isAction(name)`, `isGroup(name)`: what a name in a pattern can be;
 *  a name that can be both, or is not known, is looked for in both places, as the views do. `title`: the name on the page.
 *  `note`: a line for the comment on top. `again`: see actionsOf. Answers with the text of the statement. */
export function matchSQL(rows, { title, note = '', ...how }) {
  return [`The events of the last ${DAYS} days that match ${String(title).replace(/\s+/g, ' ')}.`, 'The running views make the same check on each new event.', ...(note ? [note] : [])].map(l => `-- ${l}\n`).join('') +
    `${matches(rows, how).sql}\nORDER BY event_time DESC\nSETTINGS max_execution_time = ${SECONDS}, max_memory_usage = ${MEMORY}`;
}

/** The query itself, for a statement around it: { sql, reads } with how often it reads the actions. `columns`: what it gives of an event.
 *  `slots`: [from, to], only the sessions of these, of SLOTS. */
export function matches(rows, { db, called = {}, isAction = () => true, isGroup = () => true, again = null, slots = null, columns = COLUMNS }) {
  const made = fewer(inOrder(rows)), meets = made.meets; rows = made.rows;
  const into = new Map(rows.filter(r => !r.final).map(r => [r.to_state, r])), names = new Set(), cols = new Set(), name = {}, col = {}, keep = {}, order = [];
  const from = s => meets[s] || (into.has(s) ? [into.get(s).from_state] : []), says = r => called[JSON.stringify([r.action, r.needs])] || r.action;
  // each step after those it reads
  for (let left = [...into.keys(), ...Object.keys(meets).map(Number)]; left.length;) { const s = left.find(x => from(x).every(f => !f || order.includes(f))); if (s === undefined) throw new Error('The steps of the pattern are not in an order.'); order.push(s); left = left.filter(x => x !== s); }
  const either1 = l => l.length < 4 ? l.join('_or_') : `${l[0]}_or_${l.length - 1}_more`;
  for (const s of order) name[s] = word(either1(meets[s] ? meets[s].map(x => name[x]) : [...new Set(into.get(s).alts.map(says))]), names, '_step');
  // every step from the state of a link on keeps the fact, in a column named after both
  const reaches = (s, to) => s === to || from(s).some(f => reaches(f, to)), hold = (s, to, id) => { if (!s) return; (keep[s] ||= new Set()).add(id); if (s !== to) for (const f of from(s)) hold(f, to, id); };
  for (const r of rows) for (const x of r.alts) for (const [, state, fact] of links({ ...x, from_state: r.from_state })) {
    if (!state || !reaches(r.from_state, state)) continue;
    const id = `${state}.${fact}`; col[id] ||= word(`${name[state]}_${fact}`, cols, '_fact'); hold(r.from_state, state, id);
  }
  let packages = false; const told = new Set(), once = t => told.has(t) ? '' : told.add(t) && t;

  // ---- the conditions of a row: [text, what to say of it] ----
  const does = (at, a) => a === 'any' ? [] : isAction(a) && !isGroup(a) ? [`${at}action = ${lit(a)}`] : isGroup(a) && !isAction(a) ? [`has(${at}groups, ${lit(a)})`] : [`(${at}action = ${lit(a)} OR has(${at}groups, ${lit(a)}))`];
  const linked = r => links(r).map(([fact, state, from]) => {
    const c = col[`${state}.${from}`]; if (!c) return 'false';          // a link to no earlier step never holds
    const same = `has_any(later.facts[${lit(fact)}], ${c})`; if (fact !== 'target' || (r.action !== 'install' && isAction(r.action) && !isGroup(r.action))) return same;
    packages = true; return `(${same} OR has_any(later.packages, array_map(n -> lower(n), ${c})))`;
  });
  const conditions = r => {
    const at = r.from_state ? 'later.' : '', own = [...does(at, r.action), ...r.needs.map(n => holds(at, n))].map(c => [c]); if (!r.from_state) return own;
    const p = name[r.from_state];
    return [...own, ...linked(r).map(c => [c]), [`later.event_time >= ${p}.event_time`],
      r.within_s ? [`date_diff('second', ${p}.event_time, later.event_time) <= ${r.within_s}`] : [`date_diff('second', ${p}.event_time, later.event_time) <= ${MAX_MINUTES * 60}`, `no time is written: ${MAX_MINUTES} minutes is the longest wait`],
      [`(later.event_id != ${p}.event_id OR later.segment > ${p}.segment)`, 'a later event, or a later part of the same call']];
  };
  const where = (list, pad) => list.length ? `\n${pad}WHERE ${list.map(([c, says = '']) => c + (once(says) ? `  -- ${says}` : '')).join(`\n${pad}  AND `)}` : '';
  /** Alternatives, rows that leave the same state: what they share, and then one or the other. */
  const either = (...list) => {
    const all = list.flatMap(r => r.alts.map(x => conditions({ ...x, from_state: r.from_state }))); if (all.length === 1) return all[0];
    const shared = all[0].filter(([c]) => all.every(l => l.some(x => x[0] === c))), rest = all.map(l => l.filter(([c]) => !shared.some(x => x[0] === c)).map(x => x[0]));
    if (rest.some(l => !l.length)) return shared;
    const one = [...new Set(rest.map(l => l.length > 1 ? `(${l.join(' AND ')})` : l[0]))]; return [[one.length < 2 ? one[0] : `(${one.join(one.join().length < 110 ? ' OR ' : '\n      OR ')})`], ...shared];
  };
  const source = (state, pad) => state ? `\n${pad}FROM actions AS later\n${pad}JOIN ${name[state]} ON later.session_id = ${name[state]}.session_id` : `\n${pad}FROM actions`;

  // ---- the steps on the way, and the end ----
  const steps = order.map(s => {
    if (meets[s]) return `  ${name[s]} AS (\n${meets[s].map(x => `    SELECT * FROM ${name[x]}`).join('\n    UNION ALL\n')}\n  )`;
    const r = into.get(s), at = r.from_state ? 'later.' : '', kept = [...(keep[s] || [])].sort().map(id => { const dot = id.indexOf('.'); return Number(id.slice(0, dot)) === s ? `${at}facts[${lit(id.slice(dot + 1))}] AS ${col[id]}` : col[id]; });
    return `  ${name[s]} AS (\n    SELECT DISTINCT ${[...['session_id', 'event_time', 'event_id', 'segment'].map(c => at + c), ...kept].join(', ')}${source(r.from_state, '    ')}${where(either(r), '    ')}\n  )`;
  });
  const ends = new Map(); for (const r of rows.filter(x => x.final)) ends.set(r.from_state, [...(ends.get(r.from_state) || []), r]);
  const end = (state, list, pad, how) => `${pad}SELECT ${how}${columns.map(c => (state ? 'later.' : '') + c).join(', ')}${source(state, pad)}${where(either(...list), pad)}`;
  const last = ends.size === 1 ? end(...[...ends][0], '', 'DISTINCT ')
    : `SELECT DISTINCT ${columns.join(', ')}\nFROM (\n${[...ends].map(([s, l]) => end(s, l, '  ', '')).join('\n  UNION ALL\n')}\n)`;
  const recent = `event_time > now64(3) - INTERVAL ${DAYS} DAY${slots ? ` AND ${slotOf} BETWEEN ${slots[0]} AND ${slots[1]}` : ''}`, table = `table(${ident(db)}.agentguard_action)`;
  const text = !steps.length && !again ? last.replace('\nFROM actions', () => `\nFROM ${table}`).replace(/\nWHERE |$/, m => `\nWHERE ${recent}${m ? '\n  AND ' : ''}`)
    : `WITH\n${[`  actions AS (\n    SELECT ${PARTS.join(', ')}${packages ? `,\n    ${PACKAGES}` : ''}\n    ${actionsOf(table, recent, again)}\n  )`, ...steps].join(',\n')}\n${last}`;
  // a step is read again wherever it is used
  const times = {}, read = s => s ? times[s] ||= meets[s] ? from(s).reduce((n, f) => n + read(f), 0) : 1 + read(into.get(s).from_state) : 0;
  return { sql: text, reads: [...ends.keys()].reduce((n, s) => n + 1 + read(s), 0) };
}

const KEY = /^(?:SELECT|DISTINCT|FROM|WHERE|AND|OR|NOT|AS|WITH|JOIN|ON|UNION|ALL|ORDER|BY|DESC|SETTINGS|INTERVAL|DAY)$/;
/** The statement in pieces, [text, is it a keyword], as pieces() of language.js. Not in a comment or a string. */
export function sqlPieces(sql) {
  const out = [];
  for (const [t] of sql.matchAll(/--[^\n]*|'(?:[^'\\]|\\.)*'|\w+|[^\w'-]+|['-]/g)) { const key = KEY.test(t), last = out[out.length - 1]; if (last && !last[1] && !key) last[0] += t; else out.push([t, key]); }
  return out;
}
