import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { timeScale, bucketColumns } from '../../web/agent-monitor/src/scale.js';
import { fleetBuckets, weightedMedian } from '../../web/agent-monitor/src/model.js';
import { lastTurnSQL, sessionBucketsSQL, toolBucketsSQL, llmBucketsSQL, contextSQL } from '../../web/agent-monitor/src/queries.js';
import { Fleet, byTime, toolType, mcpServer, sortTypes, stateOf, turnsOf, spansOf, foldRows, buckets, heat, heatAt, median, contextOf, newTokens, BUCKET_MS } from '../../web/agent-monitor/src/model.js';
import { eventsSQL, metricsSQL, hooksSQL, detailSQL, llmDetailSQL, validSession } from '../../web/agent-monitor/src/queries.js';
import { mmss, dur, tok, pct, esc, span, axis } from '../../web/agent-monitor/src/fmt.js';
import { visible, laneSteps, MAX_LANES } from '../../web/agent-monitor/src/monitor.js';
import { pretty, detailOf, llmResponse } from '../../web/agent-monitor/src/trace.js';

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

// One model request as mv_cim_claudecode_v4 writes it: an llm_response row at the time of the response.
const callRow = (dt, asked = [], more = {}) => ev(dt, 'llm_response', { raw_hook_name: 'llm_call', assistant_message: '', asked: asked.length ? JSON.stringify(asked) : '', side: 'false', ...more });

test('an llm_response row of one model request is not the end of a turn', () => {
  // Claude Code: the rows of a turn's requests arrive after the reply, stamped with their own times
  const rows = [ev(0, 'user_input', { user_message: 'go' }), call(2000, 'a', 'Bash', 'ls'), done(3000, 'a', 'Bash', 1000), ev(6000, 'llm_response', { raw_hook_name: 'llm_output', assistant_message: 'Done.' })];
  const f = fleet(rows), s = f.sessions.get(S);
  f.event(callRow(1900, ['a'])); f.event(callRow(5900));
  assert.equal(s.prompts[0].reply, 'Done.', 'the reply of the turn is kept');
  assert.deepEqual([stateOf(s, T + 7000).state, s.lastTs - T, s.events.filter(e => e.type === 'llm_response').length], ['Idle', 6000, 1]);
  assert.equal(s.ticks.length, 6, 'a model request counts as activity');
  // while a call is running, a late row does not close it
  const g = fleet([ev(0, 'user_input', { user_message: 'go' }), call(2000, 'a', 'Agent', 'explore')]), t = g.sessions.get(S);
  g.event(callRow(1500, ['x'], { side: 'true' }));
  assert.deepEqual([stateOf(t, T + 3000).state, t.open.size], ['Operating', 1]);
  // Codex: the row of a request comes as it ends, and the turn goes on until `stop`
  const c = fleet([ev(0, 'user_input', { user_message: 'go', agent_type: 'codex' }), ev(1000, 'llm_response', { raw_hook_name: 'post_model_request', agent_type: 'codex' })]);
  assert.equal(stateOf(c.sessions.get(S), T + 2000).state, 'Thinking');
});

test('a tool call comes under the LLM call that asked for it', () => {
  // two requests of the main agent; the first asks for two calls, and a sub-agent request (same ms as nothing else) asks for one
  const rows = [ev(0, 'user_input', { user_message: 'go' }), call(1100, 'a', 'Read', 'a.js'), call(1150, 'b', 'Agent', 'explore'), done(1300, 'a', 'Read', 200),
    call(1600, 'c', 'Grep', 'x', { sub_id: 'sub1', sub_name: 'Explore' }), done(1700, 'c', 'Grep', 100, { sub_id: 'sub1' }), done(2500, 'b', 'Agent', 1350), call(4100, 'd', 'Bash', 'ls'), call(4200, 'e', 'Bash', 'pwd')];
  const f = fleet(rows, [llm(1000, { 'llm.latency_ms': 900 }), llm(1500, { 'llm.latency_ms': 200 }, { side: 'true' }), llm(4000, { 'llm.latency_ms': 1000 })]), s = f.sessions.get(S), now = T + 5000;
  const flat = spansOf(s, turnsOf(s, now)[0], now, true);
  assert.ok(flat.every(x => !x.parent), 'nothing is linked before the rows of the requests are in');
  [callRow(1000, ['a', 'b']), callRow(1500, ['c'], { side: 'true' }), callRow(4000, ['d'])].forEach(r => f.event(r)); f.event(callRow(1000, ['a', 'b'])); // one delivered twice
  const spans = spansOf(s, turnsOf(s, now)[0], now, true), id = k => k.kind === 'llm' ? 'llm' + (k.ref.ts - T) : k.kind === 'tool' ? k.ref.callId : 'user';
  assert.deepEqual(spans.map(id), ['user', 'llm1000', 'a', 'b', 'llm1500', 'c', 'llm4000', 'd', 'e']);
  assert.deepEqual(spans.map(k => k.parent ? id(spans.find(x => x.id === k.parent)) : ''), ['', '', 'llm1000', 'llm1000', '', 'llm1500', '', 'llm4000', '']); // `e` was asked for by a request not reported yet
  assert.deepEqual(spans[1].asks.map(id), ['a', 'b']);
  f.prune(T + 1200); assert.deepEqual([...s.asked.keys()], ['c', 'd'], 'links older than the window are dropped');
});

test('what an LLM call answered: text, tool calls, and what a row can lack', () => {
  const s = { agentType: 'claudecode' }, c = { ts: T, side: false }, of = (row, extra) => llmResponse(c, s, { done: true, rows: row ? [row] : [], ...extra });
  const full = { stop_reason: 'tool_use', message_id: 'msg_1', text: 'I will read the file first.', text_chars: '27', tool_names: '["Read", "Bash"]', tool_ids: '["toolu_1", "toolu_2"]', thinking_tokens: '375', thinking_ms: '3867',
    effort: 'medium', thinking: 'adaptive', max_tokens: '128000', query_source: 'repl_main_thread', write_1h: '1265', write_5m: '0', sub_name: '' };
  const a = of(full);
  assert.deepEqual([a.text, a.asked], ['I will read the file first.', 'Read   toolu_1\nBash   toolu_2']);
  assert.deepEqual(a.fields, [['stop_reason', 'tool_use'], ['response.tool_calls', 'Read, Bash'], ['response.text_chars', '27'], ['response.thinking', '375 tokens · 3.9 s'],
    ['request', 'effort medium · thinking adaptive · max 128,000 tokens'], ['request.query_source', 'repl_main_thread'], ['cache write, 1 h / 5 min', '1,265 / 0'], ['message_id', 'msg_1']]);
  assert.match(of({ ...full, text: 'abc', text_chars: '9000' }).text, /^abc\n… 8,997 more characters$/, 'a cut text says how much is missing');
  assert.equal(of({ ...full, text: '完成 😀', text_chars: '4' }).text, '完成 😀', 'characters, not UTF-16 units (#161)');
  assert.equal(of({ ...full, text: '', text_chars: '0', tool_names: '["Bash"]', tool_ids: '["t"]' }).text, '(no text: the response is tool calls only)');
  assert.match(of({ ...full, text: '', text_chars: '812' }).text, /AGENTGUARD_LLM_CONTENT=false. The response had 812 characters/);
  const old = of({ stop_reason: 'end_turn', message_id: 'm', text: '', text_chars: '', tool_names: '', tool_ids: '' });
  assert.match(old.text, /plugin older than 0\.9\.0/); assert.equal(old.asked, null); assert.deepEqual(old.fields, [['stop_reason', 'end_turn']]);
  assert.match(of(null).text, /no llm_call row/); assert.equal(llmResponse(c, s, { done: false }).text, 'Loading…'); assert.match(of(null, { error: 'boom' }).text, /Could not load: boom/);
  assert.equal(llmResponse(c, { agentType: 'openclaw', agent: 'OpenClaw' }, {}).text, 'OpenClaw does not report what the model answered in each call. The reply of the turn is shown with its prompt.');
  const sql = llmDetailSQL('ag', S, { ts: T + 0.4, side: true });
  assert.match(sql, /FROM table\(ag\.agentguard_hook_events\) WHERE hook_name = 'llm_call' AND session_id = 'sess-1' AND _tp_time >= to_datetime64\(1799999999\.000, 3, 'UTC'\) AND to_unix_timestamp64_milli\(event_time\) = 1800000000000 AND json_value\(event_data, '\$\.is_sidechain'\) = 'true' LIMIT 1$/);
  assert.match(llmDetailSQL('ag', S, { ts: T, side: false }), /is_sidechain'\) != 'true' LIMIT 1$/);
  assert.throws(() => llmDetailSQL('ag', "x' OR 1=1", c));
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
  // #169: the viewer can ask for more lanes
  const w = visible(f, now, undefined, MAX_LANES * 2); assert.equal(w.list.length, MAX_LANES + 3); assert.equal(w.more, 0);
  assert.equal(laneSteps(2, 0), null, 'nothing to say when every session has a lane');
  assert.deepEqual(laneSteps(12, 3), { text: '12 of 15 sessions shown, the most recently active. The figures above and "Calls by kind" count all of them.', add: 3, fewer: false });
  assert.deepEqual([laneSteps(12, 40).add, laneSteps(24, 28).add, laneSteps(24, 28).fewer], [12, 12, true]);
  assert.deepEqual(laneSteps(15, 0), { text: 'All 15 sessions shown.', add: 0, fewer: true });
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

test('texts are cut and counted by characters, not bytes (#161)', async () => {
  const sql = detailSQL('ag', 'abc', { tool: 'Bash', callId: '', start: T, end: 0 });
  // the count reads the column (e.…), not the alias of the same name, which is the text already cut
  assert.match(sql, /substring_utf8\(tool_input, 1, 6000\) AS tool_input, length_utf8\(e\.tool_input\) AS input_chars/);
  assert.match(sql, /substring_utf8\(tool_result, 1, 6000\) AS tool_result, length_utf8\(e\.tool_result\) AS result_chars/);
  assert.match(sql, /FROM table\(ag\.agentguard_cim_event\) AS e WHERE/);
  // substring() and length() of a string count bytes: a cut can land inside a character
  const { readFile } = await import('node:fs/promises');
  const src = await readFile(new URL('../../web/agent-monitor/src/queries.js', import.meta.url), 'utf8');
  assert.doesNotMatch(src, /\bsubstring\(/); assert.doesNotMatch(src, /\blength\((tool_input|tool_result|user_message|assistant_message)\)/);
});

test('what a Codex LLM call answered (plugin 0.4.1), and the rows that have no response', () => {
  const s = { agentType: 'codex', agent: 'Codex' }, c = { ts: T, side: false }, of = (row, extra) => llmResponse(c, s, { done: true, rows: row ? [row] : [], ...extra });
  const full = { status: 'completed', error: '', attempt: '1', text: 'Running the tests.', text_chars: '18', tool_names: '["exec_command"]', tool_ids: '["call_1"]', phase: 'commentary', effort: 'medium', summary: 'auto', sub_name: '' };
  const a = of(full);
  assert.deepEqual([a.text, a.asked], ['Running the tests.', 'exec_command   call_1']);
  // no stop reason, thinking size or message id: the phase stands where Claude Code has the stop reason
  assert.deepEqual(a.fields, [['status', 'completed'], ['response.phase', 'commentary'], ['response.tool_calls', 'exec_command'], ['response.text_chars', '18'], ['request', 'effort medium · summary auto']]);
  const last = of({ ...full, attempt: '2', text: 'Done.', text_chars: '5', tool_names: '', tool_ids: '', phase: 'final_answer', summary: '', sub_name: 'explorer' });
  assert.deepEqual([last.asked, last.fields], ['(none)', [['status', 'completed · attempt 2'], ['sub-agent', 'explorer'], ['response.phase', 'final_answer'], ['response.tool_calls', 'none'], ['response.text_chars', '5'], ['request', 'effort medium']]]);
  assert.deepEqual(of({ ...full, phase: '', effort: '', summary: '' }).fields.map(x => x.join('=')), ['status=completed', 'response.phase=–', 'response.tool_calls=exec_command', 'response.text_chars=18'], 'phase and settings are optional');
  assert.match(of({ ...full, text: 'abc', text_chars: '9000' }).text, /^abc\n… 8,997 more characters$/);
  assert.equal(of({ ...full, text: '', text_chars: '0' }).text, '(no text: the response is tool calls only)');
  assert.equal(of({ ...full, text: '', text_chars: '0', tool_names: '', tool_ids: '' }).text, '(no text)');
  assert.match(of({ ...full, text: '', text_chars: '812' }).text, /AGENTGUARD_LLM_CONTENT=false. The response had 812 characters/);
  // a failed attempt, a row of an older plugin or one the plugin found no match for, and no row at all
  const failed = of({ status: 'failed', error: 'stream disconnected before completion', attempt: '1', text: '', text_chars: '', tool_names: '', tool_ids: '' });
  assert.equal(failed.text, 'This attempt failed, so it has no response: stream disconnected before completion. When Codex sends the request again, that is the next LLM call.');
  assert.deepEqual([failed.asked, failed.fields], [null, [['status', 'failed']]]);
  assert.match(of({ status: 'cancelled', error: '', text_chars: '' }).text, /^This attempt was cancelled, so it has no response\. /);
  const old = of({ status: 'completed', error: '', attempt: '1', text: '', text_chars: '', tool_names: '', tool_ids: '' });
  assert.match(old.text, /Codex plugin older than 0\.4\.1, the request is a compaction, or the plugin could not read the Codex session file/); assert.equal(old.asked, null);
  assert.match(of(null).text, /no post_model_request row/); assert.equal(llmResponse(c, s, { done: false }).text, 'Loading…');
  // the row is the llm_response of the request in the CIM stream; both exports are read
  const sql = llmDetailSQL('ag', S, { ts: T + 0.4, side: false }, 'codex');
  assert.match(sql, /FROM table\(ag\.agentguard_cim_event\) WHERE event_type = 'llm_response' AND raw_hook_name = 'post_model_request' AND session_id = 'sess-1' AND _tp_time >= to_datetime64\(1799999940\.000, 3, 'UTC'\) AND to_unix_timestamp64_milli\(event_time\) = 1800000000000 LIMIT 1$/);
  for (const part of ["json_value(raw_event_data, '$.response.text')", "json_extract_string(raw_event_data, 'agentguard.response.text')", "json_query(raw_event_data, '$.response.tool_calls[*].name')",
    "json_query(json_extract_string(raw_event_data, 'agentguard.response.tool_calls'), '$[*].id')", "json_extract_string(raw_event_data, 'codex.request.status')"]) assert.ok(sql.includes(part), part);
  assert.throws(() => llmDetailSQL('ag', "x' OR 1=1", c, 'codex'));
  // the events query reads the tool calls a response asked for from either export
  const events = eventsSQL('ag', { from: T });
  assert.ok(events.includes("json_query(raw_event_data, '$.response.tool_calls[*].id')") && events.includes("json_query(json_extract_string(raw_event_data, 'agentguard.response.tool_calls'), '$[*].id')"));
});

test('a Codex shell command comes under the LLM call of its agent that began before it', () => {
  // As a real session with plugin 0.4.1 has it: the response names the model's call (`call_…`), a shell command has an id of its own
  // (`exec-…`), one `exec` call runs several commands, a tool hook can come before the response row, and a sub-agent works in between.
  const cx = { agent_type: 'codex' }, sub = { ...cx, sub_id: 'sub1', sub_name: 'worker' };
  const resp = (dt, asked, more) => ev(dt, 'llm_response', { ...cx, raw_hook_name: 'post_model_request', assistant_message: '', asked: asked.length ? JSON.stringify(asked) : '', side: '', ...more });
  const rows = [ev(0, 'user_input', { ...cx, user_message: 'go' }),
    resp(2000, ['call_1']), call(1990, 'exec-a', 'Bash', 'wc -l x', cx), call(1990, 'exec-b', 'Bash', 'ls', cx), done(2100, 'exec-a', 'Bash', 100, cx), done(2100, 'exec-b', 'Bash', 100, cx), call(2200, 'exec-c', 'Bash', 'cat y', cx),
    resp(4000, ['call_2']), call(4100, 'call_2', 'spawn_agent', 'count', cx), done(4200, 'call_2', 'spawn_agent', 100, cx),
    resp(5000, ['call_3']), call(5050, 'call_3', 'wait_agent', '', cx),
    resp(6000, ['call_s'], sub), call(6100, 'exec-s', 'Bash', 'wc -w x', sub), done(6200, 'exec-s', 'Bash', 100, sub), resp(7000, [], sub),
    done(7100, 'call_3', 'wait_agent', 2050, cx), resp(8000, [])];
  const m = (dt, ms) => llm(dt, { 'llm.latency_ms': ms }, { agent_type: 'codex', model: 'gpt-x' });
  const f = fleet(rows, [m(2000, 1500), m(4000, 1500), m(5000, 900), m(6000, 800), m(7000, 700), m(8000, 800)]), s = f.sessions.get(S), now = T + 9000;
  const spans = spansOf(s, turnsOf(s, now)[0], now, true), name = k => k.kind === 'llm' ? 'llm' + (k.ref.ts - T) : k.kind === 'tool' ? k.ref.callId : 'user';
  assert.deepEqual(spans.map(k => name(k) + (k.parent ? ' < ' + name(spans.find(x => x.id === k.parent)) + (k.byTime ? ' by time' : '') : '')),
    ['user', 'llm2000', 'exec-a < llm2000 by time', 'exec-b < llm2000 by time', 'exec-c < llm2000 by time', 'llm4000', 'call_2 < llm4000', 'llm5000', 'call_3 < llm5000',
      'llm6000', 'exec-s < llm6000 by time', 'llm7000', 'llm8000']);
  // without a response (plugin older than 0.4.1) nothing is linked, and another agent's sessions are not linked by time
  const old = fleet(rows.map(r => ({ ...r, asked: '' })), [m(2000, 1500)]).sessions.get(S);
  assert.ok(spansOf(old, turnsOf(old, now)[0], now, true).every(k => !k.parent));
  const cc = fleet(rows.map(r => ({ ...r, agent_type: 'claudecode' })), [m(2000, 1500), m(6000, 800)]).sessions.get(S);
  assert.deepEqual(spansOf(cc, turnsOf(cc, now)[0], now, true).filter(k => k.byTime), []);
});

test('span detail: tool, LLM call, prompt and folded group', () => {
  const f = fleet([ev(0, 'user_input', { user_message: 'go' }), call(1000, 'a', 'Bash', 'npm test'), done(3000, 'a', 'Bash', 2000, { raw_hook_name: 'tool_call_failure', tool_success: false }), call(4000, 'b', 'Bash', 'ls')], [llm(900, {})]);
  const s = f.sessions.get(S), now = T + 10000, spans = spansOf(s, turnsOf(s, now)[0], now, true);
  const ctx = { now, db: 'ag', lines: 3, load: (c, kind) => kind === 'llm' ? { done: true, rows: [] } : ({ done: true, rows: [{ event_type: 'tool_invoke', raw_hook_name: 'before_tool_call', tool_input: '[{"command":"npm test"}]', input_chars: 24 }, { event_type: 'tool_complete', raw_hook_name: 'tool_call_failure', tool_result: 'exit 1', result_chars: 9000 }] }) };
  const d = k => detailOf({ key: k.id, span: k }, s, ctx);
  const failed = d(spans[2]);
  assert.equal(failed.status, 'Failed · 2.0 s'); assert.equal(failed.tone, 'bad'); assert.equal(failed.input, '{\n  "command": "npm test"\n}'); assert.match(failed.output, /^exit 1\n… 8,994 more characters$/);
  assert.deepEqual(failed.fields.find(x => x[0] === 'raw_hook_name'), ['raw_hook_name', 'before_tool_call → tool_call_failure']);
  // #161: the query counts characters, so the page must too. A text shown whole has no "more characters" line.
  const shown = (input, inChars, result, outChars) => detailOf({ key: spans[2].id, span: spans[2] }, s, { ...ctx, load: () => ({ done: true, rows: [{ event_type: 'tool_invoke', tool_input: input, input_chars: inChars }, { event_type: 'tool_complete', tool_result: result, result_chars: outChars }] }) });
  const whole = shown('echo 字节', 7, '• tabId 1 😀', 11);
  assert.equal(whole.input, 'echo 字节'); assert.equal(whole.output, '• tabId 1 😀', 'an emoji is one character, as length_utf8 counts it');
  const part = shown('字节', 10, '😀😀', 5);
  assert.equal(part.input, '字节\n… 8 more characters'); assert.equal(part.output, '😀😀\n… 3 more characters');
  const running = d(spans[3]); assert.equal(running.status, 'Running · 0:06'); assert.equal(running.output, 'Waiting for the call to return…');
  assert.match(d(spans[1]).title, /^LLM call · claude-x/); assert.match(d(spans[1]).note, /has no llm_call row/); assert.deepEqual([d(spans[1]).inLabel, d(spans[1]).outLabel], ['', ''], 'no box for a response that was not reported');
  assert.equal(d(spans[0]).input, 'go');
  // a Codex attempt that failed says so in the status line
  const cx = { ...s, agentType: 'codex' }, attempt = status => detailOf({ key: spans[1].id, span: spans[1] }, cx, { ...ctx, load: () => ({ done: true, rows: [{ status, error: 'boom', text_chars: '' }] }) });
  assert.deepEqual([attempt('failed').status.split(' · ')[0], attempt('failed').tone, attempt('completed').status.split(' · ')[0], attempt('completed').tone], ['Failed', 'bad', 'Completed', '']);
  const g = detailOf({ group: true, spans: [spans[2], spans[3]], all: [spans[2], spans[3]] }, s, ctx);
  assert.equal(g.title, 'Bash ×2'); assert.match(g.status, /1 failed/); assert.equal(g.input, 'npm test   (failed)\nls   (running)');
  assert.equal(pretty('not json'), 'not json');
});

test('a time scale is linear, or leaves out long idle stretches', () => {
  const H = 3600000, lin = timeScale(0, 10 * H, [[0, H]], false);
  assert.equal(lin.pos(5 * H), 0.5); assert.equal(lin.breaks.length, 0); assert.equal(lin.pos(-1), 0); assert.equal(lin.pos(99 * H), 1);
  // one hour of work, eight idle hours, one hour of work
  const sc = timeScale(0, 10 * H, [[0, H], [9 * H, 10 * H]], true);
  assert.equal(sc.breaks.length, 1); assert.ok(sc.breaks[0].from > H && sc.breaks[0].to < 9 * H, 'the cut lies inside the idle stretch');
  assert.ok(Math.abs(sc.breaks[0].width - 0.04) < 1e-9, 'a cut has a fixed width');
  assert.ok(sc.pos(H) > 0.45 && sc.pos(H) < 0.5 && sc.pos(9 * H) > 0.5, 'the two hours of work share the width');
  assert.ok(Math.abs((sc.pos(H) - sc.pos(0)) - (sc.pos(10 * H) - sc.pos(9 * H))) < 0.01, 'kept stretches stay to scale with each other');
  const xs = [0, 0.5, 1, 3, 5, 8.9, 9, 9.5, 10].map(h => sc.pos(h * H)); assert.deepEqual(xs, [...xs].sort((a, b) => a - b), 'positions never go back');
  assert.equal(sc.runs.length, 2); assert.equal(sc.runs[1].from, sc.breaks[0].to);
  for (const h of [0, 0.3, 1, 5, 9.2, 10]) assert.ok(Math.abs(sc.inv(sc.pos(h * H)) - h * H) < 1, 'inv undoes pos, also inside a cut');
  assert.equal(lin.inv(0.25), 2.5 * H); assert.equal(sc.inv(-1), 0); assert.equal(sc.inv(2), 10 * H);
  // a pause that is short against what is kept stays; nothing to cut gives the linear scale
  assert.equal(timeScale(0, 100000, [[0, 40000], [60000, 100000]], true).breaks.length, 0, 'a 20 s pause is under 30 s');
  assert.equal(timeScale(0, H, [[0, H]], true).breaks.length, 0); assert.equal(timeScale(0, H, [], true).breaks.length, 0);
  // gaps are judged against the time that is kept, so cutting the big one exposes the next
  const two = timeScale(0, 24 * H, [[0, 600000], [1800000, 2400000], [23 * H, 24 * H]], true);
  assert.equal(two.breaks.length, 2, '20 minutes is small against a day but large against 80 minutes of work');
  const many = timeScale(0, 100 * H, Array.from({ length: 30 }, (_, i) => [i * 3 * H, i * 3 * H + 60000]), true);
  assert.equal(many.breaks.length, 12); assert.ok(many.breaks.reduce((a, b) => a + b.width, 0) <= 0.4 + 1e-9, 'cuts never take more than 40% of the width');
});

test('bucket strips drop runs of empty buckets, never the newest bucket', () => {
  const total = [1, 0, 0, 0, 0, 2, 0, 0, 3, 0, 0, 0];
  assert.deepEqual(bucketColumns(total, false).cols.map(c => c.k), [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]);
  const c = bucketColumns(total, true);
  assert.deepEqual(c.cols.map(x => x.gap ? `gap ${x.from}-${x.to}` : x.k), [0, 'gap 1-4', 5, 6, 7, 8, 9, 10, 11], 'two empty buckets stay; the trailing run stops before the newest bucket');
  assert.deepEqual(bucketColumns([0, 0, 0, 0, 0, 1], true).cols.map(x => x.gap ? 'gap' : x.k), ['gap', 5]);
  assert.equal(c.left(0), 0); assert.equal(c.left(12), 1);
  const w = 1 / 8.6; assert.ok(Math.abs(c.left(5) - 1.6 * w) < 1e-9); assert.ok(Math.abs(c.left(3) - (1 + 0.6 * 0.5) * w) < 1e-9, 'a time inside a cut lies inside its column');
});

test('the fleet buckets add the server counts before the floor to the rows held after it', () => {
  const SIZE = 60000, now = T + 10 * SIZE + 5000, f = new Fleet(), b0 = Math.floor(now / SIZE) - 9; // 10 buckets
  f.floor = (b0 + 6) * SIZE;
  f.sessionBucket({ session_id: 'old', atype: 'codex', host: 'h', dir: '/w/old', b: b0 + 1, events: 7, calls: 3, fails: 1, first_ts: (b0 + 1) * SIZE, last_ts: (b0 + 1) * SIZE + 500 });
  f.sessionBucket({ session_id: S, atype: 'claudecode', host: 'h', dir: '/w/payments-api', b: b0 + 2, events: 4, calls: 2, fails: 0, first_ts: (b0 + 2) * SIZE, last_ts: (b0 + 2) * SIZE + 9 });
  f.toolBucket({ tool_name: 'Bash', atype: 'codex', b: b0 + 1, calls: 3 }); f.toolBucket({ tool_name: 'mcp__github__get', atype: 'claudecode', b: b0 + 2, calls: 2 });
  f.llmBucket({ b: b0 + 1, calls: 5, tokens: 900, p50: 4000, timed: 5 });
  f.context({ session_id: 'old', atype: 'codex', ctx: 50000, top: 250000, last_ts: (b0 + 1) * SIZE, model: 'gpt-x', provider: 'openai' });
  const at = (k, ms = 0) => (b0 + k) * SIZE + ms - T;
  // rows: one before the floor (a last-turn row: state only, already counted by the server) and some after it
  [ev(at(2), 'user_input', { user_message: 'go' }), call(at(7), 'a', 'Bash', 'ls'), done(at(7, 900), 'a', 'Bash', 900, { raw_hook_name: 'tool_call_failure', tool_success: false }), call(at(9), 'b', 'Read', '/x')].sort(byTime).forEach(r => f.event(r));
  llm(at(8), { 'llm.latency_ms': 2000 }).forEach(r => f.metric(r));
  f.live = true; llm(at(3), { 'llm.latency_ms': 6000 }).forEach(r => f.metric(r)); // a call of an old turn, reported late: it arrives live and counts
  const B = fleetBuckets(f, now, 10, SIZE);
  assert.deepEqual(B.all, [0, 7, 4, 0, 0, 0, 0, 2, 0, 1], 'the prompt before the floor is not counted twice');
  assert.deepEqual(B.calls, [0, 3, 2, 0, 0, 0, 0, 1, 0, 1]); assert.deepEqual(B.fails, [0, 1, 0, 0, 0, 0, 0, 1, 0, 0]);
  assert.deepEqual(B.llm, [0, 5, 0, 1, 0, 0, 0, 0, 1, 0]); assert.equal(B.tok[1], 900); assert.equal(B.tok[8], 610);
  assert.deepEqual([B.lat[1], B.lat[3], B.lat[8]], [4000, 6000, 2000]); assert.equal(weightedMedian(B.lat, B.latN), 4000);
  assert.deepEqual(B.act, [0, 1, 1, 0, 0, 0, 0, 1, 0, 1]); assert.deepEqual(B.byAgent.get('Codex')[1], 7);
  assert.deepEqual([...B.byType.keys()].sort(), ['Local file', 'MCP · github', 'Terminal']); assert.deepEqual(B.byType.get('Terminal'), [0, 3, 0, 0, 0, 0, 0, 1, 0, 0]);
  assert.deepEqual(B.bySession.get(S).fails, [0, 0, 0, 0, 0, 0, 0, 1, 0, 0]);
  const old = f.sessions.get('old');
  assert.deepEqual([old.name, old.agent, old.ctx, old.ctxLimit, old.model, stateOf(old, now).state], ['old · old', 'Codex', 50000, 1000000, 'gpt-x', 'Idle']);
  assert.equal(stateOf(f.sessions.get(S), now).state, 'Operating', 'the state comes from the rows of the last turn');
  f.prune((b0 + 2) * SIZE, SIZE); assert.ok(!f.sessions.has('old')); assert.equal(f.sessions.get(S).agg.size, 1);
});

test('queries for the part of the window before the floor', () => {
  const r = { from: 1700000000000, floor: 1700003600000, size: 60000, limit: 500 }, F = "to_datetime64(1700000000.000, 3, 'UTC')", E = "to_datetime64(1700003600.000, 3, 'UTC')";
  for (const sql of [sessionBucketsSQL('ag', r), toolBucketsSQL('ag', r), llmBucketsSQL('ag', r)]) {
    assert.match(sql, /int_div\(to_unix_timestamp64_milli\(event_time\), 60000\) AS b/); assert.ok(sql.includes(`_tp_time > ${F} AND event_time >= ${F} AND event_time < ${E} GROUP BY`), sql);
  }
  assert.match(sessionBucketsSQL('ag', r), /GROUP BY session_id, b$/); assert.match(toolBucketsSQL('ag', r), /GROUP BY tool_name, b$/);
  assert.match(contextSQL('ag', r), /arg_max\(used, call_ts\) AS ctx, max\(used\) AS top/); assert.match(contextSQL('ag', r), /tags\['sidechain'\] != 'true'/);
  assert.match(lastTurnSQL('ag', r), /INNER JOIN \(SELECT session_id AS sid, max\(event_time\) AS since .* event_type = 'user_input'/);
  assert.ok(lastTurnSQL('ag', r).endsWith(`AND event_time >= p.since AND event_time < ${E} ORDER BY event_time DESC LIMIT 500`));
  assert.ok(eventsSQL('ag', { from: r.from, floor: r.floor, bounded: true, limit: 500 }).endsWith(`AND _tp_time > ${F} AND event_time >= ${E} ORDER BY event_time DESC LIMIT 500`));
  assert.doesNotMatch(eventsSQL('ag', { from: r.from, limit: 500 }), /LIMIT/, 'a streaming query has no limit');
  assert.throws(() => sessionBucketsSQL('ag', { ...r, size: 0 })); assert.throws(() => sessionBucketsSQL('ag', { ...r, size: '1; DROP' }));
  // no alias in these queries is named like a column of the stream it reads (it would replace the column in WHERE)
  for (const sql of [sessionBucketsSQL('ag', r), toolBucketsSQL('ag', r), llmBucketsSQL('ag', r), contextSQL('ag', r)]) assert.doesNotMatch(sql, / AS (agent_type|agent_id|event_time|session_id|tool_name|metric_name|metric_value)\b/);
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

test('a lane of the session trace is at the height of its label, also with Tool call opened', () => {
  // The labels are a column of rows with a gap; the lanes must be spaced the same, or each lane
  // sits a little higher against its label than the one before it.
  const css = fs.readFileSync(path.join(path.dirname(new URL(import.meta.url).pathname), '../../web/agent-monitor/index.html'), 'utf8');
  const px = re => Number((css.match(re) || [])[1]);
  const labelGap = px(/\.river \.names\{[^}]*gap:(\d+)px/), labelRow = px(/\.river \.names>span\{height:(\d+)px/);
  const laneGap = px(/#r-lanes\{[^}]*gap:(\d+)px/), laneRow = px(/\.rl\{[^}]*height:(\d+)px/);
  assert.deepEqual([laneRow, laneGap], [labelRow, labelGap], 'row height and gap of the lanes and of their labels');
  assert.ok(labelRow > 0 && labelGap > 0);
  // the Turns label and band, and the context label and chart, are as tall as each other too
  assert.equal(px(/\.river \.names>\.tt\{height:(\d+)px/), px(/#turns\{[^}]*height:(\d+)px/));
  assert.equal(px(/\.river \.names>\.cx2\{height:(\d+)px/), px(/#ctx\{[^}]*height:(\d+)px/));
  assert.equal(px(/\.river \.body\{[^}]*gap:(\d+)px/), labelGap, 'the band, the lanes and the chart are spaced like the labels');
});
