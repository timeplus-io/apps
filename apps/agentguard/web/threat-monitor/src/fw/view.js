// The Settings pages of the rule framework (timeplus-io/apps#217): Test, and Actions, Patterns, Rules, one per step of
// the pipeline, and the bar that saves. Pure: the framework's settings and the page's state in, HTML out; what a row says and how
// rows are grouped is model.js, what changed is draft.js, an opened pattern is patternview.js.
// A control names what it does in data-fw (a button) or data-fwin (a box or a list), and what it is for in data-id.
import { esc } from '../evidence.js';
import { few, cut, oneLine, looksAt, UNKNOWN_MAX, ADDS, ADD, BASE, RUN_KINDS, TESTS, PARTS, TARGETS } from './model.js';
import { code, link, cross, select, box, btn, wrong, drawEditor } from './patternview.js';
import { drawTest } from './testview.js';

export const PAGES = [['test', 'Test'], ['actions', 'Actions'], ['patterns', 'Patterns'], ['rules', 'Rules']];
const LEADS = {
  test: 'See how a call is read, step by step, with the settings as they are now.',
  actions: 'What happened in a session, one row per action: a segment of a tool call, a result or a message. Each action carries facts.',
  patterns: 'A pattern is a small state machine over the actions of one session, written as one sentence.',
  rules: 'A rule is a set of patterns. Each pattern has its own severity in the rule.',
};
const NEW = { actions: ['newaction', 'New action'], patterns: ['newpattern', 'New pattern'], rules: ['newrule', 'New rule'] };
export const ONE_FINDING = 'An event gets one finding per rule, at the highest severity among the patterns that match. A pattern can be in more than one rule.';
export const SEV = { critical: 'Critical', warning: 'Warning', info: 'Info', off: 'Off' };
const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;
const errOf = (ui, act, id) => wrong((ui.err || {})[`${act}|${id}`]);

/** The heading of a page. */
export function head(page) {
  const name = (PAGES.find(p => p[0] === page) || PAGES[1])[1], [act, label] = NEW[page] || [];
  return `<div class="between"><div><h1>${esc(name)}</h1><p class="lead">${esc(LEADS[page] || LEADS.actions)}</p></div>${act ? btn(label, act) : ''}</div>`;
}

/** A page; `only` draws the Rules page for that one rule, without the tabs of the others (a rule's Settings tab).
 *  `cx` is what the page needs beside the settings: { saved, choices, facts, editors, fresh, bar, note, actionError }. */
export function draw(page, fw, ui, only = '', cx = {}) {
  ui = { open: {}, more: {}, text: {}, err: {}, ...ui }; cx = { saved: fw, choices: [], facts: [], editor: () => null, fresh: [], ...cx };
  if (!fw) return `<section class="card"><p class="empty">${ui.error ? esc(ui.error) : 'Reading the settings…'}</p></section>`;
  const body = page === 'test' ? drawTest(ui) : page === 'patterns' ? drawPatterns(fw, ui, cx) : page === 'rules' ? drawRules(fw, ui, only, cx) : drawActions(fw, ui, cx);
  return `${cx.note ? `<p class="mut fwro" role="note">${esc(cx.note)}</p>` : ''}${body}${drawBar(cx.bar)}`;
}

/** The bar at the bottom: what changed, Discard, Save; and what became of the last save. */
export function drawBar(bar) {
  if (!bar) return '';
  const n = bar.changes.length, shown = bar.changes.slice(0, 6), said = c => c.parts.map(p => typeof p === 'string' ? esc(p) : `<b>${esc(p.b)}</b>`).join('');
  const what = n ? `<p><b>${plural(n, 'change')}:</b> ${shown.map(c => said(c) + '.').join(' ')}${n > shown.length ? ` And ${n - shown.length} more.` : ''}</p>` : '';
  const line = bar.error ? `<p class="bad" role="alert">${esc(bar.error)}</p>` : '', status = bar.status || (bar.behind && !bar.error) ? `<p class="fwstatus${bar.done ? ' fwok' : ''}" role="status">${esc(bar.status || 'The saved patterns are not in force yet: the rules still run their old version.')}</p>` : '';
  return `<div class="savebar fwbar"><div>${what}${line}${status}</div>${n ? `<div class="actions">${btn('Discard', 'discard', '', bar.busy ? ' disabled' : '')}<button class="btn pri" type="button" data-fw="save" data-id=""${bar.busy || !bar.can ? ' disabled' : ''}>${bar.busy ? 'Saving…' : 'Save'}</button></div>` : bar.behind ? `<div class="actions">${btn('Try again', 'rebuild')}</div>` : ''}</div>`;
}

// ---- parts of every page ----
const section = (title, says, body, button = '') => `<section class="card fwsec"><div class="fwsech"><div><h2>${esc(title)}</h2><p>${esc(says)}</p></div>${button}</div>${body}</section>`;
const h3 = (title, says) => `<h3>${esc(title)}${says ? ` <span>${esc(says)}</span>` : ''}</h3>`;
// a line that opens; `cells` are the columns between its name and the arrow, `front` a control before it
const row = (id, open, cells, body, cls = '', front = '') => `<div class="fwitem${open ? ' open' : ''}">${front}<button class="fwrow ${cls}" type="button" data-fw="open" data-id="${esc(id)}" aria-expanded="${open}">${cells}<span class="fwchev" aria-hidden="true"></span></button>${open ? `<div class="fwbody">${body()}</div>` : ''}</div>`;
const ids = rows => rows.map(r => r.i).join(',');
// a value: data-n is how many stored rows it stands for (one per condition), so that a test can count them.
// A click on its text edits it, its cross takes it away
function value(v, id, ui, { edit = true, remove = true } = {}) {
  const c = cut(v.text, id, ui), k = ids(v.rows);
  if (edit && ui.edit === k && k) return `<span class="fwediting" data-n="${v.rows.length}">${box(ui, 'editval', k, 'A value', { now: v.text, enter: 'saveval' })}${btn('Change', 'saveval', k)}${cross('editval', '', 'Leave it as it was')}</span>${errOf(ui, 'editval', k)}`;
  const text = `<code>${esc(c.text)}</code>`;
  const fresh = v.rows.length && v.rows.every(r => r.added) ? ' fwadded' : '';
  return `<span class="fwval${fresh}" data-n="${v.rows.length}">${edit && k ? `<button class="fwtext" type="button" data-fw="editval" data-id="${k}" title="Edit">${text}</button>` : text}${c.long ? link(c.open ? 'Show less' : `all ${c.length.toLocaleString('en-US')} characters`, 'more', id) : ''}${remove && k ? cross('offval', k, `Remove ${v.text.slice(0, 80)}`) : ''}</span>`;
}
function values(all, id, ui, n, how) {
  const f = few(all, id, ui, n);
  return f.show.map((v, i) => value(v, `${id}#${i}`, ui, how)).join('') + (f.rest ? link(f.open ? 'Show fewer' : `and ${f.rest} more`, 'more', id) : '');
}
const lay = (title, says, body) => `<div class="fwlay"><div class="fwlab">${title ? `<b>${esc(title)}</b>` : ''}${says ? `<span>${esc(says)}</span>` : ''}</div><div class="fwlines">${body}</div></div>`;
// the conditions of a line, each with its cross: every value of the line has them
const conds = (x, fixed) => x.when.length ? `<span class="fwwhen">only when ${x.when.map((c, i) => `<span class="fwval"><code>${esc(c)}</code>${fixed || !(x.by[i] || []).length ? '' : cross('offcond', ids(x.by[i]), `Remove the condition ${c}`)}</span>`).join(' or ')}</span>` : '';
const sets = x => x.sets.length ? `<span class="fwwhen">sets ${x.sets.map(c => `<code class="fwcond">${esc(c)}</code>`).join(' ')}</span>` : '';
function addCond(x, id, ui) {
  if (ui.cond !== id) return link('Add a condition', 'cond', id);
  return `<span class="fwediting">${box(ui, 'needs', id, 'data = yes', { enter: 'addneeds' })}<button class="btn" type="button" data-fw="addneeds" data-id="${esc(id)}" data-rows="${ids(x.values.flatMap(v => v.rows))}">Add</button>${cross('cond', '', 'Close')}</span>${errOf(ui, 'needs', id)}`;
}
const drawList = (l, ui, { fixed = false, when = false } = {}) => lay(l.title, l.says, l.lines.map((x, i) => { const id = `${l.id}|${i}`; return `<div class="fwline">${values(x.values, id, ui, undefined, { edit: !fixed, remove: !fixed })}${conds(x, fixed)}${sets(x)}${when && !fixed ? addCond(x, id, ui) : ''}</div>`; }).join(''));
const plain = (title, says, all, id, ui, more = '', how) => all.length || more ? lay(title, says, `<div class="fwline">${values(all, id, ui, undefined, how)}${more}</div>`) : '';
// the row that adds a value: what it is, the value, and what else that kind needs
function adder(id, kinds, ui, extra = '') {
  const now = ui.text[`addkind|${id}`] || kinds[0][0], k = kinds.find(x => x[0] === now) || kinds[0];
  return `<div class="fwadder">${kinds.length > 1 ? select('addkind', id, kinds.map(x => [x[0], x[1]]), k[0], 'What to add') : ''}${k[4] && k[4][0] === 'arg' ? box(ui, 'addmore', id, k[4][1], { wide: 'fwshort' }) : ''}${box(ui, 'addval', id, k[3], { enter: 'addval', wide: 'fwwide' })}${k[4] && k[4][0] !== 'arg' ? box(ui, 'addmore', id, k[4][1], { enter: 'addval', wide: 'fwshort' }) : ''}${extra && k[0] === 'program|is' ? extra : ''}${btn('Add', 'addval', id)}</div>${errOf(ui, 'addval', id)}`;
}

// ---- Actions ----
function drawActions(fw, ui, cx) {
  const { actions, base, fresh } = fw.sections(), item = a => row('action:' + a.name, !!ui.open['action:' + a.name],
    `<b>${esc(a.label)}</b><span class="fwmean">${esc(a.meaning)}</span><span class="fwgroups">${a.groups.map(g => `<span class="fwgroup">${esc(g.text)}</span>`).join('')}</span><span class="fwcount">${esc(a.count)}</span>`, () => actionBody(a, ui, cx), 'fwact');
  return drawUnknown(fw, ui, cx) +
    section('Actions', 'A tool call is split into segments, one per command. Each segment is the action that fits it.', actions.map(item).join('')) +
    section('Base actions', 'What a segment, a result or a message is when nothing more specific fits.', base.map(item).join('')) + (fresh ? drawNewAction(fresh, ui, cx) : '');
}
function drawNewAction(a, ui, cx) {
  const n = cx.action || {};
  return `<section class="card fwsec fwnew" id="fwnew"><div class="fwsech"><div><h2>New action</h2></div>${btn('Remove', 'dropaction', a.name)}</div><div class="fwbody">
    ${lay('Name', '', `<div class="fwline">${box(ui, 'actname', a.name === n.name ? 'new' : a.name, 'DB change', { now: n.label || '', wide: 'fwmid' })}</div>`)}
    ${lay('Meaning', '', `<div class="fwline">${box(ui, 'actmeaning', 'new', 'Drops or deletes data in a database', { now: n.meaning || '', wide: 'fwwide' })}</div>`)}
    ${cx.actionError && (n.label || a.rows) ? wrong(cx.actionError) : ''}${actionBody({ ...a, label: n.label || 'new action' }, ui, cx, true)}</div></section>`;
}
// the programs and tools of the last 7 days that fit no action, and the list of them
function drawUnknown(fw, ui, cx) {
  const u = ui.unknown, line = body => `<section class="card fwunknown"><div class="fwnrec"><b>Not recognised</b>${body}</div>`;
  if (!u) return line('<span class="mut">Reading the last 7 days…</span>') + '</section>';
  if (u.error) return line(`<span>The calls of the last 7 days could not be read: ${esc(u.error)}</span>`) + '</section>';
  const rows = u.rows.filter(r => !cx.saved.covers(r.name));      // its old calls stay in the 7 days; the next ones are recognised
  if (!rows.length) return line('<span>Every program and tool of the last 7 days fits an action, or is Known.</span>') + '</section>';
  const n = rows.length, open = !!ui.open.unknown, f = few(rows, 'unknown', ui, 25), top = rows.slice(0, 5), acts = [['', 'Add to…'], ...fw.actions().filter(a => !BASE.includes(a.name) && a.name !== 'new_action').map(a => [a.name, a.label])];
  const what = r => { const to = fw.covers(r.name); return to ? `<span class="mut">Goes to ${esc(to)} once saved</span>${link('Undo', 'unadd', r.name)}` : `${select('unknownto', r.name, acts, '', `Add ${r.name} to an action`)}${link('New action', 'unknownnew', r.name)}${link('Known', 'unknownknown', r.name)}`; };
  const list = !open ? '' : `<table class="fwtab fwseen"><thead><tr><th>Program or tool</th><th>Times</th><th>Sessions</th><th>What it is</th></tr></thead><tbody>${f.show.map(r => `<tr><td><code>${esc(r.name)}</code></td><td data-h="Times">${r.times.toLocaleString('en-US')}</td><td data-h="Sessions">${r.sessions.toLocaleString('en-US')}</td><td data-h="What it is"><div class="fwline">${what(r)}</div></td></tr>`).join('')}</tbody></table>${f.rest ? `<div>${link(f.open ? 'Show fewer' : `and ${f.rest} more`, 'more', 'unknown')}</div>` : ''}`;
  return line(`<span>${n >= UNKNOWN_MAX ? `${n} or more programs and tools` : n === 1 ? '1 program or tool' : `${n} programs and tools`} in the last 7 days fit${n === 1 ? 's' : ''} no action:</span>
    <span class="fwtop">${top.map(r => `<code class="fwcond">${esc(r.name)}</code>`).join('')}${n > top.length ? `<span class="mut">and ${n - top.length} more</span>` : ''}</span>${link(open ? 'Close' : 'Review', 'open', 'unknown', ` aria-expanded="${open}"`)}`) + list + '</section>';
}
function actionBody(a, ui, cx, fresh = false) {
  const k = 'action:' + a.name, name = a.label, an = /^[aeiou]/i.test(name) ? 'an' : 'a', call = a.name === 'call', fixed = a.base;
  const facts = factTable(a, ui, cx), addFact = ui.fact === k ? factForm(k, ui, cx) : btn('Add a fact', 'fact', k);
  const run = a.name === 'run' ? select('addrun', k, RUN_KINDS, ui.text[`addrun|${k}`] || 'shell', 'What the program is') : '';
  const target = a.target[0] ? a.target[0].rows[0].value : '', isArg = target.startsWith('arg:'), T = [['', 'Automatic'], ...TARGETS.map(t => [t, looksAt(t)]), ['arg:', 'Argument']];
  if (target && !isArg && !T.some(t => t[0] === target)) T.push([target, looksAt(target)]);
  const recognised = a.recognised.map(l => drawList(l, ui, { fixed, when: true })).join('') + (fixed ? '' : lay('', '', adder(k, ADD, ui, run)) +
    lay('Not when', 'A fact that cancels it', `<div class="fwline">${values(a.not, k + '|not', ui, undefined, { edit: false })}${inline(ui, 'not', k, 'local = yes', 'Add a fact')}</div>`) +
    lay('Target', 'What it is aimed at', `<div class="fwline" data-n="${a.target.length}">${select('target', a.name, T, isArg || ui.text[`target|${a.name}`] === 'arg:' ? 'arg:' : target, 'What it is aimed at')}${isArg || ui.text[`target|${a.name}`] === 'arg:' ? box(ui, 'targetarg', a.name, 'Argument, such as database', { now: target.slice(4) }) : target ? '' : '<span class="mut">Its host, else the file or argument that matched</span>'}</div>${errOf(ui, 'targetarg', a.name)}`));
  const own = call ? h3('Shared facts', 'Set on any segment, so every action can carry them') + (facts || '<p class="fwnone">None.</p>') + `<div>${addFact}</div>`
    : h3('Facts', `Set only on ${an} ${name}${a.facts.length > 1 ? '. Each line is one extraction rule' : ''}`) + facts + (a.setFacts.length ? `<p class="fwnone">Set by AgentGuard itself: ${esc(a.setFacts.join(', '))}.</p>` : '') +
      `<div class="fwline">${facts || a.setFacts.length ? '' : `<span class="fwnone">None of its own. ${an === 'an' ? 'An' : 'A'} ${esc(name)} carries the shared facts, such as host and data.</span>`}${addFact}</div>`;
  const groups = !fixed ? h3('Groups', 'Names a pattern can use in place of the action') + lay('', '', `<div class="fwline">${values(a.groups, k + '|groups', ui, undefined, { edit: false })}${box(ui, 'group', a.name, 'A group', { enter: 'addgroup', wide: 'fwshort' })}${btn('Add', 'addgroup', a.name)}</div>${errOf(ui, 'group', a.name)}`)
    : a.groups.length ? h3('Groups', 'Names a pattern can use in place of the action') + plain('', '', a.groups, k + '|groups', ui, '', { edit: false, remove: false }) : '';
  return (!fresh && !a.shipped ? mine(a, ui) : '') +
    (call ? h3('Known', 'Harmless tools and programs. A segment with only these counts as recognised') + plain('Names', 'Tools and programs', a.known, k + '|known', ui) + lay('', '', `<div class="fwadder">${box(ui, 'known', 'call', 'A program or a tool', { enter: 'addknown', wide: 'fwwide' })}${btn('Add', 'addknown', 'call')}</div>${errOf(ui, 'known', 'call')}`) + own : '') +
    (recognised ? h3('Recognised by', fixed ? `What makes it ${an} ${name}` : `Any one of these makes the segment ${an} ${name}`) + recognised : '') +
    (a.name === 'install' ? drawBlocks(a, ui) : '') + groups + (call ? '' : own) + (a.name === 'install' ? '' : drawBlocks(a, ui)) +
    (a.off.length ? h3('Switched off', 'Stored, and not in use') + lay('', '', `<div class="fwline">${few(a.off, k + '|off', ui).show.map((v, i) => `<span class="fwval fwoff" data-n="${v.rows.length}"><code>${esc(cut(v.text, `${k}|off#${i}`, ui).text)}</code>${cut(v.text, `${k}|off#${i}`, ui).long ? link('all of it', 'more', `${k}|off#${i}`) : ''}${link('Put back', 'onval', ids(v.rows))}</span>`).join('')}${few(a.off, k + '|off', ui).rest ? link(few(a.off, k + '|off', ui).open ? 'Show fewer' : `and ${few(a.off, k + '|off', ui).rest} more`, 'more', k + '|off') : ''}</div>`) : '');
}
// the name and meaning of an action of this workspace
const mine = (a, ui) => lay('Name', `${a.name} in a pattern`, `<div class="fwline">${box(ui, 'label', a.name, 'A name', { now: a.label, wide: 'fwmid' })}${btn('Remove this action', 'dropaction', a.name)}</div>${errOf(ui, 'label', a.name)}`) + lay('Meaning', '', `<div class="fwline">${box(ui, 'meaning', a.name, 'What it means', { now: a.meaning, wide: 'fwwide' })}</div>`);
// a link that opens one box with its button
const inline = (ui, act, id, says, label) => ui.cond !== `${act}|${id}` ? link(label, 'cond', `${act}|${id}`) : `<span class="fwediting">${box(ui, act, id, says, { enter: 'add' + act })}${btn('Add', 'add' + act, id)}${cross('cond', '', 'Close')}</span>${errOf(ui, act, id)}`;
const drawBlocks = (a, ui) => a.blocks.map(b => h3(b.title, b.says) + b.lists.map(l => drawList(l, ui, { fixed: !b.add })).join('') + (b.add ? lay('', '', adder(b.add, ADDS[b.add], ui)) : '')).join('');
const factTable = (a, ui, cx) => !a.facts.length ? '' : `<table class="fwtab fwfacts"><thead><tr><th>Fact</th><th>Looks at</th><th>Test</th><th>Value</th><th>The fact takes</th><td></td></tr></thead><tbody>${a.facts.map(f => { const all = ids(f.values.flatMap(v => v.rows)), none = f.values.length === 1 && !f.values[0].text;
  return ui.fact === all ? `<tr><td colspan="6" data-n="${f.values.reduce((n, v) => n + v.rows.length, 0)}">${factForm(all, ui, cx)}</td></tr>` :
  `<tr><td>${f.values.length === 1 ? `<button class="fwtext" type="button" data-fw="fact" data-id="${all}" title="Edit"><code>${esc(f.fact)}</code></button>` : `<code>${esc(f.fact)}</code>`}</td><td data-h="Looks at">${esc(f.looks)}</td><td data-h="Test">${esc(f.test)}</td><td data-h="Value"><div class="fwline">${none ? `<span data-n="${f.values[0].rows.length}"></span>` : values(f.values, f.id, ui, 4, { remove: f.values.length > 1 })}</div></td><td data-h="The fact takes">${esc(f.takes)}</td><td>${cross('offval', all, `Remove this line of ${f.fact}`)}</td></tr>`; }).join('')}</tbody></table>`;
// one extraction rule being written: the fact, where it looks, its test, and what the fact takes
function factForm(id, ui, cx) {
  const t = f => ui.text[`fact${f}|${id}`], part = t('part') || 'line', op = t('op') || 'matches', takes = t('takes') ?? 'yes';
  return `<div class="fwfact">${box(ui, 'factname', id, 'Fact, such as table', { wide: 'fwshort', enter: 'addfact' })}${select('factpart', id, [...PARTS.map(p => [p, looksAt(p)]), ['arg:', 'Argument']], part, 'Looks at')}${part === 'arg:' ? box(ui, 'factarg', id, 'Argument', { wide: 'fwshort' }) : ''}${select('factop', id, TESTS.map(x => [x, x]), op, 'Test')}${op === 'any' ? '' : box(ui, 'factvalue', id, 'A value', { wide: 'fwmid', enter: 'addfact' })}${select('facttakes', id, [['yes', 'yes'], ['', 'the text'], ['$1', 'the captured piece'], ['=', 'another word']], takes, 'The fact takes')}${takes === '=' ? box(ui, 'factword', id, 'The word', { wide: 'fwshort' }) : ''}${btn('Add', 'addfact', id)}${cross('fact', '', 'Close')}</div>${errOf(ui, 'fact', id)}`;
}

// ---- Patterns ----
const SYNTAX = `PATTERN name:
  action [WHERE condition [AND condition ...]]
  [THEN [WITHIN time] action [AS label] [WHERE condition ...] [OR action ...]] ...`;
const LEGEND = [['THEN', 'keyword, in capitals'], ['risky', 'action or group, from Actions'], ['secret = yes', 'a fact and its value'], ['page.host', 'a fact of an earlier action'], ['10m', 'a time, at most 30m']];
// the whole language (udf/ag_compile.js), each part with an example
export const FULL = [['fetch', 'an action, a group, or a name written with DEFINE; any is every action'], ['run WHERE kind = shell AND target != make', 'conditions on its facts, all of them: = has the value, != has not'], ['note = "two words"', 'a value with a space, or a keyword, in double quotes'],
  ['fetch THEN WITHIN 10m run', 'a later action, at most this long after the one before: 90s, 10m, 1h; never more than 30 minutes. Without WITHIN: 30 minutes'], ['risky OR public', 'one of them'], ['page THEN (read_secrets THEN leaves) OR send', 'steps in order, as one of the choices'],
  ['ALL(fetch, run) WITHIN 5m', 'all of them, in any order'], ['fetch TIMES 3 WITHIN 1m', 'the same action 2 to 4 times, each this long after the one before'], ['fetch AS first THEN run WHERE uses = first.gives', 'a name for a step, and a link: the two facts share a value. Without AS a step has the name of its action'],
  ['DEFINE page: result WHERE of = fetch', 'a name for an action with conditions'], ['# a comment', 'to the end of the line']];
function drawPatterns(fw, ui, cx) {
  const list = fw.patternRows().filter(p => !p.fresh), names = fw.defineRows().filter(d => !d.fresh);
  const flip = p => `<button class="fwflip" type="button" role="switch" aria-checked="${p.enabled}" data-fw="flip" data-id="${esc(p.pattern)}" aria-label="${esc(p.pattern)}" title="${p.enabled ? 'On' : 'Off'}"></button>`;
  const item = p => row('pattern:' + p.pattern, !!ui.open['pattern:' + p.pattern],
    `<code class="fwname">${esc(p.pattern)}</code><code class="fwone" title="${esc(p.line)}">${code(p.line)}</code><span class="fwcount">${esc(p.rules.length ? p.rules.map(r => r.name).join(', ') : 'In no rule')}</span>`,
    () => drawEditor(cx.editor('pattern', p.pattern), ui, cx) + `<div class="fwused"><span>Used in</span>${p.rules.length ? p.rules.map(r => `<a class="fwcond" href="#settings/rules/${esc(r.id)}">${esc(`${r.name} · ${SEV[r.severity] || r.severity}`)}</a>`).join('') : '<span>no rule, so it makes no finding</span>'}${p.label !== p.pattern ? `<span>A finding calls it “${esc(p.label)}”.</span>` : ''}</div>`, 'fwpat', flip(p));
  const define = d => row('define:' + d.name, !!ui.open['define:' + d.name],
    `<code class="fwname">${esc(d.name)}</code><code class="fwone" title="${esc(d.line)}">${code(d.line)}</code><span class="fwcount">${d.enabled ? `Used by ${plural(d.usedBy, 'pattern')}` : 'Off'}</span>`,
    () => drawEditor(cx.editor('define', d.name), ui, cx) + (d.usedBy && d.enabled ? '' : `<div>${link(d.enabled ? 'Remove this name' : 'Put it back', 'flipname', d.name)}</div>`), 'fwpat', '<span class="fwflip none"></span>');
  const syntax = `<section class="card fwsyntax"><div class="between"><h2>How a pattern is written</h2>${link(ui.syntax ? 'Close' : 'Full syntax', 'syntax', '', ` aria-expanded="${!!ui.syntax}"`)}</div><pre>${code(SYNTAX)}</pre><div class="fwlegend">${LEGEND.map(([t, says]) => `<span><code>${esc(t)}</code> ${esc(says)}</span>`).join('')}</div>${ui.syntax ? `<dl class="fwfull">${FULL.map(([t, says]) => `<dt><code>${code(t)}</code></dt><dd>${esc(says)}</dd>`).join('')}</dl>` : ''}</section>`;
  return syntax + section('Patterns', `${plural(list.length, 'pattern')}. Open one to see its three tabs: Form, Text and SQL.`, list.map(item).join('') || '<p class="empty">No pattern.</p>') +
    section('Names', 'A name for an action with conditions, written with DEFINE. Patterns use it like an action.', names.map(define).join('') || '<p class="empty">No name.</p>', btn('New name', 'newname')) +
    cx.fresh.map(f => `<section class="card fwsec fwnew" id="${esc(f.id)}"><div class="fwsech"><div><h2>${f.kind === 'pattern' ? 'New pattern' : 'New name'}</h2></div>${btn('Remove', 'dropfresh', f.id)}</div><div class="fwbody">${drawEditor(cx.editor(f.kind, f.id), ui, cx)}<p class="fwsay">${f.kind === 'pattern' ? 'A pattern makes findings once a rule lists it. Add it on <a href="#settings/rules">Rules</a> with a severity.' : 'Patterns can use the name once it compiles.'}</p></div></section>`).join('');
}

// ---- Rules ----
function drawRules(fw, ui, only = '', cx) {
  const rules = fw.ruleList().filter(r => r.enabled), tab = rules.find(r => r.id === (only || ui.tab)) || (only ? null : rules[0]);
  const form = !only && ui.newrule ? drawNewRule(ui) : '';
  if (!tab) return form || '<section class="card"><p class="empty">No rule.</p></section>';
  const tabs = only ? '' : `<div class="tabs" role="tablist">${rules.map(r => `<button role="tab" type="button" class="tab${r.id === tab.id ? ' on' : ''}" aria-selected="${r.id === tab.id}" data-fw="tab" data-id="${esc(r.id)}">${esc(r.name)} <span class="mut">${r.patterns.length}</span></button>`).join('')}</div>`;
  const all = fw.patternList(), at = Object.fromEntries(all.map(p => [p.pattern, p])), rank = { critical: 0, warning: 1, info: 2, off: 3 };
  // a pattern set to Off stays in the table until that is saved; it keeps its place while the severity changes
  const was = Object.fromEntries((cx.saved.ruleList().find(r => r.id === tab.id) || { patterns: [] }).patterns.map(p => [p.pattern, p.severity])), gone = (ui.gone || {})[tab.id] || [];
  const list = [...tab.patterns, ...tab.off.filter(p => was[p] && !gone.includes(p)).map(pattern => ({ pattern, severity: 'off' }))].sort((a, b) => rank[was[a.pattern] || a.severity] - rank[was[b.pattern] || b.severity] || a.pattern.localeCompare(b.pattern));
  const rows = list.map(p => { const s = at[p.pattern]; return `<tr${p.severity === 'off' ? ' class="fwoff"' : ''}><td><code class="fwname">${esc(p.pattern)}</code>${s && !s.enabled ? ' <a class="tag" href="#settings/patterns">Switched off</a>' : ''}</td><td data-h="Sentence"><code>${code(s ? oneLine(s.text) : '')}</code></td><td data-h="Severity">${select('severity', `${tab.id}|${p.pattern}`, Object.entries(SEV), p.severity, `Severity of ${p.pattern}`)}</td><td>${cross('offpattern', `${tab.id}|${p.pattern}`, `Remove ${p.pattern} from ${tab.name}`)}</td></tr>`; }).join('');
  const free = all.filter(p => !list.some(x => x.pattern === p.pattern)).map(p => p.pattern).sort(), off = tab.off.filter(p => !list.some(x => x.pattern === p));
  // the description of a shipped rule is plain text (#213); a rule's own screen shows it above its tabs
  const about = tab.shipped ? (only || !tab.description ? '' : `<p class="fwabout">${esc(tab.description)}</p>`) :
    `<div class="fwbody">${lay('Name', '', `<div class="fwline">${box(ui, 'rulename', tab.id, 'A name', { now: tab.name, wide: 'fwmid' })}${btn('Remove this rule', 'droprule', tab.id)}</div>${errOf(ui, 'rulename', tab.id)}`)}${lay('Description', '', `<div class="fwline">${box(ui, 'ruleabout', tab.id, 'What it finds, in one sentence', { now: tab.description, wide: 'fwwide' })}</div>${errOf(ui, 'ruleabout', tab.id)}`)}</div>`;
  return `${form}${tabs}<section class="card">${about}
    <table class="fwtab fwrule"><thead><tr><th>Pattern</th><th>Sentence</th><th>Severity</th><td></td></tr></thead><tbody>${rows || '<tr><td colspan="4" class="empty">No pattern yet. Add one below.</td></tr>'}</tbody></table>
    <div class="fwadder">${select('addpattern', tab.id, [['', free.length ? 'Choose a pattern' : 'Every pattern is in this rule'], ...free.map(p => [p, p])], ui.text[`addpattern|${tab.id}`] || '', 'A pattern to add')}${btn('Add a pattern', 'addpattern', tab.id)}</div>${errOf(ui, 'addpattern', tab.id)}
    ${off.length ? `<p class="mut">Off in this rule: ${off.map(p => `${esc(p)} ${link('Put back', 'putpattern', `${tab.id}|${p}`)}`).join(', ')}.</p>` : ''}<p class="mut">${esc(ONE_FINDING)}</p></section>`;
}
const drawNewRule = ui => `<section class="card fwsec fwnew" id="fwnew"><div class="fwsech"><div><h2>New rule</h2><p>Give it a name, then add its patterns with a severity each.</p></div></div><div class="fwbody">${lay('Name', '', `<div class="fwline">${box(ui, 'newrulename', '', 'Leaks', { wide: 'fwmid', enter: 'addrule' })}</div>${errOf(ui, 'newrulename', '')}`)}${lay('Description', '', `<div class="fwline">${box(ui, 'newruleabout', '', 'What it finds, in one sentence', { wide: 'fwwide', enter: 'addrule' })}</div>`)}<div class="actions">${btn('Add the rule', 'addrule')}${btn('Close', 'newrule')}</div></div></section>`;
