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
- **Python UDF support in the engine, for some apps.** An app that declares `requires: [python]` or `python_packages` (aws-cost, bluesky, cisco-asa-ddos, game-feature-pipeline, github, hacker-news, market-data, ocsf, taxi-fleet) needs an engine build with Python UDFs. Whether it has them depends on the build and platform, not the edition: the linux/arm64 Proton image ships without them ([timeplus-io/proton#1256](https://github.com/timeplus-io/proton/issues/1256)); on Apple silicon run the linux/amd64 image under Rosetta until that is fixed (`make run_timeplus` does). Some enterprise builds turn Python off, and `enable_python_udf` can disable it. The app server refuses such an app up front on an engine without Python, and the catalog marks it "Requires Python".
- **The enterprise edition, for some apps.** An app that declares `editions: [enterprise]` (agentguard, alpha-101, aws-cost, bluesky, cisco-asa-ddos, geo-ip-lookup, invest-insights, market-data, taxi-fleet) creates mutable streams, which only the enterprise edition of the engine has. An app server with [timeplus-io/neutron#2420](https://github.com/timeplus-io/neutron/issues/2420) and [#2421](https://github.com/timeplus-io/neutron/issues/2421) marks such an app unsupported on another edition and refuses to install it; older app servers ignore the declaration and the install fails at the first mutable stream. cep, game-feature-pipeline, github, hacker-news and ocsf run on every edition.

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
