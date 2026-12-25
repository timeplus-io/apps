# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## What This Repo Is

A collection of **Timeplus apps** (`.tpapp` packages). Each app is a zip archive bundling a streaming data pipeline — DDL SQL files, dashboard JSON, and optionally custom web pages — installable into a Timeplus instance via REST API.

There is also a `skill/` directory containing a Claude Code skill (`SKILL.md`) for creating Timeplus apps.

## Repository Layout

```
apps/
├── apps/
│   └── market-data/       # each app lives here; add new apps as siblings
│       ├── Makefile
│       ├── manifest.yaml
│       ├── ddl/
│       └── dashboards/
├── skill/                 # Claude Code skill for creating Timeplus apps (assets/tp-context.js: custom UI helper; assets/tp-brief.js: hand-off to Tabby)
├── scripts/               # check_tpapp.py — package check (custom UIs, engine features: features / requires)
├── Makefile               # root delegate — use APP=<name> to target an app
└── CLAUDE.md
```

## Commands

```bash
# Build a .tpapp package (default: market-data)
make build

# Build and install (requires Timeplus running at localhost:8000)
make install

# Target a different app
make build APP=my-other-app

# Override Timeplus endpoint
make install APP=market-data NEUTRON_URL=http://my-host:8000 TENANT=my-tenant

# Build/install from within the app directory directly
cd apps/market-data && make build

# Install manually
curl -X POST http://localhost:8000/default/api/v1beta2/apps/install \
  -F "file=@apps/market-data/market-data.tpapp"

# Check Python package install status after SYSTEM INSTALL
# (run inside Timeplus SQL console)
SELECT * FROM system.python_packages WHERE name = 'websocket-client'
```

## App Package Structure

Each app directory follows this layout:

```
apps/my-app/
├── Makefile               # builds my-app.tpapp in the same directory
├── manifest.yaml          # package metadata, resource list, config schema
├── ddl/
│   ├── 001_*.sql          # executed in filename sort order
│   └── ...
├── dashboards/
│   └── main.json          # array of panel objects
└── web/<ui-name>/         # optional custom UI bundle (see "Custom App UI")
```

The built `.tpapp` file is output to the app's own directory (`apps/my-app/my-app.tpapp`).

## manifest.yaml

- `package_format_version: 1` — required, always 1
- `id` — reverse-domain style, e.g. `io.timeplus.market-data`
- `db_name` — database created for all resources; pattern `^[a-z][a-z0-9_]{0,31}$`
- `resources` — list of DDL files with `file`, `type`, and `name`; executed in listed order
- `config` — optional user-supplied parameters with `key`, `type`, `required`, `default`
- `uis` — optional custom web pages with `name`, `title`, `dir`, `entry`, `icon` (see "Custom App UI")
- `features` — optional engine features the app needs; known values `python` and `mutable_stream` (case-insensitive). **Declare a feature when the DDL needs it**: `python` for `LANGUAGE PYTHON` or `python_table(` (or `python_packages`), `mutable_stream` for `CREATE [OR REPLACE] MUTABLE STREAM`. The app server (timeplus-io/neutron#2420, PR #2436) merges `features`, `requires`, `python_packages` and a scan of the rendered DDL, checks each feature against its engine (Python: the python_status probe; mutable streams: the engine edition, today enterprise only), reports `features`, `missing_features` and `supported` in its catalog, and refuses install and upgrade up front with 409 (`app "<id>" needs features this server does not have: …`). A manifest names the feature, never the edition. `scripts/check_tpapp.py` and `registry/build.py` fail a package whose DDL needs an undeclared feature and accept only the known values; `registry/build.py` copies `features` and `requires` into `index.json`.
- `requires` — the legacy field; its one value is `python`. **A Python app declares both `features: [python]` and `requires: [python]`**: app servers 3.5.11 to 3.5.15 read only `requires` and `python_packages`, and the package check asks for both. **Never put `mutable_stream` (or anything but `python`) in `requires`**: those servers refuse an unknown `requires` value, even on enterprise, and the registry is shared by every app server.

Resource types: `stream`, `external_stream`, `mutable_stream`, `materialized_view`, `view`, `external_table`, `udf`, `task`, `system`.

## DDL Template Variables

DDL files use Go `text/template` with `{{ }}` delimiters:

| Expression | Value |
|---|---|
| `{{ .DB }}` | resolved `db_name` |
| `{{ .Config.key_name }}` | config value (always use dot notation — never use `index` syntax) |

Dashboard JSON uses `[[ ]]` delimiters (to avoid collision with frontend filter variables like `{{filter_product}}`).

## Dashboard Authoring Rules

Dashboard mistakes do not fail at install; the panel renders wrongly. Full reference: `skill/references/dashboard-spec.md`.

- **A bar or column chart with a series (`color`) must update by a key unique per row** (`updateMode: "key"`, `updateKey` a column made of x and series). Otherwise each bar shows one series.
- **A table shows the last `rowCount` rows (default 5)** and opens at its last row. Set `rowCount`; keep a ranking short enough to fit, order a list oldest first.
- **The controls fill the 12 columns of row 0**, and every control has a `defaultValue`.
- **Check by rendering.** Run every query with real filter values, then open each panel and compare it with its query result.

## DDL Authoring Rules

- **One SQL statement per file** — multi-statements fail at install time.
- **`IF NOT EXISTS` on every `CREATE`** — makes installs idempotent and safe on re-install.
- **`SYSTEM INSTALL PYTHON PACKAGE`** — omit the trailing semicolon; one package per file; installation is async, so dependent external streams may fail if created immediately after.
- **Numeric filename prefix** — controls execution order; dependencies must appear earlier in the sequence.
- **AgentGuard is exempt from the upgrade rules below until its official release** (#202): every version is a clean install (uninstall, then install), with no upgrade-only file, no `_vN` name and no `type: system` file but its seeds and `ddl/001_clean_install_only.sql`, which refuses an upgrade before anything changes (`SELECT throw_if(count() > 0, '…') FROM system.tables WHERE database = '{{ .DB }}'`). The rules hold for every other app, and for AgentGuard once it is released.
- **An upgrade never changes or removes an installed view.** It re-runs each file with `IF NOT EXISTS` and keeps what is there, also for a view taken out of the manifest. To change one, add it under a new name (`_v2`), remove the old file, and drop the old view with a `type: system` resource (`DROP VIEW IF EXISTS`). See `skill/SKILL.md` → "Changing a view on an installed app".
- **A stream column can be added on upgrade, never removed.** Add with a `type: system` resource (`ALTER STREAM … ADD COLUMN IF NOT EXISTS`) and in the `CREATE STREAM` file. `ALTER STREAM … DROP COLUMN` is refused and fails the upgrade; keep an unused column and say so in the file.
- **A SELECT alias named like a column replaces it in `WHERE`.** `'codex' AS agent_type … WHERE agent_type = 'codex'` passes every row. Select the column itself or alias it differently. The same holds in the SELECT list: `substring_utf8(x, 1, 6000) AS x, length_utf8(x)` counts the cut text; alias the stream (`AS e`) and write `length_utf8(e.x)` (agentguard: `detailSQL` in `web/agent-monitor/src/queries.js`, #161).
- **Double every backslash of a regex in a SQL string, and use RE2 syntax.** `'\b'` is a backspace, so `match(x, '\bword\b')` never matches and nothing reports it; write `'\\bword\\b'`. RE2 has no `\uXXXX` (write `\\x{200b}`), no backreference and no lookaround; a pattern it rejects installs, then stops its materialized view on the first row that reaches it. Run each pattern once as `SELECT match('', '…')`. agentguard: `make test`.
- **`.` in a regex also matches a line break.** `extract(x, '(?m)^owner=(.+)$')` returns everything to the end of the text; write `([^\\n]+)`.
- **`e.*` beside a joined stream that has a column of the same name fails at install** (`Missing columns: 'tool_name'`). Write `e.* EXCEPT (tool_name), e.tool_name AS tool_name` (agentguard 0.26.2: `ddl/365_mv_tool_event.sql`).
- **A JavaScript UDF body must not hold `${` followed by anything but a name** (`${}` in a regex character class): `CREATE FUNCTION` fails with `Circular reference: Too many property references`. Write `[$}{]`; `udf/build.mjs` of agentguard refuses it.
- **A pattern that is data is matched in a JavaScript UDF, so it is a JavaScript regex, not RE2**: lookahead works, `(?i)` is taken off as the `i` flag, and a bad one is skipped without a word. Check it where it is entered, with the same `new RegExp` (agentguard: `valueError` in `web/threat-monitor/src/fw/model.js`).
- **A running materialized view keeps the JavaScript UDF it started with.** `CREATE OR REPLACE FUNCTION` changes what a new query gets; a view that is already running calls the old code until it is recreated. A UDF change therefore ships with new versions of the views that call it (agentguard: `udf/*.js`, `make udf`).
- **`NOT IN (SELECT …)` over `system.tables` is refused at install** (`Not-ready Set … 'not_in'`). Read the subquery as one array: `NOT has((SELECT group_array(key) FROM table(t)), name)`.
- **`substring()` and `length()` of a string count bytes.** A cut can land inside a character, and the count does not match the characters a page shows. For text shown to people use `substring_utf8` and `length_utf8` (#161).
- **A column of `array(tuple(a …, b …))` with named elements is stored as parallel arrays `col.a`, `col.b`.** A materialized view that writes `col` whole has it dropped with only a log warning (`Column 'col' in select output is not found in target table, will be skipped`); write each part as `` array_map(t -> t.1, x) AS `col.a` `` (agentguard 0.26.2: `ddl/365_mv_tool_event.sql`, #198). Read it back as `ARRAY JOIN col AS a` and `a.a`.
- **`DELETE FROM` a stream clears its stored rows, not its log.** A view created afterwards with `seek_to = 'earliest'` reads the deleted rows again. When an upgrade deletes old rows and then creates a view that reads from the earliest, give the view a `WHERE` that leaves the old rows out.
- **An `INSERT … SELECT` that reads rows an earlier file of the same install has just written may read none.** The install runs the next file at once, and the insert is not readable yet. Write the rows out again from their source rather than reading them back (agentguard: `rules/build.mjs` writes every seed from its source).
- **A row deleted from a mutable stream stays in the join of a running view.** Switch a settings row off (`enabled = false`) instead; a test that adds a row switches it off before it deletes it (agentguard: `tests/patterns/replay.mjs`).
- **A range join (`date_diff_within`) drops a row that reaches the stream late.** On 3.5.1-rc.4 a row 5 minutes late was joined, 8 minutes late was not, while two live rows 9 minutes apart joined. Backfilled history is not joined; a live check writes its rows within the last few minutes (agentguard: `ddl/401_mv_pattern_step.sql`).
- **A range join keeps its range of each side in memory, every column, and stops at 500 MB** (`SET_SIZE_LIMIT_EXCEEDED` in the server log, retried forever, nothing at the client). Join subqueries that keep only the rows that can pair and the columns used, **and select `_tp_time` on each side**: without it the range join runs and matches nothing (agentguard: `ddl/401_mv_pattern_step.sql`, `tests/findings/week.mjs` checks the matcher kept up).
- **There is no `map(k, v, …)` function**: write `map_from_arrays([keys], [values])` (agentguard: `ddl/375_mv_action.sql`).
- **Reserved column names** — `window_start` and `window_end` are generated by `tumble`/`hop`; don't use them as stream column names; alias them in the MV SELECT instead.

## Custom App UI

An app can ship static web bundles that Timeplus serves on the console's origin (`/{workspace}/apps/{app_id}/ui/{name}/`) and lists under **Custom UI** on the app's page. Supported from Timeplus app server (neutron) 3.5.2 ([release](https://github.com/timeplus-io/neutron/releases/tag/v3.5.2)); an older server ignores `uis:` and installs the app without its pages. Full reference: `skill/references/custom-ui.md`. Working examples: `apps/agentguard/web/agent-rooms/`, `apps/agentguard/web/agent-monitor/` (a second page of the same app, which imports the first one's query client, context helper and fonts by relative path) and `apps/agentguard/web/threat-monitor/` (a page that also writes: the decision on a finding, and the rules themselves, saved as rows of mutable streams through the same query endpoint).

- **Manifest**: top-level `uis:` list, parallel to `dashboards:`. It is not a resource type.
- **Build**: the app's Makefile zips every `uis[].dir` (`scripts/check_tpapp.py --ui-dirs manifest.yaml`) and then runs `scripts/check_tpapp.py <app>.tpapp`, which applies the server's install rules (entry file exists; 8 MiB per file; 32 MiB and 2,000 files per UI; file names limited to `A-Z a-z 0-9 . _ - /`; no symlinks). Copy `apps/agentguard/Makefile` for a new app with a UI.
- **Bundle directory holds only what is served.** Tests, `package.json` and docs go outside it (`apps/agentguard/tests/`).
- **Page contract**: the console appends `workspace`, `app_id`, `db`, `theme` and `locale` to the entry URL, and posts a `timeplus:context` message to the frame when the theme or language changes (`locale` and the message from Timeplus Web 3.5.4, app server 3.5.3; both optional for the page; the message also carries `capabilities` from Timeplus Web 3.5.8). `skill/assets/tp-context.js` is the helper a bundle vendors for this; after editing it, run `make -C apps/agentguard vendor-context`. The page queries `POST /{workspace}/api/v1beta2/queries` with the viewer's session — no `Authorization` header, no connection form.
- **Vendor every dependency.** The served content security policy blocks other hosts, inline scripts, inline event handlers and `eval`.
- Bundle files are served verbatim; there is no template rendering in them.
- **One answer from the workspace's model**: `POST /{workspace}/api/v1beta2/agent/complete` (app server 3.5.5), a stateless model call with no tools, streamed as `token` / `done` / `error` events. Hide the feature when `GET …/agent/status` or an empty POST to the endpoint answers 404. Send nothing before the viewer asks; treat what is sent and what comes back as untrusted. See `skill/references/custom-ui.md` → "Asking the workspace's model"; example: `apps/agentguard/web/agent-monitor/src/tabby.js`.
- **AI features of a page go to Tabby** (Timeplus Web and app server 3.5.8): the page writes a brief (request, scope, where the data is, ready bounded statements; no recorded content) and the console opens its Tabby panel over the page with a new conversation limited to queries. Guide: `skill/references/tabby-handoff.md`; helper to vendor: `skill/assets/tp-brief.js` (tests: `apps/agentguard/tests/skill/`); message contract: `skill/references/custom-ui.md` → "Handing over to Tabby". Example: `apps/agentguard/web/agent-monitor/src/brief.js`, `handoff.js`, `ask.js`; `make -C apps/agentguard test-brief` runs the brief's statements against a workspace.
- **The data lineage of a part of the app, in a page** (Timeplus Web 3.5.9, capability `lineage-embed`): the page frames the console's route `/{workspace}/console/embed/datalineage?db=&nodes=&theme=` with the resources it worked out from `GET …/topology?db=`, and keeps a list as the fallback. Functions (Timeplus Web 3.5.10): read the topology with `&extraResources=udf`, take a function by its edge to a resource of the set, and write its id as `` `name` `` with no database. Contract: `skill/references/custom-ui.md` → "Showing a data lineage". Example: `apps/agentguard/web/threat-monitor/src/lineage.js`.
- **The query endpoint gives an `array(array(uint8))` back as base64 strings.** Return a row that is read by code as one text, `to_json_string((a, b, …))` (agentguard: `web/threat-monitor/src/fw/trial.js`).
- **To try a materialized view on made-up rows**, read its `create_table_query` from `system.tables` and run its SELECT with the source stream replaced by a subquery and every other stream by `table(…)`; take off `EMIT`, `tumble` and `date_diff_within` (agentguard: "Try a command", `web/threat-monitor/src/fw/trial.js`; over recorded rows of the last 7 days: `past.js` beside it).
- **A statement sent to the query endpoint may be 256 KB at most** (`max_query_size`; a longer one fails with a syntax error). Rows a page passes along as text stay well below it. A subquery used in several places of a statement is run in each: read it once and write its rows in each place. Not as a long text named with `WITH` in front: the engine copies it into every nested SELECT, and a statement of 65 KB took all the memory of the server while it was still being planned, where `max_execution_time` does not hold. Text inside a subquery that is named with `WITH` is fine up to 100 KB, as each step then reads it once. Give such a statement `max_memory_usage` (agentguard: `matches` in `web/threat-monitor/src/fw/past.js`).
- **At most three or four streaming queries open per page.** Each holds one of the browser's six connections to the host; with all six taken, the next request hangs without an error. Read history with a bounded `table()` query, then stream from the last timestamp.

```bash
python3 -m unittest discover -s scripts -p 'test_*.py'   # tests for the package check
python3 -m unittest discover -s registry -p 'test_*.py'  # tests for the registry index build
make -C apps/agentguard test                             # unit tests: the two custom UI pages, dashboards, session simulator
make -C apps/agentguard test-layout                      # browser: the Threat Monitoring page at four widths, served by a stub (npm install once)
make -C apps/agentguard test-monitor-ui                  # browser: what the Agent Monitor shows before and after a selection, served by a stub
make -C apps/agentguard udf seeds                        # write the ddl of the JavaScript UDFs (udf/*.js) and of the rule settings (rules/*.mjs)
make -C apps/agentguard test-tool-extract                # live: tool parameters, replayed once per agent format
make -C apps/agentguard test-actions                     # live: the actions and facts of the rule framework (#217), per agent format
make -C apps/agentguard test-patterns                    # live: the pattern language and the matcher of the rule framework (#217)
make -C apps/agentguard test-findings                    # live: every pattern of the four rules, fitting and not (#217)
make -C apps/agentguard test-rules                       # live: the app's own rule cases in every agent format (#217)
make -C apps/agentguard test-trial                       # live: "Try a command", the last 7 days and the SQL tab of a pattern give what the running views give (#217, #224)
make -C apps/agentguard simulate SIM="--preset demo"     # simulated Claude Code and Codex sessions (apps/agentguard/tests/simulator/README.md)
```

## Architecture: market-data App

The `market-data` app is a real-time crypto pipeline from the Coinbase WebSocket feed:

```
SYSTEM INSTALL python packages (json5, websocket-client)
  └── coinbase_websocket_read_connector  (external stream, Python streaming function)
        └── mv_coinbase_tickers_extracted  (MV that parses JSON → coinbase_tickers)
              ├── coinbase_tickers  (raw ticker stream, 24h TTL)
              │     ├── v_coinbase_btc_ohlc_1m → v_coinbase_btc_1m_ret → v_coinbase_btc_1m_rsi
              │     ├── coinbase_ohlc_1m_vkv (mutable stream, PK: time+symbol)
              │     │     └── mv_ohlc_by_symbol (MV populating the mutable stream)
              │     └── coinbase_1s (1-second OHLC stream)
              │           └── mv_coinbase_1s (MV populating coinbase_1s)
              │                 └── v_alpha_* (10 individual alpha signal views)
              │                       └── v_alpha_composite (combines 4 signals)
```

Alpha signals (all views over `coinbase_1s`, partitioned by `product_id`): momentum, mean reversion, spread pressure, MA crossover, price acceleration, Bollinger position, VWAP deviation, trade flow, spread regime, volume spike, and composite.

## Common Install Errors

| Error message | Cause | Fix |
|---|---|---|
| `Multi-statements are not allowed` | Multiple SQL statements in one file | One statement per file |
| `Column window_start is reserved` | Using `window_start` as a stream column | Rename to `time`; alias in MV |
| `No module named 'X'` | Python package not yet installed | Wait for `status = 'installed'` in `system.python_packages` |
| `provision <name>: ...` | DDL failed for named resource | The prefix identifies which file failed |
| `app "<id>" needs features this server does not have: Python (…): …` (409; `needs Python UDF support (…) but this engine build has none` on app servers 3.5.11 to 3.5.15) | The engine build has no Python UDFs (e.g. linux/arm64 Proton image) | Install on an engine with Python (on Apple silicon, the linux/amd64 image under Rosetta), or replace the Python UDF with a JavaScript one |
| `app "<id>" needs features this server does not have: Mutable stream (…): …` (409) | The engine has no mutable streams (today open-source Proton) | Install on Timeplus Enterprise, or keep the state in a plain stream or a view and drop `mutable_stream` |
| `… not known to this server; upgrade it` (409) | `features` lists a feature this app server does not know | Upgrade the app server |
| `<name> needs Python UDF support (LANGUAGE PYTHON or python_table); add …` (package check) | A DDL file has `LANGUAGE PYTHON` or `python_table(` (or the manifest has `python_packages`) and the manifest lacks `features: [python]` or `requires: [python]` | Add the ones the message names to `manifest.yaml` |
| `<name> needs mutable streams (CREATE MUTABLE STREAM); add …` (package check) | A DDL file has `CREATE MUTABLE STREAM` and the manifest lacks `features: [mutable_stream]` | Add `features: [mutable_stream]` to `manifest.yaml` |
| `ui "<name>": entry file "index.html" not found in <dir>` | UI directory missing from the zip, or wrong `entry` | Zip every `uis[].dir`; run `scripts/check_tpapp.py` on the package |
| `ui "<name>": file "…" has characters outside …` | Space or non-ASCII character in a bundle file name | Rename the file |
