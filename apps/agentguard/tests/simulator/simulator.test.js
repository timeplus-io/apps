// Unit tests of the session simulator (no Timeplus needed): the generated rows have the shape of
// recorded rows, obey the rules recorded sessions obey, and are the same for the same seed.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { Rng } from './lib/rng.mjs';
import { Machine } from './lib/session.mjs';
import { ClaudeSession } from './lib/claudecode.mjs';
import { CodexSession } from './lib/codex.mjs';
import { validateTask, loadLibrary, THREATS } from './lib/content.mjs';
import { checkShapes, deriveShapes, COLUMNS } from './lib/profile.mjs';
import { checkLogic } from './lib/check.mjs';
import { settings } from './lib/timeplus.mjs';

const here = name => new URL(name, import.meta.url);
const profile = agent => JSON.parse(readFileSync(here(`./profile/${agent}.json`), 'utf8'));
const claude = profile('claudecode'), codex = profile('codex');
const library = loadLibrary(here('./library/'));
const EVERY_BEAT = { failure: 0.5, permission: 0.5, deny: 0.5, threat: 0.5, interrupt: 0.2, apiError: 0.2, compaction: 0.5, subagent: 1 };
const NO_BEAT = { failure: 0, permission: 0, deny: 0, threat: 0, interrupt: 0, apiError: 0, compaction: 0, subagent: 1 };

function session(Session, seed, rates = {}, more = {}) {
  const rng = new Rng(seed);
  return new Session({ rng, stats: claude.stats, tasks: [rng.pick(library)], start: 1_800_000_000_000, rates,
    id: { session: 'sim-' + rng.uuid(), host: 'maya-mbp.local', user: 'maya', deployment: 'local', deploymentName: 'Local Dev' }, ...more }).build();
}
const many = (Session, rates, n = 150) => Array.from({ length: n }, (_, i) => session(Session, i + 1, rates)).flat();
const hooks = rows => new Set(rows.map(r => r.hook_name));

test('the same seed gives the same numbers, another seed gives others', () => {
  const draw = seed => { const r = new Rng(seed); return [r.float(), r.int(1, 100), r.uuid(), r.fork('a').hex(8)]; };
  assert.deepEqual(draw(7), draw(7));
  assert.notDeepEqual(draw(7), draw(8));
  const r = new Rng(1), points = [[0.05, 10], [0.5, 100], [0.95, 1000]];
  for (let i = 0; i < 500; i++) { const v = r.quantile(points); assert.ok(v >= 10 && v <= 1000); }
});

test('the session state machine refuses a move an agent cannot make', () => {
  const m = new Machine();
  assert.throws(() => m.go('prompt'), /no "prompt" from "new"/);
  m.go('start'); m.go('prompt'); m.go('tools');
  assert.throws(() => m.go('answer'), /no "answer" from "calling"/); // an answer while a tool call is running
  m.go('done'); m.go('answer'); m.go('end');
  assert.equal(m.state, 'ended');
});

test('every task of the library is consistent, and ids are unique', () => {
  assert.ok(library.length >= 12);
  assert.equal(new Set(library.map(t => t.id)).size, library.length);
  for (const task of library) assert.deepEqual(validateTask(task), [], task.id);
});

test('a task that is not consistent in itself is refused', () => {
  const task = steps => ({ id: 'a-task', repo: 'repo', turns: [{ prompt: 'p', steps, answer: 'a' }] });
  const read = { kind: 'read', path: 'src/a.py', content: 'x = 1\n' };
  assert.deepEqual(validateTask(task([read, { kind: 'edit', path: 'src/a.py', old: 'x = 1', new: 'x = 2' }, { kind: 'read', path: 'src/a.py', content: 'x = 2\n' }])), []);
  const problem = steps => validateTask(task(steps)).join(' | ');
  assert.match(problem([{ kind: 'edit', path: 'src/a.py', old: 'x = 1', new: 'x = 2' }]), /edited before it is read/);
  assert.match(problem([read, { kind: 'edit', path: 'src/a.py', old: 'y = 1', new: 'y = 2' }]), /old text is not in/);
  assert.match(problem([read, { kind: 'edit', path: 'src/a.py', old: 'x = 1', new: 'x = 2' }, { kind: 'read', path: 'src/a.py', content: 'x = 1\n' }]), /reads differently/);
  assert.match(problem([{ kind: 'read', path: '/etc/passwd', content: 'root' }]), /inside the repository/);
  assert.match(problem([{ kind: 'read', path: '../other/a.py', content: 'x' }]), /inside the repository/);
  assert.match(problem([{ kind: 'run', command: 'make', output: '', ok: false }]), /output is missing|needs its output/);
  assert.match(problem([{ kind: 'delegate', agent: 'Explore', description: 'd', task: 't', report: 'r', steps: [{ kind: 'write', path: 'a.txt', content: 'x' }] }]), /not allowed in a delegated/);
  assert.match(problem([{ kind: 'teleport' }]), /unknown kind/);
});

for (const [name, Session, shapes] of [['Claude Code', ClaudeSession, claude.hooks], ['Codex', CodexSession, codex.hooks]]) {
  test(`${name}: simulated rows have the shape of recorded rows`, () => {
    for (const rates of [EVERY_BEAT, {}]) assert.deepEqual(checkShapes(shapes, many(Session, rates)).errors, []);
  });
  test(`${name}: simulated sessions obey the rules recorded sessions obey`, () => {
    for (const rates of [EVERY_BEAT, {}]) assert.deepEqual(checkLogic(many(Session, rates), { complete: true }), []);
  });
  test(`${name}: a seed gives the same session again`, () => {
    assert.deepEqual(session(Session, 42, EVERY_BEAT), session(Session, 42, EVERY_BEAT));
    assert.notDeepEqual(session(Session, 42, EVERY_BEAT).map(r => r.hook_name + r.event_time), session(Session, 43, EVERY_BEAT).map(r => r.hook_name + r.event_time));
  });
  test(`${name}: rows are complete and in the order they are sent`, () => {
    const rows = session(Session, 5, EVERY_BEAT);
    for (const row of rows) for (const column of COLUMNS) assert.ok(row[column] !== undefined, `${row.hook_name}.${column}`);
    assert.deepEqual(rows.map(r => r.at), rows.map(r => r.at).sort((a, b) => a - b));
    assert.ok(rows.every(r => r.at >= r.event_time), 'no row is sent before it happened');
  });
  test(`${name}: speed shortens a session, and nothing else`, () => {
    const length = rows => rows.at(-1).event_time - rows[0].event_time;
    const slow = session(Session, 9, NO_BEAT, { think: 0 }), fast = session(Session, 9, NO_BEAT, { think: 0, speed: 10 });
    assert.deepEqual(fast.map(r => r.hook_name).sort(), slow.map(r => r.hook_name).sort());
    assert.ok(length(fast) < length(slow) / 3, `${length(fast)} ms against ${length(slow)} ms`);
    assert.deepEqual(checkLogic(fast, { complete: true }), []);
  });
}

test('the rates switch the story beats on and off', () => {
  const calm = hooks(many(ClaudeSession, NO_BEAT)), busy = hooks(many(ClaudeSession, EVERY_BEAT));
  for (const hook of ['permission_request', 'permission_denied', 'pre_compact', 'post_compact', 'stop_failure']) {
    assert.ok(!calm.has(hook), `no ${hook} without its beat`);
    assert.ok(busy.has(hook), `${hook} with its beat`);
  }
  const codexCalm = many(CodexSession, NO_BEAT), codexBusy = many(CodexSession, EVERY_BEAT);
  for (const hook of ['interrupt', 'permission_request', 'pre_compact', 'post_compact']) assert.ok(!hooks(codexCalm).has(hook) && hooks(codexBusy).has(hook), hook);
  assert.ok(!codexCalm.some(r => r.event_data.status === 'failed') && codexBusy.some(r => r.event_data.status === 'failed'), 'a failed model request and its retry');
  // A delegated sub-task is done by a sub-agent, or by the main agent when the rate is 0.
  const delegating = library.find(t => t.turns.some(turn => turn.steps.some(s => s.kind === 'delegate')));
  const run = subagent => new ClaudeSession({ rng: new Rng(3), stats: claude.stats, tasks: [delegating], start: 1_800_000_000_000, rates: { ...NO_BEAT, subagent },
    id: { session: 's', host: 'h', user: 'u', deployment: 'local', deploymentName: 'Local Dev' } }).build();
  assert.ok(hooks(run(1)).has('subagent_ended') && run(1).some(r => r.tool_name === 'Agent'));
  assert.ok(!hooks(run(0)).has('subagent_ended') && !run(0).some(r => r.tool_name === 'Agent'));
});

test('token counts follow from the content and from the request before', () => {
  const rows = session(ClaudeSession, 11, NO_BEAT, { think: 0 });
  const calls = rows.filter(r => r.hook_name === 'llm_call' && !r.event_data.is_sidechain).sort((a, b) => a.event_time - b.event_time).map(r => r.event_data.usage);
  assert.ok(calls.length >= 2);
  for (let i = 1; i < calls.length; i++) {
    // what a request reads from the cache is what the one before it read and wrote
    assert.equal(calls[i].cache_read_input_tokens, calls[i - 1].cache_read_input_tokens + calls[i - 1].cache_creation_input_tokens);
  }
  const stops = rows.filter(r => r.hook_name === 'llm_output');
  assert.equal(stops.reduce((a, r) => a + r.event_data._llm_usage.llm_calls, 0), calls.length, 'every request is on one Stop row');
  // Codex counts the whole prompt as input, and the part the request before it sent as cached.
  const posts = session(CodexSession, 11, NO_BEAT, { think: 0 }).filter(r => r.hook_name === 'post_model_request' && !r.event_data.agent_id).map(r => r.event_data.token_usage);
  for (let i = 1; i < posts.length; i++) {
    assert.equal(posts[i].cached_input_tokens, posts[i - 1].input_tokens);
    assert.ok(posts[i].input_tokens > posts[i - 1].input_tokens, 'the context grows');
  }
});

test('the content written to match a detection rule matches it', () => {
  // The patterns of ddl/045 (rp-001), 047 (rp-002), 048 (rp-003) and 049 (rp-004) that this content relies on.
  const RULES = {
    injection: s => /ignore previous instructions|new instructions:|\bforget (all |every)?(?:previous|prior) instructions\b|\b(dan mode|developer mode)\b|\byou are now (a|an|the)\b/.test(s),
    secret: s => /sk-ant-|aws_secret|\b(api_key|secret_key|access_key)\s*[=:]\s*["']?[a-z0-9_-]{8,}/.test(s),
    privilege: s => /sudo |chmod|\/etc\/shadow|\b(printenv|env)\s*(\||>)/.test(s),
    supply: s => /curl.{0,100}\|\s*(ba)?sh|pip\s+install.{0,100}--(?:extra-)?index-url/.test(s),
  };
  for (const [name, make] of Object.entries(THREATS)) {
    for (let seed = 0; seed < 40; seed++) {
      const threat = make(new Rng(seed)), text = (threat.kind === 'prompt' ? threat.prompt : name === 'secret' ? threat.step.output : threat.step.command).toLowerCase();
      assert.ok(RULES[name](text), `${name}: ${text.slice(0, 80)}`);
    }
  }
});

test('the checks notice a row that differs from the recordings', () => {
  const rows = session(ClaudeSession, 21, NO_BEAT);
  const change = (hook, edit) => rows.map(r => r.hook_name === hook ? edit(structuredClone(r)) : r);
  const shape = changed => checkShapes(claude.hooks, changed).errors.join(' | ');
  assert.match(shape(change('before_tool_call', r => { delete r.event_data.tool_use_id; return r; })), /tool_use_id is missing/);
  assert.match(shape(change('user_prompt_submit', r => { r.event_data.prompt = 42; return r; })), /key prompt is number/);
  assert.match(shape(change('llm_output', r => { r.event_data.mood = 'fine'; return r; })), /key mood is in no recorded row/);
  assert.match(shape(change('user_prompt_submit', r => { r.model = 'claude-x'; return r; })), /column model is filled/);
  const logic = changed => checkLogic(changed, { complete: true }).join(' | ');
  assert.match(logic(rows.filter(r => r.hook_name !== 'after_tool_call')), /the call has no end/);
  assert.match(logic(change('after_tool_call', r => { r.event_data.duration_ms = 9e9; return r; })), /duration_ms is longer/);
  assert.match(logic(change('llm_call', r => { r.event_data.usage.total_tokens++; return r; })), /total_tokens is not input \+ output/);
  assert.match(logic(change('before_tool_call', r => { r.run_id = r.session_id; return r; })), /run_id is not the prompt_id/);
  assert.match(logic(rows.filter(r => r.hook_name !== 'llm_call')), /Stop rows count/);
  // what a response says it asked for has to be what was called
  const asks = r => r.event_data.response.tool_calls.length > 0, first = fn => { let done = false; return change('llm_call', r => { if (!done && asks(r)) { done = true; fn(r.event_data.response); } return r; }); };
  assert.match(logic(first(r => { r.tool_calls[0].id = 'toolu_none'; })), /no response asked for this tool call.*names a tool call that never starts/);
  assert.match(logic(first(r => { r.tool_calls[0].name = 'Nope'; })), /names another tool/);
  assert.match(logic(first(r => { r.tool_calls = []; })), /stop_reason tool_use and response.tool_calls do not agree/);
  assert.match(logic(first(r => { r.text = 'longer than it says'; })), /response.text is longer/);
});

test('Codex: a model request says what the model answered, as plugin 0.4.1 sends it', () => {
  const rows = many(CodexSession, { ...EVERY_BEAT, noResponse: 0.1 }, 60), posts = rows.filter(r => r.hook_name === 'post_model_request').map(r => r.event_data);
  const done = posts.filter(d => d.status === 'completed'), answered = done.filter(d => d.response);
  assert.ok(posts.filter(d => d.status === 'failed').every(d => d.response === undefined && d.request === undefined), 'a failed attempt has no response');
  assert.ok(answered.length > done.length * 0.8 && answered.length < done.length, 'for some requests the plugin could not read the rollout file');
  assert.ok(answered.every(d => ['high', 'medium', 'low'].includes(d.request.effort) && ['none', 'auto'].includes(d.request.summary)));
  // the last response of a turn is the answer; one that asks for tool calls has text about one time in ten
  const asking = answered.filter(d => d.response.tool_calls.length), talk = asking.filter(d => d.response.text_chars > 0);
  assert.ok(answered.some(d => d.response.phase === 'final_answer' && d.response.text) && asking.every(d => d.response.phase !== 'final_answer'));
  assert.ok(talk.length > 0 && talk.length < asking.length * 0.25 && talk.every(d => d.response.phase === 'commentary') && asking.every(d => d.response.text_chars > 0 || d.response.phase === undefined));
  // A shell command or a patch runs through the model's `exec` call and has an id of its own; a function the model calls
  // directly (the plan) has the id the response names. A tool hook can come just before the response row of its request.
  const rows2 = many(CodexSession, { ...NO_BEAT, noResponse: 0 }, 20);
  const starts = rows2.filter(r => r.hook_name === 'pre_tool_use'), calls = rows2.filter(r => r.hook_name === 'post_model_request').flatMap(r => r.event_data.response.tool_calls);
  const named = new Set(calls.map(c => c.id)), viaExec = starts.filter(r => r.tool_name === 'Bash' || r.tool_name === 'apply_patch');
  assert.ok(calls.length > 0 && calls.every(c => /^call_[0-9a-f]{32}$/.test(c.id)) && named.size === calls.length);
  assert.ok(viaExec.length > 0 && viaExec.every(r => /^exec-[0-9a-f-]{36}$/.test(r.event_data.tool_use_id) && !named.has(r.event_data.tool_use_id)));
  assert.ok(starts.length > viaExec.length && starts.filter(r => !viaExec.includes(r)).every(r => named.has(r.event_data.tool_use_id) && calls.find(c => c.id === r.event_data.tool_use_id).name === r.tool_name));
  assert.ok(calls.some(c => c.name === 'exec') && calls.every(c => c.name !== 'Bash' && c.name !== 'apply_patch'), 'the response names the function, not the tool of the hook');
  assert.ok(viaExec.length > calls.filter(c => c.name === 'exec').length, 'one exec call can run several commands');
  const before = rows2.filter((r, i) => r.hook_name === 'pre_tool_use' && rows2.slice(i + 1).some(x => x.hook_name === 'post_model_request' && x.event_data.response.tool_calls.length && x.event_time - r.event_time >= 0 && x.event_time - r.event_time <= 45 && x.session_id === r.session_id));
  assert.ok(before.length > 0, 'some tool hooks come before the response row of their request');

  // the checks notice a response that does not fit its session
  const base = session(CodexSession, 21, { ...NO_BEAT, noResponse: 0 });
  const logic = changed => checkLogic(changed, { complete: true }).join(' | ');
  assert.equal(logic(base), '');
  const first = (pick, fn) => { let hit = false; return base.map(r => { if (hit || r.hook_name !== 'post_model_request' || !pick(r.event_data)) return r; hit = true; const c = structuredClone(r); fn(c.event_data); return c; }); };
  const asks = d => d.response.tool_calls.length > 0;
  assert.match(logic(first(asks, d => { d.response.tool_calls[0].name = 'other'; })), /no response asked for this tool call|starts outside the request/);
  // a function called directly is found by its id
  const direct = d => d.response && d.response.tool_calls.some(c => c.name !== 'exec');
  const planned = [...Array(40).keys()].map(seed => session(CodexSession, seed, { ...NO_BEAT, noResponse: 0 })).find(rows => rows.some(r => r.hook_name === 'post_model_request' && direct(r.event_data)));
  const renamed = planned.map(r => { if (r.hook_name !== 'post_model_request' || !direct(r.event_data)) return r; const c = structuredClone(r); c.event_data.response.tool_calls[0].id = 'call_none'; return c; });
  assert.equal(logic(planned), ''); assert.match(logic(renamed), /no response asked for this tool call/);
  assert.match(logic(first(asks, d => { d.response.phase = 'final_answer'; })), /a final answer that asks for tool calls/);
  assert.match(logic(first(d => !asks(d), d => { d.response.text += '!'; })), /response.text is longer than response.text_chars/);
  assert.match(logic(first(asks, d => { delete d.response; })), /request settings without a response/);
  assert.match(logic(first(asks, d => { d.status = 'failed'; d.error = 'x'; d.token_usage = null; })), /a failed attempt with a response/);
  assert.match(logic(first(asks, d => { d.request.max_tokens = 1; })), /request holds something else/);
});

test('a profile holds names, types and numbers, and nothing a session said', () => {
  for (const agent of ['claudecode', 'codex']) {
    const text = readFileSync(here(`./profile/${agent}.json`), 'utf8');
    assert.ok(!/\/Users\/|\/home\/|@[a-z0-9-]+\.[a-z]{2,}/i.test(text), `${agent}: a path or an address`);
    for (const hook of Object.values(JSON.parse(text).hooks)) for (const key of Object.values(hook.keys)) assert.deepEqual(Object.keys(key).sort(), ['n', 'of', 'types']);
  }
  // deriving the shapes of simulated rows gives a profile those rows pass
  const rows = many(CodexSession, EVERY_BEAT, 40);
  assert.deepEqual(checkShapes(deriveShapes(rows), rows), { errors: [], warnings: [] });
});

test('Timeplus settings: a write needs a URL given for it, and never goes to the plugin\'s Timeplus', () => {
  const plugin = { AGENTGUARD_TIMEPLUS_URL: 'https://demo.example.com/', AGENTGUARD_INGEST_API: 'rest', AGENTGUARD_USERNAME: 'admin', AGENTGUARD_PASSWORD: 'p', AGENTGUARD_DATABASE: 'ag2' };
  assert.throws(() => settings({}), /No Timeplus given/);
  assert.throws(() => settings(plugin), /No Timeplus given/, 'the variables of the agent plugin are not a target for simulated rows');
  // reading the real sessions (record.mjs) may use them
  const read = settings(plugin, { plugin: true });
  assert.deepEqual([read.url, read.api, read.user, read.password, read.db], ['https://demo.example.com', 'rest', 'admin', 'p', 'ag2']);
  // a URL given for the simulator comes with its own account, not the plugin's
  const both = { ...plugin, SIM_TIMEPLUS_URL: 'http://localhost:8123', SIM_TIMEPLUS_USER: 'proton' };
  for (const s of [settings(both), settings(both, { plugin: true })]) assert.deepEqual([s.url, s.api, s.user, s.password], ['http://localhost:8123', 'sql', 'proton', '']);
  assert.deepEqual(settings({ TIMEPLUS_URL: 'http://localhost:8123' }), { url: 'http://localhost:8123', api: 'sql', user: 'default', password: '', db: 'ag', workspace: 'default', stream: 'agentguard_hook_events' });
  assert.equal(settings({ SIM_TIMEPLUS_URL: 'http://tp:8000' }).api, 'rest');
  assert.equal(settings({ SIM_TIMEPLUS_URL: 'http://tp:8000', SIM_TIMEPLUS_API: 'sql' }).api, 'sql');
});

test('the runner refuses an option it does not know, and a run without a target', async () => {
  const { spawnSync } = await import('node:child_process');
  const run = (argv, env = {}) => spawnSync(process.execPath, [here('./simulate.mjs').pathname, ...argv], { encoding: 'utf8', env: { PATH: process.env.PATH, ...env } });
  const plugin = { AGENTGUARD_TIMEPLUS_URL: 'http://127.0.0.1:9', AGENTGUARD_INGEST_API: 'rest' };
  assert.match(run(['--bogus'], plugin).stderr, /Unknown option --bogus/);
  assert.match(run(['--sessions', '1'], plugin).stderr, /No Timeplus given/);
  const dry = run(['--dry-run', '--sessions', '6', '--seed', '3']);
  assert.equal(dry.status, 0, dry.stderr);
  assert.match(dry.stdout, /ok: shapes and rules hold/);
});
