-- The rule framework (timeplus-io/apps#198) replaces the rules of 0.22: this view (the page open in a browser, for the outside content of 0.22) is dropped.
DROP VIEW IF EXISTS {{ .DB }}.mv_session_page
