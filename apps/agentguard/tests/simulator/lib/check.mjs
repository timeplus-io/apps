// Rules a session's rows obey, whoever wrote them. The same rules are run on recorded sessions
// and on simulated ones: a rule that a real recording breaks is a wrong rule, and is fixed or
// removed, so what is left describes the real agents.
//
// Rows are objects with the columns of agentguard_hook_events; `event_time` is epoch ms,
// `event_data` an object or a JSON string, and `at` (optional) the time the row arrived.
import { dataOf } from './profile.mjs';

const CLAUDE_HOOKS = {
  SessionStart: 'session_start', SessionEnd: 'session_end', UserPromptSubmit: 'user_prompt_submit', PreToolUse: 'before_tool_call',
  PostToolUse: 'after_tool_call', PostToolUseFailure: 'tool_call_failure', SubagentStart: 'subagent_spawning', SubagentStop: 'subagent_ended',
  Stop: 'llm_output', PermissionDenied: 'permission_denied', InstructionsLoaded: 'instructions_loaded', PreCompact: 'pre_compact',
  PostCompact: 'post_compact', PermissionRequest: 'permission_request', Notification: 'notification', StopFailure: 'stop_failure',
  TaskCreated: 'task_created', TaskCompleted: 'task_completed', PostModelSwitch: 'model_switched', ConfigChange: 'config_change',
};
const CODEX_HOOKS = {
  SessionStart: 'session_start', SessionEnd: 'session_end', UserPromptSubmit: 'user_prompt_submit', PreToolUse: 'pre_tool_use', PostToolUse: 'post_tool_use',
  PreModelRequest: 'pre_model_request', PostModelRequest: 'post_model_request', Stop: 'stop', Interrupt: 'interrupt', SubagentStart: 'subagent_start',
  SubagentStop: 'subagent_ended', PermissionRequest: 'permission_request', PreCompact: 'pre_compact', PostCompact: 'post_compact',
};
const CLAUDE_TOOL_HOOKS = new Set(['before_tool_call', 'after_tool_call', 'tool_call_failure']);

/** The provider the Claude Code plugin infers from a model id. */
const claudeProvider = model => !model ? 'anthropic' : model.includes('@') ? 'vertex' : /^(us\.|eu\.|ap\.)?anthropic\./.test(model) ? 'bedrock' : 'anthropic';

/**
 * @param rows   the rows of any number of sessions of one agent type
 * @param o.complete  the rows are whole sessions (simulated ones are). A recording can start or
 *                    stop in the middle of a session, so rules about what must come later, or
 *                    must have come before, are only applied when this is set.
 * @returns the broken rules, one line each, with the number of rows
 */
export function checkLogic(rows, o = {}) {
  const problems = new Map();
  const bad = text => problems.set(text, (problems.get(text) || 0) + 1);
  const sessions = new Map();
  for (const row of rows) {
    if (!sessions.has(row.session_id)) sessions.set(row.session_id, []);
    sessions.get(row.session_id).push({ ...row, d: dataOf(row) });
  }
  for (const session of sessions.values()) {
    session.sort((a, b) => a.event_time - b.event_time);
    const agent = session[0].agent_type;
    if (session.some(r => r.agent_type !== agent)) bad('a session has rows of two agent types');
    for (const row of session) if (row.at !== undefined && row.at < row.event_time) bad(`${row.hook_name}: arrived before its own event time`);
    if (agent === 'claudecode') claude(session, bad, o);
    else if (agent === 'codex') codex(session, bad, o);
  }
  return [...problems].map(([text, n]) => n > 1 ? `${text} (${n} rows)` : text).sort();
}

function claude(session, bad, o) {
  const id = session[0].session_id;
  const starts = new Map(), ended = new Set(), denied = new Set(), prompts = new Map(), stops = new Map(), asked = new Map();
  let compacting = false, context = null, compacted = false;
  // ---- every row on its own: what the plugin derives from the payload ----
  for (const row of session) {
    const d = row.d, hook = row.hook_name;
    if (d.hook_event_name && CLAUDE_HOOKS[d.hook_event_name] !== hook) bad(`${hook}: hook_event_name ${d.hook_event_name} does not belong to this hook`);
    const turn = hook === 'llm_call' || !d.prompt_id ? null : d.prompt_id;
    if (turn && row.run_id !== turn) bad(`${hook}: run_id is not the prompt_id of the payload`);
    if (hook !== 'llm_call' && !d.prompt_id && row.run_id !== id) bad(`${hook}: no prompt_id, and run_id is not the session id`);
    if (d.session_id && d.session_id !== id) bad(`${hook}: session_id of the payload is another session`);
    if (CLAUDE_TOOL_HOOKS.has(hook) ? row.tool_name !== d.tool_name : row.tool_name !== '') bad(`${hook}: tool_name column does not follow the plugin (filled on the three tool hooks only)`);
    const model = hook === 'session_start' ? (d.model || '') : hook === 'llm_output' ? (d._llm_usage?.model || '') : hook === 'llm_call' ? d.model : '';
    if (row.model !== model) bad(`${hook}: model column does not follow the plugin`);
    if (row.provider !== (model ? claudeProvider(model) : '')) bad(`${hook}: provider column does not follow the plugin`);
    if (row.hook_decision !== 'observe' || row.block_reason !== '' || row.session_key !== '') bad(`${hook}: hook_decision, block_reason or session_key is not what the plugin writes`);
  }
  // ---- the session as a sequence ----
  const startup = session.find(r => r.hook_name === 'session_start' && r.d.source === 'startup');
  if (startup && session[0] !== startup) bad('a row is earlier than the start of the session');
  if (o.complete && session[0].hook_name !== 'session_start') bad('the session does not begin with session_start');
  for (const row of session) {
    const d = row.d, hook = row.hook_name;
    // Recorded sessions have turns with two user_prompt_submit rows of one prompt_id, so the first one counts.
    if (hook === 'user_prompt_submit' && !prompts.has(d.prompt_id)) prompts.set(d.prompt_id, row.event_time);
    // A hook inside a turn is never earlier than the prompt of that turn.
    if (d.prompt_id && hook !== 'llm_call' && prompts.has(d.prompt_id) && row.event_time < prompts.get(d.prompt_id)) bad(`${hook}: earlier than the prompt of its turn`);
    if (o.complete && d.prompt_id && !prompts.has(d.prompt_id) && hook !== 'llm_call') bad(`${hook}: its turn has no user_prompt_submit before it`);

    if (hook === 'before_tool_call') {
      if (starts.has(d.tool_use_id)) bad('before_tool_call: the same tool_use_id twice');
      starts.set(d.tool_use_id, row);
    }
    if (hook === 'permission_denied' && d.tool_use_id) denied.add(d.tool_use_id);
    if (hook === 'after_tool_call' || hook === 'tool_call_failure') {
      const start = starts.get(d.tool_use_id);
      if (ended.has(d.tool_use_id)) bad(`${hook}: a second end for one tool call`);
      ended.add(d.tool_use_id);
      if (!start) { if (o.complete) bad(`${hook}: no before_tool_call with its tool_use_id`); continue; }
      if (start.at !== undefined && row.at !== undefined && row.at < start.at) bad(`${hook}: arrived before its before_tool_call`);
      if (start.d.tool_name !== d.tool_name) bad(`${hook}: tool_name differs from its before_tool_call`);
      if (start.run_id !== row.run_id) bad(`${hook}: another turn than its before_tool_call`);
      if (JSON.stringify(start.d.tool_input) !== JSON.stringify(d.tool_input)) bad(`${hook}: tool_input differs from its before_tool_call`);
      if ((start.d.agent_id || '') !== (d.agent_id || '')) bad(`${hook}: another sub-agent than its before_tool_call`);
      // duration_ms is the run time of the tool; the two hooks are further apart by the time the
      // hooks themselves take and, when the user was asked, by the wait.
      const gap = row.event_time - start.event_time;
      if (!Number.isFinite(d.duration_ms) || d.duration_ms < 0) bad(`${hook}: no duration_ms`);
      else if (d.duration_ms > gap + 1000) bad(`${hook}: duration_ms is longer than the time since its before_tool_call`);
    }
    if (hook === 'llm_call') {
      const u = d.usage || {};
      if (u.total_tokens !== u.input_tokens + u.output_tokens) bad('llm_call: total_tokens is not input + output');
      if (d.duration_ms !== undefined && Math.abs(Date.parse(d.started_at) + d.duration_ms - row.event_time) > 1) bad('llm_call: started_at + duration_ms is not the event time');
      if ((d.subagent_id !== undefined) && d.is_sidechain !== true) bad('llm_call: a sub-agent request not marked as a side chain');
      if (!['tool_use', 'end_turn', 'max_tokens', 'stop_sequence', 'pause_turn', 'refusal', ''].includes(d.stop_reason)) bad(`llm_call: unknown stop_reason ${d.stop_reason}`);
      if (d.response) {
        // What the model answered (plugin 0.9.0 or later): the text is cut, its length is not.
        const r = d.response, calls = r.tool_calls || [];
        if (r.text !== undefined && r.text_chars < r.text.length) bad('llm_call: response.text is longer than response.text_chars');
        if ((d.stop_reason === 'tool_use') !== (calls.length > 0)) bad('llm_call: stop_reason tool_use and response.tool_calls do not agree');
        if (r.thinking_duration_ms !== undefined && d.duration_ms !== undefined && r.thinking_duration_ms > d.duration_ms) bad('llm_call: thinking took longer than the request');
        for (const c of calls) {
          if (asked.has(c.id)) bad('llm_call: two responses ask for the same tool call');
          asked.set(c.id, { name: c.name, row });
        }
      }
      if (d.is_sidechain !== true) {
        // The prompt of a request only shrinks when the conversation was compacted or cleared.
        const size = (u.input_tokens || 0) + (u.cache_read_input_tokens || 0) + (u.cache_creation_input_tokens || 0);
        if (context !== null && size < context * 0.7 && !compacted) bad('llm_call: the context shrank without a compaction');
        context = size; compacted = false;
      }
    }
    if (hook === 'pre_compact') compacting = true;
    if (hook === 'post_compact') { if (!compacting && o.complete) bad('post_compact: no pre_compact before it'); compacting = false; compacted = true; }
    if (hook === 'session_start' && d.source !== 'startup') compacted = true; // resume, clear and compact all start from another context
    if (hook === 'llm_output') {
      if (stops.has(row.run_id)) bad('llm_output: a second Stop in one turn');
      stops.set(row.run_id, row);
      const usage = d._llm_usage;
      if (usage && usage.total_tokens !== usage.input_tokens + usage.output_tokens) bad('llm_output: _llm_usage.total_tokens is not input + output');
      if (usage && usage.models.reduce((a, m) => a + m.llm_calls, 0) !== usage.llm_calls) bad('llm_output: _llm_usage.models do not add up to llm_calls');
    }
  }
  // ---- what must have followed ----
  if (!o.complete) return;
  for (const [toolUse, start] of starts) {
    if (ended.has(toolUse) || denied.has(toolUse)) continue;
    if (stops.has(start.run_id) && stops.get(start.run_id).event_time > start.event_time) bad('before_tool_call: the turn ended normally and the call has no end');
  }
  // A tool call a response asked for starts after that response, with the same tool and in the same agent.
  for (const [toolUse, { name, row }] of asked) {
    const start = starts.get(toolUse);
    if (!start) { bad('llm_call: response.tool_calls names a tool call that never starts'); continue; }
    if (start.d.tool_name !== name) bad('llm_call: response.tool_calls names another tool than the call has');
    if (start.event_time < row.event_time) bad('llm_call: a tool call starts before the response that asked for it');
    if ((start.d.agent_id || undefined) !== row.d.subagent_id) bad('llm_call: a tool call runs in another agent than the request that asked for it');
  }
  // With the responses reported, every tool call was asked for by one of them.
  if (asked.size) for (const [toolUse, start] of starts) {
    if (!asked.has(toolUse) && stops.has(start.run_id)) bad('before_tool_call: no response asked for this tool call');
  }
  // Every model request of the main agent is on exactly one Stop row.
  const main = session.filter(r => r.hook_name === 'llm_call' && r.d.subagent_id === undefined);
  const reported = [...stops.values()].reduce((a, r) => a + (r.d._llm_usage?.llm_calls || 0), 0);
  if (reported !== main.length) bad(`the Stop rows count ${reported} model requests and the session has ${main.length} llm_call rows of the main agent`);
  for (const call of main) {
    const stop = [...stops.values()].filter(s => s.event_time >= call.event_time).sort((a, b) => a.event_time - b.event_time)[0];
    if (!stop) bad('llm_call: a model request that no Stop reports');
    else if (call.at !== undefined && stop.at !== undefined && call.at < stop.at) bad('llm_call: arrived before the Stop that reports it');
  }
  // A sub-agent's tool calls lie inside its Agent tool call, and it ends once.
  const ends = new Map();
  for (const row of session) if (row.hook_name === 'subagent_ended' && !row.d.internal_helper) ends.set(row.d.agent_id, (ends.get(row.d.agent_id) || 0) + 1);
  for (const sub of new Set(session.filter(r => CLAUDE_TOOL_HOOKS.has(r.hook_name) && r.d.agent_id).map(r => r.d.agent_id))) {
    if (ends.get(sub) !== 1) bad('a sub-agent with tool calls does not end exactly once');
  }
  for (const row of session.filter(r => r.hook_name === 'llm_call' && r.d.subagent_id !== undefined)) {
    if (!ends.has(row.d.subagent_id)) bad('llm_call: a request of a sub-agent that never ends');
  }
}

function codex(session, bad, o) {
  const id = session[0].session_id;
  const requests = new Map(), tools = new Map(), turns = new Map(), subs = new Map();
  const asked = new Map(), begun = new Map(); // tool call id -> the response that asked for it; agent -> the request it began last
  let start = null, compacting = null;
  for (const row of session) {
    const d = row.d, hook = row.hook_name, sub = d.agent_id || '';
    if (CODEX_HOOKS[d.hook_event_name] !== hook) bad(`${hook}: hook_event_name ${d.hook_event_name} does not belong to this hook`);
    if (d['agentguard.export'] !== 'hooks') bad(`${hook}: not marked as a hook-event row`);
    if (row.run_id !== (d.turn_id || id)) bad(`${hook}: run_id is not the turn_id, or the session id outside a turn`);
    if (d.session_id !== id) bad(`${hook}: session_id of the payload is another session`);
    if (row.model !== (d.model || '') || row.provider !== (d.model ? 'openai' : '')) bad(`${hook}: model or provider column does not follow the plugin`);
    if (row.tool_name !== (d.tool_name || '')) bad(`${hook}: tool_name column is not the tool of the payload`);
    if (row.hook_decision !== 'observe' || row.block_reason !== '' || row.session_key !== '') bad(`${hook}: hook_decision, block_reason or session_key is not what the plugin writes`);
    const duration = d['agentguard.duration_ms'];
    const paired = (opened, what) => {
      if (!opened) { if (o.complete) bad(`${hook}: no ${what} before it`); return; }
      if (duration === undefined) bad(`${hook}: no agentguard.duration_ms`);
      else if (Math.abs(row.event_time - opened.event_time - duration) > 1500) bad(`${hook}: agentguard.duration_ms is not the time since its ${what}`);
    };
    if (sub && hook !== 'subagent_start' && o.complete && !subs.has(sub)) bad(`${hook}: a sub-agent hook outside its sub-agent`);
    if (sub && subs.get(sub)?.ended && hook !== 'subagent_ended') bad(`${hook}: a sub-agent hook after its sub-agent ended`);

    if (hook === 'session_start') { if (start && d.source === 'startup') bad('session_start: a second start'); start ??= row; }
    else if (o.complete && !start) bad(`${hook}: before the start of the session`);
    if (hook === 'session_end') paired(start, 'session_start');
    if (hook === 'user_prompt_submit' && !sub) { if (turns.has(d.turn_id)) bad('user_prompt_submit: the same turn_id twice'); turns.set(d.turn_id, { end: null }); }
    if (d.turn_id && !sub && o.complete && !turns.has(d.turn_id)) bad(`${hook}: its turn has no user_prompt_submit before it`);
    if (d.turn_id && !sub && turns.get(d.turn_id)?.end && hook !== 'session_end') bad(`${hook}: after the end of its turn`);
    if ((hook === 'stop' || hook === 'interrupt') && !sub && turns.has(d.turn_id)) turns.get(d.turn_id).end = hook;

    const request = `${sub}|${d.request_id}|${d.attempt_number}`;
    if (hook === 'pre_model_request') {
      if (requests.has(request)) bad('pre_model_request: the same request and attempt twice');
      requests.set(request, row);
      begun.set(sub, row);
      if (d.attempt_number > 1 && requests.get(`${sub}|${d.request_id}|${d.attempt_number - 1}`)?.status !== 'failed') bad('pre_model_request: a retry without a failed attempt before it');
    }
    if (hook === 'post_model_request') {
      paired(requests.get(request), 'pre_model_request');
      if (requests.has(request)) { requests.get(request).status = d.status; requests.get(request).answer = row; }
      const u = d.token_usage;
      if ((d.status === 'failed') !== (u === null)) bad('post_model_request: token_usage must be null for a failed attempt and only then');
      if (u && u.total_tokens !== u.input_tokens + u.output_tokens) bad('post_model_request: total_tokens is not input + output');
      if (u && (u.cached_input_tokens > u.input_tokens || u.reasoning_output_tokens > u.output_tokens)) bad('post_model_request: cached or reasoning tokens exceed the count they are part of');
      if (d.status === 'failed' && !d.error) bad('post_model_request: a failed attempt without an error');
      // Plugin 0.4.1: what the model answered, read from the rollout file.
      const r = d.response;
      if (d.status === 'failed' && (r !== undefined || d.request !== undefined)) bad('post_model_request: a failed attempt with a response or request settings');
      if (d.request !== undefined && r === undefined) bad('post_model_request: request settings without a response');
      if (d.request !== undefined && !Object.entries(d.request).every(([k, v]) => ['effort', 'summary'].includes(k) && typeof v === 'string' && v)) bad('post_model_request: request holds something else than a named effort or summary');
      if (r !== undefined) {
        const calls = r.tool_calls || [];
        if (r.text !== undefined && r.text_chars < r.text.length) bad('post_model_request: response.text is longer than response.text_chars');
        if (r.text !== undefined && r.text.length > 4000) bad('post_model_request: response.text is longer than the plugin sends');
        if (![undefined, 'commentary', 'final_answer'].includes(r.phase)) bad(`post_model_request: unknown response.phase ${r.phase}`);
        if (r.phase === 'final_answer' && calls.length) bad('post_model_request: a final answer that asks for tool calls');
        if (r.phase === 'commentary' && !r.text_chars) bad('post_model_request: commentary without text');
        for (const c of calls) {
          if (asked.has(c.id)) bad('post_model_request: two responses ask for the same tool call');
          asked.set(c.id, row);
        }
      }
    }
    if (hook === 'pre_tool_use') {
      if (tools.has(d.tool_use_id)) bad('pre_tool_use: the same tool_use_id twice');
      tools.set(d.tool_use_id, row);
      row.within = begun.get(sub); // the response row of this request can come after the tool hook, so the link is checked at the end
    }
    if (hook === 'post_tool_use') {
      const opened = tools.get(d.tool_use_id);
      paired(opened, 'pre_tool_use');
      if (opened && (opened.d.tool_name !== d.tool_name || JSON.stringify(opened.d.tool_input) !== JSON.stringify(d.tool_input))) bad('post_tool_use: tool or input differs from its pre_tool_use');
      if (opened) opened.done = true;
    }
    if (hook === 'subagent_start') subs.set(sub, { row, ended: false });
    if (hook === 'subagent_ended') { paired(subs.get(sub)?.row, 'subagent_start'); if (subs.has(sub)) subs.get(sub).ended = true; }
    if (hook === 'pre_compact') compacting = row;
    if (hook === 'post_compact') { paired(compacting, 'pre_compact'); compacting = null; }
  }
  // A tool call starts inside the request that asked for it: after its pre_model_request and before the next one of the agent.
  // A function the model calls directly has the id the response names. A shell command has an id of its own, and its
  // response asks for `exec`, the function the model runs commands with.
  for (const [use, call] of tools) {
    const by = asked.get(use), answer = call.within?.answer;
    if (by && (by.d.agent_id || '') !== (call.d.agent_id || '')) bad('pre_tool_use: the call runs in another agent than the request that asked for it');
    else if (by && by !== answer) bad('pre_tool_use: the call starts outside the request that asked for it');
    if (!by && answer?.d.response && !(answer.d.response.tool_calls || []).some(c => c.name === 'exec')) bad('pre_tool_use: no response asked for this tool call');
  }
  if (!o.complete) return;
  for (const opened of tools.values()) if (!opened.done && turns.get(opened.d.turn_id)?.end === 'stop') bad('pre_tool_use: the turn ended normally and the call has no end');
  for (const [key, opened] of requests) if (!opened.status && turns.get(opened.d.turn_id)?.end === 'stop') bad(`pre_model_request: no post_model_request for ${key.split('|')[1]}`);
  for (const sub of subs.values()) if (!sub.ended && turns.get(sub.row.d.turn_id)?.end === 'stop') bad('subagent_start: the turn ended normally and the sub-agent did not');
  if (session[0].hook_name !== 'session_start') bad('the session does not begin with session_start');
}
