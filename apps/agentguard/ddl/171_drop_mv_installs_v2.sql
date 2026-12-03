-- mv_installs_v3 replaces mv_installs_v2 (the version of a docker image). Dropped after the new
-- view exists.
DROP VIEW IF EXISTS {{ .DB }}.mv_installs_v2
