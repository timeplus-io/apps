---
name: creating-timeplus-apps
description: Use when creating, packaging, or installing a Timeplus app (.tpapp) — converting existing SQL resources and dashboards into an installable app package, writing manifests, applying template variables, shipping a custom web UI with an app, adding an AI feature to an app page (summarize, explain, investigate) by handing the task to Tabby, or debugging install failures
---

# Creating Timeplus Apps

## Overview

A Timeplus app (`.tpapp`) is a zip archive that bundles a streaming data pipeline — DDL resources (streams, views, materialized views) plus dashboards, and optionally custom web pages — into a single installable unit. The installer provisions everything in order and rolls back on failure.

## Directory Structure

```
my-app/
├── manifest.yaml          # required
├── ddl/
│   ├── 001_first.sql      # executed in filename order
│   ├── 002_second.sql
│   └── ...
├── dashboards/
│   └── main.json          # array of panel objects
└── web/                   # optional — custom UIs, one directory per page
    └── live/
        └── index.html
```

Package it:
```bash
cd my-app && zip -r ../my-app.tpapp manifest.yaml ddl/ dashboards/
```

An app with custom UIs must also zip each UI directory and should run the package check — see [Custom UI](#custom-ui).

Install via API:
```bash
curl -X POST http://localhost:8000/default/api/v1beta2/apps/install \
  -F "file=@my-app.tpapp"
```

Override `config:` values at install time with `config[<key>]=<value>` form fields (multipart) — the neutron handler parses any form field matching `config[*]` into the rendered config map:

```bash
curl -X POST http://localhost:8000/default/api/v1beta2/apps/install \
  -F "file=@my-app.tpapp" \
  -F "config[strategy]=sign" \
  -F "config[num_stocks]=5"
```

For JSON-body installs (URL fetch), use `{"url": "...", "config": {"strategy": "sign"}}`.

## manifest.yaml

```yaml
package_format_version: 1          # must be 1
id: io.example.my-app              # reverse-domain, unique
name: My App
version: 1.0.0
author: Acme
description: What this app does.
icon: "data:image/png;base64,..."  # optional — base64 data URI; frontend shows default when absent
categories:                        # optional — free-form tags for discovery/filtering
  - security
  - observability
db_name: my_app                    # ^[a-z][a-z0-9_]{0,31}$, used as-is

config:                            # optional — user-supplied parameters
  - key: websocket_url
    type: string
    required: true
    description: WebSocket feed URL
  - key: api_key
    type: string
    required: true
    secret: true                   # mask value in UI; stored as IsSecret
    description: API key
  - key: timeout
    type: integer
    required: false
    default: "30"
    description: Connection timeout in seconds
  - key: tls_enabled
    type: bool
    required: false
    default: "false"
    description: Enable TLS
  - key: topics
    type: list
    required: true
    description: Kafka topics (JSON array of strings, e.g. '["a","b"]')
  - key: broker_type
    type: choice
    required: true
    description: Message broker
    options:
      - kafka
      - pulsar
      - redpanda
  - key: features
    type: multi_choice
    required: false
    default: '["metrics"]'
    description: Features to enable
    options:
      - metrics
      - tracing
      - alerting

requires:                          # optional — engine capabilities the app needs; known value: python
  - python                         # required when a DDL file has LANGUAGE PYTHON or python_table(

editions:                          # optional — Timeplus editions the app is offered on: enterprise, oss
  - enterprise                     # required when a DDL file has CREATE MUTABLE STREAM; absent = every edition

python_packages:                   # optional — installed before any DDL runs (implies requires: python)
  - json5>=0.9.6
  - websocket-client>=1.4.0

resources:                         # executed in listed order
  - file: ddl/001_source.sql
    type: external_stream
    name: raw_feed
  - file: ddl/002_events.sql
    type: stream
    name: events
  - file: ddl/003_mv.sql
    type: materialized_view
    name: mv_events

dashboards:
  - file: dashboards/main.json
    name: My Dashboard
    description: Real-time view

uis:                               # optional — custom web pages, see "Custom UI"
  - name: live
    title: Live View
    dir: web/live
```

### Resource types

| type | DDL verb | idempotent form | rolled back with |
|---|---|---|---|
| `stream` | `CREATE STREAM` | `CREATE STREAM IF NOT EXISTS` | `DROP STREAM` |
| `external_stream` | `CREATE EXTERNAL STREAM` | `CREATE EXTERNAL STREAM IF NOT EXISTS` | `DROP STREAM` |
| `mutable_stream` | `CREATE MUTABLE STREAM` | `CREATE MUTABLE STREAM IF NOT EXISTS` | `DROP STREAM` |
| `materialized_view` | `CREATE MATERIALIZED VIEW` | `CREATE MATERIALIZED VIEW IF NOT EXISTS` | `DROP VIEW` |
| `view` | `CREATE VIEW` | `CREATE VIEW IF NOT EXISTS` | `DROP VIEW` |
| `external_table` | `CREATE TABLE` | `CREATE TABLE IF NOT EXISTS` | `DROP TABLE` |
| `udf` | `CREATE FUNCTION` | `CREATE OR REPLACE FUNCTION` (see below) | `DROP FUNCTION` |
| `task` | `CREATE TASK` | `CREATE TASK IF NOT EXISTS` | `DROP TASK` |
| `alert` | `CREATE ALERT` | `CREATE ALERT IF NOT EXISTS` | `DROP ALERT` |
| `input` | `CREATE INPUT` | `CREATE INPUT IF NOT EXISTS` | `DROP INPUT` |
| `dictionary` | `CREATE DICTIONARY` | `CREATE DICTIONARY IF NOT EXISTS` | `DROP DICTIONARY` |
| `format_schema` | `CREATE FORMAT SCHEMA` | `CREATE FORMAT SCHEMA IF NOT EXISTS` | `DROP FORMAT SCHEMA` |
| `named_collection` | `CREATE NAMED COLLECTION` | `CREATE NAMED COLLECTION IF NOT EXISTS` | `DROP NAMED COLLECTION` |
| `system` | any single statement (`INSERT`, `DROP VIEW IF EXISTS`, `GRANT`, `SYSTEM …`) | write it so a re-run is harmless: it runs again on every upgrade | — (the statement is not undone) |

## DDL Template Variables

DDL files are rendered with Go `text/template` using `{{ }}` delimiters.

| Expression | Expands to |
|---|---|
| `{{ .DB }}` | The resolved database name (value of `db_name`) |
| `{{ .Config.key_name }}` | Value of config key (after defaults applied) |

**Always use dot notation for config values** — `{{ .Config.my_key }}`, never `{{ index .Config "my_key" }}`.

```sql
-- ddl/002_events.sql
CREATE STREAM IF NOT EXISTS {{ .DB }}.events (
  id       string,
  payload  string
)
TTL to_datetime(_tp_time) + INTERVAL 24 HOUR;
```

```sql
-- ddl/001_source.sql
CREATE EXTERNAL STREAM IF NOT EXISTS {{ .DB }}.raw_feed (msg string)
SETTINGS url='{{ .Config.websocket_url }}', type='websocket';
```

## Idempotency: every `CREATE` must be re-runnable

App upgrades re-run every DDL file against the existing database — the installer does **not** drop resources first. A `CREATE` that fails on the second run breaks upgrade. Every DDL file in `apps/*/ddl/` must use one of the following forms:

| Resource | Required form | Why |
|---|---|---|
| Everything except `udf` | `CREATE … IF NOT EXISTS <name>` | Re-running is a no-op. Existing rows, downstream consumers, and the resource UUID are preserved — critical for `view` and `materialized_view`, which are referenced by name from other resources and from dashboards. |
| `udf` | `CREATE OR REPLACE FUNCTION <name>` | UDFs are global (no database qualifier — see [udf](#udf)) and their body is typically what changes in an upgrade. `OR REPLACE` hot-swaps the implementation; `IF NOT EXISTS` would silently keep the old code on upgrade. |

**Do not use `CREATE OR REPLACE VIEW`.** A view is a dependency for downstream MVs, queries, and dashboards. `OR REPLACE` would drop and recreate it, breaking anything referencing the view during the brief recreation window and on schema changes. Use `CREATE VIEW IF NOT EXISTS` — if the view definition needs to change, bump the app version and treat it as a migration (drop + recreate explicitly, or version the view name).

### Changing a view on an installed app

Editing a view's file changes nothing on an installed app: the upgrade re-runs it with `IF NOT EXISTS` and skips it, so the old definition keeps running. Taking the file out of the manifest does not help either: **an upgrade never removes a resource that is no longer listed**, so the old view stays and keeps writing.

To change a view (or materialized view), replace it:

1. Add the new definition under a **new name** (`mv_orders_v2`), in a new file.
2. Take the old file out of the repo and the manifest.
3. Add a `type: system` resource that drops the old view, listed just **after** the new one. `IF EXISTS` makes it a no-op on a fresh install and on later upgrades. (An upgrade that fails rolls back only what it created. A drop listed before the new view has already run by then, and the app is left with neither view. Listed after, the two views run side by side for a moment during the upgrade.)

```sql
-- ddl/041_drop_mv_orders.sql
DROP VIEW IF EXISTS {{ .DB }}.mv_orders
```
```yaml
  - file: ddl/041_drop_mv_orders.sql
    type: system
    name: drop_mv_orders
  - file: ddl/042_mv_orders_v2.sql
    type: materialized_view
    name: mv_orders_v2
```

Things to decide for a materialized view:

- **Do not let the replacement read from the earliest row** (`WHERE _tp_time > earliest_ts()`, `seek_to = 'earliest'`) when it writes to the same target as the old one: it would write every stored row a second time. A new view that reads from now on leaves the old rows as they are. Use the backfill only for a view that is new, not a replacement.
- Rows the old view wrote wrongly stay in the target stream. Say so in the upgrade notes.
- Events that arrive between the drop and the create are not processed by either view.
- Keep the earlier drop resources in the manifest, so an install that skips a version still gets rid of its old views.
- Update whatever names the view: other DDL comments, the README, tests.

Working example: `apps/agentguard` up to 0.23.0, in the git history (`ddl/057`–`070`, and "Upgrading to 0.6.1" in its README). From 0.24.0 AgentGuard is installed clean until its official release (#202) and has no upgrade files.

**Forms that do NOT accept `IF NOT EXISTS`:**

- `SYSTEM INSTALL PYTHON PACKAGE` — parser rejects `IF NOT EXISTS`. Don't put this in DDL; declare packages in `manifest.yaml` under `python_packages` (see [Python packages](#python-packages-not-available-at-ddl-time)).
- `CREATE FUNCTION IF NOT EXISTS db.fn` and `CREATE FORMAT SCHEMA IF NOT EXISTS db.fs` — both reject the `db.` prefix. UDFs and format schemas live in a global namespace; never qualify them with `{{ .DB }}.`.

### Changing the columns of an installed stream

The same holds for a stream: the upgrade skips its `CREATE STREAM IF NOT EXISTS`, so an edit to the column list reaches fresh installs only.

- **Add a column** with a `type: system` resource: `ALTER STREAM {{ .DB }}.orders ADD COLUMN IF NOT EXISTS region string`. This works on a mutable stream too (checked on 3.5.1); rows written before have the column's default. Add it to the `CREATE STREAM` file too, so a fresh install and an upgraded one have the same columns.
- **A column cannot be removed.** Timeplus refuses `ALTER STREAM … DROP COLUMN` (`code: 48 … 'DROP_COLUMN' is not allowed`, checked on 3.5.1), and a refused statement fails the upgrade: the app is left with status `failed` until the next upgrade succeeds. Keep the column, stop writing to it, and say in the `CREATE STREAM` file that it is unused. Do not take it out of that file only, or fresh and upgraded installs differ.

## Dashboard Template Variables

Dashboard JSON is rendered with `[[ ]]` delimiters (to avoid collision with the frontend's `{{filter_*}}` runtime variables).

```json
{
  "viz_content": "SELECT * FROM [[ .DB ]].events WHERE _tp_time > now() - {{filter_time_range}}"
}
```

| Expression | Expands to |
|---|---|
| `[[ .DB ]]` | Database name |
| `[[ .Config.key ]]` | Config value |
| `{{filter_*}}` | Left as-is — resolved by the frontend at query time |

**Template processing runs before JSON parsing.** This means template expressions inside JSON string values may contain unescaped `"` characters — the file does not need to be valid JSON before substitution.

## Template Functions (Sprig)

Both DDL (`{{ }}`) and dashboard (`[[ ]]`) templates have the full [Sprig](https://masterminds.github.io/sprig/) function library available — the same library used by Helm. Use these to manipulate config values at install time.

### Working with `list` config values

Config keys of type `list` are stored as a JSON array string (e.g. `["BTC-USD","ETH-USD","SOL-USD"]`). Use `fromJson` to parse them before passing to other functions.

**Render as comma-separated string** (e.g. for dashboard selector `inlineValues`):
```json
"inlineValues": "[[ join "," (fromJson .Config.product_ids) ]]"
```
→ `"inlineValues": "BTC-USD,ETH-USD,SOL-USD"`

**Embed directly as JSON array** (e.g. in a DDL Python string):
```sql
product_ids = '{{ .Config.product_ids }}'
```
→ `product_ids = '["BTC-USD","ETH-USD","SOL-USD"]'`

**Get the first element** (e.g. for a selector `defaultValue`):
```json
"defaultValue": "[[ index (fromJson .Config.product_ids) 0 ]]"
```
→ `"defaultValue": "BTC-USD"`

### Commonly used functions

| Function | Example | Result |
|---|---|---|
| `join sep list` | `join "," (fromJson .Config.topics)` | `a,b,c` |
| `fromJson s` | `fromJson .Config.product_ids` | parsed slice |
| `default val s` | `default "30" .Config.timeout` | config value or fallback |
| `upper s` | `upper .Config.env` | `PRODUCTION` |
| `lower s` | `lower .Config.env` | `production` |
| `trim s` | `trim .Config.url` | strips whitespace |
| `replace old new s` | `replace "-" "_" .Config.id` | `BTC_USD` |
| `splitList sep s` | `splitList "," .Config.tags` | `["a","b","c"]` |
| `first list` | `first (fromJson .Config.ids)` | first element |
| `last list` | `last (fromJson .Config.ids)` | last element |
| `len list` | `len (fromJson .Config.ids)` | count |

Full function reference: https://masterminds.github.io/sprig/

## Dashboard JSON Reference

For the full dashboard panel specification — all chart types, `viz_config` fields, control panels, position grid, update modes, and working examples — see:

**`skill/references/dashboard-spec.md`**

This covers:
- Panel structure (`id`, `title`, `position`, `viz_type`, `viz_content`, `viz_config`)
- 12-column position grid and common width/height values
- Template variables (`[[ .DB ]]` vs `{{filter_*}}`)
- Control panels: `selector` (dropdown, with static options or options from a query) and `text` (free-form input), and how to lay them out
- Chart types: `line`, `area`, `bar`, `column`, `singleValue`, `table`, `ohlc`, `geo`, `md`, `grammar` (3.2+ — generic Vistral-grammar-driven viz: scatter, layered marks, band-axis bars, stacked area, custom transforms, etc.). For the underlying `VistralSpec` grammar (marks, transforms, scales, encode channels), see the Vistral skill: [`vistral/agentskill/SKILL.md`](https://github.com/timeplus-io/vistral/blob/main/agentskill/SKILL.md).
- All `viz_config.config` fields per chart type with defaults
- `updateMode` (`"all"` / `"key"` / `"time"`) — when to use each
- Default color palette
- Common mistakes, and how to check a dashboard once it is installed

**Before shipping a dashboard, install it, open every panel and compare it with its query result.** Dashboard mistakes do not fail at install: the panel renders, wrongly. The ones that have shipped unnoticed: a stacked chart that draws one series per bar, a table that shows the five lowest rows of a ranking, a panel that slides up beside the controls. All are in the reference's "Common Mistakes".

## Custom UI

An app can ship its own web pages: static bundles (HTML, JavaScript, CSS, assets) that Timeplus stores at install, serves on the console's origin, and lists under **Custom UI** on the app's page. Reach for one when a dashboard panel cannot show what the app needs. Supported from Timeplus app server (neutron) 3.5.2; an older server installs the app without its pages. Full reference:

**`skill/references/custom-ui.md`**

The rules that matter most:

- **Manifest**: a top-level `uis:` list (`name`, `title`, `dir`, `entry`, `icon`), parallel to `dashboards:` — not a `resources[].type`.
- **Build**: zip every `uis[].dir` and check the package. `python3 scripts/check_tpapp.py --ui-dirs manifest.yaml` prints the directories; `python3 scripts/check_tpapp.py my-app.tpapp` fails on a missing entry file, an oversized bundle (8 MiB per file, 32 MiB and 2,000 files per UI) or an unsafe file name, before any install.
- **Everything under `dir` is shipped and served.** Tests, README and tooling live outside it.
- **Context comes from the console**: it appends `?workspace=…&app_id=…&db=…&theme=light|dark&locale=en-US|zh-CN` to the entry file, and posts a `timeplus:context` message to the frame when the theme or language changes; the page applies it without reloading. Copy `skill/assets/tp-context.js` into the bundle to handle both (`getContext()`, `onContextChange()`). `locale` and the message need Timeplus Web 3.5.4 (app server 3.5.3) and must be optional for the page. The page has no connection form.
- **Queries use the viewer's session**: `POST /{workspace}/api/v1beta2/queries` on the same origin, no `Authorization` header, no stored credentials.
- **Dependencies are vendored into the bundle.** The page's content security policy blocks every other host (CDNs, web fonts), inline `<script>` blocks, inline event handlers and `eval`.
- **Files are served verbatim** — no `{{ .DB }}` rendering inside a bundle.
- **AI features go to Tabby**, not into the page: see [Handing AI tasks to Tabby](#handing-ai-tasks-to-tabby).

Working example: `apps/agentguard` (`web/agent-rooms/`, three.js vendored, five streaming queries).

## Handing AI tasks to Tabby

When an app page needs an AI feature — summarize this, explain this alert, why did this fail — do not build a chat or send data to a model from the page. The page **prepares the context and hands the task to Tabby**, the workspace's data agent: the console opens the Tabby panel over the page with a new conversation that starts from a brief the page wrote, Tabby reads the data itself with its query tool, and the viewer keeps asking there. Timeplus Web and app server 3.5.8.

**`skill/references/tabby-handoff.md`** is the full guide: the brief's shape, the statement limits, the control, safety, the fallback, a checklist. **`skill/assets/tp-brief.js`** is the helper to vendor next to `tp-context.js`.

The rules that matter most:

- **Send a brief, not data**: one request sentence, and a context with what to produce, the scope (database from the page context, ids, time range), where the data is, three to six ready statements, and the rules. No recorded content in it. Under about 4,000 characters.
- **Each statement is one bounded `SELECT` on `table(…)`** that fits Tabby's defaults: 1,000 rows, and 16,384 bytes per result as JSON with the statement echoed. Size lists for the byte cap. `checkStatement()` checks the form; only running it on a real workspace checks the rest.
- **Ask for a conversation limited to queries** (`mode: 'readonly'`) and tell the viewer whether it was applied. Tabby can read and answer, and cannot change the workspace, call outside tools or save memories; the viewer is not limited.
- **Offer it only where it works**: `handOffMode()` is `tabby` when the console announces `tabby-open`, `fallback` on an older console or in a tab of its own (keep an in-page answer or "Copy brief"), `none` with the agent off.
- **The control names Tabby and the target** ("Summarize turn 14 in Tabby"), sends nothing before the click, lets the viewer see the brief, and reports the console's answer. The page builds no chat UI.
- **Say what it costs** in the README: a Tabby turn is many times one model call.

Working example: `apps/agentguard/web/agent-monitor/` (`src/brief.js`, `src/handoff.js`, `src/ask.js`).

## Timeplus SQL Reference

For writing correct Timeplus streaming SQL in DDL files, refer to the Timeplus SQL skill:
https://github.com/timeplus-io/AgentSkills/tree/main/timeplus-sql-guide

This covers streaming query syntax, window functions, tumble/hop aggregations, `_tp_time` semantics, and other Timeplus-specific SQL features used in streams, views, and materialized views.

## File Ordering and Dependencies

Name DDL files with a numeric prefix so they execute in dependency order:

```
001_source_stream.sql            ← external streams / sources
002_target_stream.sql            ← destination streams
003_mv_extract.sql               ← materialized views (depend on streams)
004_v_aggregated.sql             ← views (depend on streams/MVs)
```

## Config Types

Seven types are supported. Omitting `type` defaults to `string`.

| Type | Stored as | Valid example | Notes |
|------|-----------|---------------|-------|
| `string` | plain string | `"localhost:9092"` | Default type |
| `integer` | decimal string | `"30"`, `"-5"` | Must be a whole number |
| `float` | decimal string | `"3.14"`, `"30"` | Decimal or whole |
| `bool` | `"true"` or `"false"` | `"true"` | No other values accepted |
| `list` | JSON array of strings | `["a","b"]` | Comma-separated strings NOT accepted |
| `choice` | string matching one option | `"kafka"` | Requires `options:` list |
| `multi_choice` | JSON array of strings, each matching an option | `["kafka","pulsar"]` | Requires `options:` list |

**`options`** — required for `choice` and `multi_choice`; lists the allowed values:

```yaml
  - key: broker_type
    type: choice
    required: true
    options:
      - kafka
      - pulsar
```

**`secret`** — only valid on `string` type; marks the value as sensitive (masked in UI, stored with `IsSecret: true`):

```yaml
  - key: api_key
    type: string
    required: true
    secret: true
    description: API secret key
```

**`default`** — always a string regardless of type, and must be a valid encoding for the declared type:

```yaml
  - key: timeout
    type: integer
    default: "30"         # valid — "30" is a legal integer encoding
  - key: features
    type: multi_choice
    default: '["metrics"]'
    options: [metrics, tracing]
```

## Icon

The `icon` field in `manifest.yaml` sets the app's icon in the UI. It is optional — when absent, the frontend displays a default icon.

**Format:** base64 data URI with an image MIME type.

```yaml
icon: "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=="
```

Valid MIME types: `image/png`, `image/jpeg`, `image/svg+xml`, `image/gif`, etc.

**Rules enforced by the installer:**
- Must start with `data:image/`
- Must contain `;base64,` followed by a non-empty payload
- An invalid icon causes the install to fail (same as a malformed manifest field)

**Generating a data URI:**
```bash
# PNG file → data URI
echo "data:image/png;base64,$(base64 -i icon.png | tr -d '\n')"

# SVG file → data URI
echo "data:image/svg+xml;base64,$(base64 -i icon.svg | tr -d '\n')"
```

### Designing icons that match the Timeplus UI

The Timeplus frontend (`AppCard.tsx`) renders app icons as rounded squares. When no icon is provided it shows a default: a white outline box on a `#D53F8C → #9F2BC0` diagonal gradient. Custom icons should be consistent with this style.

**SVG is the best format** — small, scalable, no raster artifacts.

**Canonical icon template (48×48 viewBox):**

```svg
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 48 48">
  <defs>
    <linearGradient id="bg" x1="0" y1="0" x2="48" y2="48" gradientUnits="userSpaceOnUse">
      <stop offset="0%" stop-color="#D53F8C"/>
      <stop offset="100%" stop-color="#9F2BC0"/>
    </linearGradient>
  </defs>
  <rect width="48" height="48" rx="11" fill="url(#bg)"/>
  <!-- white stroke icon centered in the ~12–36 x/y region -->
</svg>
```

**Icon style rules:**
- Background: rounded square `rx="11"` with the pink→purple gradient (`#D53F8C` → `#9F2BC0`), matching the default icon's `bg-gradient-to-br from-[#D53F8C] to-[#9F2BC0]`
- Icon symbol: white, flat, thin-stroke outline (`stroke="white" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" fill="none"`)
- Icon occupies roughly the inner 24×24 area (coordinates 12–36 on the 48×48 canvas)
- Use `fill="white"` for solid accent shapes (e.g. a lightning bolt inside a shield)

**Example icons for reference apps:**

| App | Symbol | SVG elements |
|-----|--------|--------------|
| Crypto market data | 3-candle OHLC chart | `<line>` wicks + `<rect>` bodies (center candle filled) |
| GitHub activity | `</>` code brackets | Two `<path>` chevrons + a diagonal slash `<line>` |
| Complex event processing | 3 nodes in a triangle | Three `<circle>` + connecting `<line>`/`<path>` |
| News feed | Newspaper | `<rect>` border + `<line>` rows |
| Trading / P&L | Trending-up chart | `<polyline>` with arrowhead |
| Security / DDoS | Shield + lightning bolt | Shield `<path>` (stroke) + bolt `<path>` (fill white) |
| Game analytics | Gamepad | Body `<path>` + D-pad `<line>` cross + button `<circle>` |

**Generating the data URI from an inline SVG string (Python):**

```python
import base64

svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 48 48">...</svg>'
b64 = base64.b64encode(svg.encode()).decode()
data_uri = f'data:image/svg+xml;base64,{b64}'
# paste into manifest.yaml as:  icon: "<data_uri>"
```

## Categories

The `categories` field in `manifest.yaml` assigns free-form tags to the app for discovery and filtering in the UI. It is optional — when absent the app has no categories.

**Format:** a YAML list of strings. Values are unrestricted.

```yaml
categories:
  - security
  - observability
```

Categories are surfaced in:
- `GET /v1beta2/apps` — each `AppInstance` includes a `categories` array
- `GET /v1beta2/apps/available` — each `CatalogEntry` includes a `categories` array

An app can belong to any number of categories. An empty or absent field is omitted from the JSON response (`omitempty`).

## Config Defaults

Declared `default` values are applied automatically before template rendering. Users only need to supply required keys or keys they want to override.

```yaml
config:
  - key: retention_hours
    type: integer
    required: false
    default: "24"
    description: Stream retention in hours
```

```sql
TTL to_datetime(_tp_time) + INTERVAL {{ .Config.retention_hours }} HOUR
```

## Hiding Secrets in Python External Streams

Marking a config key `secret: true` only masks it **in the install UI**. Once the value is rendered into a DDL file via `{{ .Config.<key> }}`, it is stored verbatim in the resource definition — anyone with `SHOW CREATE EXTERNAL STREAM` privilege then sees it in cleartext. This matters most for Python external streams, where the `$$ ... $$` body is the natural place to put credentials but is also the most exposed surface.

**Pattern:** keep the secret out of the Python body by putting it in a `named_collection`, then have Proton inject it into the stream's `init_function_parameters` setting at runtime. A small `_tp_init()` hook parses the JSON and stashes the values in module globals that the read function reads.

### 1. Declare the named collection (a DDL resource)

```sql
-- ddl/000_creds_nc.sql
CREATE NAMED COLLECTION IF NOT EXISTS aws_cost_creds AS
  init_function_parameters = '{"access_key_id":{{ .Config.aws_access_key_id | quote }},"secret_access_key":{{ .Config.aws_secret_access_key | quote }}}'
  NOT OVERRIDABLE;
```

- **`{{ ... | quote }}`** is the sprig `quote` function — it wraps the value in double quotes and escapes any internal `"` or `\`. Use it for every interpolated secret to keep the resulting blob valid JSON regardless of the raw value.
- **`NOT OVERRIDABLE`** prevents a caller from passing a different value at query time.
- **Named collections are global** — they live outside any database. Pick a name that includes your app's `db_name` (e.g. `aws_cost_creds`) so two apps on the same cluster don't collide. **Do not template it with `{{ .DB }}`** — the manifest's `name:` field is not template-rendered, so the literal SQL identifier must match the literal manifest `name:`. (This is the same convention as UDFs.)

Manifest entry — must be ordered **before** any stream that references it. The `name:` must match the literal SQL identifier exactly:

```yaml
resources:
  - file: ddl/000_creds_nc.sql
    type: named_collection
    name: aws_cost_creds
  - file: ddl/001_poller.sql
    type: external_stream
    name: poller
```

### 2. Reference the collection from the Python external stream

```sql
-- ddl/001_poller.sql
CREATE EXTERNAL STREAM IF NOT EXISTS {{ .DB }}.poller (...)
AS $$
import json

# Populated by _tp_init() at session start. Leaving the literals empty here
# is what keeps secrets out of SHOW CREATE EXTERNAL STREAM.
AWS_ACCESS_KEY_ID = ""
AWS_SECRET_ACCESS_KEY = ""

def _tp_init(params):
    global AWS_ACCESS_KEY_ID, AWS_SECRET_ACCESS_KEY
    cfg = json.loads(params)
    AWS_ACCESS_KEY_ID = cfg["access_key_id"]
    AWS_SECRET_ACCESS_KEY = cfg["secret_access_key"]

def poll():
    # AWS_ACCESS_KEY_ID / AWS_SECRET_ACCESS_KEY are available here
    ...
$$
SETTINGS type='python', mode='streaming', read_function_name='poll',
         init_function_name='_tp_init', named_collection='aws_cost_creds';
```

### How it works

1. The installer creates the named collection with the JSON blob. The collection lives outside the stream definition.
2. At storage construction time, Proton's `updateSettingsByNamedCollection` merges the collection's `init_function_parameters` into the in-memory `ExternalStreamSettings`, but `SHOW CREATE EXTERNAL STREAM` re-serializes the **original** parsed AST — so all it shows is `SETTINGS … named_collection='<db>_creds'`. The keys never appear.
3. When a query starts a read session, Proton calls `_tp_init(params)` once with the JSON string from the collection. The init function shares the module's global namespace with the read function, so the read function picks up the credentials.

### Caveats

- **`system.named_collections` still exposes the blob.** Reading the `collection` map or `create_query` column from `system.named_collections` returns the raw JSON, since Proton only auto-masks the literal key `password`. Restrict that privilege to operators. Selecting just the `name` column is safe and works for discovery (`SELECT name FROM system.named_collections`).
- **`init_function_parameters` is one string.** Pack multiple secrets as JSON (as above). For a single value, a plain string is fine.
- **`init_function_name` and `init_function_parameters` must both be set** — Proton throws `INVALID_SETTING_VALUE` if you set parameters without a function name.
- **Don't put non-secret config in the collection.** Keep things like region lists, intervals, and toggles as ordinary `{{ .Config.* }}` template substitutions — they are easier to read in the DDL and contribute nothing to the SHOW CREATE risk.
- **The init hook runs per session, not once globally.** It's cheap (one JSON parse), but if you do anything expensive there, scope it behind a `if not _ready: …` guard.
- **Named-collection values are snapshotted at stream-create time.** `ALTER NAMED COLLECTION` updates `system.named_collections`, but an *existing* external stream keeps using the value it captured at `CREATE EXTERNAL STREAM` time — proton calls `updateSettingsByNamedCollection` only during storage construction. `ALTER STREAM … MODIFY SETTING` on an external stream is accepted by the engine, but the Python body (the `$$ … $$` script) is bound to the storage via `exec_script` at create time, *not* via `SETTINGS`, so no `ALTER … MODIFY SETTING` can rewrite it. To rotate credentials or change the body you must `DROP STREAM` and re-create. Plan for that in your install/upgrade flow.

## Common Mistakes

### `CREATE` without `IF NOT EXISTS` (breaks upgrade)
**Cause:** App upgrades re-run every DDL file. A `CREATE STREAM …` (no guard) succeeds on first install and fails on every upgrade with `Code: 57 ... already exists`.
**Fix:** Use `CREATE … IF NOT EXISTS` on every resource type except `udf`. For UDFs, use `CREATE OR REPLACE FUNCTION` (the body is what typically changes on upgrade). For views specifically: **never use `CREATE OR REPLACE VIEW`** — drop+recreate breaks dependents (downstream MVs, dashboards, other views). See [Idempotency](#idempotency-every-create-must-be-re-runnable).

### An array of named tuples written whole by a materialized view
**Symptom:** the view installs and runs, the column stays empty, and the server log says `Column 'actions' in select output is not found in target table '…', will be skipped`.
**Cause:** a stream column `actions array(tuple(action string, keys array(string)))` is stored as parallel arrays `actions.action`, `actions.keys` (see `system.columns`).
**Fix:** write each part in the view: `` array_map(t -> t.1, acts) AS `actions.action`, array_map(t -> t.2, acts) AS `actions.keys` ``. Reading works on the whole column (`ARRAY JOIN actions AS a … a.action`).

### A settings row deleted, and still applied
**Symptom:** a row deleted from a mutable stream keeps taking effect in a materialized view that joins the stream.
**Fix:** a running view keeps the row it last saw. Give settings rows an `enabled` column and switch a row off instead of deleting it.

### Deleted rows that come back in a new view
**Symptom:** an upgrade deletes old rows (`DELETE FROM t WHERE …`), then creates a view over `t` with `seek_to = 'earliest'`, and the view writes rows made from the deleted ones.
**Cause:** `DELETE` clears the stream's stored rows; its log keeps them, and a view that starts at the earliest reads the log.
**Fix:** give the view a `WHERE` that leaves the old rows out (a column only new rows fill).

### A seed that reads what the previous file wrote, and finds nothing
**Symptom:** on a fresh install an `INSERT … SELECT … FROM table(defaults)` adds no row, although the file before it filled `defaults`; an upgrade, where the rows were already there, works.
**Cause:** the installer runs the next file at once, and the insert of the previous file is not readable yet.
**Fix:** write the rows out again from their source (generate both files from it) instead of reading them back. Example: `apps/agentguard/rules/build.mjs` writes every seed file from its source.

### A range join that misses backfilled or late rows
**Symptom:** a view with `date_diff_within(…)` in its JOIN pairs live rows, but rows written with older timestamps (a backfill, a test that writes the past, an agent that sends late) give nothing.
**Cause:** the join drops a row that arrives behind its watermark. On 3.5.1-rc.4, 5 minutes late was joined and 8 minutes late was not; two live rows 9 minutes apart were joined (the look-back is `max_join_range`).
**Fix:** write test rows within the last few minutes, and do not expect history to be paired.

### A range join of subqueries that matches nothing
**Symptom:** a view whose sides are subqueries joined with `date_diff_within(…)` installs and runs without an error, and writes no row.
**Cause:** the range join (like other streaming features) works on `_tp_time`, the stream's internal timestamp column. A subquery that lists its columns without it leaves the join no time to range on.
**Fix:** select `_tp_time` on each side (`SELECT x._tp_time AS _tp_time, …`). `SELECT x.*` keeps it.

### A streaming join that stops at its memory limit
**Symptom:** a view stops writing; the server's error log repeats `Streaming join's memory reaches max size: 524288000 … (SET_SIZE_LIMIT_EXCEEDED)` on each retry. Nothing reaches the client.
**Cause:** a join keeps its range (`date_diff_within(30m, …)`) of each side in memory, every column of every row; written one event at a time, rows cost far more than their data.
**Fix:** on each side keep only the rows that can pair (filter in a subquery) and the columns the join and its output use, plus `_tp_time`. Check a long run by comparing the last time the view wrote with the last time its input did.

### Multi-statement SQL files
**Error:** `Syntax error: Multi-statements are not allowed`  
**Fix:** One SQL statement per file.

### Reserved column names
**Error:** `Column window_start is reserved`  
**Fix:** `window_start` (and `window_end`) are generated by tumble/hop. Name stream columns `time` or `ts` instead, and alias in the MV:
```sql
-- stream column: `time`
-- MV select:
SELECT window_start AS time, product_id, ...
```

### Python packages not available at DDL time
**Fix:** Declare packages in `python_packages` in the manifest — the installer installs them and waits for completion before running any DDL. Do not use `SYSTEM INSTALL PYTHON PACKAGE` as a DDL resource; it is not needed and has no rollback.

### Install fails half-way, or is refused, on an engine without Python
**Error:** a syntax error at `LANGUAGE PYTHON` and a rollback (older servers), or `409 app "<id>" needs Python UDF support (<reasons>) but this engine build has none` (app server with timeplus-io/neutron#2391).
**Cause:** Python UDF support depends on the engine build, not the edition: the linux/arm64 Proton image has none, some enterprise builds turn it off, and `enable_python_udf` can be disabled.
**Fix:** Declare `requires: [python]` in the manifest of any app whose DDL has `LANGUAGE PYTHON` or `python_table(`. The installer then refuses the package before it creates anything, and the console shows a "Requires Python" badge and disables Install. `python_packages` implies the requirement, so an app that needs Python only for its packages does not have to repeat it. `scripts/check_tpapp.py` (run by `make build` and the release) and `registry/build.py` fail a package whose DDL needs Python without the declaration; the registry entry's `requires` lists `python` for either reason. Unknown `requires` values are a package error. Prefer a JavaScript UDF where it can do the job, so the app installs everywhere.

### App with a mutable stream offered on the open-source edition
**Error:** a syntax error at `CREATE MUTABLE STREAM` and a rollback (older servers), or a 409 refusing the app on this edition (app server with timeplus-io/neutron#2421).
**Cause:** mutable streams exist only in the enterprise edition of the engine.
**Fix:** Declare `editions: [enterprise]` in the manifest of any app whose DDL has `CREATE MUTABLE STREAM`. The app server then lists the app as unsupported on other editions (`edition_supported: false` in its catalog) and refuses install and upgrade up front. `scripts/check_tpapp.py` (run by `make build` and the release) and `registry/build.py` fail a package with a mutable stream that is not `editions: [enterprise]`; the registry entry carries `editions` as declared (left out when it is every edition). Values are `enterprise` and `oss`, case-insensitive; unknown values are a package error. Do not put `enterprise` in `requires`: app servers 3.5.11 to 3.5.15 refuse unknown `requires` values. To make an app install everywhere, keep state in a plain stream or a view instead of a mutable stream and leave `editions` out.

### Wrong template delimiter in dashboards
**Fix:** Use `[[ .DB ]]` in dashboard JSON, not `{{ .DB }}`. The `{{ }}` delimiter is reserved for frontend filter variables like `{{filter_product}}`.

### `chartType: "grammar"` temporal sliding window appears empty / spans years
**Cause:** `temporalRange` is in **minutes**, not milliseconds. Setting it to `60000` (intending 1 minute) actually gives ~41 days.
**Fix:** Use minute values directly: `"temporalRange": 1` for a 60-second window, `"temporalRange": 5` for 5 minutes. See `references/dashboard-spec.md` → "grammar".

### `chartType: "grammar"` advancedSpec marks override drops the form's encode
**Cause:** The advancedSpec JSON is deep-merged via `mergeDeepRight`, which **replaces arrays atomically**. Supplying `marks` in advancedSpec discards the entire form-built mark (and its encode).
**Fix:** When using `advancedSpec` to layer marks (e.g. line + point), declare every mark explicitly in the JSON — don't expect the form's mark to be preserved underneath. See the "Layered line + points" example in the grammar reference.

### `chartType: "grammar"` legend won't hide with `legendPosition: "none"`
**Cause:** The shared Selector engine reserves the literal value `'none'` for its placeholder item and coerces it to `''`.
**Fix:** Use `"legendPosition": "hidden"` to suppress the legend.

### Multi-series line/area chart renders as a single overlapping line
**Cause:** `viz_config.config.color` left at `""`. The chart treats the result as one series and draws every point on the same line.
**Fix:** Set `"color"` to the column that distinguishes series (e.g. `"color": "stock_id"` for `SELECT time, stock_id, close FROM ...`). The reference doc lists this as the required key for multi-series; see `references/dashboard-spec.md` → "line and area".

### Stacked bar/column chart draws one series per bar
**Cause:** A `bar` or `column` chart keeps one row per x value in `updateMode: "all"`. A query with one row per series for each x (`time, activity, events`) loses all but one series of every bar. `groupType: "dodge"` loses them too. The legend still lists every series, so the chart looks plausible.
**Fix:** Return a key that is unique per row — `concat(to_string(time), ' ', to_string(activity)) AS k` — and set `"updateMode": "key"`, `"updateKey": "k"`. See `references/dashboard-spec.md` → "bar and column". Check by comparing one bar's height with the sum of its rows in the query result.

### Table shows only five rows, and the wrong five
**Cause:** A `table` shows the last `rowCount` rows of the result (default 5) and opens scrolled to its last row. `ORDER BY score DESC LIMIT 50` shows the five lowest scores.
**Fix:** Set `config.rowCount` at or above the `LIMIT` (maximum 100). For a ranking, return few enough rows to fit the panel, best first. For a list, order oldest first so the newest rows are in view. See `references/dashboard-spec.md` → "table".

### A filter on a column passes every row, or fails with `Aggregate function … is found in WHERE`
**Cause:** A `SELECT` alias with the name of a column replaces that column in `WHERE`. `SELECT 'codex' AS agent_type … WHERE agent_type = 'codex'` compares the constant with itself and passes every row; `SELECT any(agent_type) AS agent_type … WHERE agent_type = 'x'` puts an aggregate in `WHERE` and fails.
**Fix:** Select the column itself, or give the alias another name (`AS agent`). This applies to materialized views as much as to dashboard queries: a view written this way reads every row of its source.

### A `match()` condition never matches, or a materialized view stops with `CANNOT_COMPILE_REGEXP`
**Cause:** Two mistakes in a regex written inside a SQL string. Neither fails at install.
- One backslash. `'\b'` in a SQL string is the backspace character, so `match(x, '\bword\b')` is valid SQL that never matches. `\s`, `\d`, `\w` and `\.` reach the regex unchanged, which hides the problem.
- An escape the regex engine (RE2) does not have: `\uXXXX`, a backreference (`\1`), lookahead or lookbehind. The pattern is compiled when the first row reaches it. The view then stops and cannot get past that row, so every condition of the view is off.

**Fix:** Write every regex backslash twice (`'\\bword\\b'`), and a code point as `'\\x{200b}'`. Before packaging, run each pattern on the server once (`SELECT match('', '<pattern>')`) and test it with one text that must match and one that must not.

### `extract()` returns the rest of the text, not the rest of the line
**Cause:** In `match`, `extract` and `extract_all`, `.` also matches a line break (`SELECT match('a\nb', '^a.b$')` is true), unlike the default of most regex engines. `extract(args, '(?m)^owner=(.+)$')` on `owner=acme\nrepo=parser` returns `acme\nrepo=parser`.

**Fix:** Write the class instead of the dot: `'(?m)^owner=([^\\n]+)'`.

### A join fails at install with `Missing columns: 'x' while processing query`
**Cause:** `SELECT e.*, … FROM a AS e JOIN b AS p …` where both sides have a column `x`. The expanded column is named `e.x`, and an outer query that reads `x` does not find it.

**Fix:** Name the shared columns once: `SELECT e.* EXCEPT (session_id, tool_name), e.session_id AS session_id, e.tool_name AS tool_name, …`. A side that only adds new names (`c.lists AS lists`) needs nothing. Example: `apps/agentguard/ddl/365_mv_tool_event.sql`.

### An edited view does not change on upgrade
**Cause:** The upgrade re-runs the file with `IF NOT EXISTS` and keeps the installed view. A view taken out of the manifest is not removed either.
**Fix:** Replace it under a new name and drop the old one with a `type: system` resource. See [Changing a view on an installed app](#changing-a-view-on-an-installed-app).

### Dashboard WHERE filter fails with `Missing columns: '_tp_time'`
**Cause:** Views that alias `window_start AS time` (typical for tumble bars) do not propagate `_tp_time` to consumers.
**Fix:** Filter on the exposed `time` column instead — `WHERE time > now() - 5m`.

### Dashboard / resource name silently truncated at `#`
**Cause:** YAML treats `#` after whitespace as the start of a comment. `name: Alpha #1 Backtest` is parsed as `name: Alpha`.
**Fix:** Quote any manifest value that contains `#` — `name: "Alpha #1 Backtest"`, `description: "Live prices and Alpha #1 leaderboard"`. Folded block scalars (`description: > ...`) treat `#` literally and are safe.

### `Unknown function nullif. Maybe you meant: ['null_if','null_in']`
**Cause:** Timeplus uses snake_case for ClickHouse-derived functions (`array_element`, `count_if`, `null_if`, …). The bare ClickHouse name `nullif` *appears* to work in ad-hoc HTTP `SELECT nullif(...)` queries but is rejected by both the `.tpapp` install validator and the dashboard panel query path.
**Fix:** Write `null_if(x, y)` in every SQL string — DDL files, dashboard `viz_content`, README snippets. Don't trust a green ad-hoc `curl` test; live-validate via the install path or the dashboard render if the query will live there.

### Sprig template in dashboard JSON gets replaced by its rendered value after a UI edit
**Cause:** The Timeplus dashboard UI loads dashboards in their *resolved* form (e.g. `inlineValues: "STOCK_0,STOCK_1,STOCK_2"`), and when the user saves a layout tweak the UI writes back the resolved string — overwriting the source template (e.g. `inlineValues: "[[ range $i, $_ := until (int .Config.num_stocks) ]]…[[ end ]]"`). Auto-scaling behavior tied to `.Config.*` then silently breaks on next reinstall with a different config value.
**Fix:** After any user-side UI edit to a dashboard, diff the file against HEAD before committing. If any `[[ ]]` Sprig expressions disappeared, restore them. Other formatting changes (sorted keys, per-line objects, layout `x`/`y` tweaks) are usually fine to keep.

### A column of `array(tuple(a string, b string))` stays empty
**Cause:** An array of named tuples is stored as separate sub-columns (`col.a`, `col.b`). A materialized view that selects `… AS col` fills none of them, and `col` itself cannot be selected (`Missing columns: 'col'`). Nothing fails at install.
**Fix:** Declare parallel arrays as plain columns (`seg_program array(string)`, `seg_args array(string)`) and read them with a multi-argument lambda: `array_exists((p, a) -> p = 'git' AND a LIKE 'push%', seg_program, seg_args)`. An array of unnamed tuples (`array(tuple(string, string))`) is stored whole and works.

### JavaScript UDFs: what they can take and return
Checked on Timeplus 3.5.1. A JavaScript UDF receives one array per argument (a batch) and returns one array. `array(string)` works as an argument and as the return type. A tuple return type does not (`the UDF does not return object with 2 property`): return `array(string)` or a JSON string and read it with `json_extract(x, 'key', 'array(string)')`. Helper functions and `var` caches at the top level of the body are fine. The body sits between `$$` quotes and the installer renders `{{ }}` in every DDL file, so the source must contain neither `$$` nor `{{`. Nor `${` followed by anything but a name, such as `${}` in a regex character class (`/[.*+?^${}()|]/`): `CREATE FUNCTION` then fails with `Poco::Exception … Circular reference: Too many property references encountered` (3.5.1), because the server reads `${…}` in the body as a configuration property. `${name}` and template literals pass. Write `[.*+?^$}{()|]`; agentguard's `udf/build.mjs` refuses such a source. Keep a long function in its own `.js` file with a small script that writes the DDL, and a unit test that fails when the two differ (`apps/agentguard/udf/`). **A materialized view that is running keeps the version of the function it started with**: after `CREATE OR REPLACE FUNCTION` a new query gets the new code and the running view still calls the old one, with no error. When a UDF changes, replace the views that call it too (see "Changing a view on an installed app").

### Settings a user changes while the app runs
A materialized view cannot be edited in place, and recreating it loses its state. Keep the view's query fixed and read the settings from a **mutable stream** joined in the view (`apps/agentguard`, `agentguard_vocab`):
- A `type: task` resource (`SCHEDULE 5s`) rolls the setting rows up into one row per consumer, with an `array(string)` or `map(string, array(string))` column. The view joins that row (`FROM (SELECT *, 'all' AS k FROM events) AS e JOIN settings_current AS c ON e.k = c.id`), and sees a change at the next roll-up. Write the roll-up once at install too (a `type: system` insert, several files after the seed), or the first events find no settings. Example: `ddl/355_task_vocab_current.sql`, `ddl/360_vocab_current_now.sql`, `ddl/365_mv_tool_event.sql`.
- Keep one list for one fact. Two lists that must hold the same values (the programs that run code, once for the parser and once for the rule) drift apart with the first edit; let both readers take the same rows (agentguard #212).
- `match(text, pattern)` needs a constant pattern when the text is constant, and a pattern RE2 rejects stops the view. For patterns that are data, match in a JavaScript UDF that catches a bad pattern and returns no match. Such a pattern is then a JavaScript regular expression, not RE2: lookahead works, and `(?i)` must be taken off the front and passed as the `i` flag. Because the UDF skips a bad pattern without a word, check a pattern where it is entered (the page that saves it) with the same `new RegExp`, and test that every pattern you ship compiles.
- A dictionary over the stream is not an option in an app: its source needs a user and a password.
- Seed the defaults with a `type: system` insert that adds only missing rows, because an upgrade runs it again and a plain insert would overwrite what the user changed: `INSERT INTO t (…) SELECT s.1, s.2 FROM (SELECT array_join([('a', 'b'), …]) AS s) WHERE (s.1) NOT IN (SELECT key FROM table(t))`. `NOT IN (SELECT …)` works there because the outer rows come from an array. With `system.tables` as the outer source the install fails with `Not-ready Set is passed as the second argument for function 'not_in'` (Timeplus 3.5.1); read the existing keys as one array instead: `WHERE NOT has((SELECT group_array(key) FROM table(t)), name)`.
- To move setting rows on upgrade (a list that becomes shared, a key renamed), run two `type: system` files after the seed: an `INSERT … SELECT` that writes the new rows from the old ones, keeping their `updated_at` so the page does not show them as new, and a `DELETE FROM t WHERE …` of the old rows. A mutable stream with the right primary key overwrites the row the seed just added. After the first upgrade the old rows are gone and both statements do nothing. A view that reads the renamed key is a new view (`_v2`).
- **Timeplus has no `map(k1, v1, k2, v2, …)` function** (`Unknown function map`, 3.5.1). Build a lookup with `map_from_arrays(['k1', 'k2'], ['v1', 'v2'])['k1']`.

## Resource Type Reference

### stream

A `stream` is the core storage primitive — an append-only event log with optional TTL. Use it as the destination for materialized views or external stream ingestion.

```sql
-- ddl/002_events.sql
CREATE STREAM IF NOT EXISTS {{ .DB }}.events (
  id        string,
  product   string,
  price     float64,
  _tp_time  datetime64(3) DEFAULT now64(3)
)
TTL to_datetime(_tp_time) + INTERVAL 24 HOUR;
```

Manifest entry:
```yaml
  - file: ddl/002_events.sql
    type: stream
    name: events
```

### external_stream

An `external_stream` connects to an outside data source (Kafka, WebSocket, Pulsar, etc.) without storing data locally. Queries read directly from the external system.

```sql
-- ddl/001_source.sql
CREATE EXTERNAL STREAM IF NOT EXISTS {{ .DB }}.raw_feed (msg string)
SETTINGS
  type='websocket',
  url='{{ .Config.websocket_url }}';
```

Manifest entry:
```yaml
  - file: ddl/001_source.sql
    type: external_stream
    name: raw_feed
```

Common `type` values: `kafka`, `websocket`, `pulsar`, `redpanda`, `confluent`.

### mutable_stream

A `mutable_stream` is like a stream but supports upserts — rows with the same primary key overwrite each other. Use it for keyed state (e.g., latest price per symbol).

```sql
-- ddl/005_ohlc.sql
CREATE MUTABLE STREAM IF NOT EXISTS {{ .DB }}.ohlc_1m (
  time      datetime64(3),
  symbol    string,
  open      float64,
  high      float64,
  low       float64,
  close     float64,
  PRIMARY KEY (time, symbol)
);
```

Manifest entry:
```yaml
  - file: ddl/005_ohlc.sql
    type: mutable_stream
    name: ohlc_1m
```

### materialized_view

A `materialized_view` continuously reads from a source stream, transforms the data, and writes results into a target stream. It runs as a persistent background query.

```sql
-- ddl/003_mv_parse.sql
CREATE MATERIALIZED VIEW IF NOT EXISTS {{ .DB }}.mv_parse
INTO {{ .DB }}.events
AS SELECT
  json_value(msg, '$.id')    AS id,
  json_value(msg, '$.price') AS price,
  now64(3)                   AS _tp_time
FROM {{ .DB }}.raw_feed;
```

Manifest entry:
```yaml
  - file: ddl/003_mv_parse.sql
    type: materialized_view
    name: mv_parse
```

The target stream (`INTO`) must be declared before the MV in the manifest.

### view

A `view` is a saved streaming query with no storage of its own. Every query against the view re-executes the underlying SELECT in real time.

```sql
-- ddl/004_v_btc.sql
CREATE VIEW IF NOT EXISTS {{ .DB }}.v_btc
AS SELECT * FROM {{ .DB }}.events WHERE product = 'BTC-USD';
```

**Never use `CREATE OR REPLACE VIEW`.** A view is a stable dependency for downstream MVs, dashboards, and other views. `OR REPLACE` drops and recreates the view, breaking dependents — use `IF NOT EXISTS` and treat definition changes as explicit migrations (bump app version, drop and recreate, or version the view name).

Manifest entry:
```yaml
  - file: ddl/004_v_btc.sql
    type: view
    name: v_btc
```

### external_table

An `external_table` maps to external storage (S3, ClickHouse, etc.) for historical (batch) queries. Unlike external streams, it is not suited for real-time streaming reads.

```sql
-- ddl/006_s3_archive.sql
CREATE TABLE IF NOT EXISTS {{ .DB }}.s3_archive (
  event_time datetime,
  payload    string
) SETTINGS
  type='s3',
  url='{{ .Config.s3_url }}',
  format='JSONEachRow';
```

Manifest entry:
```yaml
  - file: ddl/006_s3_archive.sql
    type: external_table
    name: s3_archive
```

### udf

A `udf` registers a Python function for use in SQL queries. The function body is embedded directly in the DDL.

**UDFs are global** — they do not belong to a database. Never prefix the function name with `{{ .DB }}.` in `CREATE FUNCTION` or `CALL`; doing so causes a syntax error (`failed at position N ('.')`).

```sql
-- ddl/007_notify_slack.sql
CREATE OR REPLACE FUNCTION notify_slack(channel string, message string)
RETURNS bool
LANGUAGE PYTHON AS $$
import requests
def notify_slack(channel, message):
    url = '{{ .Config.slack_webhook_url }}'
    requests.post(url, json={'channel': channel, 'text': message})
    return [True] * len(channel)
$$;
```

Manifest entry:
```yaml
  - file: ddl/007_notify_slack.sql
    type: udf
    name: notify_slack
```

## Tasks, Alerts, and Inputs

### Task

A `task` runs a historical (batch) query on a schedule and writes results to a target stream. It complements materialized views for periodic aggregations or snapshots.

```sql
-- ddl/010_hourly_summary.sql
CREATE TASK IF NOT EXISTS {{ .DB }}.hourly_summary
SCHEDULE INTERVAL 1 HOUR
TIMEOUT INTERVAL 5 MINUTE
INTO {{ .DB }}.summary_stream
AS SELECT product_id, avg(price) AS avg_price, count() AS trades
   FROM {{ .DB }}.coinbase_tickers
   WHERE _tp_time > now() - INTERVAL 1 HOUR;
```

Manifest entry:
```yaml
  - file: ddl/010_hourly_summary.sql
    type: task
    name: hourly_summary
```

Key clauses:
- `SCHEDULE INTERVAL <n> <unit>` — how often to run; next run begins only after previous completes
- `TIMEOUT INTERVAL <n> <unit>` — aborts the run if it exceeds this duration
- `INTO <target_stream>` — destination stream for results

### Alert

An `alert` monitors a streaming query and calls a Python UDF when the condition is met. Use it to send notifications (Slack, email, webhook) or trigger external actions.

```sql
-- ddl/011_price_alert.sql
CREATE ALERT IF NOT EXISTS {{ .DB }}.price_spike_alert
BATCH 10 EVENTS WITH TIMEOUT 5s
LIMIT 1 ALERTS PER 10s
CALL {{ .DB }}.notify_slack
AS SELECT product_id, price, _tp_time
   FROM {{ .DB }}.coinbase_tickers
   WHERE price > {{ .Config.alert_threshold }};
```

Manifest entry:
```yaml
  - file: ddl/011_price_alert.sql
    type: alert
    name: price_spike_alert
```

Key clauses:
- `BATCH <N> EVENTS WITH TIMEOUT <interval>` — fires the UDF after N events accumulate or the timeout elapses, whichever comes first
- `LIMIT <M> ALERTS PER <interval>` — rate-limits to prevent alert storms
- `CALL <python_udf>` — the Python UDF to invoke; its signature must match the SELECT projection
- The query must be a simple SELECT — no joins or aggregations (use a materialized view upstream for complex logic)
- Only Python UDFs are supported

### Input

An `input` starts a long-running server (TCP, UDP, HTTP, or gRPC) that accepts data pushed by external clients and writes it to a target stream. Supported protocols: `splunk-s2s`, `splunk-hec`, `datadog`, `elastic`, `otel`, `netflow`, `syslog`.

```sql
-- ddl/001_syslog_input.sql
CREATE INPUT IF NOT EXISTS {{ .DB }}.syslog_in
SETTINGS
  type='syslog',
  target_stream='{{ .DB }}.raw_logs',
  tcp_port={{ .Config.syslog_port }},
  listen_host='0.0.0.0'
COMMENT 'Syslog receiver';
```

Manifest entry:
```yaml
  - file: ddl/001_syslog_input.sql
    type: input
    name: syslog_in
```

Key settings:
- `type` — protocol (`splunk-s2s`, `splunk-hec`, `datadog`, `elastic`, `otel`, `netflow`, `syslog`)
- `target_stream` — destination stream (must exist before the input is created)
- `tcp_port` — port to bind
- `listen_host` — address to bind (use `'0.0.0.0'` for all interfaces)

## Error Messages Include Resource Name

Install errors are wrapped with the resource name:
```
provision mv_coinbase_1s: code: 44, message: Column window_start is reserved...
```
The prefix (`provision <name>:`) tells you exactly which DDL file failed.

## Makefile Shortcut

```makefile
APP_DIR  ?= my-app
OUT      ?= $(APP_DIR).tpapp
NEUTRON_URL ?= http://localhost:8000
TENANT      ?= default

build:
	cd $(APP_DIR) && zip -r ../$(OUT) manifest.yaml ddl/ dashboards/

install: build
	curl -X POST $(NEUTRON_URL)/$(TENANT)/api/v1beta2/apps/install -F "file=@$(OUT)"
```
