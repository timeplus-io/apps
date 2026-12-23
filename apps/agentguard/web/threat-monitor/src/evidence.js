// The finding, as every screen shows it (timeplus-io/apps#127, #129): one row, and under it what
// happened, why it was flagged and what can be done. Pure: strings in, strings out, so the markup
// can be tested without a browser. main.js loads the events and keeps which findings are open.

export const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
/** What an event was to a finding, in plain words (a pattern: first, then; the result is how the call ended). */
export const ROLES = { action: 'The agent did this', first: 'First the agent did this', then: 'Then it did this', result: 'How it ended' };
/** The text of a CIM event that matters. */
export function eventText(r) {
  if (r.event_type === 'user_input') return r.user_message || '';
  if (r.event_type === 'llm_response') return r.assistant_message || '';
  if (r.event_type === 'tool_complete') return r.tool_result || '';
  return r.tool_input || '';
}
/** A sentence built of parts: plain text, { code } in monospace, { b } in bold. */
export const sentenceHTML = parts => parts.map(p => typeof p === 'string' ? esc(p) : p.code !== undefined ? `<code>${esc(p.code)}</code>` : `<b>${esc(p.b)}</b>`).join('');
/**
 * The events of a finding with what each was to it, however the query API hands the tuples over. `evidence` is
 * (action, event_id) from first to last (mv_security_event, #217): one step is the action, or the result when it
 * is a Result; with more, the first is `first` and every later one `then`.
 */
export const evidencePairs = e => {
  const list = (Array.isArray(e.evidence) ? e.evidence : [])
    .map(p => Array.isArray(p) ? { action: p[0], id: p[1] } : { action: p['1'] || p.action, id: p['2'] || p.event_id }).filter(p => p && p.id);
  return list.map((p, i) => ({ id: p.id, action: p.action, role: list.length === 1 ? (p.action === 'result' ? 'result' : 'action') : i === 0 ? 'first' : 'then' }));
};

const SEV = { critical: 'Critical', warning: 'Warning', info: 'Info' };
const domId = key => 'f-' + key.replace(/[^A-Za-z0-9_-]/g, '_');

/**
 * The row of a finding and, when it is open, the row with its detail right after it, so that the
 * two read in order. The row has four parts: caret, severity, the sentence with who under it, and
 * the time (timeplus-io/apps#142): who is not a column, so it can never squeeze the sentence. `v` is what the caller worked out: { key, sentence (parts), who, when, open
 * (the loaded detail or undefined), detail (markup of the open part) }.
 */
export function findingRows(e, v) {
  const open = !!v.open, id = domId(v.key);
  return `<tr class="pick${open ? ' open' : ''}" data-find="${esc(v.key)}" tabindex="0" role="button" aria-expanded="${open}"${open ? ` aria-controls="${id}"` : ''}>` +
    `<td class="caret-cell"><span class="caret" aria-hidden="true">${open ? '▾' : '▸'}</span></td>` +
    `<td class="sev-cell"><span class="badge ${esc(e.severity)}">${SEV[e.severity] || esc(e.severity)}</span></td>` +
    `<td class="say"><div class="txt">${sentenceHTML(v.sentence)}</div><div class="who">${v.who}</div></td><td class="when num">${esc(v.when)}</td></tr>` +
    (open ? `<tr class="evidence" id="${id}"><td></td><td colspan="3">${v.detail}</td></tr>` : '');
}

/** What happened: the events of a finding, oldest first. */
export function timeline(ev, key, when) {
  if (ev.loading) return '<p class="empty">Reading the events…</p>';
  if (!ev.items.length) return '<p class="empty">No event of this finding was found.</p>';
  return `<ol class="timeline">${ev.items.map(i => {
    const raw = ev.raw && ev.raw[i.event_id];
    return `<li class="step ${esc(i.role)}"><span class="dot" aria-hidden="true"></span>
      <div class="step-head"><span class="num">${esc(when(i.ts))}</span><b>${esc(ROLES[i.role] || i.role)}${i.closest ? ' (closest match)' : ''}</b></div>
      <pre>${esc(eventText(i).slice(0, 1500) || '(no text)')}</pre>
      <div class="quiet">${i.tool_name ? esc(i.tool_name) + ' · ' : ''}<button class="link" type="button" data-act="raw" data-key="${esc(key)}" data-id="${esc(i.event_id)}" aria-expanded="${!!raw}">${raw ? 'Hide raw event' : 'Raw event'}</button></div>
      ${raw ? `<pre class="raw">${esc(raw)}</pre>` : ''}</li>`;
  }).join('')}</ol>`;
}

/**
 * The open part of a finding: what happened at the left; why it was flagged and what can be done at the
 * right. `x` holds { why: { signals }, rule (its name), status, search, when }. The rows that decide a
 * finding are on the rule's Settings tab.
 */
export function findingDetail(e, ev, key, x) {
  const st = x.status && x.status.status;
  const decided = st ? `<p class="mut">${st === 'expected' ? 'Allowed as an exception' : 'Reviewed'}${x.status.updated_by ? ' by ' + esc(x.status.updated_by) : ''}${x.status.ts ? ' · ' + esc(x.when(x.status.ts)) : ''}${x.status.note ? '. ' + esc(x.status.note) : ''}</p>` : '';
  return `<div class="exp">
    <section class="happened"><h3>What happened</h3>${ev.note ? `<p class="mut">${esc(ev.note)}</p>` : ''}${timeline(ev, key, x.when)}</section>
    <aside class="side">
      <h3>Why it was flagged</h3>
      <ul class="why">${x.why.signals.map(s => `<li>${esc(s)}</li>`).join('')}</ul>
      <p><a href="#${esc(e.rule_id)}/settings">See the patterns of ${esc(x.rule || 'this rule')} and their severity</a></p>
      <h3>What you can do</h3>${decided}
      <div class="actions">
        ${st ? `<button class="btn" type="button" data-act="reopen" data-key="${esc(key)}">Reopen</button>` : `<button class="btn pri" type="button" data-act="review" data-key="${esc(key)}">Mark as reviewed</button>`}
        <a class="btn" href="../agent-monitor/${esc(x.search)}#s=${encodeURIComponent(e.session_id)}">Open session</a>
      </div>
    </aside></div>`;
}
