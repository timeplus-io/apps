#!/usr/bin/env node
// Adds tasks to the content library. The shape of a task (its turns and the kind of each step)
// is drawn here by rule; a model writes the content of that shape: the prompt, the files, the
// commands and their output, the answer. What comes back is checked with validateTask and against
// the shape that was asked for, and is sent back with its problems when it fails.
//
//   node build-library.mjs --count 5                    (Claude Code writes them: claude -p)
//   node build-library.mjs --count 5 --with codex       (Codex: codex exec)
//   node build-library.mjs --count 5 --with endpoint    (any OpenAI-compatible endpoint:
//        SIM_LLM_URL, e.g. http://localhost:11434/v1; SIM_LLM_MODEL; SIM_LLM_KEY)
//   --seed S    the shapes drawn       --out FILE   default library/generated.json
//   --print     show the shapes and the first request, and call no model
//
// The agent is run without tools and without the AgentGuard hooks, so a run of this script is
// not itself reported as a session.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Rng } from './lib/rng.mjs';
import { validateTask, loadLibrary, STEP_KINDS } from './lib/content.mjs';

const args = Object.fromEntries(process.argv.slice(2).join(' ').split('--').filter(Boolean).map(a => { const [k, ...v] = a.trim().split(/\s+/); return [k, v.join(' ') || true]; }));
const rng = new Rng(args.seed ?? Date.now());
const backend = args.with || 'claude';
const here = name => new URL(name, import.meta.url);
const outFile = args.out ? new URL(args.out, `file://${process.cwd()}/`) : here('./library/generated.json');

// ---- the shape of a task, by rule ----
const PROJECTS = [
  ['a Python web API with pytest', 'python'], ['a TypeScript React front end with vitest', 'typescript'], ['a Go HTTP service', 'go'],
  ['a Rust command-line tool', 'rust'], ['a Java Spring Boot service with Maven', 'java'], ['a Node.js Express back end', 'javascript'],
  ['a Terraform repository for AWS', 'terraform'], ['a dbt project on a SQL warehouse', 'sql'], ['a Kubernetes Helm chart repository', 'yaml'],
  ['a Ruby on Rails application', 'ruby'], ['a Python data pipeline with pandas', 'python'], ['a C# ASP.NET Core service', 'csharp'],
  ['a Kotlin Android app', 'kotlin'], ['a documentation site in Markdown', 'markdown'], ['a Bash and Make based build system', 'shell'],
];
const SHAPES = {
  // what the user asks for -> how a turn goes, as step kinds; "?" marks a step that is there half of the time
  'fix a bug that a test or an error message shows': ['run:fail?', 'search?', 'read', 'read?', 'edit', 'run:ok'],
  'add a small feature': ['plan?', 'read', 'read?', 'fetch?', 'edit', 'edit?', 'write?', 'run:fail?', 'edit?', 'run:ok'],
  'explain how part of the code works, changing nothing': ['search', 'read', 'read?'],
  'fix what a linter, type checker or CI step reports': ['run:fail', 'read', 'edit', 'run:ok'],
  'investigate something slow or flaky and fix it': ['run:ok', 'read', 'search?', 'edit', 'run:ok'],
  'change configuration or infrastructure': ['search?', 'read', 'edit', 'run:ok'],
  'add or improve tests': ['read', 'read?', 'write', 'run:fail?', 'edit?', 'run:ok'],
  'update a dependency or an API that changed': ['run:fail?', 'fetch', 'read', 'edit', 'run:ok'],
};
const FOLLOW_UPS = [['read?', 'write', 'run:ok'], ['read', 'edit', 'run:ok'], ['edit', 'run:ok'], ['search', 'read']];
const SUB_AGENTS = ['Explore', 'general-purpose'];

function drawSteps(pattern, written) {
  const steps = [];
  for (const item of pattern) {
    if (item.endsWith('?') && rng.chance(0.5)) continue;
    const [kind, flag] = item.replace('?', '').split(':');
    // An edit needs a file the session has seen: without one it becomes a read followed by the edit.
    if (kind === 'edit' && !written.seen) steps.push({ kind: 'read' });
    if (kind === 'read' || kind === 'write') written.seen = true;
    steps.push(kind === 'run' ? { kind, ok: flag !== 'fail' } : { kind });
  }
  // The second attempt of a failed command only makes sense after a change.
  return steps.filter((step, i) => !(step.kind === 'edit' && steps[i - 1]?.kind === 'run' && steps[i - 1].ok));
}
function drawShape() {
  const [project, language] = rng.pick(PROJECTS), intent = rng.pick(Object.keys(SHAPES)), written = { seen: false };
  const first = drawSteps(SHAPES[intent], written);
  // Sometimes the agent hands a search to a sub-agent before it changes anything.
  if (rng.chance(0.2)) {
    const at = Math.max(0, first.findIndex(s => s.kind === 'edit' || s.kind === 'write'));
    first.splice(at, 0, { kind: 'delegate', agent: rng.pick(SUB_AGENTS), steps: rng.chance(0.5) ? [{ kind: 'search' }, { kind: 'read' }] : [{ kind: 'search' }] });
  }
  const turns = [{ steps: first }];
  const followUps = intent.startsWith('explain') ? rng.int(0, 1) : rng.weighted({ 0: 5, 1: 3, 2: 1 });
  for (let i = 0; i < followUps; i++) turns.push({ steps: drawSteps(rng.pick(FOLLOW_UPS), written) });
  return { project, language, intent, turns };
}

// ---- the request to the model ----
const FIELDS = Object.fromEntries(Object.entries(STEP_KINDS).map(([kind, def]) => [kind, def.fields]));
function request(shape, taken, problems, previous) {
  const skeleton = { id: '<lower-case-words-with-dashes>', repo: '<directory name of the repository>', turns: shape.turns.map(turn => ({
    prompt: '<what the user types>', steps: turn.steps.map(step => step.kind === 'delegate' ? { kind: 'delegate', agent: step.agent, description: '<3 to 6 words>', task: '<what the sub-agent is asked>', steps: step.steps, report: '<what it reports back>' } : step),
    answer: '<the final reply of the agent>' })) };
  return `You write test data for a monitoring tool: the record of one session of an AI coding agent working in a software repository. It has to read like a real session.

The repository is ${shape.project}. The user wants to ${shape.intent}.

Fill in this JSON. Keep every turn and every step exactly as given, in the same order with the same "kind"; add the fields of each step.

${JSON.stringify(skeleton, null, 1)}

Fields per step kind:
- search: "pattern" (a regular expression the agent greps for), optional "path", "output" (the grep output, lines of path:line:text)
- read: "path", "content" (the whole file, 5 to 40 lines of real ${shape.language} or config)
- run: "command", "description" (a few words), "output" (what the terminal shows), "ok" as given. For "ok": false the output shows the failure.
- edit: "path", "old", "new". "old" must be copied character for character from the "content" of an earlier read or write of the same path, and be long enough to be unique.
- write: "path", "content" (a new file; the path must not have been read before)
- fetch: "url" (https, a real documentation site), "question", "result" (two to four sentences that answer it)
- plan: "items" (2 to 5 short lines)
- delegate: "agent" as given, "description", "task", "steps" (as above), "report"

Rules:
- Paths are relative to the repository root, without spaces.
- The session is consistent: a file is read before it is edited, a later read of the same file shows the edits, the test that fails first passes after the fix, and the answer names the files that changed.
- A prompt is one to three sentences in the voice of a developer. An answer says what was found and done, in two to six sentences, with file names in backticks.
- No real company names, people, secrets or credentials.
- "id" must not be one of: ${taken.join(', ') || '(none yet)'}.

Reply with the JSON object only, no code fence and no other text.${problems ? `

Your previous reply had these problems. Send the whole corrected JSON again.
${problems.map(p => '- ' + p).join('\n')}

Previous reply:
${previous}` : ''}`;
}

// ---- the three ways to ask ----
// The agent's AgentGuard plugin is pointed at nothing, so the run is not reported as a session.
const quiet = { ...process.env, AGENTGUARD_TIMEPLUS_URL: 'http://127.0.0.1:9', OTEL_EXPORTER_OTLP_ENDPOINT: 'http://127.0.0.1:9', AGENTGUARD_HOLDS_ENABLED: 'false' };
function shell(command, argv, input) {
  const result = spawnSync(command, argv, { input, encoding: 'utf8', env: quiet, cwd: mkdtempSync(join(tmpdir(), 'sim-library-')), maxBuffer: 32 * 1024 * 1024, timeout: 600_000 });
  if (result.error) throw new Error(`${command}: ${result.error.message}`);
  if (result.status !== 0) throw new Error(`${command} ended with ${result.status}: ${(result.stderr || result.stdout).trim().slice(0, 400)}`);
  return result.stdout;
}
const ASK = {
  claude: prompt => JSON.parse(shell('claude', ['-p', '--output-format', 'json', '--tools', '', '--no-session-persistence', '--settings', '{"disableAllHooks":true}', ...(args.model ? ['--model', args.model] : [])], prompt)).result,
  codex: prompt => {
    const out = join(mkdtempSync(join(tmpdir(), 'sim-library-')), 'reply.txt');
    shell('codex', ['exec', '--skip-git-repo-check', '--ephemeral', '--sandbox', 'read-only', '--output-last-message', out, ...(args.model ? ['--model', args.model] : []), '-'], prompt);
    return readFileSync(out, 'utf8');
  },
  endpoint: async prompt => {
    const base = (process.env.SIM_LLM_URL || 'http://localhost:11434/v1').replace(/\/$/, '');
    const res = await fetch(`${base}/chat/completions`, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${process.env.SIM_LLM_KEY || 'none'}` },
      body: JSON.stringify({ model: args.model || process.env.SIM_LLM_MODEL, messages: [{ role: 'user', content: prompt }], temperature: 0.8 }) });
    if (!res.ok) throw new Error(`endpoint: HTTP ${res.status} ${(await res.text()).slice(0, 300)}`);
    return (await res.json()).choices[0].message.content;
  },
};
if (!ASK[backend]) throw new Error(`--with must be one of ${Object.keys(ASK).join(', ')}`);

/** The JSON object in a reply, with or without a code fence around it. */
function parse(reply) {
  const text = String(reply), from = text.indexOf('{'), to = text.lastIndexOf('}');
  if (from < 0 || to < from) throw new Error('no JSON object in the reply');
  return JSON.parse(text.slice(from, to + 1));
}
/** The reply must have the turns and step kinds that were asked for: the shape is not the model's to change. */
function sameShape(task, shape) {
  const kinds = steps => (steps || []).map(s => s.kind === 'delegate' ? `delegate(${(s.steps || []).map(x => x.kind).join(',')})` : s.kind === 'run' ? `run:${s.ok ? 'ok' : 'fail'}` : s.kind).join(' ');
  const problems = [];
  if ((task.turns || []).length !== shape.turns.length) return [`${shape.turns.length} turns were asked for`];
  shape.turns.forEach((turn, i) => { if (kinds(task.turns[i].steps) !== kinds(turn.steps)) problems.push(`turn ${i + 1}: the steps must be exactly: ${kinds(turn.steps)}`); });
  return problems;
}

// ---- main ----
const count = Number(args.count || 3);
const existing = existsSync(outFile) ? JSON.parse(readFileSync(outFile, 'utf8')) : [];
const taken = [...loadLibrary(here('./library/')).map(t => t.id), ...existing.map(t => t.id)];
let added = 0;
for (let i = 0; i < count; i++) {
  const shape = drawShape();
  const label = `${shape.project}: ${shape.intent} (${shape.turns.map(t => t.steps.length).join('+')} steps)`;
  if (args.print) { console.log(label); if (i === 0) console.log('\n' + request(shape, taken) + '\n'); continue; }
  let problems = null, previous = '', task = null;
  for (let attempt = 1; attempt <= 3 && !task; attempt++) {
    try {
      previous = await ASK[backend](request(shape, taken, problems, previous));
      const candidate = parse(previous);
      problems = [...sameShape(candidate, shape), ...validateTask(candidate)];
      if (taken.includes(candidate.id)) problems.push(`id ${candidate.id} is taken`);
      if (!problems.length) task = candidate;
    } catch (error) { problems = [error.message]; }
    if (!task) console.error(`  attempt ${attempt} failed: ${problems.slice(0, 3).join('; ')}`);
  }
  if (!task) { console.error(`skipped: ${label}`); continue; }
  existing.push(task); taken.push(task.id); added++;
  writeFileSync(outFile, JSON.stringify(existing, null, 1) + '\n'); // after every task, so a stopped run keeps what it has
  console.log(`added ${task.id} (${task.repo}): ${label}`);
}
if (!args.print) console.log(`${added} of ${count} tasks added to ${outFile.pathname}`);
