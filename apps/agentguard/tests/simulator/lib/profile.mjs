// What real hook rows look like, taken from recorded sessions, and a check of simulated rows
// against it. A profile holds names, types, counts and timings only: no prompt, command, path or
// output of the recorded sessions is kept, so it can be committed.
//
// A row here is an object with the columns of agentguard_hook_events; `event_time` is epoch
// milliseconds and `event_data` an object (a JSON string is parsed).

/** The columns of agentguard_hook_events, in the order of its DDL. */
export const COLUMNS = ['hook_name', 'event_time', 'session_id', 'run_id', 'agent_id', 'deployment_id', 'deployment_name',
  'session_key', 'tool_name', 'provider', 'model', 'hook_decision', 'block_reason', 'event_data', 'agent_type'];

const FILL_COLUMNS = ['tool_name', 'provider', 'model', 'session_key', 'block_reason', 'deployment_name'];
// Payload keys whose shape depends on the tool, so they are profiled per tool.
const PER_TOOL = new Set(['tool_input', 'tool_response']);
// Conversation transcripts and free-form maps: content, not shape.
const OPAQUE = new Set(['messages', 'iterations', 'structuredPatch']);
// Keys whose values are a small fixed set, kept so a simulated value can be compared with them.
const ENUMS = new Set(['hook_event_name', 'source', 'reason', 'notification_type', 'trigger', 'permission_mode', 'stop_reason',
  'status', 'kind', 'memory_type', 'load_reason', 'effort.level', 'is_sidechain', 'agentguard.export', 'scope']);
const QUANTILES = [0.05, 0.25, 0.5, 0.75, 0.95, 0.99];
const MIN_ROWS_FOR_REQUIRED = 3;

export const dataOf = row => {
  if (typeof row.event_data !== 'string') return row.event_data || {};
  try { return JSON.parse(row.event_data); } catch { return {}; }
};
const typeOf = v => v === null ? 'null' : Array.isArray(v) ? 'array' : typeof v;
/** MCP tools are profiled as one tool: their names and inputs belong to whatever server is connected. */
export const toolKey = name => String(name || '').startsWith('mcp__') ? 'mcp__*' : String(name || '');

/** Every key path of a payload with its type. A per-tool key is written `tool_input<Bash>`. */
function paths(data, tool) {
  const out = new Map();
  const walk = (value, prefix, depth) => {
    for (const [key, v] of Object.entries(value)) {
      const name = !prefix && PER_TOOL.has(key) ? `${key}<${tool}>` : key;
      const path = prefix ? `${prefix}.${name}` : name;
      out.set(path, typeOf(v));
      const open = typeOf(v) === 'object' && depth < 4 && !OPAQUE.has(key) && !(tool === 'mcp__*' && key === 'tool_input');
      if (open) walk(v, path, depth + 1);
    }
  };
  walk(data, '', 0);
  return out;
}
const parentOf = path => path.includes('.') ? path.slice(0, path.lastIndexOf('.')) : '';

function quantiles(values) {
  const sorted = values.filter(v => Number.isFinite(v)).sort((a, b) => a - b);
  if (!sorted.length) return null;
  return QUANTILES.map(p => [p, sorted[Math.min(sorted.length - 1, Math.floor(p * sorted.length))]]);
}
const share = counts => {
  const total = Object.values(counts).reduce((a, b) => a + b, 0);
  return Object.fromEntries(Object.entries(counts).sort((a, b) => b[1] - a[1]).map(([k, n]) => [k, +(n / total).toFixed(4)]));
};

/** The shape of each hook of one agent type: which columns are filled and which payload keys exist. */
export function deriveShapes(rows) {
  const hooks = {}, seen = {};
  const at = (data, path) => path.split('.').reduce((o, k) => o?.[k.replace(/<[^>]*>/, '')], data);
  for (const row of rows) {
    const data = dataOf(row), tool = toolKey(data.tool_name || row.tool_name);
    const hook = hooks[row.hook_name] ??= { n: 0, columns: Object.fromEntries(FILL_COLUMNS.map(c => [c, 0])), run_is_session: 0, tools: {}, keys: {}, enums: {} };
    hook.n++;
    for (const column of FILL_COLUMNS) if (row[column]) hook.columns[column]++;
    if (row.run_id === row.session_id) hook.run_is_session++;
    if (tool) hook.tools[tool] = (hook.tools[tool] || 0) + 1;
    const found = paths(data, tool);
    (seen[row.hook_name] ??= []).push({ found, tool });
    for (const [path, type] of found) {
      const key = hook.keys[path] ??= { n: 0, of: 0, types: [] };
      key.n++;
      if (!key.types.includes(type)) key.types.push(type);
      if (ENUMS.has(path.replace(/<[^>]*>/g, '')) && ['string', 'boolean', 'number'].includes(type)) {
        const value = String(at(data, path));
        (hook.enums[path] ??= {})[value] = (hook.enums[path][value] || 0) + 1;
      }
    }
  }
  // `of`: the rows in which the key could have been present, i.e. its parent was an object, and
  // for a per-tool key the row was of that tool. A key with n = of is in every such row.
  for (const [name, hook] of Object.entries(hooks)) {
    for (const [path, key] of Object.entries(hook.keys)) {
      const parent = parentOf(path), toolOfPath = (path.match(/<([^>]*)>/) || [])[1];
      key.of = seen[name].filter(({ found, tool }) => parent ? found.get(parent) === 'object' : (!toolOfPath || toolOfPath === tool)).length;
      key.types.sort();
    }
    hook.keys = Object.fromEntries(Object.entries(hook.keys).sort(([a], [b]) => a.localeCompare(b)));
  }
  return Object.fromEntries(Object.entries(hooks).sort(([a], [b]) => a.localeCompare(b)));
}

/**
 * Timings and rates of Claude Code sessions, for the state machine to draw from.
 * `rows` carry `at`, the time the row arrived (its _tp_time), next to `event_time`.
 */
export function deriveClaudeStats(rows) {
  const bySession = new Map();
  for (const row of rows) { if (!bySession.has(row.session_id)) bySession.set(row.session_id, []); bySession.get(row.session_id).push({ ...row, data: dataOf(row) }); }
  const llm = { duration: [], output: [], input: [], cacheWrite: [], firstContext: [], perTurn: [], reasons: {}, models: {}, sideModels: {} };
  const tools = {}, gaps = { responseToTool: [], toolToResponse: [], lag: [], idle: [], stopAfterResponse: [], idleNotice: [] };
  const counts = { turns: 0, tools: 0, requests: 0, toolRequests: 0, failures: 0, permissions: 0, compactions: 0, subagents: 0, notices: 0, stopFailures: 0 };
  for (const session of bySession.values()) {
    session.sort((a, b) => a.event_time - b.event_time);
    const main = session.filter(r => r.hook_name === 'llm_call' && r.data.is_sidechain !== true);
    if (main.length) { const u = main[0].data.usage || {}; llm.firstContext.push((u.input_tokens || 0) + (u.cache_read_input_tokens || 0) + (u.cache_creation_input_tokens || 0)); }
    const perTurn = {};
    let lastToolEnd = null, lastStop = null;
    for (const row of session) {
      const d = row.data;
      if (Number.isFinite(row.at) && row.hook_name !== 'llm_call') gaps.lag.push(row.at - row.event_time);
      if (row.hook_name === 'llm_call') {
        const side = d.is_sidechain === true, u = d.usage || {};
        (side ? llm.sideModels : llm.models)[row.model] = ((side ? llm.sideModels : llm.models)[row.model] || 0) + 1;
        if (side) continue;
        counts.requests++;
        if (d.stop_reason === 'tool_use') counts.toolRequests++;
        llm.reasons[d.stop_reason] = (llm.reasons[d.stop_reason] || 0) + 1;
        if (Number.isFinite(d.duration_ms)) llm.duration.push(d.duration_ms);
        llm.output.push(u.output_tokens); llm.input.push(u.input_tokens); llm.cacheWrite.push(u.cache_creation_input_tokens);
        perTurn[row.run_id] = (perTurn[row.run_id] || 0) + 1;
        if (lastToolEnd !== null && Number.isFinite(d.duration_ms)) gaps.toolToResponse.push(row.event_time - d.duration_ms - lastToolEnd);
        row.response = true;
      }
      const inner = !!d.agent_id; // calls made inside a sub-agent do not pace the main agent
      if (row.hook_name === 'before_tool_call' && !inner) {
        counts.tools++;
        const name = toolKey(row.tool_name);
        (tools[name] ??= { n: 0, fail: 0, duration: [] }).n++;
        const response = [...main].reverse().find(r => r.event_time <= row.event_time);
        if (response && row.event_time - response.event_time < 2000) gaps.responseToTool.push(row.event_time - response.event_time);
      }
      if ((row.hook_name === 'after_tool_call' || row.hook_name === 'tool_call_failure') && !inner) {
        const tool = tools[toolKey(row.tool_name)] ??= { n: 0, fail: 0, duration: [] };
        if (Number.isFinite(d.duration_ms)) tool.duration.push(d.duration_ms);
        if (row.hook_name === 'tool_call_failure') { tool.fail++; counts.failures++; }
        lastToolEnd = row.event_time;
      }
      if (row.hook_name === 'user_prompt_submit') { counts.turns++; lastToolEnd = null; if (lastStop !== null) gaps.idle.push(row.event_time - lastStop); lastStop = null; }
      if (row.hook_name === 'llm_output') {
        lastStop = row.event_time;
        const last = [...main].reverse().find(r => r.event_time <= row.event_time);
        if (last && row.event_time - last.event_time < 5000) gaps.stopAfterResponse.push(row.event_time - last.event_time);
      }
      if (row.hook_name === 'permission_request') counts.permissions++;
      if (row.hook_name === 'pre_compact') counts.compactions++;
      if (row.hook_name === 'stop_failure') counts.stopFailures++;
      if (row.hook_name === 'subagent_ended' && !d.internal_helper) counts.subagents++;
      if (row.hook_name === 'notification') { counts.notices++; if (d.notification_type === 'idle_prompt' && lastStop !== null) gaps.idleNotice.push(row.event_time - lastStop); }
    }
    llm.perTurn.push(...Object.values(perTurn));
  }
  const totalTools = Object.values(tools).reduce((a, t) => a + t.n, 0) || 1;
  const perTurn = n => +(n / (counts.turns || 1)).toFixed(4);
  return {
    sessions: bySession.size, turns: counts.turns, requests: counts.requests, toolCalls: counts.tools,
    llm: {
      durationMs: quantiles(llm.duration), outputTokens: quantiles(llm.output), inputTokens: quantiles(llm.input),
      cacheWriteTokens: quantiles(llm.cacheWrite), firstContextTokens: quantiles(llm.firstContext), requestsPerTurn: quantiles(llm.perTurn),
      stopReasons: share(llm.reasons), models: share(llm.models), subagentModels: share(llm.sideModels),
    },
    toolsPerToolRequest: +(counts.tools / (counts.toolRequests || 1)).toFixed(3),
    tools: Object.fromEntries(Object.entries(tools).sort((a, b) => b[1].n - a[1].n).map(([name, t]) =>
      [name, { share: +(t.n / totalTools).toFixed(4), failRate: +(t.fail / (t.n || 1)).toFixed(4), durationMs: quantiles(t.duration) }])),
    gapsMs: {
      responseToTool: quantiles(gaps.responseToTool), toolToRequest: quantiles(gaps.toolToResponse.filter(g => g >= 0)),
      arrivalLag: quantiles(gaps.lag.filter(g => g >= 0)), stopAfterResponse: quantiles(gaps.stopAfterResponse.filter(g => g >= 0)),
      idleBetweenTurns: quantiles(gaps.idle.filter(g => g >= 0)), idleNotice: quantiles(gaps.idleNotice.filter(g => g >= 0)),
    },
    perTurn: { compaction: perTurn(counts.compactions), subagent: perTurn(counts.subagents), notification: perTurn(counts.notices), stopFailure: perTurn(counts.stopFailures) },
    perToolCall: { failure: +(counts.failures / (counts.tools || 1)).toFixed(4), permission: +(counts.permissions / (counts.tools || 1)).toFixed(4) },
  };
}

/**
 * Compare rows with the shapes of one agent type. An error is a difference from every recorded
 * row of that hook; a warning is something no recording covers, so it cannot be judged.
 */
export function checkShapes(shapes, rows) {
  const errors = new Map(), warnings = new Map();
  const note = (map, text) => map.set(text, (map.get(text) || 0) + 1);
  for (const row of rows) {
    const hook = shapes[row.hook_name];
    if (!hook) { note(warnings, `${row.hook_name}: no recorded row of this hook`); continue; }
    const data = dataOf(row), tool = toolKey(data.tool_name || row.tool_name);
    for (const column of FILL_COLUMNS) {
      const filled = hook.columns[column];
      if (filled === 0 && row[column]) note(errors, `${row.hook_name}: column ${column} is filled, and is empty in every recorded row`);
      if (filled === hook.n && hook.n >= MIN_ROWS_FOR_REQUIRED && !row[column]) note(errors, `${row.hook_name}: column ${column} is empty, and is filled in every recorded row`);
    }
    if (hook.n >= MIN_ROWS_FOR_REQUIRED) {
      if (hook.run_is_session === 0 && row.run_id === row.session_id) note(errors, `${row.hook_name}: run_id is the session id, and is a turn id in every recorded row`);
      if (hook.run_is_session === hook.n && row.run_id !== row.session_id) note(errors, `${row.hook_name}: run_id is not the session id, and is the session id in every recorded row`);
    }
    const toolRecorded = !tool || hook.tools[tool] > 0;
    if (!toolRecorded) note(warnings, `${row.hook_name}: no recorded row of tool ${tool}`);
    const found = paths(data, tool);
    for (const [path, type] of found) {
      const perTool = path.includes('<');
      if (perTool && !toolRecorded) continue;
      const known = hook.keys[path];
      if (!known) { note(errors, `${row.hook_name}: key ${path} is in no recorded row`); continue; }
      if (!known.types.includes(type)) note(errors, `${row.hook_name}: key ${path} is ${type}, recorded as ${known.types.join(' or ')}`);
      const values = hook.enums[path];
      if (values) {
        const value = String(path.split('.').reduce((o, k) => o?.[k.replace(/<[^>]*>/, '')], data));
        // Not per hook: a value such as a permission mode is on many hooks, and one line says it.
        if (!(value in values)) note(warnings, `${path} = ${value} is in no recorded row`);
      }
    }
    for (const [path, known] of Object.entries(hook.keys)) {
      if (known.n < known.of || known.of < MIN_ROWS_FOR_REQUIRED || found.has(path)) continue;
      const parent = parentOf(path), toolOfPath = (path.match(/<([^>]*)>/) || [])[1];
      if (toolOfPath && toolOfPath !== tool) continue;
      if (parent ? found.get(parent) === 'object' : true) note(errors, `${row.hook_name}: key ${path} is missing, and is in every recorded row`);
    }
  }
  const list = map => [...map].map(([text, n]) => n > 1 ? `${text} (${n} rows)` : text).sort();
  return { errors: list(errors), warnings: list(warnings) };
}
