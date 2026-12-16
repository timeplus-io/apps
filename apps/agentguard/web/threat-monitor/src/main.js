// Threat Monitoring (timeplus-io/apps#120, redesigned in #129). The page is built around one
// object, the finding: a start page with what needs a look across all threats, and one screen per
// threat with its findings, what was observed, and its settings. Served by Timeplus on the
// console's origin; it queries with the viewer's session and loads nothing from another host.
import { getContext, onContextChange } from '../../agent-rooms/vendor/tp-context.js';
import { runQuery } from '../../agent-rooms/src/timeplus.js';
import { RANGES, findingsSQL, statusSQL, setStatusSQL, sameCountSQL, contextSQL, agentsSQL, baselineSQL, detailSQL, configSQL, rulesConfigSQL, defaultsSQL, inForceSQL, viewsSQL, installedSQL, stoppedSQL, stoppedLocalSQL, saveSQL,
  evidenceSQL, resultSQL, sinkByTimeSQL, sourceByTimeSQL, rawEventSQL, outsideMoreSQL, recentCallsSQL, unknownProgramsSQL, notOutsideToolsSQL, nothingReadSQL } from './queries.js';
import { WHICH, knownPrograms, internalTools, drawUnrecognised, rowOf } from './unrecognised.js';
import { SCREENS, THREATS, tally, findingId, needsLook, bySeriousness } from './rules.js';
import { PARTS, LISTS, matchedPlace, ruleOf, isShared, partsOf, appliesTo, settingPlace, MOVED_PART } from './parts.js';
import { drawSettings, listId } from './settingsview.js';
import { parseCall, testSQL, explain, readOf, stepsOf, downloadAnswer, roleless, perRule } from './testbox.js';
import { esc, evidencePairs, findingRows, findingDetail } from './evidence.js';
import { observedList, PAGE } from './observed.js';
import { Settings, valueError } from './settings.js';
import { viewsOf, viewState, changedTag } from './steps.js';
import { ruleLineage, lineageMode, drawLineage } from './lineage.js';
import { createController } from './fw/controller.js';

const cfg = getContext({ db: 'ag', theme: 'light' });
// The helper keeps <html data-theme> current. The Lineage tab also depends on what the console can do
// (`capabilities`, known from its first message) and on the theme, which is part of the frame's address.
let heard = false, waited = false;
onContextChange(() => { heard = true; if (state.tab === 'lineage') render(); });
setTimeout(() => { waited = true; if (state.tab === 'lineage') render(); }, 1500);   // an older console never answers
const $ = id => document.getElementById(id);
const num = n => (Number(n) || 0).toLocaleString('en-US');
const KINDS = { claudecode: 'Claude Code', codex: 'Codex', hermes: 'Hermes', openclaw: 'OpenClaw', openinference: 'OpenInference' };
const TABS = [['findings', 'Findings'], ['observed', 'Observed'], ['settings', 'Settings'], ['lineage', 'Lineage']];

const state = {
  page: 'attention', tab: 'findings', want: '',          // the start page or a rule id; its tab; a finding to open (deep link)
  focus: '', focused: false,                              // the section of the settings a link named (#rp-001/settings/actions), and whether it was scrolled to
  hours: 24, agent: '', findings: [], statuses: new Map(), agents: [], context: {}, base: {}, observed: [],
  settings: null, note: '', saving: false,
  editing: '', confirm: '', tests: {}, newSeen: 0, newSeenFor: '',         // Settings: the value edited in place, the list whose Reset is asked, the test box of each part, the upgrade whose new values were seen
  nr: null,   // Not recognised on the Observed tab: { loading, error, note, programs, tools, nothing }
  lineage: null,   // the Lineage tab: { loading, error, topology } of the database, read when the tab opens
  views: {},   // what is known about each threat's views, by rule: { loaded, running, installed, stopped }
  open: {},   // the findings that are open, by finding id: { loading, items, note, raw, finding, same }
  more: {},   // the quiet lists shown in full: { recorded, reviewed }
  seen: {},   // the rows of the Observed list that are open, by row id: { loading, excerpt, marker, note }
  shown: {},  // how many rows of a list are shown, by list: 25, and 25 more with each "Show more"
  loaded: false,
};

async function rows(sql) { const out = []; await runQuery(cfg, sql, { onRows: r => out.push(...r) }); return out; }
// The Settings pages of the rule framework (#198): Test, Actions, Patterns, Rules, at #settings/<page>
const fw = createController({ rows, db: cfg.db, render: () => render() });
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

// ---- routing: #attention, #rp-003/findings, #rp-003/findings/<finding id>, #shared/settings/<part> ----
function readHash() {
  const fp = /^#settings(?:\/(test|actions|patterns|rules))?$/.exec(location.hash);
  if (fp) { state.page = 'fw'; state.fwPage = fp[1] || 'test'; state.tab = 'settings'; state.want = ''; state.focus = ''; return; }
  // the part every rule had in 0.21, "How a tool call is read", is the Tools section of Shared settings (#174)
  if (/^#rp-00[1-4]\/settings\/how-a-tool-call-is-read$/.test(location.hash)) history.replaceState(null, '', '#shared/settings/tools');
  const sh = /^#shared(?:\/settings)?(?:\/(.+))?$/.exec(location.hash);
  if (sh) {
    state.page = 'shared'; state.tab = 'settings'; state.want = '';
    const focus = sh[1] ? decodeURIComponent(sh[1]) : '';
    if (focus !== state.focus) { state.focus = focus; state.focused = false; }
    return;
  }
  const m = /^#(rp-00[1-4])(?:\/(findings|observed|settings|how|lineage|overview|activity))?(?:\/(.+))?$/.exec(location.hash);
  if (!m) { state.page = 'attention'; state.tab = 'findings'; state.want = ''; return; }
  // the tabs of the first version lead to the findings; How it works, removed in 0.21.0, to the settings by step
  state.page = m[1]; state.tab = m[2] === 'how' ? 'settings' : ['observed', 'settings', 'lineage'].includes(m[2]) ? m[2] : 'findings';
  if (m[2] === 'how') history.replaceState(null, '', `#${m[1]}/settings`);
  const rest = m[3] ? decodeURIComponent(m[3]) : '', focus = state.tab === 'settings' ? MOVED_PART[rest] || rest : '';   // a part renamed in 0.22.0 keeps its old link
  if (focus !== state.focus) { state.focus = focus; state.focused = false; }
  state.want = state.tab === 'findings' ? rest : '';
}

// ---- loading ----
let loadSeq = 0;
async function load() {
  const seq = ++loadSeq, f = { hours: state.hours, agent: state.agent }, rule = /^rp-/.test(state.page) ? state.page : '';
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
    // what AgentGuard ships is optional: an install from before 0.21 has none, and offers no Reset
    const [conf, defaults, others] = await Promise.all([rows(configSQL(cfg.db, rule)), rows(defaultsSQL(cfg.db, rule)).catch(() => []), rule === 'shared' ? rows(rulesConfigSQL(cfg.db)) : []]);
    if (rule !== state.page) return;
    state.others = rule === 'shared' ? new Settings(others) : null;   // the rules' own rows: what each rule makes of a test on Shared settings
    state.settings = new Settings(conf, { defaults, ruleOf: key => ruleOf(rule, key) }); state.note = '';
    // the values an upgrade brought are marked New until the viewer has seen this rule's Settings once after it:
    // the mark is read once per visit (a reload after a save keeps the tags) and written when Settings is drawn
    if (state.newSeenFor !== rule) { try { state.newSeen = Number(localStorage.getItem(seenMark(rule))) || 0; } catch { state.newSeen = 0; } state.newSeenFor = rule; }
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
    THREATS.map(r => `<a class="nav${r === state.page ? ' on' : ''}" href="#${r}/findings"><span>${esc(SCREENS[r].nav)}</span>${count(tally(state.findings, state.statuses, r).review)}</a>`).join('') +
    `<h3>SETTINGS</h3>` + fw.pages.map(([id, name]) => `<a class="nav${state.page === 'fw' && state.fwPage === id ? ' on' : ''}" href="#settings/${id}"><span>${esc(name)}</span></a>`).join('') +
    `<a class="nav${state.page === 'shared' ? ' on' : ''}" href="#shared/settings"><span>Shared settings</span></a>`;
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
  return `<section class="card"><p class="lead">${esc(o.says)}</p>${body}</section>${drawUnrecognised(state.page, state.nr)}`;
}
// Not recognised (#163): read when the Observed tab opens and when the range or the agent changes, not on
// the timer. It needs the settings, to leave out what a list knows.
async function loadUnrecognised(note = '') {
  const rule = state.page, f = { hours: state.hours, agent: state.agent };
  state.nr = { ...(state.nr || {}), loading: true, error: '', note };
  render();
  try {
    if (!state.settings) await loadSettings();
    const s = state.settings, which = WHICH[rule], known = knownPrograms(s), internal = internalTools(s);
    const [programs, tools, nothing] = await Promise.all([which.includes('programs') ? rows(unknownProgramsSQL(cfg.db, f, known)) : null,
      which.includes('tools') ? rows(notOutsideToolsSQL(cfg.db, f, internal)) : null, which.includes('nothing') ? rows(nothingReadSQL(cfg.db, f, internal)) : null]);
    if (rule !== state.page) return;
    state.nr = { loading: false, note, programs, tools, nothing };
  } catch (e) { state.nr = { loading: false, note, error: 'Could not be read: ' + (e.message || e) }; }
  render();
}
// The action adds the value to its list and saves it at once, as adding it on Settings and saving does.
async function addUnrecognised(id, value) {
  const sel = $('body').querySelector(`[data-nr="${CSS.escape(id)}"]`), rule = state.page;
  if (!sel || !state.settings) return;
  const ex = ((state.nr && state.nr.programs) || []).find(r => 'prog|' + r.program === id), row = rowOf(sel.value, value, ex ? ex.example : '');
  const was = state.settings.get(row.key, row.value);
  try {
    const started = Date.now();
    await rows(saveSQL(cfg.db, rule, [{ ...row, rule_id: ruleOf(rule, row.key), revision: was ? was.revision : 0 }], 'console'));
    await inForce(rule, started);
    state.settings = null; await loadSettings();
    const place = settingPlace(rule, row.key, row.value), reach = appliesTo(rule, [row.key]).map(r => SCREENS[r].nav);
    loadUnrecognised(`Added ${row.value} to ${place ? place.name : LISTS[row.key].label}. Applies to ${reach.length > 1 ? reach.slice(0, -1).join(', ') + ' and ' + reach[reach.length - 1] : reach[0]}.`);
  } catch (e) { fail(e); }
}

const seenMark = rule => `agentguard.seen-upgrade.${cfg.db}.${rule}`;
function markSeen() { const s = state.settings; if (s && s.upgradedAt) try { localStorage.setItem(seenMark(state.page), String(s.upgradedAt)); } catch { /* no storage: the tags show again next time */ } }
const drawSettingsTab = () => (markSeen(), drawSettings(state.settings, { rule: state.page, focus: state.focus, editing: state.editing, confirm: state.confirm, open: state.more, tests: state.tests, note: state.note, saving: state.saving, seen: state.newSeen, when, views: state.views[state.page] && viewState(state.page, state.views[state.page]) }));

// Shared settings (#174): the lists more than one rule reads, edited once for all of them
function drawShared() {
  $('head').innerHTML = '<h1>Shared settings</h1><p class="lead">Lists that more than one rule reads. A change here applies to every rule that reads the list.</p>';
  $('tabs').hidden = true;
  return drawSettingsTab();
}

function drawThreat() {
  const sc = SCREENS[state.page], mine = state.findings.filter(e => e.rule_id === state.page), c = tally(state.findings, state.statuses, state.page);
  const funnel = sc.funnel(c, state.base).map(([n, words], i, a) => `<div class="fstep${i === a.length - 1 && Number(n) ? ' last' : ''}"><b class="num">${num(n)}</b><span>${esc(words)}</span></div>`).join('<span class="arrow" aria-hidden="true">→</span>');
  $('head').innerHTML = `<h1>${esc(sc.nav)}${changedTag(state.views[state.page] && viewState(state.page, state.views[state.page]))}</h1><p class="lead">${esc(sc.lead)}</p><div class="funnel" aria-label="How the findings narrow down">${funnel}${state.loaded ? `<span class="mut">in ${esc(sessions())}</span>` : ''}</div>`;
  $('tabs').hidden = false;
  $('tabs').innerHTML = TABS.map(t => `<a role="tab" aria-selected="${t[0] === state.tab}" class="tab${t[0] === state.tab ? ' on' : ''}" href="#${state.page}/${t[0]}">${t[1]}${t[0] === 'findings' && c.review ? ` <span class="count">${num(c.review)}</span>` : ''}</a>`).join('');
  if (state.tab === 'lineage') { const c = getContext(), l = state.lineage;
    return drawLineage(l && { loading: l.loading, error: l.error, graph: l.topology && ruleLineage(l.topology, cfg.db, state.page) },
      { rule: state.page, title: sc.nav, workspace: cfg.workspace, db: cfg.db, theme: c.theme, mode: lineageMode({ framed: window.parent !== window, capabilities: c.capabilities, heard, waited }) }); }
  return state.tab === 'observed' ? drawObserved(sc) : state.tab === 'settings' ? drawSettingsTab() : drawFindings(sc, mine);
}

function render() {
  drawNav();
  if (state.page === 'fw') $('head').innerHTML = fw.head(state.fwPage);
  const body = state.page === 'attention' ? drawAttention() : state.page === 'fw' ? fw.draw(state.fwPage) : state.page === 'shared' ? drawShared() : drawThreat();
  // an input the viewer is typing in keeps its text and the focus when the page is drawn again
  const el = $('body'), a = document.activeElement, typed = a && el.contains(a) && ['add', 'test', 'edit', 'fwin'].find(k => a.dataset[k] !== undefined);
  const keep = typed ? { sel: `[data-${typed}="${CSS.escape(a.dataset[typed])}"]${typed === 'edit' ? `[data-value="${CSS.escape(a.dataset.value)}"]` : ''}`, v: a.value, at: a.selectionStart } : null;
  if (el._h !== body) {
    // a list keeps its place when a finding opens or the page reads again
    const focus = a && el.contains(a) && a.dataset.find, seen = a && el.contains(a) && a.dataset.seen, y = window.scrollY;
    const kept = a && el.contains(a) && a.dataset.keep;
    el._h = body; el.innerHTML = body;
    if (kept) { const n = el.querySelector(`[data-keep="${CSS.escape(kept)}"]`); if (n) n.focus({ preventScroll: true }); }
    if (focus) { const n = [...el.querySelectorAll('tr[data-find]')].find(t => t.dataset.find === focus); if (n) n.focus({ preventScroll: true }); }
    if (seen) { const n = [...el.querySelectorAll('[data-seen]')].find(t => t.dataset.seen === seen); if (n) n.focus({ preventScroll: true }); }
    window.scrollTo(0, y);
  }
  // a link to one setting (from a finding): its section is brought into view once, and stays marked
  if (state.focus && !state.focused && state.tab === 'settings') { const n = el.querySelector(`[data-sec="${CSS.escape(state.focus)}"]`); if (n) { state.focused = true; window.scrollTo(0, Math.max(0, n.getBoundingClientRect().top + window.scrollY - 96)); } }
  // a box of the framework's pages takes its text from the page's state (it is emptied after an Add)
  if (keep) { const n = el.querySelector(keep.sel); if (n) { if (typed !== 'fwin') n.value = keep.v; n.focus(); try { n.setSelectionRange(keep.at, keep.at); } catch { /* not a text input */ } } }
}

// ---- events ----
// ---- Settings: a value added, edited, deleted; a list reset; a test ----
const listOf = id => { const [key, only] = id.split('|'); return { key, only, L: LISTS[key] }; };
function addItem(id) {
  const { key, only, L } = listOf(id), body = $('body');
  const input = body.querySelector(`[data-add="${CSS.escape(id)}"]`), msg = body.querySelector(`[data-msg="${CSS.escape(id)}"]`);
  const formSel = body.querySelector(`[data-form="${CSS.escape(id)}"]`), kindSel = body.querySelector(`[data-kind="${CSS.escape(id)}"]`);
  const form = formSel ? formSel.value : L.forms[0], v = form === 'pattern' ? input.value : input.value.trim();   // a pattern keeps its spaces
  if (!v.trim()) return;
  const bad = valueError(v, form);
  if (bad) { msg.textContent = `Not added: ${bad}.`; return; }
  const was = state.settings.get(key, v);
  if (was && was.enabled !== false) { msg.textContent = 'It is in the list already.'; return; }
  // a value added under a kind is of that kind; under a list with kinds, of the kind chosen
  const field = partsOf(state.page).flatMap(p => p.fields.flatMap(f => f.kind === 'list' ? [f] : f.lists || [])).find(l => listId(l) === id) || {};
  const text = field.text || (kindSel ? kindSel.value : only || '');
  state.settings.set(key, v, { enabled: true, form, value_text: text, note: 'added in the console' });
  input.value = ''; msg.textContent = ''; state.note = ''; render();
}
function finishEdit(id, from) {
  const { key, L } = listOf(id), input = $('body').querySelector(`[data-edit="${CSS.escape(id)}"][data-value="${CSS.escape(from)}"]`);
  if (!input) { state.editing = ''; render(); return; }
  const row = state.settings.get(key, from) || {}, form = row.form || L.forms[0], v = form === 'pattern' ? input.value : input.value.trim(), msg = $('body').querySelector(`[data-msg="${CSS.escape(id)}"]`);
  const bad = v === from ? '' : valueError(v, form);
  if (bad) { msg.textContent = `Not changed: ${bad}.`; return; }
  if (v !== from && !state.settings.rename(key, from, v)) { msg.textContent = 'Not changed: it is in the list already.'; return; }
  state.editing = ''; state.note = ''; render();
}
async function runTest(partId) {
  const part = partsOf(state.page).find(p => p.id === partId), input = $('body').querySelector(`[data-test="${CSS.escape(partId)}"]`), s = state.settings;
  const text = input ? input.value.trim() : '';
  if (!part || !text || !s) return;
  const t = state.tests[partId] = { text, loading: true };
  render();
  try {
    if (part.test === 'text') Object.assign(t, { loading: false, result: { read: [], hits: explain(part, s, {}, { tool: '' }, text) } });
    else {
      const call = parseCall(text), [r] = await rows(testSQL(call, s));
      const x = JSON.parse(r.x || '{}'), d = r.d || ['', ''], installs = (r.i || []).map(j => JSON.parse(j));
      if (x.error) throw new Error('The call could not be read: ' + x.error);
      if (part.test === 'whole') {
        const st = stepsOf(x, s);
        Object.assign(t, { loading: false, result: { read: readOf(x), installs, whole: { ...st, download: downloadAnswer(d, st.steps, s), roleless: roleless(st.steps), rules: perRule(PARTS, both(s, state.others), x, call, d) } } });
      } else Object.assign(t, { loading: false, result: { read: readOf(x), hits: explain(part, s, x, call, '', { download: d }), installs } });
    }
  } catch (e) { Object.assign(t, { loading: false, error: e.message || String(e) }); }
  if (state.tests[partId] === t) render();
}
// The settings a rule reads in a test of Shared settings: the shared lists as they are on the page, the rule's own as stored
const both = (s, o) => !o ? s : { items: (k, only) => (isShared(k) ? s : o).items(k, only), get: (k, v) => (isShared(k) ? s : o).get(k, v), text: (k, v, f) => (isShared(k) ? s : o).text(k, v, f), num: (k, f) => (isShared(k) ? s : o).num(k, f) };
async function loadRecent(partId) {
  const t = state.tests[partId] = { ...(state.tests[partId] || {}), recent: [] };
  try { t.recent = (await rows(recentCallsSQL(cfg.db))).map(r => r.tool_name === 'Bash' && /^\{"command":/.test(r.input) ? (JSON.parse(r.input).command || r.input) : `${r.tool_name} ${r.input}`); }
  catch (e) { t.error = e.message || String(e); }
  render();
}
const findingOf = key => state.findings.find(x => findingId(x) === key);
document.addEventListener('click', e => {
  // the framework's pages: buttons and switches; a select or a text box acts on change
  const f = e.target.closest('[data-fw]');
  if (f && (f.tagName === 'BUTTON' || f.type === 'checkbox')) { fw.click(f); return; }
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
  else if (act === 'lineage') loadLineage();
  else if (act === 'add') addItem(b.dataset.list);
  else if (act === 'rm') { s.set(key, b.dataset.value, { enabled: false }); state.note = ''; render(); }
  else if (act === 'undo') { s.undo(key, b.dataset.value); state.note = ''; render(); }
  else if (act === 'edit') { state.editing = b.dataset.list + '\u0000' + b.dataset.value; render(); const n = $('body').querySelector('input.edit'); if (n) n.focus(); }
  else if (act === 'editok') finishEdit(b.dataset.list, b.dataset.value);
  else if (act === 'editno') { state.editing = ''; render(); }
  else if (act === 'askreset') { state.confirm = b.dataset.list; render(); }
  else if (act === 'noreset') { state.confirm = ''; render(); }
  else if (act === 'reset') { s.reset(key, b.dataset.only); state.confirm = ''; state.note = ''; render(); }
  else if (act === 'test') runTest(b.dataset.part);
  else if (act === 'addrole') { s.set(key, b.dataset.value, { enabled: true, form: 'name', value_text: '', note: 'added in the test' }); state.note = ''; runTest('test'); }
  else if (act === 'nradd') { b.disabled = true; addUnrecognised(b.dataset.id, b.dataset.value); }
  else if (act === 'recent') loadRecent(b.dataset.part);
  else if (act === 'pick') { const t = state.tests[b.dataset.part]; if (t && t.recent) { t.text = t.recent[Number(b.dataset.n)]; t.recent = null; t.result = null; render(); runTest(b.dataset.part); } }
});
document.addEventListener('toggle', e => { if (e.target.dataset && e.target.dataset.more) state.more[e.target.dataset.more] = e.target.open; }, true);
document.addEventListener('keydown', e => {
  const d = e.target.dataset || {};
  if (e.key === 'Enter' && d.add) { e.preventDefault(); addItem(d.add); }
  // Enter in a box of the framework's pages presses the button beside it
  if (e.key === 'Enter' && d.fwin && e.target.tagName === 'INPUT') { e.preventDefault(); fw.input(e.target); const n = e.target.closest('.add, .tbox, .card'); const btn = n && n.querySelector('button[data-fw]:not([data-fw="cancel"])'); if (btn) fw.click(btn); }
  if (e.key === 'Enter' && d.test) { e.preventDefault(); runTest(d.test); }
  if (e.key === 'Enter' && d.edit) { e.preventDefault(); finishEdit(d.edit, d.value); }
  if (e.key === 'Escape' && d.edit) { e.preventDefault(); state.editing = ''; render(); }
  if ((e.key === 'Enter' || e.key === ' ') && e.target.matches && e.target.matches('tr[data-find]')) { e.preventDefault(); const f = findingOf(e.target.dataset.find); if (f) openFinding(f); }
  if ((e.key === 'Enter' || e.key === ' ') && e.target.matches && e.target.matches('[data-seen]')) { e.preventDefault(); openSeen(e.target.dataset.seen); }
});
document.addEventListener('input', e => { if (e.target.dataset && e.target.dataset.fwin) fw.input(e.target); });
document.addEventListener('change', e => {
  const t = e.target, s = state.settings;
  if (t.dataset && (t.dataset.fwin || (t.dataset.fw && t.tagName === 'SELECT'))) { fw.change(t); return; }
  if (t.id === 'range') { state.hours = Number(t.value); load(); if (state.tab === 'observed' && state.page !== 'attention') loadUnrecognised(); return; }
  if (t.id === 'agent') { state.agent = t.value; load(); if (state.tab === 'observed' && state.page !== 'attention') loadUnrecognised(); return; }
  if (!t.dataset || !t.dataset.field || !s) return;
  const key = t.dataset.key, item = t.dataset.item || '';
  if (t.dataset.field === 'check') s.set(key, item, { enabled: t.checked });
  else if (t.dataset.field === 'onoff') s.set(key, item, { value_text: t.checked ? 'on' : 'off', value_num: 1 });
  else if (t.dataset.field === 'toggle') s.set(key, '', { value_num: t.checked ? 1 : 0 });
  else if (t.dataset.field === 'number') { const v = Math.min(Number(t.max), Math.max(Number(t.min), Number(t.value) || 0)); s.set(key, '', { value_num: v }); }
  else if (t.dataset.field === 'choice') s.set(key, item, { value_text: t.value, value_num: t.value ? 1 : 0 });
  state.note = ''; render();
});
window.addEventListener('hashchange', () => {
  const before = state.page + state.tab; readHash();
  if (before !== state.page + state.tab) { state.base = {}; state.observed = []; state.open = {}; state.more = {}; state.seen = {}; state.shown = {}; state.settings = null; state.editing = ''; state.confirm = ''; state.tests = {}; state.nr = null; state.newSeenFor = ''; }
  enter();
  render(); load();
});
window.addEventListener('beforeunload', e => { if ((state.settings && state.settings.dirty) || fw.dirty) e.preventDefault(); });

$('range').innerHTML = RANGES.map(r => `<option value="${r[0]}" ${r[0] === state.hours ? 'selected' : ''}>${r[1]}</option>`).join('');
$('monitor').href = '../agent-monitor/' + location.search;
$('retry').addEventListener('click', () => load());
// What a threat's screen reads once when it is opened: its settings on that tab, and its views (for the
// "Query changed" tag on every tab, and the notice on Settings, read again whenever Settings is opened).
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
  if (state.page === 'fw') { if (!fw.st.fw) fw.load(); return; }
  if (state.page === 'shared') { if (!state.settings) loadSettings(); return; }
  if (state.tab === 'settings' && !state.settings) loadSettings();
  if (state.tab === 'observed' && !state.nr) loadUnrecognised();
  if (state.tab === 'settings' || !state.views[state.page]) loadViews(state.page);
  if (state.tab === 'lineage' && !(state.lineage && (state.lineage.topology || state.lineage.loading))) loadLineage();
}
readHash(); render(); load(); enter();
// Bounded queries on a timer. The settings tab is left alone while it is open: a redraw under an edit helps nobody.
setInterval(() => { if (!document.hidden && state.tab !== 'settings') load(); }, 15000);
