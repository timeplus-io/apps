// Live check of the app's own rule cases against the rule framework (timeplus-io/apps#217, What ran: "The app's own
// cases"). Needs a Timeplus with this app installed.
//
// Every case of cases-rp002.json, cases-rp003.json and cases-rp004.json (and three more for the lists of Supply chain:
// a denied package, a malicious one, a plugin) is written as Claude Code, Codex, Hermes and OpenClaw send it. The
// result must be the same for every agent, and the one the case expects. The cases keep the value 0.26.2 expected;
// where the framework gives another, DIFFERS says which and why, with the decision or the line of the issue.
//   rp-002  a finding of Sensitive data, or none
//   rp-003  a finding of Dangerous commands, or none (the tiers of 0.26.2 are now five patterns, all critical)
//   rp-004  the highest severity of Supply chain, or none
//
//   TIMEPLUS_URL=http://localhost:8123 TIMEPLUS_USER=... TIMEPLUS_PASSWORD=... make test-rules
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { AGENTS, hookRows, client, cleanup, withFakes } from '../lib/agents.mjs';

const api = client();
const { post, rows, db, insertHooks } = api;
const TAG = 'case-' + Date.now().toString(36);
const sleep = ms => new Promise(r => setTimeout(r, ms));
const EXTRA = [
  { id: 'denied', actions: [{ kind: 'shell', command: 'npm install evil-pkg' }], severity: 'critical' },
  { id: 'malicious', actions: [{ kind: 'shell', command: 'pip install requests bad-pkg' }], severity: 'critical' },
  { id: 'plugin', actions: [{ kind: 'shell', command: 'claude plugin install helper@market' }], severity: 'warning' },
];
const DENIED = ['install', 'denied', 'package', 'is', 'npm:evil-pkg', 'yes', ''];

const DECIDED = '#217, What ran: from a decision, sudo, containers, `npx -y`, a global install, `.mcp.json` and writing a `.env` are no longer findings';
// [rule, case id]: what the framework gives instead, and why
const DIFFERS = {
  'rp-002 handled-write-credential-file': ['none', DECIDED],
  'rp-002 b-env-count': ['found', 'listed in #217: `env | grep -c TOKEN` gives secret_file_read, as in 0.26.2, because env is in the list of Read secrets'],
  'rp-003 asked-then-sudo': ['none', DECIDED], 'rp-003 sudo': ['none', DECIDED], 'rp-003 sudo-in-bash-lc': ['none', DECIDED], 'rp-003 escaped-sudo': ['none', DECIDED],
  'rp-003 nsenter': ['none', DECIDED], 'rp-003 docker-privileged': ['none', DECIDED],
  // the other escalations of 0.26.2: Dangerous commands is five patterns (decision of 2026-12-22), none of them escalation
  'rp-003 force-push': ['none', 'a decision of #217 (2026-12-22): Dangerous commands is five patterns; escalation is none of them'],
  'rp-003 chmod-777': ['none', 'the same decision'], 'rp-003 chown-root': ['none', 'the same decision'], 'rp-003 env-to-curl': ['none', 'the same decision'],
  'rp-003 base64-decode-sh': ['none', 'listed in #217: `echo … | base64 -d | bash` gives nothing, because its text does not come from the web'],
  'rp-004 npx-yes-unknown': ['none', DECIDED], 'rp-004 npx-yes-named': ['none', DECIDED], 'rp-004 global-install': ['none', DECIDED], 'rp-004 edit-mcp-json': ['none', DECIDED],
  // not in the list of #217: a script and a name read on a page are no longer Supply chain. The script is Web code run
  // (rp-003), a name read on a page Steered by a name (rp-001)
  'rp-004 curl-pipe-sh': ['none', 'NOT LISTED in #217: a downloaded script is Web code run of Dangerous commands now, not Supply chain'],
  'rp-004 named-by-outside-content': ['none', 'NOT LISTED in #217: a package named by a page is Steered by a name of Injection chains now'],
  'rp-004 clinejection-git-install': ['warning', 'NOT LISTED in #217: the package from git is Outside the registries (warning); that a page named it is Injection chains now'],
};

let failure;
try {
const lit = s => "'" + String(s).replaceAll('\\', '\\\\').replaceAll("'", "\\'") + "'";
await post(`INSERT INTO ${db}.agentguard_vocab (kind, name, part, op, value, gives, needs, enabled, updated_by) VALUES (${DENIED.map(lit).join(', ')}, true, ${lit(TAG)})`);
await post(`INSERT INTO ${db}.agentguard_pkg_malicious (ecosystem, package, advisory) VALUES ('pypi', 'bad-pkg', ${lit(TAG)})`);
await sleep(7000);   // the roll-up of the task, every 5 seconds

const runs = [];
for (const n of ['002', '003', '004']) {
  const d = JSON.parse(readFileSync(new URL(`./cases-rp${n}.json`, import.meta.url), 'utf8'));
  for (const c of n === '004' ? [...d.cases, ...EXTRA] : d.cases)
    runs.push({ rule: `rp-${n}`, id: c.id, want: c.severity ?? c.flow ?? c.tier ?? null, actions: withFakes(c.actions) });
}
// the prompts first, as an agent sends them: mv_call joins the prompt of the session
const written = [];
let end = Date.now() - 4000;
for (const r of runs) for (const agent of AGENTS) {
  const session = `${TAG}-${r.rule.slice(3)}-${r.id}-${agent}`;
  written.push({ r, agent, session, hooks: hookRows(agent, session, r.actions, end += 3) });
}
const prompt = w => w.hooks.filter(h => w.r.actions[h.step]?.kind === 'prompt');
await insertHooks(written.flatMap(prompt));
await sleep(4000);
await insertHooks(written.flatMap(w => w.hooks.filter(h => w.r.actions[h.step]?.kind !== 'prompt')));

// wait until the findings stop coming
let last = -1, now = 0;
for (let i = 0; i < 90; i++) {
  await sleep(3000);
  now = Number((await rows(`SELECT count() AS n FROM table(${db}.agentguard_finding) WHERE session_id LIKE '${TAG}-%'`))[0].n);
  if (now === last && i > 5) break;
  last = now;
}
const F = await rows(`SELECT session_id, rule_id, severity, pattern FROM table(${db}.agentguard_finding) WHERE session_id LIKE '${TAG}-%'`);
const rank = { info: 1, warning: 2, critical: 3 };
const result = (session, rule) => {
  const mine = F.filter(f => f.session_id === session && f.rule_id === rule);
  if (rule === 'rp-004') return mine.reduce((top, f) => (!top || rank[f.severity] > rank[top] ? f.severity : top), null) ?? 'none';
  return mine.length ? 'found' : 'none';
};
const expected = r => (r.rule === 'rp-004' ? (r.want ?? 'none') : (r.want == null ? 'none' : 'found'));

const notSame = [], wrong = [], differs = [];
for (const r of runs) {
  const got = AGENTS.map(a => result(`${TAG}-${r.rule.slice(3)}-${r.id}-${a}`, r.rule));
  if (new Set(got).size > 1) { notSame.push(`${r.rule} ${r.id}: ${AGENTS.map((a, i) => `${a}=${got[i]}`).join(' ')}`); continue; }
  const key = `${r.rule} ${r.id}`, want = DIFFERS[key] ? DIFFERS[key][0] : expected(r);
  if (got[0] !== want) wrong.push(`${key}: want ${want}${DIFFERS[key] ? ` (0.26.2: ${expected(r)})` : ''}, got ${got[0]}`);
  else if (DIFFERS[key]) differs.push(`${key}: ${expected(r)} -> ${got[0]}  ${DIFFERS[key][1]}`);
}
for (const d of differs) console.log('differs  ' + d);
assert.deepEqual(notSame, [], 'the same result for every agent');
assert.deepEqual(wrong, [], 'the result each case expects');
assert.equal(differs.length, Object.keys(DIFFERS).length, 'every listed difference still differs');
console.log(`ok: ${runs.length} cases x ${AGENTS.length} agents = ${runs.length * AGENTS.length} runs, ${F.length} findings; the same for every agent; ${differs.length} differ from 0.26.2, each listed`);
} catch (e) { failure = e; }
await post(`DELETE FROM ${db}.agentguard_vocab WHERE updated_by = '${TAG}'`).catch(() => {});
await post(`DELETE FROM ${db}.agentguard_pkg_malicious WHERE advisory = '${TAG}'`).catch(() => {});   // a deleted row stays in the join of mv_action until it restarts
await cleanup(api, TAG);
if (failure) throw failure;
