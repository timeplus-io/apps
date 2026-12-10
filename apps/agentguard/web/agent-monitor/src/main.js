// App wiring: context from the console -> streaming queries -> Fleet -> the two views.
// The monitor's three queries cover the chosen window of every session. Opening a session
// (#s=<session id>, or #s=<session id>&t=<turn>) swaps them for the same three queries on that session alone, over the window or 24 hours:
// a browser allows six HTTP/1.1 connections to one host, and each streaming query holds one.
import { getContext, onContextChange } from '../../agent-rooms/vendor/tp-context.js';
import { follow, runQuery } from '../../agent-rooms/src/timeplus.js';
import { eventsSQL, metricsSQL, hooksSQL, detailSQL, llmDetailSQL, validSession, lastTurnSQL, sessionBucketsSQL, toolBucketsSQL, llmBucketsSQL, contextSQL } from './queries.js';
import { Fleet, byTime, BUCKETS } from './model.js';
import { createMonitor, MAX_LANES } from './monitor.js';
import { createTrace } from './trace.js';
import { createSummary } from './summary.js';
import { createAsk } from './ask.js';
import { getStatus } from './tabby.js';
import { $, txt, html } from './dom.js';
import { esc, clock, span, num } from './fmt.js';

const cfg = getContext({ db: 'ag', theme: 'light' });
onContextChange(() => {}); // the helper keeps <html data-theme> current; the styles follow by themselves

const WINDOWS = [15, 30, 60, 180, 360, 720, 1440, 4320, 10080], TRACE_WINDOWS = [2, 4, 10, 20, 60], SESSION_MS = 86400000; // minutes; a session trace loads at least 24 hours
const DETAIL_MS = 3600000, ROW_LIMIT = 40000; // rows are held one by one for the last hour, and never more than this many per query
const pickMin = (v, list, d) => list.includes(Number(v)) ? Number(v) : d;
const load = k => { try { return localStorage.getItem('agentMonitor.' + k); } catch { return null; } };
const save = (k, v) => { try { localStorage.setItem('agentMonitor.' + k, v); } catch { /* storage unavailable */ } };

const ui = {
  paused: false, sel: null, lanes: MAX_LANES, compact: load('compact') !== '0', note: '', mapOpen: load('map') === '1', openFleet: false, openTrace: false, emptyText: '',
  winMs: pickMin(load('window'), WINDOWS, 30) * 60000, traceMs: pickMin(load('trace'), TRACE_WINDOWS, 2) * 60000,
  view: null, redraw: () => render(),
  session: null, turn: null, spanKey: null, openTools: false, openGroups: new Set(), traceText: '',
  // Nothing is selected until the viewer selects it (#157): a session in the monitor, a turn and a span in the trace.
  // Selecting what is selected clears it, and the panel it opened closes.
  pick(id) { ui.sel = ui.sel === id ? null : id; render(); },
  // lanes of the fleet timeline: MAX_LANES, and that many more each time the viewer asks (0: back to the first)
  moreLanes(n) { ui.lanes = n ? ui.lanes + n : MAX_LANES; render(); },
  toggle(k) { ui[k] = !ui[k]; if (k === 'mapOpen') save('map', ui.mapOpen ? '1' : '0'); render(); },
  pickTurn(n) { ui.turn = ui.turn === n ? null : n; ui.spanKey = null; setHash(ui.turn); render(); },
  pickSpan(key, group) {
    if (group) { if (ui.openGroups.has(key) && ui.spanKey === key) ui.openGroups.delete(key); else ui.openGroups.add(key); ui.spanKey = key; }
    else ui.spanKey = ui.spanKey === key ? null : key; // a folded line folds again on its second click and stays selected
    render();
  },
  loadDetail
};

let now = Date.now();
// What the workspace's agent can do, read once and shared by the summary and the hand-off to Tabby; `fresh` reads it again.
let agent = null; const agentStatus = fresh => (!fresh && agent) || (agent = getStatus(cfg));
const monitor = createMonitor(ui), trace = createTrace(ui), summary = createSummary(ui, cfg, { runQuery, status: agentStatus });
// the console's capabilities arrive in a message after load, so the context is read when it is needed
const ask = createAsk(ui, { status: agentStatus, context: () => getContext(), summary, win: window, db: cfg.db });

// ---------- pipelines ----------
// A pipeline first reads what is stored with bounded queries, applies it in time order (the state
// of a session depends on the order: a call opens before it closes), then follows the streams
// from the last row it has seen. Rows that arrive live are applied every 200 ms.
//
// The fleet pipeline (no `session`) holds rows one by one only from `floor` on, about the last
// hour. For the older part of a long window it reads counts per bucket, the context window of
// each session, and the rows of each session's last turn, which are what its state depends on.
const SOURCES = [['events', eventsSQL], ['metrics', metricsSQL], ['hooks', hooksSQL]];
function pipe(session, from, size) {
  const fleet = new Fleet(), status = { events: 'connecting', metrics: 'connecting', hooks: 'connecting' }, ac = new AbortController();
  let buf = { events: [], metrics: [], hooks: [] }, settled = false, changed = false, error = '', stops = [];
  const edge = size ? Math.floor((Date.now() - DETAIL_MS) / size) * size : 0, floor = edge > from ? edge : 0;
  fleet.floor = floor;
  const set = (key, s, msg) => { status[key] = s; if (msg) error = msg; drawStatus(); };
  const apply = () => {
    const b = buf; buf = { events: [], metrics: [], hooks: [] };
    for (const r of b.events) r.ts = Number(r.ts) || 0;
    b.events.sort(byTime); for (const r of b.events) fleet.event(r);
    for (const r of b.metrics) fleet.metric(r);
    for (const r of b.hooks) fleet.hook(r);
    const n = b.events.length + b.metrics.length + b.hooks.length; if (n) fleet.version++;
    return n > 0;
  };
  const read = (sql, into) => runQuery(cfg, sql, { signal: ac.signal, onRows: rows => { for (const r of rows) into.push(r); } });
  (async () => {
    const got = { events: [], metrics: [], hooks: [] }, agg = { turn: [], ses: [], tool: [], llm: [], ctx: [] };
    for (let tries = 0; !ac.signal.aborted;) {
      try {
        for (const k in got) got[k] = []; for (const k in agg) agg[k] = [];
        const r = { from, session, floor, bounded: true, limit: session ? 0 : ROW_LIMIT }, old = { from, floor, size, limit: ROW_LIMIT };
        await Promise.all([read(eventsSQL(cfg.db, r), got.events), read(metricsSQL(cfg.db, r), got.metrics), read(hooksSQL(cfg.db, { from, session, bounded: true }), got.hooks),
          ...(floor ? [read(lastTurnSQL(cfg.db, old), agg.turn), read(sessionBucketsSQL(cfg.db, old), agg.ses), read(toolBucketsSQL(cfg.db, old), agg.tool), read(llmBucketsSQL(cfg.db, old), agg.llm), read(contextSQL(cfg.db, old), agg.ctx)] : [])]);
        break;
      } catch (e) {
        if (ac.signal.aborted) return;
        if (e.status >= 400 && e.status < 500) { for (const [key] of SOURCES) set(key, e.signedOut ? 'signedout' : 'error', e.message); return; }
        for (const [key] of SOURCES) set(key, 'retrying', e.message);
        await new Promise(r => setTimeout(r, Math.min(15000, 1500 * ++tries)));
      }
    }
    if (ac.signal.aborted) return;
    const last = {}; for (const [key] of SOURCES) last[key] = got[key].reduce((a, r) => Math.max(a, Number(r.ts) || 0), 0);
    for (const r of agg.ses) fleet.sessionBucket(r);
    for (const r of agg.tool) fleet.toolBucket(r);
    for (const r of agg.llm) fleet.llmBucket(r);
    for (const r of agg.ctx) fleet.context(r);
    got.events.push(...agg.turn); buf = got; apply();
    const cutAt = [got.events.length - agg.turn.length, got.metrics.length, agg.turn.length].some(n => n >= ROW_LIMIT);
    if (!session) ui.note = cutAt ? `This workspace is busy: only the newest ${num(ROW_LIMIT)} rows of the last hour are held one by one. Counts per bucket are complete up to ${clock(floor || from, false)}.` : '';
    fleet.live = true; fleet.version++; settled = true; changed = true;
    // from the last stored row on; a row delivered twice is ignored by the store
    stops = SOURCES.map(([key, sql]) => follow(cfg, t => sql(cfg.db, { from, after: t || last[key] || floor, session }), { onRows: rows => buf[key].push(...rows), onStatus: (s, msg) => set(key, s, msg) }));
  })();
  return {
    fleet, status, session,
    get error() { return error; },
    get settled() { return settled; },
    /** Apply what has arrived. Returns true when there is something new to draw. */
    drain() { const c = (settled && apply()) || changed; changed = false; return c; },
    stopped: false,
    stop() { this.stopped = true; ac.abort(); stops.forEach(f => f()); }
  };
}
let fleetPipe = null, tracePipe = null;

// ---------- span detail: the input and result of one tool call, or what one LLM call answered, fetched when it is selected ----------
const details = new Map();
function loadDetail(c, kind = 'tool', agentType = '') {
  const key = kind === 'llm' ? 'llm|' + c.key : c.id + '|' + (c.end ? 1 : 0); // a tool call is fetched again once it has returned
  let d = details.get(key);
  if (!d) {
    d = { rows: null, done: false, error: '' }; details.set(key, d);
    if (details.size > 300) details.delete(details.keys().next().value);
    const rows = [];
    runQuery(cfg, kind === 'llm' ? llmDetailSQL(cfg.db, ui.session, c, agentType) : detailSQL(cfg.db, ui.session, c), { onRows: r => rows.push(...r) })
      .then(() => { d.rows = rows; d.done = true; }, e => { d.error = e.message; d.done = true; }).then(render);
  }
  return d;
}

// ---------- header ----------
const ICON = '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" style="color:var(--acc)"><path d="M22 12h-4l-3 9L9 3l-3 9H2"></path></svg>';
function drawStatus() {
  const v = [fleetPipe, tracePipe].filter(p => p && !p.stopped).flatMap(p => Object.values(p.status));
  const state = v.includes('signedout') ? 'signedout' : v.includes('error') ? 'error' : v.every(x => x === 'live') ? 'live' : v.includes('retrying') ? 'retrying' : 'connecting';
  const bad = state === 'error' || state === 'signedout', msg = (tracePipe && tracePipe.error) || (fleetPipe && fleetPipe.error) || '';
  const label = { live: ui.session ? 'Following live' : 'Streaming', signedout: 'Signed out', error: 'Query failed', retrying: 'Reconnecting', connecting: 'Connecting' }[state];
  // paused, a failure is still said and marked red (#178)
  const pill = $('conn'); pill.className = 'pill num' + (ui.paused ? ' paused' : '') + (bad ? ' bad' : !ui.paused && state === 'live' ? ' live' : '');
  html(pill, `<span class="dot" aria-hidden="true"></span>` + (ui.paused ? `Paused at ${clock(now)}` + (bad ? ' · ' + label : '') : `${label} · ${clock(now)}`)); pill.title = `workspace ${cfg.workspace} · database ${cfg.db}`;
  const [on, off] = $('pause').children; on.className = ui.paused ? 'off' : ''; off.className = ui.paused ? '' : 'off';
  $('err').hidden = !bad; txt($('errmsg'), bad ? (state === 'error' ? 'Query failed: ' : '') + msg : '');
  const w = span(ui.winMs);
  ui.emptyText = bad ? $('errmsg').textContent : !(fleetPipe && fleetPipe.settled) ? `Loading ${w}…` : `No agent sessions in the last ${w}. Waiting for events on ${cfg.db}.agentguard_cim_event.`;
}

function render() {
  drawStatus();
  const s = ui.session && tracePipe ? tracePipe.fleet.sessions.get(ui.session) : null;
  $('monitor').hidden = !!ui.session; $('trace').hidden = !ui.session; $('window').hidden = !!ui.session;
  // the monitor and the trace load different ranges: keep the name the session had in the monitor
  const known = ui.session && fleetPipe ? fleetPipe.fleet.sessions.get(ui.session) : null;
  if (s && known) s.name = known.name;
  html($('crumbs'), ICON + '<b>AgentGuard</b><i>/</i>' + (ui.session ? `<a href="#">Agent monitor</a><i>/</i><span>${esc(s ? s.name : ui.session.slice(0, 8))}</span>` : '<span>Agent monitor</span>'));
  if (ui.session) {
    ui.traceText = !validSession(ui.session) ? 'This is not a session id.' : tracePipe && tracePipe.settled ? `No events for this session in the last ${span(Math.max(SESSION_MS, ui.winMs))}.` : 'Loading session…';
    trace.render(s && s.firstTs ? s : null, now, cfg.db);
    summary.render(s && s.firstTs ? s : null, now);
    ask.render(s && s.firstTs ? s : null, now);
  } else if (fleetPipe && !fleetPipe.stopped) monitor.render(fleetPipe.fleet, now);
}

// The monitor loads its window and two buckets more, so the leftmost bucket is whole.
const startFleet = () => pipe(null, Date.now() - ui.winMs - 2 * ui.winMs / BUCKETS, ui.winMs / BUCKETS);
const startTrace = id => pipe(id, Date.now() - Math.max(SESSION_MS, ui.winMs)); // a session found in a 7-day window is loaded over 7 days

// ---------- routing: #s=<session id> opens the session trace, &t=<turn> selects a turn in it ----------
// The turn is in the hash so that a link back from a Tabby conversation lands on the turn it was started from (#133).
const parseHash = h => { const m = /^#s=([^&]+)(?:&t=(\d{1,6}))?$/.exec(h || ''); let id = null; try { id = m ? decodeURIComponent(m[1]) : null; } catch { /* malformed escape */ } return { id, turn: m && m[2] != null ? Number(m[2]) : null }; };
/** Keep the turn in the hash without a navigation: replaceState fires no hashchange. */
function setHash(n) { try { history.replaceState(null, '', '#s=' + encodeURIComponent(ui.session) + (n == null ? '' : '&t=' + n)); } catch { /* the hash is a convenience */ } }
function route() {
  const { id, turn } = parseHash(location.hash);
  if (id === ui.session) { if (id && turn !== ui.turn) { ui.turn = turn; ui.spanKey = null; render(); } return; }
  if (tracePipe) { tracePipe.stop(); tracePipe = null; }
  ui.session = id; ui.view = null; ui.turn = turn; ui.spanKey = null; ui.openGroups = new Set(); details.clear(); summary.reset(); ask.reset();
  ui.sel = null; // back in the monitor no live trace is open until a session is selected there
  if (id) { if (fleetPipe) fleetPipe.stop(); if (validSession(id)) tracePipe = startTrace(id); window.scrollTo(0, 0); }
  else if (!fleetPipe || fleetPipe.stopped) fleetPipe = startFleet();
  render();
}
addEventListener('hashchange', route);
$('rooms').href = '../agent-rooms/' + location.search; // the same console context, in the other page

function connect() {
  for (const p of [fleetPipe, tracePipe]) if (p) p.stop();
  if (ui.session) tracePipe = validSession(ui.session) ? startTrace(ui.session) : null; else fleetPipe = startFleet();
  render();
}
$('retry').onclick = connect;
$('pause').onclick = () => { ui.paused = !ui.paused; if (!ui.paused) now = Date.now(); render(); };

// ---------- time controls: the window (it always ends now) and the length of the live trace ----------
const options = (el, list, value) => { el.innerHTML = list.map(m => `<option value="${m}">${span(m * 60000)}</option>`).join(''); el.value = String(value); };
options($('win'), WINDOWS, ui.winMs / 60000);
const drawTraceWindows = () => { // never longer than the window it is cut from
  const list = TRACE_WINDOWS.filter(m => m * 60000 <= ui.winMs);
  if (ui.traceMs > ui.winMs) ui.traceMs = list[list.length - 1] * 60000;
  options($('tw'), list, ui.traceMs / 60000);
};
drawTraceWindows();
$('win').onchange = () => { ui.winMs = Number($('win').value) * 60000; save('window', $('win').value); drawTraceWindows(); if (!ui.session) connect(); };
$('compact').checked = ui.compact;
$('compact').onchange = () => { ui.compact = $('compact').checked; save('compact', ui.compact ? '1' : '0'); render(); };
$('tw').onchange = () => { ui.traceMs = Number($('tw').value) * 60000; save('trace', $('tw').value); render(); };

// Pausing freezes the picture: the clock stops and arriving rows wait in the buffer.
setInterval(() => {
  if (ui.paused) return;
  let changed = false; for (const p of [fleetPipe, tracePipe]) if (p && !p.stopped && p.drain()) changed = true;
  if (changed) { now = Date.now(); render(); }
}, 200);
setInterval(() => { if (ui.paused) return; now = Date.now(); render(); }, 1000);
setInterval(() => { if (fleetPipe && !ui.paused) fleetPipe.fleet.prune(Date.now() - ui.winMs - 2 * ui.winMs / BUCKETS, ui.winMs / BUCKETS); }, 60000);

route(); if (!ui.session) connect();
