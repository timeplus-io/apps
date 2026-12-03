-- mv_rule_rp003_v2 reported every shell call by its tool name. mv_rule_rp003_v3 replaces it
-- (timeplus-io/apps#118). It is dropped after the new view exists, so an upgrade that fails
-- half-way leaves the old rule running.
DROP VIEW IF EXISTS {{ .DB }}.mv_rule_rp003_v2
