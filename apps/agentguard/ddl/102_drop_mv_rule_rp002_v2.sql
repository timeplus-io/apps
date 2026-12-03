-- mv_rule_rp002_v2 matched names (`bearer `, `private key`) and, through a LIKE wildcard, random
-- letters in images. mv_rule_rp002_v3 replaces it (timeplus-io/apps#116); dropped after the new
-- view exists.
DROP VIEW IF EXISTS {{ .DB }}.mv_rule_rp002_v2
