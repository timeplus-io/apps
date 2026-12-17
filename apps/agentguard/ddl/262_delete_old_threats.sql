-- The threats rolled up from the findings of the rules of 0.22 (timeplus-io/apps#198). All of them go: mv_threats
-- is dropped before this (ddl/260), and mv_threats_v2 (ddl/269) rolls the threats up again from the
-- framework's findings.
DELETE FROM {{ .DB }}.agentguard_threats WHERE true
