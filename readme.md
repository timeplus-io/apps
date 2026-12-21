# Timeplus Apps

A collection of installable Timeplus apps (`.tpapp` packages). Each app bundles a streaming data pipeline — DDL SQL resources, dashboards, and optionally custom web pages — into a single zip archive.

**Browse the catalog:** **<https://timeplus-io.github.io/apps/>** — searchable index of every app with descriptions, screenshots, and direct download links.

## Apps

| App | Description | Downloads |
|-----|-------------|-----------|
| [market-data](apps/market-data/README.md) | Real-time crypto market data from Coinbase WebSocket — OHLC candlesticks, RSI, VWAP, and alpha signals | ![Downloads](https://img.shields.io/github/downloads/timeplus-io/apps/latest/market-data.tpapp?label=downloads) |
| [alpha-101](apps/alpha-101/readme.md) | Streaming demo of WorldQuant Alpha #1 and Alpha #2 over a synthetic multi-stock random feed — cross-sectional rank, lag arrays, rolling correlation, with live + backtest dashboards | ![Downloads](https://img.shields.io/github/downloads/timeplus-io/apps/latest/alpha-101.tpapp?label=downloads) |
| [github](apps/github/) | Real-time GitHub public events pipeline — hot repos, push activity, and live event feed via PyGithub | ![Downloads](https://img.shields.io/github/downloads/timeplus-io/apps/latest/github.tpapp?label=downloads) |
| [cep](apps/cep/) | Complex event processing demo — SQL-based fraud detection and JavaScript UDF pattern matching over simulated event streams | ![Downloads](https://img.shields.io/github/downloads/timeplus-io/apps/latest/cep.tpapp?label=downloads) |
| [hacker-news](apps/hacker-news/) | Continuously ingests Hacker News posts and comments via the Firebase API — trending stories, active users, and post-type distributions | ![Downloads](https://img.shields.io/github/downloads/timeplus-io/apps/latest/hacker-news.tpapp?label=downloads) |
| [invest-insights](apps/invest-insights/) | Real-time trading monitoring — order management, position tracking, continuous auction participation rate, and live P&L | ![Downloads](https://img.shields.io/github/downloads/timeplus-io/apps/latest/invest-insights.tpapp?label=downloads) |
| [cisco-asa-ddos](apps/cisco-asa-ddos/) | Real-time DDoS detection from simulated Cisco ASA firewall logs — dynamic per-IP baselines, spike detection, and webhook alerting | ![Downloads](https://img.shields.io/github/downloads/timeplus-io/apps/latest/cisco-asa-ddos.tpapp?label=downloads) |
| [game-feature-pipeline](apps/game-feature-pipeline/) | Real-time ML feature pipeline for game analytics — player actions, transactions, social engagement, and spend anomaly detection | ![Downloads](https://img.shields.io/github/downloads/timeplus-io/apps/latest/game-feature-pipeline.tpapp?label=downloads) |
| [agentguard](apps/agentguard/README.md) | AgentGuard core telemetry pipeline for AI coding agents (Claude Code, OpenClaw, Hermes, OTLP) — OTLP input, CIM normalization, per-call token metrics, threats, and four Core Protection detection rules, plus Agent Rooms 3D, a live 3D view of agent sessions | ![Downloads](https://img.shields.io/github/downloads/timeplus-io/apps/latest/agentguard.tpapp?label=downloads) |

## Requirements

- A Timeplus instance whose app server installs `.tpapp` packages (custom UIs need app server 3.5.2 or later).
- **Engine features, for some apps.** An app's manifest lists the engine features it needs in `features:`; the app server checks each one against its engine and refuses the app up front, before creating anything, when one is missing. The catalog shows each feature by name ("Python", "Mutable stream"), with the reason in its tooltip.
  - `python`: Python UDF support (aws-cost, bluesky, cisco-asa-ddos, game-feature-pipeline, github, hacker-news, market-data, ocsf, taxi-fleet). Whether an engine has it depends on the build and platform, not the edition: the linux/arm64 Proton image ships without it ([timeplus-io/proton#1256](https://github.com/timeplus-io/proton/issues/1256)); on Apple silicon run the linux/amd64 image under Rosetta until that is fixed (`make run_timeplus` does). Some enterprise builds turn Python off, and `enable_python_udf` can disable it. These apps also keep `requires: [python]`, which app servers 3.5.11 to 3.5.15 read instead of `features`.
  - `mutable_stream`: mutable streams (agentguard, alpha-101, aws-cost, bluesky, cisco-asa-ddos, geo-ip-lookup, invest-insights, market-data, taxi-fleet). Today they are in Timeplus Enterprise and not in open-source Proton; the app server decides, so these apps need no change when Proton gains them.

  `features` needs an app server with [timeplus-io/neutron#2420](https://github.com/timeplus-io/neutron/issues/2420) ([#2436](https://github.com/timeplus-io/neutron/pull/2436)); an older one ignores it, and an app with a mutable stream then fails at install on an engine without them. cep needs no engine feature.

## Build & Install

```bash
# Build an app (default: market-data)
make build APP=<name>

# Build and install to a local Timeplus instance
make install APP=<name>

# Override the target instance
make install APP=<name> NEUTRON_URL=http://my-host:8000 TENANT=my-tenant
```

## Adding a New App

1. Create `apps/<your-app>/` with `manifest.yaml`, `ddl/`, and `dashboards/`
2. Copy the `Makefile` from an existing app and update `APP_NAME`
   (for an app with its own web page, copy `apps/agentguard/Makefile` and see [skill/references/custom-ui.md](skill/references/custom-ui.md); custom UIs need Timeplus app server 3.5.2 or later)
3. Run `make build APP=<your-app>` from the repo root
