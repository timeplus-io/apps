-- The rule framework (timeplus-io/apps#198) replaces the rules of 0.22: this view (the outside content Injection chains of 0.22 read) is dropped.
DROP VIEW IF EXISTS {{ .DB }}.mv_outside_content_v4
