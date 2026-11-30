// A simulated Claude Code session, as the AgentGuard Claude Code plugin (0.9.0) reports one.
//
// What is copied from the plugin and from recorded sessions:
// - one row per hook, `event_data` is the hook payload, `run_id` is the `prompt_id` of the turn;
// - the model requests of a turn are not hooks: the plugin reads them from the transcript when the
//   turn ends, and sends one `llm_call` row each, stamped with the time of the response. So they
//   arrive after the tool calls they caused;
// - an `llm_call` row says what the model answered: the text (cut to 4,000 characters), the ids of
//   the tool calls it asked for, the size of thinking, and the settings of the request;
// - a request reads from the cache what the request before it read and wrote; what it writes is
//   what the session added since (the previous answer, tool results, the prompt);
// - `prompt_context` goes with a prompt and `llm_context` with the end of a turn, both carrying
//   the last messages of the conversation.
import { SessionBuilder, tokens } from './session.mjs';
import { lineCount } from './content.mjs';

const WINDOW = 200_000, COMPACT_AT = 0.9, CACHE_MS = 3_600_000;
const TRANSCRIPT_MESSAGES = 50, TRANSCRIPT_CHARS = 10_000, RESPONSE_CHARS = 4000; // the plugin's AGENTGUARD_LLM_CONTENT_CHARS
const iso = ms => new Date(ms).toISOString();
const clip = text => text.length > TRANSCRIPT_CHARS ? text.slice(0, TRANSCRIPT_CHARS) + `...[truncated ${text.length - TRANSCRIPT_CHARS} chars]` : text;

export class ClaudeSession extends SessionBuilder {
  constructor(o) {
    super(o);
    this.agentType = 'claudecode';
    const { rng } = this;
    this.model = o.model || rng.weighted(this.stats.llm.models);
    this.subModel = rng.weighted(this.stats.llm.subagentModels);
    this.mode = rng.weighted({ auto: 6, default: 3, acceptEdits: 1 });
    this.effort = { level: 'medium' };
    this.home = `/Users/${this.id.user}`;
    this.calls = [];        // model requests not reported yet
    this.transcript = [];
    // A new session has the system prompt and tool definitions cached. A session picked for the
    // compaction beat starts as one that has been running for a long time, a few thousand tokens
    // short of the point where Claude Code compacts, so the work of one task takes it there.
    this.cached = rng.chance(this.rates.compaction) ? rng.int(WINDOW * COMPACT_AT - 7000, WINDOW * COMPACT_AT - 1500) : rng.int(16_000, 30_000);
    this.fresh = rng.int(1500, 6000);
  }

  // ---- payload parts ----
  base(extra = {}) {
    return { session_id: this.id.session, transcript_path: `${this.home}/.claude/projects/${this.slug}/${this.id.session}.jsonl`, cwd: this.cwd,
      scratchpad_dir: `/private/tmp/claude-501/${this.slug}/${this.id.session}/scratchpad`, ...extra };
  }
  /** The payload of a hook that fires inside a turn, with the keys in the order Claude Code sends them. */
  inTurn(hook, { mode = true, effort = true, sub = null } = {}, rest = {}) {
    return this.base({ prompt_id: this.promptId, ...(mode ? { permission_mode: this.mode } : {}), ...(sub ? { agent_id: sub.id, agent_type: sub.type } : {}),
      ...(effort ? { effort: this.effort } : {}), hook_event_name: hook, ...rest });
  }
  say(role, content, time) {
    this.transcript.push({ role, timestamp: iso(time), content });
    if (this.transcript.length > TRANSCRIPT_MESSAGES) this.transcript.shift();
  }
  contextRow(hook, time) {
    if (!this.context) return;
    this.row(hook, time, { prompt_id: this.promptId, message_count: this.transcript.length, messages: this.transcript }, { run: this.promptId });
  }

  // ---- session ----
  open() {
    this.t = this.start;
    this.machine.go('start');
    this.cwd = `${this.home}/code/${this.tasks[0].repo}`;
    this.slug = this.cwd.replace(/[/.]/g, '-');
    this.row('session_start', this.t, this.base({ hook_event_name: 'SessionStart', source: 'startup', model: this.model }), { model: this.model, provider: 'anthropic' });
    this.t += this.between(2000, 20000);
  }
  enter(task) {
    const cwd = `${this.home}/code/${task.repo}`;
    if (cwd !== this.cwd) { this.cwd = cwd; this.files.clear(); }
  }
  close() {
    this.machine.go('end');
    this.row('session_end', this.t + this.between(1000, 20000), this.base({ prompt_id: this.promptId, hook_event_name: 'SessionEnd', reason: this.rng.weighted({ other: 5, prompt_input_exit: 3, clear: 2 }) }), { run: this.promptId });
  }

  // ---- one turn ----
  turn(turn, steps) {
    const { rng } = this;
    // A plan is no tool call in the recorded Claude Code sessions: the agent keeps it in its text.
    steps = steps.filter(step => step.kind !== 'plan');
    this.promptId = rng.uuid();
    const run = { run: this.promptId };
    this.machine.go('prompt');
    this.row('user_prompt_submit', this.t, this.inTurn('UserPromptSubmit', { effort: false }, { prompt: turn.prompt }), run);
    this.say('user', turn.prompt, this.t);
    this.fresh += tokens(turn.prompt);
    this.contextRow('prompt_context', this.t + this.between(300, 700));
    let cursor = this.t + this.between(150, 600);

    for (const batch of this.batches(steps)) {
      if (this.cached + this.fresh > WINDOW * COMPACT_AT) cursor = this.compact(cursor, turn.prompt);
      // The request that asks for these tool calls writes their inputs.
      const asked = batch.map(step => this.call(step));
      const response = this.request(cursor, asked.map(c => JSON.stringify(c.input)).join(''), 'tool_use', null, asked[0].input.description);
      cursor = response + this.ms(this.stats.gapsMs.responseToTool, 1500);
      this.machine.go('tools');
      for (let i = 0; i < batch.length; i++) {
        if (i) this.machine.go('next');
        cursor = batch[i].kind === 'delegate' ? this.delegate(batch[i], asked[i], cursor) : this.tool(asked[i], cursor);
        cursor += this.between(40, 260);
      }
      if (rng.chance(this.rates.interrupt / Math.max(1, steps.length))) { this.machine.go('interrupt'); this.t = cursor + this.idleMs(); return; } // the user pressed Esc: no Stop hook
      this.machine.go('done');
      cursor += this.ms(this.stats.gapsMs.toolToRequest, 3000);
    }

    if (rng.chance(this.rates.apiError)) {
      // The request fails (a rate limit): Claude Code fires StopFailure, not Stop, and the requests
      // of the turn are reported with the next Stop.
      this.machine.go('fail');
      const at = cursor + this.between(800, 4000);
      this.row('stop_failure', at, this.inTurn('StopFailure', { mode: false }, { error: 'rate_limit', last_assistant_message: "You've hit your limit · resets 6am (America/Vancouver)" }), run);
      this.t = at + this.idleMs();
      return;
    }
    const response = this.request(cursor, turn.answer, 'end_turn');
    const stop = response + this.ms(this.stats.gapsMs.stopAfterResponse, 2500);
    this.machine.go('answer');
    this.say('assistant', [{ type: 'text', text: clip(turn.answer) }], response);
    const usage = this.usageOfTurn();
    const stopped = this.row('llm_output', stop, this.inTurn('Stop', {}, { stop_hook_active: false, last_assistant_message: turn.answer, background_tasks: [], session_crons: [], _llm_usage: usage }),
      { ...run, model: usage.model, provider: 'anthropic' });
    this.report(stopped.at + this.between(50, 400)); // sent by the same hook process, after the Stop row
    this.contextRow('llm_context', stop + this.between(600, 1100));
    const idle = this.idleMs();
    // Claude Code tells the user it is waiting after a minute without a prompt.
    if (idle > 60_500) this.row('notification', stop + this.rng.int(60_100, 60_800), this.base({ prompt_id: this.promptId, hook_event_name: 'Notification', message: 'Claude is waiting for your input', notification_type: 'idle_prompt' }), run);
    this.t = stop + idle;
  }

  /**
   * One model request of the main agent, or of a sub-agent. Returns the time of the response.
   * `written` is what the model wrote: the answer, or the inputs of the tool calls it asks for.
   * `lead` is what it may say before those tool calls; most such responses have no text.
   */
  request(start, written, reason, sub = null, lead = '') {
    const { rng } = this;
    const output = tokens(written) + rng.int(20, 260);
    const duration = this.llmMs(output), end = start + duration;
    const state = sub || this, expired = state.last !== undefined && start - state.last > CACHE_MS;
    const call = {
      message_id: 'msg_01' + rng.base62(22), request_id: 'req_011C' + rng.base62(20), model: sub ? sub.model : this.model, stop_reason: reason,
      prompt_id: this.promptId, timestamp: end, started_at: start, duration_ms: duration, is_sidechain: !!sub,
      // The answer is the text of the last request. Before tool calls the model says something about one time in four.
      text: reason === 'end_turn' ? written : lead && output % 4 === 0 ? lead.replace(/\.?$/, '.') : '',
      tool_calls: [], // filled as the tool calls start: `tool` and `delegate` make the ids
      // Thinking counts as output. A request that did not think reports 0 tokens and no time.
      thinking_tokens: output % 3 ? Math.round(output * 0.35) : 0, thinking_duration_ms: output % 3 ? Math.round(duration * 0.3) : null,
      query_source: sub ? `agent:builtin:${sub.type}` : 'repl_main_thread',
      // Nearly all of a prompt is read from or written to the cache; what is left is a few tokens.
      input_tokens: Math.round(Math.min(rng.quantile(this.stats.llm.inputTokens), 200)), output_tokens: output,
      // The cache lasts an hour: after a longer pause the whole prompt is written again.
      ...(expired ? { cache_read_input_tokens: 0, cache_creation_input_tokens: state.cached + state.fresh } : { cache_read_input_tokens: state.cached, cache_creation_input_tokens: state.fresh }),
    };
    state.last = end;
    state.cached += state.fresh;
    state.fresh = output;
    (sub ? sub.calls : this.calls).push(call);
    return end;
  }
  /** The `llm_call` rows of requests not reported yet, sent at `at`. */
  report(at, calls = this.calls.splice(0), sub = null) {
    for (const c of calls) {
      this.row('llm_call', c.timestamp, {
        prompt_id: c.prompt_id, message_id: c.message_id, request_id: c.request_id, model: c.model, stop_reason: c.stop_reason,
        usage: { input_tokens: c.input_tokens, output_tokens: c.output_tokens, cache_read_input_tokens: c.cache_read_input_tokens, cache_creation_input_tokens: c.cache_creation_input_tokens, total_tokens: c.input_tokens + c.output_tokens,
          service_tier: 'standard', speed: 'standard', inference_geo: 'global',
          cache_creation: { ephemeral_1h_input_tokens: c.cache_creation_input_tokens, ephemeral_5m_input_tokens: 0 }, server_tool_use: { web_search_requests: 0, web_fetch_requests: 0 } },
        duration_ms: c.duration_ms, started_at: iso(c.started_at), is_sidechain: c.is_sidechain, ...(sub ? { subagent_id: sub.id, subagent_type: sub.type } : {}),
        response: { text: c.text.slice(0, RESPONSE_CHARS), text_chars: c.text.length, tool_calls: c.tool_calls, thinking_tokens: c.thinking_tokens,
          ...(c.thinking_duration_ms === null ? {} : { thinking_duration_ms: c.thinking_duration_ms }) },
        request: { query_source: c.query_source, max_tokens: 128000, effort: this.effort.level, thinking: 'adaptive', requested_model: c.model },
      }, { run: c.prompt_id, model: c.model, provider: 'anthropic', at });
    }
  }
  /** `_llm_usage` of a Stop row: the requests of the turn summed, in total and per model (the plugin's summarizeCalls). */
  usageOfTurn() {
    const fields = ['input_tokens', 'output_tokens', 'cache_creation_input_tokens', 'cache_read_input_tokens'];
    const zero = () => ({ input_tokens: 0, output_tokens: 0, cache_creation_input_tokens: 0, cache_read_input_tokens: 0, total_tokens: 0, duration_ms: 0 });
    const total = { scope: 'turn', ...zero(), model: '', llm_calls: 0, context_tokens: 0, models: [] }, byModel = new Map();
    for (const c of this.calls) {
      if (!byModel.has(c.model)) byModel.set(c.model, { model: c.model, ...zero(), llm_calls: 0 });
      for (const target of [total, byModel.get(c.model)]) {
        for (const f of fields) target[f] += c[f];
        target.total_tokens += c.input_tokens + c.output_tokens; target.duration_ms += c.duration_ms; target.llm_calls++;
      }
      total.model = c.model;
      total.context_tokens = c.input_tokens + c.cache_read_input_tokens + c.cache_creation_input_tokens;
    }
    total.models = [...byModel.values()];
    return total;
  }

  // ---- tool calls ----
  /** How Claude Code carries out a step: the tool, its input, and what the PostToolUse hook reports. */
  call(step) {
    const path = step.path ? `${this.cwd}/${step.path}` : '';
    const shell = (command, description) => ({ name: 'Bash', input: { command, ...(description ? { description } : {}) } });
    const out = stdout => ({ stdout, stderr: '', interrupted: false, isImage: false, noOutputExpected: false });
    switch (step.kind) {
      case 'search': return { ...shell(`rg -n ${JSON.stringify(step.pattern)} ${step.path || '.'}`, `Search for ${step.pattern}`.slice(0, 80)), response: out(step.output), text: step.output, step };
      case 'run':
        // Every recorded failed command has a description, so a failed one never goes without.
        return step.ok ? { ...shell(step.command, step.description), response: out(step.output), text: step.output, step }
          : { ...shell(step.command, step.description || `Run ${step.command.split(/\s+/).slice(0, 3).join(' ')}`), error: `Exit code ${step.exit || 1}\n${step.output}`, text: step.output, step };
      case 'read': {
        const lines = lineCount(step.content);
        return { name: 'Read', input: { file_path: path }, response: { type: 'text', file: { filePath: path, content: step.content, numLines: lines, startLine: 1, totalLines: lines } }, text: step.content, step };
      }
      case 'write':
        return { name: 'Write', input: { file_path: path, content: step.content }, text: `File created successfully at: ${path}`, step,
          response: { type: 'create', filePath: path, content: step.content, structuredPatch: [], originalFile: null, userModified: false } };
      case 'edit': {
        // The patch as Claude Code reports it: the changed lines with up to three lines around them.
        const before = this.files.get(step.path) ?? step.old, after = before.replace(step.old, step.new);
        const a = before.split('\n'), b = after.split('\n');
        let head = 0, tail = 0;
        while (head < a.length && head < b.length && a[head] === b[head]) head++;
        while (tail < a.length - head && tail < b.length - head && a[a.length - 1 - tail] === b[b.length - 1 - tail]) tail++;
        const removed = a.slice(head, a.length - tail), added = b.slice(head, b.length - tail);
        const lead = a.slice(Math.max(0, head - 3), head), trail = a.slice(a.length - tail, a.length - tail + 3), from = head - lead.length + 1;
        return { name: 'Edit', input: { file_path: path, old_string: step.old, new_string: step.new, replace_all: false }, text: `The file ${path} has been updated successfully.`, step,
          response: { filePath: path, oldString: step.old, newString: step.new, originalFile: before, userModified: false, replaceAll: false, contentNotInModelContext: false,
            structuredPatch: [{ oldStart: from, oldLines: lead.length + removed.length + trail.length, newStart: from, newLines: lead.length + added.length + trail.length,
              lines: [...lead.map(l => ' ' + l), ...removed.map(l => '-' + l), ...added.map(l => '+' + l), ...trail.map(l => ' ' + l)] }] } };
      }
      case 'fetch':
        return { name: 'WebFetch', input: { url: step.url, prompt: step.question }, text: step.result, step,
          response: { bytes: step.result.length * this.rng.int(8, 30), code: 200, codeText: 'OK', result: step.result, durationMs: 0, url: step.url } };
      case 'delegate':
        return { name: 'Agent', input: { description: step.description, prompt: step.task, subagent_type: step.agent }, text: step.report, step };
      default: throw new Error(`No Claude Code tool for step kind ${step.kind}`);
    }
  }

  /** PreToolUse, a wait for permission when the step has one, then PostToolUse or PostToolUseFailure. Returns the end time. */
  tool(call, at, sub = null) {
    const { rng } = this, id = 'toolu_01' + rng.base62(22), run = { run: this.promptId, tool: call.name };
    const common = { tool_name: call.name, tool_input: call.input };
    (sub ? sub.calls : this.calls).at(-1).tool_calls.push({ id, name: call.name }); // the request before it asked for this call
    this.row('before_tool_call', at, this.inTurn('PreToolUse', { sub }, { ...common, tool_use_id: id }), run);
    if (!sub) this.say('assistant', [{ type: 'tool_use', id, name: call.name, input: call.input }], at);
    this.remember(call.step);
    let started = at;
    if (call.step.ask) {
      this.machine.go('ask');
      const asked = at + this.between(250, 500), wait = this.between(4000, 45000);
      // The tool_name column is empty on these rows: the plugin fills it for the three tool hooks only.
      this.row('permission_request', asked, this.inTurn('PermissionRequest', {}, { ...common, permission_suggestions: [] }), { run: this.promptId });
      if (wait > 6500) this.row('notification', asked + rng.int(5900, 6300), this.base({ prompt_id: this.promptId, hook_event_name: 'Notification', message: 'Claude needs your permission', notification_type: 'permission_prompt' }), { run: this.promptId });
      if (call.step.denied) {
        this.machine.go('deny');
        this.row('permission_denied', asked + wait, this.inTurn('PermissionDenied', {}, { ...common, tool_use_id: id, reason: 'The user denied this command' }), { run: this.promptId });
        this.say('user', [{ type: 'tool_result', tool_use_id: id, content: 'The user denied this command' }], asked + wait);
        this.machine.go('tools');
        return asked + wait;
      }
      this.machine.go('approve');
      started = asked + wait;
    }
    const duration = call.step.kind === 'fetch' ? this.toolMs('WebFetch') : this.toolMs(call.name === 'Edit' ? 'Write' : call.name);
    const end = started + duration + this.between(15, 90);
    if (call.response?.durationMs === 0) call.response.durationMs = Math.max(1, duration - 5);
    if (call.error) this.row('tool_call_failure', end, this.inTurn('PostToolUseFailure', { sub }, { ...common, tool_use_id: id, error: call.error, is_interrupt: false, duration_ms: duration }), run);
    else this.row('after_tool_call', end, this.inTurn('PostToolUse', { sub }, { ...common, tool_response: call.response, tool_use_id: id, duration_ms: duration }), run);
    if (!sub) this.say('user', [{ type: 'tool_result', tool_use_id: id, content: clip(call.error || call.text || '') }], end);
    (sub || this).fresh += tokens(call.error || call.text);
    return end;
  }

  /**
   * A sub-agent started with the Agent tool and run to its end in the foreground. Its tool calls
   * carry its id; its model requests are reported when it ends, marked as a side chain.
   */
  delegate(step, call, at) {
    const { rng } = this, id = 'toolu_01' + rng.base62(22), run = { run: this.promptId };
    const sub = { id: 'a' + rng.hex(16), type: step.agent, model: this.subModel, calls: [], cached: rng.int(9000, 16000), fresh: tokens(step.task) + rng.int(400, 1500) };
    const transcript = `${this.home}/.claude/projects/${this.slug}/${this.id.session}/subagents/agent-${sub.id}.jsonl`;
    const common = { tool_name: 'Agent', tool_input: call.input };
    this.calls.at(-1).tool_calls.push({ id, name: 'Agent' });
    this.row('before_tool_call', at, this.inTurn('PreToolUse', {}, { ...common, tool_use_id: id }), { ...run, tool: 'Agent' });
    this.say('assistant', [{ type: 'tool_use', id, name: 'Agent', input: call.input }], at);
    // Claude Code fires SubagentStart and SubagentStop for some agent types only; for the others
    // the plugin makes the end event from the result of the Agent tool call.
    const hooked = step.agent === 'Explore' || step.agent === 'general-purpose';
    if (hooked) this.row('subagent_spawning', at + this.between(150, 400), this.base({ prompt_id: this.promptId, agent_id: sub.id, agent_type: sub.type, hook_event_name: 'SubagentStart' }), run);
    let cursor = at + this.between(300, 900), calls = 0;
    for (const inner of step.steps) {
      const asked = this.call(inner);
      cursor = this.request(cursor, JSON.stringify(asked.input), 'tool_use', sub) + this.ms(this.stats.gapsMs.responseToTool, 1500);
      cursor = this.tool(asked, cursor, sub) + this.ms(this.stats.gapsMs.toolToRequest, 3000);
      calls++;
    }
    cursor = this.request(cursor, step.report, 'end_turn', sub);
    const end = cursor + this.between(100, 400), duration = end - at;
    const sum = f => sub.calls.reduce((a, c) => a + c[f], 0), last = sub.calls[sub.calls.length - 1];
    const count = kind => step.steps.filter(s => s.kind === kind).length;
    const ended = time => hooked
      ? this.row('subagent_ended', time, this.inTurn('SubagentStop', { sub }, { stop_hook_active: false, agent_transcript_path: transcript, last_assistant_message: step.report, background_tasks: [], session_crons: [] }), run)
      : this.row('subagent_ended', time, { session_id: this.id.session, prompt_id: this.promptId, hook_event_name: 'SubagentStop', agent_id: sub.id, agent_type: sub.type, agent_transcript_path: transcript,
        synthetic: true, source: 'agent_tool_result', tool_use_id: id, total_duration_ms: duration, total_tokens: sum('input_tokens') + sum('output_tokens') + last.cache_read_input_tokens + last.cache_creation_input_tokens, total_tool_use_count: calls }, run);
    if (hooked) { const row = ended(end - this.between(40, 90)); this.report(row.at + this.between(50, 400), sub.calls, sub); }
    this.row('after_tool_call', end, this.inTurn('PostToolUse', {}, { ...common, tool_use_id: id, duration_ms: duration, tool_response: {
      status: 'completed', prompt: step.task, agentId: sub.id, agentType: sub.type, content: [{ type: 'text', text: step.report }], resolvedModel: sub.model,
      totalDurationMs: duration, totalTokens: sum('input_tokens') + sum('output_tokens') + last.cache_read_input_tokens + last.cache_creation_input_tokens, totalToolUseCount: calls,
      usage: { input_tokens: last.input_tokens, cache_creation_input_tokens: last.cache_creation_input_tokens, cache_read_input_tokens: last.cache_read_input_tokens, output_tokens: last.output_tokens,
        output_tokens_details: { thinking_tokens: 0 }, server_tool_use: { web_search_requests: 0, web_fetch_requests: 0 }, service_tier: 'standard',
        cache_creation: { ephemeral_1h_input_tokens: last.cache_creation_input_tokens, ephemeral_5m_input_tokens: 0 }, inference_geo: 'global', iterations: [], speed: 'standard', fallback_credit: null },
      toolStats: { readCount: count('read'), searchCount: count('search'), bashCount: count('run'), editFileCount: 0, linesAdded: 0, linesRemoved: 0, otherToolCount: count('fetch') },
      toolsUsed: [...new Set(step.steps.map(s => this.call(s).name))].sort(), canContinueAgent: true,
    } }), { ...run, tool: 'Agent' });
    if (!hooked) { const row = ended(end + this.between(40, 120)); this.report(row.at + this.between(50, 400), sub.calls, sub); }
    this.say('user', [{ type: 'tool_result', tool_use_id: id, content: clip(step.report) }], end);
    this.fresh += tokens(step.report);
    return end;
  }

  /** The context is nearly full: Claude Code summarises the conversation and goes on from the summary. */
  compact(at, prompt) {
    const { rng } = this, run = { run: this.promptId };
    this.machine.go('compact');
    const summary = this.summary(prompt), helper = 'a' + rng.hex(16);
    this.row('pre_compact', at, this.base({ prompt_id: this.promptId, hook_event_name: 'PreCompact', trigger: 'auto', custom_instructions: null }), run);
    const done = at + this.between(35_000, 110_000);
    this.row('post_compact', done, this.base({ prompt_id: this.promptId, hook_event_name: 'PostCompact', trigger: 'auto', compact_summary: summary }), run);
    this.row('session_start', done + this.between(20, 80), this.base({ prompt_id: this.promptId, hook_event_name: 'SessionStart', source: 'compact', model: this.model }), { ...run, model: this.model, provider: 'anthropic' });
    this.row('instructions_loaded', done + this.between(90, 200), this.base({ prompt_id: this.promptId, hook_event_name: 'InstructionsLoaded', file_path: `${this.cwd}/CLAUDE.md`, memory_type: 'Project', load_reason: 'compact' }), run);
    // The summary is written by a helper of Claude Code, which ends with a SubagentStop of its own.
    this.row('subagent_ended', done + this.between(250, 600), { ...this.inTurn('SubagentStop', { sub: { id: helper, type: '' } }, { stop_hook_active: false,
      agent_transcript_path: `${this.home}/.claude/projects/${this.slug}/${this.id.session}/subagents/agent-${helper}.jsonl`, last_assistant_message: summary, background_tasks: [], session_crons: [] }), internal_helper: true }, run);
    this.cached = rng.int(16_000, 30_000);
    this.fresh = tokens(summary) + rng.int(4000, 9000);
    this.transcript = [{ role: 'user', timestamp: iso(done), content: 'This session is being continued from a previous conversation that ran out of context.\n\n' + summary }];
    this.machine.go('compacted');
    return done + this.between(800, 2500);
  }
}
