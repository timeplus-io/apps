// The pattern language of the rule framework (timeplus-io/apps#217) as the Patterns page shows it. Pure: a sentence as
// coloured text, as the form of the design and back, and the rows it compiles to as SQL and as a state machine.
// Nothing here compiles a sentence: ag_compile does (udf/ag_compile.js, on the server). Reading a sentence into the
// form only takes it apart, so names and times stay as they are written:
//   pattern = { name, steps }            step = { within, alts }
//   alt     = { kind: 'action', action, label, where, times, times_within }
//           | { kind: 'sequence', steps }              ( ... THEN ... )
//           | { kind: 'all', items: [action], within } ALL(a, b) WITHIN time
//   where   = [{ fact, op, value, from }]              from = the name of the earlier step a link is to, else ''

export const MAX_MINUTES = 30;                        // AGP_MAX_WINDOW of udf/ag_compile.js, in minutes
export const TIMES = [1, 2, 3, 4];
const KEY = ['define', 'pattern', 'then', 'or', 'where', 'and', 'within', 'as', 'times', 'all'];                        // AGP_KEY of udf/ag_compile.js
const WORDS = [...KEY, 'no', 'not', 'across', 'count', 'sum', 'next', 'once', 'more'];   // AGP_KEYWORDS
const NOT_YET = WORDS.slice(KEY.length, -1);
const KEYWORDS = new Set(KEY.map(k => k.toUpperCase()));

// ---- as text ----
/** A sentence in pieces, [text, is it a keyword]: their texts together are the sentence. Not in a comment or in quotes. */
export function pieces(text) {
  const out = [];
  for (const [t] of String(text).matchAll(/"[^"\n]*"|#[^\n]*|[\w.]+|[^\w."#]+|["#]/g)) {
    const key = KEYWORDS.has(t), last = out[out.length - 1];
    if (last && !last[1] && !key) last[0] += t; else out.push([t, key]);
  }
  return out;
}
const lineOf = l => /^(?:"[^"]*"|[^#"]|"(?=[^"]*$))*/.exec(l)[0];   // a # starts a comment, but not inside quotes
export const noComments = text => String(text).split(/\r\n|\n|\r/).map(lineOf).join('\n');
export const hasComments = text => String(text).split(/\r\n|\n|\r/).some(l => lineOf(l) !== l);
/** A sentence on one line, without its head (`PATTERN name:`) and its comments. */
export const oneLine = text => noComments(text).replace(/\s+/g, ' ').trim().replace(/^(?:PATTERN|DEFINE)\s+[^\s:]+\s*:\s*/i, '');

// ---- text to form (form.py of the design, on the words of ag_compile) ----
export class Syntax extends Error { constructor(line, message) { super(`line ${line}: ${message}`); this.line = line; } }
const bare = w => w.replace(/:+$/, '');
function lex(text) {
  const out = [];
  String(text ?? '').split(/\r\n|\n|\r/).forEach((l, i) => {
    for (const m of lineOf(l).matchAll(/"([^"]*)"|(!=|>=|<=|[=()<>,~])|([^\s()=!<>,~"]+)/g)) {
      if (m[1] !== undefined) out.push(['str', m[1], i + 1]);
      else if (m[2]) out.push(['op', m[2], i + 1]);
      else {
        const b = bare(m[3]), caps = b === b.toUpperCase() && b !== b.toLowerCase() && WORDS.includes(b.toLowerCase());
        out.push(['word', caps ? m[3].toLowerCase() : m[3], i + 1]);
      }
    }
  });
  out.push(['end', '', out.length ? out[out.length - 1][2] : 1]);
  return out;
}
const isTime = w => /^\d+[smh]$/.test(w);
const isLink = v => v.includes('.') && !/^[\d.]+$/.test(v);

class Reader {
  constructor(text) { this.t = lex(text); this.i = 0; }
  get at() { return this.t[this.i]; }
  take() { return this.t[this.i++] || this.t[this.t.length - 1]; }
  is(kind, v) { return this.at[0] === kind && this.at[1] === v; }
  name(what) {
    const [k, v, ln] = this.take();
    if (k !== 'word') throw new Syntax(ln, k === 'end' ? `expected ${what}, and the text ends here` : `expected ${what}, found "${v}"`);
    if (NOT_YET.includes(v)) throw new Syntax(ln, `${v.toUpperCase()} is not supported yet`);
    return [v, ln];
  }
  time() { const [v, ln] = this.name('a time'); if (!isTime(v)) throw new Syntax(ln, `a time is like 90s or 10m, not "${v}"`); return v; }
  within() { if (!this.is('word', 'within')) return ''; this.take(); return this.time(); }
  file() {
    const out = { defines: [], patterns: [] };
    while (this.at[0] !== 'end') {
      const [kw, ln] = this.name('"define" or "pattern"'), name = bare(this.name('a name')[0]);
      if (kw === 'define') out.defines.push({ name, item: this.item() });
      else if (kw === 'pattern') out.patterns.push({ name, steps: this.steps() });
      else throw new Syntax(ln, `expected DEFINE or PATTERN, found "${kw}"`);
    }
    return out;
  }
  steps() {
    const steps = [{ within: '', alts: this.step() }];
    while (this.is('word', 'then')) {
      this.take(); const within = this.within();
      if (NOT_YET.includes(this.at[1])) this.name('');
      steps.push({ within, alts: this.step() });
    }
    return steps;
  }
  step() { const alts = [this.branch()]; while (this.is('word', 'or')) { this.take(); alts.push(this.branch()); } return alts; }
  branch() {
    if (this.is('op', '(')) { this.take(); const steps = this.steps(); this.op(')'); return { kind: 'sequence', steps }; }
    if (this.is('word', 'all')) {
      this.take(); this.op('('); const items = [this.item()];
      while (this.is('op', ',')) { this.take(); items.push(this.item()); }
      this.op(')'); return { kind: 'all', items, within: this.within() };
    }
    return this.item();
  }
  op(o) { const [k, v, ln] = this.take(); if (k !== 'op' || v !== o) throw new Syntax(ln, k === 'end' ? `expected "${o}", and the text ends here` : `expected "${o}", found "${v}"`); }
  item() {
    const [action, ln] = this.name('an action');
    if (KEY.includes(action)) throw new Syntax(ln, `expected an action, found the keyword "${action}"`);
    const it = { kind: 'action', action, label: '', where: [], times: 1, times_within: '' };
    if (this.is('word', 'as')) { this.take(); it.label = this.name('a name')[0]; }
    if (this.is('word', 'where')) { do { this.take(); it.where.push(this.cond()); } while (this.is('word', 'and')); }
    if (this.is('word', 'times')) {
      this.take(); const [n, l] = this.name('a number');
      if (!/^\d+$/.test(n) || Number(n) < 1 || Number(n) > 4 || (this.is('word', 'or') && this.t[this.i + 1][1] === 'more')) throw new Syntax(l, 'TIMES is 1 to 4');
      it.times = Number(n); it.times_within = this.within();
    }
    return it;
  }
  cond() {
    const [fact, ln] = this.name('a fact'), [k, op] = this.take();
    if (k !== 'op' || (op !== '=' && op !== '!=')) throw new Syntax(ln, 'a condition is "fact = value" or "fact != value"');
    const [kv, v] = this.take();
    if (kv === 'word' && isLink(v)) {
      if (op !== '=') throw new Syntax(ln, 'a link is "fact = name.fact"');
      const dot = v.indexOf('.'); return { fact, op, value: v.slice(dot + 1), from: v.slice(0, dot) };
    }
    if (kv !== 'word' && kv !== 'str') throw new Syntax(ln, `expected a value after ${op}`);
    return { fact, op, value: v, from: '' };
  }
}
/** The sentences of a text as forms: { defines: [{ name, item }], patterns: [{ name, steps }] }. Throws a Syntax with its
 *  line. What only the compiler can judge (a time over 30 minutes, a link to a step there is none of) is taken as written. */
export const toForm = text => new Reader(text).file();

// ---- form to text ----
const plain = v => /^[^\s()=!<>,~"#]+$/.test(v) && !isLink(v) && !KEY.includes(bare(v).toLowerCase()) && !(WORDS.includes(bare(v).toLowerCase()) && bare(v) === bare(v).toUpperCase());
const valueOf = c => c.from ? `${c.from}.${c.value}` : plain(c.value) ? c.value : `"${c.value}"`;
export const condText = c => `${c.fact} ${c.op} ${valueOf(c)}`;
export function itemText(a) {
  return a.action + (a.label ? ` AS ${a.label}` : '') + (a.where.length ? ' WHERE ' + a.where.map(condText).join(' AND ') : '') +
    (a.times > 1 || a.times_within ? ` TIMES ${a.times}${a.times_within ? ` WITHIN ${a.times_within}` : ''}` : '');
}
const altText = a => a.kind === 'sequence' ? `(${stepsText(a.steps, ' ')})`
  : a.kind === 'all' ? `ALL(${a.items.map(itemText).join(', ')})${a.within ? ` WITHIN ${a.within}` : ''}` : itemText(a);
const stepsText = (steps, sep) => steps.map((s, i) => (i ? `THEN ${s.within ? `WITHIN ${s.within} ` : ''}` : '') + s.alts.map(altText).join(' OR ')).join(sep);
export const patternText = p => `PATTERN ${p.name}:\n  ${stepsText(p.steps, '\n  ')}`;
export const defineText = d => `DEFINE ${d.name}: ${itemText(d.item)}`;
export const toText = form => [...form.defines.map(defineText), ...form.patterns.map(patternText)].join('\n') + '\n';

/** Every action a form asks for, in order. */
export const itemsOf = steps => steps.flatMap(s => s.alts.flatMap(a => a.kind === 'sequence' ? itemsOf(a.steps) : a.kind === 'all' ? a.items : [a]));

// ---- the rows a sentence compiles to ----
const byState = (a, b) => a.from_state - b.from_state || a.final - b.final || a.to_state - b.to_state || (a.action < b.action ? -1 : a.action > b.action ? 1 : 0);
/** The rows of a pattern in the order of its states, as they are read from the stream or from ag_compile. */
export const inOrder = rows => rows.map(r => ({ ...r, from_state: Number(r.from_state), to_state: Number(r.to_state), final: r.final === true || r.final === 1 || r.final === 'true', within_s: Number(r.within_s) || 0 })).sort(byState);

const lit = s => "'" + String(s).replace(/\\/g, '\\\\').replace(/'/g, "\\'") + "'";
/** The rows as the statement that would write them: [text, is it a keyword, is it a comment]. For reading only. */
export function rowsSQL(rows, enabled = true) {
  const cells = rows.map(r => [lit(r.pattern) + ',', `${r.from_state},`, `${r.to_state},`, `${r.final},`, lit(r.action) + ',', `[${r.needs.map(lit).join(', ')}],`, `${r.within_s},`, `[${r.link.map(lit).join(', ')}],`, `${enabled}`]);
  const wide = cells[0] ? cells[0].map((_, i) => Math.max(...cells.map(c => c[i].length))) : [];
  const lines = cells.map(c => '  (' + c.map((x, i) => i === c.length - 1 ? x : x.padEnd(wide[i])).join(' ') + ')');
  return [['-- The rows this pattern compiles to, one per transition. Nothing here is edited by hand.\n', 'comment'], ['INSERT INTO', 'key'],
    [' agentguard_pattern\n  (pattern, from_state, to_state, final, action, needs, within_s, link, enabled)\n', ''], ['VALUES', 'key'], ['\n' + lines.join(',\n') + ';', '']];
}

/** A time in seconds as the page says it: 600 is `10 min`, 90 is `90 s`. */
export const timeSaid = s => s % 60 === 0 ? `${s / 60} min` : `${s} s`;
/**
 * The state machine of a pattern, drawn from its rows: the ways through it, each a line of steps. The first way starts at the
 * start; a further one starts at the state where it leaves an earlier way, so every transition is drawn once.
 *   { ways: [{ from, steps: [{ to, final, action, says: [] }] }], matches }
 * A row holds a DEFINE name in full; `names` ([{ name, action, tests }]) gives the name back, and `form` the labels (AS).
 */
export function machine(rows, { names = [], steps = [] } = {}) {
  const all = inOrder(rows), used = new Set(itemsOf(steps).map(i => i.action)), labels = new Map();
  for (const i of itemsOf(steps)) labels.set(i.action, labels.has(i.action) && labels.get(i.action) !== i.label ? null : i.label);
  // a row that has the action and the conditions of a name the sentence uses is that name, with what is left of its conditions
  const read = r => {
    const n = names.find(n => used.has(n.name) && n.action === r.action && n.tests.length <= r.needs.length && n.tests.every((t, i) => t === r.needs[i]));
    return n && !(used.has(r.action) && !n.tests.length) ? { action: n.name, needs: r.needs.slice(n.tests.length) } : { action: r.action, needs: r.needs };
  };
  const reached = new Map(all.filter(r => !r.final).map(r => [r.to_state, read(r).action]));
  const called = st => { const a = reached.get(st), l = labels.get(a); return l === null || a === undefined ? String(st) : l || a; };
  const link = (r, l) => { const at = l.indexOf('='), f = l.slice(0, at), v = l.slice(at + 1), dot = /^\d+\./.exec(v); return `${f} = ${dot ? called(Number(dot[0].slice(0, -1))) + '.' + v.slice(dot[0].length) : called(r.from_state) + '.' + v}`; };
  const step = r => { const x = read(r); return { to: r.to_state, final: r.final, action: x.action, says: [...x.needs.map(n => n.replace(/^([^=!]+)(!?=)/, '$1 $2 ')), ...r.link.map(l => link(r, l)), ...(r.within_s ? [`within ${timeSaid(r.within_s)}`] : [])] }; };
  const left = [...all], ways = [];
  while (left.length) {
    const from = left[0].from_state, way = { from, steps: [] };
    for (let at = from; ;) {
      const i = left.findIndex(r => r.from_state === at);
      if (i < 0) break;
      const [r] = left.splice(i, 1); way.steps.push(step(r)); at = r.to_state;
      if (r.final) break;
    }
    ways.push(way);
  }
  return { ways, matches: all.filter(r => r.final).length };
}

// ---- editing a form ----
// A part of a form is named by its path: `s1` the second step, `s1.a0` its first alternative, `s1.a0.s0.a0` a step inside
// (steps in order), `s0.a0.i1` an action of ALL.
const part = (p, path) => String(path).split('.').filter(Boolean).reduce((n, x) => (x[0] === 's' ? n.steps : x[0] === 'a' ? n.alts : n.items)[Number(x.slice(1))], p);
const above = path => path.split('.').slice(0, -1).join('.');
const last = path => Number(/(\d+)$/.exec(path)[1]);
export const newItem = (action = 'any') => ({ kind: 'action', action, label: '', where: [], times: 1, times_within: '' });
/** A time as minutes, as the form shows it (90s is 1.5), and back: '' is no time, null is not one. */
export const minutesOf = t => { const m = /^(\d+)([smh])$/.exec(t); return m ? Number(m[1]) * { s: 1, m: 60, h: 3600 }[m[2]] / 60 : ''; };
export const timeOf = v => { const s = String(v).trim().replace(',', '.'); if (!s) return ''; const n = Number(s); return !Number.isFinite(n) || n <= 0 || n > 9999 ? null : Number.isInteger(n) ? `${n}m` : `${Math.max(1, Math.round(n * 60))}s`; };
/** What a later step can link to: the name of every action of the steps before the one the path is in. */
export function earlier(p, path) {
  const out = [], xs = path.split('.');
  for (let i = 0; i < xs.length; i++) if (xs[i][0] === 's') out.push(...itemsOf(part(p, xs.slice(0, i).join('.')).steps.slice(0, Number(xs[i].slice(1)))));
  return [...new Set(out.map(i => i.label || i.action))];
}
/** One change of a form, as a new form. The steps and alternatives left are always at least one. */
export function edit(pattern, op, path, value) {
  const p = structuredClone(pattern), n = part(p, path);
  switch (op) {
    case 'action': {
      const up = part(p, above(path)), list = path.split('.').pop()[0] === 'a' ? up.alts : up.items, i = last(path), old = n.kind === 'action' ? n : newItem(itemsOf([{ alts: [n] }])[0].action);
      list[i] = value === '(steps)' ? { kind: 'sequence', steps: [{ within: '', alts: [old] }, { within: '10m', alts: [newItem()] }] } : value === '(all)' ? { kind: 'all', items: [old, newItem()], within: '10m' }
        : n.kind === 'action' ? { ...n, action: value } : newItem(value);
      break; }
    case 'within': n.within = value; break;
    case 'timeswithin': n.times_within = value; break;
    case 'times': n.times = Number(value); if (n.times === 1) n.times_within = ''; break;
    case 'label': n.label = value; break;
    case 'or': part(p, above(path)).alts.splice(last(path) + 1, 0, newItem()); break;
    case 'step': n.steps.push({ within: '10m', alts: [newItem()] }); break;
    case 'item': n.items.push(newItem()); break;
    case 'condition': n.where.push(value); break;
    case 'nocondition': n.where.splice(value, 1); break;
    case 'remove': remove(p, path); break;
    default: throw new Error('no such change: ' + op);
  }
  return p;
}
function remove(p, path) {
  const up = above(path), of = part(p, up), list = path.split('.').pop()[0] === 'i' ? of.items : path.split('.').pop()[0] === 'a' ? of.alts : of.steps;
  if (list.length === 1 && up) { remove(p, up); return; }           // the last one of a step takes the step with it
  if (list.length === 1) return;
  list.splice(last(path), 1);
  if (list === of.steps) of.steps[0].within = '';
}
/** Can the part at the path go? Not the only action there is. */
export const canRemove = (p, path) => { const q = structuredClone(p); remove(q, path); return JSON.stringify(q) !== JSON.stringify(p); };
/** A condition from what is typed: `value` is a link when it names a fact of an earlier step. Throws what is wrong with it. */
export function condition(fact, op, value, names = []) {
  const f = String(fact).trim(), v = String(value).trim(), m = /^([^\s.]+)\.([a-z][a-z0-9_]*)$/.exec(v);
  if (!/^[a-z][a-z0-9_]*$/.test(f) || WORDS.includes(f)) throw new Error('Name a fact, in small letters: host');
  if (!v) throw new Error('Give the fact a value.');
  if (/["\u0000-\u001f\u007f]/.test(v)) throw new Error('A value holds no double quote, tab or line break.');
  return m && names.includes(m[1]) && op === '=' ? { fact: f, op, value: m[2], from: m[1] } : { fact: f, op: op === '!=' ? '!=' : '=', value: v, from: '' };
}
