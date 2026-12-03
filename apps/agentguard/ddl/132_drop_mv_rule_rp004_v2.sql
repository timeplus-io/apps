-- mv_rule_rp004_v2 wrote a response (block, ask) into each finding. The app raises alerts and stops no
-- agent, so mv_rule_rp004_v3 replaces it without one; dropped after the new view exists.
DROP VIEW IF EXISTS {{ .DB }}.mv_rule_rp004_v2
