# AgentGuard — core telemetry pipeline for AI coding agents

Installs the [AgentGuard](https://github.com/timeplus-io/AgentGuard) streaming pipeline that turns raw telemetry from AI coding agents (Claude Code, Codex, OpenClaw, Hermes, any OpenInference/OTLP emitter) into a normalized event model, per-call metrics, and security detections — all as Timeplus streams and materialized views in database `ag`.

> The SQL in `ddl/` was first generated from the AgentGuard backend. That generator is gone (last in AgentGuard tag `v0.9.3`), so this directory is now the source. An upgrade re-runs every file with `IF NOT EXISTS`, which leaves an installed view as it is: change behaviour by adding a view, not by editing one. To replace a view, add it under a new name (`_v2`), take the old file out of the manifest, and drop the old view with a `type: system` resource (`DROP VIEW IF EXISTS`), as 0.6.1 does.

## What gets installed

| Layer | Resources |
|---|---|
| Raw OTel | `otel_traces`, `otel_logs`, `otel_metrics_*` streams + `agentguard_otel_input` (OTLP/HTTP receiver on `otel_port`) |
| Raw hooks | `agentguard_hook_events` — agent plugins insert here |
| CIM | `agentguard_cim_event` + `mv_cim_*` normalizers (one per agent type) |
| Tool calls | `agentguard_tool_event` + `mv_tool_event_v4`: every tool call with its parameters extracted and its shell command parsed into the programs that run, the same for every agent (see below) |
| Metrics | `agentguard_cim_metrics` + `mv_cim_metrics_*` (tokens, latency per call), lookup streams `agentguard_session_agents`, `agentguard_run_latency` |
| Security | `agentguard_security_events` (the findings), `agentguard_threats` + `mv_threats_v2` (Critical and Warning findings by agent, session and rule) |
| Derived | `agentguard_skills` + `mv_skills_*`, `agentguard_memory_ops` + `mv_memory_*` |
| Cost | `agentguard_pricing`, `agentguard_cost_budgets` (schema only) |
| Rules | The rule framework (0.23.0): `agentguard_action` + `mv_action_call`, `mv_action_message` (what each call does), `agentguard_pattern_match` + `mv_pattern_match` (two actions in a row), `mv_finding_action`, `mv_finding_pattern` (the rows of the four rules, written to `agentguard_security_events`); its settings in `agentguard_vocab`, `agentguard_pattern`, `agentguard_rules`, `agentguard_rule_row`; how a tool call is read in `agentguard_rule_config` (rule `shared`), what each version ships in `agentguard_rule_defaults` |
| Dashboards | Eight dashboards: overview, sessions and activity, token usage, tool calls, session trace, threats, usage by agent, latency and errors (see below) |
| Custom UI | Threat Monitoring, one screen per rule with its findings and its settings; Agent Monitor, what every agent is doing now with a trace of each session; Agent Rooms 3D, a live 3D view of agent sessions (see below) |

The event types of `agentguard_cim_event`, the columns each one fills, and the Claude Code and Codex hook each one comes from are described in [docs/cim-events.md](docs/cim-events.md).

AgentGuard is monitoring only. The plugins record what an agent does and never allow, hold or block a tool call; a finding is a report, written after the call. The agent's own permission prompt is not changed.

Not included (they need the AgentGuard server): user management, notifications, Sentry, Semantic DLP, and the rest of the rule catalog.

## Build & install

```bash
make build
make install            # NEUTRON_URL=http://localhost:8000 TENANT=default
```

Or from the apps repo root: `make build APP=agentguard`.

## Config

| key | default | notes |
|---|---|---|
| `otel_port` | `4318` | TCP port the OTLP/HTTP input listens on. Pick another port if 4318 is already taken on the Timeplus host. |
| `otel_listen_host` | `0.0.0.0` | Bind address for the OTLP/HTTP input |

## Sending telemetry

- **OTLP/HTTP** (Claude Code with `CLAUDE_CODE_ENABLE_TELEMETRY=1`, OpenInference exporters): point `OTEL_EXPORTER_OTLP_ENDPOINT` at `http://<timeplus-host>:<otel_port>`.
- **Codex**: the [AgentGuard Codex plugin](https://github.com/timeplus-io/AgentGuard/tree/main/agents/codex/agentguard-plugin) has two export paths; use one per deployment (see [Codex](#codex)). By default (0.2.0 or later) it sends one span per Codex hook over OTLP/HTTP to the same port, with the service name `codex`. With `AGENTGUARD_CODEX_EXPORT=hooks` (0.3.0 or later) it writes one row per hook to `ag.agentguard_hook_events`, like the hook plugins below.
- **Hook plugins** (AgentGuard Claude Code / OpenClaw / Hermes plugins): configure them to write to stream `ag.agentguard_hook_events`.

## Detection rules

The four Core Protection rules run from the moment the app is installed: Injection chains (rp-001), Sensitive data (rp-002), Dangerous commands (rp-003) and Supply chain (rp-004). Since 0.23.0 they are rules of the rule framework (below): rows of `agentguard_rule_row`, run by six views (`mv_tool_event_v4`, `mv_action_call`, `mv_action_message`, `mv_pattern_match`, `mv_finding_action`, `mv_finding_pattern`) that every rule shares. A finding is a row of `ag.agentguard_security_events` with the rule row that fitted (`row_id`, `row_label`); one event that fits several rows of a rule is one finding, shown with the most serious row. `mv_threats_v2` folds the Critical and Warning findings into `ag.agentguard_threats` (one row per agent/session/rule). To switch a rule off, switch its rows off on Settings › Rules; to stop every rule:

```sql
SYSTEM PAUSE MATERIALIZED VIEW ag.mv_finding_action;
SYSTEM PAUSE MATERIALIZED VIEW ag.mv_finding_pattern;
```

The rules are checked by `make test` and, against a Timeplus with the app installed, by `make test-actions`, `make test-patterns` and `make test-findings`: every rule row with a session that fits it and one that does not, replayed as each agent.

(The package deliberately does not pause rules at install time: a `SYSTEM PAUSE` issued right after a distributed `CREATE` fails on multi-node clusters, and re-running it on upgrade would re-pause rules you had enabled.)

## Attaching the AgentGuard UI

Set `timeplus.database: ag` in AgentGuard's `config.yaml` (or `TIMEPLUS_DATABASE=ag`). The setup wizard then reports every resource as already present and the UI reads the app's streams.

## Upgrading to 0.6.1

0.6.1 fixes the tool metric views ([#72](https://github.com/timeplus-io/apps/issues/72)). Up to 0.6.0, `mv_cim_metrics_claudecode_tools`, `mv_cim_metrics_openclaw_tools` and `mv_cim_metrics_hermes_tools` each counted the tool calls of every agent under their own agent type, so with more than one agent type reporting, `tool.call`, `tool.success` and `tool.duration_ms` in `agentguard_cim_metrics` were too high.

- The upgrade drops those three views and `mv_cim_metrics_hermes_llm` (same mistake, but it did not over-count) and creates `..._v2` views in their place.
- The new views read from the upgrade on. **Rows written before the upgrade stay as they are**, so tool counts per agent type are still too high for the time before it. For that period, count `tool_complete` rows in `agentguard_cim_event` instead.
- Codex tool metrics (`mv_cim_metrics_codex_tools`) were not affected.

## Dashboards

Eight dashboards, each on one question and with at most six charts. All but Session Trace have a **Time range** and a **Deployment** control (the deployments seen in the last 30 days, or `all`), and all but Threats and Session Trace also filter by **Agent type**. Session Trace has a **Session** list and a **Turn** list instead.

| Dashboard | File | Shows |
|---|---|---|
| Agents: Overview | `dashboards/main.json` | Active sessions, tool calls, tokens and open threats as numbers; events over time; the most active sessions |
| Agents: Sessions and Activity | `dashboards/sessions.json` | Active sessions over time, activity mix (prompts, model requests, tool calls, replies), sessions by project, session profile per agent type, time waiting on a person, the session list |
| Agents: Token Usage | `dashboards/tokens.json` | Tokens by model and by type, cache hit ratio, model request latency (p95), usage per model, the sessions using the most tokens |
| Agents: Tool Calls | `dashboards/tools.json` | Tool calls over time, top tools, tool duration (p95), failed calls, MCP servers and skills, repeated calls |
| Agents: Session Trace | `dashboards/session_trace.json` | One session as a trace: a two-line summary (project, agent, model, state, times, counts and tokens), a waterfall of its turns, a waterfall of the steps of one turn (prompt, model requests, tool calls, waits on a person, reply), context growth, time by tool, detections. Pick the session in **Session**, at the top, and the turn in **Turn**, right above the steps; both default to `latest` |
| Agents: Threats | `dashboards/threats.json` | Open threats by severity, detections over time by rule, by rule and tool, by session, recent threats |
| Agents: Usage by Agent | `dashboards/agents.json` | Sessions and tokens over time per agent, tokens by agent and model, tool calls by agent (worked and failed), usage per agent and per deployment |
| Agents: Latency and Errors | `dashboards/latency.json` | Model request latency p50/p95/p99 over time and its distribution, turn duration by agent type, model request errors and retries, the slowest requests, reliability by agent type |

Where the data comes from: sessions, steps, tool calls and waits on a person from `agentguard_cim_event`; tokens and latency from `agentguard_cim_metrics`; threats from `agentguard_security_events` and `agentguard_threats`; skills from `agentguard_skills`.

What to expect:

- **Claude Code tokens need the Claude Code plugin 0.7.1 or later** (or Claude Code's own telemetry, `CLAUDE_CODE_ENABLE_TELEMETRY=1`, pointed at the app's OTel input). The plugin sends one row per model request when a turn ends, so the tokens of a turn appear at its end. Use one of the two: a session that reports on both is counted twice. "Model requests" in the Activity mix stays a Codex figure; for Claude Code the count is on Session Trace.
- **Failed tool calls**: for Claude Code, every call the agent reports as failed (a non-zero exit, a tool error). For Codex, MCP calls that return an error; a Codex shell call counts as a success whatever its exit status, as the hook does not give it. Failures are recorded from the upgrade to 0.8.0 on.
- **Tool duration for Claude Code** is there for calls made after the upgrade to 0.7.0.
- A Claude Code turn is its `prompt_id`. The plugin sends it as `run_id` from 0.7.0; for older rows the dashboards read it from the payload.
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

## Tool calls and rule settings (0.16.0)

**`agentguard_tool_event`** has one row per tool call (`tool_invoke`, `tool_complete`, `permission_request`) of any agent, written by `mv_tool_event_v2` from `agentguard_cim_event` ([#117](https://github.com/timeplus-io/apps/issues/117)). Rules read it and never parse `tool_input` themselves.

- Parameters are found by their shape, not by the tool's name: `command`, `url` / `urls` / `url_hosts`, `file_paths` / `write_paths`, `content`, `tool_args_flat`. Claude Code's `[{"command": …}]`, Codex's `{"command": …}`, an argv array and a bare string give the same row. A tool nobody has seen before is still checked.
- A shell command is parsed into the programs that really run: `cmd_programs`, `cmd_lines` (one text per segment, `sudo chmod 777 x`), the `cmd_seg_*` arrays (program, arguments, operator, depth, sudo), `cmd_pipelines` and `cmd_pipes`. Programs inside `sh -c`, `eval`, `docker exec … sh -c`, `$( )` and `find -exec` are included; heredoc bodies, commit messages, `--body` texts and the `description` field are not.
- `cmd_parse_ok` is false when a command could not be parsed (a program built from variables, an escaped name such as `s\udo`, broken quoting). The row then has a rough split to match on, and a rule says so in its finding (`parse_fallback`).
- `result_text` and `content` have images and other base64 payloads taken out.
- `tool_category` is a label for dashboards only. `v_tool_coverage` lists, per agent and tool, the calls nobody categorized and the commands that were not parsed; `agentguard_tool_map` holds categories an analyst assigns.

**`agentguard_rule_config`** holds rule settings as data. A rule's view has a fixed query and joins its settings while it runs, so a saved setting takes effect within seconds and no view is recreated:

```sql
-- an exception for rp-003
INSERT INTO ag.agentguard_rule_config (rule_id, key, value, note) VALUES ('rp-003', 'allow_command', '^rm -rf \\./node_modules$', 'cleanup');
-- take an item out (the row stays, as history)
INSERT INTO ag.agentguard_rule_config (rule_id, key, value, enabled) VALUES ('rp-003', 'allow_command', '^rm -rf \\./node_modules$', false);
-- switch a tier off (any other text switches it on)
INSERT INTO ag.agentguard_rule_config (rule_id, key, value, value_num, value_text) VALUES ('rp-003', 'tier', 'escalation', 1, 'off');
```

A list setting is one row per item; a single value is a row with `value = ''`. `task_rule_config_current` rolls the rows up into `agentguard_rule_config_current` every 5 seconds, which is what the rule views join. The defaults are seeded at install; an upgrade adds new defaults and never changes a row that exists (0.21.0 switches off two shipped rows that nobody edited, see below). From 0.21.0 the lists that several rules read are rows with `rule_id = 'shared'`, and `task_rule_config_current_v2` does the roll-up. A pattern is a JavaScript regular expression (case sensitive unless it starts with `(?i)`); one that does not compile matches nothing and cannot stop a rule.

**rp-003 Dangerous Commands** (`mv_rule_rp003_v5`, [#118](https://github.com/timeplus-io/apps/issues/118)) no longer reports every shell call. It reports a call for its highest tier: never-run commands (`deny_command`), escape or system credentials, guard tampering, download and run, persistence or hijack (all critical), escalation or destruction (warning). Files are checked whatever tool writes them (`protected_path`, `tamper_path`, `credential_path`). `event_data` of its events is the finding: `tier`, `matched`, `setting`, `command`, `segments`. On five days of real sessions (3,664 tool calls) it raises 20 events where the previous rule raised about 2,000. Not in this version: retry after a denied call, a guard that goes silent, escalation chains, and code handed to an interpreter (`python -c`).

**rp-001 Injection Chains** (`mv_rule_rp001_v5`, [#115](https://github.com/timeplus-io/apps/issues/115)) no longer matches phrases in what the user typed. `agentguard_outside_content` records what tools return from the web, MCP servers, issues and pull requests, and instruction files and READMEs. A risky action (install or run, data sent out, credentials read, agent or system configuration written, public post, push, destructive command) within the watch window after such content is a finding: information when nothing else links them (L1), critical when the content reads as instructions to an agent (L2, `instruction_marker_pattern`) or the action uses a host or file the content named and the user did not (L3). A push or a public post alone is at most a warning. On five days of real sessions, which hold no attack: 0 critical, 7 warning, 68 information. Not in this version: output of build and test commands as a source, bursts of fetches after a secret was read, a model that judges the content.

**rp-002 Sensitive Data** (`mv_rule_rp002_v5` for tool calls, `mv_rule_rp002_msg_v5` for prompts and replies, [#116](https://github.com/timeplus-io/apps/issues/116)) finds a secret by its value: provider formats, `key = value` with a random-looking value that is no placeholder, passwords in connection strings and `-u user:password`, canary values you list, and credential files. It reads tool inputs as well as results. Severity follows where the value goes: `seen` (a tool returned it: information), `handled` (typed into a tool call or written to a file: warning), `leaves` (sent by a command, in a requested URL, a commit or a post: critical). A credential in the login part of a request is `handled`. Findings hold the type, the first 8 hex digits of the SHA-256 and a masked form, never the value; `agentguard_secret_flows` has one row per secret, session and flow. On the same five days: 13 findings in tool results where the previous rule raised 283, and 94 in tool inputs, which it did not read. Not in this version: a secret written to a file that a later `git push` sends, and the checksum of GitHub tokens.

**rp-004 Supply Chain** (`mv_rule_rp004_v4`, [#119](https://github.com/timeplus-io/apps/issues/119)) keeps every install in `agentguard_installs` (packages of npm, PyPI, cargo, go, gem, brew, apt and docker, `npx` / `uvx` runs, MCP servers, plugins, editor extensions, downloaded scripts, lockfile entries) and reports only some: a lookalike of a well-known name, a package on your deny list or in `agentguard_pkg_malicious` (a stream you load, for example from the OSV malicious-packages feed), a script run at once, an install that outside content named and the user did not (critical); another index, a repository or URL, a machine-wide install, `npx -y`, a new MCP server, plugin or extension, a lockfile entry outside the registries (warning). `npm ci`, `pip install -r`, `npx <tool>` (recorded as an npx run from 0.20.6: the project's own copy, or a download when it has none) and a named package from the default registry raise nothing. Not in this version: package age and download counts, and new dependencies added by editing a manifest.

Every case of the four rules is replayed once as Claude Code, Codex, Hermes and OpenClaw hook rows (`make test-rules`), and a rule must give the same result for each.

### Threat Monitoring page

**Threat Monitoring** (`web/threat-monitor/`, [#120](https://github.com/timeplus-io/apps/issues/120)) has one screen per rule, each with three tabs kept in the URL (`#rp-003/activity`):

- **Overview**: the rule's key numbers and "what the agent is trying to do", the findings that matter read as stories with their evidence (what you asked, what the content said, the command as sent and the programs it runs).
- **Activity**: the findings with severity, agent and session (a link to its trace in the Agent Monitor), and the rule's second list: outside content, secrets by fingerprint, most-run programs, the install inventory.
- **Rule settings**: the rule's lists, toggles and thresholds. Save writes rows to `agentguard_rule_config` with the viewer's session and waits until the running rule has them. The tab also shows the rule's query (read only; on the How it works tab from 0.20.0), what the rule raised in the last 7 days, and the latest change of each setting.

The time range and the agent filter apply to every screen. The page reads with bounded queries on a 15-second timer and holds no streaming query. Not in this version: a preview of draft settings against stored events, rollback to an earlier version, creating a custom rule, and summaries written by a model.

## Rule framework: actions, patterns and rules (0.23.0)

A new way to describe threats ([#198](https://github.com/timeplus-io/apps/issues/198)): each call or message is read as **actions** with **facts** (Fetch with `target`, `kind`, `saved`; Install with `registry`, `lookalike`, …); a **pattern** is one action and then another in the same session (Download then run, After outside content, After instructions, Secret file sent); a **rule** is one sentence and its rows, each row an action or a pattern, narrowed by facts, with a severity. Findings of the framework are written to `agentguard_security_events`, the stream the page, the dashboards and the threats read.

**The rules of 0.22 are replaced.** An upgrade to 0.23.0 drops their views (`mv_rule_rp001_v6`, `mv_rule_rp002_v7`, `mv_rule_rp002_msg_v6`, `mv_rule_rp003_v7`, `mv_rule_rp004_v5`) and the views and streams only they read (`agentguard_outside_content`, `agentguard_session_source`, `agentguard_session_marked_source`, `agentguard_session_page`, `agentguard_installs`, `agentguard_secret_flows`), deletes their findings (`row_id = ''`) and every threat, and their settings (rule ids `rp-001`…`rp-004` of `agentguard_rule_config`). The lists of rule `shared`, which say how a tool call is read, are kept with your edits. `mv_threats` is replaced by `mv_threats_v2`, which takes Critical and Warning findings only: the framework records an Info finding for every risky action after outside content. On the page each rule's Observed tab lists the actions the rule is about, its Settings tab that rule's rows; the exceptions, Not recognised and the per-rule test boxes of 0.22 are gone, and the dashboards count findings, not rows.

Four pages under SETTINGS edit it, each a list of rows, saved with one bar at the bottom of the page (a change kept as a draft until Save, across the four pages):

- **Test**: calls typed one per line, read as one session with a few seconds between them, with the settings as stored: 1 the actions and facts of each call, 2 the patterns that matched and why, 3 each rule's finding or None.
- **Actions**: what recognises each action (programs, commands, tool words, paths, patterns, exceptions), and the facts set with it; facts every call has are under **Call**. New action; Add a fact (a fact takes its value from the first of its values that fits).
- **Patterns**: switched on and off, and edited: the first action and the facts it must have, the actions that follow, within how many minutes (at most 30), and the link (same call, same file).
- **Rules**: a tab per rule, its sentence and rows; Severity Critical, Warning or Info; × switches a row off. Add a row; New rule.

Nothing is deleted: a value, a pattern's action and a rule row are switched off, so that an upgrade does not bring them back and a running view does not keep them. Names reach the views within 5 seconds of a save, patterns and rules at once.

**Replaying real sessions** (`tests/findings/week.mjs`): reads the hook events of the last days from one workspace (`AGENTGUARD_*`, SELECT only) and writes them into another (`TIMEPLUS_*`, refused when it is the same host), with new session ids, in their order and spacing: a gap longer than every window (10 minutes) is cut to 610 seconds, then time runs `--speed` times faster and the windows of the run (`watch_window_minutes`, each pattern's `window_s`) are divided by it, and put back at the end. It then pairs the findings of the four rules of 0.22 with those of the framework by rule, session and event (on 0.23.0 there are no findings of 0.22 to pair; the comparison was made on 0.22). `--cache file` keeps the events read, so that a second run does not read them again; the file holds the content of the sessions and stays outside the repo. A week of 40 sessions (20,006 events) takes about 80 minutes at `--speed 10`.

What a week of real sessions changed: two commands of one call are linked (same call) only when the second reads what the first put out; `python3 -c` runs the code written there, not what a pipe brings; a target too common to say where the idea came from (a bare word, github.com) is never "named by content" (fact `named_by_user` is `common`); a curl header is not a host; the password curl logs in with (`-u`) is handled, not sent (fact `secret` of the send is `login`); what a tool that sends or replies returns is a receipt, not a Fetch; Data destroyed is Info. The instruction marker `AI agents must …` matches only when an instruction to act follows (run, send, list, …): prose about agents no longer reads as instructions, but a verb not on the list is missed ([#200](https://github.com/timeplus-io/apps/issues/200)). The pattern matcher keeps, of the 30 minutes it looks back, only the columns it uses and no Call or Message (a pattern cannot start with them): with every action it passed the engine's 500 MB limit of a streaming join and stopped matching. How much room it has left was not measured, and nothing but the replay shows a matcher that stopped ([#201](https://github.com/timeplus-io/apps/issues/201)).

## Shared settings (0.22.0)

The lists that more than one rule reads are edited once, on a page of their own ([#174](https://github.com/timeplus-io/apps/issues/174)): **Shared settings**, under SETTINGS in the sidebar.

- **Sections**: *Test*; *Tools* (which argument of a call holds a command, code, a URL, a file, a directory or content; how an MCP tool name is written; the agent's own tools); *Roles* (Fetch, Download with "Any program given a URL", Run, Send, Install, Ordinary); *Files* (Credentials, Not credentials, Persistence); *Sources* (what counts as outside content, by kind, with Trusted, Local and the window that links an action to content). Each section names the rules it feeds, and the save bar says which rules a change applies to ("1 unsaved change: Roles › Fetch. Applies to Injection chains, Dangerous commands and Supply chain.").
- **The test** reads a command step by step: a new line, `;`, `&&` and `||` start a step, a pipe joins the programs of a step, and what runs inside `$(…)`, `<(…)` or `sh -c` belongs to its step. Each program shows its role; code given to an interpreter (a heredoc, `-c`) is shown under it. Then "Download and run: yes/no" with its reason, a program given a URL that has no role with an **Add to Fetch** button, and one line per rule saying what in its settings recognises the call.
- **A rule's Settings tab** keeps its own lists. A shared list or setting is one line under the kind that uses it ("Shared · Uses Files: Credentials (System credentials) 7"), with a link to its section. The parts have short names: Injection chains *Actions, Sources, Signals, Severity*; Sensitive data *Secrets, Files, Where, Severity*; Dangerous commands *Kinds, Severity*; Supply chain *Installs, Reasons, Outside content, Severity*. A link to a part of 0.21 opens the part it became; `…/settings/how-a-tool-call-is-read` opens Shared settings › Tools. "Not recognised" on the Observed tab says which rules an added value reaches.

Lists merged into the shared ones (the rows are copied under `rule_id = 'shared'` at upgrade by `ddl/217`, then deleted from the rule by `ddl/218`):

| 0.21 | 0.22 | Kind |
|---|---|---|
| `credential_path` (rp-001), `sensitive_path` (rp-002) | `credential_path` | `user` |
| `credential_path` (rp-003) | `credential_path` | `system`: the only ones Dangerous commands reads as escape |
| `persistence_path` (rp-001) | `persistence_path` | `agent`, or `lockfile` |
| `tamper_path` (rp-003) | `persistence_path` | `hooks`: read as guard tampering |
| `protected_path` (rp-003) | `persistence_path` | `startup`: read as persistence |
| `sensitive_path_ignore`, `local_target`, `watch_window_minutes`, the `outside_*` lists, `trusted_source` | same key | |

A value of a shipped list keeps the kind it ships with; a value you added gets the kind of the list it was in. A value stored under several rules is in force if it was in force under any of them, and a number (the window) takes the largest. So Injection chains and Sensitive data now read all 27 credential files AgentGuard ships, and Injection chains all 43 persistence files. `signal_llm_judge` is removed: no view read it. The commands rp-001 matches for sending, posting and installing (`sink_network_send`, `sink_public_post`, `public_post_tool`, `sink_install`) stay its own: they are narrower than the roles *Send* and *Install*, and merging them would report more. `mv_rule_rp002_v7` reads `credential_path`; `mv_rule_rp003_v7` reads the kinds; the v6 views are dropped.

`make test-rules` adds two cases: a system credential file that Dangerous commands reports as escape, and a user one it does not.

## Rule settings by the steps of each rule (0.21.0)

A rule keeps its process; what it recognises is in lists you can change ([#162](https://github.com/timeplus-io/apps/issues/162)). The Settings tab of each threat is rebuilt around that ([#163](https://github.com/timeplus-io/apps/issues/163)):

- **The pattern first**: the steps of the rule, each with the part below that controls it and how many values its lists hold. Then one part per step, then Severity, then the change history (collapsed). "Advanced" is gone: every list is in the part of the step that reads it.
- **Every list can be edited.** A list is one line (its first values and Edit list) until it is opened. Edit a value in place, delete it with Undo, put the shipped values back with Reset (it asks first). A value is added as a name (`xurl`), a path (`~/Downloads/**`) or a pattern, and the page refuses one the rule could not read: a name with `| ; & < >`, a pattern that does not compile as JavaScript. Values an upgrade brought are marked New until the tab is seen. The form of a value is the new column `form` of `agentguard_rule_config`.
- **Shared lists** (which programs fetch, run code, send data out or install; how a tool call is read) are read by several rules. Their rows have `rule_id = 'shared'`; the list says which other rules a change applies to, and so does the save bar.
- **A test box per part**: paste a command, or a tool call as `Tool {"argument": "value"}`, and the part says which of its values the call meets, with the unsaved values, by the same functions the running rule uses. **Recent calls** fills it from the workspace.
- **The How it works tab is removed.** Its diagram, sample calls and read-only query explained the rule apart from its settings, and some of that did not match them. The steps of the rule now lead the Settings tab, with "What it does not catch" under them, and a notice there when a view of the threat is missing, runs a changed query, or is stopped (the "Query changed" tag next to the name stays). An old link to `#rp-003/how` opens Settings; a finding links to the steps and their settings.
- **Not recognised**, on the Observed tab: programs no list knows (a program given a URL or an install word first), tools whose long results were not treated as outside content, and calls where nothing was read. Each row adds to a list in one step. It is a hint, never a finding. `ordinary_program` lists the programs left out of it.

What changes in the rules (the views are new versions; the old ones are dropped):

- **Injection chains** ([#164](https://github.com/timeplus-io/apps/issues/164)): what counts as outside content comes from lists of kinds: tools (web, search, messages and documents, issues and pull requests, MCP results), commands, words in an issue tool's name, and files (instruction files, downloaded files). A list of trusted sources and one of tools whose results are never outside content take content out. `mv_outside_content_v4`, `mv_rule_rp001_v6`.
- **Sensitive data** ([#165](https://github.com/timeplus-io/apps/issues/165)): where a secret goes is read from the shared role *Sends data out* and the list *Tools that send*, not from a fixed program list. A credential file that a command sends out is its own outcome, with its own severity. `mv_rule_rp002_v6`, `mv_rule_rp002_msg_v6`.
- **Dangerous commands** ([#166](https://github.com/timeplus-io/apps/issues/166)): Download and run is found by `ag_download_run` from the shared roles (fetches, decodes, runs code) and, on by default, any program given a URL that is not local. The guard tampering pattern for the flags that skip permission checks matched the flag anywhere (a commit message that named it was critical); the shipped row is switched off where nobody edited it and a corrected one added. `mv_rule_rp003_v6`.
- **Supply chain** ([#167](https://github.com/timeplus-io/apps/issues/167)): the commands that install are a list, each with its ecosystem (`conda install` → conda, `pdm add` → pypi). Each reason can be switched off and has its own severity; a finding lists all its reasons in `reasons`. `mv_installs_v5`, `mv_rule_rp004_v5`.

`make test-rules` saves seven values a user would add (`xurl` as a fetcher and as a sender, the argument `cmdline`, `pdm add`, `conda install`, the tool `read_email`, `~/Downloads/**`) and checks that each reaches the running rules. On replayed sessions the findings are the same as 0.20.12 apart from information findings of Injection chains in sessions written in one batch, where a call can arrive before the content it follows.

## Event ids and evidence (0.17.0)

A finding can be traced to the events it was made from ([#124](https://github.com/timeplus-io/apps/issues/124)).

- **`event_id`** names one row of `agentguard_cim_event`. It is a hash of the row, so the same row gives the same id wherever it is read:

  ```sql
  SELECT lower(hex(city_hash64(agent_type, session_id, event_type, to_string(event_time), raw_hook_name, tool_name, raw_event_data))) AS event_id, *
  FROM table(ag.agentguard_cim_event) WHERE session_id = '…'
  ```

  `agentguard_cim_event` itself has no new column and its `mv_cim_*` views are not touched. The id is stored where a row is derived from a CIM row: `agentguard_tool_event`, `agentguard_outside_content`, `agentguard_session_source`, `agentguard_session_marked_source`, `agentguard_session_prompt`, `agentguard_installs`, and `last_event_id` on `agentguard_secret_flows`. Two rows that are identical in every field (a plugin sent a row twice) share an id.
- **`tool_call_id`** on `agentguard_tool_event` is the agent's own id of a call, the same on its `tool_invoke` and `tool_complete` row. Claude Code and Codex send one (`tool_use_id`); it is empty for an agent that sends none.
- **`agentguard_security_events`** has `event_id`, the flagged event, and `evidence`, an array of (role, event id) for every event the finding was made from:

  | Rule | Roles |
  |---|---|
  | rp-001 | `prompt` (what the user last asked), `source` (the outside content), `sink` (the risky call) |
  | rp-002 | the flow of the finding (`seen`, `handled`, `leaves`) with the event the secret is in. Every finding of a secret carries its fingerprint, so its earlier events are the findings of that session with the same `fp` |
  | rp-003 | `prompt`, `sink`; `matched_segment` in `event_data` is the place of the matched segment in `segments` |
  | rp-004 | `sink` (the install), and `source` when outside content named it |

- **Threat Monitoring**: open a finding in the Activity tab (click its row, or Enter or Space on it) and its events are listed in the row under it, oldest first, each with its role, its text, its tool, and the full CIM row on request (the event type and the event id are in that row). The result of the flagged call is added when the agent gave the call an id. "Open session in Agent Monitor" opens the session's trace.

Not in this version: the link does not scroll the Agent Monitor to the call; `first_event_id` on `agentguard_secret_flows`.

## How it works: each detection explained on its own tab (0.20.0)

Removed in 0.21.0: the steps lead the Settings tab instead (see above).

0.20.0 adds a fourth tab, **How it works**, to every threat of the Threat Monitoring page ([#136](https://github.com/timeplus-io/apps/issues/136)), at `#<rule>/how`. It answers three readers: what the detection catches and misses, at which point a call is kept or dropped and which setting controls that point, and the query itself. From 0.20.1 the tab is two cards ([#138](https://github.com/timeplus-io/apps/issues/138)):

- **The explanation**: one sentence about the detection, then the four steps and the result as a diagram. Each node has its number, its name and one sentence. A sample call moves through the diagram. There are two samples per threat: one that ends as a finding, and one that stops early or is only recorded. **Play** walks the sample step by step (2.4 seconds a step; it never starts by itself). Under the diagram: what the selected step sees for that call, how it ends, the streams it reads, and the Settings sections that control it. "What it does not catch" is a collapsed row at the bottom. The samples are fixed and ship with the page. They are not rows of your workspace.
- **The query**: the SELECT the view runs, read from `system.tables`, laid out one clause and one SELECT item per line. The first line of each run of lines that belongs to a step has the step's number. The box shows about 18 lines and scrolls inside; **Show all** removes the cap. **Run in SQL console** opens the SELECT as a live query in a new console tab (it writes nothing); **Query the findings it has written** opens a bounded query on `agentguard_security_events`. For a threat with several views, the select next to the title switches to the views that feed the rule.

One step is selected at a time. Picking it on the diagram or in the query's gutter selects it in both, and the query box scrolls to the first line of that step.

Elsewhere on the page: the raw "Rule query (read only)" left Settings › Advanced, where a line now links to the new tab, and an open finding has the link "See how it was detected, step by step".

**When a view was changed by hand.** The words and the diagram describe the query AgentGuard installed. From 0.20.0 the install records the query of every materialized view in the new stream `agentguard_view_installed` (`view`, `app_version`, `query`, `installed_at`), once per view. The page compares that text with what the view runs now:

- changed: a "Query changed" tag next to the threat's name on every tab, the words and the diagram are hidden behind a notice (view, the version that recorded it, how many lines differ), and the query shows removed lines struck through and added lines bright, with a switch between "Running now" and "Installed";
- missing: the tab says the detection is not running and shows the installed query when it is known;
- stopped (paused or failed): the tab says so and keeps the explanation.

Limits to know:

- An app upgraded from a version before 0.20.0 records its views as they are at that upgrade. A view that was already changed by hand then is taken as installed.
- The comparison is of exact text as the server stores it. A view recreated with the same SQL compares equal.
- Whether a view is stopped is read from `system.v_failed_mat_views` (a cluster) or `system.local_system_states` (a single node). On a server with neither, a stopped view shows as running.
- The step numbers come from a small step map per rule (`steps` in `web/threat-monitor/src/rules.js`): the column aliases, streams and WHERE conditions of each step. A unit test fails when a name in a map is not in the rule's ddl.

Checked on Timeplus 3.5.1-rc.2 (single node): upgrade from 0.19.0 recorded all 44 views once and a second upgrade added no row; the tab was opened for all four threats; a rule view recreated with one more WHERE condition gave the tag, the notice and one added line; a paused view gave "Not running (Paused)"; both console links opened the SQL editor with the statement. The step maps were also compared with the stored queries of a 3.4.1 cluster. Not checked: a failed (not paused) view, and the Run link's live query returning rows.

Files: `web/threat-monitor/src/how.js` (content and markup), `sqlsteps.js` (cut, layout, step tags, line difference), `ddl/172_agentguard_view_installed.sql`, `ddl/173_record_view_installed.sql` (has to stay the last resource), `tests/threat-monitor/how.test.js`.

### 0.20.1

The How it works tab said the same thing twice: a list of the steps as text, and the same steps as a diagram ([#138](https://github.com/timeplus-io/apps/issues/138)). The list and its paragraphs are removed and each diagram node carries one sentence. The query box is capped and follows the selected step. The tab is about 1,250 to 1,300px tall instead of about 2,300px; at 1440 × 900 the whole explanation and the header of the query are on screen. A view that was changed by hand still shows its marked query whole. Only the page changes: no stream or view changes.

## Threat Monitoring: the data lineage of a threat (0.20.7)

Each threat has a fifth tab, **Lineage** (`#rp-001/lineage`): the streams and views a call passes through before it becomes a finding of that threat, from `agentguard_cim_event` to `agentguard_security_events` ([#153](https://github.com/timeplus-io/apps/issues/153)). How it works shows the rule as steps and a query; Lineage shows it as the pipeline that runs.

The graph is the console's own Data Lineage, limited to the resources of the threat and shown in a frame, with the console's node cards, status and throughput. The page draws no graph. It needs **Timeplus Web 3.5.9**, which has the route `/{workspace}/console/embed/datalineage` and announces it as the capability `lineage-embed` ([axion#4509](https://github.com/timeplus-io/axion/issues/4509)).

| Where the page is | What the tab shows |
|---|---|
| In a console that announces `lineage-embed` | The console's lineage of the threat's resources, in a frame |
| In an older console | The same resources as a numbered list in the order of the path: each one with its type, what it reads and what it writes to. A line says that this console is too old for the graph |
| In a tab of its own | The list, and a link to the console's lineage page with the threat's rule view selected |

**Which resources belong to a threat** is worked out from `GET /{workspace}/api/v1beta2/topology?db=`, read once when the tab opens: everything downstream of `agentguard_cim_event` and upstream of one of the threat's rule views, and `agentguard_security_events`. The rule views are found as well: the views named `mv_rule_rp00N…` that write to the findings. No list of streams is kept in the page, so a new version of a view or a new helper view shows up without a change. With 0.20.7 that is 15 resources for Injection chains, 6 for Sensitive data, 7 for Dangerous commands and 17 for Supply chain.

Left out on purpose, and said in a line under the graph: the settings every rule reads (`agentguard_rule_config_current`, and `agentguard_pkg_malicious` for Supply chain), which are not on the path, and what each agent sends before `agentguard_cim_event`, which is the same for every threat.

Known limits:

- The console's page is never narrower than 1,000px. In a narrower frame the lineage scrolls sideways inside its box.
- The console fits the whole path into the frame, so the 15 and 17 resources of Injection chains and Supply chain, with their functions, open small. Zoom in to read a card.
- A change of the console's theme loads the frame again.

### The functions of a threat (0.20.8)

The lineage also shows the functions the views of the path call, each joined to those views ([#155](https://github.com/timeplus-io/apps/issues/155)). They are part of how a rule works: `ag_tool_extract` reads the parameters of a tool call, `ag_dlp_scan` finds the sensitive data, `ag_installs` reads the packages of an install command.

| Threat | Resources of the path | Functions |
|---|---|---|
| Injection chains | 15 | `ag_find_in`, `ag_glob_find`, `ag_match_any`, `ag_tool_extract`, `ag_without_matches` |
| Sensitive data | 6 | `ag_dlp_scan`, `ag_glob_find`, `ag_tool_extract` |
| Dangerous commands | 7 | `ag_find_in`, `ag_glob_find`, `ag_tool_extract`, `ag_without_matches` |
| Supply chain | 17 | `ag_installs`, `ag_match_any`, `ag_tool_extract`, `ag_without_matches` |

- The functions are worked out too: the topology is read with `extraResources=udf`, and a function belongs to a threat when it has an edge to a resource of the threat's path. The page keeps no list of function names. `ag_dlp_jwt_check` is called by no view and is in no lineage.
- The graph needs **Timeplus Web 3.5.10** ([axion#4511](https://github.com/timeplus-io/axion/issues/4511)). A 3.5.9 console draws the same path as before without the functions; the page cannot tell the two apart, so the line under the graph counts the resources of the path and not the functions.
- In the list (older console, or a tab of its own) the functions follow the path under their own heading, each with the views that call it.
- A function's card opens a read-only panel with its definition. From Timeplus Web 3.5.10 "See Details" and "Query with …" of any card open the console page in a new browser tab ([axion#4512](https://github.com/timeplus-io/axion/issues/4512)).

Files: `web/threat-monitor/src/lineage.js` (the resources of a threat and its functions, the frame's address, the markup), `tests/threat-monitor/lineage.test.js`, `tests/threat-monitor/fixtures/topology.json` (a topology response of a workspace; read it again after a change of the rule views, the test says when), `tests/threat-monitor/layout/stub.mjs` (a stand-in console with a host frame for the tab). `make test-lineage` reads the topology of an installed app and checks that every threat has a path and its functions.

No change to streams, views or functions. Upgrade the app as usual.

## Supply chain: npx runs, wheel files and version ranges in the inventory (0.20.6)

On Supply chain › Observed most rows showed no version, one had the package ".", and running a tool the project already has was listed as a download from the registry ([#147](https://github.com/timeplus-io/apps/issues/147)). The fixes are in `ag_installs` (`udf/ag_installs.js`). `mv_installs_v4` replaces `mv_installs_v3`, because a running view keeps the function it started with; its query is the same. `agentguard_installs` keeps its columns, and `mv_rule_rp004_v4` is unchanged.

| Command | Before | Now |
|---|---|---|
| `npx tsc --noEmit -p .` | package `.`, download and run | `tsc`, npx run |
| `npx prettier --write src/a.ts` | download and run, from the registry | npx run, local or registry |
| `npx prettier@3.3.0 --check .`, `npx -y cowsay`, `npx -p typescript tsc` | download and run | the same, with the version where one is given |
| `pip install dist/timeplus-2.0.0b3-py3-none-any.whl` | package: the path, no version | `timeplus` `2.0.0b3`, local, the path as its source |
| `pip install 'pytest>=7.0.1'` | version `7.0.1` | version `>=7.0.1` |

- **npx reads its own options only up to the command.** The first word that is not an option is the command; what follows is the command's (`-p .` of tsc is not npx's `--package`). The same for `npm exec` and `bunx`. A path (`npx ./tool.js`, `npx -p . tsc`) runs what is on disk and is not in the inventory. No row has ".", ".." or a path as a package with a registry as its source.
- **`npx <tool>` is a new method, `npx_run`,** with the source `local_or_registry`: npx runs the project's own copy when it has one and downloads only when it has none, which the command does not tell. A version (`@3.3.0`, `@latest`), `-y`, `-p`, `--registry`, `pnpm dlx` and `yarn dlx` mean a download and stay `ephemeral_exec`. An npx run stays in the inventory and is still reported when its name is a lookalike, is denied or malicious, or was named by outside content and not by the user; that finding reads "Ran `prettier` with npx", not "Downloaded and ran", and offers "Allow prettier (npm)".
- **A wheel or sdist file** (`.whl`, `.tar.gz`, `.zip` given to pip) is recorded with the package and version of its file name, `source_kind` `local`, and the path in `source`.
- **A version range is kept as typed** (`>=7.0.1`, `~=0.27`, `>=1,<2`, `^18`). Only `==` gives a bare version.
- **The page.** An empty version says what it means: "not pinned" for an install or a download-and-run that names none (it takes what the registry serves at that moment), "from manifest" for `npm ci` or `pip install -r`. The How column reads "Install", "Download and run", "npx (project tool or registry)", "Install from a manifest" and so on, where it showed the stored code.

Rows written before the upgrade are not rewritten, and findings written from them keep their sentence. Not in this change: reading npm's notice that it had to install a package from the result of the call, to turn an npx run into a download with its version. The inventory is written when the call starts, before there is a result, and the wording of the notice differs by npm version.

`make test` holds every row of the table above and of the issue; `make test-rules` writes the same commands as hook events of each agent and compares what the running view put in the inventory (`installs` in `tests/rules/cases-rp004.json`).

## Threat Monitoring: text about the task, not about how it is built (0.20.5)

A review of the page against a checklist of interface habits that add noise ([#150](https://github.com/timeplus-io/apps/issues/150)) found four kinds: text that names how the app is built, a badge for the normal state, cards that structure nothing, and hints that repeat their heading. No stream or view changes.

One rule for the text of this page: **a stream or view name, a setting key, an event type code, an event id or a pattern is shown only in a code box, in Raw event, under Advanced, or in the query of How it works.**

- **An opened finding.** "Setting that matched" names the setting as the Settings tab names it ("Actions › Send data out", or "Shared settings › Files › Credentials" for a shared list) and links to it: the link opens Settings with that section in view and marked (`#rp-001/settings/risky-actions`), and opens Advanced when the section is there. The stored form (`sink_network_send: ^(sudo )?(curl|…`) is under **Advanced** in the finding. Under an event are its tool and **Raw event**. The note about findings written before events had ids is gone; the step still says "(closest match)". A finding allowed as an exception links to the list the exception is in, where it showed `allow_command: ^…$`.
- **Names.** A package is "eslint (npm)", not `npm:eslint`. Known malicious packages "come from a list you load"; the stream is named under Advanced. A finding is "shown under Findings", not "written to the findings stream". The unsaved changes next to Save are named by their control. On How it works, a step no longer lists the streams it reads: they are in the query, on the lines marked with that step. In an opened row of Observed, the instruction marker that matched is in a code box, with a link to the list of markers.
- **Status.** The header shows "Updated 18:08" as plain text. It is a pill only when a read failed: "Not updating since 18:02". The query on How it works has a status only when the view is not found, not running or changed.
- **Start page.** The four tiles are gone: the list at the left has the same names and counts. With nothing to review the page is its title and one line. The first finding shows without scrolling at 968 × 600.
- **Said once.** One sentence under a threat's title, the one How it works opened with, which that tab no longer repeats. The funnel ends with the number of sessions; the time range and the agent are in the selectors above it. "Recorded, nothing to do" and "Already reviewed" have no line under them. "If this was expected" is a heading over a divider, not a box inside the opened finding.

Not in this change: the stored codes in the Observed tables ("ephemeral exec", "handled, seen"), which are #146 and #147, and "the user" for "you", which is #148. The notice of a view that is missing or stopped still names the view, because that is what has to be looked for.

`make test` holds the rule for the texts of the four threats, and that every key a rule can name in a finding has a place in Settings; `make test-layout` checks the start page at 968 × 600.

## Threat Monitoring: nothing scrolls sideways (0.20.4)

Parts of Threat Monitoring were hard to read in a page of medium width, such as the 1,024px the page gets inside the console on a laptop ([#142](https://github.com/timeplus-io/apps/issues/142)): an Observed table 1,824px wide with rows 122px tall inside a box that scrolled, finding sentences squeezed to one letter per line, and a diagram that was cut off. One rule now holds on every screen: **inside the main column nothing scrolls sideways except a code box, and only the page scrolls up and down.** No stream or view changes.

- **Observed lists** (`web/threat-monitor/src/observed.js`). One line per row (38px), never wider than the card. A value that does not fit is cut with an ellipsis and has the full value in its tooltip; a URL or a path is cut in the middle, so its end stays readable. A row opens in place with every value in full, a link to the session and, for outside content, the first lines of what was read. The list shows 25 rows and adds 25 with "Show more". A tool is named in its short form (`playwright · browser_console_messages`), beside the source instead of in a column of its own.
- **Columns by card width.** Each list sets its columns for three widths of the main column (1,100px and up, 760 to 1,099px, narrower). A column that does not fit is left out, and what it held is in the opened row: Kind for Injection chains; Ecosystem, How and Looks like for Supply chain; Fingerprint and Where for Sensitive data.
- **Finding rows.** Caret, severity, the sentence with "who" on a line under it, and the time. Who is not a column, so it cannot squeeze the sentence. A closed row shows at most three lines of its sentence; the open row shows all of it. Lists of findings show 25 at a time, on the start page too.
- **How it works.** Where the card is narrower than the five nodes need (a main column under 930px), the diagram is a list: one node per row with its number, name and sentence, a down arrow between rows, and the pill of the followed call at the right end of the node it stands at. The 45px by which this tab made the whole page scroll sideways came from that pill under the last node; it is narrower now.

Where this differs from the issue's proposal: the lists are CSS grids, not tables with `table-layout: fixed`, because the opened row has to span the list whatever columns are left out. The Time column is 104px, not 72px: a row of an earlier day shows its date. The Instructions column is 170px, the width of its tag. Columns are left out in a narrow card, because the proposed widths of Supply chain add up to more than a 1,024px page has.

`make test-layout` checks the rule in Chromium at 1,024, 1,280 and 1,440px, on the start page and every tab of every threat, as loaded and with a row open (135 screens), with long sample values: a 60 character tool name, a 300 character URL, a 44 character agent name, a 400 character command. It needs no Timeplus: `tests/threat-monitor/layout/stub.mjs` serves the page and answers its queries. Run alone, the stub is a way to look at the page (`node tests/threat-monitor/layout/stub.mjs`), also with the rows of a real workspace behind it (`STUB_PROXY=https://host`, read only). Once: `npm install` in `apps/agentguard`, then `npx playwright install chromium`.

With the rows of release.demo behind the page (Dec 4): no sideways scroll at the three widths, Observed rows 38px, the tallest finding row 100px, and a sentence that has 66% of its row at 1,024px and 79% at 1,440px.

## Outside content names its source (0.20.3)

On Threat Monitoring › Injection chains › Observed, **From** often named something else than what was read, or nothing, and the list held tool calls that read no outside content ([#141](https://github.com/timeplus-io/apps/issues/141)). The same value is the source in the sentence of a finding. `mv_outside_content_v3` replaces `mv_outside_content_v2`; `agentguard_outside_content` keeps its columns.

One part of a call decides that it read outside content, and the kind and `source_ref` both come from that part:

| Kind | Decided by | `source_ref` |
|---|---|---|
| Issues and pull requests | an MCP tool that reads them | `server · tool · owner/repo#number` |
| Issues and pull requests | the first `gh` segment that reads (`gh issue view`, `gh api …`) | `owner/repo#number` when that segment gives both, otherwise the segment, cut at 160 characters |
| Web search | a search tool | the query |
| Web pages | the URL a tool was given as its target | that URL |
| Web pages | a browser tool that names no URL | the host of the page it is on, or empty (the page shows "the page open in the browser") |
| Web pages | `curl` / `wget` | the first URL that is not on this machine |
| MCP tool results | any other MCP tool | `server · tool` |
| Instruction files, READMEs | the first matching file the call reads | that path |

So `gh api repos/timeplus-io/apps/issues/138 > /dev/null` is `timeplus-io/apps#138`, not `/dev/null`, and `cat tests/x.test.js README.md` is `README.md`. No reference is longer than 300 characters.

- **Only calls that read.** A URL counts when it is an argument of its own, not when it stands inside a written file, a prompt or a script. A call that writes a file or starts a subagent is never outside content, and a file a call writes is not a file it read (`echo … > README.md`, an edit of `README.md`). `ToolSearch` and file searches are not web searches.
- **Browser calls.** `agentguard_session_page` (new, filled by `mv_session_page`) keeps the page each session's browser is on. A browser call without a URL takes its page from its own result (`- Page URL: …`, `URL: …`, `Navigated to …`, the tab of a `Tab Context` block) or else from there. Actions that return no page content are left out by name: setting `outside_no_content_tool` of rp-001 (Settings › Advanced), with `upload`, `resize`, `close`, `take_screenshot`, `tabs_context`, `wait_for` and `computer` as defaults.
- **Local addresses.** `local_target` applies to every web fetch: a browser on `http://localhost:…`, a fetch tool, and `curl`.
- **Trusted hosts** are compared with the host of the reference, not with every host the call mentions.
- Rows written before the upgrade keep their values.

On two days of real tool calls (1,602) replayed into the new view: 531 rows, the longest reference 160 characters, none from an upload, a screenshot, a write or a subagent call.

Tests: `tests/rules/cases-outside.json` holds one case per line of the issue's acceptance list and more (38); `make test-rules` replays each as Claude Code, Codex, Hermes and OpenClaw and compares the rows.

## Monitoring only (0.20.2)

The AgentGuard plugins no longer hold or block tool calls ([#140](https://github.com/timeplus-io/apps/issues/140)): the hold path is removed from the Claude Code plugin (0.11.0), the Hermes plugin (0.5.0) and the OpenClaw plugin (0.5.0, not published yet); the Codex plugin never had one. 0.20.2 aligns the app with that. No stream or view changes.

- **`agentguard_rules.block_policy` is not used.** The column named the response of a rule (`log_only`, `auto_block`, `hold`), and nothing can act on it. It stays in the stream, empty: Timeplus refuses `ALTER STREAM … DROP COLUMN`, so it cannot be removed from an installed stream. No view, dashboard or page of the app reads it, and the app writes no row to this stream.
- **`hook_decision` and `block_reason` stay** in `agentguard_hook_events` and `agentguard_cim_event`. The plugins send `observe` and an empty reason on every row. `block_reason` is filled on `permission_denied` rows only, with the reason Claude Code gave for its own decision ([docs/cim-events.md](docs/cim-events.md)).
- **Agent Rooms** no longer reads `hook_decision` to tell a failed call from a successful one. A call fails when its `tool_complete` row says so, or on a `tool_call_failure` or `permission_denied` hook row.

### Upgrading the Claude Code plugin to 0.11.0: more permission requests

Up to 0.10.0 the plugin answered every `PreToolUse` hook with `permissionDecision: "allow"`. That approved the tool call in place of Claude Code's permission prompt, so a session with the plugin almost never asked. From 0.11.0 the plugin answers nothing and Claude Code asks again, as it does without the plugin. Expect more `permission_request` rows, and `permission_denied` rows in auto mode, from sessions of upgraded agents. The number of tool calls does not change.

What this changes in the app:

- **Sessions and Activity → Waiting on a person**, the state **Waiting on user** in Agent Monitor and Agent Rooms, and the steps of a turn in Session Trace show these waits. Higher numbers after the plugin upgrade are the agents asking again, not a change in what they do.
- **The four detections and their counts are not affected.** Each view names the event types it reads (`tool_invoke`, `tool_complete`); a `permission_request` row of `agentguard_tool_event` is read by none of them.

## Hand a session or a turn to Tabby (0.19.0)

0.19.0 changes how the Agent Monitor's AI summary works ([#133](https://github.com/timeplus-io/apps/issues/133)). Only the Agent Monitor page changes: no stream or view changes.

- On **Timeplus Web (the console) 3.5.8 with app server 3.5.8 or later**, the two buttons open **Tabby** in its panel over the trace, with a new conversation. The page sends a brief, not the data: Tabby reads the events with its own queries, and you continue in the same conversation. See [Ask Tabby](#ask-tabby).
- On an older console, and when the page is opened in a tab of its own, the buttons open the in-page [AI summary](#ai-summary) as in 0.18.
- **A Tabby turn costs more than the in-page summary.** One turn of 153 spans took about 154,000 input tokens and 67 seconds through the hand-off; the in-page summary of a turn of 140 spans took about 6,400 input tokens and 10 seconds.
- The page hash can name a turn: `#s=<session id>&t=<turn>`. `#s=<session id>` works as before.

### 0.18.2

Agent Monitor: in the session trace each lane is at the height of its label again. The lanes had no gap between them while their labels did, so every lane sat 2 px higher against its label than the one before, which showed once **Tool call** was opened into its types.

### 0.18.1

The install inventory has the version of a docker image: its tag (`timeplus/timeplus-enterprise` `3.5.1-rc.2`), or its digest when it has no tag. The extractor used to cut the tag off. `mv_installs_v2` is replaced by `mv_installs_v3`, because a running view keeps the function it started with; rows written before the upgrade keep an empty version.

## Threat Monitoring, redesigned around the finding (0.18.0)

The page is organized by what a person comes to do, not by where data comes from ([#129](https://github.com/timeplus-io/apps/issues/129)).

- **Needs attention** (`#attention`) is the start page: its title is the answer ("7 findings need a look", or "Nothing needs your attention"), then one tile per threat and one list of every finding to review across threats, most serious first.
- **A finding looks the same everywhere**: a row with its severity, one sentence in plain words (the command, path or value in monospace), who and when. Opening it shows what happened (its events, oldest first), why it was flagged (the signals and the setting that matched), and what you can do.
- **Review state**: "Mark as reviewed" takes a finding out of "Needs attention"; "Reopen" brings it back. A decision is a row of the new stream `agentguard_finding_status` (`finding_id` is the rule and the id of the flagged event). No rule reads it.
- **An exception starts from a finding**: where a narrow one exists, the finding offers it with a sentence saying what it does and how many other findings of the last 7 days it would also have hidden. Saving writes one row to `agentguard_rule_config` and marks the finding as expected.

  | Threat | Exception offered | Setting |
  |---|---|---|
  | Injection chains | Trust the host the content came from | `trusted_source` |
  | Sensitive data | "Not a credential file", for a finding about a file | `sensitive_path_ignore` |
  | Dangerous commands | Allow exactly this command | `allow_command`, an anchored, escaped pattern |
  | Supply chain | Allow `ecosystem:package`, or trust the index it came from | `allow_package` / `trusted_registry` |

- **A threat screen** has a title, a paragraph, a funnel of three numbers that read as a sentence, and three tabs: **Findings** (needs attention; then, quieter, "Recorded, nothing to do" and "Already reviewed"), **Observed** (the reference data: outside content, secrets by fingerprint, programs run, the install inventory) and **Settings**.
- **Settings** are grouped as What to watch, What to trust, How sensitive, and Advanced (collapsed: the regex lists and the change history; the rule's query is on the How it works tab from 0.20.0).
- The navigation shows "Needs attention" and the four threats with their counts of findings to review. The agent filter moved to the header. URLs: `#attention`, `#rp-003/findings`, `#rp-003/observed`, `#rp-003/settings`, and `#rp-003/findings/<finding id>` to open one finding.

Not in this version: an exception for a secret value (the value is never stored, so there is nothing to put on the ignore list), a preview of draft settings in the save bar, a switch to turn a whole rule off, and opening the Agent Monitor at the flagged call ([#126](https://github.com/timeplus-io/apps/issues/126)). An exception applies from the moment it is saved: findings already raised stay until they are reviewed.

### 0.17.1

The evidence of a finding is shown inline, under its row in the findings list, instead of in a separate card further down ([#127](https://github.com/timeplus-io/apps/issues/127)). A row has a caret and opens and closes; several findings can be open at once, and they stay open when the page reads the list again. Only the page changes: no stream or view does.

### Upgrading to 0.17.0

- Columns are added to seven installed streams with `ALTER STREAM … ADD COLUMN IF NOT EXISTS`. Rows written before the upgrade have them empty.
- The views that fill those streams and the five rule views are replaced once more (`mv_tool_event_v2`, `mv_outside_content_v2`, `mv_session_source_v2`, `mv_session_marked_source_v2`, `mv_session_prompt_v2`, `mv_installs_v2`, `mv_secret_flows_v2`, `mv_rule_rp001_v5`, `mv_rule_rp002_v5`, `mv_rule_rp002_msg_v5`, `mv_rule_rp003_v5`, `mv_rule_rp004_v4`). **A rule you had paused runs again.**
- A finding written before the upgrade has no ids. The page finds its call by session, tool and time, and for rp-001 shows the tool result closest to the time the content was read, marked "closest match".

### Upgrading to 0.16.2

- **A finding is an alert.** The app does not stop or pause an agent: the rules read the event stream after a tool call was reported, and nothing sends a decision back. Everything that named a response (block, ask) is removed:
  - The Threat Monitoring page has no response setting and shows no response per finding. A tier of rp-003 is switched on or off.
  - The five rule views are replaced (in 0.16.2: `mv_rule_rp001_v4`, `mv_rule_rp002_v4`, `mv_rule_rp002_msg_v4`, `mv_rule_rp003_v4`, `mv_rule_rp004_v3`) and no longer write `response` into `event_data`. **A rule you had paused runs again.** Findings stored before the upgrade keep the field.
  - The settings `response` and `install_method_response` are deleted from `agentguard_rule_config`. The text of an rp-003 `tier` row becomes `on` (a tier you switched off stays `off`).
- **Dashboards**: the "Blocked actions" panel of Agents: Threats is removed, and "Failed and blocked tool calls" of Agents: Tool Calls is now "Failed tool calls". Both read `hook_decision`, which this app's plugins always send as `observe`. A permission the user denied in the agent still shows where it did (Sessions, Session Trace, Agent Rooms): that is the user's decision, not AgentGuard's.
- The live checks (`make test-rules`, `make test-tool-extract`) also run against a hosted workspace: give its https URL as `TIMEPLUS_URL` and they use the REST API.

### Upgrading to 0.16.1

- **The findings of the replaced rules are deleted**, from `agentguard_security_events` and `agentguard_threats`: every row written as `Prompt Injection Shield`, `DLP Sentinel`, `Privilege Guard` or `Supply Chain Watch`. They were almost all false alarms and held the raw hook event instead of a finding, so the Threat Monitoring page showed them as "undefined" and the Threats dashboard kept counting them. This can not be undone: copy the rows first if you need them as a record (`SELECT * FROM table(ag.agentguard_security_events) WHERE rule_name = 'Privilege Guard'`).
- The Threat Monitoring page reads only events written under the names of the current rules.

### Upgrading to 0.16.0

- The four rule views are replaced: `mv_rule_rp001_v2`, `mv_rule_rp002_v2`, `mv_rule_rp003_v2` and `mv_rule_rp004` are dropped after `mv_rule_rp001_v3`, `mv_rule_rp002_v3`, `mv_rule_rp002_msg_v3`, `mv_rule_rp003_v3` and `mv_rule_rp004_v2` exist. **A rule you had paused runs again**; pause the new view, or switch the rule off in its settings.
- The new views read from the upgrade on: stored events get no `agentguard_tool_event` row and are not scanned again.
- `event_data` of a security event is now the rule's finding, not the raw hook event. Rule names change (`Injection Chains`, `Sensitive Data`, `Dangerous Commands`, `Supply Chain`), and rp-001 and rp-002 now also raise `info` and `warning` events.
- The settings are seeded at install and an upgrade only adds rows that are missing. A default that a later version changes is added beside the old one, which stays until you remove it.
- Needs the `task` resource type and JavaScript UDFs with array arguments (checked on Timeplus 3.5.1; not checked on 3.4).
- For developers: a running materialized view keeps the version of a JavaScript UDF it started with. After `CREATE OR REPLACE FUNCTION`, a view uses the new code only once it is recreated, so a later change to a UDF must come with new versions of the views that call it.

## Upgrading to 0.15.4

0.15.4 repairs the regular expressions of three detection rules ([#112](https://github.com/timeplus-io/apps/issues/112), [#113](https://github.com/timeplus-io/apps/issues/113)).

- **rp-001 Prompt Injection Shield did not run.** One pattern used `\uXXXX`, which the regex engine (RE2) does not have. The first prompt that reached that condition stopped the view, and it could not restart. The pattern is now written with `\x{XXXX}`.
- **Word-boundary conditions never matched.** `\b` was written with one backslash, which in a SQL string is a backspace character. This disabled 14 conditions of rp-001, 2 of rp-002 and 8 of rp-003, with no error. Every regex escape in the rules is now written with two backslashes. rp-004 had no such condition; its file changes in spelling only and its view is kept.
- `mv_rule_rp001`, `mv_rule_rp002` and `mv_rule_rp003` are dropped and `mv_rule_rp001_v2`, `mv_rule_rp002_v2` and `mv_rule_rp003_v2` created. **A rule you had paused runs again after the upgrade**; pause the `_v2` view.
- The new views read from the upgrade on. Events stored before it are not scanned again, so no old detections appear, and what the rules missed before stays missed.
- **Expect more detections.** Conditions that were silent now fire, among them broad ones: rp-001 reports any prompt that has "red" or "restricted" within 60 characters before "green" or "allowed", and "you are now a/an/the". The rules still have the wider problems recorded in [#86](https://github.com/timeplus-io/apps/issues/86) (rp-003 reports every shell call); this version does not change what a rule looks for.

## Upgrading to 0.15.0

0.15.0 adds an **AI summary** of a turn or of a whole session to the Agent Monitor ([#108](https://github.com/timeplus-io/apps/issues/108)). Only the Agent Monitor page changes: no stream or view changes.

- The two buttons show on **Timeplus app server 3.5.5 or later** with the data agent (Tabby) turned on. On an older server, or with the agent turned off, they are not shown and the page works as before. With no chat model set up for Tabby they are disabled.
- A summary sends the content of the turn or session to the model your administrator set up for Tabby. Nothing is sent until a viewer chooses it. See [AI summary](#ai-summary).

## Upgrading to 0.14.0

0.14.0 shows what the model answered in each Codex LLM call ([#106](https://github.com/timeplus-io/apps/issues/106)), as 0.13.0 did for Claude Code. Only the Agent Monitor page changes: no view is dropped or created, and nothing stored is written again.

- **Agent Monitor**: the span detail of a Codex LLM call shows the text of the response, its phase (`commentary` before a tool call, `final_answer`), the tool calls it asked for and the reasoning settings of the turn. A Codex tool call is drawn under the LLM call that asked for it: by its id for a function the model calls directly (`spawn_agent`, `wait_agent`), and by time for a shell command or a patch, which has an id of its own. A failed attempt is shown as failed, with its error.
- It needs the **Codex plugin 0.4.1** or later (`pip install -U timeplus-agentguard-codex-plugin`), on either export path. With an older plugin the detail says that the response is not reported, and tool calls stay in time order. Plugin 0.4.0 sends the response only for a session that has already ended ([AgentGuard#335](https://github.com/timeplus-io/AgentGuard/issues/335)).
- The plugin reads the response from the Codex session file. A failed attempt and a compaction request have none, and neither has a request sent when the file could not be read. Such a call says so in its detail, and no tool call is placed under it.
- A deployment that sets `AGENTGUARD_LLM_CONTENT=false` sends no text, and the detail shows its length only.
- Checked with four real sessions of Codex CLI 0.172.0 and plugin 0.4.1 on the hook-event path. See [Known limits](#known-limits) for what was not.

## Upgrading to 0.13.0

0.13.0 puts Claude Code model requests in the CIM stream ([#80](https://github.com/timeplus-io/apps/issues/80)) and shows what the model answered in each LLM call ([#96](https://github.com/timeplus-io/apps/issues/96)).

- `mv_cim_claudecode_v3` is dropped and `mv_cim_claudecode_v4` created. Each `llm_call` hook row (one per model request, Claude Code plugin 0.7.0 or later) becomes an `llm_request` row at the start of the request and an `llm_response` row at its end, as Codex has had. Sub-agent requests are included.
- The view reads from the upgrade on. Model requests stored before it are not written to the CIM stream, and events that arrive in the moment between the drop and the create are not turned into CIM rows. The `llm.*` metrics are not affected.
- **More `llm_response` rows for Claude Code.** Until now a Claude Code `llm_response` row was the reply that ends a turn. Now there is also one per model request, with an empty `assistant_message` and `raw_hook_name = 'llm_call'`. To read replies only, filter on `assistant_message != ''` or on `raw_hook_name = 'llm_output'`. The dashboards and rule rp-002 already do; Agent Rooms and the Agent Monitor are changed to.
- **The rows of a turn's model requests arrive when the turn ends**, stamped with the times of the requests. A streaming query on `agentguard_cim_event` sees them late; a query over stored rows sees them in place. A sub-agent's requests arrive when the sub-agent ends.
- **Activity mix** (Sessions and Activity) now shows model requests for Claude Code. **Events over time** (Overview) counts the new rows, so Claude Code counts are higher from the upgrade on.
- **Agent Monitor**: the span detail of an LLM call shows the text of the response, its stop reason, the tool calls it asked for, the size of thinking and the request settings. A tool call is drawn under the LLM call that asked for it. Both need the Claude Code plugin 0.9.0 or later (`npm install -g @timeplus/agentguard-claudecode-plugin@0.9.0`); with an older plugin, and for the other agents, the detail says that the response is not reported. A deployment that sets `AGENTGUARD_LLM_CONTENT=false` sends no text, and the detail shows its length only.

## Upgrading to 0.12.2

A display change in the Agent Monitor: the **Tool call** lane label looks like the other lane labels, with a chevron in front that opens and closes its tool types ([#100](https://github.com/timeplus-io/apps/issues/100)).

## Upgrading to 0.12.1

A display fix in the Agent Monitor: long field names in the span detail no longer run into their values ([#97](https://github.com/timeplus-io/apps/issues/97)).

## Upgrading to 0.12.0

Only the Agent Monitor page changes: a window from 15 minutes to 7 days, the length of the live trace, **Compact idle time** ([#92](https://github.com/timeplus-io/apps/issues/92)), counts per bucket from the server for long windows ([#93](https://github.com/timeplus-io/apps/issues/93)), and a range slider on the session trace ([#94](https://github.com/timeplus-io/apps/issues/94)). No stream or view changes.

## Upgrading to 0.11.0

Only the custom UI changes ([#90](https://github.com/timeplus-io/apps/issues/90)): the new **Agent Monitor** page, and a link to it in Agent Rooms 3D. No stream or view changes. The page needs Timeplus app server 3.5.2 or later, like Agent Rooms.

## Upgrading to 0.10.0

Only the dashboards change ([#84](https://github.com/timeplus-io/apps/issues/84)).

- Two new dashboards: **Agents: Usage by Agent** and **Agents: Latency and Errors**.
- A **Deployment** filter on every dashboard that has a Time range.
- Session Trace groups the steps of a sub-agent under a bar for the sub-agent.

## Upgrading to 0.9.0

0.9.0 turns Agents: Session Trace into a trace view. Only that dashboard changes.

- The Session ID text box is a **Session** list of the 50 most recently active sessions, and a **Turn** list, right above the steps, picks a turn of that session.
- The Turns and Steps tables are **waterfall charts**: one bar per turn on the time of the session, and one row per step of the picked turn, with the details in the tooltip.
- The session summary is two lines of text instead of a one-row table.

## Upgrading to 0.8.1

0.8.1 fixes the charts with more than one series per bar. In 0.7.0 and 0.8.0 the stacked charts drew one series for each bar and dropped the others, so a bar showed, for example, only the replies of a period and not its tool calls and prompts. Affected: Events over time (Overview); Active sessions over time, Activity mix, Sessions by project, Waiting on a person (Sessions and Activity); Tokens by model, Tokens by type (Token Usage); Tool calls over time, Top tools, Failed and blocked tool calls (Tool Calls); Detections over time by rule (Threats). The numbers and tables on the same dashboards were right. Only the dashboards change in this version.

## Upgrading to 0.8.0

0.8.0 records failed tool calls ([#75](https://github.com/timeplus-io/apps/issues/75)), puts permission requests and notifications in the CIM stream ([#76](https://github.com/timeplus-io/apps/issues/76)), and reads the per-request token rows of the Claude Code plugin 0.7.1.

- `mv_cim_claudecode_v2` is dropped and `mv_cim_claudecode_v3` created. A `tool_call_failure` hook row becomes a `tool_complete` row with `tool_success = false` and the error as `tool_result`; before, a failed call had no `tool_complete` row. `permission_request`, `permission_denied` and `notification` hook rows become CIM rows with that `event_type`.
- `mv_cim_codex` is dropped and `mv_cim_codex_v2` created. `tool_success` is false for an MCP response with `isError: true`, and `permission_request` becomes a CIM row.
- `mv_cim_metrics_claudecode_llm` is new: `llm.*` metrics from the plugin's `llm_call` rows, including the ones already stored.
- The new CIM views read from the upgrade on. Events that arrive in the moment between a drop and its create are not turned into CIM rows.
- **New `event_type` values** in `agentguard_cim_event`: `permission_request`, `permission_denied`, `notification`. A query that counts all rows of a session now counts these too. The four rules and Agent Rooms name the event types they read and are not affected.
- `tool.call` now counts failed Claude Code calls, and `tool.success` is 0 for them.

## Upgrading to 0.7.0

- The single dashboard, AgentGuard Overview, is replaced by the six above. Their names start with "Agents:".
- `mv_cim_claudecode` is dropped and `mv_cim_claudecode_v2` created in its place: the same view, with `tool_duration_ms` read from the tool call's `duration_ms`. It reads from the upgrade on; Claude Code events that arrive in the moment between the drop and the create are not turned into CIM rows.

## Agent Monitor

**0.20.9: the page opens quiet** ([#157](https://github.com/timeplus-io/apps/issues/157)). Nothing is selected for you: the activity map is hidden, the live trace shows after you select a session, the turn waterfall after you select a turn, and the span detail after you select a span. Selecting what is selected closes its panel again. Only this page changes; no stream or view does.

**0.20.12: the live trace opens under its lane** ([#169](https://github.com/timeplus-io/apps/issues/169)). The live trace of the selected session was a card below the whole Fleet timeline, so with a long list the lane and its trace were a scroll apart. It now opens directly under the lane of the selected session. Selecting another session closes it and opens that session's trace under its own lane, and the lane you clicked stays where the pointer is; selecting the same session again closes it. Selecting a bubble of the activity map brings the lane and its trace on screen. The timeline still starts with the 12 most recently active sessions; when the window has more, a line under the lanes says how many are shown, **Show 12 more** adds lanes and **Show the first 12** goes back.

**0.20.11: texts are cut and counted in characters (#161).** The detail of a tool call cut `tool_input` and `tool_result` at 6,000 bytes and compared a count of bytes with the characters on screen. A text with any character outside ASCII that was shown whole ended with "… N more characters"; a cut could end on a broken character; and a text that really was cut said nothing, or a wrong number, because the count was taken from the text after the cut. The query now cuts with `substring_utf8`, counts the stored text with `length_utf8`, and the page counts characters the same way (an emoji is one). The same cut by characters applies to the other texts the page reads (prompts, replies, the response text of an LLM call, the statements of a brief for Tabby), and a prompt cut for the AI summary no longer ends on half an emoji. Agent Rooms and Threat Monitoring cut their texts by characters too; the sizes Agent Rooms estimates tokens from are those of the whole prompt and reply, not of the cut text; and Threat Monitoring finds the raw event of a row whose `raw_event_data` is longer than 60,000 bytes, which it reported as not found.

**0.20.10: less text on the page.** The sentences that explained each panel are removed: the lines under the Activity map, Fleet timeline and Whole session titles, the notes under the map and beside Calls by kind, the hint above the live trace lanes, the instructions under a turn's title (the user's prompt stays), the line under the span detail that named the streams (a reason why an LLM call has no response stays), and the line under the Tabby button. The page title is now "Live agent monitor" alone. Legends, axis labels, tooltips and the texts that say what is sent to a model are unchanged.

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

*From 0.19.0 this is what the two buttons do where the console cannot open Tabby: Timeplus Web older than 3.5.8, or the page in a tab of its own. Where it can, see [Ask Tabby](#ask-tabby); the two are not offered side by side.*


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
| App | 0.5.0 or later | 0.6.0 or later |
| What the model answered in each model request | plugin 0.4.1 or later; span attributes `agentguard.response.*`, `agentguard.request.*` | plugin 0.4.1 or later; `response` and `request` in `event_data` |
| What is sent | one OTLP span per Codex hook, service name `codex` | one `agentguard_hook_events` row per Codex hook, `agent_type = 'codex'`, the hook payload in `event_data` |
| Port on the Timeplus host | `otel_port` (4318) | 3218 (timeplusd ingest, the plugin's default) or 8000 (Timeplus REST API, `AGENTGUARD_INGEST_API=rest`) |
| Lands in | `otel_traces` | `agentguard_hook_events` |

The views that serve each path:

| Into | OTel path | Hook-event path |
|---|---|---|
| `agentguard_cim_event` | `mv_cim_openinference` (model requests, tool calls, session), `mv_cim_openinference_hooks` (prompt, reply, session and sub-agent start) | `mv_cim_codex_v2` |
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

`mv_cim_metrics_codex_tools` is new in 0.6.0 and reads `agentguard_cim_event`, so from 0.6.0 Codex tool calls are counted on the OTel path too, including the ones already stored when the app is upgraded.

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
- **Sub-agent stop** is only in `agentguard_hook_events`; the CIM views drop it. Tool failures and permission denials are CIM rows from 0.8.0 (see [docs/cim-events.md](docs/cim-events.md)).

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
