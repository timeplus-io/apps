-- The threats: one row per agent, session and rule with a finding that needs a look (Critical or Warning), and
-- the status a person gives it. Info findings are left out: the rule framework (timeplus-io/apps#198) records
-- one for every risky action after outside content.
CREATE MATERIALIZED VIEW IF NOT EXISTS {{ .DB }}.mv_threats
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
WHERE severity IN ('critical', 'warning')
SETTINGS seek_to = 'earliest'
