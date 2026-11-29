# AgentGuard rule management: design

Design for issue #89: a rule management page where a user describes a detection in plain language, an assistant (Tabby) turns it into a rule, and the page tests it on examples and on real data before it is saved. This document has the UX design, the system design behind it, what was checked on the demo workspace, and what is still open.

It builds on the investigation already in #89 (Tabby can be called from a custom UI; one materialized view per rule; the rule record). It adds one thing the issue left for a second stage: rules over **several events**, not only one.

## Files

| File | What it is |
|---|---|
| `rules.html` | Mock of the rules list: every rule, its health, and its detail. Open this first. |
| `rule-editor.html` | Mock of the rule editor. One editor for all ten pattern types. |
| `runtime.js` | A small stand-in renderer the two mock pages share. Not part of the design; do not port it. |

Open the HTML files straight from disk in a browser. Both are interactive. **All data in the mocks is simulated** by the script at the bottom of each page, and **the assistant is scripted**: it makes a small set of fixed moves. The matching in the editor is real within the mock: examples and sessions are evaluated against the pattern as you change it.

How to read the mock source: the markup is in `<template id="dc">` with `{{ value }}` holes, `<sc-for>` loops and `<sc-if>` branches; `renderVals()` computes every value. Treat the markup as the visual spec and `renderVals()` as a description of the view model, not as code to keep.

---

## 1. UX design

### 1.1 Rules list (`rules.html`)

- One line per rule: name, plain-language description, severity, state, detections over 14 days with a sparkline, a health note, and an on/off switch.
- **Health is stated in words** and separates three different problems: *fires on almost everything* (noisy), *an example is failing* (broken), and *no match in 14 days* (silent). A silent rule whose examples still pass is probably just rare; one whose examples fail is broken. The list shows which.
- Filters: needs attention, opens threats, shadow, draft.
- Selecting a rule shows its detail: the warning in a sentence, detections per day, hit rate against all events, examples passing, top sessions and tools, revisions, and "Edit and test".

### 1.2 Rule editor (`rule-editor.html`)

One editor for every rule. **A single event is a pattern with one step.** The editor has five areas:

1. **Describe.** The description, severity, category. Under it, *How Tabby read it* maps each phrase to a part of the rule ("followed by" to "A before B, in order"). When a phrase is ambiguous Tabby asks **one** question with two answers. A short list of phrases helps the user word a pattern (order, amount over time, bursts and totals). The assistant thread and "Revise with Tabby" sit here.
2. **The pattern.** A *Type* dropdown (below), the events the rule is built from (A, B, C), and the pattern drawn as blocks joined by arrows. Counts under each block show how many candidates are left at that step. Controls (time limit, count, window size, limit) are buttons on the pattern; every change reruns the test bench. Selecting an event shows what it checks in plain steps, with its SQL condition behind a toggle.
3. **Where it matches.** The test bench on recent sessions. Matches get a solid bracket, **near misses** a dashed one. Selecting a bracket shows the same events on a clock against the limit, with the reason in words ("took 1 min 35 s, over the 60 s limit"), and a button: *False alarm* on a match, *Should have fired* on a near miss.
4. **Examples.** The rule's contract: sequences that must fire and must not fire. A marked match or near miss becomes an example. **A rule that fails an example cannot be saved.**
5. **Save.** Shadow (record only) or enabled (open threats). New rules start in shadow.

The loop: describe, read the pattern back, look at matches and near misses, mark what is wrong, revise, save.

### 1.3 Pattern types

Tabby picks the type from the description; the user can change it in the dropdown.

| Group | Type | Reads as | Example |
|---|---|---|---|
| Events in order | One event | `A` | A shell command pipes a download into a shell |
| | Sequence | `A ... B within 60 s` | A credential file read, then an upload |
| | Repeat in a row | `A{3,} within 2 min` | The same command fails three times in a row |
| | Staged | `A{2,} ... B{2,} ... C` | Collect, pack, send |
| | Missing | `A !B within 10 min` | A permission prompt gets no answer |
| Measured over a time window | Fixed window | `count(A) per 1 min >= 15` | Too many tool calls in a minute |
| | Sliding window | `sum(tokens) over any 5 min >= 400k` | Token burn |
| | Spike | `count(A) per 1 min >= 3 x previous` | Sudden jump in tool calls |
| Measured per burst or per session | Burst | `count(A) per burst (pause 30 s) >= 20` | Long burst without a pause |
| | Running total | `sum(tokens) since start >= 800k` | Session token budget |

The visualization follows the type:

- **Events in order:** one row per session, one cell per event, lettered cells for A, B, C. This is the session read as a string of letters, which is also how it is matched (section 2.4).
- **Measured types:** one row per session on a time axis, one bar per window, a dashed limit line. Fixed windows give even bars, sliding windows a rolling curve, bursts variable-width blocks, a running total a rising staircase.

---

## 2. System design

### 2.1 Overview

```mermaid
flowchart LR
  U["User"] -->|"description, examples, marks"| P["Rule page (custom UI)"]
  P -->|"description, examples, type catalog"| T["Tabby (agent API)"]
  T -->|"rule spec as JSON, reading, one question"| P
  P --> C["Compiler (in the page): spec to SQL"]
  C -->|"bounded queries"| E[("agentguard_cim_event, agentguard_cim_metrics")]
  P -->|"INSERT a revision"| R[("agentguard_rules")]
  P -->|"CREATE new view, DROP old"| MV["mv_rule_ID_rN"]
  E --> MV
  MV --> S[("agentguard_security_events")]
  S --> TH["mv_threats"]
  TH --> THR[("agentguard_threats")]
  S -->|"health and charts"| P
```

Four parts, each with one job:

| Part | Job | Runs where |
|---|---|---|
| Rule page | Editing, the test bench, saving, health | Browser, as a custom UI of the app; queries run with the viewer's session |
| Tabby | Turn a description into a rule spec; revise it when examples fail | Agent API of the workspace (as found in #89) |
| Compiler | Turn a rule spec into SQL, the same way every time | In the page; no model involved |
| Rule views | Evaluate saved rules on new events | One materialized view per rule revision (shape B in #89) |

### 2.2 The rule spec

The central decision: **the assistant does not write the rule's SQL. It writes a small structured spec, and the page compiles the spec.** The only SQL the model writes is one boolean expression per event.

```json
{
  "type": "staged",
  "scope": "session",
  "events": [
    { "id": "A", "name": "Credential file read", "description": "Read of ~/.ssh, ~/.aws, .env or .netrc",
      "condition": "<one boolean SQL expression over agentguard_cim_event>", "evidence": "<expression for the text to show>" },
    { "id": "B", "name": "Archive or encode", "description": "...", "condition": "...", "evidence": "..." },
    { "id": "C", "name": "Upload", "description": "...", "condition": "...", "evidence": "..." }
  ],
  "pattern": [ { "event": "A", "min": 2 }, { "event": "B", "min": 2 }, { "event": "C", "min": 1 } ],
  "between": "any",
  "within_seconds": 300
}
```

For a measured type the `pattern` part is replaced by `{ "measure": "count" | "sum", "of": "A", "window": { "kind": "tumble" | "hop" | "session" | "running", "size_seconds": 60, "slide_seconds": 12 }, "limit": 15, "compare": "value" | "previous" }`.

Why a spec and not free SQL:

- **The page can draw it.** The pattern strip, the controls and the letters in the test bench all come from the spec. Free SQL cannot be drawn or edited with buttons.
- **The user can change it without the model.** Moving the time limit from 60 s to 2 min is a field change and a recompile, with no assistant turn (a turn cost 142k input tokens in the trial in #89).
- **Validation is small.** Open question 3 in #89 (validating generated SQL before it becomes a view) shrinks to checking one boolean expression per event; everything around it is the page's own template.
- **Near misses come for free.** The page can compile a relaxed version of the same spec (limit at 80%, no time limit, one fewer repeat) to find what almost matched.
- **It works without Tabby.** With no assistant configured, the dropdown and controls build the spec and the user writes the event conditions by hand.

A free-SQL escape hatch (type `custom`, one statement written by hand, no strip, no near misses) can cover what the ten types cannot.

### 2.3 Who writes what

| Part of the rule | Written by | Checked by |
|---|---|---|
| Description, examples, marks | User | |
| Type, pattern, limits | Tabby proposes; user changes with the dropdown and controls | Examples |
| Event conditions (SQL booleans) | Tabby; user may edit | Page: one expression, no separator, no subquery into another database, runs as a bounded `SELECT` |
| The rule's SQL | Compiler, from the spec | Examples, then recent events |
| Saving, views | Page | Create succeeds, then previous revision dropped |

### 2.4 Compiling a spec

Each type has one SQL template. The "Status" column says what was run on the demo workspace (Timeplus 3.4.1) against the real `ag` streams. "Streaming" means it ran as a streaming query from the earliest event and returned rows.

| Type | Template | Status |
|---|---|---|
| One event | `SELECT ... FROM cim_event WHERE <A>` | The shape of today's rule views |
| Sequence | `hop` window per session, `HAVING sequence_match('(?1)(?t<=N)(?2)')(time, <A>, <B>)` | Streaming with `tumble`: returned rows. Not yet run with `hop` |
| Missing | as sequence, `count_if(<A>) > 0 AND NOT sequence_match(...)` | Not run; built from the verified parts |
| Repeat, staged | per session, each event becomes a letter (`multi_if(<A>,'A',<B>,'B','.')`), letters joined in order, `match(s, 'A{3,}')` | Streaming over a `session` window: returned rows |
| Fixed window | `tumble`, `count()` or `sum()`, `HAVING value >= limit` | Streaming: returned rows |
| Sliding window | `hop`, same | Streaming: returned rows (over `agentguard_cim_metrics`) |
| Spike | `tumble` in a subquery, then `lag(value) OVER (PARTITION BY session_id)` | Streaming: returned rows |
| Burst | `session(stream, time, pause)`, `PARTITION BY session_id` | Streaming: returned rows |
| Running total | `GROUP BY session_id ... HAVING ... EMIT PERIODIC` | Streaming: returned rows |

Every compiled rule writes the same columns into `agentguard_security_events`, plus what a multi-event detection needs: the window or the first and last event time, the measured value, and the evidence of each event that took part.

### 2.5 An option: events as reusable signals

"Credential file read" appears in three of the example rules. Instead of repeating its condition in three views, each event definition could be saved once and emit a **signal** row (`rule event id, session, time, evidence`) into one stream; pattern rules would then read signals, not raw events.

```mermaid
flowchart LR
  E[("cim_event")] --> SIG["one view per event definition"]
  SIG --> SS[("agentguard_signals")]
  SS --> PAT["one view per pattern rule"]
  PAT --> S[("agentguard_security_events")]
```

- For: each condition is evaluated once per event however many rules use it; events become a shared library; it matches the direction in #86 ("separate signals from threats": `info` and `low` signals feed correlation rules).
- Against: one more stream and one more hop of latency; a single-event rule becomes two views; editing a shared event affects every rule that uses it, so the page must show where an event is used and rerun those rules' examples.

Recommendation: start without it (each rule view carries its own conditions), keep event definitions as separate records from day one so the move is possible.

### 2.6 The test bench

Three kinds of query, all issued by the page; none goes through the assistant.

**Examples.** An example is a short list of events with gaps. The page turns it into literal rows and runs the compiled rule over them.

- Verified: a `tumble` over a named CTE of literal rows works in a bounded query, as do `sequence_match` and the letter string over literal rows.
- Verified limits: a window over an inline subquery is rejected (it needs a name), and **a session window is rejected in a bounded query** ("Session window can only work with streaming query").
- Consequence: examples for the burst type, and for repeat and staged if they are compiled on a session window, cannot be checked with a bounded query over literals. Two ways out: compile repeat and staged on a `hop` window instead (bounded and streaming both work), and check burst examples through a scratch stream (`agentguard_rule_test_events`: the page inserts the example rows under a run id, runs the rule as a streaming query from the earliest row, and stops it when the rows are in). The second is not tried yet.

**Recent events.** The compiled rule over stored history for the chosen period, bounded and limited, plus the relaxed version for near misses. For session windows this must be a streaming query from the earliest event that the page stops; that form ran on the demo.

**The picture.** For event types, one query returns `(session, time, letter, evidence)` for sessions that have at least one lettered event, capped at N sessions. For measured types, one query returns `(session, window, value)`.

Cost control: the period is a choice (24 hours, 7 days), every query is limited, and the page shows how much was scanned.

### 2.7 The assistant contract

- **One conversation per rule**, as #89 found; its id is stored with the rule. The page says that the text is kept.
- **Request:** the description, the examples, the column list of the event stream, the catalog of types with the spec format, and the current spec when revising. Not sent: events from the workspace.
- **Answer:** JSON with the spec, the *reading* (phrase to part), at most one clarifying *question* with two answers, and a one-line summary of what changed. The page parses defensively and retries once, as the answer format is by instruction only.
- **Revise:** triggered by a failing example. The message carries the failing example and its verdict; the answer is a new spec. The page recompiles, reruns all examples, and shows what changed.
- **Read only:** the request tells the assistant not to write and not to query stored events. As #89 notes this is an instruction, not a guarantee, until the agent API has a restricted mode.
- **A skill** carries the schema, the tool-input shapes, the escaping rule, the type catalog and worked examples, so the request does not have to.

### 2.8 Saving and running

```mermaid
sequenceDiagram
  participant U as User
  participant P as Rule page
  participant DB as Timeplus
  U->>P: Save (shadow or enabled)
  P->>P: all examples pass?
  P->>DB: bounded SELECT with the compiled rule (dry run)
  P->>DB: INSERT revision N into agentguard_rules
  P->>DB: CREATE MATERIALIZED VIEW mv_rule_ID_rN
  DB-->>P: created, or an error
  P->>DB: DROP mv_rule_ID_r(N-1)
  P->>DB: INSERT status of revision N (running)
```

- A failed create leaves the previous revision running; the new revision is recorded as failed with the error.
- A new view evaluates events from the moment it is created. Replaying history into a new rule is a separate, explicit action.
- **States:** draft (record only, no view), shadow (view runs, matches recorded, no threat), enabled, paused (view paused with `SYSTEM PAUSE`).
- **Shadow** is new in this design. Simplest form: a `mode` column on `agentguard_security_events`, and `mv_threats` ignores rows in shadow mode. It gives a new rule a trial period on live data and gives the list its "in shadow for 3 days" note.

### 2.9 Rule record

Reuse `agentguard_rules` (it exists and is empty on the demo). One row per revision.

| Column | Notes |
|---|---|
| `rule_id`, `revision`, `name`, `description` | existing |
| `severity`, `category`, `enabled` | existing; `info` and `low` do not become threats |
| `state` | new: draft, shadow, enabled, paused, failed |
| `pattern_type`, `spec_json` | new: the spec of section 2.2 |
| `examples_json` | new: must fire / must not fire sequences |
| `rendered_sql` | existing: what the compiler produced, for audit |
| `conversation_id` | new: the Tabby conversation |
| `updated_by`, `updated_at`, `update_reason` | existing |

### 2.10 Health

- Detections over time, hit rate, top sessions and tools: bounded queries over `agentguard_security_events` grouped by rule.
- **Fires on almost everything:** hit rate against all events of the kinds the rule reads, over a threshold.
- **Never fires:** no detection in the period. To tell rare from broken, **rerun the rule's examples** when the page opens and after an app upgrade; a rule whose examples fail is broken whatever its count.
- View status (running, paused, failed) from the system tables.

### 2.11 Permissions and audit

As in #89: saving creates and drops views, so it needs a role with DDL in the app database; other users get the page read-only (list, health, test bench without save). Every revision row is the audit trail: who, when, why, and the exact SQL.

---

## 3. What was checked on the demo

Read-only queries on the release demo (Timeplus 3.4.1), 2026-11-28 and 29. No view was created and nothing was written.

- All the constructs in section 2.4 marked "streaming" ran against the real streams and returned rows.
- Real sessions read as letter strings (`BBBBBBBFFBBBB...`), and a regular expression over them works.
- `sequence_match`, `sequence_count`, `window_funnel`, `lag`, `lags` exist.
- `lag(...) OVER (PARTITION BY ... ORDER BY ...)` is rejected; partition-only windows are accepted.
- Baseline for limits: tool calls per session per minute have a median of 3, a 95th percentile of 10 and a maximum of 27.

Risks found:

| Risk | Detail |
|---|---|
| Order within one second | The sequence queries passed `to_datetime(event_time)`, which has whole seconds. A tool result and the next call often land in the same second, where their order is not defined. Whether `sequence_match` accepts `datetime64` directly was not tried. |
| Order inside the letter string | In a streaming query `group_array` follows arrival order. Sorting by event time inside the aggregate worked in a bounded query; it needs a check in a view. |
| Session window length | Six of seven bursts were exactly five times the pause long, so a long burst appears to be cut unless a maximum length is set. Inferred from results, not confirmed in the documentation. |
| Session window with start and end conditions | Accepted, but the windows it returned did not look like turns. "Per turn" rules need this. |
| Windows that straddle | A fixed window can split a burst in two; the editor says so and offers the sliding window. |
| Running total firing once | `HAVING` on a running aggregate emits on every period after the limit is passed. Firing only at the crossing needs a design. |
| Cost | One view per rule, some with windows over every session. Tens of rules are assumed; the cost was not measured. |

## 4. Open questions

1. Shadow mode storage: a `mode` column on security events, or a separate stream.
2. Scope beyond "same session": same turn, and across sessions for one agent or deployment.
3. How examples are checked for session-window rules (section 2.6).
4. Whether repeat and staged compile on `hop` or `session` windows.
5. Events as reusable signals (section 2.5): now, later, or not.
6. The questions already in #89: permissions, page-created views across upgrade and uninstall, bounding what Tabby reads, shipping the skill.

## 5. Suggested steps

These extend the steps in #89.

1. Rule record with `spec_json` and `examples_json`; compiler for the one-event type; per-rule views. Convert the rules of #88.
2. Rules list, read-only, with health.
3. Test bench for one-event rules: examples on literal rows, recent events, mark as false alarm.
4. Save, shadow, enable, revisions, permissions.
5. Assistant: description to spec, reading, question, revise loop.
6. Event-order types (sequence, repeat, staged, missing): compiler templates, the session-row view, near misses, multi-event examples.
7. Measured types (fixed, sliding, spike, burst, running total): templates and the window view.
8. Decide on signals (section 2.5) once several rules share events.

## Sources for the UX decisions

- Elastic AI rule creation: chat beside the rule form, validated query, preview on your data.
- Panther AI Detection Builder: generated rule with tests, a diff to accept, no save with failing tests.
- LimaCharlie: match and non-match tests stored in the rule.
- SQLucid and related research: step-by-step explanations tied to the query.
- Sigma correlations, Elastic EQL, Panther correlation rules, Google SecOps YARA-L: the shapes of multi-event rules.
- (s|qu)eries: a pattern drawn as blocks, with result counts on each block.
