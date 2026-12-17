// Threat Monitoring (timeplus-io/apps#120, redesigned in #129, on the rule framework since #198). The page is
// built around one object, the finding: a start page with what needs a look across all rules, and one screen
// per rule with its findings, what was observed, its rows and the views that run it. The rules are those of
// the framework's settings, the four shipped and any a deployment adds. Served by Timeplus on the console's
// origin; it queries with the viewer's session and loads nothing from another host.
import { getContext, onContextChange } from '../../agent-rooms/vendor/tp-context.js';
import { runQuery } from '../../agent-rooms/src/timeplus.js';
import { RANGES, findingsSQL, statusSQL, setStatusSQL, contextSQL, agentsSQL, baselineSQL, observedSQL, actionContentSQL, configSQL, defaultsSQL, inForceSQL,
  viewsSQL, installedSQL, stoppedSQL, stoppedLocalSQL, saveSQL, evidenceSQL, resultSQL, rawEventSQL } from './queries.js';
import { sentence, why, observedOf, observedSpec } from './finding.js';
import { LISTS, partsOf } from './parts.js';
import { drawSettings, listId } from './settingsview.js';
import { esc, evidencePairs, findingRows, findingDetail } from './evidence.js';
import { observedList, PAGE } from './observed.js';
import { Settings, valueError } from './settings.js';
import { viewsOf, viewState, viewNotice, changedTag } from './steps.js';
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
const RANK = { critical: 3, warning: 2, info: 1 };

const state = {
  page: 'attention', tab: 'findings', want: '',          // the start page, 'fw', 'shared' or a rule id; its tab; a finding to open (deep link)
  focus: '', focused: false,                              // the section of Shared settings a link named, and whether it was scrolled to
  hours: 24, agent: '', findings: [], statuses: new Map(), agents: [], context: {}, base: {}, observed: [],
  settings: null, note: '', saving: false, editing: '', confirm: '', newSeen: 0,   // Shared settings
  lineage: null,   // the Lineage tab: { loading, error, topology } of the database, read when the tab opens
  views: null,     // what is known about the views that run the rules: { loaded, running, installed, stopped }
  open: {},   // the findings that are open, by finding id: { loading, items, note, raw, finding }
  more: {},   // the quiet lists shown in full: { recorded, reviewed }
  seen: {},   // the rows of the Observed list that are open, by row id: { loading, excerpt, marked, note }
  shown: {},  // how many rows of a list are shown, by list: 25, and 25 more with each "Show more"
  loaded: false,
};

async function rows(sql) { const out = []; await runQuery(cfg, sql, { onRows: r => out.push(...r) }); return out; }
// The settings of the rule framework (#198): its pages at #settings/<page>, and the rules and names this page shows
const fw = createController({ rows, db: cfg.db, render: () => render() });
const FW = () => fw.st.fw;
/** The rules to list: those of the settings that are on, and any rule a finding names that the settings do not. */
function rules() {
  const list = FW() ? FW().ruleList().filter(r => r.enabled).map(r => ({ id: r.id, name: r.name, sentence: r.sentence })) : [];
  for (const id of new Set(state.findings.map(e => e.rule_id))) if (!list.some(r => r.id === id)) list.push({ id, name: id, sentence: '' });
  return list;
}
const ruleOf = id => rules().find(r => r.id === id) || { id, name: id, sentence: '' };
const names = () => ({ action: Object.fromEntries(FW() ? FW().actions().map(a => [a.name, a.label]) : []), pattern: Object.fromEntries(FW() ? FW().patternList().map(p => [p.pattern, p.label]) : []) });
const isRule = () => !['attention', 'fw', 'shared'].includes(state.page);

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

// ---- routing: #attention, #rp-003/findings, #rp-003/findings/<finding id>, #settings/<page>, #shared/settings/<part> ----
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
  const m = /^#([a-z][a-z0-9-]{0,31})(?:\/(findings|observed|settings|how|lineage|overview|activity))?(?:\/(.+))?$/.exec(location.hash);
  if (!m || m[1] === 'attention') { state.page = 'attention'; state.tab = 'findings'; state.want = ''; return; }
  // the tabs of the first version lead to the findings; How it works, removed in 0.21.0, to the settings
  state.page = m[1]; state.tab = m[2] === 'how' ? 'settings' : ['observed', 'settings', 'lineage'].includes(m[2]) ? m[2] : 'findings';
  if (m[2] === 'how' || (m[2] === 'settings' && m[3])) history.replaceState(null, '', `#${m[1]}/settings`);   // the parts of the rules of 0.22 are gone
  state.want = state.tab === 'findings' && m[3] ? decodeURIComponent(m[3]) : '';
}

// ---- loading ----
let loadSeq = 0;
async function load() {
  const seq = ++loadSeq, f = { hours: state.hours, agent: state.agent }, rule = isRule() ? state.page : '';
  try {
    const [findings, statuses, agents, context] = await Promise.all([rows(findingsSQL(cfg.db, f)), rows(statusSQL(cfg.db)), rows(agentsSQL(cfg.db, { hours: state.hours })), rows(contextSQL(cfg.db, f))]);
    const list = rule ? observedOf(FW(), rule) : [];
    const base = rule ? await rows(baselineSQL(cfg.db, list, f)) : [];
    const observed = rule && state.tab === 'observed' ? await rows(observedSQL(cfg.db, list, f)) : state.observed;
    if (seq !== loadSeq) return;
    Object.assign(state, { findings, statuses: new Map(statuses.map(s => [s.finding_id, s])), agents, context: context[0] || {}, base: base[0] || {}, observed, loaded: true });
    fresh();
    if (state.want) { const e = findings.find(x => findingId(x) === state.want); state.want = ''; if (e && !state.open[findingId(e)]) openFinding(e); }
    render();
  } catch (e) { if (seq === loadSeq) failRead(e); }
}
// Shared settings: the lists of rule_id 'shared' that say how a tool call is read
async function loadSettings() {
  try {
    // what AgentGuard ships is optional: an install from before 0.21 has none, and offers no Reset
    const [conf, defaults] = await Promise.all([rows(configSQL(cfg.db, 'shared')), rows(defaultsSQL(cfg.db, 'shared')).catch(() => [])]);
    state.settings = new Settings(conf, { defaults, ruleOf: () => 'shared' }); state.note = '';
    // the values an upgrade brought are marked New until the viewer has seen the page once after it
    try { state.newSeen = Number(localStorage.getItem(seenMark())) || 0; } catch { state.newSeen = 0; }
    render();
  } catch (e) { failRead(e); }
}
// The views that run the rules (#136): the query each one runs, the query AgentGuard recorded when it installed
// it, and whether it is stopped. The last two are optional: an app upgraded from before 0.20 has no record
// until its first upgrade, and a server may have neither of the two places a stopped view shows in.
async function loadViews() {
  const list = viewsOf(), soft = sql => rows(sql).catch(() => []);
  try {
    const [running, installed, stopped] = await Promise.all([rows(viewsSQL(cfg.db, list)), soft(installedSQL(cfg.db, list)), rows(stoppedSQL(cfg.db, list)).catch(() => soft(stoppedLocalSQL(cfg.db, list)))]);
    state.views = { loaded: true, running: Object.fromEntries(running.map(r => [r.name, r.sql])), installed: Object.fromEntries(installed.map(r => [r.view, r])), stopped: Object.fromEntries(stopped.map(r => [r.name, r.state])) };
    render();
  } catch (e) { failRead(e); }
}
// The running views read a roll-up of the settings: wait until it is newer than the save.
async function inForce(since) {
  for (let i = 0; i < 30; i++) {
    const [r] = await rows(inForceSQL(cfg.db, 'shared'));
    if (r && Number(r.ts) >= since) return;
    await new Promise(done => setTimeout(done, 1000));
  }
}
async function save() {
  const s = state.settings;
  if (!s || !s.dirty || state.saving) return;
  state.saving = true; state.note = 'Saving…'; render();
  try {
    const started = Date.now();
    await rows(saveSQL(cfg.db, 'shared', s.changes(), 'console'));
    await inForce(started);
    state.saving = false;
    await loadSettings();
    state.note = 'Saved. The running views use the new settings.'; render();
  } catch (e) { state.saving = false; state.note = 'Not saved: ' + (e.message || e); render(); }
}

// ---- a finding: its events and its review state ----
/** What names a finding for its review state: its rule and the id of the flagged event. */
const findingId = e => `${e.rule_id}|${e.event_id}`;
/** A finding needs a look when it is critical or a warning and nobody has decided about it. */
const needsLook = e => e.severity !== 'info' && !((state.statuses.get(findingId(e)) || {}).status);
const bySeriousness = (a, b) => ((RANK[b.severity] || 0) - (RANK[a.severity] || 0)) || (b.ts - a.ts);
function tally(rule) {
  const c = { total: 0, review: 0 };
  for (const e of state.findings) if (e.rule_id === rule) { c.total++; if (needsLook(e)) c.review++; }
  return c;
}
async function openFinding(e) {
  const key = findingId(e);
  if (state.open[key]) { delete state.open[key]; render(); return; }
  const mine = state.open[key] = { loading: true, items: [], note: '', raw: {}, finding: e };
  render();
  const alive = () => state.open[key] === mine;
  try {
    const named = evidencePairs(e), items = [];
    let note = '';
    if (named.length) {
      const found = await rows(evidenceSQL(cfg.db, e.session_id, named.map(p => p.id), Number(e.ts)));
      for (const r of found) for (const p of named) if (p.id === r.event_id) items.push({ ...r, role: p.role });
      if (found.length < new Set(named.map(p => p.id)).size) note = 'Some of the events are no longer stored.';
    }
    const done = items.find(i => i.event_id === e.event_id);
    if (done && done.tool_call_id && done.event_type === 'tool_invoke') {
      const [end] = await rows(resultSQL(cfg.db, e.session_id, done.tool_call_id, Number(done.ts)));
      if (end) items.push({ ...end, role: 'result' });
    }
    items.sort((x, y) => x.ts - y.ts);
    if (alive()) { Object.assign(mine, { loading: false, items, note }); render(); }
  } catch (err) { if (alive()) { Object.assign(mine, { loading: false, items: [], note: 'The events could not be read: ' + (err.message || err) }); render(); } }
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

// A row of the Observed list opens in place with its full values (#142), and for an action that read content
// the first lines of what was read.
async function openSeen(id) {
  if (state.seen[id]) { delete state.seen[id]; render(); return; }
  const spec = observedSpec(names()), r = state.observed.find(x => spec.id(x) === id);
  if (!r) return;
  const mine = state.seen[id] = { loading: true };
  render();
  try { const [m] = await rows(actionContentSQL(cfg.db, r)); Object.assign(mine, { loading: false }, m || {}); }
  catch (e) { Object.assign(mine, { loading: false, note: 'The content could not be read: ' + (e.message || e) }); }
  if (state.seen[id] === mine) render();
}

// ---- drawing ----
const sessionLink = id => `<a href="../agent-monitor/${esc(location.search)}#s=${encodeURIComponent(id)}" title="Open the session trace">${esc(String(id).slice(0, 8))}</a>`;
const agentKind = id => { const a = state.agents.find(x => x.agent_id === id); return a ? KINDS[a.agent_type] || a.agent_type : ''; };
const agentName = id => esc(id) + (agentKind(id) ? ` <span class="mut">· ${esc(agentKind(id))}</span>` : '');

// A list of findings. It shows 25 and adds 25 with each "Show more": the page scrolls, never a box in it (#142).
function findingList(list, withRule, listKey) {
  if (!list.length) return '';
  const n = names(), shown = list.slice(0, state.shown[listKey] || PAGE), left = list.length - shown.length;
  const body = shown.map(e => {
    const key = findingId(e), r = ruleOf(e.rule_id), ev = state.open[key], status = state.statuses.get(key);
    const who = `${withRule ? `<span class="threat">${esc(r.name)}</span> · ` : ''}${agentName(e.agent_id)} · ${sessionLink(e.session_id)}`;
    const detail = ev ? findingDetail(e, ev, key, { why: why(e, n), rule: r.name, status, search: location.search, when }) : '';
    return findingRows(e, { key, sentence: sentence(e, n), who, when: when(e.ts), open: ev, detail });
  }).join('');
  return `<table class="flist"><colgroup><col class="c-caret"><col class="c-sev"><col><col class="c-when"></colgroup><thead class="sr"><tr><th>Open</th><th>Severity</th><th>What happened, and who</th><th>When</th></tr></thead><tbody>${body}</tbody></table>` +
    (left > 0 ? `<div class="row gap pager"><button class="btn sm" type="button" data-act="page" data-key="${esc(listKey)}">Show ${Math.min(PAGE, left)} more</button><span class="mut">${shown.length} of ${list.length}</span></div>` : '');
}
const split = list => ({
  review: list.filter(needsLook).sort(bySeriousness),
  recorded: list.filter(e => e.severity === 'info' && !(state.statuses.get(findingId(e)) || {}).status),
  reviewed: list.filter(e => (state.statuses.get(findingId(e)) || {}).status),
});
// How many sessions the numbers come from. The time range and the agent are in the selectors above, so they are not repeated.
const sessions = () => `${num(state.context.sessions)} ${Number(state.context.sessions) === 1 ? 'session' : 'sessions'}`;

function drawNav() {
  const list = rules(), total = list.reduce((n, r) => n + tally(r.id).review, 0);
  const count = n => n ? `<span class="count">${num(n)}</span>` : '';
  $('nav').innerHTML = `<a class="nav${state.page === 'attention' ? ' on' : ''}" href="#attention"><span>Needs attention</span>${count(total)}</a><h3>RULES</h3>` +
    list.map(r => `<a class="nav${r.id === state.page ? ' on' : ''}" href="#${esc(r.id)}/findings"><span>${esc(r.name)}</span>${count(tally(r.id).review)}</a>`).join('') +
    `<h3>SETTINGS</h3>` + fw.pages.map(([id, name]) => `<a class="nav${state.page === 'fw' && state.fwPage === id ? ' on' : ''}" href="#settings/${id}"><span>${esc(name)}</span></a>`).join('') +
    `<a class="nav${state.page === 'shared' ? ' on' : ''}" href="#shared/settings"><span>Shared settings</span></a>`;
  const sel = $('agent'), opts = '<option value="">All agents</option>' + state.agents.map(a => `<option value="${esc(a.agent_id)}" ${a.agent_id === state.agent ? 'selected' : ''}>${esc(a.agent_id)}${KINDS[a.agent_type] ? ' · ' + esc(KINDS[a.agent_type]) : ''}</option>`).join('');
  if (sel._h !== opts && document.activeElement !== sel) { sel._h = opts; sel.innerHTML = opts; }
}

function drawAttention() {
  const { review, recorded } = split(state.findings);
  const title = !state.loaded ? 'Reading the findings…' : review.length ? `${num(review.length)} ${review.length === 1 ? 'finding needs' : 'findings need'} a look` : 'Nothing needs your attention';
  $('head').innerHTML = `<h1>${esc(title)}</h1>${state.loaded ? `<p class="lead">${esc(sessions())} · ${num(recorded.length)} ${recorded.length === 1 ? 'event was' : 'events were'} only recorded</p>` : ''}`;
  // the list of rules at the left has each rule's count; with nothing to review the title says it all
  return review.length ? `<section class="card"><h2>To review</h2>${findingList(review, true, 'attention')}</section>` : '';
}

function quiet(title, key, list) {
  if (!list.length) return '';
  const all = state.more[key], shown = all ? list : list.slice(0, 3);
  return `<section class="card quietcard"><div class="between"><h2>${esc(title)} <span class="mut">${num(list.length)}</span></h2>${list.length > 3 ? `<button class="link" type="button" data-act="more" data-key="${key}">${all ? 'Show fewer' : 'Show all ' + num(list.length)}</button>` : ''}</div>
    ${findingList(shown, false, key)}</section>`;
}
function drawFindings(mine) {
  const { review, recorded, reviewed } = split(mine);
  return `<section class="card"><h2>Needs attention</h2>${review.length ? findingList(review, false, 'review') : `<p class="empty">${state.loaded ? 'Nothing in this time range.' : 'Reading the findings…'}</p>`}</section>
    ${quiet('Recorded, nothing to do', 'recorded', recorded)}
    ${quiet('Already reviewed', 'reviewed', reviewed.sort((a, b) => b.ts - a.ts))}`;
}
function drawObserved() {
  const spec = observedSpec(names());
  return `<section class="card"><p class="lead">${esc(spec.says)}</p>${observedList(spec, state.observed, { open: state.seen, shown: state.shown.observed, listKey: 'observed', when, agentKind, sessionLink })}</section>`;
}
// A rule's Settings tab: its rows, edited as on Settings › Rules, under the state of the views that run it
function drawRuleSettings() {
  return `${viewNotice(state.page, state.views && viewState(state.page, state.views))}${fw.draw('rules', state.page)}
    <p class="mut">What a call does and the facts known about it are set on <a href="#settings/actions">Actions</a>, two actions in a row on <a href="#settings/patterns">Patterns</a>. <a href="#settings/test">Test</a> shows what the rules make of a call.</p>`;
}

const seenMark = () => `agentguard.seen-upgrade.${cfg.db}.shared`;
function markSeen() { const s = state.settings; if (s && s.upgradedAt) try { localStorage.setItem(seenMark(), String(s.upgradedAt)); } catch { /* no storage: the tags show again next time */ } }
// Shared settings (#174): how a tool call is read, for every rule
function drawShared() {
  $('head').innerHTML = '<h1>Shared settings</h1><p class="lead">How a tool call is read: which argument holds what. Every rule reads calls this way.</p>';
  markSeen();
  return drawSettings(state.settings, { focus: state.focus, editing: state.editing, confirm: state.confirm, open: state.more, note: state.note, saving: state.saving, seen: state.newSeen, when });
}

function drawRule() {
  const r = ruleOf(state.page), mine = state.findings.filter(e => e.rule_id === state.page), c = tally(state.page), views = state.views && viewState(state.page, state.views);
  const steps = [[state.base.actions, 'actions of its kind'], [c.total, 'became findings'], [c.review, 'need a look']];
  const funnel = steps.map(([n, words], i, a) => `<div class="fstep${i === a.length - 1 && Number(n) ? ' last' : ''}"><b class="num">${num(n)}</b><span>${esc(words)}</span></div>`).join('<span class="arrow" aria-hidden="true">→</span>');
  $('head').innerHTML = `<h1>${esc(r.name)}${changedTag(views)}</h1>${r.sentence ? `<p class="lead">${esc(r.sentence)}</p>` : ''}<div class="funnel" aria-label="How the findings narrow down">${funnel}${state.loaded ? `<span class="mut">in ${esc(sessions())}</span>` : ''}</div>`;
  $('tabs').hidden = false;
  $('tabs').innerHTML = TABS.map(t => `<a role="tab" aria-selected="${t[0] === state.tab}" class="tab${t[0] === state.tab ? ' on' : ''}" href="#${esc(state.page)}/${t[0]}">${t[1]}${t[0] === 'findings' && c.review ? ` <span class="count">${num(c.review)}</span>` : ''}</a>`).join('');
  if (state.tab === 'lineage') { const x = getContext(), l = state.lineage;
    return drawLineage(l && { loading: l.loading, error: l.error, graph: l.topology && ruleLineage(l.topology, cfg.db, state.page) },
      { rule: state.page, title: r.name, workspace: cfg.workspace, db: cfg.db, theme: x.theme, mode: lineageMode({ framed: window.parent !== window, capabilities: x.capabilities, heard, waited }) }); }
  return state.tab === 'observed' ? drawObserved() : state.tab === 'settings' ? drawRuleSettings() : drawFindings(mine);
}

function render() {
  drawNav();
  if (!isRule()) $('tabs').hidden = true;
  if (state.page === 'fw') $('head').innerHTML = fw.head(state.fwPage);
  const body = state.page === 'attention' ? drawAttention() : state.page === 'fw' ? fw.draw(state.fwPage) : state.page === 'shared' ? drawShared() : drawRule();
  // an input the viewer is typing in keeps its text and the focus when the page is drawn again
  const el = $('body'), a = document.activeElement, typed = a && el.contains(a) && ['add', 'edit', 'fwin'].find(k => a.dataset[k] !== undefined);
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
  // a link to a part of Shared settings: its section is brought into view once, and stays marked
  if (state.focus && !state.focused && state.page === 'shared') { const n = el.querySelector(`[data-sec="${CSS.escape(state.focus)}"]`); if (n) { state.focused = true; window.scrollTo(0, Math.max(0, n.getBoundingClientRect().top + window.scrollY - 96)); } }
  // a box of the framework's pages takes its text from the page's state (it is emptied after an Add)
  if (keep) { const n = el.querySelector(keep.sel); if (n) { if (typed !== 'fwin') n.value = keep.v; n.focus(); try { n.setSelectionRange(keep.at, keep.at); } catch { /* not a text input */ } } }
}

// ---- events ----
// ---- Shared settings: a value added, edited, deleted; a list reset ----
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
  const field = partsOf('shared').flatMap(p => p.fields.flatMap(f => f.kind === 'list' ? [f] : f.lists || [])).find(l => listId(l) === id) || {};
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
const findingOf = key => state.findings.find(x => findingId(x) === key);
document.addEventListener('click', e => {
  // the framework's pages and a rule's rows: buttons and switches; a select or a text box acts on change
  const f = e.target.closest('[data-fw]');
  if (f && (f.tagName === 'BUTTON' || f.type === 'checkbox')) { fw.click(f); return; }
  const b = e.target.closest('[data-act]');
  if (!b) {
    // a click on a finding's row opens or closes it; one inside its detail, or on a link, does not
    const tr = e.target.closest('tr[data-find]');
    if (tr && !e.target.closest('a')) { const x = findingOf(tr.dataset.find); if (x) openFinding(x); return; }
    const row = e.target.closest('[data-seen]');
    if (row) openSeen(row.dataset.seen);
    return;
  }
  const s = state.settings, act = b.dataset.act, key = b.dataset.key;
  if (act === 'raw') toggleRaw(key, b.dataset.id);
  else if (act === 'review') setStatus(key, 'reviewed');
  else if (act === 'reopen') setStatus(key, '');
  else if (act === 'more') { state.more[key] = !state.more[key]; delete state.shown[key]; render(); }
  else if (act === 'page') { state.shown[key] = (state.shown[key] || PAGE) + PAGE; render(); }
  else if (act === 'lineage') loadLineage();
  else if (!s) return;
  else if (act === 'save') save();
  else if (act === 'discard') { s.draft.clear(); state.note = ''; render(); }
  else if (act === 'add') addItem(b.dataset.list);
  else if (act === 'rm') { s.set(key, b.dataset.value, { enabled: false }); state.note = ''; render(); }
  else if (act === 'undo') { s.undo(key, b.dataset.value); state.note = ''; render(); }
  else if (act === 'edit') { state.editing = b.dataset.list + '\u0000' + b.dataset.value; render(); const n = $('body').querySelector('input.edit'); if (n) n.focus(); }
  else if (act === 'editok') finishEdit(b.dataset.list, b.dataset.value);
  else if (act === 'editno') { state.editing = ''; render(); }
  else if (act === 'askreset') { state.confirm = b.dataset.list; render(); }
  else if (act === 'noreset') { state.confirm = ''; render(); }
  else if (act === 'reset') { s.reset(key, b.dataset.only); state.confirm = ''; state.note = ''; render(); }
});
document.addEventListener('toggle', e => { if (e.target.dataset && e.target.dataset.more) state.more[e.target.dataset.more] = e.target.open; }, true);
document.addEventListener('keydown', e => {
  const d = e.target.dataset || {};
  if (e.key === 'Enter' && d.add) { e.preventDefault(); addItem(d.add); }
  // Enter in a box of the framework's pages presses the button beside it
  // (a box that is a value of its own, a rule's sentence or a pattern's minutes, is applied; code review of #199)
  if (e.key === 'Enter' && d.fwin && e.target.tagName === 'INPUT') {
    e.preventDefault(); fw.input(e.target);
    if (/^(sentence|pwin)\|/.test(d.fwin)) { fw.change(e.target); return; }
    const n = e.target.closest('.add, .tbox'); const btn = n && n.querySelector('button[data-fw]:not([data-fw="cancel"])'); if (btn) fw.click(btn);
  }
  if (e.key === 'Enter' && d.edit) { e.preventDefault(); finishEdit(d.edit, d.value); }
  if (e.key === 'Escape' && d.edit) { e.preventDefault(); state.editing = ''; render(); }
  if ((e.key === 'Enter' || e.key === ' ') && e.target.matches && e.target.matches('tr[data-find]')) { e.preventDefault(); const x = findingOf(e.target.dataset.find); if (x) openFinding(x); }
  if ((e.key === 'Enter' || e.key === ' ') && e.target.matches && e.target.matches('[data-seen]')) { e.preventDefault(); openSeen(e.target.dataset.seen); }
});
document.addEventListener('input', e => { if (e.target.dataset && e.target.dataset.fwin) fw.input(e.target); });
document.addEventListener('change', e => {
  const t = e.target;
  if (t.dataset && (t.dataset.fwin || (t.dataset.fw && t.tagName === 'SELECT'))) { fw.change(t); return; }
  if (t.id === 'range') { state.hours = Number(t.value); load(); return; }
  if (t.id === 'agent') { state.agent = t.value; load(); return; }
});
window.addEventListener('hashchange', () => {
  const before = state.page + state.tab; readHash();
  if (before !== state.page + state.tab) { state.base = {}; state.observed = []; state.open = {}; state.more = {}; state.seen = {}; state.shown = {}; state.editing = ''; state.confirm = ''; }
  enter();
  render(); load();
});
window.addEventListener('beforeunload', e => { if ((state.settings && state.settings.dirty) || fw.dirty) e.preventDefault(); });

$('range').innerHTML = RANGES.map(r => `<option value="${r[0]}" ${r[0] === state.hours ? 'selected' : ''}>${r[1]}</option>`).join('');
$('monitor').href = '../agent-monitor/' + location.search;
$('retry').addEventListener('click', () => load());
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
// What a screen reads once when it is opened: Shared settings, and for a rule the views that run it (for the
// "Query changed" tag on every tab, and the notice on Settings, read again whenever Settings is opened).
function enter() {
  if (state.page === 'attention' || state.page === 'fw') return;
  if (state.page === 'shared') { if (!state.settings) loadSettings(); return; }
  if (state.tab === 'settings' || !state.views) loadViews();
  if (state.tab === 'lineage' && !(state.lineage && (state.lineage.topology || state.lineage.loading))) loadLineage();
}
// the rules, their rows and the names of actions and patterns come with the framework's settings: read them
// first, then the findings (a rule's funnel and Observed list need its rows)
readHash(); render(); enter();
fw.load().then(load);
// Bounded queries on a timer. A settings page is left alone while it is open: a redraw under an edit helps nobody.
setInterval(() => { if (!document.hidden && state.tab !== 'settings') load(); }, 15000);
