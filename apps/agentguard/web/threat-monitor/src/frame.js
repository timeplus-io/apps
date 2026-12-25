// The frame of the page (timeplus-io/apps#224): which place an address names, the panel with the rules, the header of a
// place, and the lists of findings. Pure: what main.js knows in, HTML out.
import { esc, findingRow, quietRow } from './evidence.js';
import { icon, menu } from './icons.js';
import { SEV, box, errOf, link, severity, sevLabel } from './fw/patternview.js';

export const PAGE = 25;     // findings of a list shown at once, and added by each "Show more"
const num = n => (Number(n) || 0).toLocaleString('en-US');

// ---- addresses ----
const RULE = '([a-z][a-z0-9-]{0,31})', NAME = '([a-z][a-z0-9_]{0,39})';
const PLACES = [
  [/^#?$|^#attention(?:\/findings)?$/, () => ({ page: 'attention' })],
  [/^#attention\/unknown$/, () => ({ page: 'unknown' })],
  [/^#new$/, () => ({ page: 'new' })],
  [new RegExp(`^#settings/actions/${NAME}$`), m => ({ page: 'action', action: m[1] })],
  // the addresses of 0.27.0 lead on
  [/^#settings\/test$/, () => ({ lead: '#attention' })],
  [/^#settings(?:\/actions)?$/, () => ({ lead: '#attention/unknown' })],
  [new RegExp(`^#settings/rules/${RULE}$`), m => ({ lead: `#${m[1]}/definition` })],
  [/^#settings\//, (m, first) => ({ lead: first ? `#${first}/definition` : '#attention' })],
  [new RegExp(`^#${RULE}/(?:observed|settings)$`), m => ({ lead: `#${m[1]}/definition` })],
  [new RegExp(`^#${RULE}/pattern/${NAME}(?:/(findings|definition))?$`), m => ({ page: m[3] || 'findings', rule: m[1], pattern: m[2] })],
  [new RegExp(`^#${RULE}(?:/(findings|definition|lineage))?$`), m => ({ page: m[2] || 'findings', rule: m[1] })],
  [new RegExp(`^#${RULE}/findings/(.+)$`), m => ({ page: 'findings', rule: m[1], finding: decoded(m[2]) })],
];
const decoded = s => { try { return decodeURIComponent(s); } catch { return s; } };
/** The place an address names: { page, rule, pattern, action, finding }, or { lead } to another address. `first`: the first rule. */
export function placeOf(hash, first = '') {
  for (const [re, make] of PLACES) { const m = re.exec(hash); if (m) return { page: '', rule: '', pattern: '', action: '', finding: '', ...make(m, first) }; }
  return { lead: '#attention' };
}
/** The address of a rule or of one of its patterns, on the tab that is open. */
export const hrefOf = (tab, rule, pattern = '') => `#${rule}/${pattern ? `pattern/${pattern}/` : ''}${tab}`;

// ---- the panel ----
/**
 * `x` = { at (the place), tab, total, rules: [{ id, name, enabled, n, patterns: [{ pattern, label, severity, n }] }], making: { patterns, at }, shut }.
 * A count is the findings to review; a pattern with none shows nothing.
 */
export function drawPanel(x) {
  const { at } = x, on = c => c ? ' on' : '', cnt = n => `<span class="cnt${n ? '' : ' z'}">${num(n)}</span>`, says = 'Show or hide the panel';
  const pats = r => r.patterns.map(p => `<a class="nb sub${on(at.pattern === p.pattern)}${p.severity === 'off' ? ' off' : ''}" id="nav-${esc(r.id)}-${esc(p.pattern)}" href="${esc(hrefOf(x.tab, r.id, p.pattern))}"${at.pattern === p.pattern ? ' aria-current="page"' : ''}>${icon('pattern')}<span class="g">${esc(p.label)}</span><span class="n">${p.n ? num(p.n) : ''}</span></a>`).join('');
  return `<button type="button" class="nb" id="nav-fold" data-act="panel" title="${says}" aria-label="${says}" aria-expanded="${!x.shut}">${icon('panel')}<span class="g mut lab">Hide the panel</span></button>
    <a class="nb${on(at.page === 'attention' || at.page === 'unknown')}" id="nav-attention" href="#attention" title="Needs attention" aria-label="Needs attention, ${num(x.total)} to review">${icon('bell')}<span class="g lab">Needs attention</span>${cnt(x.total)}</a>
    <button type="button" class="nb rail${on(!!at.rule)}" id="nav-rules" data-act="panel" title="Rules" aria-label="Rules">${icon('rule')}</button><span class="nh lab">Rules</span>
    ${x.rules.map(r => { const open = at.rule === r.id; return `<div class="lab" id="nav-${esc(r.id)}"><a class="nb${open ? at.pattern ? ' cur' : ' on' : ''}${r.enabled ? '' : ' off'}" href="${esc(hrefOf(x.tab, r.id))}" aria-expanded="${open}"${open && !at.pattern ? ' aria-current="page"' : ''}${r.enabled ? '' : ' title="This rule is off"'}>${icon('rule')}<span class="g">${esc(r.name)}</span>${cnt(r.n)}</a>${open ? pats(r) : ''}</div>`; }).join('')}
    <a class="nb new${at.page !== 'new' ? '' : x.making.at ? ' cur' : ' on'}" id="nav-new" href="#new" title="New rule" aria-label="New rule">${icon('plus')}<span class="g lab">New rule</span></a>
    ${at.page === 'new' ? x.making.patterns.map(p => `<button type="button" class="nb sub lab${on(p.pattern === x.making.at)}" data-fw="newat" data-id="${esc(p.pattern)}">${icon('pattern')}<span class="g">${esc(p.label)}</span></button>`).join('') : ''}`;
}

// ---- headers ----
const seg = (items, says) => `<div class="seg" role="tablist" aria-label="${says}">${items.map(([label, href, on]) => `<a role="tab" class="sg${on ? ' on' : ''}" aria-selected="${on}" href="${esc(href)}">${esc(label)}</a>`).join('')}</div>`;
/** Needs attention: its two tabs with their counts. `unknown` is null while it is read. */
export const homeHead = (at, total, unknown) => `<section class="hd"><h1>${icon('bell', 20)}Needs attention</h1>${seg([[`Findings ${num(total)}`, '#attention', at.page === 'attention'], [`Not recognised${unknown === null ? '' : ' ' + num(unknown)}`, '#attention/unknown', at.page === 'unknown']], 'Needs attention')}</section>`;

const act = (label, what, id) => `<button type="button" data-fw="${what}" data-id="${esc(id)}">${esc(label)}</button>`;
/** The header of a rule, or of one pattern of it. `x` = { at, rule, n (findings to review), about, ui, edit (its definition is being changed) }. */
export function ruleHead(x) {
  const { at, rule, ui } = x, p = at.pattern && (rule.patterns.find(q => q.pattern === at.pattern) || { pattern: at.pattern, label: at.pattern, severity: '' });
  const id = p ? `${rule.id}|${p.pattern}` : rule.id, naming = ui.renaming === id, name = (what, now, says) => `<span id="rename">${box(ui, what, id, says, { now, wide: p ? 'pname' : 'rname' })}</span>`;
  const title = p ? `<h1><a class="lnk up" href="${esc(hrefOf(at.page === 'definition' ? 'definition' : 'findings', rule.id))}">${icon('rule', 18)}${esc(rule.name)}</a><span class="sep">${icon('chevron', 14)}</span>${icon('pattern', 18)}${naming ? name('patname', p.label, 'Name of the pattern') : `<span>${esc(p.label)}</span>`}</h1>`
    : `<h1>${icon('rule', 20)}${naming ? name('rulename', rule.name, 'Name of the rule') : esc(rule.name)}</h1>`;
  const tabs = seg([[`Findings ${num(x.n)}`, hrefOf('findings', rule.id, at.pattern), at.page === 'findings'], ['Definition', hrefOf('definition', rule.id, at.pattern), at.page === 'definition']], p ? p.label : rule.name);
  const more = p ? p.severity ? menu('More', [naming ? '' : act('Rename', 'rename', id), act('Remove from this rule', 'takeout', p.pattern)]) : ''
    : menu('More', [rule.shipped || naming ? '' : act('Rename', 'rename', id), act('Duplicate', 'copyrule', id), `<a href="#${esc(rule.id)}/lineage">Lineage</a>`, rule.shipped ? act(rule.enabled ? 'Turn off' : 'Turn on', rule.enabled ? 'offrule' : 'onrule', id) : act('Remove', 'droprule', id)]);
  const about = naming && !p ? `<div class="hd2">${box(ui, 'ruleabout', id, 'What it detects', { now: rule.description, wide: 'grow', label: 'Description of the rule' })}${link('Done', 'renamed', '')}</div>` : x.about ? `<p>${esc(x.about)}</p>` : '';
  return `<section class="hd">${title}${naming && p ? link('Done', 'renamed', '') : ''}${tabs}${p && p.severity ? x.edit ? severity(rule.id, p) : sevLabel(p) : ''}${!p && !rule.enabled ? `<span class="sev off">${SEV.off}</span>` : ''}${more}${about}${naming ? errOf(ui, p ? 'patname' : 'rulename', id) + errOf(ui, 'ruleabout', id) : ''}</section>`;
}

// ---- lists of findings ----
const more = (n, all, key) => n < all ? `<div class="foot bt"><button class="btn" type="button" data-act="page" data-key="${esc(key)}">Show ${Math.min(PAGE, all - n)} more</button><span class="sm mut">${num(n)} of ${num(all)}</span></div>` : '';
/** The findings to review. `row(e)` gives what evidence.js draws of one; `shown` how many the list shows now. */
export const findingList = (list, row, shown, key) => { const now = list.slice(0, shown || PAGE); return `<section class="card clip" id="list-${esc(key)}">${now.map(e => findingRow(e, row(e))).join('')}${more(now.length, list.length, key)}</section>`; };
/** One folded line under the list, and its findings when it is open. */
export function quietList(title, key, list, row, open, shown) {
  if (!list.length) return '';
  const now = open ? list.slice(0, shown || PAGE) : [];
  return `<section class="card qt" id="quiet-${esc(key)}"><div class="psh"><h3>${esc(title)} ${num(list.length)}</h3><button class="lnk" type="button" data-act="more" data-key="${esc(key)}" aria-expanded="${open}">${open ? 'Hide' : 'Show'}</button></div>${now.length ? `<div class="qr">${now.map(e => quietRow(e, row(e))).join('')}</div>` : ''}${more(now.length, open ? list.length : 0, key)}</section>`;
}
/** A card that says there is nothing to review. `rows`: what stands under it (what a new rule would have found), as HTML. */
export const nothing = (title, text, rows = '') => `<section class="card nil"><b>${esc(title)}</b>${text ? `<span class="md mut">${esc(text)}</span>` : ''}${rows}</section>`;
