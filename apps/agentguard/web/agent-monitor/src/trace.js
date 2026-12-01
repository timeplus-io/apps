// Screen 2, the session trace: whole session, turn waterfall, span detail.
import { $, txt, attr, cls, sty, html, keyed, el, CHEV } from './dom.js';
import { esc, mmss, dur, clock, tok, num, pct, short } from './fmt.js';
import { stateOf, turnsOf, spansOf, foldRows, contextOf, sortTypes } from './model.js';
import { timeScale } from './scale.js';

const ST = { 'Operating': 'st-op', 'Thinking': 'st-th', 'Waiting on user': 'st-wa', 'Idle': 'st-id' };
const markClass = sp => sp.kind === 'llm' ? 'm-llm' : sp.running ? 'm-run' : sp.failed ? 'm-fail' : 'm-tool';
const FAM = { user: 'User', llm: 'LLM', tool: 'Tool' };

/** JSON as the agent sent it, indented when it parses. json_query() wraps an object in an array. */
export function pretty(text) {
  const t = String(text || '');
  try { let v = JSON.parse(t); if (Array.isArray(v) && v.length === 1) v = v[0]; return typeof v === 'string' ? v : JSON.stringify(v, null, 2); } catch { return t; }
}
const cut = (text, total) => { const more = (Number(total) || 0) - String(text || '').length; return pretty(text) + (more > 0 ? `\n… ${num(more)} more characters` : ''); };
const list = text => { try { const v = JSON.parse(text || '[]'); return Array.isArray(v) ? v.map(String) : []; } catch { return []; } };

/** Agents whose plugin says what the model answered in each call: Claude Code from plugin 0.9.0, Codex from 0.4.1. */
export const reportsResponse = s => s.agentType === 'claudecode' || s.agentType === 'codex';
/** Where the response of an LLM call is read from, for the line under the span detail. */
export const responseSource = (s, db) => s.agentType === 'codex' ? `<code>post_model_request</code> row in <code>${esc(db)}.agentguard_cim_event</code>` : `<code>llm_call</code> row in <code>${esc(db)}.agentguard_hook_events</code>`;

/**
 * What one LLM call answered, from the row llmDetailSQL reads (`d` as main.js loads it): extra
 * fields, the tool calls the response asked for and its text.
 * Without a response `asked` is null and `text` says why: the detail then has no boxes, and the reason is a note under the fields.
 */
export function llmResponse(c, s, d) {
  const none = text => ({ fields: [], asked: null, text });
  const codex = s.agentType === 'codex', NOT = 'What the model answered is not reported: ';
  if (!reportsResponse(s)) return none(`${s.agent || 'This agent'} does not report what the model answered in each call. The reply of the turn is shown with its prompt.`);
  if (!d.done) return none('Loading…');
  if (d.error) return none('Could not load: ' + d.error);
  const r = (d.rows || [])[0];
  if (!r) return none(NOT + (codex ? 'this call has no post_model_request row. The row is no longer stored.' : 'this call has no llm_call row. The session reports through OpenTelemetry, or the row is no longer stored.'));
  // Codex has no stop reason: the phase of the response stands in for it, further down.
  const fields = codex ? [['status', (r.status || '–') + (Number(r.attempt) > 1 ? ` · attempt ${r.attempt}` : '')]].concat(r.sub_name ? [['sub-agent', r.sub_name]] : []) : [['stop_reason', r.stop_reason || '–']];
  if (codex && r.status && r.status !== 'completed') return { row: r, fields, asked: null, text: `This attempt ${r.status === 'failed' ? 'failed' : 'was ' + r.status}, so it has no response` + (r.error ? ': ' + r.error : '') + '. When Codex sends the request again, that is the next LLM call.' };
  if (r.text_chars == null || r.text_chars === '') return { row: r, fields, asked: null, text: NOT + (codex ? 'the row comes from a Codex plugin older than 0.4.1, the request is a compaction, or the plugin could not read the Codex session file.' : 'the row comes from a Claude Code plugin older than 0.9.0.') };
  const names = list(r.tool_names), ids = list(r.tool_ids), chars = Number(r.text_chars) || 0;
  if (codex) fields.push(['response.phase', r.phase || '–']);
  fields.push(['response.tool_calls', names.length ? names.join(', ') : 'none'], ['response.text_chars', num(chars)]);
  if (codex) { const set = [r.effort && 'effort ' + r.effort, r.summary && 'summary ' + r.summary].filter(Boolean); if (set.length) fields.push(['request', set.join(' · ')]); }
  if (r.thinking_tokens) fields.push(['response.thinking', `${num(r.thinking_tokens)} tokens` + (r.thinking_ms ? ' · ' + dur(r.thinking_ms) : '')]);
  const req = codex ? [] : [r.effort && 'effort ' + r.effort, r.thinking && 'thinking ' + r.thinking, r.max_tokens && 'max ' + num(r.max_tokens) + ' tokens'].filter(Boolean);
  if (req.length) fields.push(['request', req.join(' · ')]);
  if (r.query_source) fields.push(['request.query_source', r.query_source]);
  if (r.write_1h || r.write_5m) fields.push(['cache write, 1 h / 5 min', `${num(r.write_1h)} / ${num(r.write_5m)}`]);
  if (r.message_id) fields.push(['message_id', r.message_id]);
  const more = chars - String(r.text).length;
  return { row: r, fields, asked: names.length ? names.map((n, i) => n + (ids[i] ? '   ' + ids[i] : '')).join('\n') : '(none)',
    text: r.text ? r.text + (more > 0 ? `\n… ${num(more)} more characters` : '') : chars ? `Not sent: this deployment has AGENTGUARD_LLM_CONTENT=false. The response had ${num(chars)} characters of text.` : names.length ? '(no text: the response is tool calls only)' : '(no text)' };
}

/** The detail panel's content for a waterfall row: { title, status, tone, fields, inLabel, input, outLabel, output }. */
export function detailOf(row, s, ctx) {
  const { now, db, lines, load } = ctx;
  if (row.group) {
    const t = row.spans, failed = t.filter(x => x.failed).length, total = t.reduce((a, x) => a + (x.end - x.start), 0);
    return { title: `${t[0].ref.tool} ×${t.length}`, status: `${t.length} calls folded · ${dur(total)} in total` + (failed ? ` · ${failed} failed` : ''), tone: failed ? 'bad' : '',
      fields: [['tool_name', t[0].ref.tool], ['tool type', t[0].ref.type], ['calls', t.length], ['failed', failed], ['first event_time', clock(t[0].start)], ['last event_time', clock(t[t.length - 1].start)], ['longest call', dur(Math.max(...t.map(x => x.end - x.start)))]],
      inLabel: 'tool_input, one line per call', input: t.map(x => (x.ref.arg || x.label) + (x.failed ? '   (failed)' : x.running ? '   (running)' : '')).join('\n'),
      outLabel: 'Between these calls', output: (row.all.length - t.length) + ' LLM calls' };
  }
  const sp = row.span, c = sp.ref;
  if (sp.kind === 'user') return { title: 'User prompt', status: 'Received · ' + clock(sp.start), tone: '',
    fields: [['event_type', 'user_input'], ['event_time', clock(sp.start)], ['session_id', s.id]],
    inLabel: 'user_message', input: c.text || '(empty)',
    outLabel: c.reply ? 'assistant_message, at the end of the turn' : 'What followed', output: c.reply || (c.replyTs ? '(empty reply)' : `${lines} spans in this turn. The reply text arrives once, with llm_response at the end of the turn.`) };
  if (sp.kind === 'llm') {
    const a = llmResponse(c, s, reportsResponse(s) ? load(c, 'llm', s.agentType) : {}), sub = (a.row || {}).sub_name;
    const st = (a.row || {}).status, ended = !st || st === 'completed' ? 'Completed' : st === 'failed' ? 'Failed' : st[0].toUpperCase() + st.slice(1); // a Codex attempt can fail or be cancelled
    return { title: 'LLM call · ' + (c.model || 'model not reported'), status: ended + ' · ' + (c.ms ? dur(c.ms) : 'latency not reported'), tone: st === 'failed' ? 'bad' : '',
      fields: [['metric', 'llm.call'], ['tags.model', c.model || '–'], ['tags.provider', c.provider || '–'], ['event_time', clock(c.ts) + ' (response)'], ['llm.input_tokens', num(c.in)], ['llm.output_tokens', num(c.out)],
        ['llm.cache_read_tokens', num(c.cr)], ['llm.cache_write_tokens', num(c.cw)], ['llm.latency_ms', c.ms ? num(c.ms) : '–'], ['context used', num(contextOf(s, c))]].concat(c.side ? [['sub-agent', sub || 'yes']] : [], a.fields),
      ...(a.asked === null ? { inLabel: '', input: '', outLabel: '', output: '', note: a.text }
        : { inLabel: 'response.tool_calls, the tool calls this response asked for', input: a.asked, outLabel: 'response.text', output: a.text }) };
  }
  const d = load(c), rows = d.rows || [], inv = rows.find(r => r.event_type === 'tool_invoke') || rows[0], done = rows.find(r => r.event_type === 'tool_complete');
  const wait = d.error ? 'Could not load: ' + d.error : 'Loading…';
  return { title: sp.label, tone: sp.running ? 'run' : sp.failed ? 'bad' : '',
    status: sp.running ? 'Running · ' + mmss(now - sp.start) : sp.failed ? 'Failed · ' + dur(c.ms) : c.lost ? 'No result reported · ended with the turn' : 'Completed · ' + dur(c.ms),
    fields: [['event_type', sp.running || c.lost ? 'tool_invoke' : 'tool_invoke → tool_complete'], ['raw_hook_name', rows.length ? [...new Set(rows.map(r => r.raw_hook_name))].join(' → ') : '…'],
      ['tool_name', c.tool], ['tool type', c.type], ['event_time', clock(c.start)], ['tool_success', sp.running ? 'pending' : c.lost ? 'not reported' : String(c.ok)],
      ['tool_duration_ms', sp.running ? 'pending' : c.lost ? '–' : num(c.ms)]].concat(c.sub ? [['sub-agent', c.sub]] : []),
    inLabel: 'tool_input', input: inv ? cut(inv.tool_input, inv.input_chars) : d.done ? c.arg : wait,
    outLabel: 'tool_result', output: sp.running ? 'Waiting for the call to return…' : done ? cut(done.tool_result, done.result_chars) || '(empty)' : c.lost ? 'The call did not report a result.' : d.done ? '(not stored)' : wait };
}

/** The cut stretches of a scale as strips over a plot, and their lengths for the axis row. */
const strips = sc => sc.breaks.map(b => `<i class="brk" style="left:${pct(b.left)};width:${pct(b.width)}" title="Nothing for ${dur(b.to - b.from)}"></i>`).join('');
/** The length is written where there is room for it; a cut that is close to the previous label shows the mark alone. */
const cutLabels = sc => { let last = -1; return sc.breaks.map(b => {
  const x = b.left + b.width / 2, room = x - last > 0.1 && x > 0.06 && x < 0.9; if (room) last = x;
  return `<span class="gp" style="left:${pct(x)}" title="Nothing for ${dur(b.to - b.from)}">⋯${room ? ' ' + dur(b.to - b.from) : ''}</span>`;
}).join(''); };

export function createTrace(ui) {
  const det = $('detail');
  det.innerHTML = `<div class="col" style="gap:4px"><span class="eyebrow">Span detail</span><h2 id="sp-h"></h2><span class="status" data-p="status"></span></div><dl data-p="fields"></dl>` +
    `<div class="col" style="gap:6px"><span class="lbl" data-p="inl"></span><pre data-p="in"></pre></div><div class="col" style="gap:6px"><span class="lbl" data-p="outl"></span><pre data-p="out"></pre></div><p class="sub" style="margin:0" data-p="src"></p>`;
  const P = {}; det.querySelectorAll('[data-p]').forEach(n => { P[n.dataset.p] = n; });
  $('r-names').addEventListener('click', e => { if (e.target.closest('[data-act]')) ui.toggle('openTools'); });

  // ---- range slider under the whole-session view (issue #94) ----
  // `ui.view` is the selected range as { a, b } in epoch ms; b = null follows the end of the session,
  // and view = null shows all of it. Positions on the strip are those of the overview scale `ov`.
  const brush = $('brush'), B = { marks: brush.querySelector('.bm'), l: brush.querySelector('.bd.l'), r: brush.querySelector('.bd.r'), w: brush.querySelector('.bw'),
    a: brush.querySelector('.bh.a'), b: brush.querySelector('.bh.b'), la: brush.querySelector('.bl.a'), lb: brush.querySelector('.bl.b') };
  let ov = null, pa = 0, pb = 1; const MIN = 0.012;
  const setRange = (x, y) => { // positions 0..1 on the strip
    x = Math.max(0, Math.min(1 - MIN, x)); y = Math.max(x + MIN, Math.min(1, y));
    ui.view = x <= 0.001 && y >= 0.999 ? null : { a: ov.inv(x), b: y >= 0.999 ? null : ov.inv(y) };
    ui.redraw();
  };
  const drag = (node, move) => node.addEventListener('pointerdown', e => {
    if (!ov || e.button) return;
    e.preventDefault(); e.stopPropagation(); node.setPointerCapture(e.pointerId); node.focus && node.focus();
    const box = brush.getBoundingClientRect(), at = ev => (ev.clientX - box.left) / box.width, x0 = at(e), a0 = pa, b0 = pb;
    const on = ev => move(at(ev), x0, a0, b0), off = () => { node.removeEventListener('pointermove', on); node.removeEventListener('pointerup', off); node.removeEventListener('pointercancel', off); };
    node.addEventListener('pointermove', on); node.addEventListener('pointerup', off); node.addEventListener('pointercancel', off);
  });
  drag(B.a, x => setRange(Math.min(x, pb - MIN), pb));
  drag(B.b, x => setRange(pa, Math.max(x, pa + MIN)));
  drag(B.w, (x, x0, a0, b0) => { const w = b0 - a0, a = Math.max(0, Math.min(1 - w, a0 + x - x0)); setRange(a, a + w); }); // move the window, keep its length
  const keys = (node, end) => node.addEventListener('keydown', e => {
    const step = (e.shiftKey ? 0.1 : 0.01) * (e.key === 'ArrowLeft' || e.key === 'ArrowDown' ? -1 : e.key === 'ArrowRight' || e.key === 'ArrowUp' ? 1 : 0);
    if (!ov || (!step && e.key !== 'Home' && e.key !== 'End')) return;
    e.preventDefault();
    if (end === 'a') setRange(e.key === 'Home' ? 0 : e.key === 'End' ? pb - MIN : Math.min(pa + step, pb - MIN), pb);
    else setRange(pa, e.key === 'End' ? 1 : e.key === 'Home' ? pa + MIN : Math.max(pb + step, pa + MIN));
  });
  keys(B.a, 'a'); keys(B.b, 'b');
  $('zoom-all').onclick = () => { ui.view = null; ui.redraw(); };

  function render(s, now, db) {
    for (const id of ['river-h', 't-now', 't-meta', 'wf-h', 'wf-sub']) $(id).hidden = !s;
    if (!s) { txt($('t-name'), ui.traceText || 'Loading session…'); det.hidden = true; $('wf').hidden = true; return; }
    det.hidden = false; $('wf').hidden = false;
    const st = stateOf(s, now), turns = turnsOf(s, now);
    txt($('t-name'), s.name);
    html($('t-now'), `<i class="st ${ST[st.state]}" aria-hidden="true"></i>${st.state} · ${esc(st.detail)} · ${st.state === 'Operating' ? 'running ' : ''}${mmss(now - st.since)}`);
    html($('t-meta'), [[s.agent, s.model].filter(Boolean).join(' · '), s.host, s.cwd, 'started ' + clock(s.startTs || s.firstTs),
      `${s.prompts.length} turns · ${s.tools.length} tool calls · ${s.llm.length} LLM calls`].filter(Boolean).map(x => `<span>${esc(x)}</span>`).join(''));

    // ---- whole session
    const still = !s.ended, T0 = turns[0].start, T1 = Math.max(T0 + 1000, s.ended ? s.lastTs : now);
    // what counts as activity: prompts, LLM calls, tool calls, and the model working right now
    const busy = s.prompts.map(p => [p.ts, p.ts]).concat(s.llm.map(c => [c.ts - c.ms, c.ts]), s.tools.map(c => [c.start, c.end || now]), s.prompts.filter(p => p.replyTs).map(p => [p.replyTs, p.replyTs]));
    if (st.state === 'Thinking') busy.push([st.since, now]);
    ov = timeScale(T0, T1, busy, ui.compact); // the whole session: the scale of the slider, and of the lanes when nothing is selected
    // the selected range [V0, V1]; its right end follows the session while the handle rests at the end
    let V0 = T0, V1 = T1;
    if (ui.view) { V0 = Math.max(T0, Math.min(ui.view.a, T1 - 1000)); V1 = ui.view.b == null ? T1 : Math.max(V0 + 1000, Math.min(ui.view.b, T1)); }
    const zoomed = V0 > T0 || V1 < T1, toEnd = V1 >= T1, inView = (a, b = a) => b >= V0 && a <= V1;
    // a pause that is small against the session can be large against the selected range, so the range is cut on its own
    const sc = zoomed ? timeScale(V0, V1, busy.filter(([a, b]) => inView(a, b)).map(([a, b]) => [Math.max(a, V0), Math.min(b, V1)]), ui.compact) : ov;
    const at = t => pct(sc.pos(t)), wide = (a, b) => pct(sc.pos(b) - sc.pos(a));
    const endText = still && toEnd ? 'now' : clock(V1, false);
    txt($('river-h'), (zoomed ? `Part of the session, ${clock(V0, false)} to ${endText}` : `Whole session, ${clock(T0, false)} to ${endText}`) + (sc.breaks.length ? ` · ${sc.breaks.length} idle ${sc.breaks.length === 1 ? 'stretch' : 'stretches'} cut` : ''));
    const cur = turns.find(t => t.n === ui.turn) || turns[turns.length - 1], isLast = cur === turns[turns.length - 1];
    keyed($('turns'), turns.filter(t => t.end > V0 && t.start < V1), t => t.n, t => { const b = el('<button type="button"></button>'); b.onclick = () => ui.pickTurn(t.n); return b; }, (b, t) => {
      const share = sc.pos(Math.min(t.end, V1)) - sc.pos(Math.max(t.start, V0));
      sty(b, 'flex', `${Math.max(1, Math.round(share * 10000))} 1 0`); txt(b, share > 0.025 ? (t.n || '·') : '');
      attr(b, 'aria-pressed', t === cur); attr(b, 'aria-label', (t.n ? 'Turn ' + t.n : 'Before the first prompt') + (t === turns[turns.length - 1] && !s.ended ? ', latest' : ''));
      attr(b, 'title', t.prompt ? `Turn ${t.n}: ${short(t.prompt.text, 120)}` : 'Before the first prompt in the loaded range');
    });
    const llmMark = c => `<i class="m-llm" style="left:${at(c.ts - c.ms)};width:${wide(c.ts - c.ms, c.ts)}"></i>`, toolClass = c => !c.end ? 'm-run' : c.ok === false ? 'm-fail' : 'm-tool';
    const lanes = { user: s.prompts.filter(p => inView(p.ts)).map(p => `<i class="m-tool" style="left:${at(p.ts)}"></i>`).join(''), llm: s.llm.filter(c => inView(c.ts - c.ms, c.ts)).map(llmMark).join('') };
    const byType = new Map();
    for (const c of s.tools) if (inView(c.start, c.end || now)) byType.set(c.type, (byType.get(c.type) || '') + `<i class="${toolClass(c)}" style="left:${at(c.start)};width:${wide(c.start, c.end || now)}"></i>`);
    const types = ui.openTools ? sortTypes([...byType.keys()]) : [];
    html($('r-names'), `<span class="tt">Turns</span><span>User</span><span>LLM call</span><span class="t"><button class="lane-t" type="button" data-f="tools" data-act="openTools" aria-expanded="${ui.openTools}" title="Show or hide the breakdown by tool type">${CHEV}<span>Tool call</span></button></span>` +
      types.map(t => `<span class="in"><span title="${esc(t)}">${esc(t)}</span></span>`).join('') + `<span class="cx2"><span>Context window</span><em>tokens, of ${tok(s.ctxLimit)}</em></span>`);
    html($('r-lanes'), [lanes.user, lanes.llm, [...byType.values()].join(''), ...types.map(t => byType.get(t))].map(m => `<div class="rl" aria-hidden="true">${m}</div>`).join(''));
    html($('r-breaks'), strips(sc));
    const main = s.llm.filter(c => !c.side), top = main.reduce((a, c) => Math.max(a, contextOf(s, c)), 0);
    html($('ctx'), `<span class="lim"></span><span class="lt">${tok(s.ctxLimit)} limit</span>` + main.filter(c => inView(c.ts)).map(c => { const v = contextOf(s, c) / s.ctxLimit; return `<i${v > 0.8 ? ' class="hi"' : ''} style="left:${at(c.ts)};height:${pct(v)}"></i>`; }).join('') +
      s.compactions.filter(t => inView(t)).map(t => `<i class="cp" style="left:${at(t)}" title="Compaction at ${clock(t)}"></i>`).join('') + (s.ctx && toEnd ? `<span class="cur" style="bottom:${pct(Math.min(0.85, s.ctx / s.ctxLimit))}">${tok(s.ctx)}</span>` : ''));
    attr($('ctx'), 'aria-label', main.length ? `Context window per LLM call: highest ${tok(top)}, now ${tok(s.ctx)} of ${tok(s.ctxLimit)}` + (s.compactions.length ? `, compacted ${s.compactions.length} times` : '') : 'No LLM calls reported yet');
    const band = $('band'); band.hidden = !(cur.end > V0 && cur.start < V1);
    sty(band, 'left', at(Math.max(cur.start, V0))); sty(band, 'width', wide(Math.max(cur.start, V0), Math.min(cur.end, V1)));
    const ax = $('r-axis'), endLabel = still && toEnd ? '<span class="n">now</span>' : `<span${sc.breaks.length ? ' class="n"' : ''}>${clock(V1, V1 - V0 < 600000)}</span>`;
    cls(ax, 'abs', sc.breaks.length > 0);
    if (!sc.breaks.length) html(ax, [0, 0.2, 0.4, 0.6, 0.8].map(f => `<span>${clock(V0 + (V1 - V0) * f, V1 - V0 < 600000)}</span>`).join('') + endLabel);
    else { // a cut axis has no even steps: the clock time where each stretch starts, and the length of each cut
      let last = -1; const out = [];
      for (const r of sc.runs) if (r.left - last > 0.07 && r.left < 0.93) { last = r.left; out.push(`<span style="left:${pct(r.left)}">${clock(r.from, false)}</span>`); }
      html(ax, out.join('') + endLabel);
    }
    html($('r-cuts'), cutLabels(sc)); $('r-cuts').hidden = !sc.breaks.length;

    // the slider: the whole session small, and the selected range on it
    pa = zoomed ? ov.pos(V0) : 0; pb = zoomed && !toEnd ? ov.pos(V1) : 1;
    html(B.marks, s.llm.map(c => `<i class="m-llm" style="left:${pct(ov.pos(c.ts - c.ms))};width:${pct(ov.pos(c.ts) - ov.pos(c.ts - c.ms))}"></i>`).join('') +
      s.tools.map(c => `<i class="${toolClass(c)}" style="left:${pct(ov.pos(c.start))};width:${pct(ov.pos(c.end || now) - ov.pos(c.start))}"></i>`).join('') + strips(ov));
    sty(B.l, 'width', pct(pa)); sty(B.r, 'left', pct(pb)); sty(B.w, 'left', pct(pa)); sty(B.w, 'width', pct(pb - pa));
    const ta = clock(V0, false), tb = still && toEnd ? 'now' : clock(V1, false);
    txt(B.la, ta); txt(B.lb, tb); cls(B.la, 'in', pa < 0.07); cls(B.lb, 'in', pb > 0.93);
    sty(B.la, 'right', pct(1 - pa)); sty(B.lb, 'left', pct(pb));
    for (const [h, p, t, name] of [[B.a, pa, ta, 'Start of the range'], [B.b, pb, tb, 'End of the range']]) { attr(h, 'aria-valuenow', Math.round(p * 100)); attr(h, 'aria-valuetext', t); attr(h, 'aria-label', name); }
    $('zoom-all').hidden = !zoomed;

    // ---- turn waterfall
    const spans = spansOf(s, cur, now, isLast), rows = foldRows(spans, ui.openGroups);
    const live = isLast && !s.ended && st.state !== 'Idle';
    const t1 = Math.max(cur.start + 1000, live ? now : spans.reduce((a, x) => Math.max(a, x.end), cur.start)), span = t1 - cur.start;
    const wbusy = spans.map(x => [x.start, x.end]); if (live && st.state === 'Thinking') wbusy.push([st.since, now]);
    const ws = timeScale(cur.start, t1, wbusy, ui.compact), rel = t => ws.pos(t);
    txt($('wf-h'), `${cur.n ? `Turn ${cur.n} of ${s.prompts.length}` : 'Before the first prompt'} · ${spans.length} spans in ${rows.length} lines · ${dur(span)}${live ? ' so far' : ''}`);
    txt($('wf-sub'), (cur.prompt ? `User asked: “${short(cur.prompt.text, 220)}” ` : '') + 'Select a span to inspect it. A tool call is indented under the LLM call that asked for it, when the agent reports that.' + (s.agentType === 'codex' ? ' A Codex shell command has an id of its own, so it is placed by time: under the last LLM call of the same agent that began before it.' : '') + ' Three or more calls to the same tool in a row are folded into one line; select it to unfold.');
    const wa = $('wf-axis'); cls(wa, 'abs', ws.breaks.length > 0);
    html(wa, ws.breaks.length ? `<span>0</span>${cutLabels(ws)}<span class="n">${dur(span)}</span>` : [0, 0.25, 0.5, 0.75, 1].map(f => `<span>${f ? dur(span * f) : '0'}</span>`).join(''));
    html($('wf-breaks'), strips(ws));
    const selKey = rows.some(r => r.key === ui.spanKey) ? ui.spanKey : rows.length ? rows[rows.length - 1].key : null;
    const seg = x => `<i class="${markClass(x)}" style="left:${pct(rel(x.start))};width:${pct(rel(x.end) - rel(x.start))}"></i>`;
    keyed($('spans'), rows, r => r.key, r => {
      const b = el(`<button type="button" class="sp"><span class="n"><span class="f"></span><span class="t"></span></span><span class="bar"><span></span><em></em></span></button>`);
      b._p = { n: b.firstChild, f: b.querySelector('.f'), t: b.querySelector('.t'), segs: b.querySelector('.bar span'), em: b.querySelector('em') };
      b.onclick = () => ui.pickSpan(b._key, b._group); return b;
    }, (b, r) => {
      const p = b._p; b._key = r.key; b._group = !!r.group;
      attr(b, 'aria-pressed', r.key === selKey); cls(b, 'grp', r.group); cls(b, 'mem', r.member);
      cls(b, 'kid', !!(r.group ? r.spans[0].parent : r.span.parent)); // asked for by the LLM call above it
      let l, e, text;
      if (r.group) {
        const t = r.spans, failed = t.filter(x => x.failed).length;
        attr(b, 'aria-expanded', r.open); if (!p.chev) { p.n.insertAdjacentHTML('afterbegin', CHEV); p.chev = true; }
        txt(p.f, 'Tool'); txt(p.t, `${t[0].ref.tool} ×${t.length}`); html(p.segs, t.map(seg).join(''));
        l = rel(t[0].start); e = rel(t[t.length - 1].end); text = `${t.length} calls · ${dur(t.reduce((a, x) => a + (x.end - x.start), 0))}` + (failed ? ` · ${failed} failed` : '');
      } else {
        const x = r.span;
        txt(p.f, FAM[x.kind]); txt(p.t, x.label); attr(p.t, 'title', x.label); html(p.segs, seg(x));
        l = rel(x.start); e = rel(x.end); text = x.kind === 'user' ? clock(x.start) : x.running ? 'running ' + mmss(now - x.start) : x.failed ? 'failed · ' + dur(x.end - x.start) : dur(x.end - x.start);
      }
      txt(p.em, text);
      if (e > 0.8) { sty(p.em, 'left', 'auto'); sty(p.em, 'right', pct(1 - l)); } else { sty(p.em, 'right', 'auto'); sty(p.em, 'left', pct(e)); }
    });

    // ---- span detail
    const row = rows.find(r => r.key === selKey);
    if (!row) { txt($('sp-h'), 'No spans in this turn yet'); for (const k of ['status', 'inl', 'outl', 'src']) txt(P[k], ''); html(P.fields, ''); P.in.hidden = P.out.hidden = true; return; }
    const d = detailOf(row, s, { now, db, lines: Math.max(0, spans.length - 1), load: ui.loadDetail });
    P.in.hidden = P.out.hidden = false; P.in.parentNode.hidden = !d.inLabel; P.out.parentNode.hidden = !d.outLabel; // no box for what was not reported
    txt($('sp-h'), d.title); txt(P.status, d.status); P.status.className = 'status ' + d.tone;
    html(P.fields, d.fields.map(([k, v]) => `<dt>${esc(k)}</dt><dd>${esc(v)}</dd>`).join(''));
    txt(P.inl, d.inLabel); txt(P.in, d.input); txt(P.outl, d.outLabel); txt(P.out, d.output);
    html(P.src, (d.note ? esc(d.note) + ' ' : '') + `Tool calls and prompts come from <code>${esc(db)}.agentguard_cim_event</code>; LLM calls come from <code>${esc(db)}.agentguard_cim_metrics</code>` + (d.note ? '.' : `, and what a call answered from its ${responseSource(s, db)}.`));
  }
  return { render };
}
