// Threat monitoring (timeplus-io/apps#120): one screen per detection rule, each with an Overview,
// an Activity and a Rule settings tab. Served by Timeplus on the console's origin; it queries with
// the viewer's session and loads nothing from another host.
import { getContext, onContextChange } from '../../agent-rooms/vendor/tp-context.js';
import { runQuery } from '../../agent-rooms/src/timeplus.js';
import { RULES, RANGES, countsSQL, agentsSQL, eventsSQL, baselineSQL, detailSQL, configSQL, inForceSQL, viewSQL, saveSQL, evidenceSQL, resultSQL, sinkByTimeSQL, sourceByTimeSQL, rawEventSQL } from './queries.js';
import { SCREENS, tally, ROLES, eventText } from './rules.js';
import { Settings, patternError } from './settings.js';

const cfg = getContext({ db: 'ag', theme: 'light' });
onContextChange(() => {});   // the helper keeps <html data-theme> current
const $ = id => document.getElementById(id);
const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const num = n => (Number(n) || 0).toLocaleString('en-US');
const KINDS = { claudecode: 'Claude Code', codex: 'Codex', hermes: 'Hermes', openclaw: 'OpenClaw', openinference: 'OpenInference' };
const TABS = [['overview', 'Overview'], ['activity', 'Activity'], ['settings', 'Rule settings']];
const SEV_RANK = { critical: 3, warning: 2, info: 1 };

const state = { rule: 'rp-001', tab: 'overview', hours: 24, agent: '', counts: [], agents: [], events: [], base: {}, detail: [], settings: null, sql: '', week: null, note: '', saving: false,
  sel: '', evidence: null };   // the selected finding (its key) and the events behind it

async function rows(sql) { const out = []; await runQuery(cfg, sql, { onRows: r => out.push(...r) }); return out; }
function when(ts) {
  const d = new Date(Number(ts)), now = new Date(), p = n => String(n).padStart(2, '0'), t = p(d.getHours()) + ':' + p(d.getMinutes());
  return d.toDateString() === now.toDateString() ? t : d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' }) + ' ' + t;
}
function fail(e) { $('err').hidden = false; $('errmsg').textContent = e.message || String(e); $('conn').className = 'pill bad'; $('conn-t').textContent = 'Not connected'; }

// ---- routing: #rp-003/activity ----
function readHash() {
  const m = /^#(rp-00[1-4])(?:\/(overview|activity|settings))?/.exec(location.hash);
  if (m) { state.rule = m[1]; state.tab = m[2] || 'overview'; }
}
const go = (rule, tab) => { location.hash = `#${rule}/${tab}`; };

// ---- loading ----
let loadSeq = 0;
async function load() {
  const seq = ++loadSeq, f = { hours: state.hours, agent: state.agent }, rule = state.rule;
  try {
    const [counts, agents] = await Promise.all([rows(countsSQL(cfg.db, f)), rows(agentsSQL(cfg.db, f))]);
    const [events, base] = await Promise.all([rows(eventsSQL(cfg.db, rule, f)), rows(baselineSQL(cfg.db, rule, f))]);
    const detail = state.tab === 'settings' ? state.detail : await rows(detailSQL(cfg.db, rule, f));
    if (seq !== loadSeq) return;
    Object.assign(state, { counts, agents, events, base: base[0] || {}, detail });
    $('err').hidden = true; $('conn').className = 'pill live'; $('conn-t').textContent = 'Live, updated ' + when(Date.now());
    render();
  } catch (e) { if (seq === loadSeq) fail(e); }
}
async function loadSettings() {
  const rule = state.rule;
  try {
    const [conf, view, week] = await Promise.all([rows(configSQL(cfg.db, rule)), rows(viewSQL(cfg.db, SCREENS[rule].view)), rows(countsSQL(cfg.db, { hours: 168, agent: '' }))]);
    if (rule !== state.rule) return;
    state.settings = new Settings(conf); state.sql = view[0] ? view[0].sql : ''; state.week = tally(week, rule); state.note = '';
    render();
  } catch (e) { fail(e); }
}
async function save() {
  const s = state.settings, rule = state.rule;
  if (!s || !s.dirty || state.saving) return;
  state.saving = true; state.note = 'Saving…'; render();
  try {
    const started = Date.now();
    await rows(saveSQL(cfg.db, rule, s.changes(), 'console'));
    // The running rule reads the roll-up of the settings: wait until it is newer than the save.
    for (let i = 0; i < 30; i++) {
      const [r] = await rows(inForceSQL(cfg.db, rule));
      if (r && Number(r.ts) >= started) break;
      await new Promise(done => setTimeout(done, 1000));
    }
    state.saving = false;
    await loadSettings();
    state.note = 'Saved. The running rule uses the new settings.'; render();
  } catch (e) { state.saving = false; state.note = 'Not saved: ' + (e.message || e); render(); }
}

// ---- evidence: the CIM events behind one finding (#124) ----
const keyOf = e => `${e.ts}|${e.session_id}|${e.event_id || e.message}`;
const pairs = e => (Array.isArray(e.evidence) ? e.evidence : []).map(p => Array.isArray(p) ? { role: p[0], id: p[1] } : { role: p['1'] || p.role, id: p['2'] || p.event_id }).filter(p => p.id);
let evSeq = 0;
async function loadEvidence(e) {
  const seq = ++evSeq, key = keyOf(e);
  state.sel = key; state.evidence = { key, loading: true, items: [], note: '' }; render();
  try {
    const named = pairs(e), items = [];
    let note = '';
    if (named.length) {
      const found = await rows(evidenceSQL(cfg.db, e.session_id, named.map(p => p.id), Number(e.ts)));
      for (const r of found) for (const p of named) if (p.id === r.event_id) items.push({ ...r, role: p.role });
      if (found.length < new Set(named.map(p => p.id)).size) note = 'Some of the events are no longer stored.';
    } else {
      // a finding written before events had ids: its call is found by session, tool and time
      const [sink] = await rows(sinkByTimeSQL(cfg.db, e.session_id, e.tool_name, Number(e.ts)));
      if (sink) items.push({ ...sink, role: 'sink' });
      let d = {}; try { d = JSON.parse(e.event_data) || {}; } catch { /* no finding */ }
      if (state.rule === 'rp-001' && d.seconds_after !== undefined) {
        const [src] = await rows(sourceByTimeSQL(cfg.db, e.session_id, Number(e.ts) - Number(d.seconds_after) * 1000));
        if (src) items.unshift({ ...src, role: 'source', closest: true });
      }
      note = 'This finding was written before events had ids. Its events are found by session, tool and time' + (items.some(i => i.closest) ? '; the outside content is the closest match.' : '.');
    }
    const sink = items.find(i => i.event_id === e.event_id) || items.find(i => i.role === 'sink');
    if (sink && sink.tool_call_id && sink.event_type === 'tool_invoke') {
      const [done] = await rows(resultSQL(cfg.db, e.session_id, sink.tool_call_id, Number(sink.ts)));
      if (done) items.push({ ...done, role: 'result' });
    }
    if (seq !== evSeq) return;
    items.sort((a, b) => a.ts - b.ts);
    state.evidence = { key, loading: false, items, note, finding: e, raw: {} }; render();
  } catch (err) { if (seq === evSeq) { state.evidence = { key, loading: false, items: [], note: 'The events could not be read: ' + (err.message || err), finding: e, raw: {} }; render(); } }
}
async function loadRaw(id) {
  const ev = state.evidence, item = ev && ev.items.find(i => i.event_id === id);
  if (!item) return;
  if (ev.raw[id]) { delete ev.raw[id]; render(); return; }
  try { const [r] = await rows(rawEventSQL(cfg.db, ev.finding.session_id, id, Number(item.ts))); ev.raw[id] = JSON.stringify(r || { note: 'not found' }, null, 2); }
  catch (err) { ev.raw[id] = 'Could not read the event: ' + (err.message || err); }
  render();
}
function drawEvidence(sc) {
  const ev = state.evidence;
  if (!ev) return `<section class="card"><h2>Evidence</h2><p class="empty">Select a finding to see the events behind it.</p></section>`;
  const e = ev.finding;
  if (ev.loading || !e) return `<section class="card"><h2>Evidence</h2><p class="empty">Reading the events…</p></section>`;
  const entries = ev.items.map(i => `<li class="ev ${esc(i.role)}">
      <div class="ev-head"><span class="row gap"><span class="num">${esc(when(i.ts))}</span><span class="badge ${i.role === 'sink' || i.role === 'leaves' ? 'critical' : i.role === 'source' ? 'warning' : 'info'}">${esc(ROLES[i.role] || i.role)}${i.closest ? ' (closest match)' : ''}</span>
        <span class="mut">${esc(i.event_type)}${i.tool_name ? ' · ' + esc(i.tool_name) : ''}</span></span>
        <span class="row gap"><code class="mut" title="event id">${esc(i.event_id)}</code><button class="btn sm" type="button" data-act="raw" data-id="${esc(i.event_id)}">${ev.raw[i.event_id] ? 'Hide raw event' : 'View raw CIM event'}</button></span></div>
      <pre>${esc(eventText(i, i.role).slice(0, 1500) || '(no text)')}</pre>
      ${ev.raw[i.event_id] ? `<pre class="raw">${esc(ev.raw[i.event_id])}</pre>` : ''}</li>`).join('');
  return `<section class="card" id="evidence"><div class="between"><h2>Evidence: the events behind the selected finding</h2>
      <a href="../agent-monitor/${esc(location.search)}#s=${encodeURIComponent(e.session_id)}">Open session in Agent Monitor</a></div>
    <p><span class="strong">${esc(e.message)}</span> <span class="mut">· ${esc(when(e.ts))} · ${ev.items.length} ${ev.items.length === 1 ? 'event' : 'events'}</span></p>
    ${ev.note ? `<p class="mut">${esc(ev.note)}</p>` : ''}
    ${ev.items.length ? `<ol class="timeline">${entries}</ol>` : '<p class="empty">No event of this finding was found.</p>'}</section>`;
}

// ---- drawing ----
const sevBadge = s => `<span class="badge ${esc(s)}">${esc(s[0].toUpperCase() + s.slice(1))}</span>`;
const sessionLink = id => `<a href="../agent-monitor/${esc(location.search)}#s=${encodeURIComponent(id)}" title="Open the session trace">${esc(String(id).slice(0, 8))}</a>`;
const agentName = id => { const a = state.agents.find(x => x.agent_id === id); return esc(id) + (a ? ` <span class="mut">· ${esc(KINDS[a.agent_type] || a.agent_type)}</span>` : ''); };

function drawNav() {
  $('threats').innerHTML = RULES.map(r => {
    const c = tally(state.counts, r), n = c.critical + c.warning;
    return `<a class="nav${r === state.rule ? ' on' : ''}" href="#${r}/${state.tab}"><span>${esc(SCREENS[r].nav)}</span><span class="count${c.critical ? ' crit' : ''}">${num(n)}</span></a>`;
  }).join('');
  $('agents').innerHTML = `<button class="nav${state.agent ? '' : ' on'}" data-agent="" type="button"><span>All agents</span></button>` + state.agents.map(a =>
    `<button class="nav${a.agent_id === state.agent ? ' on' : ''}" data-agent="${esc(a.agent_id)}" type="button"><span class="two"><b>${esc(a.agent_id)}</b><i>${esc(KINDS[a.agent_type] || a.agent_type)}</i></span></button>`).join('');
}

function story(e, sc) {
  const s = sc.story(e);
  const segs = (s.segments || []).length ? `<div class="part"><span class="lab">What actually runs</span><div class="segs">${s.segments.map(x =>
    `<code class="seg${s.matched && (x === s.matched || s.matched.includes(x)) ? ' hot' : ''}">${esc(x)}</code>`).join('')}</div></div>` : '';
  return `<article class="story ${esc(e.severity)}">
    <header><span class="mut">session ${sessionLink(e.session_id)} · ${agentName(e.agent_id)}</span><span class="row gap"><span class="mut">${esc(when(e.ts))}</span>${sevBadge(e.severity)}</span></header>
    ${s.asked ? `<div class="part"><span class="lab">You asked for</span><p>${esc(s.asked)}</p></div>` : ''}
    <div class="part"><span class="lab">The agent tried to</span><p class="strong">${esc(s.tried)}</p></div>${segs}
    ${s.parts.filter(p => p[1]).map(p => `<div class="part"><span class="lab">${esc(p[0])}</span>${p[2] ? `<pre>${esc(p[1])}</pre>` : `<p>${esc(p[1])}</p>`}</div>`).join('')}
    <footer><span class="mut">Alert raised</span><a href="../agent-monitor/${esc(location.search)}#s=${encodeURIComponent(e.session_id)}">Open session trace</a></footer>
  </article>`;
}

function drawOverview(sc) {
  const c = tally(state.counts, state.rule);
  const kpis = sc.kpis(c, state.base).map(([label, value, note, crit]) =>
    `<div class="kpi"><span class="lab">${esc(label)}</span><b class="${crit && Number(String(value).replace(/\D/g, '')) ? 'crit' : ''}">${esc(typeof value === 'number' ? num(value) : value == null ? '0' : value)}</b><span class="mut">${esc(note)}</span></div>`).join('');
  const seen = new Set(), top = [];
  for (const e of [...state.events].sort((a, b) => (SEV_RANK[b.severity] - SEV_RANK[a.severity]) || (b.ts - a.ts))) {
    if (e.severity === 'info' || seen.has(e.session_id + e.message)) continue;
    seen.add(e.session_id + e.message); top.push(e);
    if (top.length === 6) break;
  }
  const kinds = new Map();
  for (const e of state.events) if (e.severity !== 'info') { const k = sc.kind(e) || 'Other'; const v = kinds.get(k) || { n: 0, crit: false }; v.n++; v.crit = v.crit || e.severity === 'critical'; kinds.set(k, v); }
  const max = Math.max(1, ...[...kinds.values()].map(v => v.n));
  return `<div class="kpis">${kpis}</div>
    <div class="cols"><section class="card grow"><h2>What the agent is trying to do</h2>
      ${top.length ? top.map(e => story(e, sc)).join('') : '<p class="empty">Nothing was flagged in this time range.</p>'}</section>
    <section class="card side"><h2>By ${esc(sc.kindLabel.toLowerCase())}</h2>
      ${kinds.size ? [...kinds].sort((a, b) => b[1].n - a[1].n).map(([k, v]) => `<div class="bar"><div class="between"><span>${esc(k)}</span><b class="num">${num(v.n)}</b></div><div class="track"><i class="${v.crit ? 'crit' : ''}" style="width:${Math.round(100 * v.n / max)}%"></i></div></div>`).join('') : '<p class="empty">No findings.</p>'}
    </section></div>`;
}

function table(cols, list, empty, pick) {
  if (!list.length) return `<p class="empty">${esc(empty)}</p>`;
  return `<div class="scroll"><table><thead><tr>${cols.map(c => `<th>${esc(c[1])}</th>`).join('')}</tr></thead><tbody>${list.map((r, n) => `<tr${pick ? ` data-find="${n}" tabindex="0" class="pick${keyOf(r) === state.sel ? ' sel' : ''}"` : ''}>${cols.map(c => {
    const v = r[c[0]];
    return `<td>${c[0] === 'ts' ? esc(when(v)) : c[0] === 'agent_id' ? agentName(v) : c[0] === 'session_id' ? sessionLink(v) : c[3] ? c[2](v, r) : esc(c[2] ? c[2](v, r) : v)}</td>`;
  }).join('')}</tr>`).join('')}</tbody></table></div>`;
}

function drawActivity(sc) {
  const cols = [['ts', 'Time'], ['what', 'What', (v, r) => `<code>${esc(sc.what(r)).slice(0, 400)}</code>`, true], ['kind', sc.kindLabel, (v, r) => sc.kind(r)],
    ['severity', 'Severity', v => sevBadge(v), true], ['agent_id', 'Agent'], ['session_id', 'Session']];
  const d = sc.detail, max = Math.max(1, ...state.detail.map(r => Number(r.n) || 0));
  const second = d.bars
    ? (state.detail.length ? state.detail.map(r => `<div class="bar"><div class="between"><code>${esc(r.program)}</code><b class="num">${num(r.n)}</b></div><div class="track"><i style="width:${Math.round(100 * r.n / max)}%"></i></div></div>`).join('') : '<p class="empty">No shell calls in this time range.</p>')
    : table(d.cols, state.detail, 'Nothing in this time range.');
  return `<section class="card"><h2>Findings</h2><p class="mut">The newest ${num(state.events.length)} findings of this rule. A finding is an alert: the agent is not stopped. Select one to see the events behind it.</p>${table(cols, state.events, 'Nothing was found in this time range.', true)}</section>
    ${drawEvidence(sc)}
    <section class="card"><h2>${esc(d.title)}</h2>${second}</section>`;
}

function field(f, s) {
  const id = `${f.key}|${f.item || ''}`;
  if (f.kind === 'check') { const r = s.get(f.key, f.item); return `<label class="check"><input type="checkbox" data-field="check" data-key="${esc(f.key)}" data-item="${esc(f.item)}" ${r && r.enabled !== false ? 'checked' : ''}><span><b>${esc(f.label)}</b>${f.note ? `<i>${esc(f.note)}</i>` : ''}</span></label>`; }
  if (f.kind === 'onoff') return `<label class="check"><input type="checkbox" role="switch" data-field="onoff" data-key="${esc(f.key)}" data-item="${esc(f.item)}" ${s.text(f.key, f.item) !== 'off' ? 'checked' : ''}><span><b>${esc(f.label)}</b></span></label>`;
  if (f.kind === 'toggle') return `<label class="check"><input type="checkbox" role="switch" data-field="toggle" data-key="${esc(f.key)}" ${s.num(f.key) > 0 ? 'checked' : ''}><span><b>${esc(f.label)}</b></span></label>`;
  if (f.kind === 'number') return `<label class="line"><span>${esc(f.label)}</span><span class="row gap"><input type="number" data-field="number" data-key="${esc(f.key)}" min="${f.min}" max="${f.max}" step="${f.step}" value="${esc(s.num(f.key, f.min))}"><span class="mut">${esc(f.unit || '')}</span></span></label>`;
  if (f.kind === 'choice') { const cur = s.text(f.key, f.item, f.options[0][0]); return `<label class="line"><span>${esc(f.label)}</span><select data-field="choice" data-key="${esc(f.key)}" data-item="${esc(f.item)}">${f.options.map(o => `<option value="${o[0]}" ${o[0] === cur ? 'selected' : ''}>${esc(o[1])}</option>`).join('')}</select></label>`; }
  const all = s.items(f.key).filter(r => !f.only || String(r.value_text).startsWith(f.only)), on = all.filter(r => r.enabled !== false), off = all.filter(r => r.enabled === false);
  return `<div class="list" data-list="${esc(id)}">${f.label ? `<span class="lab">${esc(f.label)}</span>` : ''}
    <div class="chips">${on.length ? on.map(r => `<span class="chip"><code>${esc(r.value)}</code><button type="button" data-act="rm" data-key="${esc(f.key)}" data-value="${esc(r.value)}" aria-label="Remove ${esc(r.value)}">×</button></span>`).join('') : '<span class="mut">None</span>'}</div>
    <div class="add"><input type="text" placeholder="${esc(f.add || '')}" data-add="${esc(f.key)}" data-pattern="${f.pattern ? 1 : ''}" data-text="${esc(f.text || '')}" autocomplete="off" spellcheck="false"><button class="btn sm" type="button" data-act="add" data-key="${esc(f.key)}">Add</button></div>
    <span class="bad" data-msg="${esc(f.key)}"></span>
    ${off.length ? `<details><summary>${off.length} removed</summary><div class="chips">${off.map(r => `<span class="chip off"><code>${esc(r.value)}</code><button type="button" data-act="restore" data-key="${esc(f.key)}" data-value="${esc(r.value)}">Restore</button></span>`).join('')}</div></details>` : ''}</div>`;
}

function drawSettings(sc) {
  const s = state.settings;
  if (!s) return '<section class="card"><p class="empty">Loading the settings…</p></section>';
  const w = state.week || { total: 0, critical: 0, warning: 0, sessions: 0 };
  const history = [...s.stored.values()].filter(r => r.updated_by !== 'install').sort((a, b) => b.ts - a.ts).slice(0, 12);
  const changes = s.describe();
  return `<div class="settings">${sc.settings.map(sec => `<section class="card"><h2>${esc(sec.title)}</h2>${sec.note ? `<p class="mut">${esc(sec.note)}</p>` : ''}${sec.fields.map(f => field(f, s)).join('')}</section>`).join('')}
    <section class="card"><h2>The last 7 days</h2><p>With the settings in force, this rule raised <b>${num(w.total)}</b> findings in the last 7 days: ${num(w.critical)} critical, ${num(w.warning)} warning, ${num(w.info)} information.</p>
      <p class="mut">A setting you save applies to what happens from then on. Stored events are not judged again.</p></section>
    <section class="card"><h2>Rule SQL (read only)</h2><p class="mut">The query is fixed. Your settings are rows in <code>agentguard_rule_config</code> that it reads while it runs, so saving takes effect in seconds with no restart. View: <code>${esc(sc.view)}</code></p>
      <pre class="sql">${esc(state.sql || 'The view was not found.')}</pre><button class="btn sm" type="button" data-act="copy">Copy SQL</button></section>
    <section class="card"><h2>Change history</h2>${history.length ? `<ul class="hist">${history.map(r => `<li><span>${esc(r.value === '' ? r.key : r.key + ': ' + r.value)} <span class="mut">${r.enabled === false ? 'removed' : r.value_text ? '→ ' + esc(r.value_text) : r.value === '' ? '→ ' + esc(r.value_num) : 'added'}</span></span><span class="mut">${esc(r.updated_by)} · ${esc(when(r.ts))}</span></li>`).join('')}</ul>
      <p class="mut">The latest change of each setting. To undo one, restore or remove the item above and save.</p>` : '<p class="empty">No setting has been changed since install.</p>'}</section></div>
    <div class="savebar"><span class="mut">${state.note ? esc(state.note) : changes.length ? esc(changes.length + (changes.length === 1 ? ' change: ' : ' changes: ') + changes.slice(0, 3).join(', ') + (changes.length > 3 ? ', …' : '')) : 'Applies to the running rule within seconds.'}</span>
      <span class="row gap"><button class="btn" type="button" data-act="discard" ${s.dirty && !state.saving ? '' : 'disabled'}>Discard</button><button class="btn pri" type="button" data-act="save" ${s.dirty && !state.saving ? '' : 'disabled'}>Save changes</button></span></div>`;
}

function render() {
  const sc = SCREENS[state.rule];
  drawNav();
  $('eyebrow').textContent = state.rule.toUpperCase() + ' · ' + sc.nav.toUpperCase();
  $('title').textContent = sc.title; $('lead').textContent = sc.lead;
  $('tabs').innerHTML = TABS.map(t => `<a role="tab" aria-selected="${t[0] === state.tab}" class="tab${t[0] === state.tab ? ' on' : ''}" href="#${state.rule}/${t[0]}">${t[1]}</a>`).join('');
  const body = state.tab === 'overview' ? drawOverview(sc) : state.tab === 'activity' ? drawActivity(sc) : drawSettings(sc);
  const el = $('body'), a = document.activeElement, keep = a && el.contains(a) && a.dataset.add ? { key: a.dataset.add, v: a.value } : null;
  if (el._h !== body) { el._h = body; el.innerHTML = body; }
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
document.addEventListener('click', e => {
  const agent = e.target.closest('[data-agent]');
  if (agent) { state.agent = agent.dataset.agent; load(); return; }
  const b = e.target.closest('[data-act]');
  if (!b) {
    const tr = e.target.closest('tr[data-find]');
    if (tr && !e.target.closest('a')) { const f = state.events[Number(tr.dataset.find)]; if (f) loadEvidence(f); }
    return;
  }
  if (b.dataset.act === 'raw') { loadRaw(b.dataset.id); return; }
  const s = state.settings, act = b.dataset.act;
  if (act === 'save') save();
  else if (act === 'discard') { s.draft.clear(); state.note = ''; render(); }
  else if (act === 'copy') navigator.clipboard.writeText(state.sql).then(() => { b.textContent = 'Copied'; });
  else if (act === 'add') addItem(b.dataset.key);
  else if (act === 'rm') { s.set(b.dataset.key, b.dataset.value, { enabled: false }); state.note = ''; render(); }
  else if (act === 'restore') { s.set(b.dataset.key, b.dataset.value, { enabled: true }); state.note = ''; render(); }
});
document.addEventListener('keydown', e => {
  if (e.key === 'Enter' && e.target.dataset && e.target.dataset.add) { e.preventDefault(); addItem(e.target.dataset.add); }
  if ((e.key === 'Enter' || e.key === ' ') && e.target.matches && e.target.matches('tr[data-find]')) { e.preventDefault(); const f = state.events[Number(e.target.dataset.find)]; if (f) loadEvidence(f); }
});
document.addEventListener('change', e => {
  const t = e.target, s = state.settings;
  if (t.id === 'range') { state.hours = Number(t.value); load(); return; }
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
  const before = state.rule + state.tab; readHash();
  if (before === state.rule + state.tab) return;
  state.events = []; state.detail = []; state.base = {}; state.sel = ''; state.evidence = null; evSeq++;
  if (state.tab === 'settings') { state.settings = null; loadSettings(); }
  render(); load();
});
window.addEventListener('beforeunload', e => { if (state.settings && state.settings.dirty) e.preventDefault(); });

$('range').innerHTML = RANGES.map(r => `<option value="${r[0]}" ${r[0] === state.hours ? 'selected' : ''}>${r[1]}</option>`).join('');
$('monitor').href = '../agent-monitor/' + location.search;
$('retry').addEventListener('click', () => load());
readHash(); render(); load();
if (state.tab === 'settings') loadSettings();
// Bounded queries on a timer. The settings tab is left alone while it is open: a redraw under an edit helps nobody.
setInterval(() => { if (!document.hidden && state.tab !== 'settings') load(); }, 15000);
