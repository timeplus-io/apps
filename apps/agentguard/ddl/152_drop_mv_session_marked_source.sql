-- mv_session_marked_source_v2 replaces mv_session_marked_source: it carries the ids of the events a row was made from
-- (timeplus-io/apps#124). Dropped after the new view exists.
DROP VIEW IF EXISTS {{ .DB }}.mv_session_marked_source
