// Screen 1, the live agent monitor: header stats, activity map, fleet timeline, live trace.
import { $, txt, attr, cls, sty, html, keyed, el, CHEV } from './dom.js';
import { esc, mmss, dur, clock, tok, num, pct, span, axis, about } from './fmt.js';
import { BUCKETS, WINDOW_MS, stateOf, isActive, fleetBuckets, weightedMedian, heatAt, newTokens, sortTypes } from './model.js';
import { bucketColumns } from './scale.js';

export const MAX_LANES = 12;
const SPARK = 24, TAIL = 8;
const ST = { 'Operating': 'st-op', 'Thinking': 'st-th', 'Waiting on user': 'st-wa', 'Idle': 'st-id' };
const AGENT_SW = ['m-tool', 'm-run', 'm-llm'];

const total = a => a.reduce((x, y) => x + y, 0);
const spark = (a, kind) => { const v = a.slice(-SPARK), max = Math.max(1e-9, ...v); return `<span class="spark ${kind}" aria-hidden="true">${v.map(x => `<i style="height:${Math.max(4, Math.round(x / max * 100))}%"></i>`).join('')}</span>`; };

/** The sessions the monitor shows at `now`: the most recently active, in a stable order. */
export function visible(fleet, now, win = WINDOW_MS, max = MAX_LANES) {
  const all = [...fleet.sessions.values()].filter(s => s.lastTs >= now - win || s.open.size);
  const top = [...all].sort((a, b) => b.lastTs - a.lastTs).slice(0, Math.max(1, max));
  return { all, list: [...top].sort((a, b) => (a.startTs || a.firstTs) - (b.startTs || b.firstTs) || a.id.localeCompare(b.id)), more: all.length - top.length };
}

/**
 * The line under the lanes when the window has more sessions than lanes (#169): what it says, how many lanes
 * "Show more" adds (0: no button), and whether "Show fewer" goes back to the first MAX_LANES. Null: nothing to say.
 */
export function laneSteps(shown, more, max = MAX_LANES) {
  if (!(more > 0) && shown <= max) return null;
  const all = shown + more;
  return { text: more > 0 ? `${num(shown)} of ${num(all)} sessions shown, the most recently active. The figures above and "Calls by kind" count all of them.` : `All ${num(all)} sessions shown.`,
    add: Math.min(max, Math.max(0, more)), fewer: shown > max };
}

/** A row with a label (plain or a toggle), a strip and a figure on the right. Used for "Calls by kind" and the span lanes. */
function kindRow(base) {
  return {
    make: () => { const e = el(`<div class="${base}"><span class="k"></span><div></div><span class="r"></span></div>`); e._p = [...e.children]; return e; },
    update(e, r) {
      const [k, body, right] = e._p;
      k.className = 'k' + (r.toggle ? ' t' : r.indent ? ' in' : ' p');
      html(k, r.toggle ? `<button class="lane-t" type="button" data-f="${r.key}" data-act="${r.toggle}" aria-expanded="${r.open}" title="Show or hide the breakdown by tool type">${CHEV}<span>${esc(r.label)}</span></button>` : `<span title="${esc(r.label)}">${esc(r.label)}</span>`);
      body.className = r.bodyClass; html(body, r.body);
      if (r.right === undefined) right.hidden = true; else txt(right, r.right);
    }
  };
}

export function createMonitor(ui) {
  const fam = kindRow('g3 fam'), lane = kindRow('sl');
  html($('yt'), [0, 20, 40, 60, 80].map(v => `<span style="bottom:${6 + v / 80 * 88}%">${v}k</span>`).join(''));
  html($('xt'), [0, 5, 10, 15, 20].map(v => `<span style="left:${8 + v / 20 * 84}%">${v === 20 ? '20+' : v}</span>`).join(''));
  html($('grid'), [0, 20, 40, 60, 80].map(v => `<span class="gy" style="bottom:${6 + v / 80 * 88}%"></span>`).join('') + [0, 5, 10, 15, 20].map(v => `<span class="gx" style="left:${8 + v / 20 * 84}%"></span>`).join(''));
  const sum = $('f-sum');
  sum.innerHTML = `<span class="eyebrow">Live trace</span><h3 id="focus-h"></h3><span class="sub" data-p="who"></span><span class="state" data-p="state"></span>` +
    `<div class="col" style="gap:4px"><div class="between sub"><span>Context window</span><span data-p="ctx"></span></div><span class="gauge"><i data-p="bar"></i></span></div>` +
    `<span class="sub num" data-p="rate"></span><a class="btn primary" data-p="open" style="align-self:flex-start">Open full session trace</a>`;
  const P = {}; sum.querySelectorAll('[data-p]').forEach(n => { P[n.dataset.p] = n; });

  // The live trace opens under the lane of the selected session (#169), so the two are read together however long the list is.
  const focus = $('focus'); focus._aside = true;
  const laneOf = id => { const k = $('lanes')._k; return k && k.get(id); };
  /**
   * Select a session, or clear the selection when it is the selected one. From a lane, the lane stays where the
   * pointer is: the trace that closes above it would otherwise move it away. From the map, the lane is brought on screen.
   */
  function select(id, lane) {
    const top = lane && lane.getBoundingClientRect().top;
    ui.pick(id);
    if (lane) { const d = lane.getBoundingClientRect().top - top; if (d) window.scrollBy(0, d); return; }
    const l = ui.sel === id && laneOf(id);
    if (l) { focus.scrollIntoView({ block: 'nearest' }); l.scrollIntoView({ block: 'nearest' }); }
  }

  for (const id of ['fams', 'f-lanes']) $(id).addEventListener('click', e => { const b = e.target.closest('[data-act]'); if (b) ui.toggle(b.dataset.act); });
  $('hide-map').onclick = $('show-map').onclick = () => ui.toggle('mapOpen');
  $('lanes-add').onclick = () => ui.moreLanes(MAX_LANES); $('lanes-less').onclick = () => ui.moreLanes(0);

  let memo = null;
  function render(fleet, now) {
    // 60 buckets over the chosen window; the live trace shows its own, shorter, stretch
    const WIN = ui.winMs, SIZE = WIN / BUCKETS, TRACE_MS = Math.min(ui.traceMs, WIN), tick = Math.floor(now / SIZE), first = tick - BUCKETS + 1;
    const { all, list, more } = visible(fleet, now, WIN, ui.lanes);
    // The buckets change when rows arrive or a bucket boundary passes, not every second.
    const key = [fleet.version, tick, WIN, ui.compact].join('|');
    if (!memo || memo.key !== key || memo.fleet !== fleet) { const b = fleetBuckets(fleet, now, BUCKETS, SIZE); memo = { key, fleet, B: b, C: bucketColumns(b.all, ui.compact) }; }
    const { B, C } = memo;
    // one strip: a cell per bucket, and one narrow cell for each idle stretch that was cut
    const cells = (counts, fails, from = 0) => C.cols.map(c => c.gap ? '<i class="gap"></i>' : `<i class="${c.k < from ? 'cx' : fails && fails[c.k] ? 'cf' : 'c' + heatAt(counts[c.k], SIZE)}"></i>`).join('');
    const info = new Map(list.map(s => {
      const st = stateOf(s, now), from = now - 60000;
      const tcm = s.tools.filter(c => c.start >= from).length, tpm = s.llm.reduce((a, c) => a + (c.ts >= from ? newTokens(c) : 0), 0);
      return [s.id, { st, tcm, tpm, ctx: s.ctx ? Math.min(1, s.ctx / s.ctxLimit) : null }];
    }));
    // no session is selected for the viewer (#157); one that has left the window is not replaced by another
    if (ui.sel && fleet.live && !list.some(s => s.id === ui.sel)) ui.sel = null;

    // ---- header stats: the whole fleet, also the sessions that have no lane
    const from = now - 60000, lastType = new Map(); let lastLLM = 0, lastTools = 0, tpm = 0, active = 0;
    for (const s of all) {
      if (isActive(stateOf(s, now))) active++;
      if (s.lastTs < from && !s.open.size) continue;
      for (const c of s.tools) if (c.start >= from) { lastTools++; lastType.set(c.type, (lastType.get(c.type) || 0) + 1); }
      for (const c of s.llm) if (c.ts >= from) { lastLLM++; tpm += newTokens(c); }
    }
    const fails = total(B.fails), p50 = weightedMedian(B.lat, B.latN);
    const stat = (label, value, bars, kind, bad) => `<div><dt>${label}</dt><dd><span class="v${bad ? ' bad' : ''}">${value}</span>${spark(bars, kind)}</dd></div>`;
    html($('stats'), stat('Active sessions', active + ' of ' + all.length, B.act, '') + stat('Tool calls / min', lastTools, B.calls, 'tool') + stat('New tokens / min', tok(tpm), B.tok, 'acc') +
      stat('LLM latency p50', p50 ? (p50 / 1000).toFixed(1) + ' s' : '–', B.lat, '') + stat('Failed calls, ' + span(WIN), fails, B.fails, 'err', fails > 0));

    // ---- activity map
    $('map').hidden = !ui.mapOpen; $('show-map').hidden = ui.mapOpen;
    let parked = 0;
    keyed($('bubbles'), list, s => s.id, s => {
      const b = el('<button type="button" class="bub"><span aria-hidden="true"></span></button>'); b.onclick = () => select(s.id); return b;
    }, (b, s) => {
      const I = info.get(s.id), run = isActive(I.st), on = s.id === ui.sel, size = Math.round(12 + (I.ctx || 0) * 30);
      const x = run ? 8 + Math.min(20, I.tcm) / 20 * 84 : 8 + (parked++) * 5.5, y = run ? 6 + Math.min(80, I.tpm / 1000) / 80 * 88 : 6;
      // running and selected bubbles carry their session's name (#178); the parked ones only when selected
      b.className = 'bub ' + ST[I.st.state] + (x > 55 ? ' flip' : '') + (run ? '' : ' quiet'); txt(b.firstChild, s.name);
      sty(b, 'left', x + '%'); sty(b, 'bottom', y + '%'); sty(b, 'width', size + 'px'); sty(b, 'height', size + 'px');
      const vals = `${I.tcm} tool calls/min, ${tok(I.tpm)} new tokens/min` + (I.ctx == null ? '' : `, context ${Math.round(I.ctx * 100)}%`);
      attr(b, 'aria-pressed', on); attr(b, 'aria-label', `${s.name} (${s.agent}), ${I.st.state}: ${vals}`); attr(b, 'title', `${s.name} · ${I.st.state} · ${vals}`);
    });
    const mapSelection = $('map-selection');
    const selected = list.find(s => s.id === ui.sel);
    mapSelection.hidden = !selected;
    if (selected) {
      const { tcm, tpm } = info.get(selected.id);
      txt(mapSelection, `${selected.name} · ${tcm} tool calls/min · ${tok(tpm)} new tokens/min`);
    }
    html($('states'), Object.keys(ST).map(n => `<span><i class="st ${ST[n]}" aria-hidden="true"></i>${n} ${list.filter(s => info.get(s.id).st.state === n).length}</span>`).join('') + '<span>Size = context window used</span>');

    // ---- fleet timeline
    const agents = [...B.byAgent.keys()].filter(g => total(B.byAgent.get(g)) > 0), hmax = Math.max(6, ...B.all), cut = C.cols.filter(c => c.gap);
    const idle = c => about((c.to - c.from + 1) * SIZE);
    html($('hist'), C.cols.map(c => c.gap ? `<span class="gap" title="No events for ${idle(c)}"></span>` : '<span>' + agents.map((g, i) => `<i class="${AGENT_SW[Math.min(i, 2)]}" style="height:${B.byAgent.get(g)[c.k] / hmax * 100}%"></i>`).reverse().join('') + '</span>').join(''));
    txt($('hist-label'), 'Fleet events per ' + span(SIZE));
    cls($('time'), 'timeline-paused', ui.paused);
    const ax = $('tl-axis'); cls(ax, 'abs', cut.length > 0);
    const axisEnd = `<span class="n">${ui.paused ? 'Paused' : 'now'}</span>`;
    if (!cut.length) html(ax, axis(WIN, WIN === 604800000 ? 7 : 6).map(l => `<span>${l}</span>`).join('') + axisEnd);
    else { // no even steps on a cut axis: the age of each stretch at its start, and the length of each cut
      let last = -1; const out = [];
      C.cols.forEach((c, i) => {
        if (c.gap) out.push(`<span class="gp" style="left:${pct(c.left + c.width / 2)}" title="No events for ${idle(c)}">⋯</span>`);
        else if ((i === 0 || C.cols[i - 1].gap) && c.left - last > 0.1 && c.left < 0.9) { last = c.left; out.push(`<span style="left:${pct(c.left)}">−${about(now - (first + c.k) * SIZE)}</span>`); }
      });
      html(ax, out.join('') + axisEnd);
    }
    attr($('hist'), 'aria-label', `Fleet events per ${span(SIZE)} over ${span(WIN)}` + (agents.length ? ', by agent: ' + agents.join(', ') : '') + (cut.length ? `; ${cut.length} idle stretches cut` : ''));
    html($('hist-legend'), agents.map((g, i) => `<span><i class="sw ${AGENT_SW[Math.min(i, 2)]}" aria-hidden="true"></i>${esc(g)}</span>`).join(''));
    keyed($('lanes'), list, s => s.id, s => {
      const e = el(`<div class="lane"><button class="g3" type="button">
        <span class="lane-name"><i class="st" aria-hidden="true"></i><span class="nm"></span><span class="ag"></span></span>
        <span class="strip edge"><span class="cells" aria-hidden="true"></span><span class="wait" aria-hidden="true" hidden></span></span>
        <span class="now"><span></span><span></span>${CHEV}</span>
      </button></div>`);
      e._p = { b: e.firstChild, dot: e.querySelector('.st'), nm: e.querySelector('.nm'), ag: e.querySelector('.ag'), cells: e.querySelector('.cells'), wait: e.querySelector('.wait'), now: e.querySelector('.now > span:first-child'), ctx: e.querySelector('.now > span:nth-child(2)') };
      attr(e._p.b, 'aria-controls', 'focus'); e._p.b.onclick = () => select(s.id, e); return e;
    }, (e, s) => {
      const p = e._p, I = info.get(s.id), st = I.st, on = s.id === ui.sel, mine = B.bySession.get(s.id);
      // The name is the session and its agent: the running time and the context share inside the button change every second (#178).
      cls(e, 'on', on); attr(p.b, 'aria-expanded', on); attr(p.b, 'aria-label', `${s.name}, ${s.agent}`); attr(p.b, 'title', s.name + (s.cwd ? ' · ' + s.cwd : ''));
      p.dot.className = 'st ' + ST[st.state]; txt(p.nm, s.name); txt(p.ag, s.agent);
      if (mine) html(p.cells, cells(mine.events, mine.fails, Math.floor(s.firstTs / SIZE) - first));
      const waiting = st.state === 'Waiting on user'; p.wait.hidden = !waiting;
      if (waiting) sty(p.wait, 'left', pct(C.left(st.since / SIZE - first)));
      const what = st.state === 'Operating' ? st.detail : st.state;
      txt(p.now, what + ' · ' + mmss(now - st.since)); attr(p.now, 'title', what);
      txt(p.ctx, 'ctx ' + (I.ctx == null ? '–' : Math.round(I.ctx * 100) + '%'));
    });
    const none = $('no-lanes'); none.hidden = list.length > 0 || more > 0;
    txt(none, ui.emptyText || '');
    const types = sortTypes([...B.byType.keys()].filter(t => total(B.byType.get(t)) > 0));
    const famRows = [{ key: 'llm', label: 'LLM calls', body: cells(B.llm), right: `${lastLLM} · ${total(B.llm)}` },
      { key: 'tools', label: 'Tool calls', toggle: 'openFleet', open: ui.openFleet, body: cells(B.calls), right: `${lastTools} · ${total(B.calls)}` }];
    if (ui.openFleet) for (const t of types) famRows.push({ key: 'ty:' + t, label: t, indent: true, body: cells(B.byType.get(t)), right: `${lastType.get(t) || 0} · ${total(B.byType.get(t))}` });
    for (const r of famRows) r.bodyClass = 'cells edge';
    keyed($('fams'), famRows, r => r.key, fam.make, fam.update);
    const steps = laneSteps(list.length, more), bar = $('lane-more'); bar.hidden = !steps;
    if (steps) {
      txt($('lane-count'), steps.text);
      const add = $('lanes-add'), less = $('lanes-less'); add.hidden = !steps.add; less.hidden = !steps.fewer;
      txt(add, `Show ${steps.add} more`); txt(less, `Show the first ${MAX_LANES}`);
    }
    const note = $('tl-note'); note.hidden = !ui.note; txt(note, ui.note || '');

    // ---- live trace
    const s = list.find(x => x.id === ui.sel); focus.hidden = !s;
    if (!s) return;
    const under = laneOf(s.id); if (under && under.nextElementSibling !== focus) under.after(focus);
    const I = info.get(s.id), st = I.st;
    txt($('focus-h'), s.name); txt(P.who, [s.agent, s.model, s.host].filter(Boolean).join(' · '));
    html(P.state, `<b>${st.state}</b> · ${esc(st.detail)}, ${st.state === 'Operating' ? 'running ' + mmss(now - st.since) : mmss(now - st.since) + (st.state === 'Thinking' ? '' : ' ago')}`);
    txt(P.ctx, I.ctx == null ? 'not reported yet' : `${tok(s.ctx)} of ${tok(s.ctxLimit)} · ${Math.round(I.ctx * 100)}%`); sty(P.bar, 'width', pct(I.ctx || 0));
    txt(P.rate, `${I.tcm} tool calls/min · ${tok(I.tpm)} new tokens/min`); attr(P.open, 'href', '#s=' + encodeURIComponent(s.id));
    html($('f-axis'), axis(TRACE_MS, 4).map(l => `<span>${l}</span>`).join('') + '<span class="n">now</span>');
    const t0 = now - TRACE_MS, mark = (a, b, c) => b <= t0 ? '' : `<i class="${c}" style="left:${pct((a - t0) / TRACE_MS)};width:${pct((Math.min(b, now) - Math.max(a, t0)) / TRACE_MS)}"></i>`;
    const llm = s.llm.map(c => mark(c.ts - c.ms, c.ts, 'm-llm')).join('') + (st.state === 'Thinking' ? mark(st.since, now, 'm-run') : '');
    const tm = new Map();
    for (const c of s.tools) { const m = mark(c.start, c.end || now, !c.end ? 'm-run' : c.ok === false ? 'm-fail' : 'm-tool'); if (m) tm.set(c.type, (tm.get(c.type) || '') + m); }
    const rows = [{ key: 'llm', label: 'LLM call', body: llm }, { key: 'tool', label: 'Tool call', toggle: 'openTrace', open: ui.openTrace, body: [...tm.values()].join('') }];
    if (ui.openTrace) for (const t of sortTypes([...tm.keys()])) rows.push({ key: 'ty:' + t, label: t, indent: true, body: tm.get(t) });
    for (const r of rows) r.bodyClass = 'track edge';
    keyed($('f-lanes'), rows, r => r.key, lane.make, lane.update);
    const ev = s.events.map(e => {
      const c = e.call, running = e.type === 'tool_invoke' && c && !c.end;
      return { ts: e.ts, type: e.type, cls: running ? 'run' : e.type === 'tool_call_failure' ? 'bad' : '', label: e.label, d: running ? mmss(now - c.start) : c && e.type !== 'tool_invoke' ? dur(c.ms) : '' };
    }).concat(s.llm.slice(-TAIL).map(c => ({ ts: c.ts, type: 'llm.call', cls: '', label: c.model || 'LLM call', d: c.ms ? dur(c.ms) : '' })));
    ev.sort((a, b) => b.ts - a.ts);
    html($('f-tail'), '<span class="lbl">Event tail, newest first</span>' + ev.slice(0, TAIL).map(e => `<div class="ev"><span class="t">${clock(e.ts)}</span><span class="ty ${e.cls}">${e.type}</span><span class="l" title="${esc(e.label)}">${esc(e.label)}</span><span class="d">${e.d}</span></div>`).join(''));
  }
  return { render };
}
