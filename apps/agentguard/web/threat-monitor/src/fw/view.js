// The Settings pages of the rule framework (timeplus-io/apps#198, step 4): Test, Actions, Patterns, Rules,
// one per step of the pipeline, each a list of rows. Pure: the framework's settings and the page's state
// in, HTML out. Every control carries data-fw (what it does) and the ids it needs; controller.js acts.
// Facts have no page of their own: they are set with the action they belong to (on Actions). How a call is
// read is set there too (#212): the argument names and MCP names on Call, the programs that run code on Run.
import { esc } from '../evidence.js';
import { ACTION_LISTS, CALL_LISTS, RUN_KINDS, FACT_FORMS, LINKS, SEVERITIES } from './model.js';
import { why } from './match.js';

export const PAGES = [['test', 'Test'], ['actions', 'Actions'], ['patterns', 'Patterns'], ['rules', 'Rules']];
const LEADS = {
  test: 'See how calls are read, step by step, with the settings as they are now.',
  actions: 'What one call or message did, and the facts known about it. Patterns and rules are built from these.',
  patterns: 'One action, then another, in one session. A single action needs no pattern.',
  rules: 'A rule is its rows. Each row that fits a call makes a finding.',
};
const SEV = { critical: 'Critical', warning: 'Warning', info: 'Info', off: 'Off' };
const minutes = s => Math.round(Number(s) / 60);
const attr = (k, v) => v === undefined ? '' : ` data-${k}="${esc(v)}"`;
const btn = (label, act, ids = {}, cls = 'btn sm') => `<button class="${cls}" type="button" data-fw="${act}"${Object.entries(ids).map(([k, v]) => attr(k, v)).join('')}>${esc(label)}</button>`;
const err = (ui, id) => ui.errors && ui.errors[id] ? `<p class="bad" role="alert">${esc(ui.errors[id])}</p>` : '';
const chip = (text, rm) => `<span class="chip"><code>${esc(text)}</code>${rm ? `<button type="button" aria-label="Remove ${esc(text)}" ${rm}>×</button>` : ''}</span>`;
const pill = text => `<span class="tag">${esc(text)}</span>`;
const select = (id, options, value = '', label = '') => `<select data-fwin="${esc(id)}" aria-label="${esc(label || id)}">${options.map(([v, l]) => `<option value="${esc(v)}"${v === value ? ' selected' : ''}>${esc(l)}</option>`).join('')}</select>`;
// what the viewer typed is kept in the page's state (ui.values) and drawn again on every render
let V = {};
const input = (id, value = '', ph = '', label = '', type = 'text') => `<input type="${type}" data-fwin="${esc(id)}" value="${esc(V[id] ?? value)}" placeholder="${esc(ph)}" aria-label="${esc(label || ph || id)}" autocomplete="off" spellcheck="false">`;

/** The heading of a page, and the button that starts a new item. */
export function head(page) {
  const name = (PAGES.find(p => p[0] === page) || PAGES[0])[1];
  const add = { actions: ['New action', 'new-action'], patterns: ['New pattern', 'new-pattern'], rules: ['New rule', 'new-rule'] }[page];
  return `<div class="between"><div><h1>${esc(name)}</h1><p class="lead">${esc(LEADS[page])}</p></div>${add ? btn(add[0], add[1], {}, 'btn') : ''}</div>`;
}

/** The bar with what is not saved yet. */
export function saveBar(fw, ui) {
  if (!fw) return '';
  const list = fw.summary(), says = ui.note ? esc(ui.note) : list.length ? `<b>${list.length} ${list.length === 1 ? 'change' : 'changes'}:</b> ${esc(list.slice(0, 4).join('; '))}${list.length > 4 ? ` and ${list.length - 4} more` : ''}.` : 'No changes.';
  return `<div class="savebar"><span>${says}</span><span class="row gap">${btn('Discard', 'discard', {}, 'btn')}<button class="btn pri" type="button" data-fw="save" ${fw.dirty && !ui.saving ? '' : 'disabled'}>${ui.saving ? 'Saving…' : 'Save'}</button></span></div>`;
}

/** A page; `only` draws the Rules page for that one rule, without the tabs of the others (a rule's Settings tab). */
export function draw(page, fw, ui, only = '') {
  V = ui.values || {};
  if (!fw) return `<section class="card"><p class="empty">${ui.error ? esc(ui.error) : 'Reading the settings…'}</p></section>`;
  const body = page === 'actions' ? drawActions(fw, ui) : page === 'patterns' ? drawPatterns(fw, ui) : page === 'rules' ? drawRules(fw, ui, only) : drawTest(fw, ui);
  return body + (page === 'test' ? '' : saveBar(fw, ui));
}

// ---- Test ----
const VERBS = { fetch: 'fetched', run: 'ran', install: 'installed', send: 'sent', post: 'posted to', push: 'pushed', read_secrets: 'read secrets in',
  change_startup: 'changed startup file', weaken_guard: 'weakened guard', escalate: 'raised privileges with', destroy: 'destroyed', call: 'called', message: 'wrote' };
// the facts worth showing: not empty, not the target (shown already), not "none"
const shown = f => Object.entries(f || {}).filter(([k, v]) => k !== 'target' && k !== 'phase' && v.length && !(v.length === 1 && v[0] === 'none'));
const factPills = f => shown(f).map(([k, v]) => pill(`${k} = ${v.join(', ')}`)).join(' ');
function drawTest(fw, ui) {
  const t = ui.test || {}, labels = Object.fromEntries(fw.actions().map(a => [a.name, a.label]));
  const form = `<section class="card"><h2>Calls</h2><p class="mut">One per line, in order, as one session: a shell command, or <code>Tool {"input": …}</code>. Calls only: with no prompt and no content read, a row that needs a target named by content or by you does not fit here; a real session shows it.</p>
    <textarea data-fwin="test-calls" rows="${Math.max(4, String(V['test-calls'] ?? '').split('\n').length + 1)}" spellcheck="false" aria-label="Calls" style="width:100%;box-sizing:border-box;font-family:var(--mono);font-size:12px;resize:vertical;overflow:hidden">${esc(V['test-calls'] ?? t.text ?? '')}</textarea>
    <div class="row gap" style="margin-top:8px"><label class="mut">Seconds apart ${input('test-gap', 65, '', 'Seconds apart', 'number')}</label>${btn(t.loading ? 'Checking…' : 'Check', 'test', {}, 'btn pri')}</div>${err(ui, 'test')}</section>`;
  if (!t.result) return form;
  const r = t.result;
  const steps = `<section class="card"><h2><span class="num">1</span> Actions</h2><table class="steps fwsteps fwcalls"><thead><tr><th>Call</th><th>Command</th><th>Action</th><th>Facts</th></tr></thead><tbody>
    ${r.calls.map((c, i) => {
      const n = i + 1, inv = r.rows.filter(x => x.call === n && x.phase === 'invoke'), done = r.rows.filter(x => x.call === n && x.phase === 'complete');
      // an action of the completed call that it did not have when it started (a result read as outside content, say)
      const mine = [...inv, ...done.filter(x => !inv.some(y => y.action === x.action && y.segment === x.segment))].filter(x => x.action !== 'call');
      const call = inv.find(x => x.action === 'call') || {}, end = done.find(x => x.action === 'call') || {};
      const ev = factPills({ ...(end.facts || {}), ...(call.facts || {}) });
      return `<tr><td>${n}</td><td><code>${esc(c.text)}</code></td><td>${mine.length ? mine.map(x => `<span class="badge">${esc(labels[x.action] || x.action)}${x.phase === 'complete' ? ' (result)' : ''}</span>`).join(' ') : '<span class="mut">Call only</span>'}</td>
        <td>${mine.map(x => `<div><b>${esc(labels[x.action] || x.action)}</b> ${x.target ? pill('target = ' + x.target) : ''} ${factPills(x.ownFacts)}</div>`).join('')}${ev ? `<div><span class="mut">Call</span> ${ev}</div>` : ''}</td></tr>`; }).join('')}</tbody></table></section>`;
  const pats = `<section class="card"><h2><span class="num">2</span> Patterns</h2>${r.matches.length ? `<table class="steps fwsteps fwpats"><thead><tr><th>Pattern</th><th>Why</th></tr></thead><tbody>${r.matches.map(m => `<tr><td><span class="badge">${esc(m.label)}</span></td><td>${esc(why(m, VERBS))}</td></tr>`).join('')}</tbody></table>` : '<p class="empty">No pattern matched.</p>'}</section>`;
  const rules = `<section class="card"><h2><span class="num">3</span> Rules</h2><table class="steps fwsteps fwfinds"><thead><tr><th>Rule</th><th>Finding</th><th>Row</th></tr></thead><tbody>
    ${fw.ruleList().filter(x => x.enabled).map(x => { const mine = r.findings.filter(f => f.rule === x.id);
      return mine.length ? mine.map((f, i) => `<tr><td>${i ? '' : esc(x.name)}</td><td><span class="badge ${esc(f.severity)}">${esc(SEV[f.severity])}</span></td><td>${esc(f.label)} <span class="mut">· call ${f.first ? f.first + ' then ' : ''}${f.call}</span></td></tr>`).join('')
        : `<tr><td>${esc(x.name)}</td><td class="mut">None</td><td></td></tr>`; }).join('')}</tbody></table></section>`;
  return form + steps + pats + rules;
}

// ---- Actions ----
function drawActions(fw, ui) {
  const open = ui.open || '';
  const acts = fw.actions(), last = a => ['call', 'message'].includes(a.name) ? 1 : 0;
  const list = acts.sort((a, b) => last(a) - last(b) || a.label.localeCompare(b.label)).map(a => {
    const names = Object.values(a.lists).reduce((n, l) => n + l.length, 0), facts = fw.factsOf(a.name);
    const sum = [names ? `${names} ${names === 1 ? 'name' : 'names'}` : '', facts.length ? `${facts.length} ${facts.length === 1 ? 'fact' : 'facts'}` : ''].filter(Boolean).join(' · ');
    const isOpen = open === 'action:' + a.name;
    return `<div class="part${isOpen ? ' hit' : ''}"><button class="fwhead" type="button" data-fw="open" data-id="action:${esc(a.name)}" aria-expanded="${isOpen}">
      <span><b>${esc(a.label)}</b><br><span class="mut">${esc(a.meaning)}</span></span><span class="mut">${esc(sum)} ${isOpen ? '▾' : '▸'}</span></button>${isOpen ? actionBody(fw, ui, a) : ''}</div>`;
  }).join('');
  return `<section class="card settings2">${list}</section>${ui.form === 'new-action' ? newAction(ui) : ''}`;
}
// a long list shows its first 12 values until the viewer asks for all of them
const FEW = 12;
const few = (vals, id, ui) => ui.more && ui.more[id] ? vals : vals.slice(0, FEW);
const more = (vals, id, ui) => vals.length <= FEW ? '' : btn(ui.more && ui.more[id] ? 'Show fewer' : `and ${vals.length - FEW} more`, 'more', { id }, 'link');
// One list of an action: its values as chips, and a box to add one. `kind`: '' (none), 'text' or the options of a select.
function valueList(ui, k, form, title, says, vals, { ph, kind = 'text', note = '' } = {}) {
  const id = `${k}|${form}`;
  const kindBox = kind === 'text' ? input(`kind|${id}`, '', 'kind (optional)', 'Kind') : kind ? select(`kind|${id}`, kind, V[`kind|${id}`] || kind[0][0], 'Kind') : '';
  return `<div class="vlist"><div class="lhead"><b>${esc(title)}</b> <span class="mut">${esc(says)}</span></div>${note ? `<p class="mut">${esc(note)}</p>` : ''}
      <div class="row gap" style="flex-wrap:wrap">${few(vals, id, ui).map(r => chip(r.value + (r.value_text ? ` → ${r.value_text}` : ''), `data-fw="rm-value" data-key="${esc(k)}" data-value="${esc(r.value)}" data-form="${form}"`)).join('') || '<span class="mut">None</span>'}${more(vals, id, ui)}</div>
      <div class="add">${input(`add|${id}`, '', ph ?? title.replace(/s$/, '').toLowerCase(), 'Add to ' + title)}${kindBox}${btn('Add', 'add-value', { key: k, form })}</div>${err(ui, id)}</div>`;
}
function actionBody(fw, ui, a) {
  const k = 'action:' + a.name, neutral = a.name === 'call' || a.name === 'message';
  // Call: nothing recognises it, and its lists say how every call is read
  const lists = a.name === 'call' ? `<p class="mut">Every tool call is a Call: nothing recognises it.</p>
    <h3>How a call is read <span class="mut">Which argument holds what. A tool nobody knows is read the same way, so a name added here makes it readable for every action</span></h3>` +
      CALL_LISTS.map(([form, title, says, ph]) => valueList(ui, k, form, title, says, a.lists[form] || [], { ph, kind: '' })).join('')
    : neutral ? '<p class="mut">Every prompt or reply is a Message: nothing recognises it.</p>'
    : `<h3>Recognised by <span class="mut">Any one of these makes the call ${esc(a.label)}</span></h3>` + ACTION_LISTS.map(([form, title, says]) => {
    const vals = a.lists[form] || [];
    if (!vals.length && ['mcp', 'variable'].includes(form)) return '';
    // the programs of Run are also the programs whose inline code is read: each is a shell or an interpreter
    return a.name === 'run' && form === 'program' ? valueList(ui, k, form, title, says, vals, { kind: RUN_KINDS, note: 'The code handed to one of these (-c, a heredoc) is read too: as a command line for a shell, as code for an interpreter.' })
      : valueList(ui, k, form, title, says, vals);
  }).join('');
  const facts = fw.factsOf(a.name).map(f => factBody(f, ui)).join('');
  return `<div class="fwbody">${lists}<h3>Facts <span class="mut">${neutral && a.name === 'call' ? 'Set on every call, so every action above has them' : `Set when a call is ${esc(a.label)}`}</span></h3>
    ${facts || '<p class="mut">No fact of its own.</p>'}
    ${ui.form === 'new-fact|' + a.name ? newFact(ui, a.name) : btn('Add a fact', 'new-fact', { action: a.name }, 'btn')}</div>`;
}
function factBody(f, ui) {
  const k = 'fact:' + f.name, isOpen = ui.openFact === f.name, by = new Map();
  for (const r of f.values) { const g = r.form === 'secret' ? r.value_text.split('/')[1] || 'secret' : r.value_text || r.form; (by.get(g) || by.set(g, []).get(g)).push(r); }
  const sum = f.values.length ? `${f.values.length} ${f.values.length === 1 ? 'value' : 'values'}` : 'Read from the call';
  const body = isOpen ? `<div class="klists">${[...by.entries()].map(([g, rows]) => `<div class="vlist"><div class="lhead"><b>${esc(g)}</b></div>
      <div class="row gap" style="flex-wrap:wrap">${few(rows, `${k}|${g}`, ui).map(r => chip(`${r.value}${r.form === 'host' || r.form === 'package' ? '' : ' · ' + r.form}`, `data-fw="rm-value" data-key="${esc(k)}" data-value="${esc(r.value)}" data-form="${esc(r.form)}"`)).join('')}${more(rows, `${k}|${g}`, ui)}</div></div>`).join('')}
    <div class="add">${select(`fform|${k}`, FACT_FORMS, ui.values && ui.values[`fform|${k}`] || 'host', 'How the value is written')}${input(`fadd|${k}`, '', 'value', 'Value')}${input(`ftext|${k}`, '', `${f.label} is…`, 'Fact value')}${btn('Add', 'add-fact-value', { key: k })}</div>${err(ui, k)}</div>` : '';
  return `<div class="kind"><button class="fwhead" type="button" data-fw="open-fact" data-id="${esc(f.name)}" aria-expanded="${isOpen}"><span><b>${esc(f.label)}</b><br><span class="mut">${esc(f.meaning)}</span></span><span class="mut">${esc(sum)}</span></button>${body}</div>`;
}
function newAction(ui) {
  return `<section class="card"><h2>New action</h2><dl class="kv2"><dt>Name</dt><dd>${input('na-label', '', 'Deploy', 'Name')}</dd><dt>Meaning</dt><dd>${input('na-meaning', '', 'Changes a running system', 'Meaning')}</dd></dl>
    <p class="mut">It is stored as a name in lower case (deploy). Add what recognises it once it is in the list.</p><div class="row gap">${btn('Add the action', 'add-action', {}, 'btn pri')}${btn('Cancel', 'cancel', {}, 'btn')}</div>${err(ui, 'new-action')}</section>`;
}
function newFact(ui, action) {
  return `<div class="tbox"><b>New fact</b><dl class="kv2"><dt>Name</dt><dd>${input('nf-label', '', 'Environment', 'Fact name')}</dd><dt>Meaning</dt><dd>${input('nf-meaning', '', 'Where the target runs', 'Fact meaning')}</dd></dl>
    <p class="mut">Then give it values: each a host, path, pattern… and the value the fact takes when it fits. The first value that fits is used.</p>
    <div class="row gap">${btn('Add the fact', 'add-fact', { action })}${btn('Cancel', 'cancel')}</div>${err(ui, 'new-fact')}</div>`;
}

// ---- Patterns ----
function drawPatterns(fw, ui) {
  const labels = Object.fromEntries(fw.actions().map(a => [a.name, a.label])), L = a => labels[a] || a;
  const linkWords = Object.fromEntries(LINKS);
  const list = fw.patternList().map(p => {
    const isOpen = ui.open === 'pattern:' + p.pattern, then = p.enabled ? p.then : p.off;
    const where = Object.entries(p.firstWhere).filter(([f]) => f !== 'phase').map(([f, v]) => pill(`${f} = ${v}`)).join(' ');
    const graph = `<div class="fwgraph"><span class="badge">${esc(L(p.first))}</span>${where}<span class="mut">— within ${minutes(p.window)} min${p.link ? ', ' + esc(linkWords[p.link].toLowerCase()) : ''} →</span>${then.slice(0, 2).map(b => `<span class="badge">${esc(L(b))}</span>`).join('')}${then.length > 2 ? `<span class="mut">and ${then.length - 2} more</span>` : ''}</div>`;
    return `<div class="part${isOpen ? ' hit' : ''}"><div class="between"><label class="row gap"><input type="checkbox" data-fw="switch-pattern" data-id="${esc(p.pattern)}" ${p.enabled ? 'checked' : ''} aria-label="${esc(p.label)} on"><b>${esc(p.label)}</b></label>
      ${btn(isOpen ? 'Close' : 'Edit', 'open', { id: 'pattern:' + p.pattern }, 'link')}</div>${graph}${isOpen && p.enabled ? patternBody(fw, ui, p, L) : ''}</div>`;
  }).join('');
  return `<section class="card settings2">${list}</section>${ui.form === 'new-pattern' ? newPattern(fw, ui) : ''}`;
}
function patternBody(fw, ui, p, L) {
  const id = p.pattern, acts = fw.actions().filter(a => !['call', 'message'].includes(a.name)), facts = fw.facts();
  const where = Object.entries(p.firstWhere).map(([f, v]) => chip(`${f} = ${v}`, `data-fw="rm-where" data-id="${esc(id)}" data-fact="${esc(f)}"`)).join('');
  return `<div class="fwbody"><dl class="kv2">
    <dt>First</dt><dd><div class="row gap" style="flex-wrap:wrap">${select(`pfirst|${id}`, acts.map(a => [a.name, a.label]), p.first, 'First action')} <span class="mut">where</span> ${where || '<span class="mut">any</span>'}</div>
      <div class="add">${select(`pwf|${id}`, facts.map(f => [f.name, f.label]), '', 'Fact')}${input(`pwv|${id}`, '', 'value', 'Fact value')}${btn('Add a fact', 'add-where', { id })}</div></dd>
    <dt>Then</dt><dd><div class="row gap" style="flex-wrap:wrap">${p.then.map(b => chip(L(b), `data-fw="rm-then" data-id="${esc(id)}" data-action="${esc(b)}"`)).join('')}</div>
      <div class="add">${select(`pthen|${id}`, acts.filter(a => !p.then.includes(a.name)).map(a => [a.name, a.label]), '', 'Action')}${btn('Add an action', 'add-then', { id })}</div></dd>
    <dt>Within</dt><dd class="row gap">${input(`pwin|${id}`, minutes(p.window), '', 'Minutes', 'number')} minutes <span class="mut">At most 30</span></dd>
    <dt>Link</dt><dd class="segs">${LINKS.map(([v, l]) => `<button type="button" class="btn sm${p.link === v ? ' pri' : ''}" data-fw="set-link" data-id="${esc(id)}" data-link="${v}" aria-pressed="${p.link === v}">${esc(l)}</button>`).join('')}</dd>
  </dl>${err(ui, 'pattern:' + id)}</div>`;
}
function newPattern(fw, ui) {
  const acts = fw.actions().filter(a => !['call', 'message'].includes(a.name)).map(a => [a.name, a.label]);
  return `<section class="card"><h2>New pattern</h2><dl class="kv2"><dt>Title</dt><dd>${input('np-label', '', 'Deploy after fetch', 'Title')}</dd>
    <dt>First</dt><dd>${select('np-first', acts, 'fetch', 'First action')}</dd><dt>Then</dt><dd>${select('np-then', acts, '', 'Then action')} <span class="mut">add more once it is in the list</span></dd>
    <dt>Within</dt><dd>${input('np-window', 10, '', 'Minutes', 'number')} minutes</dd><dt>Link</dt><dd>${select('np-link', LINKS, '', 'Link')}</dd></dl>
    <div class="row gap">${btn('Add the pattern', 'add-pattern', {}, 'btn pri')}${btn('Cancel', 'cancel', {}, 'btn')}</div>${err(ui, 'new-pattern')}</section>`;
}

// ---- Rules ----
function drawRules(fw, ui, only = '') {
  const rules = fw.ruleList(), tab = rules.find(r => r.id === (only || ui.tab)) || (only ? null : rules[0]);
  if (!tab) return `<section class="card"><p class="empty">No rule.</p></section>${ui.form === 'new-rule' ? newRule(ui) : ''}`;
  const tabs = only ? '' : `<div class="tabs" role="tablist">${rules.map(r => `<button role="tab" type="button" class="tab${r.id === tab.id ? ' on' : ''}" aria-selected="${r.id === tab.id}" data-fw="tab" data-id="${esc(r.id)}">${esc(r.name)} <span class="mut">${r.rows.length}</span></button>`).join('')}</div>`;
  const names = Object.fromEntries([...fw.actions().map(a => [a.name, a.label]), ...fw.patternList().map(p => [p.pattern, p.label])]);
  const link = Object.fromEntries(LINKS);
  const rank = { critical: 0, warning: 1, info: 2 };
  const rows = [...tab.rows].sort((a, b) => rank[a.severity] - rank[b.severity] || a.label.localeCompare(b.label)).map(e => {
    const only = [...(e.named ? [pill('Named by content')] : []), ...(e.link ? [pill(link[e.link])] : []), ...e.actions.map(a => pill(names[a] || a)), ...Object.entries(e.where).map(([f, v]) => pill(`${f} = ${v}`))].join(' ');
    return `<tr><td>${esc(e.label)}</td><td>${e.subjects.map(s => `<span class="badge">${esc(names[s] || s)}</span>`).join(' ')}</td><td>${only}</td>
      <td><div class="sev"><select data-fw="severity" data-id="${esc(tab.id)}" data-row="${esc(e.row)}" aria-label="Severity of ${esc(e.label)}">${SEVERITIES.filter(s => s !== 'off').map(s => `<option value="${s}"${s === e.severity ? ' selected' : ''}>${SEV[s]}</option>`).join('')}</select><button class="link" type="button" data-fw="rm-row" data-id="${esc(tab.id)}" data-row="${esc(e.row)}" aria-label="Remove ${esc(e.label)}" title="Remove the row">×</button></div></td></tr>`;
  }).join('');
  // what a rule finds is its rows, so the card starts with them. Its description is plain text (the rule's own page has it
  // under the name already); of a rule a user added it is edited with the name, behind Rename (#213)
  const about = ui.form === 'rename-rule|' + tab.id ? renameRule(ui, tab)
    : `${only || !tab.description ? '' : `<p class="mut fwabout">${esc(tab.description)}</p>`}${tab.shipped ? '' : `<p class="fwabout">${btn('Rename', 'rename-rule', { id: tab.id })}</p>`}`;
  return `${tabs}<section class="card">${about}
    <table class="steps fwsteps fwrule"><thead><tr><th>Row</th><th>Action or pattern</th><th>Only when</th><th>Severity</th></tr></thead><tbody>${rows || '<tr><td colspan="4" class="empty">No row.</td></tr>'}</tbody></table>
    ${ui.form === 'new-row' ? newRow(fw, ui, tab, names) : btn('Add a row', 'new-row', {}, 'btn')}</section>${ui.form === 'new-rule' && !only ? newRule(ui) : ''}`;
}
function newRow(fw, ui, tab, names) {
  const subjects = [...fw.patternList().filter(p => p.enabled).map(p => [p.pattern, 'Pattern: ' + p.label]), ...fw.actions().map(a => [a.name, a.label])];
  const v = ui.values || {}, subj = v['nr-subject'] || subjects[0][0], pat = fw.patternList().find(p => p.pattern === subj);
  return `<div class="tbox"><b>New row</b><dl class="kv2"><dt>Title</dt><dd>${input('nr-label', v['nr-label'] || '', 'Deploy after fetch', 'Row title')}</dd>
    <dt>Action or pattern</dt><dd>${select('nr-subject', subjects, subj, 'Action or pattern')}</dd>
    ${pat ? `<dt>Then</dt><dd class="row gap" style="flex-wrap:wrap">${pat.then.map(b => `<label class="row gap"><input type="checkbox" data-fwin="nr-then|${esc(b)}" ${v['nr-then|' + b] ? 'checked' : ''}>${esc(names[b] || b)}</label>`).join('')} <span class="mut">none = any</span></dd>
      <dt>Link</dt><dd>${select('nr-link', LINKS.map(([k, l]) => [k, k ? l : 'Any']), v['nr-link'] || '', 'Link')} <label class="row gap"><input type="checkbox" data-fwin="nr-named" ${v['nr-named'] ? 'checked' : ''}>Named by content</label></dd>` : ''}
    <dt>Only when</dt><dd class="row gap">${select('nr-fact', [['', 'Any'], ...fw.facts().map(f => [f.name, f.label])], v['nr-fact'] || '', 'Fact')} = ${input('nr-value', v['nr-value'] || '', 'value', 'Fact value')}</dd>
    <dt>Severity</dt><dd>${select('nr-severity', SEVERITIES.filter(s => s !== 'off').map(s => [s, SEV[s]]), v['nr-severity'] || 'warning', 'Severity')}</dd></dl>
    <div class="row gap">${btn('Add the row', 'add-row', { id: tab.id }, 'btn pri')}${btn('Cancel', 'cancel', {}, 'btn')}</div>${err(ui, 'new-row')}</div>`;
}
function renameRule(ui, tab) {
  return `<div class="tbox"><b>Rename the rule</b><dl class="kv2"><dt>Name</dt><dd>${input('rn-name', tab.name, '', 'Rule name')}</dd><dt>Description</dt><dd class="fwwide">${input('rn-description', tab.description, 'optional', 'Description')}</dd></dl>
    <p class="mut">The description is a note under the rule's name. What the rule finds is its rows.</p>
    <div class="row gap">${btn('Rename', 'save-rename', { id: tab.id }, 'btn pri')}${btn('Cancel', 'cancel', {}, 'btn')}</div>${err(ui, 'rename-rule')}</div>`;
}
function newRule(ui) {
  return `<section class="card"><h2>New rule</h2><dl class="kv2"><dt>Name</dt><dd>${input('nu-name', '', 'Deployments', 'Rule name')}</dd><dt>Description</dt><dd class="fwwide">${input('nu-description', '', 'optional: a note shown under the name', 'Description')}</dd></dl>
    <p class="mut">A new rule finds nothing until it has a row.</p>
    <div class="row gap">${btn('Add the rule', 'add-rule', {}, 'btn pri')}${btn('Cancel', 'cancel', {}, 'btn')}</div>${err(ui, 'new-rule')}</section>`;
}
