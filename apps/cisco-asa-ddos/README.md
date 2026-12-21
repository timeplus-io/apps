# Cisco ASA DDoS Detection Demo

Real-time DDoS detection from simulated Cisco ASA firewall logs. Generates background traffic and a controllable attack stream, parses raw syslog into structured fields, then applies dynamic per-IP baselines (overall and hourly) to flag spike ratios in real time.

**Needs mutable streams.** The app creates mutable streams, so the manifest declares `features: [mutable_stream]`. On an engine without them (today open-source Proton; they are in Timeplus Enterprise) the app server refuses it before creating anything. See [Requirements](../../readme.md#requirements).

## How it works

Random streams produce background syslog traffic and attacker traffic at configurable rates. A parser MV extracts structured fields from raw ASA logs. Two mutable streams hold per-source-IP baselines — one overall, one hourly — that the spike-detection logic compares incoming rates against. Alerts fire when a source IP's current rate exceeds its baseline by more than `spike_threshold`×.

## Build & install

**Needs Python UDF support.** The webhook alert (`send_ddos_alert`, `ddl/023_udf_send_alert.sql`) is a Python UDF, so the manifest declares `features: [python]`, and `requires: [python]` for app servers 3.5.11 to 3.5.15. On an engine build without Python (the linux/arm64 Proton image, some enterprise builds, or `enable_python_udf` off) the app server refuses the package before it creates anything, and the console marks it "Python". See [Requirements](../../readme.md#requirements).

```bash
make build
make install
```

Or from the repo root: `make build APP=cisco-asa-ddos`.

## Config

| key | default | notes |
|---|---|---|
| `alert_webhook_url` | `http://localhost/alert` | Webhook called on alert |
| `spike_threshold` | `10` | Spike multiple over baseline that triggers an alert |
| `attacker_src_ip` | `203.0.113.67` | Source IP for the simulated attacker |
| `background_eps` | `100` | Background traffic rate (events/sec, many random IPs) |
| `sim_normal_eps` | `5` | Attacker IP baseline rate (events/sec) |
| `sim_attack_eps` | `500` | Attack burst rate (events/sec) when attack MV is resumed |
| `retention_hours` | `4` | TTL on traffic streams |
| `logstore_retention_bytes` | `107374182` | Logstore size per stream (~100 MB) |
| `logstore_retention_ms` | `300000` | Logstore retention (5 min) |

## Dashboard

`dashboards/main.json` — spike-ratio monitoring, baseline tables, and a live traffic feed.
