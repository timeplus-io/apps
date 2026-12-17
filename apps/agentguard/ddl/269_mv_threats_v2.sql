-- The threats: one row per agent, session and rule with a finding that needs a look (Critical or Warning), and
-- the status a person gives it. Replaces mv_threats (ddl/030, dropped by ddl/260), which also took Info
-- findings: the rule framework (timeplus-io/apps#198) records an Info finding for every risky action after
-- outside content. It reads from the earliest, so it takes only the framework's findings (row_id != ''): the
-- findings of the rules of 0.22 that ddl/261 deleted are still in the stream's log, which a DELETE does not touch.
CREATE MATERIALIZED VIEW IF NOT EXISTS {{ .DB }}.mv_threats_v2
INTO {{ .DB }}.agentguard_threats
AS SELECT
    agent_id,
    deployment_id,
    session_id,
    rule_id,
    rule_name,
    severity,
    detected_at AS last_seen
FROM {{ .DB }}.agentguard_security_events
WHERE row_id != '' AND severity IN ('critical', 'warning')
SETTINGS seek_to = 'earliest'
