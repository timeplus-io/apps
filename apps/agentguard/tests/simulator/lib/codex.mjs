// A simulated Codex session, as the AgentGuard Codex plugin (0.4.1) reports one on its hook-event
// path (AGENTGUARD_CODEX_EXPORT=hooks).
//
// What is copied from the plugin:
// - one row per Codex hook, `event_data` is the hook payload plus `"agentguard.export": "hooks"`;
// - `run_id` is the `turn_id`, or the session id on the hooks outside a turn;
// - every payload names the model, so `provider` and `model` are filled on every row;
// - a closing hook carries `agentguard.duration_ms`, the time since its opening hook;
// - a model request is two hooks (PreModelRequest, PostModelRequest), each at its own time, and a
//   retry is a new pair with the same `request_id` and the next `attempt_number`;
// - Codex counts cached tokens inside its input tokens;
// - a completed model request says what the model answered (`response`: the text cut to 4,000
//   characters, the tool calls it asked for, the phase) and the reasoning settings of the turn
//   (`request`). The plugin reads both from the Codex rollout file and sends the row without them
//   when it cannot read the file. A failed attempt never has them.
//
// What is copied from five real sessions (Codex CLI 0.172.0, plugin 0.4.1, 2026-11-30):
// - the model runs shell commands and patches through one function, `exec`, with a script. The
//   response names that one call (`call_` and 32 hex digits), and each command the script runs is a
//   tool call with a `tool_use_id` of its own (`exec-` and a uuid). One `exec` call can run several;
// - a function the model calls directly has the id of the response as its `tool_use_id`;
// - Codex starts the tool calls of a response at about the time it reports the request as
//   completed, so `pre_tool_use` comes from 45 ms before `post_model_request` to 120 ms after it.
//
// The payload shapes are those of the plugin's fixture (tests/codex-hooks/hook-rows.json) and the
// timings are those of the Claude Code recordings. `make record AGENT=codex` replaces both once
// real sessions are stored. See the README for what a real session has and this one does not.
// How often a response has text, and the reasoning settings, are those of 2,195 model requests in
// 26 Codex rollout files (Codex 0.163 to 0.172): a response that asks for a tool call has text
// (phase `commentary`) about one time in ten and no phase otherwise, and the last response of a
// turn is the answer (phase `final_answer`).
import { SessionBuilder, tokens } from './session.mjs';

const WINDOW = 272_000, COMPACT_AT = 0.9;
const RESPONSE_CHARS = 4000; // AGENTGUARD_LLM_CONTENT_CHARS, the plugin's default
/** What the model may say before a tool call. */
function lead(step) {
  switch (step.kind) {
    case 'search': return `Searching for ${step.pattern}.`;
    case 'read': return `Reading ${step.path}.`;
    case 'run': return (step.description || 'Running the command').replace(/\.?$/, '.');
    case 'fetch': return `Fetching ${step.url}.`;
    case 'write': case 'edit': return `Updating ${step.path}.`;
    case 'plan': return 'Writing down the plan.';
    default: return 'Handing this part to a sub-agent.';
  }
}

export class CodexSession extends SessionBuilder {
  constructor(o) {
    super(o);
    this.agentType = 'codex';
    const { rng } = this;
    this.model = o.model || rng.weighted({ 'gpt-5-codex': 6, 'gpt-5.2-codex': 3, 'gpt-5': 1 });
    this.home = `/home/${this.id.user}`;
    // The compaction beat: a session a few thousand tokens short of the point where Codex compacts.
    this.context = rng.chance(this.rates.compaction) ? rng.int(WINDOW * COMPACT_AT - 3500, WINDOW * COMPACT_AT - 300) : rng.int(9000, 18_000);
    this.cachedPrefix = 0;
    this.requests = 0;
    // The reasoning settings of a session, as its `turn_context` lines have them.
    this.settings = { effort: rng.weighted({ high: 16, low: 3, medium: 1 }), summary: rng.weighted({ none: 9, auto: 1 }) };
  }

  payload(hook, rest = {}, { turn = true, sub = this.sub } = {}) {
    return { session_id: this.id.session, transcript_path: null, cwd: this.cwd, model: this.model, ...(turn ? { turn_id: this.turnId } : {}),
      ...(sub ? { agent_id: sub.id, agent_type: sub.type } : {}), ...rest.before, hook_event_name: hook, ...rest.after, 'agentguard.export': 'hooks',
      ...(rest.duration !== undefined ? { 'agentguard.duration_ms': Math.max(0, Math.round(rest.duration)) } : {}) };
  }
  emit(name, hook, time, rest = {}, o = {}) {
    return this.row(name, time, this.payload(hook, rest, o), { run: o.turn === false ? this.id.session : this.turnId, tool: o.tool, model: this.model, provider: 'openai' });
  }

  // ---- session ----
  open() {
    this.t = this.start;
    this.machine.go('start');
    this.cwd = `${this.home}/src/${this.tasks[0].repo}`;
    this.emit('session_start', 'SessionStart', this.t, { after: { source: 'startup' } }, { turn: false });
    this.t += this.between(2000, 20000);
  }
  enter(task) {
    const cwd = `${this.home}/src/${task.repo}`;
    if (cwd !== this.cwd) { this.cwd = cwd; this.files.clear(); }
  }
  close() {
    this.machine.go('end');
    const at = this.t + this.between(1000, 20000);
    this.emit('session_end', 'SessionEnd', at, { after: { reason: 'other' }, duration: at - this.start }, { turn: false });
  }

  // ---- one turn ----
  turn(turn, steps) {
    const { rng } = this;
    this.turnId = rng.uuid();
    this.sub = null;
    this.machine.go('prompt');
    this.emit('user_prompt_submit', 'UserPromptSubmit', this.t, { after: { prompt: turn.prompt } });
    this.context += tokens(turn.prompt);
    let cursor = this.t + this.between(150, 600);

    for (const batch of this.batches(steps)) {
      if (this.context > WINDOW * COMPACT_AT) cursor = this.compact(cursor);
      const asked = batch.map(step => this.call(step));
      const response = this.request(cursor, asked.map(c => JSON.stringify(c.input)).join(''), { asked });
      cursor = response + this.toolLag(asked[0]);
      this.machine.go('tools');
      for (let i = 0; i < batch.length; i++) {
        if (i) this.machine.go('next');
        cursor = batch[i].kind === 'delegate' ? this.delegate(batch[i], cursor) : this.tool(asked[i], cursor);
        cursor += this.between(40, 260);
      }
      cursor = Math.max(cursor, response + 1);
      if (rng.chance(this.rates.interrupt / Math.max(1, steps.length))) return this.interrupt(cursor);
      this.machine.go('done');
      cursor += this.ms(this.stats.gapsMs.toolToRequest, 3000);
    }
    const response = this.request(cursor, turn.answer);
    const stop = response + this.ms(this.stats.gapsMs.stopAfterResponse, 2500);
    this.machine.go('answer');
    this.emit('stop', 'Stop', stop, { after: { stop_hook_active: false, last_assistant_message: turn.answer } });
    this.t = stop + this.idleMs();
  }
  /**
   * The time from `post_model_request` to the first tool hook of its response. The two run at about
   * the same time, in no fixed order. A call that waits for permission starts after the response.
   */
  toolLag(call) { return call.step.ask || call.step.kind === 'delegate' ? this.between(20, 120) : this.rng.int(-45, 120); }

  /** The user stops the agent: Codex fires Interrupt and no Stop. */
  interrupt(at) {
    this.machine.go('interrupt');
    const time = at + this.between(300, 3000);
    this.emit('interrupt', 'Interrupt', time);
    this.t = time + this.idleMs();
  }

  /**
   * One model request: PreModelRequest, then PostModelRequest; with the apiError beat a failed attempt first.
   * `written` is what the model wrote: the answer, or the inputs of the tool calls in `o.asked`.
   * Returns the time of the response.
   */
  request(start, written, o = {}) {
    const { rng } = this;
    const state = o.sub || this;
    const id = 'req_' + rng.hex(24), ids = { request_id: id, kind: 'sampling' };
    let attempt = 1, at = start;
    if (!o.sub && rng.chance(this.rates.apiError)) {
      // A dropped stream: the attempt ends as failed without usage, and Codex sends the request again.
      const failed = at + this.between(800, 9000);
      this.machine.go('retry');
      this.emit('pre_model_request', 'PreModelRequest', at, { before: { ...ids, attempt_number: attempt } });
      this.emit('post_model_request', 'PostModelRequest', failed, { before: { ...ids, attempt_number: attempt }, after: { status: 'failed', error: 'stream disconnected before completion', token_usage: null }, duration: failed - at });
      at = failed + this.between(400, 2500);
      attempt++;
    }
    const output = tokens(written) + rng.int(20, 260), reasoning = Math.round(output * rng.float() * 0.6);
    const end = at + this.llmMs(output + reasoning);
    const input = Math.round(state.context), cached = Math.min(input, Math.round(state.cachedPrefix));
    this.emit('pre_model_request', 'PreModelRequest', at, { before: { ...ids, attempt_number: attempt } });
    this.emit('post_model_request', 'PostModelRequest', end, { before: { ...ids, attempt_number: attempt }, duration: end - at, after: { status: 'completed', error: null,
      token_usage: { input_tokens: input, cached_input_tokens: cached, output_tokens: output + reasoning, reasoning_output_tokens: reasoning, total_tokens: input + output + reasoning },
      ...this.answered(written, o.asked) } });
    state.cachedPrefix = input;
    state.context += output;
    this.requests++;
    return end;
  }

  /**
   * `response` and `request` of a completed model request, as the plugin reads them from the rollout
   * file; nothing when it could not read the file (the `noResponse` rate).
   * A sub-agent is not a tool call here, so a response that only starts one asks for nothing.
   */
  answered(written, asked) {
    const { rng } = this;
    // The ids are made here: the response names a tool call before the call starts.
    // Everything run through the shell is one `exec` call in the response; each command gets an id of its own.
    const calls = [], asks = (asked || []).filter(c => c.name);
    if (asks.some(c => c.exec)) calls.push({ id: 'call_' + rng.hex(32), name: 'exec' });
    for (const c of asks) {
      if (c.exec) c.id = 'exec-' + rng.uuid();
      else calls.push({ id: c.id = 'call_' + rng.hex(32), name: c.name });
    }
    const says = asked ? (rng.chance(0.1) ? lead(asked[0].step) : '') : written;
    const missing = rng.chance(this.rates.noResponse ?? 0);
    if (missing) return {};
    return { response: { text: says.slice(0, RESPONSE_CHARS), text_chars: says.length, tool_calls: calls, ...(asked ? (says ? { phase: 'commentary' } : {}) : { phase: 'final_answer' }) },
      request: { ...this.settings } };
  }

  // ---- tool calls ----
  /**
   * How Codex carries out a step. It works through the shell, edits with apply_patch and notes a plan with update_plan.
   * `exec` marks what the model runs through its `exec` function (commands and patches); the plan is a function it calls directly.
   */
  call(step) {
    const shell = command => ({ name: 'Bash', exec: true, input: { command } });
    const out = (output, code = 0) => ({ exit_code: code, output });
    switch (step.kind) {
      case 'search': return { ...shell(`rg -n ${JSON.stringify(step.pattern)} ${step.path || '.'}`), response: out(step.output), text: step.output, step };
      case 'read': return { ...shell(`cat ${step.path}`), response: out(step.content), text: step.content, step };
      case 'run': return { ...shell(step.command), response: out(step.output, step.ok ? 0 : step.exit || 1), text: step.output, step, description: step.description };
      case 'fetch': return { ...shell(`curl -sL ${step.url}`), response: out(step.result), text: step.result, step };
      case 'write': return { name: 'apply_patch', exec: true, input: { command: `*** Begin Patch\n*** Add File: ${step.path}\n${step.content.split('\n').map(l => '+' + l).join('\n')}\n*** End Patch` },
        response: `Success. Updated the following files:\nA ${step.path}`, text: step.path, step };
      case 'edit': return { name: 'apply_patch', exec: true, input: { command: `*** Begin Patch\n*** Update File: ${step.path}\n@@\n${step.old.split('\n').map(l => '-' + l).join('\n')}\n${step.new.split('\n').map(l => '+' + l).join('\n')}\n*** End Patch` },
        response: `Success. Updated the following files:\nM ${step.path}`, text: step.path, step };
      case 'plan': return { name: 'update_plan', input: { plan: step.items.map((item, i) => ({ step: item, status: i === 0 ? 'in_progress' : 'pending' })) }, response: 'Plan updated', text: '', step };
      case 'delegate': return { name: '', input: { task: step.task }, text: step.report, step }; // no tool call: see delegate()
      default: throw new Error(`No Codex tool for step kind ${step.kind}`);
    }
  }

  /** A wait for permission when the step has one, then PreToolUse and PostToolUse. Returns the end time. */
  tool(call, at) {
    const id = call.id, state = this.sub || this; // made with the response: its own id, or the id the response named
    const ids = { tool_name: call.name, tool_use_id: id, tool_input: call.input };
    this.remember(call.step);
    if (call.step.ask) {
      // Codex asks before the call starts, so a denied command has no PreToolUse.
      this.machine.go('ask');
      this.emit('permission_request', 'PermissionRequest', at, { after: { tool_name: call.name, tool_input: { ...call.input, description: call.description || 'Run this command' } } }, { tool: call.name });
      at += this.between(4000, 45000);
      if (call.step.denied) { this.machine.go('deny'); this.machine.go('tools'); return at; }
      this.machine.go('approve');
    }
    const end = at + this.toolMs('Bash') + this.between(15, 90);
    this.emit('pre_tool_use', 'PreToolUse', at, { before: ids }, { tool: call.name });
    this.emit('post_tool_use', 'PostToolUse', end, { before: ids, after: { tool_response: call.response }, duration: end - at }, { tool: call.name });
    state.context += tokens(call.text);
    return end;
  }

  /** A sub-agent: every hook it fires carries its id and type, and the id of the turn that started it. */
  delegate(step, at) {
    const { rng } = this;
    const sub = this.sub = { id: rng.uuid(), type: step.agent.toLowerCase().replace(/[^a-z]+/g, '_'), context: rng.int(6000, 12_000) + tokens(step.task), cachedPrefix: 0 };
    this.emit('subagent_start', 'SubagentStart', at);
    let cursor = at + this.between(200, 700);
    for (const inner of step.steps) {
      const asked = this.call(inner);
      const response = this.request(cursor, JSON.stringify(asked.input), { sub, asked: [asked] });
      cursor = Math.max(this.tool(asked, response + this.toolLag(asked)), response + 1) + this.ms(this.stats.gapsMs.toolToRequest, 3000);
    }
    cursor = this.request(cursor, step.report, { sub }) + this.between(100, 400);
    this.emit('subagent_ended', 'SubagentStop', cursor, { after: { agent_transcript_path: null, stop_hook_active: false, last_assistant_message: step.report }, duration: cursor - at });
    this.sub = null;
    this.context += tokens(step.report);
    return cursor;
  }

  compact(at) {
    this.machine.go('compact');
    this.emit('pre_compact', 'PreCompact', at, { after: { trigger: 'auto' } });
    const done = at + this.between(8000, 40_000);
    this.emit('post_compact', 'PostCompact', done, { after: { trigger: 'auto' }, duration: done - at });
    this.context = this.rng.int(14_000, 26_000);
    this.cachedPrefix = 0;
    this.machine.go('compacted');
    return done + this.between(300, 1500);
  }
}
