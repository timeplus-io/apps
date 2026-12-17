-- mv_threats_v2 (ddl/269) replaces it: a threat is a finding that needs a look, Critical or Warning. The rule
-- framework (timeplus-io/apps#198) records far more Info findings than the rules of 0.22 did.
DROP VIEW IF EXISTS {{ .DB }}.mv_threats
