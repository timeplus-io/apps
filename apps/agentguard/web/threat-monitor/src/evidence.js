// A finding's evidence, shown inline under its row (timeplus-io/apps#127). Pure: strings in,
// strings out, so the markup can be tested without a browser. main.js loads the events and keeps
// which findings are open.
import { ROLES, eventText } from './rules.js';

export const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

/**
 * What names a finding: its rule, session, time and tool (and the id of its event, when it has
 * one). Not its place in the list: a finding stays open when the list is read again and newer
 * findings push it down.
 */
export const findingKey = (rule, e) => [rule, e.session_id, e.ts, e.tool_name || '', e.event_id || ''].join('|');

/** The (role, event id) pairs of a finding, however the query API hands the tuples over. */
export const evidencePairs = e => (Array.isArray(e.evidence) ? e.evidence : [])
  .map(p => Array.isArray(p) ? { role: p[0], id: p[1] } : { role: p['1'] || p.role, id: p['2'] || p.event_id }).filter(p => p && p.id);

const CARET = open => `<span class="caret" aria-hidden="true">${open ? '▾' : '▸'}</span>`;

/**
 * The row of a finding and, when it is open, the row with its evidence right after it, so that
 * the two read in order. `cells` is the markup of the finding's own cells; `ev` is what is known
 * of its evidence (undefined when closed).
 */
export function findingRows(cells, key, ev, columns, ctx) {
  const open = !!ev, id = 'ev-' + key.replace(/[^A-Za-z0-9_-]/g, '_');
  return `<tr class="pick${open ? ' open' : ''}" data-find="${esc(key)}" tabindex="0" role="button" aria-expanded="${open}"${open ? ` aria-controls="${id}"` : ''}><td class="caret-cell">${CARET(open)}</td>${cells}</tr>` +
    (open ? `<tr class="evidence" id="${id}"><td></td><td colspan="${columns}">${evidenceBlock(ev, key, ctx)}</td></tr>` : '');
}

/** The evidence of one finding: a summary line, a note when it applies, and the timeline. */
export function evidenceBlock(ev, key, { when, search }) {
  const e = ev.finding;
  if (ev.loading) return `<div class="ev-box"><p class="empty">Reading the events…</p></div>`;
  const entries = ev.items.map(i => {
    const raw = ev.raw && ev.raw[i.event_id];
    return `<li class="ev ${esc(i.role)}">
      <div class="ev-head"><span class="row gap"><span class="num">${esc(when(i.ts))}</span><span class="badge ${i.role === 'sink' || i.role === 'leaves' ? 'critical' : i.role === 'source' ? 'warning' : 'info'}">${esc(ROLES[i.role] || i.role)}${i.closest ? ' (closest match)' : ''}</span>
        <span class="mut">${esc(i.event_type)}${i.tool_name ? ' · ' + esc(i.tool_name) : ''}</span></span>
        <span class="row gap"><code class="mut" title="event id">${esc(i.event_id)}</code><button class="btn sm" type="button" data-act="raw" data-key="${esc(key)}" data-id="${esc(i.event_id)}" aria-expanded="${!!raw}">${raw ? 'Hide raw event' : 'View raw CIM event'}</button></span></div>
      <pre>${esc(eventText(i, i.role).slice(0, 1500) || '(no text)')}</pre>
      ${raw ? `<pre class="raw">${esc(raw)}</pre>` : ''}</li>`;
  }).join('');
  return `<div class="ev-box"><div class="between"><p><span class="strong">${esc(e.message)}</span> <span class="mut">· ${esc(when(e.ts))} · ${ev.items.length} ${ev.items.length === 1 ? 'event' : 'events'}</span></p>
      <a href="../agent-monitor/${esc(search)}#s=${encodeURIComponent(e.session_id)}">Open session in Agent Monitor</a></div>
    ${ev.note ? `<p class="mut">${esc(ev.note)}</p>` : ''}
    ${ev.items.length ? `<ol class="timeline">${entries}</ol>` : '<p class="empty">No event of this finding was found.</p>'}</div>`;
}
