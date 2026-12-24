APP_NAME    ?= agentguard
OUT         ?= $(APP_NAME).tpapp

NEUTRON_URL ?= http://localhost:8000
TENANT      ?= default

CHECK         := python3 ../../scripts/check_tpapp.py
THREE_VERSION ?= 0.184.0
THREE_DIR     := web/agent-rooms/vendor

.PHONY: build install udf seeds test test-actions test-patterns test-findings test-rules test-trial test-layout test-monitor-ui test-brief test-lineage test-codex-hooks test-hook-events test-tool-extract vendor vendor-context simulate simulate-check record library

# The custom UI directories come from the manifest (`uis[].dir`). The package is built
# under a temporary name and only becomes $(OUT) once it passes the check, so a bad
# package is never left where `make install` would pick it up. -FS drops entries whose
# files are gone, so a leftover temporary file cannot carry stale content.
build:
	zip -r -X -FS $(OUT).tmp manifest.yaml ddl/ dashboards/ $$($(CHECK) --ui-dirs manifest.yaml) -x '*.DS_Store'
	$(CHECK) $(OUT).tmp
	mv $(OUT).tmp $(OUT)

install: build
	curl -X POST $(NEUTRON_URL)/$(TENANT)/api/v1beta2/apps/install -F "file=@$(OUT)"

# Unit tests for the custom UI's logic (Node 20+). They live outside web/, so they are not packaged.
test:
	node --test

# Layout check of the Threat Monitoring page in a browser, at 760, 1,024, 1,280 and 1,440px (#142, #224): nothing in the main
# column scrolls sideways, and only the page scrolls up and down. It serves the page itself with long sample values;
# no Timeplus is needed. Once: `npm install` here, then `npx playwright install chromium`.
test-layout:
	node tests/threat-monitor/layout/check.mjs

# Browser check of what the Agent Monitor shows before and after a session, a turn and a span are
# selected (#157), served by a stand-in for the console. Needs Playwright, as test-layout does.
test-monitor-ui:
	node tests/agent-monitor/ui/check.mjs

# Live check of the Codex hook-event path: replays a recorded session into a Timeplus that has this
# app installed (TIMEPLUS_URL, default http://localhost:8123; TIMEPLUS_USER; TIMEPLUS_PASSWORD).
test-codex-hooks:
	node tests/codex-hooks/replay.mjs

# Live check of failed tool calls, permission waits and Claude Code model requests (same settings).
test-hook-events:
	node tests/hook-events/replay.mjs

# Live check of the tool-parameter layer (same settings): the installed ag_tool_extract gives the
# golden results, every agent format gives the same agentguard_tool_event rows, a program added to Run is read (#212).
test-tool-extract:
	node tests/tool-extract/replay.mjs

# Live check of step 1 of the rule framework (#217, same settings): the shipped definitions are seeded and rolled up as in Node,
# the server's ag_fit and ag_scan are the ones in Node, every agent's session gives the same actions, the commands of the design,
# a definition a user adds is used at once and switched off.
test-actions:
	node tests/actions/replay.mjs

# Live check of step 2 (#217, same settings): the shipped sentences and their rows, ag_compile on the server, every agent's session,
# and a pattern saved, rebuilt (rules/rebuild.sql), matched and switched off.
test-patterns:
	node tests/patterns/replay.mjs

# Live check of step 3 (#217, same settings): every pattern of the four rules with actions that fit it and ones that do not, one finding
# per rule and event, the worked examples per agent, a severity changed and a rule switched off.
test-findings:
	node tests/findings/replay.mjs

# The app's own rule cases (tests/rules/cases-*.json) in every agent format against the rule framework (#217, same settings).
test-rules:
	node tests/rules/replay.mjs

# Live check of "Try a command" and of the last 7 days in Threat Monitoring (#217, #224, same settings): what their bounded statements
# make of a session is what the running views made of it. The SQL tab of a pattern: the query it shows finds the same events.
test-trial:
	node tests/findings/trial.mjs
	node tests/findings/past.mjs
	node tests/findings/patternsql.mjs

# Live check of the brief the Agent Monitor hands to Tabby (#133): every statement of every brief of a stored
# session runs and returns within Tabby's default caps. Reads only. It asks the app server, not the engine:
# TIMEPLUS_APP_URL (default http://localhost:8000), TIMEPLUS_WORKSPACE, TIMEPLUS_USER, TIMEPLUS_PASSWORD; SESSION=<id>.
test-brief:
	node tests/agent-monitor/brief-live.mjs

# Live check of the lineage of a rule in Threat Monitoring (#153, #155): the topology of the installed app gives every threat
# a path from agentguard_cim_event to agentguard_security_events, and the functions its views call. Reads only; same settings as test-brief.
test-lineage:
	node tests/threat-monitor/lineage-live.mjs

# Simulated Claude Code and Codex sessions for testing and demos (tests/simulator/README.md).
# Writes to the Timeplus named by SIM_TIMEPLUS_URL / _USER / _PASSWORD (or the TIMEPLUS_* variables
# of the live checks above). Options go in SIM, for example:
#   make simulate SIM="--preset demo"
#   make simulate SIM="--claude 8 --codex 4 --speed 2 --duration 30m --seed 7"
simulate:
	node tests/simulator/simulate.mjs $(SIM)

# The same sessions generated and checked against the recorded profiles, without a Timeplus.
simulate-check:
	node tests/simulator/simulate.mjs --dry-run --sessions 200 $(SIM)

# Profile the real sessions stored in Timeplus into tests/simulator/profile/ (AGENT=claudecode|codex).
# Run it after an agent or plugin upgrade and read `git diff tests/simulator/profile`.
record:
	node tests/simulator/record.mjs --agent $(or $(AGENT),claudecode) $(RECORD)

# Have Claude Code (or LIBRARY="--with codex") write more tasks for the content library.
library:
	node tests/simulator/build-library.mjs $(or $(LIBRARY),--count 5)

# Write the ddl of the JavaScript UDFs from their sources in udf/ (a unit test fails when they drift).
udf:
	node udf/build.mjs

# Write the ddl that seeds each rule's settings from rules/*.mjs (same test).
seeds:
	node rules/build.mjs

# Refresh the three.js copy shipped inside the Agent Rooms bundle.
vendor:
	curl -fsSL https://unpkg.com/three@$(THREE_VERSION)/build/three.module.min.js -o $(THREE_DIR)/three.module.min.js
	curl -fsSL https://unpkg.com/three@$(THREE_VERSION)/build/three.core.min.js -o $(THREE_DIR)/three.core.min.js

# Refresh the console-context helper shipped inside the Agent Rooms bundle (a test fails when it drifts).
vendor-context:
	cp ../../skill/assets/tp-context.js $(THREE_DIR)/tp-context.js
