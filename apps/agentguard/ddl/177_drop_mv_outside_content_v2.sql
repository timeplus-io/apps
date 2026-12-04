-- mv_outside_content_v3 replaces mv_outside_content_v2: the reference of a row comes from the part
-- of the call that made it outside content, and calls that read nothing are left out
-- (timeplus-io/apps#141). Dropped after the new view exists.
DROP VIEW IF EXISTS {{ .DB }}.mv_outside_content_v2
