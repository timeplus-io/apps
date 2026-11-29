#!/usr/bin/env node
// Simulates Claude Code and Codex sessions against a Timeplus that has the AgentGuard app installed:
// writes the rows the two agent plugins would write to agentguard_hook_events, at the pace a real
// agent works. See README.md for what is simulated and how it is kept true to the real agents.
//
//   node simulate.mjs --preset demo
//   node simulate.mjs --claude 5 --codex 3 --speed 2 --duration 30m --seed 7
//   node simulate.mjs --dry-run --sessions 50          (no Timeplus: generate, check, summarise)
import { readFileSync, writeFileSync } from 'node:fs';
import { Rng } from './lib/rng.mjs';
import { ClaudeSession } from './lib/claudecode.mjs';
import { CodexSession } from './lib/codex.mjs';
import { DEFAULT_RATES } from './lib/session.mjs';
import { loadLibrary } from './lib/content.mjs';
import { checkShapes } from './lib/profile.mjs';
import { checkLogic } from './lib/check.mjs';
import { settings, insert } from './lib/timeplus.mjs';

const HELP = `Usage: node simulate.mjs [options]

Scale
  --claude N           Claude Code sessions running at the same time (default 3)
  --codex N            Codex sessions running at the same time (default 2)
  --hosts N            machines the sessions are spread over (default: one per three sessions)
  --deployments LIST   id:name pairs, e.g. "local:Local Dev,ci:CI Runners" (default: those two)
Pace
  --speed X            2 = model requests and tool calls take half as long (default 1)
  --think X            factor on the time the user takes between turns (default 0.3)
  --turns N            most turns a session has (default: all turns of its tasks)
How long
  --duration T         stop after this long, e.g. 90s, 30m, 2h (default: until Ctrl-C)
  --sessions N         stop after this many sessions have started
  --backfill T         first write sessions of the past T, so the long windows are not empty
Story
  --rate K=V,...       how often a beat happens: ${Object.keys(DEFAULT_RATES).join(', ')}
  --preset NAME        demo | soak | load  (options given after it change it)
Run
  --seed S             same options and seed give the same sessions (default: the time)
  --prefix P           session ids start with this (default "sim-"); record.mjs leaves them out
  --no-context         leave out the two conversation rows of each Claude Code turn (smaller rows)
  --dry-run            generate and check --sessions sessions (default 20) and write nothing
  --out FILE           with --dry-run: write the rows as JSON lines
  --library DIR        content library (default ./library)
Timeplus: SIM_TIMEPLUS_URL, SIM_TIMEPLUS_USER, SIM_TIMEPLUS_PASSWORD, SIM_TIMEPLUS_DB, SIM_TIMEPLUS_API
  (sql | rest), or the TIMEPLUS_* variables of the live checks. There is no default: a run that
  writes needs a URL. The Timeplus of the agent plugins (AGENTGUARD_*) is never written to.`;

const PRESETS = {
  // A few agents, fast, with every story beat inside the first minutes.
  demo: { claude: 4, codex: 2, speed: 3, think: 0.1, backfill: '30m', rate: 'failure=0.15,permission=0.12,threat=0.15,compaction=0.3,apiError=0.05,interrupt=0.05' },
  // Steady, moderate activity for hours.
  soak: { claude: 6, codex: 3, speed: 1, think: 0.5 },
  // Many agents, to see where the views and the pages slow down.
  load: { claude: 150, codex: 50, speed: 2, think: 0.1, 'no-context': true },
};

const OPTIONS = ['claude', 'codex', 'hosts', 'deployments', 'speed', 'think', 'turns', 'duration', 'sessions', 'backfill', 'rate', 'preset', 'seed', 'prefix', 'no-context', 'dry-run', 'out', 'library', 'help'];
function parseArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i++) {
    if (!argv[i].startsWith('--')) throw new Error(`Unexpected argument ${argv[i]}`);
    const key = argv[i].slice(2), next = argv[i + 1];
    // A mistyped option must not turn a dry run into a run that writes.
    if (!OPTIONS.includes(key)) throw new Error(`Unknown option --${key}. Options: ${OPTIONS.map(o => '--' + o).join(' ')}`);
    const value = next === undefined || next.startsWith('--') ? true : (i++, next);
    if (key === 'preset') { if (!PRESETS[value]) throw new Error(`Unknown preset ${value}`); Object.assign(out, PRESETS[value]); } else out[key] = value;
  }
  return out;
}
const span = text => { const m = /^(\d+(?:\.\d+)?)(ms|s|m|h|d)?$/.exec(String(text)); if (!m) throw new Error(`Not a time span: ${text}`); return Number(m[1]) * { ms: 1, s: 1e3, m: 6e4, h: 36e5, d: 864e5 }[m[2] || 's']; };
const count = (text, fallback) => { if (text === undefined) return fallback; const n = Number(text); if (!Number.isInteger(n) || n < 0) throw new Error(`Not a count: ${text}`); return n; };

const args = parseArgs(process.argv.slice(2));
if (args.help) { console.log(HELP); process.exit(0); }
const here = name => new URL(name, import.meta.url);
const claudeProfile = JSON.parse(readFileSync(here('./profile/claudecode.json'), 'utf8'));
const codexProfile = JSON.parse(readFileSync(here('./profile/codex.json'), 'utf8'));
const library = loadLibrary(args.library ? new URL(args.library.replace(/\/?$/, '/'), `file://${process.cwd()}/`) : here('./library/'));

const seed = args.seed ?? Date.now();
const root = new Rng(seed);
const want = { claudecode: count(args.claude, 3), codex: count(args.codex, 2) };
const total = want.claudecode + want.codex;
if (!total) throw new Error('Nothing to simulate: --claude and --codex are both 0');
const speed = Number(args.speed || 1), think = Number(args.think ?? 0.3);
if (!(speed > 0) || !(think >= 0)) throw new Error('--speed must be above 0 and --think at least 0');
const rates = { ...DEFAULT_RATES };
for (const pair of String(args.rate || '').split(',').filter(Boolean)) {
  const [key, value] = pair.split('=');
  if (!(key in DEFAULT_RATES) || !(Number(value) >= 0)) throw new Error(`Unknown rate ${pair}; rates are ${Object.keys(DEFAULT_RATES).join(', ')}`);
  rates[key] = Number(value);
}
const prefix = args.prefix === true ? '' : args.prefix ?? 'sim-';
const deployments = String(args.deployments || 'local:Local Dev,ci:CI Runners').split(',').map(d => { const [id, ...name] = d.split(':'); return { id, name: name.join(':') || id }; });
const USERS = ['maya', 'ken', 'priya', 'tomas', 'lin', 'omar', 'sofia', 'dev', 'ana', 'jun', 'nora', 'ravi'];
const hosts = Array.from({ length: count(args.hosts, Math.max(1, Math.ceil(total / 3))) }, (_, i) => {
  const rng = root.fork('host' + i), user = USERS[i % USERS.length], deployment = deployments[i % deployments.length];
  return { name: deployment.id === 'ci' ? `ci-runner-${String(i + 1).padStart(2, '0')}` : `${user}-${rng.pick(['mbp', 'studio', 'thinkpad', 'devbox'])}.local`, user: deployment.id === 'ci' ? 'runner' : user, deployment };
});

let started = 0;
/** A new session for a slot, starting at `start`. Sessions are numbered, so a seed gives the same ones in the same order. */
function newSession(agent, slot, start) {
  const n = started++, rng = root.fork(`${agent}/${slot}/${n}`), host = hosts[(slot + (agent === 'codex' ? want.claudecode : 0)) % hosts.length];
  const first = rng.pick(library), more = library.filter(t => t.repo === first.repo && t !== first);
  const tasks = more.length && rng.chance(0.35) ? [first, rng.pick(more)] : [first];
  const Session = agent === 'codex' ? CodexSession : ClaudeSession;
  const rows = new Session({
    rng, stats: (agent === 'codex' && codexProfile.stats) || claudeProfile.stats, tasks, start, rates, speed, think,
    maxTurns: args.turns ? count(args.turns) : Infinity, context: !args['no-context'], end: rng.chance(0.5),
    id: { session: prefix + rng.uuid(), host: host.name, user: host.user, deployment: host.deployment.id, deploymentName: host.deployment.name },
  }).build();
  return { agent, slot, rows, next: 0, id: rows[0].session_id, ends: rows[rows.length - 1].at };
}
const summary = rows => { const by = {}; for (const r of rows) by[r.agent_type] = (by[r.agent_type] || 0) + 1; return Object.entries(by).map(([a, n]) => `${n} ${a}`).join(', '); };

// ---- dry run: generate, check, summarise ----
if (args['dry-run']) {
  const n = count(args.sessions, 20), rows = [], t0 = Date.now();
  for (let i = 0; i < n; i++) { const agent = i % total < want.claudecode ? 'claudecode' : 'codex'; rows.push(...newSession(agent, i, t0 + i * 1000).rows); }
  const hooks = {};
  for (const r of rows) (hooks[r.agent_type] ??= {})[r.hook_name] = (hooks[r.agent_type][r.hook_name] || 0) + 1;
  console.log(`${n} sessions, ${rows.length} rows (${summary(rows)}), seed ${seed}`);
  for (const [agent, counts] of Object.entries(hooks)) console.log(`  ${agent}: ` + Object.entries(counts).sort((a, b) => b[1] - a[1]).map(([h, c]) => `${h} ${c}`).join(', '));
  let failed = false;
  for (const [agent, profile] of [['claudecode', claudeProfile], ['codex', codexProfile]]) {
    const mine = rows.filter(r => r.agent_type === agent);
    if (!mine.length) continue;
    const shape = checkShapes(profile.hooks, mine), logic = checkLogic(mine, { complete: true });
    for (const [title, list] of [['shape errors', shape.errors], ['broken rules', logic], ['not covered by a recording', shape.warnings]]) {
      if (list.length) console.log(`  ${agent}, ${title}:\n    ` + list.join('\n    '));
    }
    failed ||= shape.errors.length > 0 || logic.length > 0;
  }
  if (args.out) { writeFileSync(args.out, rows.map(r => JSON.stringify(r)).join('\n') + '\n'); console.log(`rows written to ${args.out}`); }
  console.log(failed ? 'FAILED: the simulated rows differ from the recorded ones' : 'ok: shapes and rules hold');
  process.exit(failed ? 1 : 0);
}

// ---- live run ----
const target = settings();
const limit = { sessions: args.sessions ? count(args.sessions) : Infinity, until: args.duration ? Date.now() + span(args.duration) : Infinity };
const backfill = args.backfill ? span(args.backfill) : 0;
const written = { rows: 0, sessions: 0, failures: 0 };
const pause = rng => Math.round(rng.int(3000, 40000) / speed);

async function write(rows, backdated) {
  for (let i = 0; i < rows.length; i += 2000) {
    const part = rows.slice(i, i + 2000).map(({ at, ...row }) => backdated ? { ...row, _tp_time: at } : row);
    for (let attempt = 1; ; attempt++) {
      try { await insert(target, part); written.rows += part.length; break; } catch (error) {
        written.failures++;
        if (attempt >= 4) throw error;
        console.error(`write failed (${error.message.slice(0, 160)}), trying again`);
        await new Promise(r => setTimeout(r, 500 * attempt));
      }
    }
  }
}

console.log(`Simulating ${want.claudecode} Claude Code and ${want.codex} Codex sessions on ${hosts.length} hosts -> ${target.url} (${target.api}, db ${target.db}), seed ${seed}`);
const now0 = Date.now();
const slots = [];
for (const agent of ['claudecode', 'codex']) for (let i = 0; i < want[agent]; i++) slots.push({ agent, i, rng: root.fork(`slot/${agent}/${i}`), session: null, free: 0 });

// Each slot is one agent seat: its sessions follow each other from the start of the backfill
// window to now. What lies in the past is written at once, under the time it would have arrived;
// the session that is under way at "now" goes on live.
const past = [];
for (const slot of slots) {
  let at = now0 - backfill + (backfill ? slot.rng.int(0, Math.min(backfill, 600_000)) : Math.round(slot.rng.int(0, 15_000) / speed));
  for (;;) {
    if (started >= limit.sessions) break;
    const session = newSession(slot.agent, slot.i, at);
    written.sessions++;
    while (session.next < session.rows.length && session.rows[session.next].at <= now0) past.push(session.rows[session.next++]);
    if (session.next < session.rows.length) { slot.session = session; break; }
    at = session.ends + pause(slot.rng);
    if (at > now0) { slot.free = at; break; }
  }
}
if (past.length) {
  past.sort((a, b) => a.at - b.at);
  await write(past, true);
  console.log(`backfill: ${past.length} rows of the past ${args.backfill || 'seconds'} (${summary(past)})`);
}

let stopping = false, lastReport = Date.now();
process.on('SIGINT', () => { if (stopping) process.exit(130); stopping = true; console.log('\nstopping after this write (Ctrl-C again to stop now)'); });
while (!stopping) {
  const now = Date.now(), due = [];
  let active = 0;
  for (const slot of slots) {
    if (!slot.session && now >= slot.free && started < limit.sessions && now < limit.until) { slot.session = newSession(slot.agent, slot.i, now); written.sessions++; }
    const s = slot.session;
    if (!s) continue;
    active++;
    while (s.next < s.rows.length && s.rows[s.next].at <= now) due.push(s.rows[s.next++]);
    if (s.next >= s.rows.length) { slot.session = null; slot.free = now + pause(slot.rng); }
  }
  if (due.length) await write(due.sort((a, b) => a.at - b.at), false);
  if (now - lastReport >= 10_000) { lastReport = now; console.log(`${new Date(now).toISOString().slice(11, 19)}  ${active} sessions active, ${written.sessions} started, ${written.rows} rows written`); }
  // Past the end: sessions under way are left as they are, like agents nobody closed.
  if (now >= limit.until || (started >= limit.sessions && active === 0)) break;
  await new Promise(r => setTimeout(r, 250));
}
console.log(`done: ${written.sessions} sessions, ${written.rows} rows written` + (written.failures ? `, ${written.failures} writes tried again` : ''));
