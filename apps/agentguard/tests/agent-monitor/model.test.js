import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Fleet, byTime, toolType, mcpServer, sortTypes, stateOf, turnsOf, spansOf, foldRows, buckets, heat, heatAt, median, contextOf, newTokens, BUCKET_MS } from '../../web/agent-monitor/src/model.js';
import { eventsSQL, metricsSQL, hooksSQL, detailSQL, validSession } from '../../web/agent-monitor/src/queries.js';
import { mmss, dur, tok, pct, esc, span, axis } from '../../web/agent-monitor/src/fmt.js';
import { visible, MAX_LANES } from '../../web/agent-monitor/src/monitor.js';
import { pretty, detailOf } from '../../web/agent-monitor/src/trace.js';

const T = 1800000000000, S = 'sess-1';
const ev = (dt, event_type, more = {}) => ({ ts: T + dt, event_type, session_id: S, agent_type: 'claudecode', agent_id: 'host.local', cwd: '/w/payments-api', ...more });
const call = (dt, id, tool, arg, more) => ev(dt, 'tool_invoke', { call_id: id, tool_name: tool, tool_arg: arg, ...more });
const done = (dt, id, tool, ms, more) => ev(dt, 'tool_complete', { call_id: id, tool_name: tool, tool_duration_ms: ms, tool_success: true, raw_hook_name: 'after_tool_call', ...more });
const llm = (dt, v, more = {}) => Object.entries({ 'llm.call': 1, 'llm.latency_ms': 2000, 'llm.input_tokens': 10, 'llm.output_tokens': 100, 'llm.cache_read_tokens': 50000, 'llm.cache_write_tokens': 500, ...v })
  .map(([metric_name, metric_value]) => ({ ts: T + dt, session_id: S, agent_type: 'claudecode', metric_name, metric_value, model: 'claude-x', provider: 'anthropic', side: '', ...more }));
function fleet(rows, metrics = []) { const f = new Fleet(); [...rows].sort(byTime).forEach(r => f.event(r)); metrics.flat().forEach(r => f.metric(r)); return f; }

test('tool types follow the Agent Rooms mapping, with MCP split by server', () => {
  assert.equal(toolType('Bash'), 'Terminal'); assert.equal(toolType('Read'), 'Local file'); assert.equal(toolType('WebFetch'), 'Search');
  assert.equal(toolType('Task'), 'Sub-agent'); assert.equal(toolType('TodoWrite'), 'Other');
  assert.equal(toolType('mcp__github__create_pr'), 'MCP · github'); assert.equal(toolType('mcp__plugin_playwright_playwright__browser_click'), 'MCP · playwright_playwright');
  assert.equal(toolType('shell', 'rg TODO src', 'codex'), 'Local file'); assert.equal(toolType('shell', 'npm test', 'codex'), 'Terminal');
  assert.equal(mcpServer('mcp__claude_ai_Slack__send'), 'Slack');
  assert.deepEqual(sortTypes(['Other', 'MCP · zeta', 'Local file', 'MCP · alpha', 'Terminal', 'Terminal']), ['Terminal', 'Local file', 'MCP · alpha', 'MCP · zeta', 'Other']);
});

test('a tool call is one span from invoke to complete, matched by call id', () => {
  const f = fleet([ev(0, 'session_start'), ev(100, 'user_input', { user_message: 'run the tests' }), call(1000, 'a', 'Bash', 'npm test'), call(1100, 'b', 'Read', '/w/x/src/a.ts'),
    done(1500, 'b', 'Read', 380), done(9000, 'a', 'Bash', 7900, { raw_hook_name: 'tool_call_failure', tool_success: false })]);
  const s = f.sessions.get(S);
  assert.equal(s.name, 'payments-api · sess-1'); assert.equal(s.agent, 'Claude Code'); assert.equal(s.host, 'host');
  assert.deepEqual(s.tools.map(c => [c.tool, c.start - T, c.end - T, c.ms, c.ok, c.type]), [['Bash', 1000, 9000, 7900, false, 'Terminal'], ['Read', 1100, 1500, 380, true, 'Local file']]);
  assert.equal(s.open.size, 0);
  assert.deepEqual(s.events.slice(-2).map(e => e.type), ['tool_complete', 'tool_call_failure']);
});

test('a row delivered twice changes nothing', () => {
  const rows = [ev(100, 'user_input', { user_message: 'hi' }), call(1000, 'a', 'Bash', 'ls'), done(1500, 'a', 'Bash', 500)];
  const f = fleet(rows); rows.forEach(r => f.event(r)); llm(2000, {}).concat(llm(2000, {})).forEach(r => f.metric(r));
  const s = f.sessions.get(S);
  assert.equal(s.tools.length, 1); assert.equal(s.prompts.length, 1); assert.equal(s.llm.length, 1);
});

test('state is inferred: operating, thinking, waiting on user, idle', () => {
  const st = (rows, at) => { const f = fleet(rows); const x = stateOf(f.sessions.get(S), T + at); return [x.state, x.since - T]; };
  const base = [ev(0, 'user_input', { user_message: 'go' })];
  assert.deepEqual(st(base, 5000), ['Thinking', 0]);
  assert.deepEqual(st([...base, call(1000, 'a', 'Bash', 'sleep 900')], 600000), ['Operating', 1000], 'a long call is still operating after ten quiet minutes');
  assert.deepEqual(st([...base, call(1000, 'a', 'Bash', 'ls'), done(1200, 'a', 'Bash', 200)], 5000), ['Thinking', 1200]);
  assert.deepEqual(st([...base, call(1000, 'a', 'Bash', 'ls'), done(1200, 'a', 'Bash', 200)], 200000), ['Idle', 1200], 'no events for two minutes');
  assert.deepEqual(st([...base, ev(3000, 'llm_response', { assistant_message: 'Done.' })], 4000), ['Idle', 3000]);
  assert.deepEqual(st([...base, ev(3000, 'llm_response', { assistant_message: 'Which one do you want?' })], 4000), ['Waiting on user', 3000]);
  assert.deepEqual(st([...base, ev(2000, 'permission_request', { tool_name: 'Bash' })], 9000), ['Waiting on user', 2000]);
  assert.deepEqual(st([...base, ev(2000, 'permission_request', { tool_name: 'Bash' }), call(2500, 'a', 'Bash', 'ls')], 3000), ['Operating', 2500], 'the user answered');
  assert.deepEqual(st([...base, call(1000, 'q', 'AskUserQuestion', '', { ask_text: 'Overwrite it?' })], 9000), ['Waiting on user', 1000]);
  assert.deepEqual(st([...base, ev(2000, 'notification', { note: 'Claude is waiting for your input' })], 9000), ['Waiting on user', 2000]);
  assert.deepEqual(st([...base, call(1000, 'a', 'Bash', 'ls'), ev(5000, 'session_end')], 6000), ['Idle', 5000]);
});

test('a call left open when the turn ends is closed without a result', () => {
  const f = fleet([ev(0, 'user_input', { user_message: 'a' }), call(1000, 'a', 'Bash', 'x'), ev(5000, 'user_input', { user_message: 'b' })]);
  const c = f.sessions.get(S).tools[0];
  assert.deepEqual([c.end - T, c.lost, c.ok], [5000, true, null]);
});

test('a call whose start lies before the loaded range gets its start from its duration', () => {
  const c = fleet([done(9000, 'z', 'Bash', 4000)]).sessions.get(S).tools[0];
  assert.deepEqual([c.start - T, c.end - T], [5000, 9000]);
});

test('LLM calls are grouped from metric rows; context and new tokens per call', () => {
  const f = fleet([ev(0, 'user_input', { user_message: 'go' })], [llm(5000, {}), llm(3000, { 'llm.cache_read_tokens': 250000 }), llm(4000, {}, { side: 'true' })]);
  const s = f.sessions.get(S);
  assert.deepEqual(s.llm.map(c => c.ts - T), [3000, 4000, 5000], 'kept in time order whatever the arrival order');
  const c = s.llm[2];
  assert.deepEqual([c.ms, c.in, c.out, c.cr, c.cw, c.model, c.side], [2000, 10, 100, 50000, 500, 'claude-x', false]);
  assert.equal(contextOf(s, c), 50510); assert.equal(newTokens(c), 610);
  assert.equal(s.ctx, 50510, 'the latest call of the main agent'); assert.equal(s.ctxLimit, 1000000, '200k, then 1M once a call exceeded it'); assert.equal(s.model, 'claude-x');
  assert.equal(contextOf({ agentType: 'codex' }, c), 10, 'Codex counts cached tokens inside its input tokens');
});

test('a turn runs from one prompt to the next; earlier activity is turn 0', () => {
  const f = fleet([call(0, 'a', 'Bash', 'ls'), done(500, 'a', 'Bash', 500), ev(10000, 'user_input', { user_message: 'one' }), call(11000, 'b', 'Read', '/a'), done(11100, 'b', 'Read', 100),
    ev(15000, 'llm_response', { assistant_message: 'ok' }), ev(20000, 'user_input', { user_message: 'two' }), call(21000, 'c', 'Bash', 'x')], [llm(10900, {}), llm(20900, {})]);
  const s = f.sessions.get(S), now = T + 30000, turns = turnsOf(s, now);
  assert.deepEqual(turns.map(t => [t.n, t.start - T, t.end - T]), [[0, 0, 10000], [1, 10000, 20000], [2, 20000, 30000]]);
  assert.equal(turns[1].prompt.reply, 'ok');
  assert.deepEqual(spansOf(s, turns[1], now, false).map(x => x.kind), ['user', 'llm', 'tool']);
  const last = spansOf(s, turns[2], now, true);
  assert.deepEqual(last.map(x => [x.kind, !!x.running]), [['user', false], ['llm', false], ['tool', true]]);
  assert.equal(last[2].end, now, 'a running call grows to now');
  assert.deepEqual(spansOf(s, turns[0], now, false).map(x => x.kind), ['tool']);
});

test('three or more calls to the same tool in a row fold, LLM calls in between allowed', () => {
  const sp = (kind, tool, i) => ({ kind, id: kind[0] + i, start: i, end: i + 1, ref: { tool } });
  const spans = [sp('user', '', 0), sp('llm', '', 1), sp('tool', 'Read', 2), sp('llm', '', 3), sp('tool', 'Read', 4), sp('tool', 'Read', 5), sp('llm', '', 6), sp('tool', 'Bash', 7), sp('tool', 'Bash', 8)];
  const rows = foldRows(spans);
  assert.deepEqual(rows.map(r => r.group ? 'group×' + r.spans.length : r.span.id), ['u0', 'l1', 'group×3', 'l6', 't7', 't8']);
  assert.equal(rows[2].all.length, 4, 'the LLM call between them is inside the group');
  const open = foldRows(spans, new Set([rows[2].key]));
  assert.deepEqual(open.map(r => r.group ? 'G' : (r.member ? '+' : '') + r.span.id), ['u0', 'l1', 'G', '+t2', '+l3', '+t4', '+t5', 'l6', 't7', 't8']);
});

test('buckets, heat steps and median', () => {
  const now = 100 * BUCKET_MS + 5000;
  assert.deepEqual(buckets([now, now - BUCKET_MS, now - BUCKET_MS - 1, now - 10 * BUCKET_MS, now + BUCKET_MS], now, 3), [0, 2, 1]);
  assert.deepEqual([0, 1, 2, 3, 4, 7, 8, 15, 16].map(heat), [0, 1, 2, 2, 3, 3, 4, 4, 5]);
  assert.deepEqual(buckets([10, 70, 130, 190], 190, 3, 60), [1, 1, 1], 'any bucket size');
  assert.deepEqual([heatAt(0, 720000), heatAt(1, 720000), heatAt(96, 720000), heatAt(4, 15000)], [0, 1, 3, 4], 'scaled to events per 30 seconds');
  assert.equal(median([]), 0); assert.equal(median([5, 1, 9]), 5); assert.equal(median([1, 3]), 2);
});

test('the monitor shows the most recently active sessions in a stable order', () => {
  const f = new Fleet(), now = T + 60000;
  for (let i = 0; i < MAX_LANES + 3; i++) f.event({ ts: T + i * 1000, event_type: 'user_input', session_id: 's' + String(i).padStart(2, '0'), agent_type: 'codex' });
  f.event({ ts: T - 3600000, event_type: 'user_input', session_id: 'old', agent_type: 'codex' });
  const v = visible(f, now);
  assert.equal(v.list.length, MAX_LANES); assert.equal(v.more, 3);
  assert.equal(v.list[0].id, 's03'); assert.ok(!v.list.some(s => s.id === 'old'), 'nothing in the window');
});

test('prune keeps the window', () => {
  const f = fleet([ev(0, 'user_input', { user_message: 'a' }), call(1000, 'a', 'Bash', 'x'), done(2000, 'a', 'Bash', 1000), call(900000, 'b', 'Bash', 'y')], [llm(1500, {}), llm(900500, {})]);
  f.prune(T + 600000);
  const s = f.sessions.get(S);
  assert.equal(s.tools.length, 1); assert.equal(s.llm.length, 1); assert.equal(s.llmKey.size, 1);
  f.sessions.get(S).open.clear(); f.prune(T + 9900000); assert.equal(f.sessions.size, 0);
});

test('queries: a range that ends now, a resumed stream, one session', () => {
  const from = 1700000000000, F = "to_datetime64(1700000000.000, 3, 'UTC')", L = "to_datetime64(1700001800.000, 3, 'UTC')";
  assert.ok(eventsSQL('ag', { from }).endsWith(`FROM ag.agentguard_cim_event WHERE event_type IN ('session_start', 'session_end', 'user_input', 'llm_response', 'tool_invoke', 'tool_complete', 'notification', 'permission_request') AND _tp_time > ${F}`));
  assert.ok(eventsSQL('ag', { from, after: from + 1800000 }).endsWith(`AND _tp_time > ${L}`), 'a resumed stream starts after the last row seen');
  assert.ok(eventsSQL('ag', { from, session: 'abc-1', bounded: true }).endsWith(`AND _tp_time > ${F} AND session_id = 'abc-1'`));
  assert.match(eventsSQL('ag', { from, bounded: true }), /FROM table\(ag\.agentguard_cim_event\) /);
  // Claude Code stores a turn's LLM calls when the turn ends: stored rows are also cut by the time of the call
  assert.ok(metricsSQL('ag', { from, bounded: true }).endsWith(`AND _tp_time > ${F} AND event_time > ${F}`));
  assert.ok(metricsSQL('ag', { from }).endsWith(`AND _tp_time > ${F}`));
  assert.match(metricsSQL('ag', { from }), /'llm\.latency_ms'/); assert.match(hooksSQL('ag', { from }), /'pre_compact', 'post_compact'/);
  assert.throws(() => eventsSQL('ag; DROP', { from })); assert.throws(() => eventsSQL('ag', { from, session: "x' OR '1'='1" })); assert.throws(() => eventsSQL('ag', {}));
  assert.ok(validSession('9f9d6093-7533-4bef-a293-80015bce6560')); assert.ok(!validSession("a'b")); assert.ok(!validSession(''));
  const sql = detailSQL('ag', 'abc', { tool: "it's", callId: 'toolu_1', start: T, end: T + 1000 });
  assert.match(sql, /tool_name = 'it\\'s'/); assert.match(sql, /tool_use_id'\) = 'toolu_1'/); assert.match(sql, /^SELECT .* FROM table\(ag\.agentguard_cim_event\)/);
  assert.doesNotMatch(detailSQL('ag', 'abc', { tool: 'Bash', callId: '', start: T, end: 0 }), /tool_use_id/);
});

test('span detail: tool, LLM call, prompt and folded group', () => {
  const f = fleet([ev(0, 'user_input', { user_message: 'go' }), call(1000, 'a', 'Bash', 'npm test'), done(3000, 'a', 'Bash', 2000, { raw_hook_name: 'tool_call_failure', tool_success: false }), call(4000, 'b', 'Bash', 'ls')], [llm(900, {})]);
  const s = f.sessions.get(S), now = T + 10000, spans = spansOf(s, turnsOf(s, now)[0], now, true);
  const ctx = { now, db: 'ag', lines: 3, load: () => ({ done: true, rows: [{ event_type: 'tool_invoke', raw_hook_name: 'before_tool_call', tool_input: '[{"command":"npm test"}]', input_chars: 24 }, { event_type: 'tool_complete', raw_hook_name: 'tool_call_failure', tool_result: 'exit 1', result_chars: 9000 }] }) };
  const d = k => detailOf({ key: k.id, span: k }, s, ctx);
  const failed = d(spans[2]);
  assert.equal(failed.status, 'Failed · 2.0 s'); assert.equal(failed.tone, 'bad'); assert.equal(failed.input, '{\n  "command": "npm test"\n}'); assert.match(failed.output, /^exit 1\n… 8,994 more characters$/);
  assert.deepEqual(failed.fields.find(x => x[0] === 'raw_hook_name'), ['raw_hook_name', 'before_tool_call → tool_call_failure']);
  const running = d(spans[3]); assert.equal(running.status, 'Running · 0:06'); assert.equal(running.output, 'Waiting for the call to return…');
  assert.match(d(spans[1]).title, /^LLM call · claude-x/); assert.match(d(spans[1]).output, /Not reported per call/);
  assert.equal(d(spans[0]).input, 'go');
  const g = detailOf({ group: true, spans: [spans[2], spans[3]], all: [spans[2], spans[3]] }, s, ctx);
  assert.equal(g.title, 'Bash ×2'); assert.match(g.status, /1 failed/); assert.equal(g.input, 'npm test   (failed)\nls   (running)');
  assert.equal(pretty('not json'), 'not json');
});

test('formatting', () => {
  assert.deepEqual([mmss(7000), mmss(383000), mmss(3729000)], ['0:07', '6:23', '1:02:09']);
  assert.deepEqual([dur(412), dur(3200), dur(125000), dur(3840000)], ['412 ms', '3.2 s', '2 min 5 s', '1 h 4 min']);
  assert.deepEqual([tok(380), tok(41280), tok(520000), tok(1200000)], ['380', '41.3k', '520k', '1.2M']);
  assert.deepEqual([span(15000), span(1800000), span(21600000), span(180000)], ['15 s', '30 min', '6 h', '3 min']);
  assert.deepEqual(axis(1800000, 6), ['−30 min', '−25', '−20', '−15', '−10', '−5']); assert.deepEqual(axis(120000, 4), ['−120 s', '−90', '−60', '−30']); assert.equal(axis(86400000, 6)[0], '−24 h');
  assert.deepEqual([span(259200000), span(604800000), span(604800000 / 60)], ['3 d', '7 d', '2.8 h']); assert.deepEqual(axis(604800000, 7), ['−7 d', '−6', '−5', '−4', '−3', '−2', '−1']); assert.equal(axis(259200000, 6)[1], '−2.5');
  assert.equal(pct(0.1234), '12.3%'); assert.equal(pct(7), '100%'); assert.equal(esc('<a href="x">'), '&lt;a href=&quot;x&quot;&gt;');
});

// The page shares code and fonts with Agent Rooms by relative path (same app, same origin), and may load nothing else.
test('the bundle only references files that exist, in its own directory or in agent-rooms', () => {
  const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '../../web'), dir = path.join(root, 'agent-monitor');
  const files = ['index.html', ...fs.readdirSync(path.join(dir, 'src')).map(f => 'src/' + f)];
  let shared = 0;
  for (const f of files) {
    const text = fs.readFileSync(path.join(dir, f), 'utf8');
    for (const m of text.matchAll(/(?:from\s+|import\s+|src=|url\()\s*["']([^"']+)["']/g)) {
      const target = path.resolve(path.dirname(path.join(dir, f)), m[1]);
      assert.ok(target.startsWith(dir + path.sep) || target.startsWith(path.join(root, 'agent-rooms') + path.sep), `${f}: ${m[1]} leaves the two bundles`);
      assert.ok(fs.existsSync(target), `${f}: ${m[1]} does not exist`);
      if (!target.startsWith(dir + path.sep)) shared++;
    }
    assert.doesNotMatch(text, /https?:\/\/(?!www\.w3\.org)/, `${f} names another host`);
  }
  assert.ok(shared >= 5, 'the query client, mapping, context helper and fonts are shared');
  assert.doesNotMatch(fs.readFileSync(path.join(dir, 'index.html'), 'utf8'), /<script(?![^>]*\bsrc=)|\son[a-z]+=/, 'no inline script or handler (blocked by the content security policy)');
});
