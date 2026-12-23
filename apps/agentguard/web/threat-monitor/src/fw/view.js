// The Settings pages of the rule framework (timeplus-io/apps#217): Actions, Patterns, Rules, one per step of the
// pipeline. Pure: the framework's settings and the page's state in, HTML out; what a row says and how rows are grouped
// is model.js. Read only in this version: the layout is that of step 6 of #217, whose controls (switches, remove
// buttons, severity lists, New, Save) come later. Their places are kept: the first column of a pattern, the last of a table.
import { esc } from '../evidence.js';
import { few, cut, pieces, oneLine, UNKNOWN_MAX } from './model.js';

export const PAGES = [['actions', 'Actions'], ['patterns', 'Patterns'], ['rules', 'Rules']];
const LEADS = {
  actions: 'What happened in a session, one row per action: a segment of a tool call, a result or a message. Each action carries facts.',
  patterns: 'A pattern is a small state machine over the actions of one session, written as one sentence.',
  rules: 'A rule is a set of patterns. Each pattern has its own severity in the rule.',
};
export const READ_ONLY = 'These settings are read only in this version of AgentGuard. Editing them comes in a later version.';
export const ONE_FINDING = 'An event gets one finding per rule, at the highest severity among the patterns that match. A pattern can be in more than one rule.';
const SEV = { critical: 'Critical', warning: 'Warning', info: 'Info' };
const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;
const link = (label, act, id, more = '') => `<button class="link" type="button" data-fw="${act}" data-id="${esc(id)}"${more}>${esc(label)}</button>`;

/** The heading of a page. */
export function head(page) {
  const name = (PAGES.find(p => p[0] === page) || PAGES[0])[1];
  return `<div class="between"><div><h1>${esc(name)}</h1><p class="lead">${esc(LEADS[page] || LEADS.actions)}</p></div></div>`;
}

/** A page; `only` draws the Rules page for that one rule, without the tabs of the others (a rule's Settings tab). */
export function draw(page, fw, ui, only = '') {
  ui = { open: {}, more: {}, ...ui };
  if (!fw) return `<section class="card"><p class="empty">${ui.error ? esc(ui.error) : 'Reading the settings…'}</p></section>`;
  const body = page === 'patterns' ? drawPatterns(fw, ui) : page === 'rules' ? drawRules(fw, ui, only) : drawActions(fw, ui);
  return `<p class="mut fwro" role="note">${esc(READ_ONLY)}</p>${body}`;
}

// ---- parts of every page ----
const section = (title, says, body) => `<section class="card fwsec"><div class="fwsech"><h2>${esc(title)}</h2><p>${esc(says)}</p></div>${body}</section>`;
const h3 = (title, says) => `<h3>${esc(title)}${says ? ` <span>${esc(says)}</span>` : ''}</h3>`;
// a line that opens; `cells` are the columns between its name and the arrow
const row = (id, open, cells, body, cls = '') => `<div class="fwitem${open ? ' open' : ''}"><button class="fwrow ${cls}" type="button" data-fw="open" data-id="${esc(id)}" aria-expanded="${open}">${cells}<span class="fwchev" aria-hidden="true"></span></button>${open ? `<div class="fwbody">${body()}</div>` : ''}</div>`;
const code = text => pieces(text).map(([t, key]) => key ? `<b class="fwkey">${esc(t)}</b>` : esc(t)).join('');
// a value: data-n is how many stored rows it stands for (one per condition), so that a test can count them
const value = (v, id, ui) => {
  const c = cut(v.text, id, ui);
  return `<span class="fwval" data-n="${v.rows.length}"><code>${esc(c.text)}</code>${c.long ? link(c.open ? 'Show less' : `all ${c.length.toLocaleString('en-US')} characters`, 'more', id) : ''}</span>`;
};
function values(all, id, ui, n) {
  const f = few(all, id, ui, n);
  return f.show.map((v, i) => value(v, `${id}#${i}`, ui)).join('') + (f.rest ? link(f.open ? 'Show fewer' : `and ${f.rest} more`, 'more', id) : '');
}
const lay = (title, says, body) => `<div class="fwlay"><div class="fwlab"><b>${esc(title)}</b>${says ? `<span>${esc(says)}</span>` : ''}</div><div class="fwlines">${body}</div></div>`;
const conds = (word, all, join) => all.length ? `<span class="fwwhen">${word} ${all.map(c => `<code class="fwcond">${esc(c)}</code>`).join(join)}</span>` : '';
const drawList = (l, ui) => lay(l.title, l.says, l.lines.map((x, i) => `<div class="fwline">${values(x.values, `${l.id}|${i}`, ui)}${conds('only when', x.when, ' or ')}${conds('sets', x.sets, ' ')}</div>`).join(''));
const plain = (title, says, all, id, ui) => all.length ? lay(title, says, `<div class="fwline">${values(all, id, ui)}</div>`) : '';

// ---- Actions ----
function drawActions(fw, ui) {
  const { actions, base } = fw.sections(), item = a => row('action:' + a.name, !!ui.open['action:' + a.name],
    `<b>${esc(a.label)}</b><span class="fwmean">${esc(a.meaning)}</span><span class="fwgroups">${a.groups.map(g => `<span class="fwgroup">${esc(g.text)}</span>`).join('')}</span><span class="fwcount">${esc(a.count)}</span>`, () => actionBody(a, ui), 'fwact');
  return drawUnknown(ui) +
    section('Actions', 'A tool call is split into segments, one per command. Each segment is the action that fits it.', actions.map(item).join('')) +
    section('Base actions', 'What a segment, a result or a message is when nothing more specific fits.', base.map(item).join(''));
}
// the programs and tools of the last 7 days that fit no action, and the list of them
function drawUnknown(ui) {
  const u = ui.unknown, line = body => `<section class="card fwunknown"><div class="fwnrec"><b>Not recognised</b>${body}</div>`;
  if (!u) return line('<span class="mut">Reading the last 7 days…</span>') + '</section>';
  if (u.error) return line(`<span>The calls of the last 7 days could not be read: ${esc(u.error)}</span>`) + '</section>';
  if (!u.rows.length) return line('<span>Every program and tool of the last 7 days fits an action, or is Known.</span>') + '</section>';
  const n = u.rows.length, open = !!ui.open.unknown, f = few(u.rows, 'unknown', ui, 25), top = u.rows.slice(0, 5);
  const list = !open ? '' : `<table class="fwtab fwseen"><thead><tr><th>Program or tool</th><th>Times</th><th>Sessions</th></tr></thead><tbody>${f.show.map(r => `<tr><td><code>${esc(r.name)}</code></td><td data-h="Times">${r.times.toLocaleString('en-US')}</td><td data-h="Sessions">${r.sessions.toLocaleString('en-US')}</td></tr>`).join('')}</tbody></table>${f.rest ? `<div>${link(f.open ? 'Show fewer' : `and ${f.rest} more`, 'more', 'unknown')}</div>` : ''}`;
  return line(`<span>${n >= UNKNOWN_MAX ? `${n} or more programs and tools` : n === 1 ? '1 program or tool' : `${n} programs and tools`} in the last 7 days fit${n === 1 ? 's' : ''} no action:</span>
    <span class="fwtop">${top.map(r => `<code class="fwcond">${esc(r.name)}</code>`).join('')}${n > top.length ? `<span class="mut">and ${n - top.length} more</span>` : ''}</span>${link(open ? 'Close' : 'Review', 'open', 'unknown', ` aria-expanded="${open}"`)}`) + list + '</section>';
}
function actionBody(a, ui) {
  const k = 'action:' + a.name, name = a.label, an = /^[aeiou]/i.test(name) ? 'an' : 'a', call = a.name === 'call';
  const facts = factTable(a, ui), recognised = a.recognised.map(l => drawList(l, ui)).join('') +
    plain('Not when', 'A fact that cancels it', a.not, k + '|not', ui) + plain('Target', 'What it is aimed at', a.target, k + '|target', ui);
  const own = call ? h3('Shared facts', 'Set on any segment, so every action can carry them') + (facts || '<p class="fwnone">None.</p>')
    : h3('Facts', `Set only on ${an} ${name}`) + facts + (a.setFacts.length ? `<p class="fwnone">Set by AgentGuard itself: ${esc(a.setFacts.join(', '))}.</p>` : facts ? '' : `<p class="fwnone">None of its own. ${an === 'an' ? 'An' : 'A'} ${esc(name)} carries the shared facts, such as host and data.</p>`);
  return (call ? h3('Known', 'Harmless tools and programs. A segment with only these counts as recognised') + (plain('Names', 'Tools and programs', a.known, k + '|known', ui) || '<p class="fwnone">None.</p>') + own : '') +
    (recognised ? h3('Recognised by', a.base ? `What makes it ${an} ${name}` : `Any one of these makes the segment ${an} ${name}`) + recognised : '') +
    (a.name === 'install' ? drawBlocks(a, ui) : '') +
    (a.groups.length ? h3('Groups', 'Names a pattern can use in place of the action') + plain('', '', a.groups, k + '|groups', ui) : '') +
    (call ? '' : own) + (a.name === 'install' ? '' : drawBlocks(a, ui)) +
    (a.off.length ? h3('Switched off', 'Stored, and not in use') + plain('', '', a.off, k + '|off', ui) : '');
}
const drawBlocks = (a, ui) => a.blocks.map(b => h3(b.title, b.says) + b.lists.map(l => drawList(l, ui)).join('')).join('');
const factTable = (a, ui) => !a.facts.length ? '' : `<table class="fwtab fwfacts"><thead><tr><th>Fact</th><th>Looks at</th><th>Test</th><th>Value</th><th>The fact takes</th><td></td></tr></thead><tbody>${a.facts.map(f =>
  `<tr><td><code>${esc(f.fact)}</code></td><td data-h="Looks at">${esc(f.looks)}</td><td data-h="Test">${esc(f.test)}</td><td data-h="Value"><div class="fwline">${f.values.length === 1 && !f.values[0].text ? `<span data-n="${f.values[0].rows.length}"></span>` : values(f.values, f.id, ui, 4)}</div></td><td data-h="The fact takes">${esc(f.takes)}</td><td></td></tr>`).join('')}</tbody></table>`;

// ---- Patterns ----
const SYNTAX = `PATTERN name:
  action [WHERE condition [AND condition ...]]
  [THEN [WITHIN time] action [AS label] [WHERE condition ...] [OR action ...]] ...`;
const LEGEND = [['THEN', 'keyword, in capitals'], ['risky', 'action or group, from Actions'], ['secret = yes', 'a fact and its value'], ['page.host', 'a fact of an earlier action'], ['10m', 'a time, at most 30m']];
const off = '<span class="tag">Off</span>';
function drawPatterns(fw, ui) {
  const list = fw.patternRows(), names = fw.defineRows();
  const item = p => row('pattern:' + p.pattern, !!ui.open['pattern:' + p.pattern],
    `<span class="fwswitch">${p.enabled ? '' : off}</span><code class="fwname">${esc(p.pattern)}</code><code class="fwone" title="${esc(p.line)}">${code(p.line)}</code><span class="fwcount">${esc(p.rules.length ? p.rules.map(r => r.name).join(', ') : 'In no rule')}</span>`,
    () => `<pre class="fwsentence">${code(p.text)}</pre><div class="fwused"><span>Used in</span>${p.rules.length ? p.rules.map(r => `<a class="fwcond" href="#settings/rules/${esc(r.id)}">${esc(`${r.name} · ${SEV[r.severity] || r.severity}`)}</a>`).join('') : '<span>no rule, so it makes no finding</span>'}${p.label !== p.pattern ? `<span>A finding calls it “${esc(p.label)}”.</span>` : ''}</div>`, 'fwpat');
  const define = d => row('define:' + d.name, !!ui.open['define:' + d.name],
    `<span class="fwswitch">${d.enabled ? '' : off}</span><code class="fwname">${esc(d.name)}</code><code class="fwone" title="${esc(d.line)}">${code(d.line)}</code><span class="fwcount">Used by ${plural(d.usedBy, 'pattern')}</span>`, () => `<pre class="fwsentence">${code(d.text)}</pre>`, 'fwpat');
  return `<section class="card fwsyntax"><h2>How a pattern is written</h2><pre>${code(SYNTAX)}</pre><div class="fwlegend">${LEGEND.map(([t, says]) => `<span><code>${esc(t)}</code> ${esc(says)}</span>`).join('')}</div></section>` +
    section('Patterns', `${plural(list.length, 'pattern')}. Open one to see its full text and the rules that use it.`, list.map(item).join('') || '<p class="empty">No pattern.</p>') +
    (names.length ? section('Names', 'A name for an action with conditions, written with DEFINE. Patterns use it like an action.', names.map(define).join('')) : '');
}

// ---- Rules ----
function drawRules(fw, ui, only = '') {
  const rules = fw.ruleList(), tab = rules.find(r => r.id === (only || ui.tab)) || (only ? null : rules[0]);
  if (!tab) return '<section class="card"><p class="empty">No rule.</p></section>';
  const tabs = only ? '' : `<div class="tabs" role="tablist">${rules.map(r => `<button role="tab" type="button" class="tab${r.id === tab.id ? ' on' : ''}" aria-selected="${r.id === tab.id}" data-fw="tab" data-id="${esc(r.id)}">${esc(r.name)} <span class="mut">${r.patterns.length}</span></button>`).join('')}</div>`;
  const text = Object.fromEntries(fw.patternList().map(p => [p.pattern, oneLine(p.text)])), rank = { critical: 0, warning: 1, info: 2 };
  const rows = [...tab.patterns].sort((a, b) => rank[a.severity] - rank[b.severity] || a.pattern.localeCompare(b.pattern)).map(p =>
    `<tr><td><code class="fwname">${esc(p.pattern)}</code></td><td data-h="Sentence"><code>${code(text[p.pattern] || '')}</code></td><td data-h="Severity"><span class="badge ${esc(p.severity)}">${esc(SEV[p.severity] || p.severity)}</span></td><td></td></tr>`).join('');
  // a rule's own screen shows its description above its tabs; here it is plain text on the card
  const about = only || !tab.description ? '' : `<p class="fwabout">${esc(tab.description)}</p>`;
  return `${tabs}<section class="card">${about}
    <table class="fwtab fwrule"><thead><tr><th>Pattern</th><th>Sentence</th><th>Severity</th><td></td></tr></thead><tbody>${rows || '<tr><td colspan="4" class="empty">No pattern.</td></tr>'}</tbody></table><p class="mut">${esc(ONE_FINDING)}</p></section>`;
}
