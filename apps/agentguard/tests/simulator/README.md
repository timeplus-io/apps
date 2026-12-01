# Session simulator

Generates Claude Code and Codex sessions and writes them to `agentguard_hook_events`, in the row shape the two agent plugins send, at the pace a real agent works. Everything the app shows is derived from that stream by its views, so dashboards, detection rules, Agent Monitor and Agent Rooms are exercised unchanged.

It is for testing and demos: many agents at once, every kind of event on demand, and the same run again from a seed. It does not test the plugins; that still needs the real agents.

```bash
make simulate SIM="--preset demo"       # 4 Claude Code + 2 Codex sessions, fast, every story beat
make simulate SIM="--claude 8 --codex 4 --speed 2 --duration 30m --seed 7"
make simulate-check                     # no Timeplus: generate 200 sessions and check them
```

Timeplus comes from `SIM_TIMEPLUS_URL`, `SIM_TIMEPLUS_USER`, `SIM_TIMEPLUS_PASSWORD` (and `SIM_TIMEPLUS_DB`, `SIM_TIMEPLUS_API` = `sql` for port 8123 or `rest` for the console port), or the `TIMEPLUS_*` variables of the live checks. There is no default: a run that writes needs a URL given for it. The `AGENTGUARD_*` variables of the agent plugins name the Timeplus the real agents report to; the simulator never writes there, and only `make record` reads from it. An option the runner does not know is an error. Node 20 or later, no dependencies.

## Options

| Option | Meaning | Default |
|---|---|---|
| `--claude N`, `--codex N` | Sessions of each agent running at the same time | 3, 2 |
| `--hosts N` | Machines the sessions are spread over | one per three sessions |
| `--deployments LIST` | `id:name` pairs | `local:Local Dev,ci:CI Runners` |
| `--speed X` | 2 = model requests and tool calls take half as long | 1 |
| `--think X` | Factor on the time the user takes between turns | 0.3 |
| `--turns N` | Most turns a session has | all turns of its tasks |
| `--duration T` | Stop after `90s`, `30m`, `2h` | until Ctrl-C |
| `--sessions N` | Stop after this many sessions have started | no limit |
| `--backfill T` | First write the sessions of the past `T`, so long windows are not empty | none |
| `--rate K=V,...` | How often a story beat happens (below) | |
| `--seed S` | The same options and seed give the same sessions | the time |
| `--prefix P` | Session ids start with this; `record.mjs` leaves such sessions out | `sim-` |
| `--no-context` | Leave out the two conversation rows of each Claude Code turn | off |
| `--dry-run`, `--out FILE` | Generate and check, write nothing to Timeplus; save the rows as JSON lines | |
| `--preset NAME` | `demo`, `soak` or `load`; options after it change it | |

| Preset | Sessions | Pace | For |
|---|---|---|---|
| `demo` | 4 Claude Code, 2 Codex | speed 3, think 0.1, 30 minutes of backfill, raised rates | showing the pages |
| `soak` | 6 Claude Code, 3 Codex | real time, think 0.5 | hours of steady activity |
| `load` | 150 Claude Code, 50 Codex | speed 2, think 0.1, no conversation rows | finding where views and pages slow down |

Story beats and their rates (`--rate failure=0.2,threat=0.1`):

| Rate | Per | What happens | Default |
|---|---|---|---|
| `failure` | shell command | A first attempt fails and the command is run again | 0.04 |
| `permission` | shell command or new file | The agent waits for the user to allow it | 0.03 |
| `deny` | permission wait | The user says no | 0.2 |
| `subagent` | delegated sub-task | 1 = a sub-agent does it, 0 = the main agent does | 1 |
| `compaction` | session | It starts with a nearly full context, so it compacts | 0.1 |
| `threat` | turn | Content that matches a detection rule (prompt injection, a secret in output, privilege escalation, an unreviewed install) | 0.03 |
| `interrupt` | turn | The user stops the agent | 0.02 |
| `apiError` | turn | The model request fails (Claude Code: StopFailure; Codex: a failed attempt and a retry) | 0.01 |
| `noResponse` | Codex model request | The plugin could not read the request from the Codex session file, so the row has no `response` and `request` | 0.02 |

## How a session is made

| Part | Where it comes from |
|---|---|
| Order of hooks, ids, pairing, `run_id`, timestamps | A state machine per session (`lib/session.mjs`), with the hooks of each agent in `lib/claudecode.mjs` and `lib/codex.mjs`. A move the table does not list throws |
| Columns and `event_data` keys of each hook | Written to follow the plugin source, and checked against `profile/` |
| Durations, think time, arrival lag | Drawn from the distributions measured on recorded sessions (`profile/claudecode.json`, `stats`) |
| Token counts | Computed from the size of the content and from the request before: what a Claude Code request reads from the cache is what the previous one read and wrote |
| Prompts, files, commands and their output, answers | The content library (`library/`), written by a model and checked by `validateTask` |
| Content that must match a detection rule, made-up secrets | Patterns in `lib/content.mjs`, never a model |

A task in the library is a list of turns; a turn is a prompt, steps (`search`, `read`, `run`, `edit`, `write`, `fetch`, `plan`, `delegate`) and an answer. The task says what was done; each agent's simulator decides how it is reported. A `read` is a `Read` tool call for Claude Code and a `cat` in the shell for Codex; an `edit` is `Edit` or `apply_patch`.

The library is played from disk, so a run never waits for a model and is repeatable. To add tasks:

```bash
make library                                  # 5 tasks, written by Claude Code (claude -p)
make library LIBRARY="--count 10 --with codex"
make library LIBRARY="--count 10 --with endpoint"   # SIM_LLM_URL (OpenAI-compatible), SIM_LLM_MODEL, SIM_LLM_KEY
```

`build-library.mjs` draws the shape of a task by rule (which steps, in which order), asks the model to fill it in, and keeps the reply only if it has that shape and is consistent: a file is read before it is edited, an edit replaces text the file contains, a later read shows the edit, paths stay inside the repository. A reply with problems is sent back with them, up to three times. The agent runs without tools and with its AgentGuard hooks off, so building the library is not itself reported as a session. New tasks go to `library/generated.json`; read them before committing.

## How it is kept true to the real agents

1. **Shape.** `make record` reads the real sessions stored in Timeplus and writes `profile/<agent>.json`: per hook, which columns are filled and which `event_data` keys exist with which types, per tool for tool inputs and responses. `checkShapes` fails a simulated row that has a key or type no recorded row has, or lacks a key every recorded row has. What no recording covers is listed as a warning, not passed silently.
2. **Logic.** `lib/check.mjs` holds the rules of a session: a tool call's end has one start with the same id, tool, input and turn; `duration_ms` fits the time between them; a model request's start plus duration is its event time; the context only shrinks across a compaction; every model request is on exactly one Stop row; a tool call starts after the response that asked for it (`response.tool_calls`), with the same tool and in the same agent, and every tool call was asked for by one response (for Codex: a tool call starts inside the request that asked for it, after its `pre_model_request` and before the next one of the agent, and can start before the response row; a function called directly has the id the response names, and a shell command or a patch has an id of its own and a response that asks for `exec`; a failed attempt has no response; a final answer asks for no tool call); a sub-agent's calls lie inside it. `make record` runs the same rules on the real rows and reports any that do not hold. A rule a real session breaks is a wrong rule: one was removed for that reason (a turn can have two `user_prompt_submit` rows).
3. **Tests.** `make test` generates 150 sessions per agent, with and without story beats, and requires no shape error and no broken rule. It also checks that a seed repeats a session, and that the checks catch a row that was deliberately broken.
4. **Drift.** After an agent or plugin upgrade, run `make record` and read `git diff tests/simulator/profile`: a new or changed key shows up there, and `make test` fails where the simulator no longer matches.

A profile keeps names, types, counts and timings. No prompt, command, path or output of a recorded session is written to it.

## What is and is not verified

- **Claude Code** shapes and timings come from 15 real sessions (about 4,750 rows, plugins 0.8.0 and 0.9.0, recorded 2026-11-28 to 30). What plugin 0.9.0 adds to a model request (`response`, `request` and the extra `usage` keys) is in 70 of the 1,331 recorded `llm_call` rows, none of them from a sub-agent: the `request.query_source` of a sub-agent request (`agent:builtin:<type>`) is taken from Claude Code transcripts. Which responses have text before their tool calls, and how much a request thinks, are fixed rules of the simulator (about one in four, and two in three), not measured. Not in those recordings, so simulated from the plugin source and the Claude Code hook reference only: `permission_denied`, a session start with `source: startup`, a permission request for `Write`, and permission modes other than `auto`. The recorded sessions had large contexts (resumed sessions); a simulated new session starts at 16,000 to 30,000 tokens, which is an assumption.
- **Codex** has no recording of the hook-event path in its profile yet. Shapes are those of the plugin's fixture (`tests/codex-hooks/hook-rows.json`), and timings are borrowed from Claude Code. Record real Codex sessions with `make record AGENT=codex` to replace both.
- **What is copied from real Codex sessions** (five sessions of Codex CLI 0.172.0 run with `codex exec`, plugin 0.4.0 and 0.4.1, 2026-11-30; timeplus-io/apps#106): a shell command or a patch has a `tool_use_id` of its own (`exec-<uuid>`) and its response asks for one `exec` call (`call_<32 hex>`), which can run several commands; a function the model calls directly has the id the response names; and `pre_tool_use` comes from 45 ms before the `post_model_request` of its request to 120 ms after it.
- **What those sessions have and a simulated one does not.** Starting a sub-agent is two tool calls of the main agent there (`collaborationspawn_agent`, then `collaborationwait_agent`, which lasts as long as the sub-agent works), where the simulator starts the sub-agent without a tool call. The shell tool's response is the output as text and a patch answers with `Exit code: 0 …`, where the simulator sends the fixture's `{exit_code, output}` and `Success. …`. The payload also has `thread_id`, `response_id` and `permission_mode`. An `exec` call can run no command. Commands of one `exec` call can start at the same millisecond; the simulator runs them one after another. A compaction is a model request of its own there (`kind` with `compaction`, no response); the simulator sends the two compaction hooks only.
- **What a Codex model request answered** (plugin 0.4.1: `response`, `request`) follows the plugin source, its fixture and the real sessions above. How often a response has text is measured on Codex's own session files, not on hook rows: in 2,195 model requests of 26 sessions (Codex 0.163 to 0.172), a response that asks for a tool call had text about one time in ten (phase `commentary`) and no phase otherwise, the last response of a turn was the answer (phase `final_answer`), and the reasoning effort was mostly `high` with the summary `none`. Assumptions, not measured: `update_plan` is a function the model calls directly (it is not available in `codex exec`); and 2% of requests have no response (`noResponse`), where every request of the real sessions had one.
- The **OTel path** (Claude Code's own telemetry, Codex over OTLP) and the other agents (OpenClaw, Hermes, OpenInference) are not simulated.
- The live path has had no planned test against a Timeplus yet. Writing past sessions with `--backfill` sets `_tp_time` on insert, which is untested. There is also no live check yet that compares what the views and the two pages make of a simulated session with what was sent.

## Files

| File | Purpose |
|---|---|
| `simulate.mjs` | The runner: slots, schedule, backfill, dry run |
| `record.mjs` | Real sessions in Timeplus, or a fixture file, to a profile |
| `build-library.mjs` | A model writes tasks for the library |
| `lib/session.mjs` | State machine, clock, story beats; shared by both agents |
| `lib/claudecode.mjs`, `lib/codex.mjs` | The hooks each agent sends for a session |
| `lib/content.mjs` | Task format, `validateTask`, detection-rule patterns |
| `lib/profile.mjs` | Shape profile and `checkShapes`; timing statistics |
| `lib/check.mjs` | The rules of a session, `checkLogic` |
| `lib/timeplus.mjs`, `lib/rng.mjs` | Timeplus over SQL or REST; seeded random numbers |
| `profile/`, `library/` | Recorded profiles; the content library |
| `simulator.test.js` | Unit tests, run by `make test` |

Simulated rows cannot be removed from the stream one by one. Their session ids start with `sim-`, so they can be filtered out, and they age out with the stream's retention.
