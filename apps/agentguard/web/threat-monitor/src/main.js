// Threat Monitoring (timeplus-io/apps#120, #129, built around the rules since #224). The panel holds what needs attention,
// the rules and New rule. A rule, and each of its patterns, shows two things: what it has found, and how it is defined.
// This file reads the data, keeps what is open, follows the address and hands over the clicks; the frame and the lists are
// frame.js, a finding is finding.js and evidence.js, the definitions are fw/. Served by Timeplus on the console's origin;
// it queries with the viewer's session and loads nothing from another host.
import { getContext, onContextChange } from '../../agent-rooms/vendor/tp-context.js';
import { runQuery } from '../../agent-rooms/src/timeplus.js';
import { RANGES, findingsSQL, statusSQL, setStatusSQL, agentsSQL, viewsSQL, stoppedSQL, stoppedLocalSQL, evidenceSQL, askedSQL, resultSQL, invokeSQL, rawEventSQL, failedCallsSQL, calledSQL } from './queries.js';
import { sentence, fetchedRunCall, addedCalls, flagged, patternsOf, aimOf } from './finding.js';
import { esc, evidencePairs, findingDetail } from './evidence.js';
import { placeOf, hrefOf, drawPanel, homeHead, ruleHead, findingList, quietList, nothing, PAGE } from './frame.js';
import { viewsOf, viewState, viewNotice } from './steps.js';
import { ruleLineage, lineageMode, drawLineage } from './lineage.js';
import { createController } from './fw/controller.js';
import { morph } from './fw/morph.js';

const cfg = getContext({ db: 'ag', theme: 'light' });
// The helper keeps <html data-theme> current. The Lineage tab also depends on what the console can do
// (`capabilities`, known from its first message) and on the theme, which is part of the frame's address.
let heard = false, waited = false;
onContextChange(() => { heard = true; if (at.page === 'lineage') render(); });
setTimeout(() => { waited = true; if (at.page === 'lineage') render(); }, 1500);   // an older console never answers
const $ = id => document.getElementById(id);
const KINDS = { claudecode: 'Claude Code', codex: 'Codex', hermes: 'Hermes', openclaw: 'OpenClaw', openinference: 'OpenInference' };
const RANK = { critical: 3, warning: 2, info: 1 };

let at = { page: 'attention', rule: '', pattern: '', action: '', finding: '' };      // the place the address names
let tab = 'findings';      // Findings or Definition: kept when another rule or pattern is picked
const state = {
  hours: 168, agent: '', findings: [], statuses: new Map(), agents: [], want: '',      // want: a finding to open (an address named it)
  lineage: null,   // Lineage: { loading, error, topology } of the database, read when it opens
  views: null,     // what is known about the views that run the rules: { loaded, running, stopped }
  fine: null, // the finding of which "This is fine" was said, and the choice: { key, at }
  open: {},   // the findings that are open, by finding id: { loading, items, note, raw, finding }
  more: {},   // the folded lists that are open: { recorded, reviewed }
  shown: {},  // how many rows of a list are shown, by list: 25, and 25 more with each "Show more"
  loaded: false,
};

async function rows(sql, signal) { const out = []; await runQuery(cfg, sql, { signal, onRows: r => out.push(...r) }); return out; }
// The settings of the rule framework (#217). What is changed and not saved yet is kept for a reload of this tab.
const store = kind => { try { return window[kind]; } catch { return null; } };
const fw = createController({ rows, db: cfg.db, render: () => render(), store: store('sessionStorage'), go: hash => { if (location.hash === hash) render(); else location.hash = hash; } });
const FW = () => fw.st.fw;      // as saved
/** The rules of the panel: those of the settings, and any rule a finding names that the settings do not. */
function rules() {
  const list = fw.rules();
  for (const id of new Set(state.findings.map(e => e.rule_id))) if (!list.some(r => r.id === id) && !(FW() && FW().ruleList().some(r => r.id === id))) list.push({ id, name: id, description: '', enabled: true, shipped: true, live: true, patterns: [], stray: true });
  return list;
}
const ruleOf = id => rules().find(r => r.id === id) || (FW() && FW().ruleList().find(r => r.id === id)) || { id, name: id, description: '', enabled: true, shipped: true, patterns: [], stray: true };
const names = rule => ({ action: Object.fromEntries(FW() ? FW().actions().map(a => [a.name, a.label]) : []), pattern: FW() ? Object.fromEntries(FW().patternList().map(p => [p.pattern, FW().patternName(p.pattern, rule)])) : {} });

const two = n => String(n).padStart(2, '0'), clock = ts => { const d = new Date(Number(ts)); return two(d.getHours()) + ':' + two(d.getMinutes()); };
const day = ts => new Date(Number(ts)).toLocaleDateString('en-US', { month: 'short', day: 'numeric' }), today = ts => new Date(Number(ts)).toDateString() === new Date().toDateString();
/** A time in a row: the hour today, the day before that. In a sentence both. */
const short = ts => today(ts) ? clock(ts) : day(ts);
const when = ts => today(ts) ? clock(ts) : day(ts) + ' ' + clock(ts);
// The header says when the page last read its data, as plain text. It is a pill only when that is not
// the normal state: a read failed, so what is shown is getting old (timeplus-io/apps#150).
let readAt = 0;
function fresh() { readAt = Date.now(); $('err').hidden = true; $('conn').className = 'sm mut'; $('conn-t').textContent = 'Updated ' + when(readAt); }
function stale() { $('conn').className = 'pill bad'; $('conn-t').textContent = readAt ? 'Not updating since ' + when(readAt) : 'Not loaded'; }
function fail(e) { $('err').hidden = false; $('errmsg').textContent = e.message || String(e); }
function failRead(e) { fail(e); stale(); }

// ---- routing (frame.js placeOf) ----
/** Follows the address. An old one leads on, without a step in the history. */
function follow() {
  const to = placeOf(location.hash, (rules()[0] || {}).id);
  if (to.lead) { if (!FW() && /^#settings\/(patterns|rules)$/.test(location.hash)) return; location.replace(to.lead); return; }      // the first rule is known once the settings are read
  const was = at; at = to; if (['findings', 'definition'].includes(at.page)) tab = at.page;
  if (to.finding) state.want = to.finding;
  if (at.page === 'new' && was.page !== 'new') fw.before(was.rule ? hrefOf(was.page === 'lineage' ? tab : was.page, was.rule, was.pattern) : '#attention');
  if (['page', 'rule', 'pattern', 'action'].some(k => was[k] !== at[k])) { state.open = {}; state.more = {}; state.shown = {}; state.fine = null; $('main').scrollTop = 0; for (const d of document.querySelectorAll('details.mn[open]')) d.open = false; }
  fw.place({ page: at.page, rule: at.rule, pattern: at.pattern, action: at.action });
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
// What the call of an action of this workspace was, for the sentence of the finding. Without it the sentence has the name of the action.
async function readCalled(findings) {
  const events = findings.flatMap(e => addedCalls(e).map(event_id => ({ event_id, ts: e.ts })));
  if (!events.length) return;
  try {
    const called = Object.fromEntries((await rows(calledSQL(cfg.db, events))).map(r => [r.event_id, JSON.parse(r.parts)]));
    for (const e of findings) e.called = called;
  } catch (err) { console.warn('The calls of the findings could not be read: ' + (err.message || err)); }
}
async function load() {
  const seq = ++loadSeq, f = { hours: state.hours, agent: state.agent };
  try {
    const [findings, statuses, agents] = await Promise.all([rows(findingsSQL(cfg.db, f)), rows(statusSQL(cfg.db)), rows(agentsSQL(cfg.db, { hours: state.hours }))]);
    await Promise.all([markFailed(findings), readCalled(findings)]);
    if (seq !== loadSeq) return;
    Object.assign(state, { findings, statuses: new Map(statuses.map(s => [s.finding_id, s])), agents, loaded: true });
    fresh();
    if (state.want) {
      const e = findings.find(x => findingId(x) === state.want); state.want = '';
      if (e && !state.open[findingId(e)]) { if (!needsLook(e)) state.more[(state.statuses.get(findingId(e)) || {}).status ? 'reviewed' : 'recorded'] = true; openFinding(e); }
    }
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
const isOf = (e, rule, pattern = '') => e.rule_id === rule && (!pattern || patternsOf(e).includes(pattern));
/** How many findings of a rule, or of one pattern of it, are to review. */
const tally = (rule, pattern) => state.findings.filter(e => isOf(e, rule, pattern) && needsLook(e)).length;
async function openFinding(e) {
  const key = findingId(e);
  if (state.open[key]) { delete state.open[key]; if (state.fine && state.fine.key === key) sayFine(null); render(); return; }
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
    // what the user asked before it all
    if (!items.some(i => i.event_type === 'user_input')) { const [asked] = await rows(askedSQL(cfg.db, e.session_id, Math.min(Number(e.ts), ...items.map(i => Number(i.ts))))); if (asked) items.push({ ...asked, role: 'asked' }); }
    items.sort((x, y) => x.ts - y.ts);
    if (alive()) { Object.assign(mine, { loading: false, items, note }); render(); }
  } catch (err) { if (alive()) { Object.assign(mine, { loading: false, items: [], note: 'The events could not be read: ' + (err.message || err) }); render(); } }
}
/** "This is fine": the choices of a finding are shown (null: no longer), and what the change would have hidden is read. */
function sayFine(key) {
  const e = key && findingOf(key), can = e && fw.fine(aimOf(e));
  state.fine = can ? { key, at: can.opts[0].id } : null; fw.ask(can ? aimOf(e) : null);
}
function finePicked(key) {
  const e = findingOf(key), at = state.fine && state.fine.key === key && state.fine.at; if (!e || !at) return;
  sayFine(null); fw.except(aimOf(e), at);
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
    if (status) { delete state.open[key]; if (state.fine && state.fine.key === key) sayFine(null); }      // a decided finding leaves the list it was in
    render();
  } catch (e) { fail(e); }
}

// ---- drawing ----
// The kind of an agent: the row's own agent_type, else that of the agent list. One agent_id can run two kinds of agent
// (Claude Code and Codex on one host), so the list alone would name both after one of them.
const agentKind = (id, type = '') => { if (type) return KINDS[type] || type; const a = state.agents.find(x => x.agent_id === id); return a ? KINDS[a.agent_type] || a.agent_type : ''; };


/** What the lists draw of a finding. */
function row(withRule, quiet) {
  const said = new Map(), n = rule => said.get(rule) || said.set(rule, names(rule)).get(rule);
  return e => {
    const key = findingId(e), open = state.open[key], nm = n(e.rule_id), [p] = patternsOf(e), pattern = p && p === at.pattern ? '' : nm.pattern[p] || e.row_label;      // the header has the name of the pattern that is open
    const who = quiet ? [pattern, e.agent_id] : [...(withRule ? [ruleOf(e.rule_id).name] : []), pattern, e.agent_id, agentKind(e.agent_id, e.agent_type)];
    const can = open ? fw.fine(aimOf(e)) : null, fine = can && state.fine && state.fine.key === key ? { opts: can.opts, at: can.opts.some(o => o.id === state.fine.at) ? state.fine.at : can.opts[0].id } : null;
    const detail = open ? findingDetail(e, open, key, { why: flagged(e, nm), can: !!can, fine, status: state.statuses.get(key), search: location.search, when, clock, href: q => hrefOf('definition', e.rule_id, ruleOf(e.rule_id).patterns.some(x => x.pattern === q) ? q : '') }) : '';
    return { key, sentence: sentence(e, nm), who: who.filter(Boolean).map(esc).join(' · '), when: short(e.ts), full: new Date(Number(e.ts)).toLocaleString('en-US'), open, detail };
  };
}
const split = list => ({
  review: list.filter(needsLook).sort(bySeriousness),
  recorded: list.filter(e => e.severity === 'info' && !(state.statuses.get(findingId(e)) || {}).status),
  reviewed: list.filter(e => (state.statuses.get(findingId(e)) || {}).status),
});
const range = () => (RANGES.find(r => r[0] === state.hours) || RANGES[0])[1].toLowerCase();

const wide = window.matchMedia('(max-width: 1100px)'), panelStore = store('localStorage'), PANEL = 'agentguard.panel';
let panel = ''; try { panel = (panelStore && panelStore.getItem(PANEL)) || ''; } catch { /* the choice is not kept */ }
/** The panel is folded by hand, or by itself in a narrow window. */
const shut = () => panel ? panel === 'shut' : wide.matches;
function drawNav() {
  const list = rules().map(r => ({ ...r, n: tally(r.id), patterns: r.patterns.map(p => ({ ...p, n: at.rule === r.id ? tally(r.id, p.pattern) : 0 })) }));
  $('shell').className = 'shell ' + (panel || 'auto');
  morph($('nav'), drawPanel({ at, tab, total: state.findings.filter(needsLook).length, rules: list, making: fw.making, shut: shut() }));
  const sel = $('agent'), opts = '<option value="">All agents</option>' + state.agents.map(a => `<option value="${esc(a.agent_id)}" ${a.agent_id === state.agent ? 'selected' : ''}>${esc(a.agent_id)}${KINDS[a.agent_type] ? ' · ' + esc(KINDS[a.agent_type]) : ''}</option>`).join('');
  if (sel._h !== opts && document.activeElement !== sel) { sel._h = opts; sel.innerHTML = opts; }
}

const reading = () => nothing('Reading the findings…', '');
function drawAttention() {
  const { review } = split(state.findings);
  return !state.loaded ? reading() : review.length ? findingList(review, row(true), state.shown.attention, 'attention') : nothing('Nothing needs attention', 'New findings appear here as they happen.');
}
function drawFindings(rule) {
  const { review, recorded, reviewed } = split(state.findings.filter(e => isOf(e, at.rule, at.pattern))), just = fw.just && fw.just.id === at.rule ? fw.just : null;
  const none = !state.loaded ? reading() : just ? nothing(`Watching since ${clock(just.at)}`, ...fw.before7()) : nothing(at.pattern && !recorded.length && !reviewed.length ? `No finding in the ${range()}` : 'Nothing needs attention', rule.enabled ? 'New findings appear here as they happen.' : 'This rule is off, so it makes no findings.');
  const quiet = (title, key, list) => quietList(title, key, list, row(false, true), !!state.more[key], state.shown[key]);
  return (review.length ? findingList(review, row(false), state.shown.review, 'review') : none) + quiet('Recorded, nothing to do', 'recorded', recorded) + quiet('Already reviewed', 'reviewed', reviewed.sort((a, b) => b.ts - a.ts));
}
function drawTheLineage(rule) {
  const x = getContext(), l = state.lineage;
  return drawLineage(l && { loading: l.loading, error: l.error, graph: l.topology && ruleLineage(l.topology, cfg.db, rule.id) },
    { rule: rule.id, title: rule.name, workspace: cfg.workspace, db: cfg.db, theme: x.theme, mode: lineageMode({ framed: window.parent !== window, capabilities: x.capabilities, heard, waited }) });
}
/** What stands in the column: the header of the place, and the place. */
function drawPlace() {
  const { body, bar } = fw.draw();
  if (at.page === 'attention' || at.page === 'unknown') return [homeHead(at, state.findings.filter(needsLook).length, fw.unknownLeft()) + (at.page === 'unknown' ? body : drawAttention()), bar];
  if (!at.rule) return [body, bar];
  // while it is chosen what a pattern detects, the header is that of its rule
  const rule = ruleOf(at.rule), here = at.page === 'definition' && fw.st.ui.find ? { ...at, pattern: '' } : at, about = here.pattern ? fw.about(at.pattern) : at.page === 'definition' && !fw.st.ui.find ? rule.written ?? rule.description : rule.description;      // a rule without a description is said by its patterns, and these stand right below
  const inner = at.page === 'lineage' ? drawTheLineage(rule) : at.page === 'definition' ? viewNotice(rule.id, state.views && viewState(rule.id, state.views)) + (rule.stray ? nothing('This rule is not in the settings', 'Its findings are kept.') : body) : drawFindings(rule);
  return [ruleHead({ at: here, rule, n: tally(at.rule, here.pattern), about, ui: fw.st.ui, edit: at.page === 'definition' && fw.st.ui.editing }) + inner, bar];
}

// A box that is left reports its change before the click that left it: the page is drawn after that click, not under it.
let held = false, owed = false;
document.addEventListener('pointerdown', e => { held = !!e.target.closest('button, a'); }, true);
for (const t of ['pointerup', 'pointercancel']) document.addEventListener(t, () => setTimeout(() => { held = false; if (owed) render(); }), true);
window.addEventListener('blur', () => { held = false; });

let drawn = '';
function render() {
  if (held) { owed = true; return; }
  owed = false;
  // a link to a rule or a pattern there is none of opens the start page, or the rule; known once the settings and the findings are read
  if (at.rule && FW() && state.loaded) {
    const r = fw.rules().find(x => x.id === at.rule);
    if (!r && !state.findings.some(e => e.rule_id === at.rule)) { location.replace('#attention'); return; }
    if (r && at.pattern && !r.patterns.some(p => p.pattern === at.pattern) && !state.findings.some(e => isOf(e, at.rule, at.pattern))) { location.replace(hrefOf(at.page, at.rule)); return; }
  }
  drawNav();
  const [body, bar] = drawPlace(), el = $('body'), where = [at.page, at.rule, at.pattern, at.action].join('|');
  // the page is drawn after every change and every read: what is typed, and where, stays as it is (fw/morph.js)
  if (drawn === where) morph(el, body); else el.innerHTML = body;
  drawn = where; morph($('bar'), bar);
  const to = document.getElementById(fw.takeGoto() || ' ');
  if (to) { to.scrollIntoView({ block: 'nearest' }); const b = to.querySelector('input, textarea'); if (b) b.focus({ preventScroll: true }); }
  // Edit leads into the card, and back to Edit, where the focus is not in use elsewhere by then
  const f = fw.takeFocus(), now = document.activeElement;
  if (f && (f === 'in' || !now || now === document.body || now.closest('#bar'))) { const e = document.querySelector(f === 'in' ? INTO : '#work [data-fw="edit"], #work [role="tab"][aria-selected="true"]'); if (e) e.focus({ preventScroll: true }); }
}
const INTO = '#work textarea, #work .cap:not(.psh) button, #work .steps button:enabled';

// ---- events ----
const findingOf = key => state.findings.find(x => findingId(x) === key);
document.addEventListener('click', e => {
  // a menu closes with the choice, and with a click beside it
  for (const d of document.querySelectorAll('details.mn[open]')) if (!d.contains(e.target) || e.target.closest('.mu')) d.open = false;
  const f = e.target.closest('[data-fw]');      // the definitions (fw/controller.js)
  if (f && ['BUTTON', 'INPUT'].includes(f.tagName)) { fw.click(f); return; }
  const r = e.target.closest('[data-find]');
  if (r) { const x = findingOf(r.dataset.find); if (x) openFinding(x); return; }
  const b = e.target.closest('[data-act]'); if (!b) return;
  const act = b.dataset.act, key = b.dataset.key;
  if (act === 'raw') toggleRaw(key, b.dataset.id);
  else if (act === 'review') setStatus(key, 'reviewed');
  else if (act === 'reopen') setStatus(key, '');
  else if (act === 'fine') { sayFine(key); render(); }
  else if (act === 'nofine') { sayFine(null); render(); }
  else if (act === 'finedone') finePicked(key);
  else if (act === 'more') { state.more[key] = !state.more[key]; delete state.shown[key]; render(); }
  else if (act === 'page') { state.shown[key] = (state.shown[key] || PAGE) + PAGE; render(); }
  else if (act === 'lineage') loadLineage();
  else if (act === 'panel') { panel = shut() ? 'open' : 'shut'; try { panelStore.setItem(PANEL, panel); } catch { /* not kept */ } render(); }
});
wide.addEventListener('change', () => render());
document.addEventListener('keydown', e => {
  // Enter in a box does what its button does; not while a character is being composed
  const enter = e.key === 'Enter' && !e.isComposing && e.target.dataset && e.target.dataset.enter;
  if (enter) { e.preventDefault(); fw.input(e.target); const b = document.querySelector(`[data-fw="${enter}"][data-id="${CSS.escape(e.target.dataset.id)}"]`); if (b ? !b.disabled : enter === 'another') fw.click(b || { dataset: { fw: enter } }); return; }
  if (e.key === 'Escape') for (const d of document.querySelectorAll('details.mn[open]')) { d.open = false; d.querySelector('summary').focus(); }
});
document.addEventListener('change', e => {
  const t = e.target;
  if (t.dataset.fwin) { fw.change(t); return; }
  if (t.dataset.fine) { state.fine = { key: t.dataset.fine, at: t.value }; render(); return; }
  if (t.id === 'range') { state.hours = Number(t.value); load(); return; }
  if (t.id === 'agent') { state.agent = t.value; load(); return; }
});
document.addEventListener('input', e => {
  if (!e.target.dataset.fwin) return;
  fw.input(e.target); if (e.target.dataset.fwin === 'text') render();      // the colours and the size follow the text
});
// changes are kept over the places of this page; leaving the page asks first
window.addEventListener('beforeunload', e => { if (fw.dirty) { e.preventDefault(); e.returnValue = ''; } });
window.addEventListener('hashchange', () => { follow(); enter(); render(); load(); });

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
// What a place reads once when it is opened: the views that run the rules (the notice on Definition), the topology for
// Lineage, and what the definitions need (fw/controller.js).
function enter() {
  fw.enter();
  if (at.page === 'definition') loadViews();
  if (at.page === 'lineage' && !(state.lineage && (state.lineage.topology || state.lineage.loading))) loadLineage();
}
// the rules and the names of actions and patterns come with the settings: read them first, then the findings
follow(); render();
fw.load().then(() => { follow(); enter(); return load(); });
setInterval(() => { if (!document.hidden) load(); }, 15000);      // bounded queries on a timer
