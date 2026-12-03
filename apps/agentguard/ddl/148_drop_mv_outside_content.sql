-- mv_outside_content_v2 replaces mv_outside_content: it carries the ids of the events a row was made from
-- (timeplus-io/apps#124). Dropped after the new view exists.
DROP VIEW IF EXISTS {{ .DB }}.mv_outside_content
