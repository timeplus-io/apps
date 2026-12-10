// The Settings tab of a threat, and the Shared settings page, drawn (timeplus-io/apps#163, #174). Pure:
// the settings, the parts of the page and what the viewer is doing go in; markup comes out. main.js keeps
// the state and the events.
//
// A list more than one rule reads is edited on Shared settings only. On a threat's tab it is one line
// under the kind that uses it ("Uses Files › Credentials"), with a link to where it is edited.
//
// The tab has the order of the rule: the pattern, one part per step, what links the steps, and
// Severity last. Every list is one list of values: the viewer adds, edits in place and deletes a
// value, whoever added it, and can put a list back to what AgentGuard ships. The change history is at
// the foot of the page.
import { esc } from './evidence.js';
import { PARTS, SHARED_PARTS, LISTS, pattern, appliesTo, settingPlace, isShared, sharedPartOf } from './parts.js';
import { STEPS, viewNotice } from './steps.js';
import { SCREENS } from './rules.js';

const FOLD = 8;   // values shown of a long list before "Show all"
const FORM_NAME = { name: 'Name', path: 'Path', pattern: 'Pattern' };
const nav = r => SCREENS[r] ? SCREENS[r].nav : r;
const list = names => names.length > 1 ? names.slice(0, -1).join(', ') + ' and ' + names[names.length - 1] : names[0] || '';
/** The id of a list on the page: its key and its kind. */
export const listId = l => l.key + '|' + (l.only || '');

/**
 * The tab. `ui`: { rule, focus, editing, confirm, open, tests, note, saving, seen, when, views }.
 * `views` is what is known of the threat's views (steps.js, viewState): a notice leads when one is off.
 * `seen` is the upgrade the viewer has already seen the "New" values of.
 */
export function drawSettings(s, ui) {
  if (!s) return '<section class="card"><p class="empty">Reading the settings…</p></section>';
  const rule = ui.rule;
  if (rule === 'shared') return `<div class="settings2">${SHARED_PARTS.map(part => drawPart(part, s, ui)).join('')}${foot(s, ui)}${saveBar(s, ui)}</div>`;
  const steps = pattern(rule, (key, only) => s.count(key, only));
  const limits = STEPS[rule].limits;
  const head = `${viewNotice(rule, ui.views)}<section class="card pattern"><h2>The pattern</h2><p class="mut">The rule runs these steps in order. Each step is a part below, and the values of its lists are what it recognises.</p>
    <ol class="psteps">${steps.map(p => `<li><b><span class="n">${p.n}</span>${esc(p.name)}</b><span class="mut">${esc(p.says)}</span>
      <span class="plinks">${p.parts.length ? p.parts.map(x => `<a href="#${x.page || rule}/settings/${x.id}">${esc(x.title)}</a>`).join(' · ') : ''}${p.parts.length && p.n < 4 && !p.parts[0].page ? ` <span class="mut">· ${p.values ? p.values + (p.values === 1 ? ' value' : ' values') : 'no values yet'}</span>` : ''}</span></li>`).join('')}</ol>
    <details class="limits"${ui.open.limits ? ' open' : ''} data-more="limits"><summary>What it does not catch</summary><ul>${limits.map(l => `<li>${esc(l)}</li>`).join('')}</ul></details></section>`;
  const parts = PARTS[rule].map(part => drawPart(part, s, ui)).join('');
  return `<div class="settings2">${head}${parts}${foot(s, ui)}${saveBar(s, ui)}</div>`;
}

// The change history at the foot: the rows of this page (a rule's own, or the shared ones)
function foot(s, ui) {
  const rule = ui.rule, history = [...s.stored.values()].filter(r => r.updated_by !== 'install' && (r.rule_id === 'shared') === (rule === 'shared')).sort((a, b) => b.ts - a.ts).slice(0, 12);
  return `<section class="card"><details${ui.open.history ? ' open' : ''} data-more="history"><summary><h2>Change history</h2></summary>${history.length ? `<ul class="hist">${history.map(r => {
    const place = settingPlace(rule, r.key, r.value), name = place ? place.name : 'A setting';
    const what = r.value === '' ? (r.value_text ? esc(r.value_text) : esc(r.value_num)) : `<code>${esc(r.value)}</code> ${r.enabled === false ? 'deleted' : 'added'}`;
    return `<li><span>${esc(name)}: ${what}</span><span class="mut">${esc(r.updated_by)} · ${esc(ui.when(r.ts))}</span></li>`; }).join('')}</ul>` : '<p class="empty">No setting has been changed since install.</p>'}</details>
    <p class="mut">These settings are values the rules' queries read while they run. The queries themselves never change.</p></section>`;
}
// The save bar names what changed and every rule a change applies to: a shared list applies to all that read it
function saveBar(s, ui) {
  const rule = ui.rule, n = s.changes().length;
  const changed = [...new Set(s.changes().map(r => (settingPlace(rule, r.key, r.value) || { name: 'a setting' }).name))];
  const rules = appliesTo(rule, s.changes().map(r => r.key)).map(nav);
  const says = ui.note ? esc(ui.note) : n ? `${n} unsaved ${n === 1 ? 'change' : 'changes'}: ${esc(changed.slice(0, 3).join(', '))}${changed.length > 3 ? ', …' : ''}. ${rules.length > 1 || rule === 'shared' ? `Applies to ${rules.length ? esc(list(rules)) : 'no rule yet'}.` : ''}` : 'A saved change applies to the running rules within seconds.';
  return `<div class="savebar"><span class="mut">${says}</span><span class="row gap"><button class="btn" type="button" data-act="discard" ${s.dirty && !ui.saving ? '' : 'disabled'}>Discard</button><button class="btn pri" type="button" data-act="save" ${s.dirty && !ui.saving ? '' : 'disabled'}>Save changes</button></span></div>`;
}

// A shared list or setting, as a threat's tab shows it: its name, how many values, and a link to Shared settings
const SHORT = { download_any_url: 'Any program given a URL', outside_any_url: 'Any command given a URL', watch_window_minutes: 'Window', outside_source_type: 'Kinds watched' };
function sharedName(f, s) {
  const L = LISTS[f.key], part = sharedPartOf(f.key), kind = f.only && L && L.kinds ? (L.kinds.find(k => k[0] === f.only) || [])[1] : '';
  const what = L ? `${L.label}${kind ? ' (' + kind + ')' : ''} <span class="mut">${s.count(f.key, f.only)}</span>`
    : f.kind === 'number' ? `${SHORT[f.key] || f.label} <span class="mut">${esc(s.num(f.key, f.min))} ${esc(f.unit || '')}</span>`
    : f.kind === 'check' ? `${SHORT[f.key]} <span class="mut">${s.count(f.key)}</span>`
    : `${SHORT[f.key] || f.label} <span class="mut">${s.num(f.key) > 0 ? 'on' : 'off'}</span>`;
  return { section: part ? part.title : '', id: part ? part.id : '', html: what };
}
function sharedLine(fields, s, lead) {
  const seen = new Set(), items = [];
  for (const f of fields) { const k = f.key + '|' + (f.only || ''); if (f.kind === 'check') { if (seen.has(f.key)) continue; seen.add(f.key); } if (seen.has(k)) continue; seen.add(k); items.push(sharedName(f, s)); }
  if (!items.length) return '';
  const bySection = [...new Set(items.map(i => i.section))].map(sec => { const its = items.filter(i => i.section === sec); return `<a href="#shared/settings/${its[0].id}">${esc(sec)}</a>: ${its.map(i => i.html).join(', ')}`; });
  return `<p class="kshared"><span class="tag shared">Shared</span> ${lead} ${bySection.join(' · ')}</p>`;
}

function drawPart(part, s, ui) {
  if (part.test === 'whole') return `<section class="card part${part.id === ui.focus ? ' hit' : ''}" data-sec="${part.id}"><h2>${esc(part.title)}</h2><p class="mut">${esc(part.says || '')}</p>${drawTest(part, ui.tests[part.id] || {}, ui)}</section>`;
  if (ui.rule !== 'shared') return drawRulePart(part, s, ui);
  const body = part.fields.map(f => drawField(f, s, ui)).join('');
  const used = part.rules ? `<p class="used">Read by ${esc(list(part.rules.map(nav)))}</p>` : '';
  return `<section class="card part${part.id === ui.focus ? ' hit' : ''}" data-sec="${part.id}"><h2>${esc(part.title)}</h2><p class="mut">${esc(part.says || '')}</p>${used}
    <div class="pfields">${body}</div></section>`;
}

// A part of a threat's tab: its own controls and lists, and each shared one as a line with a link
function drawRulePart(part, s, ui) {
  const top = part.fields.filter(f => f.key && isShared(f.key)), own = part.fields.filter(f => !(f.key && isShared(f.key)));
  const body = own.map(f => drawField(f, s, ui)).join('');
  return `<section class="card part${part.id === ui.focus ? ' hit' : ''}" data-sec="${part.id}"><h2>${esc(part.title)}</h2><p class="mut">${esc(part.says || '')}</p>
    ${part.test ? drawTest(part, ui.tests[part.id] || {}) : ''}<div class="pfields">${body}${sharedLine(top, s, own.length ? 'Also uses' : 'Uses')}</div></section>`;
}

function drawField(f, s, ui) {
  const all = f.kind === 'list' ? [f] : f.lists || [], mine = ui.rule === 'shared' ? all : all.filter(l => !isShared(l.key));
  const shared = ui.rule === 'shared' ? '' : sharedLine(all.filter(l => isShared(l.key)), s, 'Uses');
  const lists = mine.map(l => l.kind === 'list' ? drawList(l, s, ui) : drawField(l, s, ui)).join('') + shared;   // a kind may hold a switch beside its lists
  if (f.kind === 'list') return lists;
  if (f.kind === 'except' || f.kind === 'plain') return `<div class="kind ${f.kind}"><div class="khead"><b>${esc(f.label)}</b>${f.kind === 'except' ? '<span class="tag">Exceptions</span>' : ''}</div>${lists}</div>`;
  if (f.kind === 'number') return `<label class="line"><span>${esc(f.label)}</span><span class="row gap"><input type="number" data-field="number" data-key="${esc(f.key)}" min="${f.min}" max="${f.max}" step="${f.step}" value="${esc(s.num(f.key, f.min))}"><span class="mut">${esc(f.unit || '')}</span></span></label>`;
  if (f.kind === 'choice') { const cur = s.text(f.key, f.item, ''); return `<label class="line sev"><span>${esc(f.label)}</span><select data-field="choice" data-key="${esc(f.key)}" data-item="${esc(f.item)}">${cur ? '' : '<option value="" selected>As shipped</option>'}${f.options.map(o => `<option value="${o[0]}" ${o[0] === cur ? 'selected' : ''}>${esc(o[1])}</option>`).join('')}</select></label>`; }
  // a kind of the step, on or off, with its lists under it
  let input;
  if (f.kind === 'check') { const r = s.get(f.key, f.item); input = `<input type="checkbox" data-field="check" data-key="${esc(f.key)}" data-item="${esc(f.item)}" ${r && r.enabled !== false ? 'checked' : ''}>`; }
  else if (f.kind === 'onoff') input = `<input type="checkbox" role="switch" data-field="onoff" data-key="${esc(f.key)}" data-item="${esc(f.item)}" ${s.text(f.key, f.item) !== 'off' ? 'checked' : ''}>`;
  else input = `<input type="checkbox" role="switch" data-field="toggle" data-key="${esc(f.key)}" ${s.num(f.key) > 0 ? 'checked' : ''}>`;
  return `<div class="kind"><label class="check">${input}<span><b>${esc(f.label)}</b>${f.note ? `<i>${esc(f.note)}</i>` : ''}</span></label>${lists ? `<div class="klists">${lists}</div>` : ''}</div>`;
}

/** One list of values: each value with Edit and Delete, Undo for an unsaved change, Add, and Reset. */
export function drawList(l, s, ui) {
  const L = LISTS[l.key], id = listId(l), all = s.items(l.key, l.only);
  // a value deleted and saved is gone from the list; one deleted in the draft stays, struck, with Undo
  const rows = all.filter(r => r.enabled !== false || s.state(r.key, r.value) === 'deleted');
  // a list is closed to one line until it is opened to edit; one with an unsaved change, or with no value, stays open
  const changed = all.some(r => s.state(r.key, r.value)), editing = ui.open['edit|' + id] || changed || !rows.length || ui.confirm === id || String(ui.editing).startsWith(id + '\u0000');
  const open = ui.open['list|' + id], shown = open ? rows : rows.slice(0, FOLD);
  const others = [];   // a shared list is edited on Shared settings only, whose section names the rules that read it
  const kinds = L.kinds && !l.only ? L.kinds : null, kindName = v => { const k = (L.kinds || []).find(x => x[0] === v || String(v).startsWith(x[0] + '/')); return k ? k[1] : ''; };
  const item = r => {
    const st = s.state(r.key, r.value), form = r.form || L.forms[0], editing = ui.editing === id + '\u0000' + r.value;
    const val = editing ? `<input type="text" class="edit" data-edit="${esc(id)}" data-value="${esc(r.value)}" value="${esc(r.value)}" autocomplete="off" spellcheck="false" aria-label="Edit ${esc(r.value)}">`
      : `<code class="${form === 'pattern' ? 'pat' : ''}">${esc(r.value)}</code>`;
    const tags = [kinds && kindName(r.value_text) ? `<span class="tag">${esc(kindName(r.value_text))}</span>` : '', s.isNew(r, ui.seen) ? '<span class="tag new">New</span>' : '',
      st === 'added' ? '<span class="tag">Added</span>' : st === 'changed' ? '<span class="tag">Changed</span>' : ''].join('');
    const acts = st === 'deleted' ? `<button type="button" class="link" data-act="undo" data-key="${esc(r.key)}" data-value="${esc(r.value)}">Undo</button>`
      : editing ? `<button type="button" class="link" data-act="editok" data-list="${esc(id)}" data-value="${esc(r.value)}">Done</button><button type="button" class="link" data-act="editno">Cancel</button>`
      : `${st ? `<button type="button" class="link" data-act="undo" data-key="${esc(r.key)}" data-value="${esc(r.value)}">Undo</button>` : ''}<button type="button" class="link" data-act="edit" data-list="${esc(id)}" data-value="${esc(r.value)}" aria-label="Edit ${esc(r.value)}">Edit</button><button type="button" class="link" data-act="rm" data-key="${esc(r.key)}" data-value="${esc(r.value)}" aria-label="Delete ${esc(r.value)}">Delete</button>`;
    return `<li class="${st === 'deleted' ? 'del' : ''}">${val}${tags}<span class="acts">${acts}</span></li>`;
  };
  const forms = L.forms.length > 1 ? `<select data-form="${esc(id)}" aria-label="Written as">${L.forms.map(f => `<option value="${f}">${FORM_NAME[f]}</option>`).join('')}</select>` : `<span class="mut form">${FORM_NAME[L.forms[0]]}</span>`;
  const kindSel = kinds ? `<select data-kind="${esc(id)}" aria-label="Kind">${kinds.map(k => `<option value="${esc(k[0])}">${esc(k[1])}</option>`).join('')}</select>` : '';
  const ph = typeof L.add === 'object' ? L.add[L.forms[0]] : L.add;
  const hasDefaults = [...s.defaults.values()].some(r => r.key === l.key && (!l.only || String(r.value_text).startsWith(l.only)));
  const reset = !hasDefaults || s.isShipped(l.key, l.only) ? '' : ui.confirm === id
    ? `<span class="confirm">Put back the values AgentGuard ships? Values added here are deleted. <button class="btn sm" type="button" data-act="reset" data-key="${esc(l.key)}" data-only="${esc(l.only || '')}">Reset list</button><button class="link" type="button" data-act="noreset">Cancel</button></span>`
    : `<button class="link" type="button" data-act="askreset" data-list="${esc(id)}">Reset list</button>`;
  const fresh = editing ? 0 : rows.filter(r => s.isNew(r, ui.seen)).length;   // closed, a list says how many values an upgrade brought
  const n = rows.filter(r => r.enabled !== false).length, head = `<div class="lhead"><b>${esc(L.label)}</b>${L.except ? '<span class="tag">Never counts</span>' : ''}<span class="mut">${n}</span>${fresh ? `<span class="tag new">${fresh} new</span>` : ''}${editing ? reset : ''}</div>
    ${L.says || others.length ? `<p class="mut">${esc(L.says || '')}${others.length ? ` Shared with ${esc(list(others))}: a change applies there too.` : ''}</p>` : ''}`;
  if (!editing) {
    const first = rows.slice(0, 4).map(r => `<code${(r.form || L.forms[0]) === 'pattern' ? ' class="pat"' : ''}>${esc(r.value)}</code>`).join(' ');
    return `<div class="vlist shut" data-list="${esc(id)}">${head}<p class="sum">${first}${n > 4 ? ` <span class="mut">and ${n - 4} more</span>` : ''} <button class="link" type="button" data-act="more" data-key="edit|${esc(id)}" aria-label="Edit ${esc(L.label)}">Edit list</button></p></div>`;
  }
  return `<div class="vlist" data-list="${esc(id)}">${head}
    ${rows.length ? `<ul class="vals">${shown.map(item).join('')}</ul>` : '<p class="mut">No values.</p>'}
    ${rows.length > FOLD ? `<button class="link" type="button" data-act="more" data-key="list|${esc(id)}">${open ? 'Show fewer' : `Show all ${rows.length}`}</button>` : ''}
    <div class="add">${forms}${kindSel}<input type="text" placeholder="${esc(ph || '')}" data-add="${esc(id)}" autocomplete="off" spellcheck="false" aria-label="Add to ${esc(L.label)}"><button class="btn sm" type="button" data-act="add" data-list="${esc(id)}">Add</button>${ui.open['edit|' + id] && !changed && rows.length ? `<button class="link" type="button" data-act="more" data-key="edit|${esc(id)}">Close</button>` : ''}</div>
    <span class="bad" data-msg="${esc(id)}" role="status"></span></div>`;
}

const ROLE_SAYS = { Fetch: 'fetches', Download: 'fetches or decodes', Run: 'runs code', Send: 'sends data out', Install: 'installs', Ordinary: 'ordinary' };
const roleText = p => p.roles.length ? p.roles.map(([r, k]) => r === 'Run' && k === 'shell' ? 'runs code (a shell)' : ROLE_SAYS[r]).join(', ') : 'no role';
/** The answer of the whole-call test (#174): the steps, the roles, Download and run, and what each rule makes of it. */
function drawWhole(r) {
  const w = r.whole, read = r.read.filter(([k]) => k !== 'Steps');
  const steps = w.steps.length ? `<table class="steps"><thead><tr><th>Step</th><th>Command</th><th>Programs</th></tr></thead><tbody>${w.steps.map((st, i) => `<tr><td class="num">${i + 1}${i && st.op ? ` <span class="mut">${esc(st.op)}</span>` : ''}</td>
    <td><code>${esc(st.programs.filter(p => !p.inside).map(p => p.line.slice(0, 120)).join(' | '))}</code>${st.pipe ? ' <span class="tag">Pipe</span>' : ''}${st.code.map(c => `<pre class="code">${esc(String(c).slice(0, 400))}</pre>`).join('')}</td>
    <td><ul class="roles">${st.programs.map(p => `<li><code>${esc(p.program)}</code>${p.inside ? ' <span class="mut">inside</span>' : ''} <span class="${p.roles.length ? '' : 'mut'}">${esc(roleText(p))}</span>${st.code.length && p.roles.some(x => x[0] === 'Run') ? ' <span class="mut">· the code below is its input</span>' : ''}</li>`).join('')}</ul></td></tr>`).join('')}</tbody></table>`
    : '<p class="mut">No command: the call is read by its arguments only.</p>';
  const parsed = w.parsed ? '' : '<p class="bad">The command could not be parsed, so it was split the plain way.</p>';
  const code = w.code.length ? `<p class="mut">Code it holds:</p>${w.code.map(c => `<pre class="code">${esc(String(c).slice(0, 400))}</pre>`).join('')}` : '';
  const dl = `<p class="dlrun"><b>Download and run: ${w.download.yes ? 'yes' : 'no'}.</b> ${esc(w.download.why)}${w.download.what ? ` <code>${esc(w.download.what.slice(0, 160))}</code>` : ''}</p>`;
  const add = w.roleless.map(p => `<p class="mut"><code>${esc(p)}</code> was given a URL and has no role. <button class="btn sm" type="button" data-act="addrole" data-key="role_fetch" data-value="${esc(p)}">Add to Fetch</button></p>`).join('');
  const rules = `<table class="perrule"><tbody>${Object.entries(w.rules).map(([rule, h]) => `<tr><th><a href="#${rule}/settings">${esc(nav(rule))}</a></th><td>${h.on.length ? esc(h.on.join(', ')) : '<span class="mut">Nothing</span>'}${h.except.length ? ` <span class="tag">Exception: ${esc(h.except.join(', '))}</span>` : ''}${h.off.length ? ` <span class="mut">Off: ${esc(h.off.join(', '))}</span>` : ''}</td></tr>`).join('')}</tbody></table>`;
  const kv = read.length ? `<dl class="kv2">${read.map(([k, v]) => `<dt>${esc(k)}</dt><dd><code>${esc(v)}</code></dd>`).join('')}</dl>` : '';
  const inst = r.installs && r.installs.length ? `<p class="mut">Installs: ${r.installs.map(i => `<code>${esc(i.ecosystem + ' ' + i.package)}</code>`).join(', ')}</p>` : '';
  return parsed + steps + code + dl + add + kv + inst + rules + '<p class="mut">The test uses the lists as they are on this page, saved or not. It says what recognises the call, not the finding a rule writes.</p>';
}

/** The test box of a part, with what recognised the last test. */
export function drawTest(part, t) {
  const ph = part.test === 'text' ? 'Paste a text: a secret is found by its value' : 'Paste a command, or a tool call as Tool {"argument": "value"}';
  let out = '';
  if (t.loading) out = '<p class="mut">Testing…</p>';
  else if (t.error) out = `<p class="bad">${esc(t.error)}</p>`;
  else if (t.result && t.result.whole) out = drawWhole(t.result);
  else if (t.result) {
    const r = t.result, read = r.read && r.read.length ? `<dl class="kv2">${r.read.map(([k, v]) => `<dt>${esc(k)}</dt><dd><code>${esc(v)}</code></dd>`).join('')}</dl>` : '';
    const hits = r.hits.length ? `<ul class="hits">${r.hits.map(h => `<li class="${h.except ? 'exc' : ''}${h.on ? '' : ' off'}"><b>${esc(h.label)}</b>${h.on ? '' : ' <span class="tag">Off</span>'}${h.except ? ' <span class="tag">Exception: it does not count</span>' : ''}<ul>${h.hits.map(x => `<li>${esc(x.list)}: <code>${esc(x.value)}</code>${x.cand && x.cand !== x.value ? ` <span class="mut">matched <code>${esc(String(x.cand).slice(0, 160))}</code></span>` : ''}</li>`).join('')}</ul></li>`).join('')}</ul>`
      : `<p class="mut">Nothing in this part recognises it.</p>`;
    const inst = r.installs && r.installs.length ? `<p class="mut">Installs: ${r.installs.map(i => `<code>${esc(i.ecosystem + ' ' + i.package)}</code>`).join(', ')}</p>` : '';
    out = read + hits + inst + '<p class="mut">The test uses the lists as they are on this page, saved or not. It says what recognises the call, not the finding the rule writes.</p>';
  }
  return `<div class="tbox"><div class="add"><input type="text" data-test="${part.id}" placeholder="${esc(ph)}" value="${esc(t.text || '')}" autocomplete="off" spellcheck="false" aria-label="Test ${esc(part.title)}">
    <button class="btn sm" type="button" data-act="test" data-part="${part.id}">Test</button>${part.test !== 'text' ? `<button class="link" type="button" data-act="recent" data-part="${part.id}">Recent calls</button>` : ''}</div>
    ${t.recent ? `<ul class="recent">${t.recent.map((c, i) => `<li><button class="link mono" type="button" data-act="pick" data-part="${part.id}" data-n="${i}">${esc(c.slice(0, 160))}</button></li>`).join('') || '<li class="mut">No recent calls.</li>'}</ul>` : ''}
    <div class="tout" aria-live="polite">${out}</div></div>`;
}
