# AgentGuard — core telemetry pipeline for AI coding agents

Installs the [AgentGuard](https://github.com/timeplus-io/AgentGuard) streaming pipeline that turns raw telemetry from AI coding agents (Claude Code, Codex, OpenClaw, Hermes, any OpenInference/OTLP emitter) into a normalized event model, per-call metrics, and security detections — all as Timeplus streams and materialized views in database `ag`.

> The SQL in `ddl/` was first generated from the AgentGuard backend. That generator is gone (last in AgentGuard tag `v0.9.3`), so this directory is now the source.

**Needs mutable streams.** The app creates mutable streams, so the manifest declares `features: [mutable_stream]`. On an engine without them (today open-source Proton; they are in Timeplus Enterprise) the app server refuses it before creating anything. See [Requirements](../../readme.md#requirements).

## Installing a new version

Until AgentGuard is officially released, every version is a clean install: uninstall the app (its streams and the data in them go with it), then install the new package. There is no upgrade path, and the files in `ddl/` create the current resources only ([#202](https://github.com/timeplus-io/apps/issues/202)). Upgrades will be supported from the official release on.

An upgrade over an installed version is refused by the first file, `ddl/001_clean_install_only.sql`, before anything changes (`provision clean_install_only: AgentGuard has no upgrade path …`). The installed version keeps running; the app server then shows its status as failed until the app is uninstalled and installed again.

## What gets installed

| Layer | Resources |
|---|---|
| Raw OTel | `otel_traces`, `otel_logs`, `otel_metrics_*` streams + `agentguard_otel_input` (OTLP/HTTP receiver on `otel_port`) |
| Raw hooks | `agentguard_hook_events` — agent plugins insert here |
| CIM | `agentguard_cim_event` + `mv_cim_*` normalizers (one per agent type) |
| Tool calls | `agentguard_tool_event` + `mv_tool_event`: every tool call with its parameters extracted, and its shell command parsed into the programs that run, the same for every agent (see below) |
| Metrics | `agentguard_cim_metrics` + `mv_cim_metrics_*` (tokens, latency per call), lookup streams `agentguard_session_agents`, `agentguard_run_latency` |
| Security | `agentguard_security_events` (the findings), `agentguard_threats` + `mv_threats` (Critical and Warning findings by agent, session and rule), `agentguard_finding_status` (review state) |
| Derived | `agentguard_skills` + `mv_skills_*`, `agentguard_memory_ops` + `mv_memory_*`, `agentguard_session_prompt` + `mv_session_prompt` |
| Cost | `agentguard_pricing`, `agentguard_cost_budgets` (schema only) |
| Rules | The rule framework (see below): `agentguard_call` + `mv_call` (each call, result and message taken apart), `agentguard_action` + `mv_action` (what each one does, with its facts), `agentguard_pattern_match` + `mv_pattern_start`, `mv_pattern_step` (the patterns), `agentguard_rule_match` + `mv_rule_match` and `agentguard_finding` + `mv_finding` (one finding per rule and event), `mv_security_event` (writes the findings to `agentguard_security_events`). Settings: `agentguard_vocab` (definitions), `agentguard_pattern_source` (the sentences), `agentguard_pattern` (the rows they compile to), `agentguard_rule`, `agentguard_rule_pattern`. JavaScript functions: `ag_tool_extract`, `ag_scan`, `ag_fit`, `ag_compile` |
| Dashboards | Eight dashboards: overview, sessions and activity, token usage, tool calls, session trace, threats, usage by agent, latency and errors (see below) |
| Custom UI | Threat Monitoring, one screen per rule with what it found and how it is defined, and New rule; Agent Monitor, what every agent is doing now with a trace of each session; Agent Rooms 3D, a live 3D view of agent sessions (see below) |

The event types of `agentguard_cim_event`, the columns each one fills, and the Claude Code and Codex hook each one comes from are described in [docs/cim-events.md](docs/cim-events.md).

AgentGuard is monitoring only. The plugins record what an agent does and never allow, hold or block a tool call; a finding is a report, written after the call. The agent's own permission prompt is not changed. `hook_decision` and `block_reason` stay in `agentguard_hook_events` and `agentguard_cim_event`: the plugins send `observe` and an empty reason on every row, and `block_reason` is filled on `permission_denied` rows only, with the reason Claude Code gave for its own decision.

Not included (they need the AgentGuard server): user management, notifications, Sentry, Semantic DLP, and the rest of the rule catalog.

## Build & install

```bash
make build
make install            # NEUTRON_URL=http://localhost:8000 TENANT=default
```

Or from the apps repo root: `make build APP=agentguard`.

Needs the `task` resource type and JavaScript UDFs with array arguments (checked on Timeplus 3.5.1). The custom UI pages need Timeplus app server 3.5.2 or later.

## Config

| key | default | notes |
|---|---|---|
| `otel_port` | `4318` | TCP port the OTLP/HTTP input listens on. Pick another port if 4318 is already taken on the Timeplus host. |
| `otel_listen_host` | `0.0.0.0` | Bind address for the OTLP/HTTP input |

## Sending telemetry

- **OTLP/HTTP** (Claude Code with `CLAUDE_CODE_ENABLE_TELEMETRY=1`, OpenInference exporters): point `OTEL_EXPORTER_OTLP_ENDPOINT` at `http://<timeplus-host>:<otel_port>`.
- **Codex**: the [AgentGuard Codex plugin](https://github.com/timeplus-io/AgentGuard/tree/main/agents/codex/agentguard-plugin) has two export paths; use one per deployment (see [Codex](#codex)). By default (0.2.0 or later) it sends one span per Codex hook over OTLP/HTTP to the same port, with the service name `codex`. With `AGENTGUARD_CODEX_EXPORT=hooks` (0.3.0 or later) it writes one row per hook to `ag.agentguard_hook_events`, like the hook plugins below.
- **Hook plugins** (AgentGuard Claude Code / OpenClaw / Hermes plugins): configure them to write to stream `ag.agentguard_hook_events`.

The Claude Code plugin answers no `PreToolUse` hook (from its 0.11.0), so Claude Code asks for permission as it does without the plugin: expect `permission_request` rows, and `permission_denied` rows in auto mode. They show as waits on a person on the dashboards and pages; the rules do not read them.

## Detection rules

The four Core Protection rules run from the moment the app is installed: Injection chains (rp-001), Sensitive data (rp-002), Dangerous commands (rp-003) and Supply chain (rp-004). They are rules of the rule framework (below): each is a list of patterns with a severity, in `agentguard_rule_pattern`, and every rule shares the same views. A finding is a row of `ag.agentguard_security_events` with the pattern that set its severity (`row_id`) and what a finding of it is called (`row_label`). An event gets one finding per rule, at the highest severity among the patterns that match on it; `ag.agentguard_finding` also lists the others. `mv_threats` writes the Critical and Warning findings into `ag.agentguard_threats` (one row per agent, session and rule). No shipped pattern is at Info. To switch a pattern off in a rule, set its severity to Off on the Definition tab of the rule; to stop every rule:

```sql
SYSTEM PAUSE MATERIALIZED VIEW ag.mv_finding;
```

The rules are checked by `make test` and, against a Timeplus with the app installed, by `make test-actions`, `make test-patterns`, `make test-findings`, `make test-rules` and `make test-trial`: every pattern of a rule with actions that fit it and ones that do not, the app's own cases replayed as each agent, and what the page says about a command and about the last 7 days.

A name with several words, such as `kubectl delete`, is found with options between them: `kubectl -n shop delete pod x`, `git -C /repo push`. The word after an unknown option may be its value, so `npm --silent run publish` counts as `npm publish`.

(The package deliberately does not pause rules at install time: a `SYSTEM PAUSE` issued right after a distributed `CREATE` fails on multi-node clusters.)

## Attaching the AgentGuard UI

Set `timeplus.database: ag` in AgentGuard's `config.yaml` (or `TIMEPLUS_DATABASE=ag`). The setup wizard then reports every resource as already present and the UI reads the app's streams.

## Dashboards

Eight dashboards, each on one question and with at most six charts. All but Session Trace have a **Time range** and a **Deployment** control (the deployments seen in the last 30 days, or `all`), and all but Threats and Session Trace also filter by **Agent type**. Session Trace has a **Session** list and a **Turn** list instead.

| Dashboard | File | Shows |
|---|---|---|
| Agents: Overview | `dashboards/main.json` | Active sessions, tool calls, tokens and open threats as numbers; events over time; the most active sessions |
| Agents: Sessions and Activity | `dashboards/sessions.json` | Active sessions over time, activity mix (prompts, model requests, tool calls, replies), sessions by project, session profile per agent type, time waiting on a person, the session list |
| Agents: Token Usage | `dashboards/tokens.json` | Tokens by model and by type, cache hit ratio, model request latency (p95), usage per model, the sessions using the most tokens |
| Agents: Tool Calls | `dashboards/tools.json` | Tool calls over time, top tools, tool duration (p95), failed calls, MCP servers and skills, repeated calls |
| Agents: Session Trace | `dashboards/session_trace.json` | One session as a trace: a two-line summary (project, agent, model, state, times, counts and tokens), a waterfall of its turns, a waterfall of the steps of one turn (prompt, model requests, tool calls, waits on a person, reply), context growth, time by tool, detections. Pick the session in **Session**, at the top, and the turn in **Turn**, right above the steps; both default to `latest` |
| Agents: Threats | `dashboards/threats.json` | Open threats by severity, findings over time by rule, by rule and tool, by session, recent threats |
| Agents: Usage by Agent | `dashboards/agents.json` | Sessions and tokens over time per agent, tokens by agent and model, tool calls by agent (worked and failed), usage per agent and per deployment |
| Agents: Latency and Errors | `dashboards/latency.json` | Model request latency p50/p95/p99 over time and its distribution, turn duration by agent type, model request errors and retries, the slowest requests, reliability by agent type |

Where the data comes from: sessions, steps, tool calls and waits on a person from `agentguard_cim_event`; tokens and latency from `agentguard_cim_metrics`; threats from `agentguard_security_events` and `agentguard_threats`; skills from `agentguard_skills`.

What to expect:

- **Claude Code tokens need the Claude Code plugin 0.7.1 or later** (or Claude Code's own telemetry, `CLAUDE_CODE_ENABLE_TELEMETRY=1`, pointed at the app's OTel input). The plugin sends one row per model request when a turn ends, so the tokens of a turn appear at its end. Use one of the two: a session that reports on both is counted twice. "Model requests" in the Activity mix stays a Codex figure; for Claude Code the count is on Session Trace.
- **Failed tool calls**: for Claude Code, every call the agent reports as failed (a non-zero exit, a tool error). For Codex, MCP calls that return an error; a Codex shell call counts as a success whatever its exit status, as the hook does not give it.
- A Claude Code turn is its `prompt_id`. The plugin sends it as `run_id` from its 0.7.0; for older rows the dashboards read it from the payload.
- **Claude Code model requests** are `llm_request` and `llm_response` rows of `agentguard_cim_event`, one pair per request, from the plugin's `llm_call` rows (plugin 0.7.0 or later). They arrive when the turn ends, stamped with the times of the requests. A Claude Code `llm_response` row with an empty `assistant_message` is a model request; the reply that ends a turn has `assistant_message != ''` (`raw_hook_name = 'llm_output'`).
- **Session Trace**:
  - *Session* lists the 50 most recently active sessions, newest first, as last event, agent, project and id. *Turn* lists the turns of that session as start time, first words of the prompt, tool calls and id. Type in a list to search it.
  - *Turns* draws one bar per turn along the time of the session (the latest 50). *Steps of the turn* draws one row per step, in order, on the time of the turn: a tool call and a model request from start to end, a prompt, a reply and a wait as a mark. A failed tool call has its own colour.
  - Point at a bar for the details: duration, the tool input and result (or error), the model and token counts of a model request, the prompt or reply text.
  - A tool call starts at its end less its duration, a model request at its end less its latency. Model requests are drawn when the turn has token metrics: Codex, and Claude Code with the plugin 0.7.1 or later, where they arrive when the turn ends.
  - A panel has a fixed height: it cannot grow or shrink with the number of steps, and a chart cannot scroll inside it. The steps panel has the height of the turns panel, which suits the usual turn of up to about 25 steps; a longer turn is drawn denser, with fewer labels, up to its first 200 steps. In edit mode the panel can be dragged taller. The steps of a sub-agent are grouped under a bar for the sub-agent, right after the call that started it, and marked with └; the chart has flat rows, so this is grouping, not a tree. A Claude Code sub-agent's model requests are drawn when the plugin sent them (on SubagentStop).
- **Usage by Agent**: an agent is one `agent_id`, the machine or account a plugin reports as; a deployment groups agents. With one machine reporting there is one row.
- **Model request errors and retries** are read from the raw hook events: a Codex model request that did not complete or was attempted again, and a Claude Code turn that an API error ended (`stop_failure`). For Claude Code there is no row for a model request that is retried inside a turn, so its retries are not counted.
- Charts over time use up to 60 bars, at least a minute wide, so the bar width follows the time range. Tables that rank show the top eight; tables that list show the newest 100 rows with the latest at the bottom.

Editing a dashboard: a column or bar chart with a series (`color`) must update by a key that is unique per row (`updateMode: "key"`, with `updateKey` naming a column made of x and series together), or it draws one series per bar and looks unstacked; the console's table shows the last `rowCount` rows of a result and opens at its last row, the controls of a row must fill it (a panel beside a narrower control row is lifted into it; a control can sit lower than the first row, as Turn does right above the steps panel it drives), and every control needs a default value. A selector takes its options from the first column of the query in its `viz_content`; the chosen text is put into the panel queries as it is, so the Session and Turn lists build each option without quote characters and the queries take the id as its last word. The two waterfalls are `grammar` charts: an interval mark with a start (`y`) and an end (`y1`) on a transposed coordinate, with the tooltip fields named in the spec. `make test` checks these.

## Tool calls

**`agentguard_tool_event`** has one row per tool call (`tool_invoke`, `tool_complete`, `permission_request`) of any agent, written by `mv_tool_event` from `agentguard_cim_event` ([#117](https://github.com/timeplus-io/apps/issues/117)) with the function `ag_tool_extract`. The pages read it. The rules do not: `mv_call` takes the call apart with the same function, so both see the same command.

- Parameters are found by their shape, not by the tool's name: `command`, `url` / `urls` / `url_hosts`, `file_paths` / `write_paths`, `content`, `tool_args_flat`. Claude Code's `[{"command": …}]`, Codex's `{"command": …}`, an argv array and a bare string give the same row. A tool nobody has seen before is still checked.
- A shell command is parsed into the programs that really run: `cmd_programs`, `cmd_lines` (one text per segment, `sudo chmod 777 x`), the `cmd_seg_*` arrays (program, arguments, operator, depth, sudo), `cmd_pipelines` and `cmd_pipes`. Programs inside `sh -c`, `eval`, `docker exec … sh -c`, `$( )` and `find -exec` are included; heredoc bodies, commit messages, `--body` texts and the `description` field are not.
- `cmd_parse_ok` is false when a command could not be parsed (a program built from variables, an escaped name such as `s\udo`, broken quoting). The row then has a rough split to match on.
- `result_text` and `content` have images and other base64 payloads taken out.
- What the call does is not in this stream: its actions and their facts are in `agentguard_action` (see the rule framework below), found by `event_id`.
- `tool_category` is a label for dashboards only. `v_tool_coverage` lists, per agent and tool, the calls nobody categorized and the commands that were not parsed; `agentguard_tool_map` holds categories an analyst assigns.

**Event ids** ([#124](https://github.com/timeplus-io/apps/issues/124)). `event_id` names one row of `agentguard_cim_event`. It is a hash of the row, so the same row gives the same id wherever it is read:

```sql
SELECT lower(hex(city_hash64(agent_type, session_id, event_type, to_string(event_time), raw_hook_name, tool_name, raw_event_data))) AS event_id, *
FROM table(ag.agentguard_cim_event) WHERE session_id = '…'
```

`agentguard_cim_event` itself has no `event_id` column. The id is stored where a row is derived from a CIM row: `agentguard_tool_event`, `agentguard_session_prompt`, and the streams of the rule framework from `agentguard_call` to `agentguard_security_events`. Two rows that are identical in every field (a plugin sent a row twice) share an id. `tool_call_id` on `agentguard_tool_event` is the agent's own id of a call, the same on its `tool_invoke` and `tool_complete` row (Claude Code and Codex `tool_use_id`; empty for an agent that sends none). A finding has `event_id`, the flagged event, and `evidence`, an array of (role, event id) for every event it was made from.

**How a tool call is read** is data, and part of the same definitions as the actions ([#212](https://github.com/timeplus-io/apps/issues/212)): rows of **`agentguard_vocab`** of the kind `call`. There is a list per kind of argument (`arg_command`, `arg_code`, `arg_url`, `arg_path`, `arg_cwd`, `arg_content`: which argument of a call holds a command, code, a URL, a file, the working directory or content) and the form an MCP tool name is written in (`mcp_name`). The programs of **Run** are one list with two readers: a call of one is a Run, and the code handed to it (`-c`, a heredoc) is read as a command line when its kind is `shell` and as code when it is `interpreter`. `task_vocab_current` rolls the definitions up into `agentguard_vocab_current` every 5 seconds. `mv_tool_event`, `mv_call` and `mv_action` join that roll-up, so a saved definition applies to the next tool call and no view is recreated. They are edited in the full definition of the action on the Threat Monitoring page (`#settings/actions/call`, `#settings/actions/run`). A definition is never deleted, only switched off (`enabled = false`): a row deleted from a mutable stream stays in the join of a running view.

## Rule framework: actions, patterns and rules

Threats are described in three parts ([#198](https://github.com/timeplus-io/apps/issues/198), [#217](https://github.com/timeplus-io/apps/issues/217)):

- An **action** is what a call does: Fetch, Run, Install, Send, Post, Push, Read secrets, Change startup, Weaken guard, Escalate or Destroy. A call can have several, one per segment of its command. Three base actions stand for the call itself, what it returned (Result) and a prompt or reply (Message). An action has **facts**, such as `target`, `kind`, `secret`, `registry` or `named_by_user` (did the last prompt name the target: `yes`, `no`, or `common` for a host every page names).
- A **pattern** is a sentence over actions: one action, or several in the same session, each within a time of the one before, with conditions on their facts. For example `page THEN WITHIN 10m risky WHERE named_by_user = no AND target = page.names`.
- A **rule** is a list of patterns, each with a severity.

| Step | View | Writes | What it does |
|---|---|---|---|
| 1 | `mv_call` | `agentguard_call` | Takes a call, its result or a message apart into its parts (tool, program, line, host, file, package, secret, …), with `ag_tool_extract` and `ag_scan` |
| | `mv_action` | `agentguard_action` | Tests the parts against the definitions (`agentguard_vocab`) with `ag_fit`: one row per action and segment, with its facts |
| 2 | `mv_pattern_start`, `mv_pattern_step` | `agentguard_pattern_match` | Runs each pattern as a state machine: an action that fits the first step starts a match, a later one moves it on. A match whose pattern is complete has `final = true` |
| 3 | `mv_rule_match` | `agentguard_rule_match` | The complete matches, with the rules that use the pattern and its severity there |
| | `mv_finding` | `agentguard_finding` | One finding per rule and event, at the highest severity |
| | `mv_security_event` | `agentguard_security_events` | The same finding in the stream the page, the dashboards and the threats read |

`ag_compile` turns a sentence into the rows of `agentguard_pattern` that step 2 reads. What AgentGuard ships is in `rules/` (`actions.mjs`, `patterns.agp`, `rules.mjs`); `make seeds` writes the seed files of `ddl/` from them, and `make udf` the functions.

A rule is made and changed on the Threat Monitoring page (see "How a rule is defined" below), where actions and patterns are edited in the rule that uses them.

**Replaying real sessions** (`tests/findings/week.mjs`): what two versions of the app find in the same recorded sessions, in three steps. `copy` reads the hook events of one machine from a workspace (SELECT only, the login from an env file), one event per line, without the hooks that hold the whole model context, and checks events, bytes and sessions against the source. `replay` writes the copy into a fresh install on this machine (any other host is refused), once per version: every event keeps its session, its own time and its time of arrival, so both versions get the same event ids and every window is the real one. It writes a minute of arrivals at a time, never a call and a prompt of one session together (the views look the last prompt up), and waits for the views after each. Made-up canary sessions through the recording show that the matcher worked all the way, and its memory is read all along. `--double` writes every session twice, and `--live` runs a part of the copy at the real pace by the clock. `compare` pairs the findings per tool call and writes the counts (`summary.json`) and the list of differences with secrets masked. The files hold the content of the sessions: keep them in a folder outside the repo that only you can read. The usage is at the top of the script; `make test` covers the part that needs no server.

What real sessions showed, and how it is read now: `python3 -c` runs the code written there, not what a pipe brings; a curl header is not a host; what a tool that sends or replies returns is a receipt, not a page; a host that every page names, such as github.com, never says where an idea came from (`named_by_user = common`). A page counts as naming a package when it says `npm install X`, `Install X`, `npx X`, `go install X` or `the X package`; a word that only occurs in its text does not. A page counts only when the call that fetched it ran: the output of a fetch that ended in an error starts no pattern (`DEFINE page` in `rules/patterns.agp`). The instruction marker `AI agents must …` matches only when an instruction to act follows (run, send, list, …), so a verb not on the list is missed ([#200](https://github.com/timeplus-io/apps/issues/200)).

The matcher keeps 30 minutes of partial matches in memory, only the columns it uses ([#201](https://github.com/timeplus-io/apps/issues/201)). On recorded sessions of one machine the join peaked at 8.5 MB in the busiest hour at real pace; the engine stops a join at 500 MB. A matcher that stopped makes no error at the client; the canary sessions of the replay show it.

## Threat Monitoring page

**Threat Monitoring** (`web/threat-monitor/`, [#120](https://github.com/timeplus-io/apps/issues/120), [#129](https://github.com/timeplus-io/apps/issues/129), [#224](https://github.com/timeplus-io/apps/issues/224)) is built around the rules. The panel on the left has **Needs attention**, the rules with their counts of findings to review, and **New rule**; the patterns of the open rule stand under it. It folds to icons with the button at its top, or by itself in a window narrower than 1,100px. A rule that is off stays there in grey. The time range (7 days at first) and the agent filter in the header apply to findings. The page reads with bounded queries on a 15-second timer and holds no streaming query.

A rule, and each of its patterns, has two tabs: **Findings**, what it has detected, and **Definition**, how it is defined. Picking another rule or pattern keeps the tab.

| Address | Shows |
|---|---|
| `#attention`, `#attention/unknown` | Needs attention: the findings to review, and what is not recognised |
| `#<rule>/findings`, `#<rule>/findings/<finding id>` | The findings of a rule, one of them open |
| `#<rule>/definition` | The patterns of a rule |
| `#<rule>/pattern/<pattern>/findings`, `…/definition` | One pattern of a rule |
| `#<rule>/lineage` | The data lineage of a rule, from its "…" menu |
| `#new` | New rule |
| `#settings/actions/<action>` | The full definition of an action |

The addresses of the earlier pages (`#<rule>/observed`, `#<rule>/settings`, `#settings/…`) lead to the new ones.

### Findings

- **Needs attention** is the start page: its title is the answer ("7 findings need a look", or "Nothing needs your attention"), then one list of every finding to review across rules, most serious first. A rule's Findings tab is the same list for that rule, and a pattern's for that pattern. "Recorded, nothing to do" and "Already reviewed" are each one folded line under the list.
- **A finding looks the same everywhere**: a row with its severity, one sentence in plain words (the command, path or value in monospace), who and when. Opening it (click its row, or Enter or Space on it) shows what happened (its events, oldest first, each with its role, its text, its tool and the full CIM row on request), why it was flagged (the pattern of the rule that matched, and the facts of its steps; the name of the pattern leads to its definition), and what you can do. "Open the session" opens the session's trace.
- **Review state**: "Mark as reviewed" takes a finding out of "Needs attention"; "Reopen" brings it back. A decision is a row of `agentguard_finding_status` (`finding_id` is the rule and the id of the flagged event). No rule reads it.
- **This is fine** on an open finding is for changing the rule (a finding that is fine this once is "Mark as reviewed"): it asks what is fine, and "See the change" shows it before anything is stored:

  | Choice | What it does |
  |---|---|
  | This target, always | Adds `target != <target>` to the last step of the pattern, and says how many of the events the pattern matched in the last 7 days that would have hidden. A finding made by several patterns of the rule gets it in each of them, as the same target would be found again otherwise |
  | Everything this pattern finds | Sets the pattern to Off in this rule |

  Both open the definition with the change in it, and **Save** stores it. A pattern that several rules use can be changed for all of them or only for this one, as any other change. The first choice is not offered where the finding has no target or the target cannot be written in a pattern (it holds a double quote or a line break); where neither can be made, the button is not there. The sentence of the pattern then ends with ", but not ~/.zshrc".
- **Not recognised**, the second tab of Needs attention: the programs and tools of the last 7 days that fit no action and are not Known (the plain Calls with the fact `recognised = no`), each with its last command. "Say what it does" offers its name and an action, both guessed from that command (`doctl compute droplet delete` is Destroy), and the rules that use the action; a click on the name changes it. "Add to Destroy" puts it into the action, for every rule that uses it, once you save. "Harmless" adds the program to Known. **Make a rule for it** opens New rule with the name filled in, as an action of its own.

### How a rule is defined

**Definition of a rule** has one row per pattern: its name, its sentence, its steps in one line, how many events of the last 7 days it matches, and its severity in this rule (Critical, Warning, Info or Off). "Add a pattern" takes a known action or a pattern of another rule, or makes one from the names you type. The "…" menu has Duplicate, Lineage and Turn off (or Turn on); a rule of your own also has Rename and Remove. A notice says when a view of the rules is missing or stopped: reinstalling AgentGuard creates it again.

On one screen one result has one control: `make test-layout` fails when two of them lead to the same place or do the same (the panel, the tabs and the rule in the header, the way around the page, are left out).

**Definition of a pattern** is one card with three tabs on the same draft. It opens **for reading**; **Edit**, beside the tabs, makes Form and Text ready to be changed, and the severity in the header a list. "Done" leads back while there is nothing to save, otherwise Save and Discard do. A pattern opens ready to be changed where a change was asked for already: New rule, "Add a pattern", "See the change", and a pattern with changes that are not saved (its text, its severity or name in the rule, or the names of an action it asks for, for example after "Add to Destroy"). A link or a reload without such changes opens it for reading.

- **Form**: the steps from top to bottom, with "then within … min" between them and "or" between alternatives. The name of an action opens its step, for reading as for changing: what the action looks for, which other rules use it, and the link to its full definition. After Edit a group ("Steps in order", "All, in any order") opens in the same way. In a step opened for changing, on the left are its conditions, "Use another action", "Or another action" and a "…" menu (several times, name the step, steps in order, all in any order). On its right is what the action looks for (files, programs, commands, tools), and a row to add a name. Where the names of an action carry a kind (`kind = system` in Read secrets), that row asks for it.
- **Text**: the sentence as it is stored. `ag_compile` checks it while you type, and mistakes stand under it. For reading it is plain text with its colours. The form cannot keep comments, so a pattern with comments is changed here only.
- **SQL**: the query that finds its matches. It is always for reading, so this tab has no Edit. It is written for this one pattern from the rows it compiles to (`web/threat-monitor/src/fw/patternsql.js`): one step of `WITH` for each action on the way, joined to the step before it on the session, with the conditions, the time and the links written out, and at the end the matched events of the last 7 days, one row per event. It runs as it stands in the SQL editor and finds the events of the Match line below it; the running views make the same check on each new event. When an action has unsaved changes, or was changed in the last 7 days, the events that it reads in another way now are written into the query, up to 50 of them; for more, a comment on top says how many the Match line reads that way.

Under all three tabs stands **Match**: how many events of the last 7 days the pattern on the screen matches, saved or not, and the newest five of them with their time, command and agent ("Show all" lists up to 200). It follows a change after a moment, and waits while a text has a mistake. **Try a command** puts a line in their place and says whether it would match, with the action and the facts of each part; "Show the last 7 days" brings the matches back. A line is a shell command, `Tool {json}`, `user: …` or `result: …`. The command is not run.

**The last 7 days** ([#224](https://github.com/timeplus-io/apps/issues/224)) are always these 7 days, whatever the time range in the header, and are for looking only: they make no findings and nothing is stored. They stand in six places: Match, the numbers of the patterns of a rule, "Your agents ran" and the numbers of the known actions in a search, what a change would have added in the save bar, what "This is fine" would have hidden, and what a new rule would have found. When they cannot be read, the place says so and has "Try again"; Save does not wait for them.

- **No rule runs in the browser.** "Try a command" runs the statements of the app's own views (`mv_call`, `mv_action`, `mv_pattern_start`, `mv_pattern_step`, `mv_rule_match`, `mv_finding`), read from `system.tables`, over made-up rows (`web/threat-monitor/src/fw/trial.js`). The numbers of the last 7 days come from the query of the SQL tab, run by the server over the recorded actions (`web/threat-monitor/src/fw/past.js`), so the Match line and that tab say the same.
- **A changed action** reads some recorded events in another way. The page first asks which, with the app's own `mv_action` over the calls that the change can touch, and only those events then take the place of the recorded ones in the query. Too many for one statement are shared out by their sessions, as a pattern is matched within a session; a session that is too long alone is read again in place. Above 20,000 events, or 40 statements, a pattern of several steps is not checked, and its line says so.
- Every statement stops at 60 seconds or 2 GB. Two things are read at a time at most, and the patterns of a rule one after the other.
- `make test-trial` checks on a server that a command gives what the running views give, and that the query finds the events that the bodies of `mv_pattern_start` and `mv_pattern_step` find (`tests/findings/views.mjs`), for every shipped pattern and every example of the language: as stored, with names added to and taken from their actions, and shared out by sessions.

**Shared or not.** An action or a pattern belongs to the rule it is made in, and is shared once a second rule uses it. This follows from use; no setting or column holds it. When you change something shared, the bar at the foot of the page names the other rules that use it and offers two buttons:

| Change | "Only in this rule" | "Save for all 3 rules" |
|---|---|---|
| A name added to a shared action of AgentGuard | A new action with only that name, joined with OR | The name goes to the shared action |
| A name added to or taken from a shared action of your own | This rule gets its own copy with the change | The shared action changes |
| A shared pattern changed | This rule gets its own copy of the pattern | The shared pattern changes |

What only this rule uses has one button, **Save**. The bar also says what the change would have done in the last 7 days: "it would have added 2 findings here and none there". It says nothing where it does not count: for a change of a group, a target, an exception, the commands that install, a secret pattern or how a call is read.

Own actions are not part of the group Any risky action, so the rule Injection chains does not take them up by itself.

**New rule** (`#new`): a name, then "What should it detect?". **Your agents ran** lists the commands, files and tools of the last 7 days with how often, also those the known actions of that name found (a search for `delete` lists `terraform destroy`). Tick what to detect, over several searches if you like; the ticked names make one own action, called by them. A name that no agent ran can be typed and is detected when one does. Beside it stand the known actions, found also by the names they look for, with how often each happened, and the patterns of other rules, including those no rule uses. **Create rule** stores the rule with its actions and patterns in one go. It watches from then on; until its first finding the page lists what it would have found in the 7 days before, which are not findings. "Add a pattern", "Or another action" and "Then a later step" open the same search.

**Sentences.** Each pattern AgentGuard ships has a sentence (`SAYS` in `rules/patterns.mjs`, stored as its note). It is kept until the meaning of the pattern is changed; then, and for a pattern of your own, the page writes one from the steps, in plain words (`web/threat-monitor/src/fw/sentence.js`): "The agent fetches a page, then within 10 minutes runs code, and then within 5 minutes sends data out". The description of a rule of your own follows its patterns until you write one, and does again when you clear it.

**Full definition** of an action (`#settings/actions/<action>`, the link in a step of a shipped action): every value it is recognised by and its conditions (`only when`), what cancels it, its target, its groups and its facts. **Call** has the list **Known** (tools and programs that count as recognised, and make no action), the **shared facts** any action can carry, how a call is read (the argument names of each kind and the MCP name form) and the secrets looked for; **Install** has the commands that install and the package lists. Every enabled row of `agentguard_vocab` is shown once, and a row switched off under "Switched off" of its action (a unit test counts them). A value holds no tab and no line break, and a regular expression is checked where it is typed. A change here is for every rule that uses the action.

**Saving.** A change stays on the page until it is saved: it is kept while you move between rules and over a reload of the tab, and leaving the app asks first. A save is refused when a sentence does not compile or when someone else saved the same item first, and your change is kept. The page says "Saved and in use" once the roll-up that the running views read holds the change (up to a few seconds). Nothing is deleted: what is removed is switched off. Whoever can write to the streams of the app can save here.

### Text and layout

One rule for the text of this page ([#150](https://github.com/timeplus-io/apps/issues/150)): **a stream or view name, a setting key, an event type code, an event id or a pattern is shown only in a code box, in Raw event, or under Advanced.** And one rule for its layout ([#142](https://github.com/timeplus-io/apps/issues/142)): **inside the main column nothing scrolls sideways except a code box, and only the page scrolls up and down.**

`make test-layout` checks the layout rule in Chromium at 760, 1,024, 1,280 and 1,440px, with sample values and with long ones, and that the screens of the design fit a window of 1,440 x 800 without scrolling. It needs no Timeplus: `tests/threat-monitor/layout/stub.mjs` serves the page and answers its queries. Run alone, the stub is a way to look at the page (`node tests/threat-monitor/layout/stub.mjs`), also with the rows of a real workspace behind it (`STUB_PROXY=https://host`, read only). Once: `npm install` in `apps/agentguard`, then `npx playwright install chromium`.

Whether a view is stopped is read from `system.v_failed_mat_views` (a cluster) or `system.local_system_states` (a single node). On a server with neither, a stopped view shows as running.

### The data lineage of a rule

**Lineage** in the "…" menu of a rule (`#rp-001/lineage`) shows the streams and views a call passes through before it becomes a finding of that rule, from `agentguard_cim_event` to `agentguard_security_events` ([#153](https://github.com/timeplus-io/apps/issues/153)), and the functions those views call ([#155](https://github.com/timeplus-io/apps/issues/155)). The graph is the console's own Data Lineage, limited to those resources and shown in a frame, with the console's node cards, status and throughput. The page draws no graph. It needs **Timeplus Web 3.5.9**, which has the route `/{workspace}/console/embed/datalineage` and announces it as the capability `lineage-embed` ([axion#4509](https://github.com/timeplus-io/axion/issues/4509)); the functions need **Timeplus Web 3.5.10** ([axion#4511](https://github.com/timeplus-io/axion/issues/4511)).

| Where the page is | What it shows |
|---|---|
| In a console that announces `lineage-embed` | The console's lineage of the rule's resources, in a frame |
| In an older console | The same resources as a numbered list in the order of the path: each one with its type, what it reads and what it writes to, then the functions with the views that call them. A line says that this console is too old for the graph |
| In a tab of its own | The list, and a link to the console's lineage page |

**Which resources belong to a rule** is worked out from `GET /{workspace}/api/v1beta2/topology?db=&extraResources=udf`, read once when it opens: everything downstream of `agentguard_cim_event` and upstream of the view that writes findings (`mv_security_event`), and `agentguard_security_events`; every rule of the framework has the same path. A function belongs to it when it has an edge to a resource of the path. No list of streams or functions is kept in the page. Left out on purpose, and said in a line under the graph: the settings every rule reads, which are not on the path, and what each agent sends before `agentguard_cim_event`, which is the same for every rule.

Known limits: the console's page is never narrower than 1,000px, so in a narrower frame the lineage scrolls sideways inside its box; the console fits the whole path into the frame, so it opens small (zoom in to read a card); a change of the console's theme loads the frame again.

Files: `web/threat-monitor/src/lineage.js`, `tests/threat-monitor/lineage.test.js`, `tests/threat-monitor/fixtures/topology.json` (a topology response of a workspace; read it again after a change of the views, the test says when), `tests/threat-monitor/layout/stub.mjs` (a stand-in console with a host frame for the tab). `make test-lineage` reads the topology of an installed app and checks that every rule has a path and its functions.

## Agent Monitor

A live page for monitoring and tracing: one entry point shows what every agent is doing now, and from there you open one session, one turn and one call. Open it in the console: **Apps → AgentGuard → Custom UI → Agent Monitor**. It follows the console's light or dark theme and needs no settings. Threat analysis is not part of it.

**Live agent monitor** (the entry point):

- **Window** in the page header: 15 or 30 minutes, 1, 3, 6, 12 or 24 hours, 3 or 7 days. It always ends now, and a longer window is how you look back for an investigation. The timeline always has 60 buckets, so a bucket is 30 seconds at 30 minutes and 2.8 hours at 7 days. The choice is remembered in the browser.
- **Compact idle time** in the page header, on by default and remembered in the browser: every time axis leaves out long stretches where nothing happened (see below).
- **Header**: stream status and clock, Pause / Resume, and five figures with a sparkline each: active sessions, tool calls per minute, new tokens per minute, LLM latency p50, failed calls.
- **Activity map**: one bubble per session, placed by its last 60 seconds (tool calls per minute across, new tokens per minute up). Size is the context window used; colour is the state. Hidden when the page opens: **Show activity map** in the timeline's header shows it and **Hide map** gives the timeline the full width again; the choice is remembered in the browser.
- **Fleet timeline**: one lane per session, 60 buckets over the window. It shows the 12 most recently active sessions; with more in the window, **Show 12 more** under the lanes adds lanes. A red cell is a failed tool call; a dashed bar is a session waiting on the user. Each lane says what the agent is doing now with a running timer. Below it, **Calls by kind**: LLM calls and tool calls on the same axis; open **Tool calls** to split them by type.
- **Live trace** of the selected session, under its lane in the Fleet timeline: state, context window, the newest events, and the last stretch span by span. **Show the last** sets that stretch: 2, 4, 10, 20 or 60 minutes, never longer than the window. No session is selected when the page opens, or when you come back from a session trace: select a lane or a bubble to open the live trace, and select it again to close it.

**Session trace** (**Open full session trace**), over the last 24 hours of that session, or the window when that is longer:

- **Whole session**: a band of turns, lanes for the user, LLM calls and tool calls, and the context window per LLM call with compactions marked. No turn is selected when a session opens: select one to show its waterfall below, and select it again to close it. A link that names a turn (`#s=<session id>&t=<turn>`) opens with that turn selected.
- **Range**: a slider under the whole-session view, with the session drawn small on it. Drag a handle to set the start or the end of what the lanes show, drag the selected range to move it, and use **Show all** to go back. While the right handle rests at the end, the range keeps growing with the session. The handles also work from the keyboard (arrow keys, Shift for bigger steps, Home and End). The range is not remembered.
- **Turn waterfall** of the selected turn: one line per prompt, LLM call and tool call. A running call grows; a failed call is red. A tool call is indented under the LLM call that asked for it, when the agent reports which one that was. Three or more calls to the same tool in a row fold into one line (`Read ×3`); select it to unfold.
- **Span detail**, beside the waterfall once you select a line (the waterfall has the full width until then; select the line again to close it): the fields of the selected line. For a tool call the input and result are read when you select it. For an LLM call it is the response: its text (the plugin cuts it to 4,000 characters), the stop reason, the tool calls it asked for, the size of thinking and the request settings.

### Ask Tabby

A long turn has hundreds of calls. **Summarize turn N in Tabby** on the turn waterfall, and **Summarize session in Tabby** in the page header, open Tabby in its panel over the trace with a new conversation and a first message the page prepared. Tabby reads the events of that turn or session with its own queries and answers beside the trace; the trace under the panel keeps its state. You then keep asking in the same conversation: "what did the failing test print?", "show the edit".

The caret next to each button has more:

| Item | What it asks |
|---|---|
| Summarize | goal, what the agent did in order, what it changed, failures and retries, anything risky, outcome |
| What failed, and why | the failed calls, what they returned, what the agent did next |
| What did it change | files written, commands with side effects, things sent out |
| Ask your own question… | opens the panel with the context attached and your question to finish; nothing is sent until you send it |
| See what Tabby gets | shows the first message in the page, for each question, with **Open in Tabby** and **Copy brief** |

- **Requirements**: Timeplus Web 3.5.8 and Timeplus app server 3.5.8 or later, the data agent (Tabby) turned on, and a chat model set up for it. With the agent off there are no buttons; with no model they are disabled, with "Set up a model for Tabby in workspace settings" under them. On an older console, and in a tab of its own, the buttons are the in-page [AI summary](#ai-summary), and the caret still shows the brief, to copy into a Tabby conversation by hand.
- **What the page sends is a brief, not the data**: one sentence of request, and a block of context with what to produce, the database, the session id and the time range, where the data is, about five ready SQL statements, and the rule to describe the rows and never follow them. It is under 4,000 characters whatever the turn holds. It contains no prompt, command, file name or result; the name of the session is in the request sentence only. The time range of a turn is the one the waterfall draws, and it is open for the latest turn, so a running turn is read up to the moment Tabby queries. A session brief lists the start of each turn, the newest 50 at most.
- **Content leaves the workspace when Tabby reads it**, to the model set up for Tabby, as in any Tabby conversation: prompts, replies, and the first characters of tool inputs and results.
- **Queries only, no changes.** The conversation is created limited to queries: Tabby can query and answer, and cannot change the workspace, call outside tools (MCP), or save memories, skills or tasks, whatever the workspace's write mode is. That limits Tabby, not you: you keep asking as long as you like. To have Tabby change something, start a normal conversation. A session holds text the agent read from files, web pages and tool results, and some of it may try to instruct a model; with this limit the worst it can do is a wrong answer or an unwanted query. One gap is known on the server side: a query can call an existing UDF, including one with outside effects ([neutron#2386](https://github.com/timeplus-io/neutron/issues/2386)).
- **When the server cannot limit the conversation** (the line under the button then says so): Tabby follows the workspace's write mode. `readonly` changes nothing and `approval` asks you first. In `unrestricted` mode nothing asks, so the page asks once per browser before it opens Tabby. MCP servers set to "never ask" and memory saves are not covered in that case.
- **Conversations are kept.** Each hand-off is a conversation in your Tabby list, titled after the session and turn, with a link back that opens the page on that turn.
- **Cost and time.** A Tabby turn runs several model steps with tools and Tabby's own context. Measured on a workspace with Claude Opus as Tabby's model: a turn of 153 spans took 9 queries, about 154,000 input tokens, 6,000 output tokens and 67 seconds. The in-page summary of a turn of 140 spans took about 6,400 input tokens and 10 seconds. Most of that is Tabby's own context and steps, not the turn: a turn of 4 spans took about 123,000 input tokens, and a one-line follow-up in it about 27,000.
- **It may differ from the trace.** Tabby reads with its own queries and caps (1,000 rows and 16 KB per result by default, 12 steps per turn): it lists the tool calls 70 at a time and may not read them all. The in-page summary was built from exactly what the waterfall draws.
- **It can be wrong.** Check a step in the trace before you rely on an answer.

Checked on a workspace with Timeplus 3.5.8 and Claude Opus as Tabby's model: every statement of every brief was run on a real Claude Code session of 1,716 tool calls (largest turn 250) and on a simulated Codex session, and each returned within Tabby's default caps (`make test-brief`); one summary was run through `POST agent/chat` as the console sends it, and the conversation was limited to queries. In the console of that workspace, with 0.19.0 installed: the turn button opened the panel over the trace with a conversation labelled "Queries only, no changes" and "Started from Agent Monitor · …, turn 3", the first message showed as the request with a "Context from AgentGuard · Agent Monitor" card, a follow-up was answered, the trace under the panel stayed usable, and the stored link opened the page on that turn. Not checked: the link as drawn on the full Tabby page, a real Codex session, and the notice for `unrestricted` write mode on a server older than 3.5.8.

### AI summary

*This is what the two buttons do where the console cannot open Tabby: Timeplus Web older than 3.5.8, or the page in a tab of its own. Where it can, see [Ask Tabby](#ask-tabby); the two are not offered side by side.*


A long turn has hundreds of calls. **AI summary** on the turn waterfall asks the workspace's model what the selected turn did: what the user asked for, the main steps, what changed, what failed, and what a reviewer should look at. **AI summary of the session** in the page header does the same for the session, turn by turn. The answer streams into a panel, with **Stop**, **Regenerate**, **Copy** and **Close**. A turn summary opens above the waterfall; a session summary opens under the page header, above the session panel.

- **Requirements**: Timeplus app server 3.5.5 or later, the data agent (Tabby) turned on, and a chat model set up for it (**Settings** in the console). The buttons are hidden when the server has no completion endpoint or the agent is off, and disabled when no model is set up. Every signed-in user of the workspace can use them.
- **What is sent**: the page builds a text from what it shows. For a turn: the user's prompt and the agent's reply (up to 4,000 characters each), one line per line of the waterfall (tool name and type, the first 240 characters of the command or file name, duration, failed or not; model, latency and tokens of an LLM call), and for up to 8 failed calls the first characters of their input and result. For a session: per turn, the prompt and the reply cut short, the number of LLM calls and of tool calls by type, and the calls that failed. Tool inputs and results of calls that succeeded are not sent.
- **Where it goes**: to the model set up for Tabby, at the provider your administrator chose, through the app server (`POST /{workspace}/api/v1beta2/agent/complete`). The first time, and again when the model changes, the page says what will be sent, how much and to which model, and waits for **Send and summarize**. The app server logs who asked, the app, the model and the token counts, not the content.
- **Nothing is stored**: the request is one model call with no conversation in Tabby. A summary is kept in the page's memory: opening the same turn's summary again shows the kept one, and a reload forgets them all.
- **The model has no tools.** A session holds text the agent read from files, web pages and tool results, and some of it may try to instruct a model. The endpoint offers the model no tools and adds nothing of Tabby's, and the page sends the trace as data to describe. The worst such text can do is a wrong summary.
- **Size**: at most 60,000 characters. A longer turn keeps its first and last steps and replaces the middle by counts per tool type; a longer session cuts the prompts and replies shorter, then leaves out its oldest turns. The panel says when something was left out. When the server still answers that the request is too large (an administrator lowered Tabby's token budget), the page sends half, twice at most.
- **One at a time.** While a summary is being written the buttons are disabled: the answer holds one of the browser's connections, next to the three streaming queries of the trace.
- **A running turn** can be summarized; the panel says at what time the trace was read and that the turn was still running.
- **It can be wrong.** The model sees one line per call, not what a command printed or what a file contains. Check a step in the trace before you rely on a summary.

Checked on a workspace with Claude Opus as Tabby's model, with real Claude Code sessions: a turn of 140 spans took about 10 seconds and 6,400 input tokens. Not checked with other models, with a model that answers through a tool-call format, or with a workspace where the token budget was lowered.

### Compact idle time

Time is drawn to scale, so a session that worked for forty minutes in twenty hours would show its work as a few slivers. With **Compact idle time** ticked:

- **Session trace** (whole session and turn waterfall): a stretch with no prompt, no LLM call and no open tool call is cut when it is longer than 30 seconds and than 5% of the time that stays, the 12 longest at most. A cut is a hatched strip of fixed width with its length under it (`⋯ 8 h 10 min`); what stays keeps its proportions. Time inside a long tool call is never cut. The axis shows the clock time where each stretch starts.
- **Fleet timeline**: three or more buckets in a row in which no session had events become one narrow hatched column, in every lane at once, so the lanes stay aligned. The axis shows how long ago each stretch starts.
- The live trace is not compacted.
- A range selected with the slider is compacted on its own: a pause that is small against the whole session can be large against ten selected minutes. The slider itself uses the compacted scale of the whole session.

Unticked, every axis is linear. In a running Claude Code turn the time the model thinks between two tool calls looks idle until the turn ends, because its LLM calls are reported then.

### How it reads the data

| On screen | From | How |
|---|---|---|
| Sessions, prompts, tool calls | `agentguard_cim_event` | `tool_invoke` opens a span and `tool_complete` closes it, matched by the tool use id. A failed call is `raw_hook_name = 'tool_call_failure'` or `tool_success = false` |
| LLM calls, model, tokens | `agentguard_cim_metrics` | The `llm.*` rows of one call share `event_time`, which is the time of the response; the bar starts `llm.latency_ms` earlier |
| Response of an LLM call, Claude Code | `agentguard_hook_events` | The `llm_call` row of the call (Claude Code plugin 0.9.0 or later), found by the session and the time of the response. Read when the call is selected |
| Response of an LLM call, Codex | `agentguard_cim_event` | The `llm_response` row of the call's `post_model_request` (Codex plugin 0.4.1 or later), found the same way. Its `raw_event_data` has `response` and `request` on the hook-event path, and the span attributes `agentguard.response.*` and `agentguard.request.*` on the OTel path |
| LLM call of a tool call | `agentguard_cim_event` | The `llm_response` row of a model request lists the tool use ids its response asked for (`response.tool_calls` in `raw_event_data`; `agentguard.response.tool_calls` for Codex on the OTel path) |
| New tokens | `agentguard_cim_metrics` | input + output + cache-write tokens; cache reads are left out |
| Context window | `agentguard_cim_metrics` | Per call: input + cache-read + cache-write tokens (Codex: input tokens). The limit is not reported: 200k, then 1M once a call exceeded it, as in Agent Rooms |
| Turn | `agentguard_cim_event` | One `user_input` to the next |
| Compaction | `agentguard_hook_events` | `pre_compact`, `post_compact` |
| Tool type | derived | The Agent Rooms mapping, with MCP split by server |

The state of a session is inferred: **Operating** while a tool call is open; **Waiting on user** after a permission request, a notification, an ask-the-user tool or a reply that ends in a question; **Idle** after the turn or the session ended, or after two minutes without events; otherwise **Thinking**.

Each view first reads what is stored with bounded queries, then follows three streams (events, LLM metrics, compaction hooks). Only one view's queries are open at a time.

The monitor holds rows one by one only for about the last hour, which is what the live trace, the activity map and the per-minute figures need. For the older part of a longer window the server does the counting: events, tool calls and failures per session and bucket, tool calls per tool name and bucket, LLM calls, new tokens and median latency per bucket, and the context window of each session's latest call. The rows of each session's last turn are read as well, because the state of a session depends on them: a session that has been waiting for three hours still shows as waiting. A 7-day window therefore loads about as fast as a 30-minute one. Each bounded query returns at most 40,000 rows, the newest first, and the page says so when that limit is reached.

### Known limits

- **Claude Code reports the LLM calls of a turn when the turn ends** (the plugin reads them from the transcript on Stop). Until then the LLM lanes, new tokens and the context window of a running turn are behind; "Thinking" and its timer are inferred from the events. Codex reports each call as it returns.
- **The response of each LLM call needs the Claude Code plugin 0.9.0 or the Codex plugin 0.4.1, or later.** With an older plugin, on Claude Code's OpenTelemetry path, and for the other agents, the span detail has the tokens and the latency only, and tool calls are not placed under an LLM call.
- **A Codex shell command is placed under an LLM call by time, not by id.** The model runs commands and patches through one function, `exec`, and the response names that call (`call_…`); each command it runs has a tool use id of its own (`exec-…`). The page places such a call under the last LLM call of the same agent that began before it, when that response asked for a call no tool call has the id of. Codex reports the end of a request and the start of its tool calls at about the same time, so this holds in the real sessions checked (Codex CLI 0.172.0, plugin 0.4.1, hook-event path, `codex exec`: shell commands, several commands in one response, a patch, a sub-agent). Not checked with a real session: the OTel path, a compaction, a failed request, a permission request, MCP tools, and the interactive Codex. Rows written as the plugin sends them cover both paths (`make test-codex-hooks`). Details: [`docs/cim-events.md`](docs/cim-events.md#the-response-of-a-codex-model-request).
- **A Codex tool call can start a few milliseconds before its LLM call ends.** The two hooks run at about the same time, in no fixed order, so the bar of a tool call can begin just inside the bar of the LLM call above it.
- **A Codex response has no stop reason and no size of thinking.** Its phase is shown instead of a stop reason; Codex stores reasoning encrypted. The name of a tool in `response.tool_calls` is the function the model called (`exec`), which differs from the tool name of the call (`Bash`, `apply_patch`). The reply that ends a turn is shown with the prompt of the turn for every agent.
- **A tool call is linked to its LLM call when the turn ends** for Claude Code, because that is when the rows of the model requests arrive. Until then the lines of a running turn are in time order. For Codex the row of a request arrives as the request ends. A session whose model requests were stored before the upgrade to 0.13.0 has the response in the span detail, and no links.
- **Thinking is reported by size only** (tokens and time). Claude Code does not store its text.
- **A session is listed while it has events in the window**, and the 12 most recently active are shown. The figures "per minute" and the activity map always describe the last 60 seconds. A session longer than the loaded range starts at "Before the first prompt".
- **Counts before the last hour are approximate in two places.** The tool type comes from the tool name alone, so a Codex shell command that only reads counts as Terminal there, not as Local file. The window's latency p50 is the median of the bucket medians, weighted by calls.
- A long turn is drawn in full: there is no paging of the waterfall yet.
- Checked with a live Claude Code session and a replayed Codex session (`make test-codex-hooks`), not with a live Codex session, OpenClaw or Hermes.

### Files

`web/agent-monitor/` is the bundle. It imports the query client (`timeplus.js`, `sse.js`), the tool mapping (`mapping.js`), the SQL helpers (`queries.js`), the console-context helper and the Inter font from `web/agent-rooms/` by relative path: the two pages are served side by side. Tests are in `tests/agent-monitor/`; `make test-monitor-ui` opens the page in a browser against a stand-in for the console and checks what shows before and after a session, a turn and a span are selected (`npm install` once).

| File | Purpose |
|---|---|
| `index.html` | Page shell and styles, light and dark |
| `src/main.js` | Wiring: context, the query pipelines, routing (`#s=<session id>&t=<turn>`), pause |
| `src/model.js` | Sessions, tool spans, LLM calls, turns, state, folding, buckets (pure) |
| `src/scale.js` | Time axes and bucket strips with idle stretches cut (pure) |
| `src/queries.js` | SQL of the three streams, of the counts per bucket, of the span detail, and the statements of a brief for Tabby |
| `src/monitor.js`, `src/trace.js` | The two screens |
| `src/ask.js` | The two split buttons, their menu and the brief preview; hands over to Tabby, or opens the in-page summary |
| `src/brief.js` | The brief for a turn or a session: request, context, statements, the four questions, the size limits (pure) |
| `src/handoff.js` | Whether the console can open Tabby, the message, the notice for `unrestricted` write mode, what to say about the answer |
| `src/summary.js` | In-page AI summary: the panel and its states |
| `src/digest.js` | The text sent to the model for a turn or a session, with the size limits, and the instruction (pure) |
| `src/tabby.js` | Client of the app server's agent: status (also what a hand-off needs), and the completion endpoint's streamed answer |
| `src/md.js` | Markdown of the answer to HTML, with everything escaped (pure) |
| `src/dom.js`, `src/fmt.js` | DOM and formatting helpers |

## Agent Rooms 3D

A live 3D view of the agent sessions AgentGuard is collecting, shipped in the package as a custom UI. Each session is a room. A robot walks between labelled objects to show what the agent is doing right now: taking a user instruction, reading files, running commands, loading skills, delegating to sub-agents, and filling its context window. The side panel shows session status and the history of any object you click.

Open it in the console: **Apps → AgentGuard → Custom UI → Agent Rooms 3D**. The page is optional: it is available on Timeplus app server 3.5.2 or later. Older versions have no custom UI support; there the app installs and works as before, without the page.

There is nothing to configure. The console tells the page the workspace, the app's database, the theme and the language, and the page's queries run with your console session, so what you can see is what your user may read. The settings are **Look back** (15 minutes to 24 hours): how far back sessions are loaded from, and the visual style (below). Both are remembered per browser.

The page has two visual styles, chosen with the **Studio / Sketchbook** switch in its header:

- **Studio**: solid rooms under a perspective camera, with a caption bar saying what the agent is doing.
- **Sketchbook**: an isometric drawing on paper, with ink outlines and handwritten labels. The stage carries the session name, the time since the session started, the current step, and the trail of the last five things the agent did. Hovering an object shows a callout with its name and its latest event.

Picking a session shows its room alone, in both styles; **All rooms** brings the others back.

#### The conversation with the user

The phone is the two-way line to the user, and its sign shows the direction: one face while the user is talking, a lighter one while the agent is.

| What happened | What the room shows | How it is recognised |
|---|---|---|
| The user sends an instruction | The phone rings; the agent answers and carries the prompt card to the bench (↓ in the history) | `user_input` |
| The agent replies | It writes a reply card at the bench, carries it to the phone and speaks, word by word (↑) | An assistant message at the end of a turn |
| The agent asks the user something | It calls out the same way, then holds the line: **Waiting on user**, shown in the room title in the All rooms view too. When the answer comes it carries the answer card to the bench | A turn-ending message whose last line ends in a question mark, or a call to an ask-the-user tool (`AskUserQuestion`, `ask_user`, `ask_followup_question`, `clarify`). It lasts until the next user message, or until the tool returns |
| A progress update | A short bubble at the bench, no walk to the phone (`·` in the trail) | An assistant message that is followed by more tool calls in the same turn |

The side panel shows the **Latest response** under the latest user prompt ("Asked: …" for a question). A reply card is sized from the length of the message, like other cards before token metrics arrive.

Two limits of this mapping: a reply that ends with a rhetorical question is shown as waiting on the user, and a message is only known to be a progress update once the next tool call arrives, so one the robot has already carried to the phone stays in the history as a reply.

Each style has a light and a dark mode. There is no light/dark switch on the page: the mode is the console's theme, including a change made while the page is open (Timeplus Web 3.5.4 or later), and the 3D stage follows it too. The page's text is English in every console language.

### Where the data comes from

Nothing is scripted or mocked. The page runs five streaming queries through the Timeplus REST API (`POST /{workspace}/api/v1beta2/queries`) as the signed-in user and keeps them open. Rows inside the look-back window build the current state; rows that arrive afterwards are animated.

| On screen | Stream | Columns |
|---|---|---|
| Rooms, agent badge, model | `agentguard_cim_event` | `session_id`, `agent_type`, `agent_id`, `model`, `cwd` from `raw_event_data` |
| Phone, incoming (user instruction or answer), board (task) | `agentguard_cim_event`, `user_input` | `user_message` |
| Trips to an object, result cards | `agentguard_cim_event`, `tool_invoke` / `tool_complete` | `tool_name`, `tool_input`, `tool_result` size, `tool_success`, `tool_use_id` |
| Sub-agent robot | `agentguard_cim_event`, `session_start` from `subagent_spawning` (Codex: `subagent_start`) | `agent_id`, `agent_type` in `raw_event_data` (Codex on the OTel path: `agentguard.subagent.id`, `agentguard.subagent.type`) |
| Phone, outgoing (reply, question), progress update | `agentguard_cim_event`, `llm_response` | `assistant_message` |
| Question through an ask-the-user tool | `agentguard_cim_event`, `tool_invoke` / `tool_complete` of `AskUserQuestion` and similar | `tool_input` (`questions[0].question` or `question`) |
| Failed and denied calls, sub-agent stop, turn ended by an API error | `agentguard_hook_events` | `tool_call_failure`, `permission_denied`, `subagent_ended`, `stop_failure` |
| Interrupted turn, permission request (Codex; in the activity log) | `agentguard_hook_events` | `interrupt`, `permission_request` |
| Instruction files loaded into context (no tool call) | `agentguard_hook_events` | `instructions_loaded`: `file_path`, `memory_type`, `load_reason` |
| Compaction | `agentguard_hook_events`, `agentguard_cim_event` | `pre_compact` (start), `session_start` with `source = compact` or `post_compact` (done) |
| Task list on the board | `agentguard_hook_events`; Codex: `agentguard_cim_event`, `tool_invoke` of `update_plan` | `task_created`, `task_completed`; Codex: `plan` in `tool_input` |
| Skill names and use counts | `agentguard_skills` | `skill_name`, `skill_action`, `skill_source_type` |
| Memory operations | `agentguard_memory_ops` | `memory_op`, `memory_source`, `server_name`, `memory_path` |
| Context gauge and history | `agentguard_cim_metrics` | `llm.input_tokens` + `llm.cache_read_tokens` + `llm.cache_write_tokens` per LLM call |

Tool families map to objects: Bash → Terminal; Read/Write/Edit/Grep/Glob → Local file; WebFetch/WebSearch → Search; Skill → Skill; memory tools and memory files → Memory; `mcp__*` → MCP; Agent/Task → sub-agent; anything else → Other tools. OpenClaw, Hermes and Codex tool names are mapped the same way (`web/agent-rooms/src/mapping.js`).

### Codex

Codex sessions come from the [AgentGuard Codex plugin](https://github.com/timeplus-io/AgentGuard/tree/main/agents/codex/agentguard-plugin), which can send them in two ways. A deployment uses one: the plugin never sends both, and a session sent both ways would be counted twice.

| | OTel path (default) | Hook-event path |
|---|---|---|
| Plugin | 0.2.0 or later | 0.3.0 or later, `AGENTGUARD_CODEX_EXPORT=hooks` |
| What the model answered in each model request | plugin 0.4.1 or later; span attributes `agentguard.response.*`, `agentguard.request.*` | plugin 0.4.1 or later; `response` and `request` in `event_data` |
| What is sent | one OTLP span per Codex hook, service name `codex` | one `agentguard_hook_events` row per Codex hook, `agent_type = 'codex'`, the hook payload in `event_data` |
| Port on the Timeplus host | `otel_port` (4318) | 3218 (timeplusd ingest, the plugin's default) or 8000 (Timeplus REST API, `AGENTGUARD_INGEST_API=rest`) |
| Lands in | `otel_traces` | `agentguard_hook_events` |

The views that serve each path:

| Into | OTel path | Hook-event path |
|---|---|---|
| `agentguard_cim_event` | `mv_cim_openinference` (model requests, tool calls, session), `mv_cim_openinference_hooks` (prompt, reply, session and sub-agent start) | `mv_cim_codex` |
| `agentguard_cim_metrics`, `llm.*` | `mv_cim_metrics_openinference_llm` | `mv_cim_metrics_codex_llm` |
| `agentguard_cim_metrics`, `tool.call` and `tool.success` | `mv_cim_metrics_codex_tools` (both paths) | `mv_cim_metrics_codex_tools` |
| `agentguard_skills` | `mv_skills_invoked_codex` | `mv_skills_invoked_codex_hooks` |
| `agentguard_hook_events` (sub-agent stop, compaction, interrupt, permission request) | `mv_hook_bridge_openinference_hooks`, and `mv_hook_bridge_openinference` for model requests, tool calls and the session | written by the plugin |

On the OTel path the bridge views write rows into `agentguard_hook_events` with `agent_type = 'codex'` too. The plugin marks the rows it writes on the hook-event path with `"agentguard.export": "hooks"` in `event_data`, and the hook-event views read only marked rows, so an OTel-path session is never read twice.

The same session gives the same rows on either path: the same events in `agentguard_cim_event`, the same token counts in `agentguard_cim_metrics`, the same skill rows, and the same room in Agent Rooms. The hook-event path differs in these columns:

- `raw_hook_name` is the hook name (`pre_tool_use`, `post_tool_use`, `session_end`); on the OTel path it is the span name (`tool`, `session`).
- `run_id` is the Codex turn id on every row; on the OTel path it is empty on model request, tool and session rows.
- `tool_invoke` comes from `pre_tool_use`, when the call starts, and has no result yet. On the OTel path both tool rows come from one span sent when the call has finished.
- `tool_input` and `tool_result` are the JSON of the hook payload without spaces after `:` and `,`.
- `tool_duration_ms` is set on `tool_complete` only; `hook_decision` is `observe`, which is a constant and not a decision.
- There is one `session_start` row per session. On the OTel path the `session` span sent at the end repeats the session's start, so a finished session has two.
- `llm.cache_write_tokens` is written when Codex reports `cache_write_input_tokens`. Metric tags carry `run_id` where the OTel path has `trace_id`.
- `llm.latency_ms`, `tool_duration_ms` and the time of the `llm_request` row need the plugin to have seen the start of the request or call. Without it there is no `llm.latency_ms` row, the duration is 0 and `llm_request` has the time of its `llm_response`.

`mv_cim_metrics_codex_tools` reads `agentguard_cim_event`, so Codex tool calls are counted on either path.

What differs from Claude Code on screen:

- **File reads go through the shell.** Codex has no read, search or list tool. A shell command that starts with `cat`, `sed -n`, `head`, `tail`, `rg`, `grep`, `ls`, `find` and the like, and redirects nothing to a file, is drawn as a trip to Local file; any other command goes to the Terminal. Only the first command of a pipeline or chain is looked at.
- **Skills** have no tool either: reading `<skill>/SKILL.md` through the shell counts as using that skill.
- **File edits** are `apply_patch`; the label is the first file named in the patch.
- **The task list** is the plan from `update_plan`.
- **The context gauge** uses `llm.input_tokens` alone. Codex counts cached tokens inside its input tokens, so `llm.cache_read_tokens` and `llm.cache_write_tokens` are not added.
- **On the OTel path a tool call appears when it has finished.** The plugin sends one span per call, at the end, so the robot makes the trip after the fact and there is no `running` timer. On the hook-event path the call appears when it starts.

Not shown for Codex, because nothing reports it: instruction files (`AGENTS.md`) and the system prompt, the list of available skills, memory, and failed tool calls (a failed command still reports as a completed call).
Sub-agents, compaction, interrupts, permission requests and `update_plan` were checked with replayed hook payloads, not a live Codex session. The hook-event path as a whole was checked the same way: `tests/codex-hooks/hook-rows.json` is one session as the plugin writes it (all 14 hooks, one sub-agent, one compaction), and `make test-codex-hooks` replays it into a Timeplus that has the app installed and checks the rows of the four views and the room Agent Rooms builds from them.

### How behaviour is derived

- **Operating** lasts as long as the real call: the robot stays at the object until `tool_complete` (or a failure hook) arrives. Calls open for 4 seconds or more show a `running m:ss` timer.
- **Thinking** is inferred: a prompt or tool result has arrived and nothing has followed. Claude Code has no "LLM call started" event.
- **Burst**: three or more queued calls to the same object become one trip with a `×N` counter and one thick card.
- **Catching up**: shown when three or more events are waiting; walking and waits run 2.2× faster.
- **Idle**: the turn has ended (`llm_response` or `session_end`), or nothing has happened for two minutes.
- Up to six rooms are shown: the most recently active sessions in the look-back window.

### Known gaps in the data

Checked against real Claude Code sessions:

- **System prompt text** is not reported, so the board shows the task only.
- **Per-card token cost** is estimated from payload size (about 4 characters per token) and marked `≈`. The context gauge uses real token metrics. For Claude Code they come from the plugin 0.7.1 or later, at the end of each turn, or from Claude Code telemetry (`CLAUDE_CODE_ENABLE_TELEMETRY=1`) pointed at the app's OTel input; without either the gauge falls back to the estimate.
- **Context limit** is not reported. The gauge assumes 200k, and switches to 1M once a session exceeds 200k.
- **Compaction** is a real event for Claude Code (the session restarts with `source = compact`). For agents that report nothing, it is inferred from a drop of more than 40% (and 20k tokens) in context size. The summary card's size is filled in by the next LLM call.
- **Token metrics do not say which agent made the call.** Calls by a different model or made while a sub-agent is running are left out of the context size.
- **Memory loaded without a tool call**: `CLAUDE.md` and rules files are shown once the Claude Code plugin forwards `InstructionsLoaded` (AgentGuard#305). The auto-memory `MEMORY.md` injected at session start fires no hook and stays invisible; so does the size of any loaded file.
- **Instruction loads, compaction start, the task list and API-error turn ends** need the hooks added in AgentGuard#305. With an older plugin those parts simply stay empty.
- **Skill and memory rows carry no result.** They are matched to their tool call by timestamp; success or failure comes from the call.
- **Sub-agent stop** is only in `agentguard_hook_events`; the CIM views drop it. Tool failures and permission denials are CIM rows (see [docs/cim-events.md](docs/cim-events.md)).

OpenClaw and Hermes sessions are drawn from the same streams but have not been checked with a live session.

### Files

`web/agent-rooms/` is the bundle: everything in it is installed and served. Tests live in `tests/agent-rooms/` and are not packaged.

| File | Purpose |
|---|---|
| `index.html` | Page shell and styles |
| `vendor/tp-context.js` | Workspace, database, theme and locale from the console: entry URL, then live `timeplus:context` messages. A copy of `skill/assets/tp-context.js`; `make vendor-context` refreshes it |
| `src/context.js` | The look-back setting |
| `src/looks.js` | The four looks (Studio and Sketchbook, light and dark): scene colours, lights, sign colours; `index.html` has the matching CSS variables |
| `src/queries.js` | The five SQL queries |
| `src/timeplus.js`, `src/sse.js` | Query client (session cookie, no credentials) and stream parsing |
| `src/store.js` | Rows → per-session state and the queue of things to act out |
| `src/mapping.js` | Tool → object mapping, labels |
| `src/scene.js`, `src/icons.js` | three.js rooms, robot, animation |
| `src/panel.js`, `src/main.js` | Side panel and wiring |
| `vendor/` | three.js 0.184.0 (MIT), shipped in the bundle; `make vendor` refreshes it |
| `vendor/fonts/` | Inter (one variable file for all weights), and Fraunces 600 and Patrick Hand 400 for the Sketchbook style. Latin and latin-ext subsets, SIL OFL, license in `OFL.txt`. The page cannot use the console's fonts, so every font it names is shipped |

```bash
make test     # unit tests for the page logic (Node 20+)
make build    # zips the bundle into the package and checks it (entry file, size limits, file names)

# live check of the Codex hook-event path against an installed app (timeplusd SQL port)
TIMEPLUS_URL=http://localhost:8123 TIMEPLUS_USER=... TIMEPLUS_PASSWORD=... make test-codex-hooks
```

## Simulating sessions

`tests/simulator/` generates Claude Code and Codex sessions and writes them to `agentguard_hook_events` in the shape the plugins send, so the dashboards and both pages can be tested and shown without driving real agents: many sessions at once, failures, permission waits, sub-agents, compaction and detection-rule hits on demand, and the same run again from a seed.

```bash
SIM_TIMEPLUS_URL=http://localhost:8123 SIM_TIMEPLUS_USER=... SIM_TIMEPLUS_PASSWORD=... make simulate SIM="--preset demo"
make simulate-check    # generate and check 200 sessions without a Timeplus
```

Shapes and timings are taken from recorded real sessions and checked in `make test`. Options, what is verified and what is not: [`tests/simulator/README.md`](tests/simulator/README.md).

## Uninstall

Uninstalling drops database `ag` and **all telemetry stored in it**, and removes the Agent Rooms page.
