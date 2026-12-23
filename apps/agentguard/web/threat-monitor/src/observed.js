// The Observed list of a rule (timeplus-io/apps#142, #198): one line per row, never wider than its card,
// and a row that opens in place with the full values. Pure: strings in, strings out.
//
// A list is drawn from an `observed` spec (finding.js):
//   cols    { label, w: [wide, medium, narrow] in px (none: the column takes the rest), fold, type, cell }
//           `fold: 1` hides the column in a medium and a narrow card, `fold: 2` in a narrow one; what it
//           held is in the opened row. `type` is 'time' or 'agent'; otherwise `cell(row)` gives
//           { text, sub, tag, mid, mono, num }: the value, a gray addition on the same line, a tag,
//           and whether a long value is cut in the middle so that its end stays readable.
//   id      row -> the key of a row, for the rows that are open
//   detail  row -> [[label, value]]; a value is text, { code }, { agent } or { session }
// The rows are a grid, not a <table>: the opened row spans the list whatever columns are hidden.
import { esc } from './evidence.js';

export const PAGE = 25;

/**
 * A long URL or path in two parts, [head, tail]: the head is cut with an ellipsis, the tail always shows
 * (`https://pypi.org/pypi/agentguard-hermes-plugin/json` reads `https://pypi.org/pyp…-plugin/json` when it
 * does not fit). null for a value that is short or is not one word with slashes.
 */
export function midParts(value) {
  const s = String(value == null ? '' : value);
  if (s.length < 32 || /\s/.test(s) || !s.includes('/')) return null;
  const body = s.replace(/\/+$/, ''), cut = body.lastIndexOf('/');
  let tail = s.slice(cut);
  if (tail.length > 24) tail = s.slice(-24); else if (tail.length < 12) tail = s.slice(-Math.min(20, s.length >> 1));
  return [s.slice(0, s.length - tail.length), tail];
}

const cut = (text, cls = '') => `<span class="cut${cls}" title="${esc(text)}">${esc(text)}</span>`;
function cellHTML(col, r, x) {
  if (col.type === 'time') return `<span class="cut num">${esc(x.when(r.ts))}</span>`;
  if (col.type === 'agent') { const kind = x.agentKind(r.agent_id, r.agent_type); return `<span class="cut" title="${esc(r.agent_id + (kind ? ' · ' + kind : ''))}">${esc(r.agent_id)}${kind ? ` <span class="mut">· ${esc(kind)}</span>` : ''}</span>`; }
  const c = col.cell(r) || {}, text = String(c.text == null ? '' : c.text);
  if (c.tag) return `<span class="badge otag" title="${esc(c.tag)}">${esc(c.tag)}</span>`;
  const parts = c.mid ? midParts(text) : null;
  const main = text === '' ? '' : parts ? `<span class="mid" title="${esc(text)}"><span class="h">${esc(parts[0])}</span><span class="t">${esc(parts[1])}</span></span>` : cut(text, (c.mono ? ' mono' : '') + (c.num ? ' num' : ''));
  return main + (c.sub ? `<span class="osub" title="${esc(c.sub)}">${esc(c.sub)}</span>` : '');
}

/** The grid columns of a list at the three card widths, as the custom properties its rows read. */
export function gridVars(cols) {
  const at = level => cols.filter(c => !(c.fold && c.fold <= level)).map(c => c.w ? `${c.w[Math.min(level, c.w.length - 1)]}px` : 'minmax(0,1fr)').join(' ');
  return `--g0:${at(0)};--g1:${at(1)};--g2:${at(2)}`;
}

function valueHTML(v, x) {
  if (v && typeof v === 'object') {
    if (v.code !== undefined) return `<code>${esc(v.code)}</code>`;
    if (v.agent !== undefined) { const kind = x.agentKind(v.agent, v.type); return esc(v.agent) + (kind ? ` <span class="mut">· ${esc(kind)}</span>` : ''); }
    if (v.session !== undefined) return x.sessionLink(v.session);
  }
  return esc(v);
}
/** The opened row: every value in full, and the first lines of the text of its event (what came back, or what the call holds). */
function detailHTML(spec, r, open, x) {
  const facts = spec.detail(r).filter(([, v]) => v !== '' && v != null);
  const more = !spec.more ? '' : open.loading ? '<p class="empty">Reading what was read…</p>'
    : open.note ? `<p class="mut">${esc(open.note)}</p>`
    : open.excerpt ? `${open.marked ? `<p class="mut">It reads as instructions to an agent (the <a href="#settings/actions">instruction marker</a> of Fetch matched).</p>` : ''}<h3>${open.event_type === 'tool_complete' ? 'What came back' : 'What the call holds'}</h3><pre>${esc(open.excerpt)}</pre>` : '';
  return `<dl class="facts">${facts.map(([k, v]) => `<dt>${esc(k)}</dt><dd>${valueHTML(v, x)}</dd>`).join('')}</dl>${more}`;
}

/**
 * The list. `x` holds { open: { [id]: { loading, excerpt, marked, note } }, shown (how many rows), listKey,
 * when(ts), agentKind(id, type), sessionLink(id) }.
 */
export function observedList(spec, rows, x) {
  if (!rows.length) return '<p class="empty">Nothing in this time range.</p>';
  const cls = c => (c.fold ? ` f${c.fold}` : ''), shown = rows.slice(0, x.shown || PAGE), left = rows.length - shown.length;
  const head = `<div class="orow ohead" role="row">${spec.cols.map(c => `<span role="columnheader" class="ocell${cls(c)}"><span class="cut">${esc(c.label)}</span></span>`).join('')}</div>`;
  const body = shown.map((r, i) => {
    const id = spec.id(r), open = x.open[id], dom = `o-${i}`;
    return `<div class="orow pick${open ? ' open' : ''}" role="row" tabindex="0" data-seen="${esc(id)}" aria-expanded="${!!open}"${open ? ` aria-controls="${dom}"` : ''}>${spec.cols.map(c => `<span role="cell" class="ocell${cls(c)}">${cellHTML(c, r, x)}</span>`).join('')}</div>` +
      (open ? `<div class="odetail" id="${dom}" role="row">${detailHTML(spec, r, open, x)}</div>` : '');
  }).join('');
  const more = left > 0 ? `<button class="btn sm" type="button" data-act="page" data-key="${esc(x.listKey)}">Show ${Math.min(PAGE, left)} more</button><span class="mut">${shown.length} of ${rows.length}</span>` : '';
  return `<div class="olist" role="table" style="${gridVars(spec.cols)}">${head}${body}</div>${more ? `<div class="row gap pager">${more}</div>` : ''}`;
}
