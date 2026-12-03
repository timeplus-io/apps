-- mv_rule_rp001_v5 replaces mv_rule_rp001_v4: it carries the ids of the events a row was made from
-- (timeplus-io/apps#124). Dropped after the new view exists.
DROP VIEW IF EXISTS {{ .DB }}.mv_rule_rp001_v4
