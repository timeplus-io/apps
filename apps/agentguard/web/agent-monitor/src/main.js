// App wiring: context from the console -> streaming queries -> Fleet -> the two views.
// The monitor's three queries cover the chosen window of every session. Opening a session
// (#s=<session id>) swaps them for the same three queries on that session alone, over 24 hours:
// a browser allows six HTTP/1.1 connections to one host, and each streaming query holds one.
// With an end time in the past ("history") nothing streams: the range is read once and stays.
import { getContext, onContextChange } from '../../agent-rooms/vendor/tp-context.js';
import { follow, runQuery } from '../../agent-rooms/src/timeplus.js';
import { eventsSQL, metricsSQL, hooksSQL, detailSQL, validSession } from './queries.js';
import { Fleet, byTime, BUCKETS } from './model.js';
import { createMonitor } from './monitor.js';
import { createTrace } from './trace.js';
import { $, txt, html } from './dom.js';
import { esc, clock, span, stamp, localInput } from './fmt.js';

const cfg = getContext({ db: 'ag', theme: 'light' });
onContextChange(() => {}); // the helper keeps <html data-theme> current; the styles follow by themselves

const WINDOWS = [15, 30, 60, 180, 360, 720, 1440], TRACE_WINDOWS = [2, 4, 10, 20, 60], SESSION_MS = 86400000; // minutes; a session trace loads 24 hours
const pickMin = (v, list, d) => list.includes(Number(v)) ? Number(v) : d;
const load = k => { try { return localStorage.getItem('agentMonitor.' + k); } catch { return null; } };
const save = (k, v) => { try { localStorage.setItem('agentMonitor.' + k, v); } catch { /* storage unavailable */ } };

const ui = {
  sel: null, mapOpen: load('map') !== '0', openFleet: false, openTrace: false, emptyText: '',
  winMs: pickMin(load('window'), WINDOWS, 30) * 60000, traceMs: pickMin(load('trace'), TRACE_WINDOWS, 2) * 60000, end: 0, // end: 0 follows live, else the history ends there
  session: null, turn: null, spanKey: null, openTools: false, openGroups: new Set(), traceText: '',
  pick(id) { ui.sel = id; render(); },
  toggle(k) { ui[k] = !ui[k]; if (k === 'mapOpen') save('map', ui.mapOpen ? '1' : '0'); render(); },
  pickTurn(n) { ui.turn = n; ui.spanKey = null; render(); },
  pickSpan(key, group) {
    if (group) { if (ui.openGroups.has(key) && ui.spanKey === key) ui.openGroups.delete(key); else ui.openGroups.add(key); }
    ui.spanKey = key; render();
  },
  loadDetail
};

let paused = false, now = Date.now();
const monitor = createMonitor(ui), trace = createTrace(ui);

// ---------- pipelines ----------
// A pipeline first reads what is stored (three bounded queries, applied in time order, because
// the state of a session depends on the order: a call opens before it closes), then follows
// the streams from the last row it has seen. Rows that arrive live are applied every 200 ms.
const SOURCES = [['events', eventsSQL], ['metrics', metricsSQL], ['hooks', hooksSQL]];
function pipe(session, from, to) {
  const fleet = new Fleet(), status = { events: 'connecting', metrics: 'connecting', hooks: 'connecting' }, ac = new AbortController();
  let buf = { events: [], metrics: [], hooks: [] }, settled = false, changed = false, error = '', stops = [];
  const set = (key, s, msg) => { status[key] = s; if (msg) error = msg; drawStatus(); };
  const apply = () => {
    const b = buf; buf = { events: [], metrics: [], hooks: [] };
    for (const r of b.events) r.ts = Number(r.ts) || 0;
    b.events.sort(byTime); for (const r of b.events) fleet.event(r);
    for (const r of b.metrics) fleet.metric(r);
    for (const r of b.hooks) fleet.hook(r);
    return b.events.length + b.metrics.length + b.hooks.length > 0;
  };
  (async () => {
    for (let tries = 0; !ac.signal.aborted;) {
      try {
        const got = { events: [], metrics: [], hooks: [] };
        await Promise.all(SOURCES.map(([key, sql]) => runQuery(cfg, sql(cfg.db, { from, to, session, bounded: true }), { signal: ac.signal, onRows: rows => got[key].push(...rows) })));
        buf = got; break;
      } catch (e) {
        if (ac.signal.aborted) return;
        if (e.status >= 400 && e.status < 500) { for (const [key] of SOURCES) set(key, e.signedOut ? 'signedout' : 'error', e.message); return; }
        for (const [key] of SOURCES) set(key, 'retrying', e.message);
        await new Promise(r => setTimeout(r, Math.min(15000, 1500 * ++tries)));
      }
    }
    if (ac.signal.aborted) return;
    const last = {}; for (const [key] of SOURCES) last[key] = buf[key].reduce((a, r) => Math.max(a, Number(r.ts) || 0), 0);
    apply(); settled = true; changed = true;
    if (to) { for (const [key] of SOURCES) set(key, 'history'); return; } // a range in the past is complete
    // from the last stored row on; a row delivered twice is ignored by the store
    stops = SOURCES.map(([key, sql]) => follow(cfg, t => sql(cfg.db, { from, after: t || last[key], session }), { onRows: rows => buf[key].push(...rows), onStatus: (s, msg) => set(key, s, msg) }));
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

// ---------- span detail: the input and result of one tool call, fetched when it is selected ----------
const details = new Map();
function loadDetail(c) {
  const key = c.id + '|' + (c.end ? 1 : 0); // fetched again once the call has returned
  let d = details.get(key);
  if (!d) {
    d = { rows: null, done: false, error: '' }; details.set(key, d);
    if (details.size > 300) details.delete(details.keys().next().value);
    const rows = [];
    runQuery(cfg, detailSQL(cfg.db, ui.session, c), { onRows: r => rows.push(...r) })
      .then(() => { d.rows = rows; d.done = true; }, e => { d.error = e.message; d.done = true; }).then(render);
  }
  return d;
}

// ---------- header ----------
const ICON = '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" style="color:var(--acc)"><path d="M22 12h-4l-3 9L9 3l-3 9H2"></path></svg>';
function drawStatus() {
  const v = [fleetPipe, tracePipe].filter(p => p && !p.stopped).flatMap(p => Object.values(p.status));
  const state = v.includes('signedout') ? 'signedout' : v.includes('error') ? 'error' : v.length && v.every(x => x === 'history') ? 'history' : v.every(x => x === 'live') ? 'live' : v.includes('retrying') ? 'retrying' : 'connecting';
  const bad = state === 'error' || state === 'signedout', msg = (tracePipe && tracePipe.error) || (fleetPipe && fleetPipe.error) || '';
  const label = paused ? 'Paused' : { history: 'History', live: ui.session ? 'Following live' : 'Streaming', signedout: 'Signed out', error: 'Query failed', retrying: 'Reconnecting', connecting: 'Connecting' }[state];
  const pill = $('conn'); pill.className = 'pill num' + (bad ? ' bad' : state === 'live' && !paused ? ' live' : '');
  html(pill, `<span class="dot" aria-hidden="true"></span>${label} · ${ui.end ? stamp(now) : clock(now)}`); pill.title = `workspace ${cfg.workspace} · database ${cfg.db}`;
  $('err').hidden = !bad; txt($('errmsg'), bad ? (state === 'error' ? 'Query failed: ' : '') + msg : '');
  const w = span(ui.winMs);
  ui.emptyText = bad ? $('errmsg').textContent : !(fleetPipe && fleetPipe.settled) ? `Loading ${w}…` : ui.end ? `No agent sessions in the ${w} before ${stamp(ui.end)}.` : `No agent sessions in the last ${w}. Waiting for events on ${cfg.db}.agentguard_cim_event.`;
  $('pause').hidden = !!ui.end; $('live').hidden = !ui.end;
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
    ui.traceText = !validSession(ui.session) ? 'This is not a session id.' : tracePipe && tracePipe.settled ? `No events for this session in the 24 hours before ${ui.end ? stamp(ui.end) : 'now'}.` : 'Loading session…';
    trace.render(s && s.firstTs ? s : null, now, cfg.db);
  } else {
    txt($('m-eye'), ui.end ? 'Agent monitor · history' : 'Live agent monitor');
    txt($('m-h1'), ui.end ? `What every agent was doing at ${stamp(ui.end)}` : 'What every agent is doing right now');
    if (fleetPipe && !fleetPipe.stopped) monitor.render(fleetPipe.fleet, now);
  }
}

// The monitor loads its window and two buckets more, so the leftmost bucket is whole.
const startFleet = () => { const end = ui.end || Date.now(); return pipe(null, end - ui.winMs - 2 * ui.winMs / BUCKETS, ui.end); };
const startTrace = id => pipe(id, (ui.end || Date.now()) - SESSION_MS, ui.end);

// ---------- routing: #s=<session id> opens the session trace ----------
function route() {
  const m = /^#s=(.+)$/.exec(location.hash), id = m ? decodeURIComponent(m[1]) : null;
  if (id === ui.session) return;
  if (tracePipe) { tracePipe.stop(); tracePipe = null; }
  ui.session = id; ui.turn = null; ui.spanKey = null; ui.openGroups = new Set(); details.clear();
  if (id) { ui.sel = id; if (fleetPipe) fleetPipe.stop(); if (validSession(id)) tracePipe = startTrace(id); window.scrollTo(0, 0); }
  else if (!fleetPipe || fleetPipe.stopped) fleetPipe = startFleet();
  render();
}
addEventListener('hashchange', route);
$('rooms').href = '../agent-rooms/' + location.search; // the same console context, in the other page

function connect() {
  for (const p of [fleetPipe, tracePipe]) if (p) p.stop();
  if (ui.session) tracePipe = validSession(ui.session) ? startTrace(ui.session) : null; else fleetPipe = startFleet();
  if (ui.end) now = ui.end;
  render();
}
$('retry').onclick = connect;
$('pause').onclick = () => { paused = !paused; txt($('pause'), paused ? 'Resume' : 'Pause'); if (!paused) now = Date.now(); render(); };

// ---------- time controls: window, end of the window (empty = live), length of the live trace ----------
const options = (el, list, value) => { el.innerHTML = list.map(m => `<option value="${m}">${span(m * 60000)}</option>`).join(''); el.value = String(value); };
options($('win'), WINDOWS, ui.winMs / 60000);
const drawTraceWindows = () => { // never longer than the window it is cut from
  const list = TRACE_WINDOWS.filter(m => m * 60000 <= ui.winMs);
  if (ui.traceMs > ui.winMs) ui.traceMs = list[list.length - 1] * 60000;
  options($('tw'), list, ui.traceMs / 60000);
};
drawTraceWindows();
$('win').onchange = () => { ui.winMs = Number($('win').value) * 60000; save('window', $('win').value); drawTraceWindows(); if (!ui.session) connect(); };
$('tw').onchange = () => { ui.traceMs = Number($('tw').value) * 60000; save('trace', $('tw').value); render(); };
function setEnd(ms) {
  ui.end = ms && ms < Date.now() - 60000 ? ms : 0; // a time in the future, or within the last minute, is "now"
  $('end').value = ui.end ? localInput(ui.end) : ''; $('end').max = localInput(Date.now());
  if (paused) { paused = false; txt($('pause'), 'Pause'); }
  now = ui.end || Date.now(); connect();
}
$('end').onchange = () => setEnd($('end').value ? new Date($('end').value).getTime() : 0);
$('live').onclick = () => setEnd(0);

// Pausing freezes the picture: the clock stops and arriving rows wait in the buffer.
setInterval(() => {
  if (paused) return;
  let changed = false; for (const p of [fleetPipe, tracePipe]) if (p && !p.stopped && p.drain()) changed = true;
  if (changed) { now = ui.end || Date.now(); render(); }
}, 200);
setInterval(() => { if (paused || ui.end) return; now = Date.now(); render(); }, 1000);
setInterval(() => { if (fleetPipe && !paused && !ui.end) fleetPipe.fleet.prune(Date.now() - ui.winMs - 300000); }, 60000);

route(); if (!ui.session) connect();
