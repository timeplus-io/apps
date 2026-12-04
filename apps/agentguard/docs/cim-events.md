# CIM events: what each one means, and how Claude Code and Codex produce it

`agentguard_cim_event` is the stream every consumer of AgentGuard reads: the detection rules, the dashboards, Agent Monitor and Agent Rooms. Each agent type has a mapping view that turns what its plugin sends into rows of this stream, so that a consumer does not need to know which agent a row came from.

This document describes the stream, each event type, and the mapping for Claude Code and Codex. It also lists where the two agents still differ.

| Described here | Version |
|---|---|
| AgentGuard app | 0.14.0 |
| Claude Code plugin ([source](https://github.com/timeplus-io/AgentGuard/tree/main/agents/claudecode/agentguard-plugin)) | 0.9.0 |
| Codex plugin ([source](https://github.com/timeplus-io/AgentGuard/tree/main/agents/codex/agentguard-plugin)) | 0.4.1 |

How it was checked: the Claude Code mapping against stored rows of real sessions (seven sessions, about 3,200 hook rows), which contain every mapped hook except `permission_denied`. The rows of Claude Code model requests (0.13.0) were checked with one real session of plugin 0.9.0, with `make test-hook-events`, and with simulated sessions that have sub-agents. No real Codex session was available. The Codex mapping was checked against the plugin source, the plugin's fixture (`tests/codex-hooks/hook-rows.json`) and simulated sessions. The response of a Codex model request was checked the same way, on both export paths, with `make test-codex-hooks`, and then with five real sessions on the hooks path (Codex CLI 0.172.0, `codex exec`; one with plugin 0.4.0, four with plugin 0.4.1: shell commands one by one, several commands in one response, a sub-agent, a patch). What they showed is under "The response of a Codex model request". The OTel path was not run with a real session here.

OpenClaw and Hermes write to the same stream through `mv_cim_openclaw` and `mv_cim_hermes`. They are not described here.

## From an agent to the stream

```
Claude Code ── hook ──▶ plugin ──▶ agentguard_hook_events ──▶ mv_cim_claudecode_v4 ──┐
                                                                                     │
Codex ── hook ──▶ plugin ─┬─ hooks path ─▶ agentguard_hook_events ─▶ mv_cim_codex_v2 ─┼─▶ agentguard_cim_event
                          │                                                          │
                          └─ OTel path ──▶ otel_traces ─▶ mv_cim_openinference ───────┤
                                                        ─▶ mv_cim_openinference_hooks ┘
```

- **Claude Code** runs the plugin once per hook. The plugin writes one row to `agentguard_hook_events` with the hook payload in `event_data`, and renames the hook (`PreToolUse` becomes `before_tool_call`, `Stop` becomes `llm_output`, and so on). It also writes three kinds of rows that are not Claude Code hooks; the plugin builds them from the session transcript:
  - `prompt_context`, sent with `UserPromptSubmit`: the conversation so far;
  - `llm_context`, sent with `Stop`: the conversation including the turn that just ended;
  - `llm_call`, sent with `Stop` and `SubagentStop`: one row per model request, with its token usage and, from plugin 0.9.0, what the model answered.
- **Codex** runs the plugin once per hook too. A deployment uses one of two export paths:
  - **hooks path** (`AGENTGUARD_CODEX_EXPORT=hooks`): one row per hook in `agentguard_hook_events`. `event_data` is the hook payload plus `"agentguard.export": "hooks"` and, on a closing hook, `"agentguard.duration_ms"` (the time since its opening hook).
  - **OTel path** (the default): one span per hook in `otel_traces`, with the service name `codex`. `PreToolUse` has no span; the `tool` span of `PostToolUse` covers the call.
  - On both paths, from plugin 0.4.1 (0.4.0 in a session that has ended, see below), the plugin adds what the model answered to `PostModelRequest`. The hook payload does not have it, so the plugin reads it from the Codex session file (the rollout file).

Claude Code's own telemetry (`CLAUDE_CODE_ENABLE_TELEMETRY=1`) gives token metrics only. It writes nothing to `agentguard_cim_event`.

## Columns

| Column | Meaning |
|---|---|
| `event_time` | When the event happened at the agent. See [Times and order](#times-and-order). |
| `event_type` | One of the twelve types below. |
| `agent_type` | `claudecode` or `codex` (also `openclaw`, `hermes`, or the service name of an OpenInference exporter). |
| `agent_id` | The machine or agent instance: `AGENTGUARD_AGENT_ID`, or the host name. |
| `deployment_id` | `AGENTGUARD_DEPLOYMENT_ID`. |
| `session_id` | The agent's session id. A sub-agent's rows carry the session id of its parent. |
| `run_id` | The turn: Claude Code's `prompt_id`, Codex's `turn_id`. A row outside a turn has the session id. Empty on some Codex rows on the OTel path. |
| `provider`, `model` | The model provider and model. Which rows have them differs by agent, see [Differences](#differences-between-the-two-agents). |
| `tool_name` | The tool, on tool and permission rows. |
| `tool_input` | The tool's arguments as JSON text, on tool and permission rows. Claude Code rows wrap the object in an array (`[{...}]`), Codex rows do not. |
| `tool_result` | What the tool returned, on `tool_complete` rows. Wrapped in an array for Claude Code, as `tool_input` is. |
| `tool_success` | `false` on a `tool_complete` row of a failed call. `true` on every other row, so read it on `tool_complete` rows only. |
| `tool_duration_ms` | How long the call took, on `tool_complete` rows. 0 elsewhere. |
| `user_message` | The prompt, on `user_input` rows. |
| `assistant_message` | The agent's reply, on the `llm_response` row that ends a turn. Empty on the `llm_response` row of one model request. |
| `hook_decision` | `observe` on rows from a plugin, empty on the Codex OTel path. It carries no decision: AgentGuard is monitoring only and never allows, holds or blocks a tool call. The plugins still send the column. |
| `block_reason` | Why the agent denied a call, on `permission_denied` rows. That is Claude Code's own decision, not AgentGuard's. Empty on every other row. |
| `raw_hook_name` | The name of the source row: the `hook_name` in `agentguard_hook_events`, or the span name on the OTel path. |
| `raw_event_data` | The source payload: the hook payload, or the span's attributes as JSON on the OTel path. |

## Event types at a glance

The Claude Code and Codex columns give the `raw_hook_name` of the rows. "none" means the agent has no row of that type.

| `event_type` | Meaning | Claude Code | Codex, hooks path | Codex, OTel path |
|---|---|---|---|---|
| `session_start` | A session or a sub-agent started | `session_start`, `subagent_spawning` | `session_start`, `subagent_start` | `session_start`, `subagent_start`, `session` |
| `session_end` | The session ended | `session_end` | `session_end` | `session` |
| `user_input` | The user sent a prompt | `user_prompt_submit` | `user_prompt_submit` | `user_prompt_submit` |
| `llm_request` | A model request started | `llm_call` | `post_model_request` | `post_model_request` |
| `llm_response` | A model request ended, or the turn ended with a reply | `llm_call`, `llm_output` | `post_model_request`, `stop` | `post_model_request`, `stop` |
| `tool_invoke` | A tool call started | `before_tool_call` | `pre_tool_use` | `tool` |
| `tool_complete` | A tool call ended | `after_tool_call`, `tool_call_failure` | `post_tool_use` | `tool` |
| `permission_request` | The agent asks the user to allow a tool call | `permission_request` | `permission_request` | none |
| `permission_denied` | A tool call was denied | `permission_denied` | none | none |
| `notification` | The agent notifies the user, mostly that it is waiting | `notification` | none | none |
| `prompt_context` | The conversation before a turn | `prompt_context` | none | none |
| `llm_context` | The conversation after a turn | `llm_context` | none | none |

## Each event type

In the tables below, "payload" is `raw_event_data`. Columns that are not listed are empty (`tool_success` is `true`, `tool_duration_ms` is 0).

### `session_start`

A session started, or a sub-agent started inside one. A consumer tells the two apart by `raw_hook_name`.

| | Claude Code | Codex |
|---|---|---|
| Hook | `SessionStart` → `session_start`; `SubagentStart` → `subagent_spawning` | `SessionStart` → `session_start`; `SubagentStart` → `subagent_start` |
| When | The session starts, resumes, is cleared, or restarts after a compaction. One session can have several rows. | The session starts. Once per session on the hooks path. |
| `run_id` | The turn id if the start is inside a turn (a compaction), otherwise the session id | The session id for a session; the turn id for a sub-agent |
| `provider`, `model` | Set for a session when Claude Code names the model. Empty for a sub-agent. | Set |
| Payload | `source` (`startup`, `resume`, `clear`, `compact`), `cwd`, `model`, `transcript_path`. Sub-agent: `agent_id`, `agent_type`. | `source`, `cwd`, `model`. Sub-agent: `agent_id`, `agent_type`, `turn_id`. |

Notes:

- A Claude Code row with `source = compact` is the end of a compaction, not a new session.
- A sub-agent has no session id of its own. Its row has the parent's `session_id`, and `agent_id` in the payload names the sub-agent.
- Codex on the OTel path: the `session` span, sent when the session ends, gives a second `session_start` row with the start time of the session. A sub-agent's id is in `agentguard.subagent.id` and its type in `agentguard.subagent.type`.

### `session_end`

| | Claude Code | Codex |
|---|---|---|
| Hook | `SessionEnd` → `session_end` | `SessionEnd` → `session_end` (OTel path: the `session` span) |
| When | The user leaves or clears the session. A session left open has no row. | The same |
| `run_id` | The session id, or the id of the last turn | The session id |
| `provider`, `model` | Empty | Set |
| Payload | `reason` (`clear`, `other`, ...) | `reason`, `agentguard.duration_ms` (the length of the session) |

The end of a sub-agent is not in this stream. See [Hooks that do not reach the stream](#hooks-that-do-not-reach-the-stream).

### `user_input`

The user sent a prompt. This starts a turn.

| | Claude Code | Codex |
|---|---|---|
| Hook | `UserPromptSubmit` → `user_prompt_submit` | `UserPromptSubmit` → `user_prompt_submit` |
| `user_message` | The prompt (`prompt` in the payload) | The prompt |
| `run_id` | The turn id | The turn id |
| `provider`, `model` | Empty | Set |

A prompt given to a sub-agent is not a `user_input` row for either agent: it is not part of the conversation with the user. Claude Code fires no `UserPromptSubmit` inside a sub-agent. For Codex, the mapping views leave out a `UserPromptSubmit` whose payload has the `agent_id` of a sub-agent.

### `llm_request`

A request to the model started.

| | Claude Code | Codex |
|---|---|---|
| Hook | none. The plugin reads the requests of a turn from the transcript and sends one `llm_call` row each | `PostModelRequest` → `post_model_request` |
| When | One row per request that Claude Code writes to its transcript | One row per attempt. A retry is a new row with the same `request_id` and the next `attempt_number`. |
| Written | When the turn ends (`Stop`); for a sub-agent, when the sub-agent ends | When the request ends |
| `event_time` | The start of the request: the time of the response minus `duration_ms` | The start of the request: the time of the hook minus `agentguard.duration_ms` |
| `provider`, `model` | Set | Set |
| Payload | `message_id`, `request_id`, `stop_reason`, `usage`, `duration_ms`, `started_at`, `is_sidechain`; from plugin 0.9.0 also `response` and `request` (see `llm_response`) | `request_id`, `attempt_number`, `kind`, `status` (`completed`, `failed`), `error`, `token_usage`; from plugin 0.4.0 also `response` and `request` (see `llm_response`) |

Notes:

- The row is written when the request has **ended**, from the same hook row as its `llm_response`. It arrives late and is stamped with the start time. For Claude Code it arrives when the turn ends, which can be minutes after the request. A request that is still running has no row for either agent (`pre_model_request` of the Codex plugin is stored in `agentguard_hook_events` and not mapped).
- If the start of the request is not known (the Codex plugin did not see it; an older Claude Code version records no request time), the row has the time of its `llm_response`.
- The row carries no prompt text: `user_message` is empty.
- Requests made by a sub-agent are included. Their payload has `agent_id` and `agent_type` (Codex), or `is_sidechain: true`, `subagent_id` and `subagent_type` (Claude Code).
- Requests that Claude Code does not write to its transcript (compaction, small background requests) have no row. A turn that ends without `Stop` (interrupted, or an API error) has its requests sent with the next `Stop`.
- Needs the Claude Code plugin 0.7.0 or later, and app 0.13.0: before that the `llm_call` rows gave token metrics only ([#80](https://github.com/timeplus-io/apps/issues/80)).

### `llm_response`

The turn ended with a reply, or one model request ended. Both agents have both kinds of rows.

| | Claude Code: end of a turn | Claude Code: end of a model request | Codex: end of a turn | Codex: end of a model request |
|---|---|---|---|---|
| Hook | `Stop` → `llm_output` | none; the plugin's `llm_call` row | `Stop` → `stop` | `PostModelRequest` → `post_model_request` |
| When | Once per turn that ends normally | Once per request, written when the turn ends | Once per turn that ends normally | Once per attempt |
| `event_time` | The time of the hook | The time of the response | The time of the hook | The time of the hook |
| `assistant_message` | The reply (`last_assistant_message`) | Empty | The reply | Empty |
| `provider`, `model` | The model of the last request of the turn | The model of the request | Set | Set |
| Payload | `last_assistant_message`, `stop_hook_active`, `_llm_usage` (token totals of the turn, added by the plugin) | As `llm_request` | `last_assistant_message`, `stop_hook_active` | As `llm_request` |

#### The response of a Claude Code model request

What the model answered in one Claude Code request is in `raw_event_data` (plugin 0.9.0 or later):

| Key | Meaning |
|---|---|
| `response.text` | The text of the response, cut to 4,000 characters. Left out when the deployment sets `AGENTGUARD_LLM_CONTENT=false`; `""` for a response with tool calls only |
| `response.text_chars` | The full length of the text |
| `response.tool_calls` | `{id, name}` of each tool call the response asked for. `id` is the `tool_use_id` of the `tool_invoke` and `tool_complete` rows |
| `response.thinking_tokens`, `response.thinking_duration_ms` | The size of thinking. Its text is not stored by Claude Code |
| `request.*` | Settings of the request: `effort`, `thinking`, `max_tokens`, `requested_model`, and `query_source` (`repl_main_thread` for the main agent, `agent:builtin:Explore` and the like for a sub-agent) |
| `stop_reason` | `tool_use`, `end_turn`, ... (also sent by older plugins) |

#### The response of a Codex model request

What the model answered in one Codex request is in `raw_event_data` too (plugin 0.4.1 or later). The two export paths name the keys differently: the hooks path nests them, the OTel path has one span attribute each, and `mv_cim_openinference` writes the span attributes as flat keys.

| Hooks path (`json_value(raw_event_data, '$.…')`) | OTel path (`json_extract_string(raw_event_data, '…')`) | Meaning |
|---|---|---|
| `response.text` | `agentguard.response.text` | The assistant text of the response, cut to 4,000 characters. Left out when the deployment sets `AGENTGUARD_LLM_CONTENT=false`; `""` for a response with tool calls only |
| `response.text_chars` | `agentguard.response.text_chars` | The full length of the text |
| `response.tool_calls` | `agentguard.response.tool_calls` | `{id, name}` of each tool call the response asked for; `[]` when none. On the OTel path the value is this list as a JSON string. `id` is the model's call id. It is the `tool_use_id` of the `tool_invoke` and `tool_complete` rows for a function the model calls directly, and not for shell commands and patches (see below). `name` is the function the model called (`exec`, `spawn_agent`), which is not the `tool_name` of those rows (`Bash`, `apply_patch`, `collaborationspawn_agent`) |
| `response.phase` | `agentguard.response.phase` | `commentary` (text before a tool call) or `final_answer`. Left out when Codex does not record it, as for a response with tool calls only |
| `request.effort`, `request.summary` | `agentguard.request.effort`, `agentguard.request.summary` | The reasoning settings of the turn. Each is left out when not known |

How this differs from a Claude Code row:

- There is no `stop_reason`, `message_id` or `request_id` of the API. `response.phase` says whether the response is the answer.
- There is no size of thinking: Codex stores reasoning encrypted. `token_usage.reasoning_output_tokens` is its token count.
- `request` has `effort` and `summary` only.
- **A row can lack `response` and `request`.** A failed or cancelled attempt never has them, and neither does a compaction request (`kind` contains `compaction`), a row sent when the plugin could not read the session file, a row of plugin 0.3.0 or older, or a row of plugin 0.4.0 in a live session.
- On the OTel path the text is **not** in `llm.output_messages.0.message.content`, so `assistant_message` stays empty on these rows, as for Claude Code.

What real sessions showed ([#106](https://github.com/timeplus-io/apps/issues/106); Codex CLI 0.172.0 run with `codex exec`, hooks path, 2026-11-30):

- **Plugin 0.4.1 sends the response in a live session.** In four sessions (19 model requests, two of them by a sub-agent) every completed request had `response` and `request`.
- **Plugin 0.4.0 sent none.** Codex writes the line that closes a request in its session file after the `PostModelRequest` hook has returned. Plugin 0.4.0 looked for that line, waited 0.5 seconds and sent the row without a response ([AgentGuard#335](https://github.com/timeplus-io/AgentGuard/issues/335)). Plugin 0.4.1 takes the response items written since the request before, and does not wait.
- **A shell command or a patch does not have the id the response names.** The model calls one function, `exec`, with a script. The response has that call as `{"id": "call_<32 hex>", "name": "exec"}`. Each command the script runs is a tool call with a `tool_use_id` of its own, `exec-<uuid>`, and `tool_name` `Bash` or `apply_patch`. One `exec` call ran four commands in one session and none in another.
- **A function the model calls directly has the id the response names.** Seen for `spawn_agent` and `wait_agent`, whose tool rows have `tool_name` `collaborationspawn_agent` and `collaborationwait_agent`.
- **A tool call is linked to its model request by time.** Codex starts the tool calls of a response at about the time it reports the request as completed: `pre_tool_use` came from 43 ms before `post_model_request` to 118 ms after it. So the `tool_invoke` row of a call can come before the `llm_response` row of the request that asked for it. A tool call belongs to the request of the same agent (same `agent_id`, or none for the main agent) that began last before it: its `pre_model_request` is before the call, and the next one is after. The Agent Monitor links a call this way when no response names its id.
- **A sub-agent's rows are in the session of the main agent**, with `agent_id` and `agent_type` in the payload. While the main agent waits (`wait_agent`), the sub-agent's model requests and tool calls lie inside that tool call.
- The hook payload has a `response_id`, and it equals the `response_id` of the closing line in the session file.
- Not seen in these sessions: a compaction, a failed request, a permission request, `update_plan` (not available in `codex exec`), MCP tools, and the interactive Codex.

Notes:

- To read replies only, filter on `assistant_message != ''` or on `raw_hook_name IN ('llm_output', 'stop')`. Counting `llm_response` rows counts model requests plus turns.
- The text of a model request is **not** in `assistant_message`, so that the column keeps one meaning and the final reply is not in two rows. Rule rp-002 therefore does not read the text an agent writes between tool calls.
- A turn that the user interrupts, or that ends on an API error, has no `llm_response` row for the end of the turn.
- A `Stop` fired inside a Codex sub-agent is left out, as a prompt is. The end of a sub-agent is `SubagentStop` for both agents, which is not mapped.

### `tool_invoke`

A tool call started.

| | Claude Code | Codex |
|---|---|---|
| Hook | `PreToolUse` → `before_tool_call` | `PreToolUse` → `pre_tool_use` |
| `tool_name` | `Bash`, `Read`, `Edit`, `Agent`, `mcp__server__tool`, ... | `Bash` for a shell command, `apply_patch`, `update_plan`, MCP tools |
| `tool_input` | The arguments as a JSON array with one object: `[{"command":"ls"}]` (the view reads them with `json_query`, which returns an array) | The arguments as a JSON object: `{"command":"ls"}`, or the text if Codex gives a string |
| `provider`, `model` | Empty | Set |
| Payload | `tool_use_id`, `tool_input`, `cwd`, `permission_mode`; inside a sub-agent also `agent_id`, `agent_type` | `tool_use_id`, `tool_input`, `cwd`; inside a sub-agent also `agent_id`, `agent_type` |

Notes:

- `tool_use_id` in the payload pairs the row with its `tool_complete` row.
- A call the user denies: Claude Code has a `tool_invoke` row and no `tool_complete` row. Codex asks before the call starts, so a denied call has a `permission_request` row and no `tool_invoke` row.
- Codex on the OTel path: both tool rows come from one span sent when the call has ended. `tool_invoke` has the start time but arrives with `tool_complete`.

### `tool_complete`

A tool call ended.

| | Claude Code | Codex |
|---|---|---|
| Hook | `PostToolUse` → `after_tool_call`; `PostToolUseFailure` → `tool_call_failure` | `PostToolUse` → `post_tool_use` |
| `tool_result` | `tool_response` as a JSON array with one element; for a failure the error text | `tool_response`: text, or JSON (a shell call gives `{"exit_code", "output"}`) |
| `tool_success` | `false` for `tool_call_failure`, and for a call the user interrupted (`tool_response.interrupted`) | `false` only when an MCP tool response has `isError: true` |
| `tool_duration_ms` | `duration_ms`, measured by Claude Code | `agentguard.duration_ms`, measured by the plugin between the two hooks; 0 if it missed the first |
| `provider`, `model` | Empty | Set |

Notes:

- A Codex shell command that exits with an error is still a success here. The hook reports the output and exit code as data, and the mapping does not read the exit code.
- On the Codex OTel path `tool_success` is always `true`.
- `mv_cim_metrics_claudecode_tools_v2` and `mv_cim_metrics_codex_tools` count `tool.call` and `tool.success` from these rows.

### `permission_request`

The agent stopped to ask the user whether it may run a tool.

| | Claude Code | Codex |
|---|---|---|
| Hook | `PermissionRequest` → `permission_request` | `PermissionRequest` → `permission_request` (hooks path only) |
| `tool_name`, `tool_input` | The call it asks about | The call it asks about; `tool_input.description` says why |
| Payload | `permission_suggestions`, `permission_mode` | `tool_input` |

There is no row for the user's answer. If the user allows the call, the tool rows follow.

How often this row occurs depends on the plugin version. Up to Claude Code plugin 0.10.0 the plugin answered every `PreToolUse` hook with `permissionDecision: "allow"`, which approved the call in place of Claude Code's own prompt, so the row was rare. From 0.11.0 the plugin answers nothing and Claude Code asks the user as it does without the plugin. On the OTel path a Codex permission request is only in `agentguard_hook_events`.

### `permission_denied`

Claude Code only: `PermissionDenied` → `permission_denied`. Claude Code denied a tool call on its own (for example in auto mode). The row has `tool_name`, `tool_input`, and the reason in `block_reason` (payload `reason`).

This type did not occur in the real sessions used for the check.

### `notification`

Claude Code only: `Notification` → `notification`. The payload has `notification_type` and `message`. Types seen: `idle_prompt` (the agent has been waiting for the user), `permission_prompt` (it waits for a permission), `quota_auto_resume_fired`.

### `prompt_context` and `llm_context`

Claude Code only. They are not Claude Code hooks: the plugin builds them from the transcript, for rules and analysis that need the whole conversation.

| | `prompt_context` | `llm_context` |
|---|---|---|
| Sent with | `UserPromptSubmit` | `Stop` |
| Contains | The conversation before the new turn | The conversation including the turn that ended, with tool results |
| Payload | `message_count`, `messages`, `prompt_id` | The same |

These rows are large. A query that does not need them should name the event types it reads.

## One turn, row by row

A turn in which the agent calls one tool and then answers. Rows are in `event_time` order.

Claude Code:

```
user_input          user_prompt_submit     the prompt
prompt_context      prompt_context         the conversation so far
llm_request         llm_call               first model request starts   (written after the reply)
llm_response        llm_call               first model request ends     (written after the reply)
tool_invoke         before_tool_call
tool_complete       after_tool_call
llm_request         llm_call               second model request starts  (written after the reply)
llm_response        llm_call               second model request ends    (written after the reply)
llm_response        llm_output             the reply
llm_context         llm_context            the conversation with this turn
```

The four `llm_call` rows are written right after the reply, so a streaming query sees them last.

Codex, hooks path:

```
user_input          user_prompt_submit     the prompt
llm_request         post_model_request     first model request starts   (written when it ends)
llm_response        post_model_request     first model request ends
tool_invoke         pre_tool_use
tool_complete       post_tool_use
llm_request         post_model_request     second model request starts  (written when it ends)
llm_response        post_model_request     second model request ends
llm_response        stop                   the reply
```

## Times and order

- `event_time` is the clock of the machine the agent runs on. For a hook it is the moment the plugin handled the hook, shortly after the agent fired it.
- Some rows are stamped with an earlier time than the moment they are written: `llm_request` (the start of the request); both rows of a Claude Code model request, which are written when the turn ends; and, on the Codex OTel path, `tool_invoke` and `session_start` from a span.
- A consumer that keeps a state per session (running, waiting, idle) must not take a Claude Code row with `raw_hook_name = 'llm_call'` as news: it describes the past. Agent Rooms does not read these rows, and the Agent Monitor uses them for counts and for linking tool calls only.
- Rows therefore do not arrive in `event_time` order. Order by `event_time`, and do not assume that a row with an earlier time has already arrived. `_tp_time` is the time the row was written to the stream.
- Claude Code runs most hooks without waiting for the plugin, so two rows of the same moment can arrive in either order.

## Hooks that do not reach the stream

These are sent by the plugins and stored in `agentguard_hook_events`, but no mapping view turns them into a CIM event. A consumer that needs them reads `agentguard_hook_events`, as Agent Rooms and Agent Monitor do.

| What | Claude Code `hook_name` | Codex `hook_name` |
|---|---|---|
| The start of a model request, as it happens | none | `pre_model_request` (the end is mapped) |
| A sub-agent ended | `subagent_ended` | `subagent_ended` |
| Compaction started / ended | `pre_compact` / `post_compact` | `pre_compact` / `post_compact` |
| The user interrupted the turn | none | `interrupt` |
| The turn ended on an API error | `stop_failure` | none (a failed attempt is a `post_model_request` with `status: failed`) |
| An instruction file was loaded | `instructions_loaded` | none |
| Task list | `task_created`, `task_completed` | none (the plan is a `tool_invoke` of `update_plan`) |
| Model or settings changed | `model_switched`, `config_change` | none |

## Differences between the two agents

What a consumer still has to know about the agent. Each is a gap in the normalization.

| # | Difference | Claude Code | Codex |
|---|---|---|---|
| 1 | Model requests | An `llm_request` and an `llm_response` row per request, written when the turn ends. With the response (plugin 0.9.0) | An `llm_request` and an `llm_response` row per attempt, written when the request ends. With the response (plugin 0.4.1): other key names on the OTel path, no stop reason, no size of thinking, and the ids of shell commands are not in it |
| 2 | `provider` and `model` | Only on `session_start`, `llm_request` and `llm_response` rows | On every row |
| 3 | A failed tool call | `tool_success = false` | `false` only for an MCP error; a failed shell command counts as a success |
| 4 | A denied tool call | `tool_invoke` with no `tool_complete`; `permission_denied` when Claude Code denies it itself | `permission_request` with no `tool_invoke` |
| 5 | Waiting on the user | `permission_request`, `notification` | `permission_request` on the hooks path; nothing on the OTel path |
| 6 | The whole conversation | `prompt_context`, `llm_context` | Not sent |
| 7 | An interrupted turn | No row; the turn has no `llm_response` | No row in this stream; `interrupt` in `agentguard_hook_events` |
| 8 | `session_start` rows per session | One for each start, resume, clear and compaction | One (two on the OTel path once the session has ended) |
| 9 | `tool_input` and `tool_result` | A JSON array with one element | The object or text itself |
| 10 | `tool_result` of a shell command | Claude Code's response object (`stdout`, `stderr`, `interrupted`, ...) | `{"exit_code", "output"}` |
| 11 | Tool names | Claude Code's tools (`Read`, `Grep`, `Edit`, `Agent`, ...) | Mostly the shell: reading and searching files are shell commands, edits are `apply_patch` |

Differences 10 and 11 come from the agents themselves. The others are choices of the plugins or the mapping views and can be removed there. The rule for doing so: change the agent's mapping view so that all agents give the same rows, not a single consumer.

## Who reads what

| Consumer | Event types |
|---|---|
| `mv_tool_event_v2` (fills `agentguard_tool_event`, which the rules read) | `tool_invoke`, `tool_complete`, `permission_request` |
| `mv_rule_rp001_v5` Injection Chains | `tool_complete` (outside content) and `tool_invoke` (risky action) through `agentguard_tool_event`; `user_input` |
| `mv_rule_rp002_v5` Sensitive Data | `tool_invoke`, `tool_complete` through `agentguard_tool_event` |
| `mv_rule_rp002_msg_v5` Sensitive Data | `user_input`, `llm_response` |
| `mv_rule_rp003_v5` Dangerous Commands | `tool_invoke` through `agentguard_tool_event` |
| `mv_rule_rp004_v4` Supply Chain | `tool_invoke` through `agentguard_tool_event` |
| `mv_cim_metrics_*_tools*` | `tool_complete` |
| Dashboards | `user_input`, `llm_request`, `llm_response`, `tool_invoke`, `tool_complete`, `session_end`, `permission_request`, `permission_denied`, `notification` |
| Agent Rooms | `session_start`, `session_end`, `user_input`, `llm_response` (not the rows of Claude Code model requests), `tool_invoke`, `tool_complete` |
| Agent Monitor | The same, plus `permission_request`, `notification` |

## Where this is defined

| File | What |
|---|---|
| `ddl/010_agentguard_cim_event.sql` | The stream |
| `ddl/073_mv_cim_claudecode_v4.sql` | Claude Code mapping |
| `ddl/070_mv_cim_codex_v2.sql` | Codex mapping, hooks path |
| `ddl/014_mv_cim_openinference.sql`, `ddl/050_mv_cim_openinference_hooks.sql` | Codex mapping, OTel path (and any OpenInference exporter) |
| `ddl/009_agentguard_hook_events.sql` | The stream the plugins write to |
| `tests/codex-hooks/hook-rows.json` | One Codex session as the plugin writes it |
| `tests/simulator/` | Simulated Claude Code and Codex sessions in the plugins' row shape |

When a mapping view is replaced (a new `_vN` view), update this document in the same change.
