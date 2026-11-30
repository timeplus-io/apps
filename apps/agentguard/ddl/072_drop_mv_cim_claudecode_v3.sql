-- Removes the view an install of 0.8.0 to 0.12.2 has; mv_cim_claudecode_v4 replaces it (#80).
-- Nothing to do on a fresh install.
DROP VIEW IF EXISTS {{ .DB }}.mv_cim_claudecode_v3
