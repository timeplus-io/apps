// Step 5 of the rule framework (timeplus-io/apps#198): replay real sessions into a workspace where both the
// rules of 0.22 and the framework run, and compare what each finds.
//
//   node tests/findings/week.mjs [--days 7] [--speed 10 | --fast] [--sessions N] [--cache file] [--compare-only --run wk-…] [--clean]
//
// --sessions N replays the N smallest sessions only (a quick check of the tool itself). --clean removes the
// run's sessions from every stream after the report.
//
// Source (read only, SELECT statements): the workspace that holds the real sessions, named by the
// AGENTGUARD_TIMEPLUS_URL, AGENTGUARD_USERNAME and AGENTGUARD_PASSWORD variables the plugin uses, database
// AGENTGUARD_DATABASE (default ag). Target: TIMEPLUS_URL, TIMEPLUS_USER, TIMEPLUS_PASSWORD, as for the other
// live checks; it must be another host. A throwaway workspace: the replay changes its window settings
// while it runs, and leaves the replayed sessions (session ids `wk-<run>-…`) to look at, unless --clean.
//
// Timing. Real sessions stay open for days, so they are not replayed as they happened:
//  - a gap longer than every window the rules use (10 minutes) is cut to 10 minutes 10 seconds, which
//    leaves every "within 10 minutes" the same, and
//  - time runs `speed` times faster, with every window made `speed` times shorter for the run
//    (watch_window_minutes of the rules of 0.22, window_s of the patterns) and set back at the end.
// Each event is written on its own, in order, when it falls due, so the views that join what a session
// did before (outside content, the last prompt) see it as they would live; the pattern matcher's range
// join drops a row that comes more than a few minutes late, so rows are written as their time comes.
// --fast writes the events in time order, a minute of event time at a time, at their real spacing (the gaps
// still cut), ending two minutes ago, each with its time as _tp_time, and the windows unchanged. The views
// range and drop late rows by the event time they join on, not by when a row was written, so in order is
// enough, as long as the calls keep up with the messages (each minute waits for its calls); the target's streams must hold nothing newer than the first replayed event (a fresh install,
// before any live check), or the views drop the replay as late. A week takes minutes instead of 80.
// The report (counts, and the findings that only one side made) goes to stdout; with --cache the
// downloaded events are kept in that file (they hold real content: keep it out of the repository).
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { client, cleanup } from '../lib/agents.mjs';

const arg = (name, d) => { const i = process.argv.indexOf('--' + name); return i < 0 ? d : process.argv[i + 1]; };
const flag = name => process.argv.includes('--' + name);
const DAYS = Number(arg('days', 7)), ONLY = Number(arg('sessions', 0)), SPEED = Number(arg('speed', 10)), CACHE = arg('cache', ''), WINDOW = 600;
// the sessions of one run: wk-<run>-<real session id>; --run names an earlier run (with --compare-only)
const RUN = arg('run', 'wk-' + Date.now().toString(36)), PREFIX = RUN + '-';
const sleep = ms => new Promise(r => setTimeout(r, ms));
const q = s => "'" + String(s).replace(/\\/g, '\\\\').replace(/'/g, "\\'") + "'";

const src = client({ TIMEPLUS_URL: process.env.AGENTGUARD_TIMEPLUS_URL, TIMEPLUS_USER: process.env.AGENTGUARD_USERNAME, TIMEPLUS_PASSWORD: process.env.AGENTGUARD_PASSWORD, TIMEPLUS_API: 'rest', TIMEPLUS_DB: process.env.AGENTGUARD_DATABASE || 'ag' });
const dst = client(), db = dst.db, sdb = src.db;
const host = u => new URL(u || 'http://localhost').host;
if (!process.env.AGENTGUARD_TIMEPLUS_URL) throw new Error('set AGENTGUARD_TIMEPLUS_URL (and AGENTGUARD_USERNAME, AGENTGUARD_PASSWORD) to the workspace with the real sessions');
if (host(process.env.AGENTGUARD_TIMEPLUS_URL) === host(process.env.TIMEPLUS_URL)) throw new Error('the target is the source: the replay writes, so it needs another workspace');
const read = sql => { if (!/^\s*SELECT\b/i.test(sql)) throw new Error('the source is only read'); return src.rows(sql); };

const COLS = ['hook_name', 'event_time', 'session_id', 'run_id', 'agent_id', 'deployment_id', 'deployment_name', 'session_key', 'tool_name', 'provider', 'model', 'hook_decision', 'block_reason', 'event_data', 'agent_type'];
const RULE_OF = { 'Injection Chains': 'rp-001', 'Sensitive Data': 'rp-002', 'Dangerous Commands': 'rp-003', 'Supply Chain': 'rp-004' };

// ---- 1. the events ----
async function download() {
  if (CACHE && existsSync(CACHE)) return JSON.parse(readFileSync(CACHE, 'utf8'));
  const sessions = (await read(`SELECT session_id, count() AS n FROM table(${sdb}.agentguard_hook_events) WHERE _tp_time > now() - ${DAYS}d AND session_id != '' AND NOT starts_with(session_id, 'sim-') GROUP BY session_id ORDER BY n`)).map(r => r.session_id).slice(0, ONLY || undefined);
  const out = [];
  for (const s of sessions) {
    const rows = await read(`SELECT ${COLS.filter(c => c !== 'event_time').join(', ')}, to_unix_timestamp64_milli(event_time) AS t FROM table(${sdb}.agentguard_hook_events) WHERE session_id = ${q(s)} AND _tp_time > now() - ${DAYS}d ORDER BY event_time, _tp_sn`);
    out.push(...rows); process.stderr.write(`\r${out.length} events of ${sessions.length} sessions`);
  }
  process.stderr.write('\n');
  if (CACHE) writeFileSync(CACHE, JSON.stringify(out));
  return out;
}

/** When each event is written, in ms after the start: gaps over the window cut, then `SPEED` times faster. */
function schedule(events, speed = SPEED) {
  const by = new Map();
  for (const e of events) (by.get(e.session_id) || by.set(e.session_id, []).get(e.session_id)).push(e);
  const out = [];
  for (const list of by.values()) {
    list.sort((a, b) => Number(a.t) - Number(b.t));
    let at = 0;
    list.forEach((e, i) => { if (i) at += Math.min(Number(e.t) - Number(list[i - 1].t), (WINDOW + 10) * 1000) / speed; out.push({ e, at }); });
  }
  return out.sort((a, b) => a.at - b.at);
}
/** The event as written: its session renamed, its time moved, and how long the call took made `speed` times shorter. */
const rewrite = (e, time, speed) => COLS.map(c => c === 'event_time' ? new Date(time).toISOString().replace('T', ' ').replace('Z', '')
  : c === 'session_id' ? PREFIX + e.session_id
  : c === 'event_data' ? String(e.event_data || '').split(e.session_id).join(PREFIX + e.session_id).replace(/("duration_ms"\s*:\s*)(\d+(?:\.\d+)?)/g, (all, k, n) => k + Math.round(Number(n) / speed))
  : e[c] ?? '');

// ---- 2. the windows, shorter for the run ----
async function windows(speed) {
  const [w] = await dst.rows(`SELECT value_num, value_text, form, note, revision FROM table(${db}.agentguard_rule_config) WHERE rule_id = 'shared' AND key = 'watch_window_minutes' AND value = ''`);
  const pats = await dst.rows(`SELECT then_action, pattern, label, first_action, first_where, then_where, window_s, link, enabled, note FROM table(${db}.agentguard_pattern)`);
  const setW = n => dst.post(`INSERT INTO ${db}.agentguard_rule_config (rule_id, key, value, value_num, value_text, form, enabled, note, revision, updated_by) VALUES ('shared', 'watch_window_minutes', '', ${n}, ${q(w ? w.value_text : '')}, ${q(w ? w.form : '')}, true, ${q(w ? w.note : '')}, ${Number(w ? w.revision : 0) + 1}, 'replay')`);
  const map = o => `map_from_arrays([${Object.keys(o).map(q).join(', ')}], [${Object.values(o).map(q).join(', ')}])`;
  const setP = f => dst.post(`INSERT INTO ${db}.agentguard_pattern (then_action, pattern, label, first_action, first_where, then_where, window_s, link, enabled, note, updated_by) VALUES ` +
    pats.map(p => `(${q(p.then_action)}, ${q(p.pattern)}, ${q(p.label)}, ${q(p.first_action)}, ${map(p.first_where)}, ${map(p.then_where)}, ${f(Number(p.window_s))}, ${q(p.link)}, ${p.enabled ? 'true' : 'false'}, ${q(p.note)}, 'replay')`).join(', '));
  const was = w ? Number(w.value_num) : 10;
  if (speed !== 1) { await setW(was / speed); await setP(s => Math.max(1, Math.round(s / speed))); }
  // the rules read the setting through a roll-up made every few seconds
  for (let i = 0; i < 30; i++) { const [c] = await dst.rows(`SELECT nums['watch_window_minutes'] AS n FROM table(${db}.agentguard_rule_config_current) WHERE rule_id = 'rp-001'`); if (c && Math.abs(Number(c.n) - was / speed) < 1e-9) break; await sleep(1000); }
  return async () => { await setW(was); await setP(s => s); };
}

// ---- 3. the comparison ----
async function compare() {
  // the rules of 0.22 were replaced in 0.23.0: their findings (row_id '') come only from an install before it.
  // The comparison of step 5 (#198) was made on 0.22 beside the framework; it is in the README.
  const old = await dst.rows(`SELECT rule_name, severity, session_id, event_id, message FROM table(${db}.agentguard_security_events) WHERE row_id = '' AND starts_with(session_id, ${q(PREFIX)}) AND rule_name IN (${Object.keys(RULE_OF).map(q).join(', ')})`);
  const neu = await dst.rows(`SELECT rule_id, row_id, severity, session_id, event_id, subject, message FROM table(${db}.agentguard_security_events) WHERE row_id != '' AND starts_with(session_id, ${q(PREFIX)})`);
  const key = (rule, f) => `${rule}|${f.session_id}|${f.event_id}`;
  const o = new Map(), n = new Map();
  for (const f of old) (o.get(key(RULE_OF[f.rule_name], f)) || o.set(key(RULE_OF[f.rule_name], f), []).get(key(RULE_OF[f.rule_name], f))).push(f);
  for (const f of neu) (n.get(key(f.rule_id, f)) || n.set(key(f.rule_id, f), []).get(key(f.rule_id, f))).push(f);
  // the pattern matcher kept up: a streaming join that passes its memory limit stops matching, without a word
  const [kept] = await dst.rows(`SELECT (SELECT max(event_time) FROM table(${db}.agentguard_action) WHERE starts_with(session_id, ${q(PREFIX)}) AND action NOT IN ('call', 'message')) AS last_action, (SELECT max(event_time) FROM table(${db}.agentguard_pattern_match) WHERE starts_with(session_id, ${q(PREFIX)})) AS last_match`);
  const report = { sessions: new Set([...old, ...neu].map(f => f.session_id)).size, matcher: kept, rules: {} };
  if (kept && Date.parse(kept.last_action) - Date.parse(kept.last_match) > 10 * 60 * 1000) console.error(`the pattern matcher stopped: last match ${kept.last_match}, last action ${kept.last_action}`);
  for (const rule of Object.values(RULE_OF)) {
    const ok = [...o.keys()].filter(k => k.startsWith(rule + '|')), nk = [...n.keys()].filter(k => k.startsWith(rule + '|'));
    const sev = list => list.reduce((m, f) => (m[f.severity] = (m[f.severity] || 0) + 1, m), {});
    const rows = nk.flatMap(k => n.get(k)).reduce((m, f) => (m[f.row_id] = (m[f.row_id] || 0) + 1, m), {});
    report.rules[rule] = {
      old: { findings: ok.reduce((s, k) => s + o.get(k).length, 0), events: ok.length, severity: sev(ok.flatMap(k => o.get(k))) },
      framework: { findings: nk.reduce((s, k) => s + n.get(k).length, 0), events: nk.length, severity: sev(nk.flatMap(k => n.get(k))), rows },
      both: ok.filter(k => n.has(k)).length,
      onlyOld: ok.filter(k => !n.has(k)).map(k => o.get(k)[0]).map(f => ({ severity: f.severity, session_id: f.session_id, event_id: f.event_id, message: f.message })),
      onlyFramework: nk.filter(k => !o.has(k)).map(k => n.get(k)[0]).map(f => ({ row: f.row_id, severity: f.severity, session_id: f.session_id, event_id: f.event_id, message: f.message })),
    };
  }
  return report;
}

// ---- 4. --fast: in time order, as fast as the target takes them ----
async function fast(events) {
  const plan = schedule(events, 1), start = Date.now() - plan.at(-1).at - 120000, last = start + plan.at(-1).at;
  const iso = t => new Date(t).toISOString().replace('T', ' ').replace('Z', '');
  // the views would drop every replayed row as late behind a newer one
  for (const s of ['agentguard_hook_events', 'agentguard_action']) {
    const [m] = await dst.rows(`SELECT to_unix_timestamp64_milli(max(event_time)) AS t, count() AS n FROM table(${db}.${s})`);
    if (m && Number(m.n) && Number(m.t) > start) throw new Error(`${s} holds rows newer than the replay's first event (${iso(start)}): --fast needs a fresh install`);
  }
  console.error(`--fast: ${plan.length} events from ${iso(start)} to ${iso(last)}`);
  // One minute of event time at a time, then wait until the calls of that minute are actions. Written all at
  // once, messages (a light view) run minutes ahead of calls (the JavaScript UDF of the actions), the
  // stream's time moves with the messages, and the joins drop the calls that come after as late.
  const cols = [...COLS, '_tp_time'], step = 60000;
  let i = 0, waited = 0;
  while (i < plan.length) {
    let j = i; while (j < plan.length && plan[j].at < plan[i].at + step) j++;
    const batch = plan.slice(i, j);
    await dst.insert('agentguard_hook_events', cols, batch.map(({ e, at }) => [...rewrite(e, start + at, 1), iso(start + at)]));
    const calls = batch.filter(({ e }) => e.tool_name);
    if (calls.length) {
      const want = start + calls.at(-1).at - 120000;
      for (let k = 0; k < 60; k++) {
        const [a] = await dst.rows(`SELECT to_unix_timestamp64_milli(max(event_time)) AS t FROM table(${db}.agentguard_action) WHERE starts_with(session_id, ${q(PREFIX)}) AND action = 'call'`);
        if (Number(a.t) >= want) break;
        await sleep(250); waited += 250;
      }
    }
    if (Math.floor(i / 2000) !== Math.floor(j / 2000)) console.error(`${j} of ${plan.length} written, ${Math.round(waited / 1000)} s waiting for the views`);
    i = j;
  }
  // wait for the views: actions and findings unchanged for 30 seconds (the last events of a session are often
  // hooks that make no action, so the last action can stay well before the last event)
  let prev = '', still = 0;
  for (let i = 0; i < 180 && still < 6; i++) {
    await sleep(5000);
    const [a] = await dst.rows(`SELECT count() AS n FROM table(${db}.agentguard_action) WHERE starts_with(session_id, ${q(PREFIX)})`);
    const [f] = await dst.rows(`SELECT count() AS n FROM table(${db}.agentguard_security_events) WHERE row_id != '' AND starts_with(session_id, ${q(PREFIX)})`);
    const now = a.n + '/' + f.n; still = now === prev ? still + 1 : 0; prev = now;
    console.error(`views: ${a.n} actions, ${f.n} findings`);
  }
}

// ---- run ----
if (!flag('compare-only')) {
  const events = await download(), plan = schedule(events);
  console.error(`${events.length} events of ${new Set(events.map(e => e.session_id)).size} sessions, replayed in ${Math.round(plan.at(-1).at / 60000)} minutes`);
  if (flag('fast')) await fast(events);
  else {
  const restore = await windows(SPEED);
  try {
    const start = Date.now() + 3000;
    let done = 0;
    for (const { e, at } of plan) {
      const wait = start + at - Date.now();
      if (wait > 0) await sleep(wait);
      await dst.insert('agentguard_hook_events', COLS, [rewrite(e, start + at, SPEED)]);
      if (++done % 500 === 0) console.error(`${done} of ${plan.length} written, ${Math.round((Date.now() - start - at) / 1000)} s behind`);
    }
    await sleep(30000);   // the views work a little behind the writes
  } finally { await restore(); }
  }
}
const report = await compare();
console.log(JSON.stringify({ run: RUN, ...report }, null, 2));
// the replayed sessions stay to be looked at in the pages; then: node -e "…cleanup(client(), '<run>')" (tests/lib/agents.mjs)
if (flag('clean')) await cleanup(dst, RUN);
