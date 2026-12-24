// The definition of a rule and of a pattern (timeplus-io/apps#224): a rule's patterns, a pattern as Form, Text and SQL, one
// at a time, for reading until Edit is pressed, with what it matched in the last 7 days under each of them (or a command to try), and the search for what to detect. Pure: what the controller knows in, HTML out.
//   ed = { name, text, saved, tab, form, defines, syntax, comments, rows, savedRows, enabled, answer, error, checking, late, stale, db, differs, editing, dirty, fresh }
//     form     the text as a form, or null while the text has a syntax mistake (`syntax` says which)
//     comments the text has comments, which an edit in the form loses: the form waits for a word
//     rows     what the text compiles to; savedRows what the saved version compiles to; `stale`: the text has an error
//     editing  the form and the text can be changed; else they only say what the pattern is. `dirty`: it has changes that are not saved
//     differs  the Match line reads the calls with names the recorded actions were not made with: 'unsaved', 'lately' or ''
import { esc } from '../evidence.js';
import { icon, menu } from '../icons.js';
import { pieces, minutesOf, earlier, canRemove, condText, condShown, itemsOf, toForm, MAX_MINUTES, TIMES } from './language.js';
import { matchSQL, calledIn, sqlPieces } from './patternsql.js';
import { DAYS } from './past.js';
import { ACTIONS, NAMES, KINDS, BASE, FIXED_GROUPS, cond } from './model.js';

export const SEV = { critical: 'Critical', warning: 'Warning', info: 'Info', off: 'Off' };
export const code = text => pieces(text).map(([t, key]) => key ? `<span class="kw">${esc(t)}</span>` : esc(t)).join('');
export const link = (label, act, id, more = '') => `<button class="lnk" type="button" data-fw="${act}" data-id="${esc(id)}"${more}>${esc(label)}</button>`;
export const cross = (act, id, says) => `<button class="xb" type="button" data-fw="${act}" data-id="${esc(id)}" aria-label="${esc(says)}" title="${esc(says)}">${icon('cross', 12)}</button>`;
export const options = (list, now) => list.map(([v, t]) => `<option value="${esc(v)}"${String(v) === String(now) ? ' selected' : ''}>${esc(t)}</option>`).join('');
export const select = (act, id, list, now, says, more = '') => `<select class="sel" data-fwin="${act}" data-id="${esc(id)}" aria-label="${esc(says)}" autocomplete="off"${more}>${options(list, now)}</select>`;
/** A text box: its text is what was typed (`ui.text`), else `now`. Enter does what its button does. */
export const box = (ui, act, id, says, { now = '', enter = '', wide = '', label = '', style = '' } = {}) => `<input type="text" data-fwin="${act}" data-id="${esc(id)}" value="${esc((ui.text || {})[`${act}|${id}`] ?? now)}" placeholder="${esc(says)}" aria-label="${esc(label || says)}" autocomplete="off" spellcheck="false"${enter ? ` data-enter="${enter}"` : ''} class="inp${wide ? ' ' + wide : ''}"${style ? ` style="${style}"` : ''}>`;
export const btn = (label, act, id = '', more = '') => `<button class="btn" type="button" data-fw="${act}" data-id="${esc(id)}"${more}>${esc(label)}</button>`;
export const wrong = text => text ? `<p class="bad" role="alert">${esc(text)}</p>` : '';
export const errOf = (ui, act, id) => wrong((ui.err || {})[`${act}|${id}`]);
export const severity = (rule, p, says = 'Severity') => select('severity', `${rule}|${p.pattern}`, Object.entries(SEV), p.severity, says);
/** The severity where it is not changed. */
export const sevLabel = p => `<span class="sev ${esc(p.severity)}">${esc(SEV[p.severity] || p.severity)}</span>`;
const names = l => l.length > 1 ? l.slice(0, -1).join(', ') + ' and ' + l[l.length - 1] : l[0] || '';
const chip = (text, cls = '', x = '', ic = '') => `<span class="cd${cls}">${ic}${esc(text)}${x}</span>`;

// ---- the last 7 days ----
// `s` is what the controller read of them: { data, busy, error }, or null when nothing is asked (cx.past)
const COULD = `The last ${DAYS} days could not be read.`;
/** What stands in place of an answer that is not there: being read, or not to be had. */
export const pastSays = (s, slot) => s && s.error ? `<span class="md"><span class="bad" role="alert">${COULD}</span> ${link('Try again', 'again', slot)}</span>` : `<span class="md mut" role="status">Checking the last ${DAYS} days…</span>`;
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'], two = n => String(n).padStart(2, '0');
const stamp = ts => { const d = new Date(Number(ts)); return `${MONTHS[d.getMonth()]} ${d.getDate()} ${two(d.getHours())}:${two(d.getMinutes())}`; };
const num = n => Number(n).toLocaleString('en-US');
/** The events that were matched, the newest first: `n` of them, and all that were read once `key` is opened. */
export function matchRows(data, ui, key, n = 5) {
  const open = !!(ui.more || {})[key], rows = open ? data.rows : data.rows.slice(0, n), more = data.rows.length > n;
  return rows.map(r => `<div class="ht"><span class="mut num0">${stamp(r.ts)}</span><span class="mono">${esc(r.text)}</span><span class="mut">${esc(r.who)}</span></div>`).join('') +
    (more ? `<div class="ht hv">${open && data.n > data.rows.length ? `<span class="mut">The newest ${num(data.rows.length)} of ${num(data.n)}.</span> ` : ''}${link(open ? 'Show fewer' : `Show all ${num(data.n)}`, 'more', key)}</div>` : '');
}

// ---- a rule: its patterns ----
export function drawRule(fw, ui, cx, rule) {
  const past = cx.past('counts'), count = p => !past || past.error ? '' : `<span class="sm mut cnt7${past.busy && past.data ? ' old' : ''}">${!past.data ? 'Checking…' : past.data[p] ? `${num(past.data[p])} match${past.data[p] === 1 ? '' : 'es'}` : 'No match'}</span>`;
  const rows = rule.patterns.map(p => { const f = fw.form(p.pattern), s = fw.source(p.pattern);
    return `<div class="pr${p.severity === 'off' ? ' off' : ''}"><a class="prb" href="#${esc(rule.id)}/pattern/${esc(p.pattern)}/definition"><span class="wi top0"><span class="ik">${icon('pattern')}</span><span><b>${esc(p.label)}</b><span class="md mut blk">${esc(fw.about(p.pattern))}</span></span></span>
      <span class="mini">${f ? flow(fw, f) : `<code class="mono">${code(s.text)}</code>`}</span></a>${count(p.pattern) || '<span></span>'}${severity(rule.id, p, `Severity of ${p.label}`)}</div>`; }).join('');
  return `<section class="card clip">${rows || '<p class="none">This rule has no pattern yet.</p>'}<div class="foot"><button type="button" class="lnk wi" data-fw="find" data-id="pattern">${icon('plus')}Add a pattern</button>${past && past.error ? pastSays(past, 'counts') : ''}</div></section>`;
}
const isOwn = (fw, name) => fw.actions().some(a => a.name === name && !a.shipped);
const kindOf = a => a.kind === 'sequence' ? 'Steps in order' : a.kind === 'all' ? 'All, in any order' : '';
// the steps of a pattern on one line, each with its action and what it asks for
const flow = (fw, f) => f.steps.flatMap((s, i) => s.alts.map((a, j) => `<span class="wi">${j || i ? `<span class="mut sm">${j ? 'or' : 'then'}</span>` : ''}${a.kind === 'action' ? act1(fw, a) : `<span>${kindOf(a)}:</span>${itemsOf([{ alts: [a] }]).map(x => act1(fw, x)).join('')}`}</span>`)).join('');
const act1 = (fw, a) => `${icon('action', 14)}<span class="${isOwn(fw, a.action) ? 'mono' : ''}">${esc(fw.nameOf(a.action))}</span>${a.where.map(c => chip(condShown(c), ' p')).join('')}`;

// ---- a pattern ----
const TABS = [['form', 'Form'], ['text', 'Text'], ['sql', 'SQL']];
export function drawPattern(fw, ui, cx, ed, rule) {
  const tab = TABS.some(t => t[0] === ed.tab) ? ed.tab : 'form', also = fw.rulesOf(ed.name).filter(r => r.id !== rule.id).map(r => r.name);
  // Edit is for Form and Text; the way back stands in its place while there is nothing to save or discard. A new rule is always being written
  const turn = tab === 'sql' || cx.making ? '' : !ed.editing ? btn('Edit', 'edit', ed.name) : ed.dirty || cx.busy ? '' : btn('Done', 'editdone', ed.name);
  return `<section class="card work" id="work"><div class="psh cap"><h3>What it matches</h3><div class="bt edt">${turn}<div class="seg" role="tablist">${TABS.map(([id, t]) => `<button type="button" role="tab" class="sg${id === tab ? ' on' : ''}" aria-selected="${id === tab}" data-fw="edtab" data-id="${id}">${t}</button>`).join('')}</div></div></div>` +
    (ed.late ? drawLate(ed) : '') + (tab === 'text' ? drawText(ed) : tab === 'sql' ? drawSQL(fw, ed, rule) : drawForm(fw, ui, cx, ed, rule)) + drawMatch(fw, ui, cx, ed, rule, tab === 'form' && !!ed.form) +
    (also.length ? `<div class="cap md mut">This pattern is also in ${esc(names(also))}.</div>` : '') + '</section>';
}
// someone else saved this sentence while it was edited here: their version, and what to do
const drawLate = ed => `<div class="cap note" role="alert"><p><b>Someone else saved this pattern while you edited it.</b> Your text is kept below. Save writes it over theirs:</p><pre class="pre">${code(ed.saved || '')}</pre><div class="bt">${btn('Use theirs', 'theirs', ed.key)}</div></div>`;

// ---- Text ----
const drawText = ed => !ed.editing ? `<div class="cap"><pre class="pre ro">${code(ed.text)}</pre>${says(ed)}</div>` : `<div class="cap"><div class="fwcode${ed.error ? ' err' : ''}"><pre class="pre" aria-hidden="true">${code(ed.text)}\n</pre><textarea class="pre" data-fwin="text" data-id="${esc(ed.key)}" aria-label="The text of the pattern" spellcheck="false" autocomplete="off" autocapitalize="off">${esc(ed.text)}</textarea></div>${says(ed)}</div>`;
/** What the compiler said of the text: a mistake, or a warning. Nothing when it compiles. */
const says = ed => ed.error ? `<p class="bad" role="alert">${esc(ed.error)}</p>${ed.saved ? '<p class="md mut">The saved version stays in use.</p>' : ''}` : ed.answer ? ed.answer.warnings.map(w => `<p class="warn" role="status">${esc(warned(w))}</p>`).join('') : '';
// the compiler's warning, without the name of the pattern it is shown on
const warned = w => { const s = w.replace(/^pattern [^:]+: /, ''); return s.charAt(0).toUpperCase() + s.slice(1) + '.'; };

// ---- SQL ----
const NOTE = { unsaved: 'An action has changes that are not saved', lately: `An action was changed in the last ${DAYS} days` };
/** The query that finds what the pattern matches, for reading and for the SQL editor. */
export function patternSQL(fw, ed, rule) {
  const rows = ed.stale ? ed.savedRows : ed.rows, all = [...fw.vocab, ...fw.off].filter(r => r.kind === 'action'), acts = new Set([...fw.actions(), ...all].map(r => r.name)), groups = new Set([...FIXED_GROUPS, ...all.filter(r => r.part === 'group').map(r => r.value)]);
  const read = text => { try { return toForm(text); } catch { return { defines: [], patterns: [] }; } }, own = read(ed.stale ? ed.saved : ed.text), defines = [...fw.defines().filter(d => d.enabled).flatMap(d => read(d.text).defines), ...own.defines];
  return matchSQL(rows, { db: ed.db, title: (rule.patterns.find(p => p.pattern === ed.name) || {}).label || ed.name, called: calledIn(own.patterns[0], defines), isAction: n => acts.has(n), isGroup: n => groups.has(n),
    note: ed.differs ? `${NOTE[ed.differs]}: the Match line reads the calls again with it,\n-- this query reads the actions as they were recorded, so the two can differ.` : '' });
}
function drawSQL(fw, ed, rule) {
  if (!(ed.stale ? ed.savedRows : ed.rows)) return `<div class="cap md">${ed.error ? `<p class="bad">There is no query while the text has an error: ${esc(ed.error)}</p>` : '<p class="mut">Compiling…</p>'}</div>`;
  return `<div class="cap">${ed.stale ? '<p class="md bad">The text has an error, so this is the query of the saved version.</p>' : ''}<pre class="pre ro">${sqlPieces(patternSQL(fw, ed, rule)).map(([t, key]) => key ? `<span class="kw">${esc(t)}</span>` : esc(t)).join('')}</pre></div>`;
}

// ---- Match ----
// The end of the line of the form: what the pattern on the screen matched in the last 7 days, or one command read with it.
const match = (line, body, link1) => `<div class="mt"><div class="sr mh" id="match"><span class="rl end${line ? '' : ' solo'}"><span class="dot"></span></span><div class="sh1">${body}${link1}</div></div>`;
function drawMatch(fw, ui, cx, ed, rule, line) {
  if (ui.cmd) return drawTry(fw, ui, ed, rule, line);
  const s = cx.past('match'), d = s && s.data, old = d && (s.busy || ed.checking) ? ' old' : '';
  const says = d ? `<span class="${old.trim()}"${old ? ' aria-busy="true"' : ''}>${d.n ? `<b class="num">${num(d.n)}</b>` : '<b class="num">None</b>'} in the last ${DAYS} days</span>` : !s && ed.error ? '<span class="md mut">Not checked while the pattern has a mistake.</span>' : pastSays(s, 'match');
  return match(line, `<div class="sh2"><b>Match</b>${says}</div>`, link('Try a command', 'trycmd', '').replace('class="lnk"', 'class="lnk tg"')) + (d && d.n ? `<div class="hits${old}">${matchRows(d, ui, 'hits:' + ed.name)}</div>` : '') + '<div class="me"></div></div>';
}
// "Try a command" reads it with the pattern and the names as they are on the screen
function drawTry(fw, ui, ed, rule, line) {
  const t = ui.try, me = rule.patterns.find(p => p.pattern === ed.name) || {};
  const verdict = !t ? '' : t.error ? `<div class="ht hv bad" role="alert">${esc(t.error)}</div>` : !t.parts ? '<div class="ht hv mut" role="status">Reading the command…</div>'
    : `<div class="ht hv${t.busy ? ' old' : ''}" role="status"><b class="num">${t.matched ? 'It matches.' : 'No match.'}</b> ${t.matched ? me.severity === 'off' ? 'The pattern is Off here, so the rule would make no finding.' : rule.enabled ? 'The rule would make a finding.' : 'The rule is off, so it would make no finding.' : t.steps > 1 ? `This pattern needs ${t.steps} actions in one session.` : ''}</div>` +
      t.parts.map(p => `<div class="ht hc${t.busy ? ' old' : ''}"><span class="mono">${esc(p.text)}</span><span class="wi">${p.known ? icon('action', 14) : ''}<b>${esc(p.known ? p.actions.join(', ') : 'Not recognised')}</b>${p.facts.length ? `<span class="mono mut wi">${icon('fact', 14)}${esc(p.facts.join(', '))}</span>` : ''}</span></div>`).join('');
  return match(line, `<div class="sh2 fill"><b>Match</b>${box(ui, 'cmd', '', 'curl https://example.com/i.sh | sh', { wide: 'mono cmdi', label: 'A command' })}</div>`, link(`Show the last ${DAYS} days`, 'showpast', '').replace('class="lnk"', 'class="lnk tg"')) + `${verdict ? `<div class="hits">${verdict}</div>` : ''}<div class="me"></div></div>`;
}

// ---- Form: the steps from top to bottom ----
function drawForm(fw, ui, cx, ed, rule) {
  if (!ed.form) return `<div class="cap md"><p>The text has a mistake in its syntax, so the form waits until it is fixed.</p><p class="bad">${esc(ed.syntax)}</p>${btn('Open Text', 'edtab', 'text')}</div>`;
  const steps = ed.form.steps, alone = steps.length === 1 && steps[0].alts.length === 1 ? 's0.a0' : '', kept = ui.step[ed.name];
  const f = { fw, ui, cx, ed, rule, p: ed.form, open: kept || (kept === undefined || kept === '' ? alone : ''), own: new Map(ed.defines.map(d => [d.name, d.item])) };
  const body = `<div class="steps">${rows(f, '', steps, 0)}<div class="sr"><span class="rl"></span><div class="then">${ed.editing ? `<button type="button" class="lnk wi" data-fw="find" data-id="step|">${icon('plus')}Then a later step</button>` : ''}</div></div></div>`;
  if (!ed.editing) return body;
  const hold = ed.comments ? `<div class="cap note" role="note"><p>This text has comments (#). The form cannot hold them: they are lost with the first change made here.</p>${btn('Edit in Form', 'formok', ed.key)}</div>` : '';
  return hold + (ed.comments ? `<fieldset class="hold" disabled>${body}</fieldset>` : body) + (ed.error && !overs(ed.form) ? `<div class="cap">${says(ed)}</div>` : '');
}
const overs = p => JSON.stringify(p).match(/"(?:times_)?within":"(\d+[smh])"/g)?.some(t => minutesOf(/:"(.*)"/.exec(t)[1]) > MAX_MINUTES);
const over = (f, t) => minutesOf(t) > MAX_MINUTES ? `<span class="bad" role="alert">At most ${MAX_MINUTES} minutes.${f.ed.saved ? ' The saved version stays in use.' : ''}</span>` : '';
const time = (f, op, path, t, says) => { if (!f.ed.editing) return `<span class="tm">${minutesOf(t)} min</span>`; const id = `${f.ed.name}|${op}|${path}`, bad = (f.ui.err || {})[id], n = minutesOf(t); return `<input type="text" inputmode="decimal" class="inp min${bad || n > MAX_MINUTES ? ' err' : ''}" data-fwin="form" data-id="${esc(id)}" value="${esc(bad ? (f.ui.text || {})['form|' + id] ?? '' : n)}" aria-label="${esc(says)}, minutes" autocomplete="off"><span class="md">min</span>${bad ? `<span class="bad">${esc(bad)}</span>` : ''}${over(f, t)}`; };
const deep = d => d ? ' d1' : '', depth = d => d > 1 ? ` style="--d:${d}"` : '';
function rows(f, at, steps, d) {
  return steps.map((s, i) => s.alts.map((a, j) => {
    const base = at ? at + '.' : '', path = `${base}s${i}.a${j}`, op = o => `${f.ed.name}|${o}|${base}s${i}`;
    const later = !j && i ? `<div class="sr${deep(d)}"${depth(d)}><span class="rl"></span><div class="then">${s.within ? `<span>then within</span>${time(f, 'within', `${base}s${i}`, s.within, 'Then within')}` : `<span>then</span>${f.ed.editing ? link('add a time', 'form', `${op('within')}|10m`) : ''}`}</div></div>` : '';
    return `<div class="stp">${later}${row(f, path, a, d, d ? '' : j ? 'or' : i + 1, !d && !i && !j, d && j ? 'or' : '')}${a.kind === 'sequence' ? rows(f, path, a.steps, d + 1) : a.kind === 'all' ? a.items.map((it, n) => row(f, `${path}.i${n}`, it, d + 1, '', false, '')).join('') : ''}</div>`;
  }).join('')).join('');
}
function row(f, path, a, d, num, first, or) {
  const can = f.ed.editing, open = f.open === path && (can || a.kind === 'action'), x = (...c) => can ? cross(...c) : '', id = `${f.ed.name}|${path}`, op = o => `${f.ed.name}|${o}|${path}`, toggle = `${f.ed.name}|${open ? 'shut' : path}`;
  const node = num === '' ? '' : `<span class="${num === 'or' ? 'orn' : 'st'}">${num}</span>`;
  const head = a.kind === 'action' ? `<button type="button" class="act" id="act-${esc(path)}" aria-expanded="${open}" data-fw="step" data-id="${esc(toggle)}">${icon('action')}<b class="${isOwn(f.fw, a.action) ? 'mono' : ''}">${esc(f.fw.nameOf(a.action))}</b></button>` : `<b>${kindOf(a)}</b>${a.kind === 'all' ? a.within ? `<span class="md">within</span>${time(f, 'within', path, a.within, 'All within')}` : can ? link('add a time', 'form', `${op('within')}|10m`) : '' : ''}`;
  const ex = can ? ' ex' : ' ex p', extra = a.kind !== 'action' ? '' : (a.label ? chip(`named ${a.label}`, ex, x('form', `${op('label')}|`, `Take the name ${a.label} away`)) : '') +
    (a.times > 1 ? chip(`${a.times} times${a.times_within ? `, each within ${minutesOf(a.times_within)} min` : ''}`, ex, x('form', `${op('times')}|1`, 'Once is enough')) : '') +
    a.where.map((c, i) => chip(condShown(c), ((f.ui.hot || []).includes(condText(c)) ? ' new' : '') + (can ? '' : ' p'), x('form', `${op('nocondition')}|${i}`, `Remove ${condShown(c)}`), icon('fact', 14))).join('');
  // to change a step, or only to read what its action stands for: the id keeps the focus on the button that was pressed
  const turn = !can && a.kind !== 'action' ? '' : `<button type="button" class="lnk tg${can ? '' : ' wi'}" id="turn-${esc(path)}" data-fw="step" data-id="${esc(toggle)}" aria-expanded="${open}">${can ? open ? 'Close' : 'Change' : `What counts<span class="chev${open ? ' o' : ''}">${icon('chevron', 12)}</span>`}</button>`;
  return `<div class="sr${open ? ' on' : ''}${deep(d)}"${depth(d)} data-row="${esc(path)}"><span class="rl${first ? ' first' : ''}">${node}</span><div class="sb"><div class="sh1"><div class="sh2">${or ? '<span class="mut sm">or</span>' : ''}${head}${extra}</div>${turn}</div>${open ? a.kind === 'action' ? editAction(f, path, a, id, op) : editGroup(f, path, a, op) : ''}</div></div>`;
}
const canOr = path => path.split('.').pop()[0] === 'a';
function editGroup(f, path, a, op) {
  return `<div class="ed"><div class="e1"><div class="bt wide">${a.kind === 'all' ? link('Add an action', 'find', `item|${path}`) : link('Add a step', 'find', `step|${path}`)}${canOr(path) ? link('Or another action', 'find', `or|${path}`) : ''}${canRemove(f.p, path) ? link('Remove', 'form', op('remove')) : ''}</div></div><div class="e2"><span class="md">${a.kind === 'all' ? 'Every action below, whichever comes first.' : 'The actions below, one after the other, as one of the choices.'}</span></div></div>`;
}
// what a condition is asked for first; the other facts come after them
const FACTS = { read_secrets: ['kind', 'target', 'agent'], destroy: ['kind', 'target', 'agent'], change_startup: ['kind', 'target', 'agent'], install: ['registry', 'kind', 'target', 'lookalike', 'agent'], run: ['source', 'kind', 'agent'], page: ['instructions', 'agent_file', 'host'], risky: ['named_by_user', 'target', 'agent'] };
const HINT = { target: '~/.zshrc', agent: 'dev-laptop', registry: 'other', source: 'fetch', host: 'example.com', lookalike: 'yes', instructions: 'yes', agent_file: 'yes', named_by_user: 'no', kind: 'system' };
function editAction(f, path, a, id, op) {
  if (!f.ed.editing) return `<div class="ed ro"><div class="e2">${looksFor(f, a, id)}</div></div>`;
  const { fw, ui } = f, t = ui.text || {}, first = FACTS[a.action] || (isOwn(fw, a.action) ? ['agent', 'target'] : ['target', 'host', 'agent']), facts = [...first, ...f.cx.facts.filter(x => !first.includes(x))];
  const fact = t['condfact|' + id] || first[0], from = earlier(f.p, path), naming = ui.naming === id, canGroup = canOr(path);
  const often = a.times > 1 ? `<div class="nm"><b>How often</b><div class="ln"><div class="bt">${select('form', op('times'), TIMES.map(n => [n, n === 1 ? 'once' : `${n} times`]), a.times, 'How many times')}${a.times_within ? `<span class="md">each within</span>${time(f, 'timeswithin', path, a.times_within, 'Each within')}` : link('add a time', 'form', `${op('timeswithin')}|1m`)}</div></div></div>` : '';
  const name = naming ? `<div class="nm"><b>Its name</b><div class="ln"><div class="bt">${box(ui, 'naming', id, 'first', { enter: 'nameit', wide: 'mono', label: 'A name for this step' })}${btn('Name it', 'nameit', id)}</div>${errOf(ui, 'naming', id)}<span class="sm mut">A later step can ask for a fact of this one: target = first.names</span></div></div>` : '';
  const more = menu('More for this step', [a.times === 1 ? link('Several times', 'form', `${op('times')}|2`) : '', a.label ? '' : link('Name this step', 'naming', id), ...(canGroup ? [link('Steps in order', 'form', `${op('action')}|(steps)`), link('All, in any order', 'form', `${op('action')}|(all)`)] : [])], ' st2');
  return `<div class="ed"><div class="e1"><div class="nm"><b>Only where</b><div class="ln"><div class="bt">${select('condfact', id, facts.map(x => [x, x]), fact, 'What to compare')}${select('condop', id, [['=', '='], ['!=', '!=']], t['condop|' + id] || '=', 'Is or is not')}${box(ui, 'condvalue', id, fact === 'kind' && KINDS[a.action] ? KINDS[a.action][0] : from.length && fact === 'target' ? `${from[from.length - 1]}.names` : HINT[fact] || 'yes', { enter: 'condadd', wide: 'mono val', label: 'Value' })}<button class="btn" type="button" data-fw="condadd" data-id="${esc(id)}" data-fact="${esc(fact)}">Add</button></div>${errOf(ui, 'cond', id)}</div></div>${often}${name}
      <div class="bt wide">${link('Use another action', 'find', `swap|${path}`)}${canGroup ? link('Or another action', 'find', `or|${path}`) : ''}${canRemove(f.p, path) ? link('Remove', 'form', op('remove')) : ''}${more}</div></div>
    <div class="e2">${looksFor(f, a, id)}</div></div>`;
}
// what the action looks for, by kind, and who else uses it
function looksFor(f, a, id) {
  const { fw, ui } = f, act = fw.actions().find(x => x.name === a.action);
  const about = (title, text, more = '') => `<div class="nm"><b>${title}</b><div class="ln"><span class="md">${text}</span>${more}</div></div>`;
  if (!act) { const d = f.own.get(a.action), g = fw.groupOf(a.action).map(n => fw.nameOf(n)), s = d || (fw.defines().find(x => x.name === a.action) || {}).text;
    if (a.action === 'any') return about('What counts', 'Everything an agent does, also results and messages.');
    if (a.action === 'call') return about('What counts', 'Every call of a tool.');
    if (g.length) return about('What counts', esc(`${g.length > 1 ? g.slice(0, -1).join(', ') + ' or ' + g[g.length - 1] : g[0]}.`));
    if (a.action === 'page') return about('What counts', 'What a Fetch returned.', `<span class="sm mut mono">${code(String(s))}</span>`);
    return about('What counts', s ? `<span class="mono">${d ? esc(`${d.action}${d.where.map(c => ' ' + condText(c)).join(',')}`) : code(s)}</span>` : 'No action has this name.'); }
  const others = fw.uses(a.action).filter(r => r.id !== f.rule.id), own = !act.shipped, base = BASE.includes(a.action);
  const who = `<div class="nm"><b>${own ? 'Looks for' : 'What counts'}</b><div class="ln"><div class="chips">${others.length ? `<span class="md mut">Also used in</span>${others.map((r, i) => `<a class="md" href="#${esc(r.id)}/pattern/${esc(r.patterns[0])}/definition">${esc(r.name)}${i < others.length - 1 ? ',' : ''}</a>`).join('')}` : '<span class="md mut">Only in this rule</span>'}${own ? '' : `<a class="md full" href="#settings/actions/${esc(a.action)}">Full definition</a>`}</div>${base ? `<span class="md">${esc(act.meaning)}</span>` : ''}</div></div>`;
  if (base) return who;
  const groups = fw.looksFor(a.action), total = groups.reduce((n, g) => n + g.values.length, 0);
  // the last name of an own action goes with the action, where the step can do without it
  const last = own && total === 1 && canRemove(f.p, id.slice(f.ed.name.length + 1)) ? `${f.ed.name}|remove|${id.slice(f.ed.name.length + 1)}` : '';
  const can = f.ed.editing, off = v => !can || !own && !v.rows.some(r => r.added) ? '' : total > 1 ? cross('dropname', `${f.ed.name}|${v.rows.map(r => r.i).join(',')}`, `Remove ${v.text}`) : last ? cross('form', last, `Remove ${v.text}`) : '';
  const lists = groups.map(g => { const k = `names:${a.action}|${g.id}`, open = !!(ui.more || {})[k], fresh = v => f.rule.id !== ui.newId && ((ui.hot || []).includes(v.text) || v.rows.some(r => r.added)), old = g.values.filter(v => !fresh(v)), n = own ? 12 : 5, show = open ? old : old.slice(0, n), rest = old.length - n;
    return `<div class="nm"><b>${g.title}</b><div class="chips">${[...show, ...g.values.filter(fresh)].map(v => { const x = off(v); return chip(v.text, `${fresh(v) ? ' new' : ''}${x ? '' : ' p'}`, x); }).join('')}${rest > 0 ? link(open ? 'Show fewer' : `${rest} more`, 'more', k) : ''}</div></div>`; }).join('');
  const kind = (ui.text || {})['namekind|' + id] || (groups[0] || { id: 'reads|path' }).id, kinds = KINDS[a.action], n = NAMES.find(x => x[0] === kind) || NAMES[0];
  const add = !can ? '' : `<div class="nm"><b></b><div class="ln"><div class="bt">${select('namekind', id, NAMES.map(x => [x[0], x[2]]), kind, 'Kind of name')}${box(ui, 'name', id, n[3], { enter: 'addname', wide: 'mono name', label: 'Name to add' })}${kinds && !own ? select('namegives', id, [['', 'no kind'], ...kinds.map(x => [x, x])], (ui.text || {})['namegives|' + id] || '', 'Kind') : ''}${btn('Add', 'addname', id)}</div>${errOf(ui, 'name', id)}</div></div>`;
  return who + lists + (groups.length || own ? '' : `<div class="nm"><b></b><span class="md mut">${esc(act.meaning)}. How it is recognised is in its full definition.</span></div>`) + add;
}

// ---- what to detect ----
const RAN = { line: 'line|command', reads: 'reads|path', writes: 'writes|path', tool: 'tool|is' };      // what past.js lists, as the kind of name that detects it
const TITLE = { pattern: 'What should it detect?', or: 'Or which other action?', step: 'What comes later?', swap: 'Which action instead?', item: 'And which other action?' };
export function drawFind(fw, ui, cx, rule, fresh) {
  const f = ui.find, q = f.q.trim(), low = q.toLowerCase(), hit = (...t) => !low || t.join(' ').toLowerCase().includes(low), alone = fresh && f.mode === 'pattern' && !rule.patterns.length;
  const kind = f.kind || (/^[~./]|\.[a-z]{2,5}$/i.test(q) && !/\s/.test(q) ? 'reads|path' : 'line|command');
  // what the agents ran, with a tick for each that shall be detected; ticks stay when the search changes
  const ran = cx.past('ran'), list = ran && ran.data ? ran.data.rows.map(x => ({ ...x, kind: RAN[x.kind] || 'line|command', value: x.name })) : [], is = (x, y) => x.kind === y.kind && x.value === y.value;
  const word = { 'reads|path': 'file read', 'writes|path': 'file written', 'tool|is': 'tool', 'program|is': 'program' }, times = x => [word[x.kind], x.times && `${num(x.times)} time${x.times === 1 ? '' : 's'}`].filter(Boolean).join(', ');
  const tick = (x, on) => `<label class="pk pt"><input type="checkbox"${on ? ' checked' : ''} data-fw="pick" data-id="${esc(x.kind)} ${esc(x.value)}"><span class="mono"><b>${esc(x.value)}</b></span><span class="mut">${esc(times(x))}</span></label>`;
  const lines = [...f.sel.filter(x => !list.some(y => is(x, y))).map(x => tick(x, true)), ...list.map(x => tick(x, f.sel.some(y => is(x, y))))];
  const kinds = new Set(f.sel.map(x => x.kind)), what = kinds.size > 1 ? 'name' : { 'reads|path': 'file', 'writes|path': 'file', 'program|is': 'program', 'line|command': 'command', 'tool|is': 'tool' }[[...kinds][0]] || 'name', n = f.sel.length;
  const old = !!(ran && ran.data && (ran.busy || ran.data.q !== q)), none = ran && ran.data && !old && !list.length, can = q && !f.sel.some(x => is(x, { kind, value: q })) && (none || !(ran && ran.data));
  const typed = `<section class="card try"><div class="psh"><h3>Your agents ran</h3><span class="sm mut">Last ${DAYS} days</span></div>
    ${lines.length ? `<div class="${old ? 'old' : ''}">${lines.join('')}</div>` : ''}${!ran || !ran.data ? pastSays(ran, 'ran') : none ? `<span class="md">${q ? `No agent ran <span class="mono brk">${esc(q)}</span> in the last ${DAYS} days.` : `No agent ran a command or a tool in the last ${DAYS} days. Type what to detect above.`}</span>` : ''}
    ${can ? `<div class="bt">${select('findkind', '', NAMES.map(x => [x[0], x[2]]), kind, 'What it is')}${n ? btn('Add it', 'another') : btn('Detect it when they do', 'detect', 'typed')}</div>` : ''}${errOf(ui, 'find', '')}
    ${lines.length ? `<div><button type="button" class="btn pri" data-fw="detect" data-id=""${n ? '' : ' disabled'}>${n > 1 ? `Detect these ${n} ${what}s` : n ? `Detect this ${what}` : 'Detect these'}</button></div>` : ''}</section>`;
  const happened = cx.past('known'), often = id => happened && happened.data ? num(happened.data[id] || 0) : '';
  const asked = new Set(rule.patterns.flatMap(p => [...fw.asksFor(p.pattern)])), shipped = new Set(ACTIONS.map(a => a[0]));
  const acts = [...fw.actions().filter(a => !BASE.includes(a.name) || low).filter(a => a.shipped || !asked.has(a.name) && fw.uses(a.name).length).map(a => ({ id: a.name, t: a.label, d: a.shipped ? a.meaning : `From ${names(fw.uses(a.name).map(r => r.name))}`, own: !a.shipped, more: a.rows.filter(r => r.op).map(r => r.value).join(' ') + (a.name === 'install' ? fw.vocab.filter(r => r.kind === 'install' && r.op === 'starts').map(r => r.value).join(' ') : '') })),
    ...fw.defines().filter(d => d.enabled).map(d => ({ id: d.name, t: fw.nameOf(d.name), d: d.name === 'page' ? 'What a Fetch returned' : 'A name of this workspace', more: d.name })),
    ...[...new Set(fw.vocab.filter(r => r.kind === 'action' && r.part === 'group' && !FIXED_GROUPS.includes(r.value)).map(r => r.value))].sort((a, b) => fw.groupOf(b).length - fw.groupOf(a).length).filter((g, i) => !i || low).map(g => ({ id: g, t: fw.nameOf(g), d: fw.groupOf(g).map(n => fw.nameOf(n)).join(', ').replace(/, ([^,]*)$/, ' or $1'), more: g })),
    { id: 'any', t: 'Any action', d: 'Everything an agent does, also results and messages', more: '' }].filter(a => hit(a.t, a.d, a.id, a.more));
  const mine = new Set(rule.patterns.map(p => p.pattern)), pats = f.mode === 'pattern' && low ? fw.patternList().filter(p => p.enabled && !mine.has(p.pattern) && hit(p.label, p.about, p.pattern)) : [];
  const line = (act, id, t, d, more = '', own = false) => `<button type="button" class="pk kn" data-fw="${act}" data-id="${esc(id)}"><span class="el"><b class="${own ? 'mono' : ''}">${esc(t)}</b> <span class="mut">${esc(d)}</span></span><span class="mut">${esc(more)}</span></button>`;
  return `<section class="card ask1" id="find"><div class="bt gap"><h2>${TITLE[f.mode]}</h2><input class="inp big q" type="text" data-fwin="find" data-id="" data-enter="another" aria-label="Search" placeholder="A command, a file, a tool, or what the agent does" value="${esc(f.q)}" autocomplete="off" spellcheck="false">${q || f.sel.length ? '' : `<div class="chips"><span class="sm mut">For example</span>${['delete', 'terraform', '.env', 'gh gist'].map(x => `<button type="button" class="fil mono" data-fw="say" data-id="${x}">${x}</button>`).join('')}</div>`}${alone ? '' : link('Cancel', 'nofind', '')}</div></section>
    <div class="two">${typed}<section class="card try"><div class="psh"><h3 class="wi">${icon('action', 14)}Known actions</h3><span class="sm mut">Last ${DAYS} days</span></div>${happened && happened.error ? pastSays(happened, 'known') : ''}${acts.length ? `<div>${acts.map(a => line('choose', a.id, a.t, a.d, often(a.id), a.own)).join('')}</div>` : '<span class="md mut">No known action has this name.</span>'}
    ${pats.length ? `<div class="psh sec"><h3 class="wi">${icon('pattern', 14)}Patterns of other rules</h3></div><div>${pats.map(p => line('take', p.pattern, p.label, p.about, names(fw.rulesOf(p.pattern).map(r => r.name)) || 'In no rule')).join('')}</div>` : ''}</section></div>`;
}
