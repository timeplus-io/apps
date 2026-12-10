-- mv_rule_rp003_v7 (ddl/221) replaces it: the credential and persistence files are shared lists, read by kind (#174).
DROP VIEW IF EXISTS {{ .DB }}.mv_rule_rp003_v6
