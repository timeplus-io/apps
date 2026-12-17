-- The rule framework (timeplus-io/apps#198) replaces the rules of 0.22: this view (the source of each session, for the rules of 0.22) is dropped.
DROP VIEW IF EXISTS {{ .DB }}.mv_session_source_v2
