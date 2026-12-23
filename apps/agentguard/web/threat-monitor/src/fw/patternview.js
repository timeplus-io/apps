// One pattern (or a name written with DEFINE) as the Patterns page opens it (timeplus-io/apps#217): the tabs Form, Text and
// SQL, one at a time, and the state machine under every one of them. Pure: what the controller knows in, HTML out.
//   ed = { key, kind, name, text, saved, tab, form, syntax, comments, rows, savedRows, enabled, answer, error, checking, late, ask }
//     form     the text as a form, or null while the text has a syntax mistake (`syntax` says which)
//     comments the text has comments, which an edit in the form loses: the form waits for a word
//     rows     what the text compiles to; savedRows what the saved version compiles to; `stale`: the drawing is the saved one's
import { esc } from '../evidence.js';
import { pieces, minutesOf, earlier, canRemove, condText, itemsOf, rowsSQL, machine, MAX_MINUTES, TIMES } from './language.js';

export const code = text => pieces(text).map(([t, key]) => key ? `<b class="fwkey">${esc(t)}</b>` : esc(t)).join('');
export const link = (label, act, id, more = '') => `<button class="link" type="button" data-fw="${act}" data-id="${esc(id)}"${more}>${esc(label)}</button>`;
export const cross = (act, id, says) => `<button class="fwx" type="button" data-fw="${act}" data-id="${esc(id)}" aria-label="${esc(says)}" title="${esc(says)}"></button>`;
export const options = (list, now) => list.map(([v, t]) => `<option value="${esc(v)}"${String(v) === String(now) ? ' selected' : ''}>${esc(t)}</option>`).join('');
export const select = (act, id, list, now, says, more = '') => `<select data-fwin="${act}" data-id="${esc(id)}" aria-label="${esc(says)}" autocomplete="off"${more}>${options(list, now)}</select>`;
/** A text box: its text is what was typed (`ui.text`), else `now`. Enter does what its button does. */
export const box = (ui, act, id, says, { now = '', enter = '', wide = '', list = '' } = {}) => `<input type="text" data-fwin="${act}" data-id="${esc(id)}" value="${esc((ui.text || {})[`${act}|${id}`] ?? now)}" placeholder="${esc(says)}" aria-label="${esc(says)}" autocomplete="off" spellcheck="false"${enter ? ` data-enter="${enter}"` : ''}${wide ? ` class="${wide}"` : ''}${list ? ` list="${esc(list)}"` : ''}>`;
export const btn = (label, act, id = '', more = '') => `<button class="btn" type="button" data-fw="${act}" data-id="${esc(id)}"${more}>${esc(label)}</button>`;
export const wrong = text => text ? `<p class="bad" role="alert">${esc(text)}</p>` : '';

const TABS = [['form', 'Form'], ['text', 'Text'], ['sql', 'SQL']];
export function drawEditor(ed, ui, cx) {
  const tabs = ed.kind === 'define' ? TABS.slice(0, 2) : TABS, tab = tabs.some(t => t[0] === ed.tab) ? ed.tab : 'form';
  return `<div class="fwed"><div class="tabs" role="tablist">${tabs.map(([id, t]) => `<button role="tab" type="button" class="tab${id === tab ? ' on' : ''}" aria-selected="${id === tab}" data-fw="edtab" data-id="${esc(ed.key + '|' + id)}">${t}</button>`).join('')}</div>` +
    (ed.late ? drawLate(ed) : '') + (tab === 'text' ? drawText(ed) : tab === 'sql' ? drawSQL(ed) : drawForm(ed, ui, cx)) + (ed.kind === 'define' ? '' : drawMachine(ed)) + '</div>';
}
// someone else saved this sentence while it was edited here: their version, and what to do
const drawLate = ed => `<div class="fwlate" role="alert"><p><b>Someone else saved this ${ed.kind === 'define' ? 'name' : 'pattern'} while you edited it.</b> Your text is kept below. Save writes it over theirs:</p><pre class="fwsentence">${code(ed.saved || '')}</pre><div class="actions">${btn('Use theirs', 'theirs', ed.key)}</div></div>`;

// ---- Text ----
function drawText(ed) {
  return `<div class="fwcode${ed.error ? ' err' : ''}"><pre aria-hidden="true">${code(ed.text)}\n</pre><textarea data-fwin="text" data-id="${esc(ed.key)}" aria-label="The text of ${esc(ed.name || 'the new pattern')}" spellcheck="false" autocomplete="off" autocapitalize="off">${esc(ed.text)}</textarea></div>${says(ed)}`;
}
/** What the compiler said of the text. */
function says(ed) {
  if (ed.error) return `<p class="bad" role="alert">${esc(ed.error)}</p>${ed.saved ? '<p class="fwsay">The saved version stays in use.</p>' : ''}`;
  if (!ed.answer) return `<p class="fwsay" role="status">${ed.checking ? 'Checking…' : ''}</p>`;
  if (ed.kind === 'define') return `<p class="fwsay fwok" role="status"><span class="fwtick" aria-hidden="true">✓</span> Compiles.${warnings(ed)}`;
  const n = ed.rows.length;
  return `<p class="fwsay fwok" role="status"><span class="fwtick" aria-hidden="true">✓</span> Compiles to ${n} transition${n === 1 ? '' : 's'}.${warnings(ed)}`;
}
const warnings = ed => ed.answer.warnings.length ? `</p>${ed.answer.warnings.map(w => `<p class="fwwarn">${esc(warned(w))}</p>`).join('')}` : ' No warnings.</p>';
// the compiler's warning, without the name of the pattern it is shown on
const warned = w => { const s = w.replace(/^pattern [^:]+: /, ''); return s.charAt(0).toUpperCase() + s.slice(1) + '.'; };

// ---- SQL ----
function drawSQL(ed) {
  const rows = ed.stale ? ed.savedRows : ed.rows;
  if (!rows) return `<p class="fwsay">${ed.error ? 'There are no rows while the text has an error: ' + esc(ed.error) : 'Compiling…'}</p>`;
  return `${ed.stale ? `<p class="fwsay">The text has an error, so these are the rows of the saved version.</p>` : ''}<pre class="fwsql">${rowsSQL(rows, ed.enabled).map(([t, k]) => k === 'key' ? `<b class="fwkey">${esc(t)}</b>` : k === 'comment' ? `<i>${esc(t)}</i>` : esc(t)).join('')}</pre>
    <p class="fwsay">The same two views match every pattern: <code>mv_pattern_start</code> and <code>mv_pattern_step</code>. They read these rows, so no view is created or restarted when a pattern is saved.</p>`;
}

// ---- the state machine ----
function drawMachine(ed) {
  const rows = ed.stale ? ed.savedRows : ed.rows;
  if (!rows || !rows.length) return '';
  const m = machine(rows, { names: ed.names, steps: ed.machineSteps || [] }), many = ['', '', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine'][m.matches] || m.matches;
  const state = s => `<span class="fwst">${esc(s)}</span>`;
  return `<div class="fwsm"><p class="fwcap">${ed.stale ? 'Saved version' : `State machine${m.matches > 1 ? `, ${many} ways to a match` : ''}`}</p>${m.ways.map(w => `<div class="fwfsm${ed.stale ? ' old' : ''}">${state(w.from || 'start')}${w.steps.map(s =>
    `<span class="fwedge"><b>${esc(s.action)}</b><i class="fwarrow" aria-hidden="true"></i><span>${esc(s.says.join(', '))}</span></span>${s.final ? '<span class="fwst match">match</span>' : state(s.to)}`).join('')}</div>`).join('')}</div>`;
}

// ---- Form ----
function drawForm(ed, ui, cx) {
  if (!ed.form) return `<div class="fwwait"><p>The text has a mistake in its syntax, so the form waits until it is fixed.</p><p class="bad">${esc(ed.syntax)}</p>${btn('Open Text', 'edtab', ed.key + '|text')}</div>`;
  const f = { ed, ui, cx, p: ed.form, define: ed.kind === 'define' };
  const body = `<div class="fwform"><div class="fwfr fwfh"><span></span><span>When</span><span class="fwalts"><span>Action or group</span><span>Where</span></span></div>${ed.form.steps.map((s, i) =>
    `<div class="fwfr"><span class="fwnum">${i + 1}</span><div class="fwf">${f.define ? 'Stands for' : i ? then(f, `s${i}`, s) : 'Starts with'}</div>${alts(f, `s${i}`, s)}${over(f, `s${i}`, s.within)}</div>`).join('')}
    ${f.define ? '' : `<div class="fwfr fwadd"><span></span>${link('Add a step', 'form', `${ed.key}|step|`)}</div>`}</div>`;
  const hold = ed.comments ? `<div class="fwwait" role="note"><p>This text has comments (#). The form cannot hold them: they are lost with the first change made here.</p>${btn('Edit in Form', 'formok', ed.key)}</div>` : '';
  return hold + (ed.comments ? `<fieldset class="fwhold" disabled>${body}</fieldset>` : body) + (ed.formNote ? wrong(ed.formNote) : '') + (ed.error && !overs(ed.form) ? says(ed) : ed.answer && ed.answer.warnings.length ? says(ed) : '');
}
const overs = p => JSON.stringify(p).match(/"(?:times_)?within":"(\d+[smh])"/g)?.some(t => minutesOf(/:"(.*)"/.exec(t)[1]) > MAX_MINUTES);
const over = (f, path, t) => minutesOf(t) > MAX_MINUTES ? late(f) : '';
const late = f => `<p class="bad fwover" role="alert">At most ${MAX_MINUTES} minutes: the join keeps ${MAX_MINUTES}.${f.ed.saved ? ' The saved version stays in use.' : ''}</p>`;
const time = (f, op, path, t, says) => { const id = `${f.ed.key}|${op}|${path}`, bad = (f.ui.err || {})[id], n = minutesOf(t); return `<input type="text" inputmode="decimal" class="fwtime${bad || n > MAX_MINUTES ? ' err' : ''}" data-fwin="form" data-id="${esc(id)}" value="${esc(bad ? (f.ui.text || {})['form|' + id] ?? '' : n)}" aria-label="${esc(says)}, minutes" autocomplete="off"><span>min</span>${bad ? `<span class="bad">${esc(bad)}</span>` : ''}`; };
const then = (f, path, s) => s.within ? `<span>then within</span>${time(f, 'within', path, s.within, 'Then within')}` : `<span>then</span>${link('add a time', 'form', `${f.ed.key}|within|${path}|10m`)}`;
const choose = (f, path, now, group) => {
  const has = f.cx.choices.some(c => c[1].includes(now)), id = `${f.ed.key}|action|${path}`;
  return `<select data-fwin="form" data-id="${esc(id)}" aria-label="Action or group" autocomplete="off">${group || has ? '' : `<option value="${esc(now)}" selected>${esc(now)}</option>`}${f.cx.choices.map(([h, names]) => names.length ? `<optgroup label="${esc(h)}">${options(names.map(n => [n, n]), group ? '' : now)}</optgroup>` : '').join('')}${group === undefined ? '' : `<optgroup label="Several actions">${options([['(steps)', 'Steps in order'], ['(all)', 'All, in any order']], group)}</optgroup>`}</select>`;
};
function alts(f, path, s) {
  return `<div class="fwalts">${s.alts.map((a, j) => alt(f, `${path}.a${j}`, a, j, s.alts.length)).join('')}</div>`;
}
function alt(f, path, a, j, n) {
  const k = f.ed.key, before = j ? '<span class="fwor">or</span>' : '', p = f.p;
  if (a.kind === 'action') return act(f, path, a, before, f.define ? undefined : '', !f.define);
  const group = a.kind === 'sequence' ? '(steps)' : '(all)';
  const head = `<div class="fwf fwspan">${before}${choose(f, path, '', group)}${a.kind === 'all' ? (a.within ? `<span>within</span>${time(f, 'within', path, a.within, 'All within')}` : link('add a time', 'form', `${k}|within|${path}|10m`)) : ''}${more(f, path)}${link('or', 'form', `${k}|or|${path}`)}</div>`;
  const inside = a.kind === 'all'
    ? a.items.map((it, i) => `<div class="fwalts">${act(f, `${path}.i${i}`, it, '', undefined, false)}</div>`).join('') + link('Add an action', 'form', `${k}|item|${path}`)
    : a.steps.map((s, i) => `<div class="fwin"><div class="fwf">${i ? then(f, `${path}.s${i}`, s) : 'first'}</div>${alts(f, `${path}.s${i}`, s)}${over(f, path, s.within)}</div>`).join('') + link('Add a step', 'form', `${k}|step|${path}`);
  return `${head}${a.kind === 'all' ? over(f, path, a.within) : ''}<div class="fwnest fwspan">${inside}</div>`;
}
// one action: what it is, how often, its name; then its conditions
function act(f, path, a, before, group, or) {
  const k = f.ed.key, id = op => `${k}|${op}|${path}`;
  const often = a.times > 1 ? `${select('form', id('times'), TIMES.map(t => [t, t]), a.times, 'How many times', ' class="fwtimes"')}<span>times${a.times_within ? ', each within' : ''}</span>${a.times_within ? time(f, 'timeswithin', path, a.times_within, 'Each within') : link('add a time', 'form', `${id('timeswithin')}|1m`)}` : '';
  const name = a.label ? `<span class="fwval fwnamed">named ${esc(a.label)}${cross('form', `${id('label')}|`, `Take the name ${a.label} away`)}</span>` : '';
  const conds = a.where.map((c, i) => `<span class="fwval"><code>${esc(condText(c))}</code>${cross('form', `${id('nocondition')}|${i}`, `Remove ${condText(c)}`)}</span>`).join('');
  return `<div class="fwf">${before}${choose(f, path, a.action, group)}${often}${name}${f.define ? '' : more(f, path, a)}${or ? link('or', 'form', id('or')) : ''}${over(f, path, a.times_within)}</div><div class="fwf">${conds}${addCond(f, path)}</div>`;
}
// the button with three dots: what an action can have besides
function more(f, path, a) {
  const id = `${f.ed.key}|${path}`, open = f.ui.menu === id, op = o => `${f.ed.key}|${o}|${path}`;
  const dots = `<button class="fwmo" type="button" data-fw="menu" data-id="${esc(id)}" aria-expanded="${open}" aria-label="More for this action" title="More">···</button>`;
  if (!open) return dots;
  const naming = f.ui.naming === id;
  return `${dots}<span class="fwmenu">${naming ? `${box(f.ui, 'naming', id, 'A name, such as first', { enter: 'nameit' })}${link('Name it', 'nameit', id)}${wrong((f.ui.err || {})['naming|' + id])}` : [
    a && a.times === 1 ? link('Several times', 'form', `${op('times')}|2`) : '', a && !a.label ? link('Name it', 'naming', id) : '', canRemove(f.p, path) ? link('Remove', 'form', op('remove')) : ''].join('')}</span>`;
}
function addCond(f, path) {
  const id = `${f.ed.key}|${path}`;
  if (f.ui.cond !== id) return link('Add a condition', 'cond', id);
  const names = earlier(f.p, path), t = f.ui.text || {};
  return `<span class="fwcondadd">${box(f.ui, 'condfact', id, 'A fact', { enter: 'condadd', list: 'fwfacts' })}${select('condop', id, [['=', '='], ['!=', '!=']], t['condop|' + id] || '=', 'Test')}${box(f.ui, 'condvalue', id, names.length ? `A value, or ${names[names.length - 1]}.host` : 'A value', { enter: 'condadd' })}${btn('Add', 'condadd', id)}${cross('cond', '', 'Close')}
    <datalist id="fwfacts">${f.cx.facts.map(x => `<option value="${esc(x)}"></option>`).join('')}</datalist></span>${wrong((f.ui.err || {})['cond|' + id])}`;
}
export const usesName = (steps, name) => itemsOf(steps).some(i => i.action === name);
