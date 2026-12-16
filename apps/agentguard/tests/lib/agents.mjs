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
    // Claude Code and Codex name a call: the same id on the row before it and the row after it.
    const tool_use_id = `call_${step}_${session.slice(-12)}`;
    if (agent === 'claudecode') {
      out.push(row('before_tool_call', tool, { tool_name: tool, tool_input: input, tool_use_id }));
      if (done) out.push(row('after_tool_call', tool, { tool_name: tool, tool_input: input, tool_use_id, tool_response: a.result, duration_ms: 20 }));
    } else if (agent === 'codex') {
      out.push(row('pre_tool_use', tool, { tool_name: tool, tool_input: input, tool_use_id }));
      if (done) out.push(row('post_tool_use', tool, { tool_name: tool, tool_input: input, tool_use_id, tool_response: a.result, 'agentguard.duration_ms': 20 }));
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

/**
 * A client for the live checks, on either HTTP surface of Timeplus: the SQL port of timeplusd
 * (TIMEPLUS_URL=http://localhost:8123, the default) or the REST API of the console (an https URL or
 * port 8000, or TIMEPLUS_API=rest), which is all a hosted workspace exposes.
 *   rows(sql)                     the rows of a bounded SELECT, as objects
 *   post(sql)                     a statement without a result (INSERT … VALUES, DELETE)
 *   insert(stream, columns, rows) rows as arrays, in the order of `columns`
 */
export function client(env = process.env) {
  const url = (env.TIMEPLUS_URL || 'http://localhost:8123').replace(/\/$/, '');
  const rest = env.TIMEPLUS_API ? env.TIMEPLUS_API === 'rest' : /^https:|:8000$/.test(url);
  const ws = env.TIMEPLUS_WORKSPACE || 'default', db = env.TIMEPLUS_DB || 'ag';
  const headers = { Authorization: 'Basic ' + Buffer.from((env.TIMEPLUS_USER || 'default') + ':' + (env.TIMEPLUS_PASSWORD || '')).toString('base64') };
  const send = async (target, init, what) => {
    const res = await fetch(target, init);
    const text = await res.text();
    if (!res.ok) throw new Error(text.trim().slice(0, 600) + '\n  in: ' + what.slice(0, 300));
    return text;
  };
  let post, rows, insert;
  if (rest) {
    // The query API answers with server-sent events: the header, then batches of rows.
    const run = async sql => {
      const text = await send(`${url}/${ws}/api/v1beta2/queries`, { method: 'POST', body: JSON.stringify({ sql }), headers: { ...headers, 'Content-Type': 'application/json', Accept: 'text/event-stream' } }, sql);
      let header = []; const out = [];
      for (const block of text.split(/\n\n+/)) {
        const event = (block.match(/^event: ?(.*)$/m) || [])[1] || 'message';
        const data = block.split('\n').filter(l => l.startsWith('data:')).map(l => l.slice(5).trimStart()).join('\n');
        if (!data) continue;
        let parsed; try { parsed = JSON.parse(data); } catch { continue; }
        if (event === 'query') { if (parsed.status === 'failed') throw new Error((parsed.message || 'query failed') + '\n  in: ' + sql.slice(0, 300)); header = ((parsed.result || {}).header || []).map(h => h.name); }
        else if (event === 'message' && Array.isArray(parsed)) out.push(...parsed);
        else if (event === 'error') throw new Error(data.slice(0, 600) + '\n  in: ' + sql.slice(0, 300));
      }
      return out.map(r => Object.fromEntries(header.map((name, i) => [name, r[i]])));
    };
    post = run; rows = run;
    insert = async (stream, columns, list) => {
      for (let i = 0; i < list.length; i += 500) {
        await send(`${url}/${ws}/api/v1beta2/streams/${stream}/ingest?db=${db}`, { method: 'POST', headers: { ...headers, 'Content-Type': 'application/json' }, body: JSON.stringify({ columns, data: list.slice(i, i + 500).map(r => [...r]) }) }, 'ingest ' + stream);
      }
    };
  } else {
    post = (sql, body = '') => send(url + '/?query=' + encodeURIComponent(sql), { method: 'POST', body: body || undefined, headers }, sql);
    rows = async sql => (await post(sql + ' FORMAT JSONEachRow')).split('\n').filter(Boolean).map(l => JSON.parse(l));
    insert = (stream, columns, list) => post(`INSERT INTO ${db}.${stream} (${columns.join(', ')}) FORMAT JSONCompactEachRow`, list.map(l => JSON.stringify(l)).join('\n'));
  }
  const insertHooks = lines => insert('agentguard_hook_events', COLUMNS, lines);
  return { post, rows, insert, db, insertHooks, rest };
}

// Every stream a test session leaves rows in, with the column that holds the session id.
const SESSION_STREAMS = ['agentguard_security_events', 'agentguard_threats', 'agentguard_secret_flows', 'agentguard_installs', 'agentguard_outside_content',
  'agentguard_session_source', 'agentguard_session_marked_source', 'agentguard_session_prompt', 'agentguard_session_page', 'agentguard_tool_event', 'agentguard_action', 'agentguard_pattern_match', 'agentguard_finding', 'agentguard_cim_event',
  'agentguard_cim_metrics', 'agentguard_session_agents', 'agentguard_skills', 'agentguard_memory_ops', 'agentguard_hook_events'];

/**
 * Removes what a live check wrote: the rows of its sessions (ids that start with `prefix`) in
 * every stream, findings and threats included, and the settings rows it added (`settings`: SQL
 * conditions on agentguard_rule_config). The views work a little behind the writes, so it waits
 * first and deletes twice. Returns the number of finding rows that are left (0 when clean).
 * KEEP_TEST_DATA=1 leaves everything in place, to look at it in the pages.
 */
export async function cleanup({ post, rows, db }, prefix, settings = [], env = process.env) {
  if (env.KEEP_TEST_DATA) return -1;
  if (!/^[a-z]+-[a-z0-9]{6,}$/.test(prefix)) throw new Error('cleanup needs the tag of one run, got ' + prefix);
  const sweep = async () => {
    for (const stream of SESSION_STREAMS) {
      try { await post(`DELETE FROM ${db}.${stream} WHERE session_id LIKE '${prefix}-%'`); } catch { /* a stream of another version, or without the column */ }
    }
    for (const cond of settings) await post(`DELETE FROM ${db}.agentguard_rule_config WHERE ${cond}`);
  };
  await new Promise(r => setTimeout(r, 3000));
  await sweep();
  await new Promise(r => setTimeout(r, 4000));
  await sweep();
  let left = 0;
  for (let i = 0; i < 20; i++) {
    const [a] = await rows(`SELECT count() AS n FROM table(${db}.agentguard_security_events) WHERE session_id LIKE '${prefix}-%'`);
    const [b] = await rows(`SELECT count() AS n FROM table(${db}.agentguard_threats) WHERE session_id LIKE '${prefix}-%'`);
    left = Number(a.n) + Number(b.n);
    if (!left) break;
    await new Promise(r => setTimeout(r, 1000));
  }
  return left;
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
