-- mv_rule_rp003_v3 wrote a response (block, ask) into each finding. The app raises alerts and stops no
-- agent, so mv_rule_rp003_v4 replaces it without one; dropped after the new view exists.
DROP VIEW IF EXISTS {{ .DB }}.mv_rule_rp003_v3
