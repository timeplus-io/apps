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
/** Order for applying a batch of event rows: by time, and at the same time a call opens before it closes. */
export const byTime = (a, b) => (a.ts - b.ts) || ((RANK[a.event_type] || 0) - (RANK[b.event_type] || 0));

export class Fleet {
  constructor() { this.sessions = new Map(); this.auto = 0; }

  get(r) {
    const id = r.session_id; if (!id) return null;
    let s = this.sessions.get(id);
    if (!s) {
      s = { id, agentType: '', agent: 'Agent', host: '', cwd: '', name: sessionName(id), model: '', provider: '',
        startTs: 0, firstTs: 0, lastTs: 0, ended: false, turnEnded: false, waiting: null,
        open: new Map(), tools: [], llm: [], llmKey: new Map(), prompts: [], events: [], ticks: [], seen: new Set(), compactions: [],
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
    const key = ts + '|' + r.event_type + '|' + (r.call_id || '') + '|' + (r.tool_name || '');
    if (s.seen.has(key)) return; s.seen.add(key); // a reconnect can deliver a row twice
    this.touch(s, ts);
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
          label: toolLabel(r.tool_name, r.tool_arg), start: ts, end: 0, ms: 0, ok: null, lost: false, sub };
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
            label: toolLabel(r.tool_name, r.tool_arg), start: ts - ms, end: 0, ms: 0, ok: null, lost: false, sub };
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
    const side = r.side === 'true', key = ts + '|' + (side ? 1 : 0);
    let c = s.llmKey.get(key);
    if (!c) {
      c = { key, ts, ms: 0, in: 0, out: 0, cr: 0, cw: 0, model: '', provider: '', side };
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

  /** One row of hooksSQL. */
  hook(r) {
    const s = this.get(r), ts = Number(r.ts) || 0; if (!s || !ts) return;
    if (r.hook_name === 'pre_compact' || r.hook_name === 'post_compact') this.compaction(s, ts);
  }

  compaction(s, ts) { if (!s.compactions.some(t => Math.abs(t - ts) < 600000)) { s.compactions.push(ts); s.compactions.sort((a, b) => a - b); } }

  /** A turn or the session ended: a call still open will not report back. */
  closeOpen(s, ts) { for (const c of s.open.values()) { c.end = ts; c.ms = Math.max(0, ts - c.start); c.lost = true; } s.open.clear(); }

  /** Forget what lies before `cutoff` (the monitor keeps a window, not the history). */
  prune(cutoff) {
    for (const [id, s] of this.sessions) {
      if (s.lastTs < cutoff && !s.open.size) { this.sessions.delete(id); continue; }
      s.tools = s.tools.filter(c => !c.end || c.end >= cutoff);
      s.llm = s.llm.filter(c => { if (c.ts >= cutoff) return true; s.llmKey.delete(c.key); return false; });
      s.ticks = s.ticks.filter(t => t >= cutoff);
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
 * { kind: 'user'|'llm'|'tool', start, end, running, failed, label, ref }
 */
export function spansOf(s, turn, now, last) {
  const out = [], inTurn = t => t >= turn.start && (last ? true : t < turn.end);
  if (turn.prompt) out.push({ kind: 'user', id: 'u' + turn.start, start: turn.start, end: turn.start, label: short(turn.prompt.text, 200) || '(empty prompt)', ref: turn.prompt });
  for (const c of s.llm) if (inTurn(c.ts)) out.push({ kind: 'llm', id: 'l' + c.key, start: Math.max(turn.start, c.ts - c.ms), end: c.ts, label: (c.model || 'LLM call') + (c.side ? ' · sub-agent' : ''), ref: c });
  for (const c of s.tools) if (inTurn(c.start)) out.push({ kind: 'tool', id: 't' + c.id, start: c.start, end: c.end || now, running: !c.end, failed: c.ok === false, label: c.label, ref: c });
  return out.sort((a, b) => (a.kind === 'user' ? -1 : b.kind === 'user' ? 1 : 0) || a.start - b.start); // the prompt first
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
