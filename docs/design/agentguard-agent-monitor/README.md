# AgentGuard agent monitor: design

A live monitoring and tracing UI for AI coding agents (Claude Code, Codex) on top of the AgentGuard streams in database `ag`. One entry point shows what every agent is doing right now; from there you drill down into one session, one turn and one call.

Scope of this first version: **monitoring and tracing only**. Threat analysis (detections, rules) is left for a later version and is not part of this design.

## Files

| File | What it is |
|---|---|
| `live-monitor.html` | The entry point: live agent monitor. Open this first. |
| `session-trace.html` | The drill-down: one session, turn by turn, span by span. |
| `runtime.js` | A small stand-in renderer the two mock pages share. Not part of the design; do not port it. |

Open the HTML files straight from disk in a browser (no server, no build). Both pages are interactive and tick once a second.

**All data in the mock is simulated** by the script at the bottom of each page. Nothing is fetched. The numbers are calibrated to what the demo workspace showed (see "What real data showed"), but session names, prompts and commands are invented.

How to read the mock source: the markup is in `<template id="dc">` with `{{ value }}` holes, `<sc-for>` loops and `<sc-if>` branches; `renderVals()` in the script computes every value. Treat the markup as the visual spec (layout, spacing, colors, copy) and `renderVals()` as a description of the view model, not as code to keep.

## Screen 1: live agent monitor (`live-monitor.html`)

Everything on this screen updates live. Selecting a session anywhere (bubble or lane) drives the Live trace panel.

### Header

- Stream status with clock, the time window (30 minutes), and Pause / Resume.
- Five live stats, each with a scrolling sparkline: active sessions, tool calls per minute, new tokens per minute, LLM latency p50, failed calls in the window.

### Activity map (can be hidden)

- Scatter plot, one bubble per session, positioned by its **last 60 seconds**.
- X: tool calls per minute. Y: new tokens per minute, in thousands. "New tokens" are input + output + cache-write tokens; cache-read tokens are left out because they dwarf everything else.
- Bubble size: context window used, against the model's limit. Bubble color: state (operating, thinking, waiting on user, idle).
- Waiting and idle sessions rest on the bottom axis.
- "Hide map" collapses the panel and gives the timeline the full width; "Show activity map" brings it back. With one to three sessions the map is nearly empty, so the user decides. Remember the choice per browser, as Agent Rooms does for its settings.

### Fleet timeline

- A fleet histogram on top: events per 30 seconds, stacked by agent type.
- One lane per session: a heat strip of **30-second buckets over 30 minutes**, scrolling left, newest bucket filling in at the "now" edge. A red cell means a tool call failed in that bucket. A dashed bar means the session is waiting on the user.
- To the right of each lane: what the agent is doing now with a running timer (`Bash npm test · 0:07`, `Thinking · 0:02`, `Waiting on user · 6:23`, `Idle · 9:03`) and context used.
- Below, on the same time axis: "Calls by kind" for the whole fleet, two rows: **LLM calls** and **Tool calls**. The Tool calls row opens into a breakdown by tool type.

### Live trace (for the selected session)

- Summary: agent, model, host, state with timer, context gauge, calls and tokens per minute, and the button into the full session trace.
- "Last 2 minutes, span by span": two lanes, **LLM call** and **Tool call**. The Tool call lane opens into one lane per tool type. Colors: gray = LLM call, dark = tool call, pink = running now, red = failed.
- Event tail, newest first: time, event type, what, duration.

## Screen 2: session trace (`session-trace.html`)

Reached only from the monitor. Three levels: whole session, one turn, one span.

### Whole session

- One time axis from session start to now, growing on the right.
- A band of turns on top; selecting a turn highlights it across all lanes and loads it in the waterfall. **A turn runs from one user prompt to the next.**
- Lanes: User, LLM call, Tool call (opens into tool types, as on the monitor).
- Context window per LLM call along the bottom, against the model's limit, with compaction marked.

### Turn waterfall

- One line per span: user prompt, LLM call, tool call, with a bar on the turn's time axis and the duration. Running calls grow live; failed calls are red.
- **Folding:** three or more calls to the same tool in a row (LLM calls in between allowed) fold into one line such as `Read ×3`, which draws every call as its own segment and shows the count, total time and failures. Selecting the line unfolds it; selecting it again folds it.
- The title shows both counts: `23 spans in 15 lines`.

### Span detail

- Tool call: event types, hook name, tool name, tool type, time, success, duration, `tool_input`, `tool_result`.
- LLM call: model, provider, time, input / output / cache-read tokens, latency. The reply text is not available per call (see data mapping).
- User prompt: the message.
- Folded group: tool, type, number of calls, failures, first and last time, longest call, one input line per call.

## Data mapping

Streams are the ones the app already installs (`ddl/`). The Agent Rooms page (`apps/agentguard/web/agent-rooms`) already reads most of them the same way; reuse its query client (`src/timeplus.js`: `runQuery`, `follow`) and its tool mapping (`src/mapping.js`).

| On screen | Stream | How |
|---|---|---|
| Sessions, lanes | `agentguard_cim_event` | Group by `session_id`; `agent_type`, `agent_id`; `cwd` from `raw_event_data` |
| Model | `agentguard_cim_metrics` | `tags['model']` on `llm.*` rows. `agentguard_cim_event.model` is empty for Claude Code (see #80) |
| Tool spans | `agentguard_cim_event` | `tool_invoke` opens a span, `tool_complete` closes it; match on the tool use id in `raw_event_data`. `tool_duration_ms`, `tool_success`, `tool_input`, `tool_result` |
| Failed tool calls | `agentguard_cim_event` | `tool_complete` with `raw_hook_name = 'tool_call_failure'` / `tool_success = false` |
| LLM spans | `agentguard_cim_metrics` | One group of `llm.*` rows per call: `llm.call`, `llm.latency_ms`, token metrics. Confirm whether `event_time` marks the start or the end of the call before drawing the bar |
| New tokens | `agentguard_cim_metrics` | `llm.input_tokens + llm.output_tokens + llm.cache_write_tokens` |
| Context window used | `agentguard_cim_metrics` | Per call: `llm.input_tokens + llm.cache_read_tokens + llm.cache_write_tokens` (Codex: `llm.input_tokens` alone, as in Agent Rooms). The limit is not reported: take it per model, or use Agent Rooms' rule (200k, then 1M once exceeded) |
| Turns | `agentguard_cim_event` | `user_input` to the next `user_input` |
| Reply text | `agentguard_cim_event` | `llm_response.assistant_message`, at the end of a turn only |
| Waiting on user | `agentguard_cim_event` | `notification`, `permission_request`, and ask-the-user tools (as Agent Rooms) |
| Thinking | inferred | A prompt or tool result arrived and nothing has followed |
| Idle | inferred | Turn ended, `session_end`, or no events for two minutes |
| Sub-agents | `agentguard_cim_event` / `agentguard_hook_events` | `subagent_spawning`, `subagent_ended` |
| Compaction | `agentguard_hook_events` | `pre_compact`, `post_compact` |
| Tool type | derived | Agent Rooms mapping: Bash to Terminal; Read/Write/Edit/Grep/Glob to Local file; WebFetch/WebSearch to Search; `mcp__*` to MCP; Agent/Task to Sub-agent. Split MCP by server name |

Query pattern: the same as Agent Rooms. Each panel runs a streaming query that first returns the rows inside the window and then stays open; rows that arrive afterwards update the view. A sketch for the fleet timeline (not run):

```sql
SELECT window_start, session_id, agent_type,
       count() AS events,
       count_if(raw_hook_name = 'tool_call_failure') AS failed
FROM tumble(ag.agentguard_cim_event, event_time, 30s)
WHERE event_type IN ('tool_invoke', 'tool_complete', 'user_input', 'llm_response')
GROUP BY window_start, session_id, agent_type
```

## What real data showed

Checked with read-only queries against the demo workspace on 2026-11-28 (stored history; nothing was streaming at the time).

- 860 CIM events from 3 Claude Code sessions on one host, at most 2 at once. No Codex data.
- 394 tool calls, 8 failed. Bash 44%, MCP 43%, file reads and writes 5%, web 5%, sub-agents 1%. Bash averages 22 s; the longest call ran 20.5 minutes.
- 347 LLM calls: latency p50 4.4 s, p95 28.5 s.

What that changed in the design:

| Finding | Consequence |
|---|---|
| Activity is sparse and bursty: most 5-second buckets hold 1 or 2 events; the median active minute has about 6 | The timeline uses 30-second buckets over 30 minutes, not 5-second buckets over 5 minutes |
| `agentguard_cim_event` has 10 `llm_response` rows for 347 LLM calls, and an empty `model` | LLM spans and the model come from `agentguard_cim_metrics`; reply text exists per turn, not per call |
| Context reaches about 966k tokens; cache reads average 569k per call | Context is shown against the model's limit, not a fixed 200k; the tokens axis counts new tokens only |
| One session has 9 prompts and 1 `llm_response` | A turn is prompt to prompt, not prompt to response |
| One session has 266 tool calls across 9 prompts | The waterfall folds repeated calls; long turns also need a virtualized list |
| Only 1 of 3 sessions sent `session_end` | Idle is inferred from inactivity |
| One MCP server is 43% of all tool calls | Tool types come from the data, with MCP split by server |

## Implementation notes

- Ship it as a custom UI page of the AgentGuard app, next to Agent Rooms (`apps/agentguard/web/`), registered the way Agent Rooms is. Queries run with the console session, as there.
- Link the two pages: "Open in Agent Rooms 3D" from the session trace.
- Visual language: the Timeplus design system. Inter 400/600; neutral grays for the UI; pink `#D53F8C` as the single accent (live, running, selected); red `#D12D50` only for failures; white cards with a 1px `#DAD9DB` border and 4px radius on a `#F7F6F6` page; no shadows or gradients. The mock is light only; follow the console theme as Agent Rooms does.
- Accessibility: every selectable mark in the mock is a real `<button>` with a label; keep that. State is never carried by color alone (labels and timers repeat it).
- The mock re-renders the whole page each second. Do not copy that: update only what changed, and animate bubble moves.

## Open questions

1. Time window choices beyond 30 minutes (1 hour, 6 hours, 24 hours) and the bucket size for each.
2. How many lanes before the timeline needs grouping or paging (Agent Rooms caps at six sessions, see #68).
3. The context limit per model: a lookup table in the app, or the 200k-then-1M rule.
4. Whether the sensitivity and baseline ideas from the earlier risk-map exploration return with threat analysis.

## Out of scope

- Threat analysis: detections, rule editing, backtests.
- Replay from a point in time.
- Cost (pricing and budgets).
