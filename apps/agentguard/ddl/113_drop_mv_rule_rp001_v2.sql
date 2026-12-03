-- mv_rule_rp001_v2 matched phrases in what the user typed. mv_rule_rp001_v3 replaces it
-- (timeplus-io/apps#115); dropped after the new view exists.
DROP VIEW IF EXISTS {{ .DB }}.mv_rule_rp001_v2
