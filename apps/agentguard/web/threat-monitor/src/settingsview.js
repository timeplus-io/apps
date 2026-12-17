// The Shared settings page, drawn (timeplus-io/apps#163, #174, #198): the lists of rule_id 'shared' that say
// how a tool call is read. Pure: the settings, the parts of the page and what the viewer is doing go in;
// markup comes out. main.js keeps the state and the events.
//
// Every list is one list of values: the viewer adds, edits in place and deletes a value, whoever added it,
// and can put a list back to what AgentGuard ships. The change history is at the foot of the page.
import { esc } from './evidence.js';
import { SHARED_PARTS, LISTS, settingPlace } from './parts.js';

const FOLD = 8;   // values shown of a long list before "Show all"
const FORM_NAME = { name: 'Name', path: 'Path', pattern: 'Pattern' };
/** The id of a list on the page: its key and its kind. */
export const listId = l => l.key + '|' + (l.only || '');

/** The page. `ui`: { focus, editing, confirm, open, note, saving, seen, when }; `seen` is the upgrade whose "New" values were seen. */
export function drawSettings(s, ui) {
  if (!s) return '<section class="card"><p class="empty">Reading the settings…</p></section>';
  return `<div class="settings2">${SHARED_PARTS.map(part => drawPart(part, s, ui)).join('')}${foot(s, ui)}${saveBar(s, ui)}</div>`;
}

// The change history at the foot: the shared rows a person changed
function foot(s, ui) {
  const history = [...s.stored.values()].filter(r => r.updated_by !== 'install' && r.rule_id === 'shared' && settingPlace('shared', r.key)).sort((a, b) => b.ts - a.ts).slice(0, 12);
  return `<section class="card"><details${ui.open.history ? ' open' : ''} data-more="history"><summary><h2>Change history</h2></summary>${history.length ? `<ul class="hist">${history.map(r => {
    const place = settingPlace('shared', r.key), name = place ? place.name : 'A setting';
    const what = r.value === '' ? (r.value_text ? esc(r.value_text) : esc(r.value_num)) : `<code>${esc(r.value)}</code> ${r.enabled === false ? 'deleted' : 'added'}`;
    return `<li><span>${esc(name)}: ${what}</span><span class="mut">${esc(r.updated_by)} · ${esc(ui.when(r.ts))}</span></li>`; }).join('')}</ul>` : '<p class="empty">No setting has been changed since install.</p>'}</details>
    <p class="mut">These settings are values the running views read. The queries themselves never change.</p></section>`;
}
function saveBar(s, ui) {
  const n = s.changes().length;
  const changed = [...new Set(s.changes().map(r => (settingPlace('shared', r.key) || { name: 'a setting' }).name))];
  const says = ui.note ? esc(ui.note) : n ? `${n} unsaved ${n === 1 ? 'change' : 'changes'}: ${esc(changed.slice(0, 3).join(', '))}${changed.length > 3 ? ', …' : ''}. Applies to every rule.` : 'A saved change applies to the running views within seconds.';
  return `<div class="savebar"><span class="mut">${says}</span><span class="row gap"><button class="btn" type="button" data-act="discard" ${s.dirty && !ui.saving ? '' : 'disabled'}>Discard</button><button class="btn pri" type="button" data-act="save" ${s.dirty && !ui.saving ? '' : 'disabled'}>Save changes</button></span></div>`;
}

function drawPart(part, s, ui) {
  const body = part.fields.map(f => drawField(f, s, ui)).join('');
  return `<section class="card part${part.id === ui.focus ? ' hit' : ''}" data-sec="${part.id}"><h2>${esc(part.title)}</h2><p class="mut">${esc(part.says || '')}</p>
    <div class="pfields">${body}</div></section>`;
}
function drawField(f, s, ui) {
  const lists = (f.kind === 'list' ? [f] : f.lists || []).map(l => drawList(l, s, ui)).join('');
  if (f.kind === 'list') return lists;
  return `<div class="kind ${f.kind}"><div class="khead"><b>${esc(f.label)}</b>${f.kind === 'except' ? '<span class="tag">Exceptions</span>' : ''}</div>${lists}</div>`;
}

/** One list of values: each value with Edit and Delete, Undo for an unsaved change, Add, and Reset. */
export function drawList(l, s, ui) {
  const L = LISTS[l.key], id = listId(l), all = s.items(l.key, l.only);
  // a value deleted and saved is gone from the list; one deleted in the draft stays, struck, with Undo
  const rows = all.filter(r => r.enabled !== false || s.state(r.key, r.value) === 'deleted');
  // a list is closed to one line until it is opened to edit; one with an unsaved change, or with no value, stays open
  const changed = all.some(r => s.state(r.key, r.value)), editing = ui.open['edit|' + id] || changed || !rows.length || ui.confirm === id || String(ui.editing).startsWith(id + '\u0000');
  const open = ui.open['list|' + id], shown = open ? rows : rows.slice(0, FOLD);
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
    ${L.says ? `<p class="mut">${esc(L.says)}</p>` : ''}`;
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
