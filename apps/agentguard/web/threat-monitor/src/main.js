// Threat Monitoring (timeplus-io/apps#120, redesigned in #129, on the rule framework since #198). The page is
// built around one object, the finding: a start page with what needs a look across all rules, and one screen
// per rule with its findings, what was observed, its rows and the views that run it. The rules are those of
// the framework's settings, the four shipped and any a deployment adds. Served by Timeplus on the console's
// origin; it queries with the viewer's session and loads nothing from another host.
import { getContext, onContextChange } from '../../agent-rooms/vendor/tp-context.js';
import { runQuery } from '../../agent-rooms/src/timeplus.js';
import { RANGES, findingsSQL, statusSQL, setStatusSQL, contextSQL, agentsSQL, baselineSQL, observedSQL, actionContentSQL,
  viewsSQL, stoppedSQL, stoppedLocalSQL, evidenceSQL, resultSQL, invokeSQL, rawEventSQL, failedCallsSQL } from './queries.js';
import { sentence, fetchedRunCall, why, observedOf, observedSpec } from './finding.js';
import { esc, evidencePairs, findingRows, findingDetail } from './evidence.js';
import { observedList, PAGE } from './observed.js';
import { viewsOf, viewState, viewNotice } from './steps.js';
import { ruleLineage, lineageMode, drawLineage } from './lineage.js';
import { createController } from './fw/controller.js';
import { morph } from './fw/morph.js';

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
  page: 'attention', tab: 'findings', want: '',          // the start page, 'fw' or a rule id; its tab; a finding to open (deep link)
  hours: 24, agent: '', findings: [], statuses: new Map(), agents: [], context: {}, base: {}, observed: [],
  lineage: null,   // the Lineage tab: { loading, error, topology } of the database, read when the tab opens
  views: null,     // what is known about the views that run the rules: { loaded, running, stopped }
  open: {},   // the findings that are open, by finding id: { loading, items, note, raw, finding }
  more: {},   // the quiet lists shown in full: { recorded, reviewed }
  seen: {},   // the rows of the Observed list that are open, by row id: { loading, excerpt, marked, note }
  shown: {},  // how many rows of a list are shown, by list: 25, and 25 more with each "Show more"
  loaded: false,
};

async function rows(sql) { const out = []; await runQuery(cfg, sql, { onRows: r => out.push(...r) }); return out; }
// The settings of the rule framework (#198): its pages at #settings/<page>, and the rules and names this page shows
const kept = (() => { try { return window.sessionStorage; } catch { return null; } })();      // changes not saved yet, for a reload of this tab
const fw = createController({ rows, db: cfg.db, render: () => render(), store: kept });
const FW = () => fw.st.fw;      // as saved: what is changed and not saved yet is only on the Settings pages
/** The rules to list: those of the settings that are on, and any rule a finding names that the settings do not. */
function rules() {
  const list = FW() ? FW().ruleList().filter(r => r.enabled).map(r => ({ id: r.id, name: r.name, description: r.description })) : [];
  for (const id of new Set(state.findings.map(e => e.rule_id))) if (!list.some(r => r.id === id)) list.push({ id, name: id, description: '' });
  return list;
}
const ruleOf = id => rules().find(r => r.id === id) || { id, name: id, description: '' };
const names = () => ({ action: Object.fromEntries(FW() ? FW().actions().map(a => [a.name, a.label]) : []), pattern: Object.fromEntries(FW() ? FW().patternList().map(p => [p.pattern, p.label]) : []) });
const isRule = () => !['attention', 'fw'].includes(state.page);
const parseFacts = f => typeof f === 'string' ? (() => { try { return JSON.parse(f); } catch { return {}; } })() : f || {};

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

// ---- routing: #attention, #rp-003/findings, #rp-003/findings/<finding id>, #settings/<page>, #settings/actions/<action>, #settings/rules/<rule> ----
function readHash() {
  const fp = /^#settings(?:\/(test|actions|patterns|rules))?(?:\/([a-z][a-z0-9_-]{0,39}))?$/.exec(location.hash);
  if (fp) {
    // the Test page of 0.26.2 is gone (#217): an old link to it opens Actions
    state.page = 'fw'; state.fwPage = !fp[1] || fp[1] === 'test' ? 'actions' : fp[1]; state.tab = 'settings'; state.want = '';
    if (fp[1] === 'actions' && fp[2]) fw.open('action:' + fp[2]);
    if (fp[1] === 'rules' && fp[2]) fw.tab(fp[2]);
    return;
  }
  const m = /^#([a-z][a-z0-9-]{0,31})(?:\/(findings|observed|settings|lineage))?(?:\/(.+))?$/.exec(location.hash);
  if (!m || m[1] === 'attention') { state.page = 'attention'; state.tab = 'findings'; state.want = ''; return; }
  state.page = m[1]; state.tab = m[2] || 'findings';
  state.want = state.tab === 'findings' && m[3] ? decodeURIComponent(m[3]) : '';
}

// ---- loading ----
let loadSeq = 0;
// Marks the findings of a piped download whose call failed, was blocked or was denied: their sentence says "Tried to run". Unknown stays unmarked.
async function markFailed(findings) {
  const calls = findings.map(e => ({ e, session_id: e.session_id, call_id: fetchedRunCall(e), ts: e.ts })).filter(c => c.call_id);
  if (!calls.length) return;
  try {
    const failed = new Set((await rows(failedCallsSQL(cfg.db, calls))).map(r => JSON.stringify([r.session_id, r.call_id])));
    for (const c of calls) c.e.failed = failed.has(JSON.stringify([c.session_id, c.call_id]));
  } catch (err) { console.warn('The outcome of the piped downloads could not be read: ' + (err.message || err)); }
}
async function load() {
  const seq = ++loadSeq, f = { hours: state.hours, agent: state.agent }, rule = isRule() ? state.page : '';
  try {
    const [findings, statuses, agents, context] = await Promise.all([rows(findingsSQL(cfg.db, f)), rows(statusSQL(cfg.db)), rows(agentsSQL(cfg.db, { hours: state.hours })), rows(contextSQL(cfg.db, f))]);
    await markFailed(findings);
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
// The views that run the rules (#136): whether each one exists, and whether it is stopped. The second is
// optional: a server may have neither of the two places a stopped view shows in.
async function loadViews() {
  const list = viewsOf(), soft = sql => rows(sql).catch(() => []);
  try {
    const [running, stopped] = await Promise.all([rows(viewsSQL(cfg.db, list)), rows(stoppedSQL(cfg.db, list)).catch(() => soft(stoppedLocalSQL(cfg.db, list)))]);
    state.views = { loaded: true, running: Object.fromEntries(running.map(r => [r.name, r.sql])), stopped: Object.fromEntries(stopped.map(r => [r.name, r.state])) };
    render();
  } catch (e) { failRead(e); }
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
    // a finding of one Result (a page that reads as instructions): the call it came back from goes before it
    if (done && done.tool_call_id && done.event_type === 'tool_complete' && items.length === 1) {
      const [call] = await rows(invokeSQL(cfg.db, e.session_id, done.tool_call_id, Number(done.ts)));
      if (call) items.push({ ...call, role: 'action' });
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
  try { const [m] = await rows(actionContentSQL(cfg.db, r)); Object.assign(mine, { loading: false, marked: ((parseFacts(r.facts).instructions) || []).includes('yes') }, m || {}); }
  catch (e) { Object.assign(mine, { loading: false, note: 'The content could not be read: ' + (e.message || e) }); }
  if (state.seen[id] === mine) render();
}

// ---- drawing ----
const sessionLink = id => `<a href="../agent-monitor/${esc(location.search)}#s=${encodeURIComponent(id)}" title="Open the session trace">${esc(String(id).slice(0, 8))}</a>`;
// The kind of an agent: the row's own agent_type, else that of the agent list. One agent_id can run two kinds of agent
// (Claude Code and Codex on one host), so the list alone would name both after one of them.
const agentKind = (id, type = '') => { if (type) return KINDS[type] || type; const a = state.agents.find(x => x.agent_id === id); return a ? KINDS[a.agent_type] || a.agent_type : ''; };
const agentName = (id, type) => { const kind = agentKind(id, type); return esc(id) + (kind ? ` <span class="mut">· ${esc(kind)}</span>` : ''); };

// A list of findings. It shows 25 and adds 25 with each "Show more": the page scrolls, never a box in it (#142).
function findingList(list, withRule, listKey) {
  if (!list.length) return '';
  const n = names(), shown = list.slice(0, state.shown[listKey] || PAGE), left = list.length - shown.length;
  const body = shown.map(e => {
    const key = findingId(e), r = ruleOf(e.rule_id), ev = state.open[key], status = state.statuses.get(key);
    const who = `${withRule ? `<span class="threat">${esc(r.name)}</span> · ` : ''}${agentName(e.agent_id, e.agent_type)} · ${sessionLink(e.session_id)}`;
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
  const unsaved = fw.unsaved(), list = rules(), total = list.reduce((n, r) => n + tally(r.id).review, 0);
  const count = n => n ? `<span class="count">${num(n)}</span>` : '';
  $('nav').innerHTML = `<a class="nav${state.page === 'attention' ? ' on' : ''}" href="#attention"><span>Needs attention</span>${count(total)}</a><h3>RULES</h3>` +
    list.map(r => `<a class="nav${r.id === state.page ? ' on' : ''}" href="#${esc(r.id)}/findings"><span>${esc(r.name)}</span>${count(tally(r.id).review)}</a>`).join('') +
    `<h3>SETTINGS</h3>` + fw.pages.map(([id, name]) => `<a class="nav${state.page === 'fw' && state.fwPage === id ? ' on' : ''}" href="#settings/${id}"><span>${esc(name)}</span>${unsaved.has(id) ? '<span class="fwdot" role="img" aria-label="Changes not saved" title="Changes not saved"></span>' : ''}</a>`).join('');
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
// A rule's Settings tab: its patterns and their severity, as on Settings › Rules, under the state of the views that run it
function drawRuleSettings() {
  return `${viewNotice(state.page, state.views && viewState(state.page, state.views))}${fw.draw('rules', state.page)}
    <p class="mut">What a call does and the facts known about it are on <a href="#settings/actions">Actions</a>, what a pattern looks for on <a href="#settings/patterns">Patterns</a>.</p>`;
}

function drawRule() {
  const r = ruleOf(state.page), mine = state.findings.filter(e => e.rule_id === state.page), c = tally(state.page);
  const steps = [[state.base.actions, 'actions of its kind'], [c.total, 'became findings'], [c.review, 'need a look']];
  const funnel = steps.map(([n, words], i, a) => `<div class="fstep${i === a.length - 1 && Number(n) ? ' last' : ''}"><b class="num">${num(n)}</b><span>${esc(words)}</span></div>`).join('<span class="arrow" aria-hidden="true">→</span>');
  $('head').innerHTML = `<h1>${esc(r.name)}</h1>${r.description ? `<p class="lead">${esc(r.description)}</p>` : ''}<div class="funnel" aria-label="How the findings narrow down">${funnel}${state.loaded ? `<span class="mut">in ${esc(sessions())}</span>` : ''}</div>`;
  $('tabs').hidden = false;
  $('tabs').innerHTML = TABS.map(t => `<a role="tab" aria-selected="${t[0] === state.tab}" class="tab${t[0] === state.tab ? ' on' : ''}" href="#${esc(state.page)}/${t[0]}">${t[1]}${t[0] === 'findings' && c.review ? ` <span class="count">${num(c.review)}</span>` : ''}</a>`).join('');
  if (state.tab === 'lineage') { const x = getContext(), l = state.lineage;
    return drawLineage(l && { loading: l.loading, error: l.error, graph: l.topology && ruleLineage(l.topology, cfg.db, state.page) },
      { rule: state.page, title: r.name, workspace: cfg.workspace, db: cfg.db, theme: x.theme, mode: lineageMode({ framed: window.parent !== window, capabilities: x.capabilities, heard, waited }) }); }
  return state.tab === 'observed' ? drawObserved() : state.tab === 'settings' ? drawRuleSettings() : drawFindings(mine);
}

// A box that is left reports its change before the click that left it: the page is drawn after that click, not under it.
let held = false, owed = false;
document.addEventListener('pointerdown', e => { held = !!e.target.closest('button, a'); }, true);
for (const t of ['pointerup', 'pointercancel']) document.addEventListener(t, () => setTimeout(() => { held = false; if (owed) render(); }), true);
window.addEventListener('blur', () => { held = false; });

function render() {
  if (held) { owed = true; return; }
  owed = false;
  // a link to a rule there is none of (an old address, a rule taken away) opens the start page; known once the rules are read
  if (isRule() && FW() && !FW().ruleList().some(r => r.id === state.page) && !state.findings.some(e => e.rule_id === state.page)) { location.hash = '#attention'; return; }
  drawNav();
  if (!isRule()) $('tabs').hidden = true;
  if (state.page === 'fw') morph($('head'), fw.head(state.fwPage));
  const body = state.page === 'attention' ? drawAttention() : state.page === 'fw' ? fw.draw(state.fwPage) : drawRule();
  const el = $('body'), a = document.activeElement;
  const settings = state.page === 'fw' || (isRule() && state.tab === 'settings'), where = settings ? state.page + state.fwPage : '';
  if (settings) {
    // the Settings pages are drawn after every change: what is typed in, and where, stays as it is (fw/morph.js)
    if (el._w === where) morph(el, body); else el.innerHTML = body;
    el._h = body; el._w = where;
    const to = document.getElementById(fw.takeGoto() || ' ');
    if (to) { to.scrollIntoView({ block: 'nearest' }); const box = to.querySelector('input, textarea'); if (box) box.focus({ preventScroll: true }); }
    return;
  }
  el._w = '';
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
}

// ---- events ----
const findingOf = key => state.findings.find(x => findingId(x) === key);
document.addEventListener('click', e => {
  // the framework's pages (#217)
  const f = e.target.closest('[data-fw]');
  if (f && f.tagName === 'BUTTON') { fw.click(f); return; }
  const b = e.target.closest('[data-act]');
  if (!b) {
    // a click on a finding's row opens or closes it; one inside its detail, or on a link, does not
    const tr = e.target.closest('tr[data-find]');
    if (tr && !e.target.closest('a')) { const x = findingOf(tr.dataset.find); if (x) openFinding(x); return; }
    const row = e.target.closest('[data-seen]');
    if (row) openSeen(row.dataset.seen);
    return;
  }
  const act = b.dataset.act, key = b.dataset.key;
  if (act === 'raw') toggleRaw(key, b.dataset.id);
  else if (act === 'review') setStatus(key, 'reviewed');
  else if (act === 'reopen') setStatus(key, '');
  else if (act === 'more') { state.more[key] = !state.more[key]; delete state.shown[key]; render(); }
  else if (act === 'page') { state.shown[key] = (state.shown[key] || PAGE) + PAGE; render(); }
  else if (act === 'lineage') loadLineage();
});
document.addEventListener('keydown', e => {
  // Enter in a box does what its button does; not while a character is being composed
  const enter = e.key === 'Enter' && !e.isComposing && e.target.dataset && e.target.dataset.enter;
  if (enter) { e.preventDefault(); fw.input(e.target); const b = document.querySelector(`[data-fw="${enter}"][data-id="${CSS.escape(e.target.dataset.id)}"]`); if (b) fw.click(b); return; }
  if ((e.key === 'Enter' || e.key === ' ') && e.target.matches && e.target.matches('tr[data-find]')) { e.preventDefault(); const x = findingOf(e.target.dataset.find); if (x) openFinding(x); }
  if ((e.key === 'Enter' || e.key === ' ') && e.target.matches && e.target.matches('[data-seen]')) { e.preventDefault(); openSeen(e.target.dataset.seen); }
});
document.addEventListener('change', e => {
  const t = e.target;
  if (t.dataset.fwin) { fw.change(t); return; }
  if (t.id === 'range') { state.hours = Number(t.value); load(); return; }
  if (t.id === 'agent') { state.agent = t.value; load(); return; }
});
document.addEventListener('input', e => {
  if (!e.target.dataset.fwin) return;
  fw.input(e.target); if (e.target.dataset.fwin === 'text') render();      // the colours follow the text
});
// changes are kept over the pages of this app; leaving the app asks first
window.addEventListener('beforeunload', e => { if (fw.dirty) { e.preventDefault(); e.returnValue = ''; } });
window.addEventListener('hashchange', () => {
  const before = state.page + state.tab; readHash();
  if (before !== state.page + state.tab) { state.base = {}; state.observed = []; state.open = {}; state.more = {}; state.seen = {}; state.shown = {}; }
  enter();
  render(); load();
});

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
// What a rule's screen reads once when it is opened: the views that run it (the notice on Settings, read again
// whenever Settings is opened) and the topology for Lineage.
function enter() {
  if (state.page === 'fw') { fw.enter(state.fwPage); return; }
  if (state.page === 'attention') return;
  if (state.tab === 'settings') loadViews();
  if (state.tab === 'lineage' && !(state.lineage && (state.lineage.topology || state.lineage.loading))) loadLineage();
}
// the rules, their rows and the names of actions and patterns come with the framework's settings: read them
// first, then the findings (a rule's funnel and Observed list need its rows)
readHash(); render(); enter();
fw.load().then(load);
// Bounded queries on a timer. A settings page is left alone while it is open: a redraw under an edit helps nobody.
setInterval(() => { if (!document.hidden && state.tab !== 'settings') load(); }, 15000);
