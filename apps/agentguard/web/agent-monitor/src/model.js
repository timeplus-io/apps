// The view model of both views: sessions, tool spans, LLM calls, turns and the inferred state.
// Pure: rows in, plain objects out. No DOM, no clock of its own (`now` is always passed in).
import { toolKind, toolLabel, agentInfo, sessionName, isAskTool, isQuestion } from '../../agent-rooms/src/mapping.js';
import { short } from './fmt.js';

export const BUCKETS = 60, BUCKET_MS = 30000, WINDOW_MS = BUCKET_MS * BUCKETS, IDLE_MS = 120000; // 60 buckets whatever the window; 30 s each at the default 30 minutes
const MAX_EVENTS = 400;

const TYPE = { shell: 'Terminal', files: 'Local file', web: 'Search', skill: 'Skill', memory: 'Memory', sub: 'Sub-agent', other: 'Other' };
const TYPE_ORDER = ['Terminal', 'Local file', 'Search', 'MCP', 'Sub-agent', 'Skill', 'Memory', 'Other'];

/** Server of an MCP tool name: mcp__github__create_pr -> github. */
export function mcpServer(tool) {
  const t = String(tool || ''), p = t.split('__');
  const s = p.length > 2 ? p[1] : t.replace(/^mcp_+/i, '').split('_')[0];
  return s.replace(/^(plugin_|claude_ai_)/, '') || 'server';
}

/** Tool type as shown on screen. Agent Rooms' mapping, with MCP split by server. */
export function toolType(tool, arg = '', agentType = '') {
  const k = toolKind(tool, arg, agentType);
  return k === 'mcp' ? 'MCP · ' + mcpServer(tool) : TYPE[k] || 'Other';
}

/** Tool types in a fixed order: the families first, MCP servers by name in their place. */
export function sortTypes(types) {
  const rank = t => { const i = TYPE_ORDER.indexOf(t.startsWith('MCP') ? 'MCP' : t); return i < 0 ? 99 : i; };
  return [...new Set(types)].sort((a, b) => rank(a) - rank(b) || a.localeCompare(b));
}

const RANK = { session_start: 0, user_input: 1, tool_invoke: 2, permission_request: 3, tool_complete: 4, notification: 5, llm_response: 6, session_end: 7 };
// Hooks that report one model request. Their `llm_response` row is not the end of a turn.
const CALL_HOOKS = new Set(['llm_call', 'post_model_request']);
/** An `llm_response` row of one model request: Codex writes it as the request ends, Claude Code when the turn ends. */
export const isCallRow = r => r.event_type === 'llm_response' && !r.assistant_message && CALL_HOOKS.has(r.raw_hook_name);
/** Key of an LLM call within its session: the time of the response, and whether a sub-agent made it. */
const llmKey = (ts, side) => ts + '|' + (side ? 1 : 0);
const idList = text => { try { const v = JSON.parse(text || '[]'); return Array.isArray(v) ? v.filter(x => typeof x === 'string' && x) : []; } catch { return []; } };

/** Order for applying a batch of event rows: by time, and at the same time a call opens before it closes. */
export const byTime = (a, b) => (a.ts - b.ts) || ((RANK[a.event_type] || 0) - (RANK[b.event_type] || 0));

export class Fleet {
  /**
   * `floor` (epoch ms) splits the window: rows at or after it are held one by one; what lies before
   * it is held as counts per bucket (`agg` of a session, `aggTools`, `aggLLM`), read from the server.
   * `live` is set once the stored rows are in: a row that arrives afterwards always counts.
   */
  constructor() { this.sessions = new Map(); this.auto = 0; this.floor = 0; this.live = false; this.version = 0; this.aggTools = new Map(); this.aggLLM = new Map(); }

  get(r) {
    const id = r.session_id; if (!id) return null;
    let s = this.sessions.get(id);
    if (!s) {
      s = { id, agentType: '', agent: 'Agent', host: '', cwd: '', name: sessionName(id), model: '', provider: '',
        startTs: 0, firstTs: 0, lastTs: 0, ended: false, turnEnded: false, waiting: null,
        open: new Map(), tools: [], llm: [], llmKey: new Map(), asked: new Map(), asks: new Map(), prompts: [], events: [], ticks: [], seen: new Set(), compactions: [], agg: new Map(),
        ctx: 0, ctxTs: 0, ctxLimit: 200000 };
      this.sessions.set(id, s);
    }
    let rename = false;
    if (r.agent_type && !s.agentType) { s.agentType = r.agent_type; s.agent = agentInfo(r.agent_type)[1]; }
    if (r.agent_id && !s.host) { s.host = String(r.agent_id).replace(/\.local$/, ''); rename = true; }
    if (r.cwd && !s.cwd) { s.cwd = r.cwd; rename = true; }
    if (rename) s.name = sessionName(id, s.cwd, s.host);
    return s;
  }

  touch(s, ts) { if (!s.firstTs || ts < s.firstTs) s.firstTs = ts; if (ts > s.lastTs) s.lastTs = ts; }

  /** One row of eventsSQL. Rows must come in the order of `byTime`. */
  event(r) {
    const s = this.get(r), ts = Number(r.ts) || 0; if (!s || !ts) return;
    const key = ts + '|' + r.event_type + '|' + (r.call_id || '') + '|' + (r.tool_name || '') + '|' + (r.raw_hook_name || '');
    if (s.seen.has(key)) return; s.seen.add(key); // a reconnect can deliver a row twice
    this.touch(s, ts);
    if (isCallRow(r)) {
      // One model request. It counts as activity and says which tool calls the response asked for.
      // The state of the session is left alone: a Claude Code row lies in the past when it arrives.
      s.ticks.push(ts);
      const ids = idList(r.asked), k = llmKey(ts, r.side === 'true');
      for (const id of ids) s.asked.set(id, k);
      if (ids.length) s.asks.set(k, { ids, sub: r.sub_id || '' });
      return;
    }
    const sub = r.sub_id ? (r.sub_name || 'sub-agent') : '';
    const log = (type, label, extra) => { s.events.push({ ts, type, label, ...extra }); if (s.events.length > MAX_EVENTS) s.events.shift(); };
    switch (r.event_type) {
      case 'session_start':
        if (r.raw_hook_name === 'subagent_spawning') { log('subagent_spawning', sub || 'sub-agent'); break; }
        if (!s.startTs) s.startTs = ts; s.ended = false;
        if (r.source === 'compact') this.compaction(s, ts);
        log('session_start', r.source || '');
        break;
      case 'session_end':
        s.ended = true; s.waiting = null; this.closeOpen(s, ts); log('session_end', '');
        break;
      case 'user_input':
        this.closeOpen(s, ts); s.ended = false; s.turnEnded = false; s.waiting = null;
        s.prompts.push({ ts, text: r.user_message || '', reply: '', replyTs: 0 }); s.ticks.push(ts);
        log('user_input', short(r.user_message, 160));
        break;
      case 'llm_response': {
        this.closeOpen(s, ts); s.turnEnded = true; s.ticks.push(ts);
        const text = r.assistant_message || '', p = s.prompts[s.prompts.length - 1];
        if (p) { p.reply = text; p.replyTs = ts; }
        s.waiting = isQuestion(text) ? { ts, text: 'asked a question' } : null;
        log('llm_response', short(text, 160));
        break;
      }
      case 'tool_invoke': {
        const id = r.call_id || 'auto-' + (++this.auto);
        if (s.open.has(id)) break;
        const c = { id, callId: r.call_id || '', tool: r.tool_name || 'tool', arg: r.tool_arg || '', type: toolType(r.tool_name, r.tool_arg, s.agentType),
          label: toolLabel(r.tool_name, r.tool_arg), start: ts, end: 0, ms: 0, ok: null, lost: false, sub, subId: r.sub_id || '' };
        s.open.set(id, c); s.tools.push(c); s.ticks.push(ts); s.ended = false; s.turnEnded = false;
        s.waiting = isAskTool(c.tool) ? { ts, text: r.ask_text ? 'asked “' + short(r.ask_text, 80) + '”' : 'asked a question', call: id } : null;
        log('tool_invoke', c.label, { call: c });
        break;
      }
      case 'tool_complete': {
        let c = r.call_id ? s.open.get(r.call_id) : [...s.open.values()].find(x => !x.callId && x.tool === r.tool_name);
        const ms = Number(r.tool_duration_ms) || 0;
        if (!c) { // the call started before the loaded range
          c = { id: r.call_id || 'auto-' + (++this.auto), callId: r.call_id || '', tool: r.tool_name || 'tool', arg: r.tool_arg || '', type: toolType(r.tool_name, r.tool_arg, s.agentType),
            label: toolLabel(r.tool_name, r.tool_arg), start: ts - ms, end: 0, ms: 0, ok: null, lost: false, sub, subId: r.sub_id || '' };
          s.tools.push(c);
        }
        s.open.delete(c.id);
        c.end = ts; c.ms = ms || Math.max(0, ts - c.start);
        c.ok = !(r.raw_hook_name === 'tool_call_failure' || r.tool_success === false || r.tool_success === 'false');
        s.ticks.push(ts); s.turnEnded = false; s.ended = false;
        if (s.waiting && (s.waiting.call === c.id || !s.waiting.call)) s.waiting = null;
        log(c.ok ? 'tool_complete' : 'tool_call_failure', c.label, { call: c });
        break;
      }
      case 'permission_request':
        s.waiting = { ts, text: 'permission prompt' + (r.tool_name ? ' for ' + r.tool_name : '') };
        log('permission_request', r.tool_name || '');
        break;
      case 'notification':
        s.waiting = { ts, text: r.note ? short(r.note, 100) : 'notification' };
        log('notification', short(r.note, 160));
        break;
    }
  }

  /** One row of metricsSQL. The rows of an LLM call share a timestamp (the response time). */
  metric(r) {
    const s = this.get(r), ts = Number(r.ts) || 0; if (!s || !ts || !String(r.metric_name).startsWith('llm.')) return;
    const side = r.side === 'true', key = llmKey(ts, side);
    let c = s.llmKey.get(key);
    if (!c) {
      c = { key, ts, ms: 0, in: 0, out: 0, cr: 0, cw: 0, model: '', provider: '', side, live: this.live };
      s.llmKey.set(key, c);
      let i = s.llm.length; while (i > 0 && s.llm[i - 1].ts > ts) i--; // Claude Code sends a turn's calls together, after the turn
      s.llm.splice(i, 0, c);
    }
    const v = Number(r.metric_value) || 0;
    if (r.model) c.model = r.model; if (r.provider) c.provider = r.provider;
    ({ 'llm.latency_ms': () => { c.ms = v; }, 'llm.input_tokens': () => { c.in = v; }, 'llm.output_tokens': () => { c.out = v; },
      'llm.cache_read_tokens': () => { c.cr = v; }, 'llm.cache_write_tokens': () => { c.cw = v; } }[r.metric_name] || (() => {}))();
    if (!side && ts >= s.ctxTs) { s.ctxTs = ts; s.ctx = contextOf(s, c); if (c.model) { s.model = c.model; s.provider = c.provider; } }
    if (!side && contextOf(s, c) > 200000) s.ctxLimit = 1000000; // the limit is not reported: 200k, then 1M once exceeded
    this.touch(s, ts); // a call reported late lies in the past and changes nothing here
  }

  /** One row of sessionBucketsSQL: what a session did in one bucket before `floor`. */
  sessionBucket(r) {
    const s = this.get({ session_id: r.session_id, agent_type: r.atype, agent_id: r.host, cwd: r.dir }); if (!s) return;
    this.touch(s, Number(r.first_ts)); this.touch(s, Number(r.last_ts));
    s.agg.set(Number(r.b), { events: Number(r.events) || 0, calls: Number(r.calls) || 0, fails: Number(r.fails) || 0 });
  }
  /** One row of toolBucketsSQL. The type comes from the name alone: the argument is not read for counts. */
  toolBucket(r) {
    const type = toolType(r.tool_name, '', r.atype), m = this.aggTools.get(type) || new Map();
    m.set(Number(r.b), (m.get(Number(r.b)) || 0) + (Number(r.calls) || 0)); this.aggTools.set(type, m);
  }
  /** One row of llmBucketsSQL. */
  llmBucket(r) { this.aggLLM.set(Number(r.b), { calls: Number(r.calls) || 0, tokens: Number(r.tokens) || 0, p50: Number(r.p50) || 0, timed: Number(r.timed) || 0 }); }
  /** One row of contextSQL: the context window of a session's latest LLM call before `floor`. */
  context(r) {
    const s = this.get({ session_id: r.session_id, agent_type: r.atype }), ts = Number(r.last_ts) || 0; if (!s || !ts) return;
    if (ts >= s.ctxTs) { s.ctxTs = ts; s.ctx = Number(r.ctx) || 0; if (r.model) { s.model = r.model; s.provider = r.provider || ''; } }
    if (Number(r.top) > 200000) s.ctxLimit = 1000000;
    if (!s.firstTs) this.touch(s, ts);
  }

  /** One row of hooksSQL. */
  hook(r) {
    const s = this.get(r), ts = Number(r.ts) || 0; if (!s || !ts) return;
    if (r.hook_name === 'pre_compact' || r.hook_name === 'post_compact') this.compaction(s, ts);
  }

  compaction(s, ts) { if (!s.compactions.some(t => Math.abs(t - ts) < 600000)) { s.compactions.push(ts); s.compactions.sort((a, b) => a - b); } }

  /** A turn or the session ended: a call still open will not report back. */
  closeOpen(s, ts) { for (const c of s.open.values()) { c.end = ts; c.ms = Math.max(0, ts - c.start); c.lost = true; } s.open.clear(); }

  /** Forget what lies before `cutoff` (the monitor keeps a window, not the history). */
  prune(cutoff, size = BUCKET_MS) {
    for (const [id, s] of this.sessions) {
      if (s.lastTs < cutoff && !s.open.size) { this.sessions.delete(id); continue; }
      s.tools = s.tools.filter(c => !c.end || c.end >= cutoff);
      s.llm = s.llm.filter(c => { if (c.ts >= cutoff) return true; s.llmKey.delete(c.key); return false; });
      s.ticks = s.ticks.filter(t => t >= cutoff);
      for (const [id, key] of s.asked) if (parseInt(key, 10) < cutoff) s.asked.delete(id);
      for (const key of s.asks.keys()) if (parseInt(key, 10) < cutoff) s.asks.delete(key);
      for (const b of s.agg.keys()) if ((b + 1) * size <= cutoff) s.agg.delete(b);
    }
  }
}

/** Context window used by one LLM call. Codex counts cached tokens inside its input tokens. */
export const contextOf = (s, c) => s.agentType === 'codex' ? c.in : c.in + c.cr + c.cw;
/** New tokens of one LLM call: cache reads are left out. */
export const newTokens = c => c.in + c.out + c.cw;

/** What a session is doing at `now`: { state, since, detail, call }. */
export function stateOf(s, now) {
  if (s.ended) return { state: 'Idle', since: s.lastTs, detail: 'session ended' };
  if (s.waiting) return { state: 'Waiting on user', since: s.waiting.ts, detail: s.waiting.text };
  let cur = null; for (const c of s.open.values()) if (!cur || c.start >= cur.start) cur = c;
  if (cur) return { state: 'Operating', since: cur.start, detail: cur.label, call: cur };
  if (s.turnEnded) return { state: 'Idle', since: s.lastTs, detail: 'turn ended' };
  if (now - s.lastTs > IDLE_MS) return { state: 'Idle', since: s.lastTs, detail: 'no events for two minutes' };
  return { state: 'Thinking', since: s.lastTs, detail: s.model || 'waiting for the model' };
}
export const isActive = st => st.state === 'Operating' || st.state === 'Thinking';

/**
 * Everything the fleet timeline shows, per bucket, for the `n` buckets of `size` ms that end with
 * the one holding `now`: counts held per bucket (before `fleet.floor`) plus the rows held one by one.
 * { all, calls, fails, llm, tok, lat (median per bucket), latN, act (sessions with events),
 *   byAgent: Map(agent -> counts), byType: Map(type -> counts), bySession: Map(id -> { events, fails }) }
 */
export function fleetBuckets(fleet, now, n = BUCKETS, size = BUCKET_MS) {
  const first = Math.floor(now / size) - n + 1, zero = () => new Array(n).fill(0), at = t => Math.floor(t / size) - first, ok = k => k >= 0 && k < n;
  const B = { all: zero(), calls: zero(), fails: zero(), llm: zero(), tok: zero(), lat: zero(), latN: zero(), act: zero(), byAgent: new Map(), byType: new Map(), bySession: new Map() };
  const lists = Array.from({ length: n }, () => []), type = t => { if (!B.byType.has(t)) B.byType.set(t, zero()); return B.byType.get(t); };
  for (const s of fleet.sessions.values()) {
    const mine = { events: zero(), fails: zero() }; B.bySession.set(s.id, mine);
    if (!B.byAgent.has(s.agent)) B.byAgent.set(s.agent, zero());
    const agent = B.byAgent.get(s.agent);
    for (const [b, v] of s.agg) { const k = b - first; if (ok(k)) { mine.events[k] += v.events; mine.fails[k] += v.fails; B.calls[k] += v.calls; } }
    for (const t of s.ticks) { const k = at(t); if (t >= fleet.floor && ok(k)) mine.events[k]++; }
    for (const c of s.tools) {
      let k = at(c.start); if (c.start >= fleet.floor && ok(k)) { B.calls[k]++; type(c.type)[k]++; }
      k = at(c.end); if (c.ok === false && c.end >= fleet.floor && ok(k)) mine.fails[k]++;
    }
    for (const c of s.llm) { const k = at(c.ts); if ((c.ts >= fleet.floor || c.live) && ok(k)) { B.llm[k]++; B.tok[k] += newTokens(c); if (c.ms) lists[k].push(c.ms); } }
    for (let k = 0; k < n; k++) { const e = mine.events[k]; if (e) { B.all[k] += e; agent[k] += e; B.act[k]++; } B.fails[k] += mine.fails[k]; }
  }
  for (const [t, m] of fleet.aggTools) for (const [b, v] of m) { const k = b - first; if (ok(k)) type(t)[k] += v; }
  for (const [b, v] of fleet.aggLLM) { const k = b - first; if (ok(k)) { B.llm[k] += v.calls; B.tok[k] += v.tokens; if (v.timed) { B.lat[k] = v.p50; B.latN[k] = v.timed; } } }
  for (let k = 0; k < n; k++) if (lists[k].length) { B.lat[k] = median(lists[k]); B.latN[k] = lists[k].length; } // a bucket is either counted by the server or held as rows
  return B;
}
/** Median of bucket medians, each weighted by its number of calls: the window's p50 without holding every call. */
export function weightedMedian(values, weights) {
  const v = values.map((x, i) => [x, weights[i]]).filter(x => x[1] > 0).sort((a, b) => a[0] - b[0]), half = v.reduce((a, x) => a + x[1], 0) / 2;
  let acc = 0; for (const [x, w] of v) { acc += w; if (acc >= half) return x; }
  return 0;
}

/** Counts per bucket for the `n` buckets that end with the one holding `now`. */
export function buckets(times, now, n = BUCKETS, size = BUCKET_MS) {
  const out = new Array(n).fill(0), first = Math.floor(now / size) - n + 1;
  for (const t of times) { const k = Math.floor(t / size) - first; if (k >= 0 && k < n) out[k]++; }
  return out;
}
/** Heat step 0..5 for an event count in one bucket. */
export const heat = n => n <= 0 ? 0 : n === 1 ? 1 : n <= 3 ? 2 : n <= 7 ? 3 : n <= 15 ? 4 : 5;
/** The same steps for a bucket of `size` ms: the count is scaled to events per 30 seconds. */
export const heatAt = (n, size) => n <= 0 ? 0 : heat(Math.max(1, Math.round(n * BUCKET_MS / size)));
export function median(a) { if (!a.length) return 0; const b = [...a].sort((x, y) => x - y), m = b.length >> 1; return b.length % 2 ? b[m] : (b[m - 1] + b[m]) / 2; }

/** Turns of a session: one user prompt to the next. Activity before the first loaded prompt is turn 0. */
export function turnsOf(s, now) {
  const end = s.ended ? s.lastTs : now, out = [];
  const first = s.prompts[0], t0 = s.startTs && s.startTs < s.firstTs ? s.startTs : s.firstTs;
  if (!first || t0 < first.ts - 1000) out.push({ n: 0, start: t0, end: first ? first.ts : end, prompt: null });
  s.prompts.forEach((p, i) => out.push({ n: i + 1, start: p.ts, end: s.prompts[i + 1] ? s.prompts[i + 1].ts : end, prompt: p }));
  return out;
}

/**
 * Spans of one turn in time order: the prompt, LLM calls (by response time) and tool calls (by start).
 * A tool call whose LLM call is known (the response named its id) comes right after that LLM call,
 * with `parent` set to the id of its span; an LLM span lists the calls it asked for in `asks`.
 * Codex names the model's call, and a shell command has an id of its own (the model calls `exec` with a script,
 * which can run several commands). Such a call is linked by time (`byTime` on the span): to the last LLM call of
 * the same agent that began before it, when that response asked for a call no tool call has the id of.
 * { kind: 'user'|'llm'|'tool', start, end, running, failed, label, ref, parent, asks }
 */
export function spansOf(s, turn, now, last) {
  const out = [], inTurn = t => t >= turn.start && (last ? true : t < turn.end);
  if (turn.prompt) out.push({ kind: 'user', id: 'u' + turn.start, start: turn.start, end: turn.start, label: short(turn.prompt.text, 200) || '(empty prompt)', ref: turn.prompt });
  for (const c of s.llm) if (inTurn(c.ts)) out.push({ kind: 'llm', id: 'l' + c.key, start: Math.max(turn.start, c.ts - c.ms), end: c.ts, label: (c.model || 'LLM call') + (c.side ? ' · sub-agent' : ''), ref: c });
  const llm = new Map(out.filter(x => x.kind === 'llm').map(x => [x.ref.key, x])); let linked = false;
  // Codex LLM calls that asked for a call with an id no tool call has
  const codex = s.agentType === 'codex', ran = codex ? new Set(s.tools.map(c => c.callId)) : null, open = [];
  if (codex) for (const [key, a] of s.asks) { const span = llm.get(key); if (span && a.ids.some(id => !ran.has(id))) open.push({ span, sub: a.sub }); }
  for (const c of s.tools) if (inTurn(c.start)) {
    const sp = { kind: 'tool', id: 't' + c.id, start: c.start, end: c.end || now, running: !c.end, failed: c.ok === false, label: c.label, ref: c };
    let by = llm.get(s.asked.get(c.callId));
    if (!by && codex) {
      for (const x of open) if (x.sub === (c.subId || '') && x.span.start <= c.start && (!by || x.span.start > by.start)) by = x.span;
      if (by) sp.byTime = true;
    }
    if (by) { sp.parent = by.id; (by.asks ||= []).push(sp); linked = true; }
    out.push(sp);
  }
  out.sort((a, b) => (a.kind === 'user' ? -1 : b.kind === 'user' ? 1 : 0) || a.start - b.start); // the prompt first
  if (!linked) return out;
  const tree = [];
  for (const sp of out) { if (sp.parent) continue; tree.push(sp); if (sp.asks) tree.push(...sp.asks.sort((a, b) => a.start - b.start)); }
  return tree;
}

/**
 * Lines of the waterfall. Three or more calls to the same tool in a row (LLM calls in between allowed)
 * fold into one line; `open` holds the keys of unfolded groups.
 * Rows: { key, span } | { key, group: true, spans (tools), all (with the LLM calls between), open } | { key, span, member: true }
 */
export function foldRows(spans, open = new Set()) {
  const rows = [];
  for (let i = 0; i < spans.length;) {
    const a = spans[i];
    if (a.kind === 'tool') {
      let last = i, n = 1;
      for (let j = i + 1; j < spans.length; j++) {
        const b = spans[j];
        if (b.kind === 'llm') continue;
        if (b.kind === 'tool' && b.ref.tool === a.ref.tool) { last = j; n++; } else break;
      }
      if (n >= 3) {
        const all = spans.slice(i, last + 1), key = 'g' + a.id, isOpen = open.has(key);
        rows.push({ key, group: true, spans: all.filter(x => x.kind === 'tool'), all, open: isOpen });
        if (isOpen) for (const m of all) rows.push({ key: m.id, span: m, member: true });
        i = last + 1; continue;
      }
    }
    rows.push({ key: a.id, span: a }); i++;
  }
  return rows;
}
