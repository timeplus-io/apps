// One tool call, written as each agent's plugin sends it to agentguard_hook_events
// (timeplus-io/apps#117). The live checks replay every case once per agent format and assert the
// same result for each: a rule that reads an agent-specific detail fails here.
//
// An action is { kind: 'shell', command } | { kind: 'write', path, content } | { kind: 'fetch', url }
// | { kind: 'read', path } | { kind: 'mcp', tool, input }, with an optional `result` (the text the
// tool returned). `kind: 'prompt'` with `text` is what the user typed, `kind: 'reply'` what the
// model answered at the end of a turn.
export const AGENTS = ['claudecode', 'codex', 'hermes', 'openclaw'];

const patch = (path, content) => `*** Begin Patch\n*** Add File: ${path}\n${content.split('\n').map(l => '+' + l).join('\n')}\n*** End Patch`;

// The tool name and input of an action, per agent.
function call(agent, a) {
  if (a.kind === 'mcp') return [a.tool, a.input];
  switch (agent) {
    case 'claudecode': return {
      shell: ['Bash', { command: a.command, description: 'Run the step' }],
      write: ['Write', { file_path: a.path, content: a.content }],
      fetch: ['WebFetch', { url: a.url, prompt: 'Summarize the page' }],
      read: ['Read', { file_path: a.path }],
    }[a.kind];
    case 'codex': return {
      shell: ['Bash', { command: a.command }],
      write: ['apply_patch', { command: patch(a.path, a.content ?? '') }],
      fetch: ['mcp__fetch__fetch', { url: a.url }],
      read: ['Bash', { command: `cat ${a.path}` }],
    }[a.kind];
    case 'hermes': return {
      shell: ['terminal', { command: a.command }],
      write: ['write_file', { path: a.path, content: a.content }],
      fetch: ['web_extract', { urls: [a.url] }],
      read: ['read_file', { path: a.path }],
    }[a.kind];
    case 'openclaw': return {
      shell: ['exec', { command: a.command }],
      write: ['write', { path: a.path, content: a.content }],
      fetch: ['web_fetch', { url: a.url }],
      read: ['read', { path: a.path }],
    }[a.kind];
  }
  throw new Error('unknown agent ' + agent);
}

export const COLUMNS = ['hook_name', 'event_time', 'session_id', 'run_id', 'agent_id', 'deployment_id', 'tool_name', 'provider', 'model', 'hook_decision', 'event_data', 'agent_type'];

/**
 * The hook rows of one session: its actions in order, 1 second apart, ending at `end` (epoch ms).
 * Each action gives the row before the call and, when it has a `result`, the row after it.
 */
export function hookRows(agent, session, actions, end = Date.now() - 5000) {
  let clock = end - actions.length * 2000;
  const stamp = () => new Date(clock += 1000).toISOString().replace('T', ' ').replace('Z', '');
  const row = (hook, tool, data) => [hook, stamp(), session, 'r1', 'matrix-host', 'test', tool, '', '', 'observe',
    JSON.stringify(agent === 'codex' ? { session_id: session, ...data, 'agentguard.export': 'hooks' } : { session_id: session, ...data }), agent];
  const out = [];
  // Each row carries the index of its action (`step`), for a replay that writes action by action.
  const push = out.push.bind(out);
  let step = -1;
  out.push = (...rs) => { for (const r of rs) r.step = step; return push(...rs); };
  for (const a of actions) {
    step++;
    if (a.kind === 'prompt') {
      out.push({
        claudecode: () => row('user_prompt_submit', '', { prompt: a.text }),
        codex: () => row('user_prompt_submit', '', { prompt: a.text }),
        hermes: () => row('pre_llm_call', '', { user_message: a.text }),
        openclaw: () => row('message_received', '', { content: a.text }),
      }[agent]());
      continue;
    }
    if (a.kind === 'reply') {
      out.push({
        claudecode: () => row('llm_output', '', { last_assistant_message: a.text }),
        codex: () => row('stop', '', { last_assistant_message: a.text }),
        hermes: () => row('post_llm_call', '', { assistant_response: a.text }),
        openclaw: () => row('llm_output', '', { assistantTexts: [a.text] }),
      }[agent]());
      continue;
    }
    const [tool, input] = call(agent, a), done = a.result !== undefined;
    if (agent === 'claudecode') {
      out.push(row('before_tool_call', tool, { tool_name: tool, tool_input: input }));
      if (done) out.push(row('after_tool_call', tool, { tool_name: tool, tool_input: input, tool_response: a.result, duration_ms: 20 }));
    } else if (agent === 'codex') {
      out.push(row('pre_tool_use', tool, { tool_name: tool, tool_input: input }));
      if (done) out.push(row('post_tool_use', tool, { tool_name: tool, tool_input: input, tool_response: a.result, 'agentguard.duration_ms': 20 }));
    } else if (agent === 'hermes') {
      out.push(row('pre_tool_call', tool, { tool_name: tool, args: input }));
      if (done) out.push(row('post_tool_call', tool, { tool_name: tool, args: input, result: a.result }));
    } else {
      out.push(row('before_tool_call', tool, { toolName: tool, params: input }));
      if (done) out.push(row('after_tool_call', tool, { toolName: tool, params: input, result: a.result, durationMs: 20 }));
    }
  }
  return out;
}

/** A client for the SQL-over-HTTP port, as the other live checks use it. */
export function client(env = process.env) {
  const url = (env.TIMEPLUS_URL || 'http://localhost:8123').replace(/\/$/, '');
  const headers = { Authorization: 'Basic ' + Buffer.from((env.TIMEPLUS_USER || 'default') + ':' + (env.TIMEPLUS_PASSWORD || '')).toString('base64') };
  const post = async (sql, body = '') => {
    const res = await fetch(url + '/?query=' + encodeURIComponent(sql), { method: 'POST', body: body || undefined, headers });
    const text = await res.text();
    if (!res.ok) throw new Error(text.trim() + '\n  in: ' + sql.slice(0, 300));
    return text;
  };
  const rows = async sql => (await post(sql + ' FORMAT JSONEachRow')).split('\n').filter(Boolean).map(l => JSON.parse(l));
  const db = env.TIMEPLUS_DB || 'ag';
  const insertHooks = lines => post(`INSERT INTO ${db}.agentguard_hook_events (${COLUMNS.join(', ')}) FORMAT JSONCompactEachRow`, lines.map(l => JSON.stringify(l)).join('\n'));
  return { post, rows, db, insertHooks };
}

// Made-up secrets of the right shape, put together here so that no file of the repository holds
// one in a single piece. A case names them as <<GHP>>, <<AKIA>>, ….
const body = 'q7Rk2Vm9Xc4Tz8Wb3Nf6Hj1Lp5Gd0SyAeUiOa';
export const FAKE = {
  GHP: 'gh' + 'p_' + body.slice(0, 36),
  AKIA: 'AK' + 'IA' + 'Q7RK2VM9XC4TZ8WB',
  SLACK: 'xo' + 'xb-' + '2048253971-' + body.slice(0, 24),
  ANT: 'sk-' + 'ant-' + 'api03-' + body + body.slice(0, 20),
  PW: 'hG7kq2Lm9xTz',
  PEM: '-----BEGIN ' + 'PRIVATE KEY-----\nMIIEvQIBADANBgkqhkiG9w0BAQEFAASCBKcwggSjAgEAAoIBAQC7' + body + '\n-----END ' + 'PRIVATE KEY-----',
};
/** The actions of a case with every <<NAME>> replaced by its made-up secret. */
export const withFakes = actions => JSON.parse(JSON.stringify(actions).replace(/<<([A-Z]+)>>/g, (all, name) => JSON.stringify(FAKE[name] ?? all).slice(1, -1)));
