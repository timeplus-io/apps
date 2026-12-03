-- mv_rule_rp004 matched install commands anywhere in the raw tool input, mentions included.
-- mv_rule_rp004_v2 replaces it (timeplus-io/apps#119); dropped after the new view exists.
DROP VIEW IF EXISTS {{ .DB }}.mv_rule_rp004
