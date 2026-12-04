// The query of a detection, as the "How it works" tab shows it (timeplus-io/apps#136): the SELECT
// cut out of a view's stored `create_table_query`, laid out one clause and one SELECT item per
// line, each line tagged with the step of the explanation it belongs to, and the line difference
// of two queries. Pure, and no SQL parser: a walk over the text that tracks quotes and brackets.
// A step is a set of named columns, streams and WHERE conditions (the step maps in rules.js).

const WORD = /[A-Za-z0-9_.$]/;
const JOIN_WORDS = new Set(['INNER', 'LEFT', 'RIGHT', 'FULL', 'CROSS', 'OUTER', 'ASOF', 'LATEST', 'ANTI', 'SEMI', 'ANY', 'ALL', 'GLOBAL', 'ARRAY']);
const CLAUSE = new Set(['SELECT', 'FROM', 'WHERE', 'HAVING', 'LIMIT', 'SETTINGS', 'EMIT', 'WITH', 'PREWHERE']);
const CLAUSE2 = new Set(['GROUP BY', 'ORDER BY', 'PARTITION BY', 'UNION ALL', 'SHUFFLE BY']);

/** Tokens of a SQL text: { t: text, k: 'word' | 'str' | 'open' | 'close' | 'comma' | 'op', ws: whitespace before it }. Comments are dropped. */
export function tokens(sql) {
  const s = String(sql || ''), out = [];
  let i = 0, ws = false;
  const push = (t, k) => { out.push({ t, k, ws }); ws = false; };
  while (i < s.length) {
    const c = s[i];
    if (/\s/.test(c)) { ws = true; i++; continue; }
    if (c === '-' && s[i + 1] === '-') { while (i < s.length && s[i] !== '\n') i++; ws = true; continue; }
    if (c === '/' && s[i + 1] === '*') { const e = s.indexOf('*/', i + 2); i = e < 0 ? s.length : e + 2; ws = true; continue; }
    if (c === "'" || c === '"' || c === '`') {
      let j = i + 1;
      while (j < s.length) { if (s[j] === '\\') { j += 2; continue; } if (s[j] === c) { if (s[j + 1] === c) { j += 2; continue; } break; } j++; }
      push(s.slice(i, j + 1), c === "'" ? 'str' : 'word'); i = j + 1; continue;
    }
    if (c === '(' || c === '[') { push(c, 'open'); i++; continue; }
    if (c === ')' || c === ']') { push(c, 'close'); i++; continue; }
    if (c === ',') { push(c, 'comma'); i++; continue; }
    if (WORD.test(c)) { let j = i; while (j < s.length && WORD.test(s[j])) j++; push(s.slice(i, j), 'word'); i = j; continue; }
    let j = i; while (j < s.length && !/[\s'"`()[\],]/.test(s[j]) && !WORD.test(s[j]) && !(s[j] === '-' && s[j + 1] === '-' && j > i)) j++;
    push(s.slice(i, j), 'op'); i = j;
  }
  return out;
}

/**
 * The SELECT of a stored view: `create_table_query` from its first `AS SELECT` outside brackets
 * and quotes. '' when there is none. This is what "Run in SQL console" sends.
 */
export function selectOf(create) {
  const s = String(create || '');
  let depth = 0, i = 0;
  while (i < s.length) {
    const c = s[i];
    if (c === "'" || c === '"' || c === '`') { i++; while (i < s.length && s[i] !== c) { if (s[i] === '\\') i++; i++; } i++; continue; }
    if (c === '(') depth++; else if (c === ')') depth--;
    else if (depth === 0 && (c === 'A' || c === 'a') && !WORD.test(s[i - 1] || ' ')) {
      const m = /^AS\s*\(?\s*(?=(SELECT|WITH)\b)/i.exec(s.slice(i, i + 40));
      if (m) return s.slice(i + m[0].length).trim();
    }
    i++;
  }
  return '';
}

const text = toks => toks.map((t, i) => (i && t.ws ? ' ' : '') + t.t).join('');
const up = t => t && t.k === 'word' ? t.t.toUpperCase() : '';

/**
 * A SELECT laid out for reading: an array of lines { indent, text, kind, depth }.
 *   kind   'kw' (SELECT, GROUP BY …), 'item' (one item of a SELECT list), 'from', 'join',
 *          'where' (the first condition), 'and' (a further top-level condition), 'close' (the
 *          bracket that ends a subquery), 'other'
 *   depth  0 for the outermost query, 1 for a subquery in it, and so on
 * It breaks at each top-level comma of a SELECT list, at FROM and JOIN, and at WHERE and each
 * top-level AND. Everything else stays on the line it is on.
 */
export function layout(sql) {
  const toks = tokens(sql), lines = [];
  // one frame per open bracket; a query frame is a subquery (or the whole text)
  const stack = [{ query: true, base: -1, depth: 0, clause: '' }];
  let cur = null;
  const top = () => stack[stack.length - 1];
  const start = (indent, kind, depth) => { cur = { indent, kind, depth, toks: [] }; lines.push(cur); };
  const inQuery = () => top().query;
  for (let i = 0; i < toks.length; i++) {
    const t = toks[i], f = top();
    if (t.k === 'open') {
      const sub = t.t === '(' && ['SELECT', 'WITH'].includes(up(toks[i + 1]));
      if (!cur) start(f.base + 1, 'other', f.depth);
      cur.toks.push(t);
      stack.push(sub ? { query: true, base: cur.indent, depth: f.depth + 1, clause: '' } : { query: false });
      continue;
    }
    if (t.k === 'close') {
      const was = stack.length > 1 ? stack.pop() : null;
      if (was && was.query) start(was.base, 'close', top().query ? top().depth : was.depth - 1);
      if (!cur) start(0, 'other', 0);
      cur.toks.push({ ...t, ws: was && was.query ? false : t.ws });
      continue;
    }
    if (inQuery() && t.k === 'word') {
      const w = up(t), w2 = w + ' ' + up(toks[i + 1]);
      // a join: any run of join words that ends in JOIN
      let j = i; while (JOIN_WORDS.has(up(toks[j]))) j++;
      if (up(toks[j]) === 'JOIN' && (j > i || w === 'JOIN')) {
        f.clause = 'join'; start(f.base + 1, 'join', f.depth);
        for (; i <= j; i++) cur.toks.push({ ...toks[i], ws: cur.toks.length > 0 });
        i--; continue;
      }
      if (CLAUSE2.has(w2)) { f.clause = w2; start(f.base + 1, 'kw', f.depth); cur.toks.push({ ...t, ws: false }, { ...toks[i + 1], ws: true }); i++; continue; }
      if (CLAUSE.has(w) && !(w === 'WITH' && f.clause)) {
        f.clause = w;
        start(f.base + 1, w === 'FROM' ? 'from' : w === 'WHERE' || w === 'HAVING' || w === 'PREWHERE' ? 'where' : 'kw', f.depth);
        cur.toks.push({ ...t, ws: false });
        if (w === 'SELECT') {
          if (up(toks[i + 1]) === 'DISTINCT') { cur.toks.push({ ...toks[i + 1], ws: true }); i++; }
          start(f.base + 2, 'item', f.depth);
        }
        continue;
      }
      if (w === 'AND' && ['WHERE', 'HAVING', 'PREWHERE'].includes(f.clause)) { start(f.base + 2, 'and', f.depth); cur.toks.push({ ...t, ws: false }); continue; }
    }
    if (!cur) start(f.query ? f.base + 1 : 0, 'other', f.query ? f.depth : 0);
    cur.toks.push(cur.toks.length ? t : { ...t, ws: false });
    if (t.k === 'comma' && inQuery() && (f.clause === 'SELECT' || f.clause === 'WITH')) start(f.clause === 'SELECT' ? f.base + 2 : f.base + 1, f.clause === 'SELECT' ? 'item' : 'other', f.depth);
  }
  return lines.filter(l => l.toks.length).map(l => ({ indent: Math.max(0, l.indent), text: text(l.toks), kind: l.kind, depth: l.depth }));
}

/** The lines as text, two spaces per level. */
export const asText = lines => lines.map(l => '  '.repeat(l.indent) + l.text).join('\n');

/** The alias a SELECT item ends in ("… AS name,"), or ''. */
export const aliasOf = line => { const m = /\bAS\s+`?([A-Za-z_][A-Za-z0-9_]*)`?\s*,?$/i.exec(line); return m ? m[1] : ''; };
/** The stream a FROM or JOIN line reads, without its database: "LEFT JOIN ag.x AS s ON …" gives "x". '' for a subquery. */
export function streamOf(line) {
  const m = /^(?:[A-Z]+\s+)*?(?:FROM|JOIN)\s+(?:(?:table|changelog|versioned_kv)\s*\(\s*)?((?:`?[A-Za-z_][A-Za-z0-9_]*`?\.)?`?[A-Za-z_][A-Za-z0-9_]*`?)/i.exec(line);
  return m ? m[1].split('.').pop().replace(/`/g, '') : '';
}
/** A condition as it is compared: without WHERE or AND, without the brackets the server puts around it, single spaces. */
export function condOf(line) {
  let s = String(line).replace(/^(WHERE|HAVING|PREWHERE|AND)\b/i, '').replace(/\s+/g, ' ').trim();
  for (;;) {
    if (!(s.startsWith('(') && s.endsWith(')'))) return s;
    let d = 0, whole = true;
    for (let i = 0; i < s.length - 1; i++) { if (s[i] === '(') d++; else if (s[i] === ')') d--; if (d === 0) { whole = false; break; } }
    if (!whole) return s;
    s = s.slice(1, -1).trim();
  }
}

/**
 * The step of every line: 1 to 4, 'result', or 0 for a line of no step. `map` is the rule's step
 * map: four objects { columns, streams, where }.
 *   a SELECT item that ends in `AS <alias>` gets the step that names the alias
 *   a FROM or JOIN line gets the step that names its stream
 *   a WHERE condition gets the step that names it
 *   an item of the outermost SELECT that is in no step is the result
 */
export function tagSteps(lines, map) {
  const find = (key, v) => { if (!v) return 0; const i = (map || []).findIndex(s => (s[key] || []).includes(v)); return i + 1; };
  return lines.map(l => {
    if (l.kind === 'item') return find('columns', aliasOf(l.text)) || (l.depth === 0 ? 'result' : 0);
    if (l.kind === 'from' || l.kind === 'join') return find('streams', streamOf(l.text));
    if (l.kind === 'where' || l.kind === 'and') return find('where', condOf(l.text));
    return 0;
  });
}

/** What of a step map the lines do not have: [{ step, kind, name }]. Empty when every name was found. */
export function unmatched(lines, map) {
  const have = { columns: new Set(), streams: new Set(), where: new Set() };
  for (const l of lines) {
    if (l.kind === 'item') have.columns.add(aliasOf(l.text));
    else if (l.kind === 'from' || l.kind === 'join') have.streams.add(streamOf(l.text));
    else if (l.kind === 'where' || l.kind === 'and') have.where.add(condOf(l.text));
  }
  const out = [];
  (map || []).forEach((s, i) => { for (const kind of ['columns', 'streams', 'where']) for (const name of s[kind] || []) if (!have[kind].has(name)) out.push({ step: i + 1, kind, name }); });
  return out;
}

/**
 * The line difference of two texts given as arrays of strings: [{ type: ' ' | '-' | '+', text, a, b }]
 * where `a` and `b` are the positions in the two arrays. Longest common subsequence.
 */
export function diffLines(a, b) {
  const n = a.length, m = b.length, lcs = Array.from({ length: n + 1 }, () => new Uint16Array(m + 1));
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) lcs[i][j] = a[i] === b[j] ? lcs[i + 1][j + 1] + 1 : Math.max(lcs[i + 1][j], lcs[i][j + 1]);
  const out = [];
  let i = 0, j = 0;
  while (i < n && j < m) {
    if (a[i] === b[j]) { out.push({ type: ' ', text: a[i], a: i++, b: j++ }); }
    else if (lcs[i + 1][j] >= lcs[i][j + 1]) out.push({ type: '-', text: a[i], a: i++ });
    else out.push({ type: '+', text: b[j], b: j++ });
  }
  while (i < n) out.push({ type: '-', text: a[i], a: i++ });
  while (j < m) out.push({ type: '+', text: b[j], b: j++ });
  return out;
}

/** The console's SQL editor with a statement in it. This is the form the console's own "Edit" buttons use. */
export const consoleURL = (workspace, sql) => `/${encodeURIComponent(workspace || 'default')}/console/query?sql=${encodeURIComponent(sql)}`;
