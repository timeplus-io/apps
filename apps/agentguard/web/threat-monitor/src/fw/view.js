// The Settings pages of the rule framework (timeplus-io/apps#217): Actions, Patterns, Rules, one per step of the
// pipeline. Pure: the framework's settings and the page's state in, HTML out. Read only in this version: the
// editor of the new settings is step 6 of #217, so a page shows what is in force and has no box, switch or Save.
// The Test page of 0.26.2 is gone with ag_actions, which it ran (#217, open point: the test box).
import { esc } from '../evidence.js';
import { GROUP_LABELS, CALL_LISTS } from './model.js';

export const PAGES = [['actions', 'Actions'], ['patterns', 'Patterns'], ['rules', 'Rules']];
const LEADS = {
  actions: 'What one call or message did, and the facts known about it. Patterns are built from these.',
  patterns: 'What to look for in a session: one action, or one action then another. Rules give each pattern a severity.',
  rules: 'A rule is its patterns. Each pattern that matches makes a finding with the severity the rule gives it.',
};
export const READ_ONLY = 'These settings are read only in this version of AgentGuard. Editing them comes in a later version.';
const SEV = { critical: 'Critical', warning: 'Warning', info: 'Info' };
const NEUTRAL = ['call', 'result', 'message'];
const btn = (label, act, ids = {}, cls = 'btn sm') => `<button class="${cls}" type="button" data-fw="${act}"${Object.entries(ids).map(([k, v]) => ` data-${k}="${esc(v)}"`).join('')}>${esc(label)}</button>`;
const chip = text => `<span class="chip"><code>${esc(text)}</code></span>`;
const pill = text => `<span class="tag">${esc(text)}</span>`;

/** The heading of a page. */
export function head(page) {
  const name = (PAGES.find(p => p[0] === page) || PAGES[0])[1];
  return `<div class="between"><div><h1>${esc(name)}</h1><p class="lead">${esc(LEADS[page] || LEADS.actions)}</p></div></div>`;
}

/** A page; `only` draws the Rules page for that one rule, without the tabs of the others (a rule's Settings tab). */
export function draw(page, fw, ui, only = '') {
  if (!fw) return `<section class="card"><p class="empty">${ui.error ? esc(ui.error) : 'Reading the settings…'}</p></section>`;
  const body = page === 'patterns' ? drawPatterns(fw, ui) : page === 'rules' ? drawRules(fw, ui, only) : drawActions(fw, ui);
  return `<p class="mut fwro" role="note">${esc(READ_ONLY)}</p>${body}`;
}

// a long list shows its first 12 values until the viewer asks for all of them
const FEW = 12;
const few = (vals, id, ui) => ui.more && ui.more[id] ? vals : vals.slice(0, FEW);
const more = (vals, id, ui) => vals.length <= FEW ? '' : btn(ui.more && ui.more[id] ? 'Show fewer' : `and ${vals.length - FEW} more`, 'more', { id }, 'link');
function chips(ui, id, title, says, vals) {
  return `<div class="vlist"><div class="lhead"><b>${esc(title)}</b>${says ? ` <span class="mut">${esc(says)}</span>` : ''}</div>
    <div class="row gap" style="flex-wrap:wrap">${few(vals, id, ui).map(chip).join('') || '<span class="mut">None</span>'}${more(vals, id, ui)}</div></div>`;
}

// ---- Actions ----
// How a row reads: the value with its op where the op is not plain, what the segment must have, and the kind it gives
const OP_SAYS = { is: '', has: 'has ', starts: 'starts ', matches: 'pattern ', command: '', path: '', host: '', any: 'any' };
const rowText = r => `${r.op === 'any' ? 'any' : (OP_SAYS[r.op] ?? '') + r.value}${r.gives ? ` → ${r.gives}` : ''}${r.needs ? ` · when ${r.needs}` : ''}`;
const PART_TITLE = { tool: 'Tools', mcp: 'MCP tools', program: 'Programs', script: 'Scripts', line: 'Command lines', env: 'Variables', host: 'Hosts',
  reads: 'Files read', writes: 'Files written', code: 'Inline code', package: 'Packages', secret: 'Secrets', result: 'Result text', text: 'Message text', event: 'Events' };
const partTitle = p => PART_TITLE[p] || (p.startsWith('arg:') ? `Argument ${p.slice(4)}` : p);

function drawActions(fw, ui) {
  const open = ui.open || '', rank = a => NEUTRAL.includes(a.name) ? 2 : a.shipped ? 0 : 1;
  const list = fw.actions().sort((a, b) => rank(a) - rank(b) || a.label.localeCompare(b.label)).map(a => {
    const n = a.rows.filter(r => r.op !== '').length + (a.name === 'call' ? fw.known().length : 0);
    const isOpen = open === 'action:' + a.name;
    return `<div class="part${isOpen ? ' hit' : ''}"><button class="fwhead" type="button" data-fw="open" data-id="action:${esc(a.name)}" aria-expanded="${isOpen}">
      <span><b>${esc(a.label)}</b><br><span class="mut">${esc(a.meaning)}</span></span><span class="mut">${n ? `${n} ${n === 1 ? 'definition' : 'definitions'} ` : ''}${isOpen ? '▾' : '▸'}</span></button>${isOpen ? actionBody(fw, ui, a) : ''}</div>`;
  }).join('');
  return `<section class="card settings2">${list}</section>`;
}
function actionBody(fw, ui, a) {
  const k = 'action:' + a.name, by = new Map();
  for (const r of a.rows.filter(r => r.op !== '')) (by.get(r.part) || by.set(r.part, []).get(r.part)).push(rowText(r));
  const about = part => a.rows.filter(r => r.op === '' && r.part === part).map(r => r.value);
  const groups = about('group'), target = about('target'), not = about('not');
  const meta = [groups.length ? `In the groups ${groups.map(g => GROUP_LABELS[g] || g).join(', ')}` : '', target.length ? `Its target is the ${target.join(', ')}` : '',
    not.length ? `Not this action when ${not.join(', ')}` : ''].filter(Boolean);
  const recognised = [...by.entries()].map(([part, vals]) => chips(ui, `${k}|${part}`, partTitle(part), '', vals)).join('');
  // Call: the list Known, and how every call is read; Install and Call: the lists the functions read
  const lists = fw.lists().filter(l => (a.name === 'install' && l.kind === 'install') || (a.name === 'call' && ['call', 'secret'].includes(l.kind)));
  const extra = (a.name === 'call' ? chips(ui, `${k}|known`, 'Known', 'Tools and programs that count as recognised. They do not make an action.', fw.known()) : '') +
    lists.map(l => {
      const c = l.kind === 'call' && CALL_LISTS.find(x => x[0] === l.name);
      const title = l.kind === 'call' ? `How a call is read: ${c ? c[1] : l.name}` : `${l.kind === 'secret' ? 'Secrets' : 'Packages'}: ${l.name}`;
      return chips(ui, `${l.kind}:${l.name}`, title, c ? c[2] : '', l.rows.map(r => `${r.value}${r.gives && l.kind !== 'call' ? ` → ${r.gives}` : ''}`));
    }).join('');
  const facts = fw.facts().filter(f => f.on.includes(a.name) || (a.name === 'call' && f.on.includes('')));
  return `<div class="fwbody">${meta.length ? `<p class="mut">${esc(meta.join('. '))}.</p>` : ''}
    ${recognised ? `<h3>Recognised by <span class="mut">Any one of these makes the call ${esc(a.label)}</span></h3>${recognised}` : ''}${extra ? `<h3>Lists <span class="mut">${a.name === 'call' ? 'Known tools and programs, how a call is read, and the secrets looked for' : 'What the parse of a call reads'}</span></h3>${extra}` : ''}
    <h3>Facts <span class="mut">${a.name === 'call' ? 'Facts set on any action of a segment' : `Facts set when a call is ${esc(a.label)}`}</span></h3>
    ${facts.length ? facts.map(f => chips(ui, `fact:${f.name}|${a.name}`, f.name, '', f.rows.filter(r => r.needs === a.name || (a.name === 'call' && r.needs === '')).map(r => `${partTitle(r.part)}: ${rowText({ ...r, needs: '' })}`))).join('') : '<p class="mut">No fact of its own.</p>'}</div>`;
}

// ---- Patterns ----
function drawPatterns(fw, ui) {
  const rules = fw.ruleList(), uses = name => rules.flatMap(r => r.patterns.filter(p => p.pattern === name).map(p => `${r.name}: ${SEV[p.severity] || p.severity}`));
  const defines = fw.defines().map(d => `<div class="part"><div class="between"><b>${esc(d.name)}</b>${d.enabled ? '' : pill('Off')}</div><pre class="fwsentence">${esc(d.text)}</pre></div>`).join('');
  const list = fw.patternList().map(p => {
    const used = uses(p.pattern);
    return `<div class="part"><div class="between"><b>${esc(p.label)}</b><span class="row gap">${p.enabled ? '' : pill('Off')}${p.shipped ? '' : pill('Added here')}</span></div>
      <pre class="fwsentence">${esc(p.text)}</pre><p class="mut">${used.length ? esc('In ' + used.join(' · ')) : 'In no rule'}</p></div>`;
  }).join('');
  return `${defines ? `<section class="card settings2"><h2>Names <span class="mut">A DEFINE gives a name to an action with its facts, for the patterns to use</span></h2>${defines}</section>` : ''}
    <section class="card settings2"><h2>Patterns</h2>${list || '<p class="empty">No pattern.</p>'}</section>`;
}

// ---- Rules ----
function drawRules(fw, ui, only = '') {
  const rules = fw.ruleList(), tab = rules.find(r => r.id === (only || ui.tab)) || (only ? null : rules[0]);
  if (!tab) return '<section class="card"><p class="empty">No rule.</p></section>';
  const tabs = only ? '' : `<div class="tabs" role="tablist">${rules.map(r => `<button role="tab" type="button" class="tab${r.id === tab.id ? ' on' : ''}" aria-selected="${r.id === tab.id}" data-fw="tab" data-id="${esc(r.id)}">${esc(r.name)} <span class="mut">${r.patterns.length}</span></button>`).join('')}</div>`;
  const text = Object.fromEntries(fw.patternList().map(p => [p.pattern, p.text]));
  const rank = { critical: 0, warning: 1, info: 2 };
  const rows = [...tab.patterns].sort((a, b) => rank[a.severity] - rank[b.severity] || a.label.localeCompare(b.label)).map(p =>
    `<tr><td>${esc(p.label)}</td><td><code>${esc(String(text[p.pattern] || p.pattern).replace(/^PATTERN\s+\w+:\s*/, '').replace(/\s+/g, ' '))}</code></td><td><span class="badge ${esc(p.severity)}">${esc(SEV[p.severity] || p.severity)}</span></td></tr>`).join('');
  // what a rule finds is its patterns, so the card starts with them; its description is plain text
  const about = only || !tab.description ? '' : `<p class="mut fwabout">${esc(tab.description)}</p>`;
  return `${tabs}<section class="card">${about}
    <table class="steps fwsteps fwrule"><thead><tr><th>Pattern</th><th>What it looks for</th><th>Severity</th></tr></thead><tbody>${rows || '<tr><td colspan="3" class="empty">No pattern.</td></tr>'}</tbody></table></section>`;
}
