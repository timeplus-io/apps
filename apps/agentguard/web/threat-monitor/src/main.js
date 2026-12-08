// Threat Monitoring (timeplus-io/apps#120, redesigned in #129). The page is built around one
// object, the finding: a start page with what needs a look across all threats, and one screen per
// threat with its findings, what was observed, and its settings. Served by Timeplus on the
// console's origin; it queries with the viewer's session and loads nothing from another host.
import { getContext, onContextChange } from '../../agent-rooms/vendor/tp-context.js';
import { runQuery } from '../../agent-rooms/src/timeplus.js';
import { RANGES, findingsSQL, statusSQL, setStatusSQL, sameCountSQL, contextSQL, agentsSQL, baselineSQL, detailSQL, configSQL, inForceSQL, viewsSQL, installedSQL, stoppedSQL, stoppedLocalSQL, saveSQL,
  evidenceSQL, resultSQL, sinkByTimeSQL, sourceByTimeSQL, rawEventSQL, outsideMoreSQL } from './queries.js';
import { SCREENS, THREATS, GROUPS, tally, findingId, needsLook, bySeriousness, settingPlace, matchedPlace, sectionSlug } from './rules.js';
import { esc, evidencePairs, findingRows, findingDetail } from './evidence.js';
import { observedList, PAGE } from './observed.js';
import { Settings, patternError } from './settings.js';
import { HOW, viewsOf, howState, drawHow, changedTag, shownQuery } from './how.js';
import { ruleLineage, lineageMode, drawLineage } from './lineage.js';

const cfg = getContext({ db: 'ag', theme: 'light' });
// The helper keeps <html data-theme> current. The Lineage tab also depends on what the console can do
// (`capabilities`, known from its first message) and on the theme, which is part of the frame's address.
let heard = false, waited = false;
onContextChange(() => { heard = true; if (state.tab === 'lineage') render(); });
setTimeout(() => { waited = true; if (state.tab === 'lineage') render(); }, 1500);   // an older console never answers
const $ = id => document.getElementById(id);
const num = n => (Number(n) || 0).toLocaleString('en-US');
const KINDS = { claudecode: 'Claude Code', codex: 'Codex', hermes: 'Hermes', openclaw: 'OpenClaw', openinference: 'OpenInference' };
const TABS = [['findings', 'Findings'], ['observed', 'Observed'], ['settings', 'Settings'], ['how', 'How it works'], ['lineage', 'Lineage']];
const STEP_MS = 2400;   // how long Play stays on a step

const state = {
  page: 'attention', tab: 'findings', want: '',          // the start page or a rule id; its tab; a finding to open (deep link)
  focus: '', focused: false,                              // the section of the settings a link named (#rp-001/settings/risky-actions), and whether it was scrolled to
  hours: 24, agent: '', findings: [], statuses: new Map(), agents: [], context: {}, base: {}, observed: [],
  settings: null, note: '', saving: false,
  how: { step: 0, ex: 0, playing: false, view: '', show: 'running', all: false },   // the How it works tab: the selected step (4 is the result), the example, the query shown, and whether it is shown whole
  lineage: null,   // the Lineage tab: { loading, error, topology } of the database, read when the tab opens
  views: {},   // what is known about each threat's views, by rule: { loaded, running, installed, stopped }
  open: {},   // the findings that are open, by finding id: { loading, items, note, raw, finding, same }
  more: {},   // the quiet lists shown in full: { recorded, reviewed }
  seen: {},   // the rows of the Observed list that are open, by row id: { loading, excerpt, marker, note }
  shown: {},  // how many rows of a list are shown, by list: 25, and 25 more with each "Show more"
  loaded: false,
};

async function rows(sql) { const out = []; await runQuery(cfg, sql, { onRows: r => out.push(...r) }); return out; }
function when(ts) {
  const d = new Date(Number(ts)), now = new Date(), p = n => String(n).padStart(2, '0'), t = p(d.getHours()) + ':' + p(d.getMinutes());
  return d.toDateString() === now.toDateString() ? t : d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' }) + ' ' + t;
}
// The header says when the page last read its data, as plain text. It is a pill only when that is not
// the normal state: a read failed, so what is shown is getting old (timeplus-io/apps#150).
let readAt = 0;
function fresh() { readAt = Date.now(); $('err').hidden = true; $('conn').className = 'mut'; $('conn-t').textContent = 'Updated ' + when(readAt); }
function stale() { $('conn').className = 'pill bad'; $('conn-t').textContent = readAt ? 'Not updating since ' + when(readAt) : 'Not loaded'; }
function fail(e) { $('err').hidden = false; $('errmsg').textContent = e.message || String(e); }
function failRead(e) { fail(e); stale(); }

// ---- routing: #attention, #rp-003/findings, #rp-003/findings/<finding id> ----
function readHash() {
  const m = /^#(rp-00[1-4])(?:\/(findings|observed|settings|how|lineage|overview|activity))?(?:\/(.+))?$/.exec(location.hash);
  if (!m) { state.page = 'attention'; state.tab = 'findings'; state.want = ''; return; }
  state.page = m[1]; state.tab = ['observed', 'settings', 'how', 'lineage'].includes(m[2]) ? m[2] : 'findings';   // the tabs of the first version lead to the findings
  const rest = m[3] ? decodeURIComponent(m[3]) : '', focus = state.tab === 'settings' ? rest : '';
  if (focus !== state.focus) { state.focus = focus; state.focused = false; }
  state.want = state.tab === 'findings' ? rest : '';
}

// ---- loading ----
let loadSeq = 0;
async function load() {
  const seq = ++loadSeq, f = { hours: state.hours, agent: state.agent }, rule = state.page === 'attention' ? '' : state.page;
  try {
    const [findings, statuses, agents, context] = await Promise.all([rows(findingsSQL(cfg.db, f)), rows(statusSQL(cfg.db)), rows(agentsSQL(cfg.db, { hours: state.hours })), rows(contextSQL(cfg.db, f))]);
    const base = rule ? await rows(baselineSQL(cfg.db, rule, f)) : [];
    const observed = rule && state.tab === 'observed' ? await rows(detailSQL(cfg.db, rule, f)) : state.observed;
    if (seq !== loadSeq) return;
    Object.assign(state, { findings, statuses: new Map(statuses.map(s => [s.finding_id, s])), agents, context: context[0] || {}, base: base[0] || {}, observed, loaded: true });
    fresh();
    if (state.want) { const e = findings.find(x => findingId(x) === state.want); state.want = ''; if (e && !state.open[findingId(e)]) openFinding(e); }
    render();
  } catch (e) { if (seq === loadSeq) failRead(e); }
}
async function loadSettings() {
  const rule = state.page;
  try {
    const conf = await rows(configSQL(cfg.db, rule));
    if (rule !== state.page) return;
    state.settings = new Settings(conf); state.note = '';
    render();
  } catch (e) { failRead(e); }
}
// The views of a threat (#136): the query each one runs, the query AgentGuard recorded when it installed
// it, and whether it is stopped. The last two are optional: an app upgraded from before 0.20 has no
// record until its first upgrade, and a server may have neither of the two places a stopped view shows in.
async function loadViews(rule) {
  const names = viewsOf(rule), soft = sql => rows(sql).catch(() => []);
  try {
    const [running, installed, stopped] = await Promise.all([rows(viewsSQL(cfg.db, names)), soft(installedSQL(cfg.db, names)), rows(stoppedSQL(cfg.db, names)).catch(() => soft(stoppedLocalSQL(cfg.db, names)))]);
    state.views[rule] = { loaded: true, running: Object.fromEntries(running.map(r => [r.name, r.sql])), installed: Object.fromEntries(installed.map(r => [r.view, r])), stopped: Object.fromEntries(stopped.map(r => [r.name, r.state])) };
    if (rule === state.page) render();
  } catch (e) { failRead(e); }
}
// ---- How it works: the selected step, the example, Play ----
// The query box follows the step: when the step or the example changes, it scrolls inside itself so that
// the first line of that step is near its top. Only the box scrolls, never the page, and it jumps
// instead of gliding when the viewer asked for less motion.
let followed = '';
function followStep(box, top) {
  if (!box) { followed = ''; return; }
  if (top) box.scrollTop = top;            // drawn again: it starts where it stood
  const h = state.how, key = [state.page, h.ex, h.step, h.view].join('|');
  if (key === followed) return;
  const first = !followed; followed = key;
  if (first) return;                       // nothing was picked yet: the query opens at its top
  const row = box.querySelector(`[data-first="${h.step}"]`);   // the box is the row's offset parent
  if (!row || box.scrollHeight <= box.clientHeight) return;
  box.scrollTo({ top: Math.max(0, row.offsetTop - 48), behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
}
let playTimer = 0;
function stopPlay() { clearInterval(playTimer); playTimer = 0; state.how.playing = false; }
function pickStep(n) { stopPlay(); state.how.step = Math.max(0, Math.min(4, n)); render(); }
function pickExample(i, step = 0) { stopPlay(); state.how.ex = i; state.how.step = step; render(); }
// Play walks the example from where it stands (from the start when it is at its end) to its end. It never starts by itself.
function togglePlay() {
  const h = state.how, end = (HOW[state.page].examples[h.ex] || {}).stop || 0;
  if (h.playing) { stopPlay(); render(); return; }
  if (h.step >= end) h.step = 0;
  h.playing = true; render();
  playTimer = setInterval(() => {
    if (state.tab !== 'how' || h.step + 1 >= end) { h.step = Math.min(h.step + 1, end); stopPlay(); } else h.step++;
    render();
  }, STEP_MS);
}

// The running rule reads a roll-up of the settings: wait until it is newer than the save.
async function inForce(rule, since) {
  for (let i = 0; i < 30; i++) {
    const [r] = await rows(inForceSQL(cfg.db, rule));
    if (r && Number(r.ts) >= since) return;
    await new Promise(done => setTimeout(done, 1000));
  }
}
async function save() {
  const s = state.settings, rule = state.page;
  if (!s || !s.dirty || state.saving) return;
  state.saving = true; state.note = 'Saving…'; render();
  try {
    const started = Date.now();
    await rows(saveSQL(cfg.db, rule, s.changes(), 'console'));
    await inForce(rule, started);
    state.saving = false;
    await loadSettings();
    state.note = 'Saved. The running rule uses the new settings.'; render();
  } catch (e) { state.saving = false; state.note = 'Not saved: ' + (e.message || e); render(); }
}

// ---- a finding: its events, its review state, its exception ----
async function openFinding(e) {
  const key = findingId(e);
  if (state.open[key]) { delete state.open[key]; render(); return; }
  const mine = state.open[key] = { loading: true, items: [], note: '', raw: {}, finding: e, same: undefined };
  render();
  const alive = () => state.open[key] === mine;
  try {
    const named = evidencePairs(e), items = [];
    let note = '';
    if (named.length) {
      const found = await rows(evidenceSQL(cfg.db, e.session_id, named.map(p => p.id), Number(e.ts)));
      for (const r of found) for (const p of named) if (p.id === r.event_id) items.push({ ...r, role: p.role });
      if (found.length < new Set(named.map(p => p.id)).size) note = 'Some of the events are no longer stored.';
    } else {
      // a finding written before events had ids: its call is found by session, tool and time, and the
      // outside content is the closest match, which its step says
      const [sink] = await rows(sinkByTimeSQL(cfg.db, e.session_id, e.tool_name, Number(e.ts)));
      if (sink) items.push({ ...sink, role: 'sink' });
      let d = {}; try { d = JSON.parse(e.event_data) || {}; } catch { /* no finding */ }
      if (e.rule_id === 'rp-001' && d.seconds_after !== undefined) {
        const [src] = await rows(sourceByTimeSQL(cfg.db, e.session_id, Number(e.ts) - Number(d.seconds_after) * 1000));
        if (src) items.unshift({ ...src, role: 'source', closest: true });
      }
    }
    const sink = items.find(i => i.event_id === e.event_id) || items.find(i => i.role === 'sink');
    if (sink && sink.tool_call_id && sink.event_type === 'tool_invoke') {
      const [end] = await rows(resultSQL(cfg.db, e.session_id, sink.tool_call_id, Number(sink.ts)));
      if (end) items.push({ ...end, role: 'result' });
    }
    items.sort((x, y) => x.ts - y.ts);
    if (alive()) { Object.assign(mine, { loading: false, items, note }); render(); }
  } catch (err) { if (alive()) { Object.assign(mine, { loading: false, items: [], note: 'The events could not be read: ' + (err.message || err) }); render(); } }
  // what else the offered exception would hide
  const exc = SCREENS[e.rule_id].exception(e);
  if (exc && alive()) {
    try { const [r] = await rows(sameCountSQL(cfg.db, e.rule_id, exc.same)); if (alive()) { mine.same = Number(r ? r.n : 0); render(); } }
    catch { if (alive()) { mine.same = 0; render(); } }
  }
}
async function toggleRaw(key, id) {
  const ev = state.open[key], item = ev && ev.items.find(i => i.event_id === id);
  if (!item) return;
  if (ev.raw[id]) { delete ev.raw[id]; render(); return; }
  try { const [r] = await rows(rawEventSQL(cfg.db, ev.finding.session_id, id, Number(item.ts))); ev.raw[id] = JSON.stringify(r || { note: 'not found' }, null, 2); }
  catch (err) { ev.raw[id] = 'Could not read the event: ' + (err.message || err); }
  if (state.open[key] === ev) render();
}
async function setStatus(key, status, note = '') {
  try {
    await rows(setStatusSQL(cfg.db, key, status, note, 'console'));
    state.statuses.set(key, { finding_id: key, status, note, updated_by: 'console', ts: Date.now() });
    if (status) delete state.open[key];          // a decided finding leaves the list it was in
    render();
  } catch (e) { fail(e); }
}
async function addException(key) {
  const ev = state.open[key]; if (!ev) return;
  const e = ev.finding, exc = SCREENS[e.rule_id].exception(e); if (!exc) return;
  try {
    const started = Date.now();
    await rows(saveSQL(cfg.db, e.rule_id, [{ ...exc.row, enabled: true, note: 'from finding ' + key }], 'console'));
    await setStatus(key, 'expected', `${exc.row.key}: ${exc.row.value}`);
    inForce(e.rule_id, started);
  } catch (err) { fail(err); }
}

// A row of the Observed list opens in place with its full values (#142). For outside content it also reads
// the first lines of what was read.
async function openSeen(id) {
  if (state.seen[id]) { delete state.seen[id]; render(); return; }
  const spec = SCREENS[state.page].observed, r = state.observed.find(x => spec.id(x) === id);
  if (!r) return;
  const mine = state.seen[id] = { loading: !!spec.more };
  render();
  if (!spec.more) return;
  try { const [m] = await rows(outsideMoreSQL(cfg.db, r)); Object.assign(mine, { loading: false }, m || { note: 'The content is no longer stored.' }); }
  catch (e) { Object.assign(mine, { loading: false, note: 'The content could not be read: ' + (e.message || e) }); }
  if (state.seen[id] === mine) render();
}

// ---- drawing ----
const sessionLink = id => `<a href="../agent-monitor/${esc(location.search)}#s=${encodeURIComponent(id)}" title="Open the session trace">${esc(String(id).slice(0, 8))}</a>`;
const agentKind = id => { const a = state.agents.find(x => x.agent_id === id); return a ? KINDS[a.agent_type] || a.agent_type : ''; };
const agentName = id => esc(id) + (agentKind(id) ? ` <span class="mut">· ${esc(agentKind(id))}</span>` : '');

// A list of findings. It shows 25 and adds 25 with each "Show more": the page scrolls, never a box in it (#142).
function findingList(list, withThreat, listKey) {
  if (!list.length) return '';
  const shown = list.slice(0, state.shown[listKey] || PAGE), left = list.length - shown.length;
  const body = shown.map(e => {
    const key = findingId(e), sc = SCREENS[e.rule_id], ev = state.open[key], status = state.statuses.get(key);
    const who = `${withThreat ? `<span class="threat">${esc(sc.nav)}</span> · ` : ''}${agentName(e.agent_id)} · ${sessionLink(e.session_id)}`;
    const exc = ev ? sc.exception(e) : null;
    const why = ev ? sc.why(e) : null;
    const detail = ev ? findingDetail(e, ev, key, { why, place: matchedPlace(e.rule_id, why.setting), advanced: state.more['adv|' + key], status, decidedBy: status && status.status === 'expected' ? matchedPlace(e.rule_id, status.note) : null,
      exception: exc ? { ...exc, n: ev.same } : null, search: location.search, when }) : '';
    return findingRows(e, { key, sentence: sc.sentence(e), who, when: when(e.ts), open: ev, detail });
  }).join('');
  return `<table class="flist"><colgroup><col class="c-caret"><col class="c-sev"><col><col class="c-when"></colgroup><thead class="sr"><tr><th>Open</th><th>Severity</th><th>What happened, and who</th><th>When</th></tr></thead><tbody>${body}</tbody></table>` +
    (left > 0 ? `<div class="row gap pager"><button class="btn sm" type="button" data-act="page" data-key="${esc(listKey)}">Show ${Math.min(PAGE, left)} more</button><span class="mut">${shown.length} of ${list.length}</span></div>` : '');
}
const split = list => ({
  review: list.filter(e => needsLook(e, state.statuses.get(findingId(e)))).sort(bySeriousness),
  recorded: list.filter(e => e.severity === 'info' && !(state.statuses.get(findingId(e)) || {}).status),
  reviewed: list.filter(e => (state.statuses.get(findingId(e)) || {}).status),
});
// How many sessions the numbers come from. The time range and the agent are in the selectors above, so they are not repeated.
const sessions = () => `${num(state.context.sessions)} ${Number(state.context.sessions) === 1 ? 'session' : 'sessions'}`;

function drawNav() {
  const total = THREATS.reduce((n, r) => n + tally(state.findings, state.statuses, r).review, 0);
  const count = n => n ? `<span class="count">${num(n)}</span>` : '';
  $('nav').innerHTML = `<a class="nav${state.page === 'attention' ? ' on' : ''}" href="#attention"><span>Needs attention</span>${count(total)}</a><h3>THREATS</h3>` +
    THREATS.map(r => `<a class="nav${r === state.page ? ' on' : ''}" href="#${r}/findings"><span>${esc(SCREENS[r].nav)}</span>${count(tally(state.findings, state.statuses, r).review)}</a>`).join('');
  const sel = $('agent'), opts = '<option value="">All agents</option>' + state.agents.map(a => `<option value="${esc(a.agent_id)}" ${a.agent_id === state.agent ? 'selected' : ''}>${esc(a.agent_id)}${KINDS[a.agent_type] ? ' · ' + esc(KINDS[a.agent_type]) : ''}</option>`).join('');
  if (sel._h !== opts && document.activeElement !== sel) { sel._h = opts; sel.innerHTML = opts; }
}

function drawAttention() {
  const { review, recorded } = split(state.findings);
  const title = !state.loaded ? 'Reading the findings…' : review.length ? `${num(review.length)} ${review.length === 1 ? 'finding needs' : 'findings need'} a look` : 'Nothing needs your attention';
  $('head').innerHTML = `<h1>${esc(title)}</h1>${state.loaded ? `<p class="lead">${esc(sessions())} · ${num(recorded.length)} ${recorded.length === 1 ? 'event was' : 'events were'} only recorded</p>` : ''}`;
  $('tabs').hidden = true;
  // the list of threats at the left has each threat's count; with nothing to review the title says it all
  return review.length ? `<section class="card"><h2>To review</h2>${findingList(review, true, 'attention')}</section>` : '';
}

function quiet(title, key, list) {
  if (!list.length) return '';
  const all = state.more[key], shown = all ? list : list.slice(0, 3);
  return `<section class="card quietcard"><div class="between"><h2>${esc(title)} <span class="mut">${num(list.length)}</span></h2>${list.length > 3 ? `<button class="link" type="button" data-act="more" data-key="${key}">${all ? 'Show fewer' : 'Show all ' + num(list.length)}</button>` : ''}</div>
    ${findingList(shown, false, key)}</section>`;
}
function drawFindings(sc, mine) {
  const { review, recorded, reviewed } = split(mine);
  return `<section class="card"><h2>Needs attention</h2>${review.length ? findingList(review, false, 'review') : `<p class="empty">${state.loaded ? 'Nothing in this time range.' : 'Reading the findings…'}</p>`}</section>
    ${quiet('Recorded, nothing to do', 'recorded', recorded)}
    ${quiet('Already reviewed', 'reviewed', reviewed.sort((a, b) => b.ts - a.ts))}`;
}

function drawObserved(sc) {
  const o = sc.observed, max = Math.max(1, ...state.observed.map(r => Number(r.n) || 0));
  const body = o.bars
    ? (state.observed.length ? state.observed.map(r => `<div class="bar"><div class="between"><code>${esc(r.program)}</code><b class="num">${num(r.n)}</b></div><div class="track"><i style="width:${Math.round(100 * r.n / max)}%"></i></div></div>`).join('') : '<p class="empty">Nothing in this time range.</p>')
    : observedList(o, state.observed, { open: state.seen, shown: state.shown.observed, listKey: 'observed', when, agentKind, sessionLink });
  return `<section class="card"><p class="lead">${esc(o.says)}</p>${body}</section>`;
}

function field(f, s) {
  if (f.kind === 'check') { const r = s.get(f.key, f.item); return `<label class="check"><input type="checkbox" data-field="check" data-key="${esc(f.key)}" data-item="${esc(f.item)}" ${r && r.enabled !== false ? 'checked' : ''}><span><b>${esc(f.label)}</b>${f.note ? `<i>${esc(f.note)}</i>` : ''}</span></label>`; }
  if (f.kind === 'onoff') return `<label class="check"><input type="checkbox" role="switch" data-field="onoff" data-key="${esc(f.key)}" data-item="${esc(f.item)}" ${s.text(f.key, f.item) !== 'off' ? 'checked' : ''}><span><b>${esc(f.label)}</b></span></label>`;
  if (f.kind === 'toggle') return `<label class="check"><input type="checkbox" role="switch" data-field="toggle" data-key="${esc(f.key)}" ${s.num(f.key) > 0 ? 'checked' : ''}><span><b>${esc(f.label)}</b></span></label>`;
  if (f.kind === 'number') return `<label class="line"><span>${esc(f.label)}</span><span class="row gap"><input type="number" data-field="number" data-key="${esc(f.key)}" min="${f.min}" max="${f.max}" step="${f.step}" value="${esc(s.num(f.key, f.min))}"><span class="mut">${esc(f.unit || '')}</span></span></label>`;
  if (f.kind === 'choice') { const cur = s.text(f.key, f.item, f.options[0][0]); return `<label class="line"><span>${esc(f.label)}</span><select data-field="choice" data-key="${esc(f.key)}" data-item="${esc(f.item)}">${f.options.map(o => `<option value="${o[0]}" ${o[0] === cur ? 'selected' : ''}>${esc(o[1])}</option>`).join('')}</select></label>`; }
  const all = s.items(f.key).filter(r => !f.only || String(r.value_text).startsWith(f.only)), on = all.filter(r => r.enabled !== false), off = all.filter(r => r.enabled === false);
  return `<div class="list"><div class="chips">${on.length ? on.map(r => `<span class="chip"><code>${esc(r.value)}</code><button type="button" data-act="rm" data-key="${esc(f.key)}" data-value="${esc(r.value)}" aria-label="Remove ${esc(r.value)}">×</button></span>`).join('') : '<span class="mut">None</span>'}</div>
    <div class="add"><input type="text" placeholder="${esc(f.add || '')}" data-add="${esc(f.key)}" data-pattern="${f.pattern ? 1 : ''}" data-text="${esc(f.text || '')}" autocomplete="off" spellcheck="false" aria-label="Add"><button class="btn sm" type="button" data-act="add" data-key="${esc(f.key)}">Add</button></div>
    <span class="bad" data-msg="${esc(f.key)}"></span>
    ${off.length ? `<details><summary>${off.length} removed</summary><div class="chips">${off.map(r => `<span class="chip off"><code>${esc(r.value)}</code><button type="button" data-act="restore" data-key="${esc(f.key)}" data-value="${esc(r.value)}">Restore</button></span>`).join('')}</div></details>` : ''}</div>`;
}
const section = (sec, s) => `<div class="setting${sectionSlug(sec.title) === state.focus ? ' hit' : ''}" data-sec="${sectionSlug(sec.title)}"><div class="about"><b>${esc(sec.title)}</b><p class="mut">${esc(sec.note || '')}</p></div><div class="controls${sec.columns ? ' two' : ''}">${sec.fields.map(f => field(f, s)).join('')}</div></div>`;
function drawSettings(sc) {
  const s = state.settings;
  if (!s) return '<section class="card"><p class="empty">Reading the settings…</p></section>';
  const history = [...s.stored.values()].filter(r => r.updated_by !== 'install').sort((a, b) => b.ts - a.ts).slice(0, 12), n = s.changes().length;
  const open = state.more.advanced ? ' open' : '';
  // a change is named as its control is named on this tab, once per control
  const changed = [...new Set(s.changes().map(r => (settingPlace(state.page, r.key, r.value) || { name: 'a setting' }).name))];
  return `<section class="card settings">${GROUPS.filter(g => sc.settings[g[0]].length).map(g => `<div class="group"><h2>${g[1]}</h2>${sc.settings[g[0]].map(sec => section(sec, s)).join('')}</div>`).join('')}
    <details class="group advanced" data-more="advanced"${open}><summary><h2>Advanced</h2></summary>
      ${sc.settings.advanced.map(sec => section(sec, s)).join('')}
      <p class="mut">These settings are rows the rule's query reads while it runs. The query itself never changes. <a href="#${state.page}/how">See the query in How it works</a></p>
      <details><summary>Change history</summary>${history.length ? `<ul class="hist">${history.map(r => `<li><span>${esc(r.value === '' ? r.key : r.key + ': ' + r.value)} <span class="mut">${r.enabled === false ? 'removed' : r.value_text ? '→ ' + esc(r.value_text) : r.value === '' ? '→ ' + esc(r.value_num) : 'added'}</span></span><span class="mut">${esc(r.updated_by)} · ${esc(when(r.ts))}</span></li>`).join('')}</ul>` : '<p class="empty">No setting has been changed since install.</p>'}</details>
    </details>
    <div class="savebar"><span class="mut">${state.note ? esc(state.note) : n ? `${n} unsaved ${n === 1 ? 'change' : 'changes'}: ${esc(changed.slice(0, 3).join(', '))}${changed.length > 3 ? ', …' : ''}` : 'A saved change applies to the running rule within seconds.'}</span>
      <span class="row gap"><button class="btn" type="button" data-act="discard" ${s.dirty && !state.saving ? '' : 'disabled'}>Discard</button><button class="btn pri" type="button" data-act="save" ${s.dirty && !state.saving ? '' : 'disabled'}>Save changes</button></span></div></section>`;
}

function drawThreat() {
  const sc = SCREENS[state.page], mine = state.findings.filter(e => e.rule_id === state.page), c = tally(state.findings, state.statuses, state.page);
  const funnel = sc.funnel(c, state.base).map(([n, words], i, a) => `<div class="fstep${i === a.length - 1 && Number(n) ? ' last' : ''}"><b class="num">${num(n)}</b><span>${esc(words)}</span></div>`).join('<span class="arrow" aria-hidden="true">→</span>');
  $('head').innerHTML = `<h1>${esc(sc.nav)}${changedTag(state.views[state.page] && howState(state.page, state.views[state.page]))}</h1><p class="lead">${esc(sc.lead)}</p><div class="funnel" aria-label="How the findings narrow down">${funnel}${state.loaded ? `<span class="mut">in ${esc(sessions())}</span>` : ''}</div>`;
  $('tabs').hidden = false;
  $('tabs').innerHTML = TABS.map(t => `<a role="tab" aria-selected="${t[0] === state.tab}" class="tab${t[0] === state.tab ? ' on' : ''}" href="#${state.page}/${t[0]}">${t[1]}${t[0] === 'findings' && c.review ? ` <span class="count">${num(c.review)}</span>` : ''}</a>`).join('');
  if (state.tab === 'how') return drawHow(state.page, { ...state.how, limits: state.more.limits }, state.views[state.page], { db: cfg.db, workspace: cfg.workspace });
  if (state.tab === 'lineage') { const c = getContext(), l = state.lineage;
    return drawLineage(l && { loading: l.loading, error: l.error, graph: l.topology && ruleLineage(l.topology, cfg.db, state.page) },
      { rule: state.page, title: sc.nav, workspace: cfg.workspace, db: cfg.db, theme: c.theme, mode: lineageMode({ framed: window.parent !== window, capabilities: c.capabilities, heard, waited }) }); }
  return state.tab === 'observed' ? drawObserved(sc) : state.tab === 'settings' ? drawSettings(sc) : drawFindings(sc, mine);
}

function render() {
  drawNav();
  const body = state.page === 'attention' ? drawAttention() : drawThreat();
  const el = $('body'), a = document.activeElement, keep = a && el.contains(a) && a.dataset.add ? { key: a.dataset.add, v: a.value } : null;
  if (el._h !== body) {
    // a list keeps its place when a finding opens or the page reads again
    const focus = a && el.contains(a) && a.dataset.find, seen = a && el.contains(a) && a.dataset.seen, y = window.scrollY;
    const kept = a && el.contains(a) && a.dataset.keep, pill = el.querySelector('.tok'), from = pill && pill.dataset.left, sqlTop = (el.querySelector('.sqlb') || {}).scrollTop;
    el._h = body; el.innerHTML = body;
    if (kept) { const n = el.querySelector(`[data-keep="${CSS.escape(kept)}"]`); if (n) n.focus({ preventScroll: true }); }
    // the page is drawn again as a whole, so the pill of the followed call starts where it stood and slides to its step
    const now = el.querySelector('.tok');
    if (now && from && from !== now.dataset.left) { now.style.left = from; now.getBoundingClientRect(); now.style.left = now.dataset.left; }
    followStep(el.querySelector('.sqlb'), sqlTop);
    if (focus) { const n = [...el.querySelectorAll('tr[data-find]')].find(t => t.dataset.find === focus); if (n) n.focus({ preventScroll: true }); }
    if (seen) { const n = [...el.querySelectorAll('[data-seen]')].find(t => t.dataset.seen === seen); if (n) n.focus({ preventScroll: true }); }
    window.scrollTo(0, y);
  }
  // a link to one setting (from a finding): its section is brought into view once, and stays marked
  if (state.focus && !state.focused && state.tab === 'settings') { const n = el.querySelector(`[data-sec="${CSS.escape(state.focus)}"]`); if (n) { state.focused = true; window.scrollTo(0, Math.max(0, n.getBoundingClientRect().top + window.scrollY - 96)); } }
  if (keep) { const n = el.querySelector(`[data-add="${CSS.escape(keep.key)}"]`); if (n) { n.value = keep.v; n.focus(); } }
}

// ---- events ----
function addItem(key) {
  const input = $('body').querySelector(`[data-add="${CSS.escape(key)}"]`), msg = $('body').querySelector(`[data-msg="${CSS.escape(key)}"]`), v = input.value.trim();
  if (!v) return;
  const bad = input.dataset.pattern ? patternError(v) : '';
  if (bad) { msg.textContent = 'Not a valid pattern: ' + bad; return; }
  const patch = { enabled: true, note: 'added in the console' };
  if (input.dataset.text) patch.value_text = input.dataset.text;
  state.settings.set(key, v, patch); input.value = ''; state.note = ''; render();
}
const findingOf = key => state.findings.find(x => findingId(x) === key);
document.addEventListener('click', e => {
  const b = e.target.closest('[data-act]');
  if (!b) {
    // a click on a finding's row opens or closes it; one inside its detail, or on a link, does not
    const tr = e.target.closest('tr[data-find]');
    if (tr && !e.target.closest('a')) { const f = findingOf(tr.dataset.find); if (f) openFinding(f); return; }
    const row = e.target.closest('[data-seen]');
    if (row) openSeen(row.dataset.seen);
    return;
  }
  const s = state.settings, act = b.dataset.act, key = b.dataset.key;
  if (act === 'raw') toggleRaw(key, b.dataset.id);
  else if (act === 'review') setStatus(key, 'reviewed');
  else if (act === 'reopen') setStatus(key, '');
  else if (act === 'except') { b.disabled = true; addException(key); }
  else if (act === 'more') { state.more[key] = !state.more[key]; delete state.shown[key]; render(); }
  else if (act === 'page') { state.shown[key] = (state.shown[key] || PAGE) + PAGE; render(); }
  else if (act === 'save') save();
  else if (act === 'discard') { s.draft.clear(); state.note = ''; render(); }
  else if (act === 'copy') navigator.clipboard.writeText(shownQuery(state.page, state.how, state.views[state.page])).then(() => { b.textContent = 'Copied'; });
  else if (act === 'step') pickStep(Number(b.dataset.n));
  else if (act === 'example') pickExample(Number(b.dataset.n), Number(b.dataset.step) || 0);
  else if (act === 'play') togglePlay();
  else if (act === 'lineage') loadLineage();
  else if (act === 'show') { state.how.show = b.dataset.v; render(); }
  else if (act === 'all') { state.how.all = !state.how.all; render(); }
  else if (act === 'add') addItem(key);
  else if (act === 'rm') { s.set(key, b.dataset.value, { enabled: false }); state.note = ''; render(); }
  else if (act === 'restore') { s.set(key, b.dataset.value, { enabled: true }); state.note = ''; render(); }
});
document.addEventListener('toggle', e => { if (e.target.dataset && e.target.dataset.more) state.more[e.target.dataset.more] = e.target.open; }, true);
document.addEventListener('keydown', e => {
  if (e.key === 'Enter' && e.target.dataset && e.target.dataset.add) { e.preventDefault(); addItem(e.target.dataset.add); }
  if ((e.key === 'Enter' || e.key === ' ') && e.target.matches && e.target.matches('tr[data-find]')) { e.preventDefault(); const f = findingOf(e.target.dataset.find); if (f) openFinding(f); }
  if ((e.key === 'Enter' || e.key === ' ') && e.target.matches && e.target.matches('[data-seen]')) { e.preventDefault(); openSeen(e.target.dataset.seen); }
});
document.addEventListener('change', e => {
  const t = e.target, s = state.settings;
  if (t.id === 'range') { state.hours = Number(t.value); load(); return; }
  if (t.id === 'agent') { state.agent = t.value; load(); return; }
  if (t.dataset && t.dataset.how === 'view') { state.how.view = t.value; state.how.show = 'running'; render(); return; }
  if (!t.dataset || !t.dataset.field || !s) return;
  const key = t.dataset.key, item = t.dataset.item || '';
  if (t.dataset.field === 'check') s.set(key, item, { enabled: t.checked });
  else if (t.dataset.field === 'onoff') s.set(key, item, { value_text: t.checked ? 'on' : 'off', value_num: 1 });
  else if (t.dataset.field === 'toggle') s.set(key, '', { value_num: t.checked ? 1 : 0 });
  else if (t.dataset.field === 'number') { const v = Math.min(Number(t.max), Math.max(Number(t.min), Number(t.value) || 0)); s.set(key, '', { value_num: v }); }
  else if (t.dataset.field === 'choice') s.set(key, item, { value_text: t.value, value_num: 1 });
  state.note = ''; render();
});
window.addEventListener('hashchange', () => {
  const before = state.page + state.tab; readHash();
  if (before !== state.page + state.tab) { state.base = {}; state.observed = []; state.open = {}; state.more = {}; state.seen = {}; state.shown = {}; state.settings = null; stopPlay(); state.how = { step: 0, ex: 0, playing: false, view: '', show: 'running', all: false }; followed = ''; }
  enter();
  render(); load();
});
window.addEventListener('beforeunload', e => { if (state.settings && state.settings.dirty) e.preventDefault(); });

$('range').innerHTML = RANGES.map(r => `<option value="${r[0]}" ${r[0] === state.hours ? 'selected' : ''}>${r[1]}</option>`).join('');
$('monitor').href = '../agent-monitor/' + location.search;
$('retry').addEventListener('click', () => load());
// What a threat's screen reads once when it is opened: its settings on that tab, and its views (for the
// "Query changed" tag on every tab, and again whenever How it works is opened).
// The topology of the app's database with its functions (extraResources=udf), for the Lineage tab: one read when the tab opens and on "Try again".
async function loadLineage() {
  state.lineage = { loading: true }; render();
  try {
    const res = await fetch(`/${encodeURIComponent(cfg.workspace || 'default')}/api/v1beta2/topology?db=${encodeURIComponent(cfg.db)}&extraResources=udf`, { credentials: 'same-origin', redirect: 'manual', headers: { Accept: 'application/json' } });
    if (res.status === 401 || res.type === 'opaqueredirect') throw new Error('Your Timeplus session has ended. Sign in again in the console, then reload this page.');
    if (!res.ok) throw new Error(res.status + ' ' + res.statusText);
    state.lineage = { topology: await res.json() };
  } catch (e) { state.lineage = { error: e.message || String(e) }; }
  render();
}
function enter() {
  if (state.page === 'attention') return;
  if (state.tab === 'settings' && !state.settings) loadSettings();
  if (state.tab === 'settings' && state.focus && SCREENS[state.page].settings.advanced.some(sec => sectionSlug(sec.title) === state.focus)) state.more.advanced = true;
  if (state.tab === 'how' || !state.views[state.page]) loadViews(state.page);
  if (state.tab === 'lineage' && !(state.lineage && (state.lineage.topology || state.lineage.loading))) loadLineage();
}
readHash(); render(); load(); enter();
// Bounded queries on a timer. The settings tab is left alone while it is open: a redraw under an edit helps nobody.
setInterval(() => { if (!document.hidden && state.tab !== 'settings') load(); }, 15000);
