// Replays recorded sessions into throwaway workspaces and compares what two versions of the app find in them
// (timeplus-io/apps#217, step 7). Three steps, each on its own:
//
//   node tests/findings/week.mjs copy    --source-env <file> --agent-id <machine> --until <ISO time> --file <dir>/events.ndjson [--since …]
//   node tests/findings/week.mjs replay  --file <dir>/events.ndjson --out <dir>/replay-new.json [--double] [--from … --to …] [--live]
//   node tests/findings/week.mjs compare --file <dir>/events.ndjson --old <url> --new <url> --out <dir> [--word agentguard]
//
// copy reads the source with SELECT only, a quarter of an hour of arrivals at a time, one query after the other.
//   The login comes from the env file and is not printed. It takes the sessions of one machine, leaves out the hooks
//   that hold the whole model context (LEFT_OUT in week-lib.mjs), saves one event per line, and checks events, bytes
//   and sessions against the counts of the source. The files hold real content: a folder outside the repository, mode 700.
// replay writes the copy into one workspace, TIMEPLUS_URL, TIMEPLUS_USER and TIMEPLUS_PASSWORD as for the other live checks: a fresh install
//   on this machine, since the views drop events older than what they have seen. Every event keeps its session, its own
//   time and its time of arrival, so both versions get the same event ids and every window is the real one. A minute
//   of arrivals is written at once, less where a session goes from a prompt to a call or back (the views look the last
//   prompt up), then the replay waits until its prompts are stored and the last call of each session is an action. Made-up canary sessions,
//   every 6 hours of the recording, show that the matcher worked all the way. The memory of the matcher is read all along.
//   --double writes every session twice (the double load). --live moves the times to now and writes each event when it
//   is due: the real pace by the clock, for a part of the copy (--from, --to).
// compare pairs the findings of the two versions per tool call and writes summary.json (counts only) and
//   differences.ndjson (real content, with secrets masked) into --out.
import { readFileSync, writeFileSync, appendFileSync, createReadStream, existsSync } from 'node:fs';
import { createInterface } from 'node:readline';
import { client } from '../lib/agents.mjs';
import { COLS, LEFT_OUT, CANARY, parseEnv, sourceEnv, inOrder, double, canaries, batches, lastCalls, lastPrompts, tally, differ, pair, summary, about, mask, alarm } from './week-lib.mjs';

const step = process.argv[2];
const arg = (name, d) => { const i = process.argv.indexOf('--' + name); return i < 0 ? d : process.argv[i + 1]; };
const flag = name => process.argv.includes('--' + name);
const need = name => arg(name) ?? (() => { throw new Error(`${step} needs --${name}`); })();
const sleep = ms => new Promise(r => setTimeout(r, ms));
const q = s => "'" + String(s).replace(/\\/g, '\\\\').replace(/'/g, "\\'") + "'";
const iso = t => new Date(t).toISOString().replace('T', ' ').replace('Z', '');
const say = s => console.error(s);

async function load(file) {
  const out = [];
  for await (const line of createInterface({ input: createReadStream(file), crlfDelay: Infinity })) if (line) out.push(JSON.parse(line));
  return out;
}

async function copy() {
  const src = client(sourceEnv(parseEnv(readFileSync(need('source-env'), 'utf8')))), file = need('file');
  const read = sql => { if (!/^\s*SELECT\b/i.test(sql)) throw new Error('the source is only read'); return src.rows(sql); };
  if (existsSync(file)) throw new Error(file + ' is there already');
  const from = `table(${src.db}.agentguard_hook_events)`, until = Date.parse(need('until')), since = Date.parse(arg('since', '2020-01-01T00:00:00Z'));
  const range = `_tp_time >= to_datetime64(${q(iso(since))}, 3, 'UTC') AND _tp_time < to_datetime64(${q(iso(until))}, 3, 'UTC')`;
  const mine = `agent_id = ${q(need('agent-id'))} AND hook_name NOT IN (${LEFT_OUT.map(q).join(', ')})`;
  const [other] = await read(`SELECT count() AS n, uniq_exact(session_id) AS s FROM ${from} WHERE ${range} AND agent_id != ${q(need('agent-id'))}`);
  const [context] = await read(`SELECT count() AS n FROM ${from} WHERE ${range} AND agent_id = ${q(need('agent-id'))} AND hook_name IN (${LEFT_OUT.map(q).join(', ')})`);
  const counts = async () => {
    const hours = await read(`SELECT int_div(to_unix_timestamp64_milli(_tp_time), 3600000) AS h, count() AS n, sum(length(event_data)) AS b FROM ${from} WHERE ${range} AND ${mine} GROUP BY h ORDER BY h`);
    const [s] = await read(`SELECT uniq_exact(session_id) AS n FROM ${from} WHERE ${range} AND ${mine}`);
    return { sessions: Number(s.n), events: hours.reduce((n, x) => n + Number(x.n), 0), hours: Object.fromEntries(hours.map(x => [x.h, { events: Number(x.n), bytes: Number(x.b) }])) };
  };
  const want = await counts();
  say(`source: ${want.events} events of ${want.sessions} sessions; of other machines, left out: ${other.n} events of ${other.s} sessions`);
  writeFileSync(file, '', { mode: 0o600 });
  let n = 0;
  for (const h of Object.keys(want.hours).map(Number).sort((a, b) => a - b)) {
    for (let k = 0; k < 4; k++) {
      const a = h * 3600e3 + k * 900e3;
      const list = await read(`SELECT ${COLS.join(', ')}, to_unix_timestamp64_milli(event_time) AS t, to_unix_timestamp64_milli(_tp_time) AS at, _tp_sn AS sn FROM ${from} WHERE ${range} AND ${mine} AND _tp_time >= to_datetime64(${q(iso(a))}, 3, 'UTC') AND _tp_time < to_datetime64(${q(iso(a + 900e3))}, 3, 'UTC')`);
      for (const e of list) { e.t = Number(e.t); e.at = Number(e.at); e.sn = Number(e.sn); }
      if (list.length) appendFileSync(file, inOrder(list).map(e => JSON.stringify(e)).join('\n') + '\n');
      n += list.length; await sleep(150);
    }
    say(`${n} of ${want.events} events`);
  }
  const events = await load(file), got = tally(events), bad = differ(got, want);
  const report = { source: src.db + '.agentguard_hook_events', copied_at: new Date().toISOString(), arrived_from: new Date(events[0].at).toISOString(), arrived_to: new Date(events.at(-1).at).toISOString(), until: new Date(until).toISOString(),
    events: got.events, sessions: got.sessions, bytes: got.bytes, source_events: want.events, source_sessions: want.sessions, hours_that_differ: bad.length,
    left_out: { context_hooks: Number(context.n), other_machines_events: Number(other.n), other_machines_sessions: Number(other.s) }, complete: !bad.length && got.sessions === want.sessions };
  writeFileSync(file.replace(/\.ndjson$/, '') + '.json', JSON.stringify(report, null, 2) + '\n', { mode: 0o600 });
  console.log(JSON.stringify(report, null, 2));
  if (!report.complete) process.exitCode = 1;
}

const MATCHER = `SELECT t.name AS name, p.memory_usage AS now, p.peak_memory_usage AS peak FROM system.processes AS p INNER JOIN system.tables AS t ON concat('.mv-', to_string(t.uuid)) = p.query_id WHERE t.name LIKE 'mv_pattern%'`;

async function replay() {
  const url = new URL(process.env.TIMEPLUS_URL || 'http://localhost:8123');
  if (!['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)) throw new Error('the replay writes real content: only into a workspace on this machine');
  const dst = client(), db = dst.db, live = flag('live');
  const lo = Date.parse(arg('from', '2020-01-01T00:00:00Z')), hi = Date.parse(arg('to', '2100-01-01T00:00:00Z'));
  let events = (await load(need('file'))).filter(e => e.at >= lo && e.at < hi);
  const recorded = events.length, extra = canaries(events, live ? 600e3 : undefined), names = new Set(extra.map(e => e.session_id));
  events = inOrder([...(flag('double') ? double(events) : events), ...extra]);
  const [held] = await dst.rows(`SELECT count() AS n FROM table(${db}.agentguard_hook_events)`);
  if (Number(held.n)) throw new Error('the target holds events: a replay needs a fresh install');
  const shift = live ? Date.now() + 5000 - events[0].at : 0, cols = [...COLS, 'event_time', '_tp_time'];
  const write = list => dst.insert('agentguard_hook_events', cols, list.map(e => [...COLS.map(c => e[c] ?? ''), iso(e.t + shift), iso(e.at + shift)]));

  const memory = {}, samples = []; let on = true;
  const watch = (async () => {
    while (on) {
      try { for (const r of await dst.rows(MATCHER)) { const m = memory[r.name] ||= { max: 0, peak: 0 }; m.max = Math.max(m.max, Number(r.now)); m.peak = Math.max(m.peak, Number(r.peak)); samples.push([Date.now(), r.name, Number(r.now)]); } } catch { memory.missed = (memory.missed || 0) + 1; }
      await sleep(live ? 5000 : 2000);
    }
  })();
  const started = Date.now(), parts = batches(events, live ? 1000 : 60e3);
  say(`${recorded} recorded events, ${events.length} to write with ${names.size} canaries${flag('double') ? ', every session twice' : ''}, in ${parts.length} batches`);
  let done = 0, waited = 0, timeouts = 0, behind = 0;
  for (const part of parts) {
    if (live) { const due = part.at(-1).at + shift - Date.now(); if (due > 0) await sleep(due); else behind = Math.max(behind, -due); }
    for (let i = 0; i < part.length; i += 200) await write(part.slice(i, i + 200));
    done += part.length;
    if (!live && (lastCalls(part).size || lastPrompts(part).size)) {
      const t0 = Date.now(), prompts = [...lastPrompts(part)], calls = [...lastCalls(part)]; let ok = false;
      while (!ok && Date.now() - t0 < 15000) {
        ok = true;
        if (prompts.length) { const [r] = await dst.rows(`SELECT count() AS n FROM table(${db}.agentguard_session_prompt) WHERE ${prompts.map(([s, t]) => `(session_id = ${q(s)} AND to_unix_timestamp64_milli(at) >= ${t})`).join(' OR ')}`); ok = Number(r.n) === prompts.length; }
        if (ok && calls.length) { const [r] = await dst.rows(`SELECT uniq_exact(session_id) AS n FROM table(${db}.agentguard_action) WHERE ${calls.map(([s, t]) => `(session_id = ${q(s)} AND to_unix_timestamp64_milli(event_time) = ${t})`).join(' OR ')}`); ok = Number(r.n) === calls.length; }
        if (!ok) await sleep(100);
      }
      waited += Date.now() - t0; if (!ok) timeouts++;
    }
    if (Math.floor(done / 1000) !== Math.floor((done - part.length) / 1000)) say(`${done} of ${events.length} written, ${Math.round((Date.now() - started) / 1000)} s, ${Math.round(waited / 1000)} s of it waiting, ${timeouts} timeouts, up to ${iso(part.at(-1).at)}`);
  }
  for (let last = '', still = 0, i = 0; i < 120 && still < 5; i++) {   // until actions, matches and findings stay the same
    const [r] = await dst.rows(`SELECT (SELECT count() FROM table(${db}.agentguard_action)) AS a, (SELECT count() FROM table(${db}.agentguard_pattern_match)) AS m, (SELECT count() FROM table(${db}.agentguard_security_events)) AS f`);
    const now = `${r.a} actions, ${r.m} matches, ${r.f} findings`; still = now === last ? still + 1 : 0; last = now; if (!still) say(now); await sleep(3000);
  }
  on = false; await watch;
  const [stored] = await dst.rows(`SELECT count() AS n, uniq_exact(session_id) AS s FROM table(${db}.agentguard_hook_events)`);
  const seen = new Set((await dst.rows(`SELECT DISTINCT session_id AS s FROM table(${db}.agentguard_security_events) WHERE starts_with(session_id, ${q(CANARY)}) AND lower(severity) = 'critical'`)).map(r => r.s));
  const mb = n => Math.round(n / 1e5) / 10;
  const report = { started: new Date(started).toISOString(), ended: new Date().toISOString(), seconds: Math.round((Date.now() - started) / 1000), double: flag('double'), live, recorded, written: events.length, stored: Number(stored.n), sessions: Number(stored.s) - names.size,
    canaries: names.size, canaries_found: [...names].filter(n => seen.has(n)).length, timeouts, ...(live ? { most_behind_ms: behind } : {}),
    matcher_mb: Object.fromEntries(Object.entries(memory).map(([k, v]) => [k, typeof v === 'number' ? v : { highest: mb(v.max), engine_peak: mb(v.peak) }])), samples: samples.length };
  writeFileSync(need('out'), JSON.stringify(report, null, 2) + '\n', { mode: 0o600 });
  console.log(JSON.stringify(report, null, 2));
}

async function compare() {
  const out = need('out'), word = arg('word', 'agentguard'), events = await load(need('file'));
  const recorded = new Set(events.map(e => e.session_id)), what = about(events, word);
  const read = async url => {
    const c = client({ ...process.env, TIMEPLUS_URL: url });
    const findings = (await c.rows(`SELECT rule_id, rule_name, row_id, row_label, severity, session_id, event_id, tool_name, hook_name, message, event_data, to_unix_timestamp64_milli(detected_at) AS t FROM table(${c.db}.agentguard_security_events)`)).filter(f => recorded.has(f.session_id));
    const calls = new Map((await c.rows(`SELECT event_id, tool_call_id FROM table(${c.db}.agentguard_tool_event) WHERE tool_call_id != ''`)).map(r => [r.event_id, r.tool_call_id]));
    return { findings, calls };
  };
  const old = await read(need('old')), neu = await read(need('new'));
  const pairs = pair(old.findings, neu.findings, new Map([...old.calls, ...neu.calls]));
  // a session is about the word when half of its tool calls (or, without calls, of its events) name it in the directory or the input
  const own = s => { const x = what.get(s); return x.calls ? x.named * 2 >= x.calls : x.cwd * 2 >= x.events; };
  const mine = new Set([...recorded].filter(own)), part = f => ({ sessions: f.length, ...summary(pairs.filter(p => f.includes(p.session))) });
  const report = { compared_at: new Date().toISOString(), word, all: { ...part([...recorded]), findings: { old: old.findings.length, new: neu.findings.length } }, normal: part([...recorded].filter(s => !mine.has(s))), about: part([...mine]) };
  writeFileSync(out + '/summary.json', JSON.stringify(report, null, 2) + '\n', { mode: 0o600 });
  const short = f => ({ rule: f.rule_id, row: f.row_id, label: f.row_label, severity: String(f.severity).toLowerCase(), hook: f.hook_name, tool: f.tool_name, message: mask(f.message), event: mask(f.event_data, 1500) });
  const list = pairs.filter(p => alarm(p.was) || alarm(p.is)).map(p => ({ id: p.key, time: new Date(Number((p.old[0] || p.neu[0]).t)).toISOString(), about: mine.has(p.session), kind: p.kind, was: p.was, is: p.is, change: p.change, old: p.old.map(short), new: p.neu.map(short) }));
  writeFileSync(out + '/differences.ndjson', list.sort((a, b) => a.time < b.time ? -1 : 1).map(x => JSON.stringify(x)).join('\n') + '\n', { mode: 0o600 });
  console.log(JSON.stringify(report, null, 2));
}

const steps = { copy, replay, compare };
if (!steps[step]) throw new Error('the first word is copy, replay or compare: see the top of this file');
await steps[step]();
