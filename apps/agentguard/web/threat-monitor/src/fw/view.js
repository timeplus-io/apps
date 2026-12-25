// The parts of the page that come from the rule framework (timeplus-io/apps#217, #224): the definition of a rule or a
// pattern (patternview.js), New rule, the list Not recognised, the full definition of one action, and the save bar. Pure:
// the settings and the page's state in, HTML out; what a row says and how rows are grouped is model.js, what changed is draft.js.
// A control names what it does in data-fw (a button) or data-fwin (a box or a list), and what it is for in data-id.
import { esc } from '../evidence.js';
import { icon } from '../icons.js';
import { few, cut, looksAt, UNKNOWN_MAX, KNOWN, ADDS, ADD, BASE, RUN_KINDS, TESTS, PARTS, TARGETS } from './model.js';
import { link, select, box, btn, wrong, errOf, severity, drawRule, drawPattern, drawFind } from './patternview.js';

const names = l => l.length > 1 ? l.slice(0, -1).join(', ') + ' and ' + l[l.length - 1] : l[0] || '';
const cross = (act, id, says) => `<button class="fwx" type="button" data-fw="${act}" data-id="${esc(id)}" aria-label="${esc(says)}" title="${esc(says)}"></button>`;

/** What stands under the header of a place, and the bar at the foot of the page. */
export function draw(at, fw, ui, cx = {}) {
  ui = { open: {}, more: {}, step: {}, text: {}, err: {}, hot: [], ...ui };
  if (!fw) return { body: `<section class="card"><p class="none">${ui.error ? esc(ui.error) : 'Reading the settings…'}</p></section>`, bar: '' };
  const rule = fw.ruleList().find(r => r.id === cx.rule);
  const body = at.page === 'unknown' ? drawUnknown(fw, ui, cx) : at.page === 'action' ? drawFull(fw, ui, cx, at.action) : at.page === 'new' ? drawNew(fw, ui, cx, rule)
    : at.page === 'definition' && rule ? ui.find ? drawFind(fw, ui, cx, rule, false) : at.pattern ? pattern(fw, ui, cx, at.pattern, rule) : drawRule(fw, ui, cx, rule) : '';
  return { body, bar: drawBar(cx.bar) };
}
const pattern = (fw, ui, cx, name, rule) => { const ed = cx.editor(name); return ed && rule.patterns.some(p => p.pattern === name) ? drawPattern(fw, ui, cx, ed, rule) : '<section class="card"><p class="none">This rule has no such pattern any more.</p></section>'; };

/** New rule: its name, then what it detects. The rule and its patterns are stored with Create rule. */
function drawNew(fw, ui, cx, rule) {
  if (!rule) return '';
  const p = rule.patterns.find(x => x.pattern === cx.pattern), first = rule.patterns[0], naming = p && ui.renaming, id = p && `${rule.id}|${p.pattern}`;
  const top = `<section class="hd"><h1>${icon('rule', 20)}New rule</h1>${box({ text: { 'newname|': cx.name } }, 'newname', '', first ? first.label : 'Name of the rule', { wide: 'rname', label: 'Name of the rule' })}<div class="bt right">${btn('Cancel', 'cancelnew', '', cx.busy ? ' disabled' : '')}<button type="button" class="btn pri" data-fw="create" data-id=""${first && !cx.busy ? '' : ' disabled'}>${cx.busy ? 'Saving…' : 'Create rule'}</button></div>${errOf(ui, 'newname', '')}${
    p && !ui.find ? `<div class="hd2">${icon('pattern', 18)}${naming ? `<span id="rename">${box(ui, 'patname', id, 'Name of the pattern', { now: p.label, wide: 'pname' })}</span>` : `<b>${esc(p.label)}</b>`}${severity(rule.id, p)}${naming ? link('Done', 'renamed', '') : link('Rename', 'rename', id)}${link('Remove', 'takeout', p.pattern)}<button type="button" class="lnk wi right" data-fw="find" data-id="pattern">${icon('plus')}Add a pattern</button>${naming ? errOf(ui, 'patname', id) : ''}</div>` : ''}</section>`;
  return top + (ui.find || !p ? drawFind(fw, ui.find ? ui : { ...ui, find: { mode: 'pattern', q: '', sel: [] } }, cx, rule, true) : pattern(fw, ui, cx, p.pattern, rule));
}

/** The bar at the foot: what changed, which other rules it reaches, Discard and Save; and what became of the last save. */
export function drawBar(bar) {
  if (!bar) return '';
  const n = bar.changes.length, shown = bar.changes.slice(0, 6), said = c => c.map(p => typeof p === 'string' ? esc(p) : `<b>${esc(p.b)}</b>`).join('');
  const what = n ? `<p class="what">${shown.map(said).join(' ')}${n > shown.length ? ` And ${n - shown.length} more.` : ''}</p>${bar.busy || bar.error ? '' : `<p>${esc(bar.effect)}${bar.again ? ` ${esc(bar.again)}${bar.final ? '' : ' ' + link('Try again', 'again', 'effect')}` : ''}</p>`}` : '';
  const line = bar.error ? `<p class="bad" role="alert">${esc(bar.error)}</p>` : '', status = bar.status || (bar.behind && !bar.error) ? `<p class="fwstatus" role="status">${esc(bar.status || 'The saved patterns are not in force yet: the rules still run their old version.')}</p>` : '';
  const off = bar.busy || !bar.can ? ' disabled' : '', pri = (label, act) => `<button class="btn pri" type="button" data-fw="${act}" data-id=""${off}>${esc(label)}</button>`;
  const buttons = n ? btn('Discard', 'discard', '', bar.busy ? ' disabled' : '') + (bar.busy ? pri('Saving…', 'save') : bar.only ? btn(bar.save, 'save', '', off) + pri(bar.only, 'onlyhere') : pri(bar.save, 'save')) : bar.behind ? btn('Try again', 'rebuild') : '';
  return `<div class="bar" id="savebar"><div class="says">${what}${line}${status}</div>${buttons ? `<div class="bt">${buttons}</div>` : ''}</div>`;
}

// ---- the full definition of one action ----
function drawFull(fw, ui, cx, name) {
  const { actions, base } = fw.sections(), a = [...actions, ...base].find(x => x.name === name);
  if (!a) return '<section class="card"><p class="none">There is no action of this name.</p></section>';
  const uses = fw.uses(name), who = uses.length ? `Used in ${uses.map(r => `<a href="#${esc(r.id)}/definition">${esc(r.name)}</a>`).join(', ')}` : 'No rule asks for it by name';
  return `<section class="hd"><h1>${icon('action', 20)}${esc(a.label)}</h1><p>${esc([a.meaning, 'A change here holds for every rule that uses the action.'].filter(Boolean).join('. '))} <span class="mut">${who}.</span></p></section><section class="card fwsec"><div class="fwbody" id="action-${esc(name)}">${actionBody(a, ui, cx)}</div></section>`;
}

// ---- parts of every page ----
const h3 = (title, says) => `<h3>${esc(title)}${says ? ` <span>${esc(says)}</span>` : ''}</h3>`;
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

// ---- Not recognised: the programs and tools of the last 7 days that fit no action ----
function drawUnknown(fw, ui, cx) {
  const u = ui.unknown, card = body => `<section class="card"><div class="ps"><div class="psh"><h3>Programs your agents ran that AgentGuard does not know</h3><span class="sm mut">Last 7 days</span></div>${body}</div></section>`;
  if (!u) return card('<span class="md mut">Reading the last 7 days…</span>');
  if (u.error) return card(`<span class="md bad">The calls of the last 7 days could not be read: ${esc(u.error)}</span>`);
  const rows = u.rows.filter(r => !cx.saved.covers(r.name));      // its old calls stay in the 7 days; the next ones are recognised
  if (!rows.length) return card('<span class="md mut">None. Every program is known.</span>');
  const n = rows.length, f = few(rows, 'unknown', ui, 25), times = (x, w) => `${x.toLocaleString('en-US')} ${w}${x === 1 ? '' : 's'}`;
  const row = r => {
    const to = fw.covers(r.name), open = !to && ui.unk && ui.unk.of === r.name;
    return `<div class="ck"><span class="mono"><b>${esc(r.name)}</b></span><span class="mono mut" title="${esc(`${times(r.times, 'time')} in ${times(r.sessions, 'session')}`)}">${esc(r.ex || '')}</span>${to ? `<span class="bt"><span class="mut">${to === 'Known' ? 'Known' : `Counts as ${esc(to)}`} once saved</span>${link('Undo', 'unadd', r.name)}</span>` : open ? link('Cancel', 'unsay', '') : link('Say what it does', 'say1', r.name)}</div>${open ? drawSay(fw, ui, r) : ''}`;
  };
  return card(`<div class="unks">${f.show.map(row).join('')}</div>${f.rest ? `<div>${link(f.open ? 'Show fewer' : `Show all ${n >= UNKNOWN_MAX ? `${n} or more` : n}`, 'more', 'unknown')}</div>` : ''}`);
}
// what an unknown program does: its name, as far as it says so, and the action it is added to
function drawSay(fw, ui, r) {
  const u = ui.unk, acts = [...(u.act ? [] : [['', 'Choose what it does']]), ...fw.actions().filter(a => !BASE.includes(a.name) && a.shipped).map(a => [a.name, a.label]), [KNOWN, 'Harmless']], at = fw.actions().find(a => a.name === u.act), used = at ? fw.uses(u.act).map(x => x.name) : [];
  const name = r.tool || u.act === KNOWN ? `<b class="mono">${esc(r.name)}</b>` : u.edit ? box(ui, 'unkname', r.name, 'The first words of the command', { now: u.name, enter: 'unkok', wide: 'mono', label: 'The command' }) + btn('OK', 'unkok', r.name) : `<button class="fwtext mono" type="button" data-fw="unkedit" data-id="${esc(r.name)}" title="Change the name"><b>${esc(u.name)}</b></button>`;
  const says = u.act === KNOWN ? 'It leaves this list, and stays a plain call.' : !at ? '' : used.length ? `Used in ${names(used)}.` : 'No rule uses it yet.';
  return `<div class="unk" id="say"><div class="bt">${name}<span>is</span>${select('unkact', r.name, acts, u.act, 'What it does')}<button type="button" class="btn pri" data-fw="unkadd" data-id="${esc(r.name)}"${u.act ? '' : ' disabled'}>${u.act === KNOWN ? 'Add to Known' : at ? `Add to ${esc(at.label)}` : 'Add'}</button><span class="mut">${esc(says)}</span></div>${errOf(ui, 'unkname', r.name)}
    ${u.act === KNOWN ? '' : `<div class="bt"><span>Or use it in one rule only:</span>${link('Make a rule for it', 'unkrule', r.name)}</div>`}</div>`;
}
function actionBody(a, ui, cx) {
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
  return (!a.shipped ? mine(a, ui) : '') +
    (call ? h3('Known', 'Harmless tools and programs. A segment with only these counts as recognised') + plain('Names', 'Tools and programs', a.known, k + '|known', ui) + lay('', '', `<div class="fwadder">${box(ui, 'known', 'call', 'A program or a tool', { enter: 'addknown', wide: 'fwwide' })}${btn('Add', 'addknown', 'call')}</div>${errOf(ui, 'known', 'call')}`) + own : '') +
    (recognised ? h3('Recognised by', fixed ? `What makes it ${an} ${name}` : `Any one of these makes the segment ${an} ${name}`) + recognised : '') +
    (a.name === 'install' ? drawBlocks(a, ui) : '') + groups + (call ? '' : own) + (a.name === 'install' ? '' : drawBlocks(a, ui)) +
    (a.off.length ? h3('Switched off', 'Stored, and not in use') + lay('', '', `<div class="fwline">${few(a.off, k + '|off', ui).show.map((v, i) => `<span class="fwval fwoff" data-n="${v.rows.length}"><code>${esc(cut(v.text, `${k}|off#${i}`, ui).text)}</code>${cut(v.text, `${k}|off#${i}`, ui).long ? link('all of it', 'more', `${k}|off#${i}`) : ''}${link('Put back', 'onval', ids(v.rows))}</span>`).join('')}${few(a.off, k + '|off', ui).rest ? link(few(a.off, k + '|off', ui).open ? 'Show fewer' : `and ${few(a.off, k + '|off', ui).rest} more`, 'more', k + '|off') : ''}</div>`) : '');
}
// the name and meaning of an action of this workspace
const mine = (a, ui) => lay('Name', `${a.name} in a pattern`, `<div class="fwline">${box(ui, 'label', a.name, a.label, { now: a.named ? a.label : '', wide: 'fwmid', label: 'A name' })}${btn('Remove this action', 'dropaction', a.name)}</div>${errOf(ui, 'label', a.name)}`) + lay('Meaning', '', `<div class="fwline">${box(ui, 'meaning', a.name, 'What it means', { now: a.meaning, wide: 'fwwide' })}</div>`);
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

