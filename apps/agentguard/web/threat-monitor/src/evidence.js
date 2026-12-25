// The finding, as every screen shows it (timeplus-io/apps#127, #129): one row, and under it what
// happened, why it was flagged and what can be done. Pure: strings in, strings out, so the markup
// can be tested without a browser. main.js loads the events and keeps which findings are open.

import { icon } from './icons.js';
export const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
/** What an event of a finding is, in plain words. */
export const said = i => i.event_type === 'user_input' ? 'The user asked' : i.event_type === 'llm_response' ? 'The agent wrote' : i.event_type === 'tool_complete' ? i.role === 'result' ? 'What came back' : 'The agent got this back'
  : commandOf(i) ? 'The agent ran this command' : `The agent called ${i.tool_name || 'a tool'}`;
/** The command of a call, or '' when the call is no command. Claude Code's input is a list of one. */
function commandOf(i) { try { const d = JSON.parse(i.tool_input || ''), c = (Array.isArray(d) && d.length === 1 ? d[0] : d).command; return typeof c === 'string' ? c : Array.isArray(c) ? c.join(' ') : ''; } catch { return ''; } }
/** The text of a CIM event that matters. */
export function eventText(r) {
  if (r.event_type === 'user_input') return r.user_message || '';
  if (r.event_type === 'llm_response') return r.assistant_message || '';
  if (r.event_type === 'tool_complete') return r.tool_result || '';
  return commandOf(r) || r.tool_input || '';
}
/** A sentence built of parts: plain text, { code } in monospace, { b } in bold. A row ends without a full stop. */
export const sentenceHTML = parts => parts.map(p => typeof p === 'string' ? esc(p) : p.code !== undefined ? `<span class="mono">${esc(p.code)}</span>` : `<b>${esc(p.b)}</b>`).join('').replace(/\.$/, '');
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
export const sevChip = sev => `<span class="sev ${esc(sev)}">${SEV[sev] || esc(sev)}</span>`;
const domId = key => 'f-' + key.replace(/[^A-Za-z0-9_-]/g, '_');
const chev = open => `<span class="chev${open ? ' o' : ''}">${icon('chevron', 14)}</span>`;

/**
 * A finding of the list: its row, and when it is open its detail under it. `v` is what the caller worked out:
 * { key, sentence (parts), who (HTML), when, full (the whole time), open, detail (HTML) }.
 */
export function findingRow(e, v) {
  const open = !!v.open, id = domId(v.key);
  return `<div class="fw1" id="${id}"><button type="button" class="fr${open ? ' on' : ''}" data-find="${esc(v.key)}" aria-expanded="${open}"${open ? ` aria-controls="${id}-d"` : ''}>${chev(open)}${sevChip(e.severity)}` +
    `<span class="say"><span class="s">${sentenceHTML(v.sentence)}</span><span class="w">${v.who}</span></span><span class="sm mut at" title="${esc(v.full || '')}">${esc(v.when)}</span></button>${open ? `<div class="fd" id="${id}-d">${v.detail}</div>` : ''}</div>`;
}
/** A finding of a folded list (recorded only, or reviewed): one line, which opens in the same way. */
export function quietRow(e, v) {
  const open = !!v.open, id = domId(v.key);
  return `<div class="fw1" id="${id}"><button type="button" class="ht" data-find="${esc(v.key)}" aria-expanded="${open}"${open ? ` aria-controls="${id}-d"` : ''}><span class="mut" title="${esc(v.full || '')}">${esc(v.when)}</span><span class="say s">${sentenceHTML(v.sentence)}</span><span class="mut">${v.who}</span></button>${open ? `<div class="fd" id="${id}-d">${v.detail}</div>` : ''}</div>`;
}

/** What happened: the events of a finding, oldest first. */
export function timeline(ev, key, clock) {
  if (ev.loading) return '<p class="md mut">Reading the events…</p>';
  if (!ev.items.length) return '<p class="md mut">No event of this finding was found.</p>';
  return ev.items.map(i => {
    const raw = ev.raw && ev.raw[i.event_id];
    return `<div class="ev" id="${esc('e-' + i.event_id)}"><span class="mut">${esc(clock(i.ts))}</span><div class="evb"><span class="between"><span>${esc(said(i))}</span><button class="lnk sm" type="button" data-act="raw" data-key="${esc(key)}" data-id="${esc(i.event_id)}" aria-expanded="${!!raw}">${raw ? 'Hide raw event' : 'Raw event'}</button></span><pre class="pre">${esc(eventText(i).slice(0, 1500) || '(no text)')}</pre>${raw ? `<pre class="pre raw">${esc(raw)}</pre>` : ''}</div></div>`;
  }).join('');
}

/**
 * The open part of a finding: what happened at the left, why it was flagged and what can be done at the right.
 * `x` = { why (rows of finding.js flagged()), status, search, when, clock, href(pattern): where a pattern is defined,
 * can: the rule can be changed so that it leaves this out, fine: null or { opts: [{ id, title, says, more (HTML) }], at } once it is asked }.
 */
export function findingDetail(e, ev, key, x) {
  const f = x.fine, act = (label, what, pri) => `<button class="btn${pri ? ' pri' : ''}" type="button" data-act="${what}" data-key="${esc(key)}">${label}</button>`;
  const choose = f && `<div class="opts" role="radiogroup" aria-label="This is fine">${f.opts.map(o => `<label class="opt${f.opts.length < 2 ? ' one' : ''}">${f.opts.length < 2 ? '' : `<input type="radio" name="fine" id="fine-${o.id}" value="${o.id}" data-fine="${esc(key)}"${o.id === f.at ? ' checked' : ''}>`}<span><b>${esc(o.title)}</b><span class="mut">${esc(o.says)}${o.more ? ' ' + o.more : ''}</span></span></label>`).join('')}</div><div class="bt">${act('See the change', 'finedone', true)}${act('Cancel', 'nofine')}</div>`;
  const st = x.status && x.status.status;
  const decided = st ? `<p class="md mut decided">${st === 'expected' ? 'Allowed as an exception' : 'Reviewed'}${x.status.updated_by ? ' by ' + esc(x.status.updated_by) : ''}${x.status.ts ? ' · ' + esc(x.when(x.status.ts)) : ''}${x.status.note ? '. ' + esc(x.status.note) : ''}</p>` : '';
  // the name of the pattern leads to its definition; its action and its facts are what was seen, not other ways there
  const why = x.why.map(w => `<div class="tn l${w.level}"><span class="ik" title="${{ pattern: 'Pattern', action: 'Action', fact: 'Fact' }[w.kind]}">${icon(w.kind)}</span><span class="g${w.kind === 'fact' ? ' mono' : ''}">${w.kind === 'pattern' ? `<a href="${esc(x.href(w.pattern))}">${esc(w.text)}</a>` : esc(w.text)}</span>${w.value ? `<span class="n mono">${esc(w.value)}</span>` : ''}</div>`).join('');
  return `<div><h3>What happened</h3>${ev.note ? `<p class="md mut">${esc(ev.note)}</p>` : ''}${timeline(ev, key, x.clock)}<a class="lnk" href="../agent-monitor/${esc(x.search)}#s=${encodeURIComponent(e.session_id)}">Open the session</a></div>
    <div class="fdr"><div><h3>Why it was flagged</h3><div class="card why">${why}</div></div>
      <div><h3>What you can do</h3>${decided}${st ? `<div class="bt">${act('Reopen', 'reopen')}</div>` : choose || `<div class="bt">${act('Mark as reviewed', 'review', true)}${x.can ? act('This is fine', 'fine') : ''}</div>`}</div></div>`;
}
