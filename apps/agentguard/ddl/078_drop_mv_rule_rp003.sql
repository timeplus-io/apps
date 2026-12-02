-- Removes the view an install of 0.15.3 or earlier has; mv_rule_rp003_v2 replaces it (#113).
-- Nothing to do on a fresh install.
DROP VIEW IF EXISTS {{ .DB }}.mv_rule_rp003
