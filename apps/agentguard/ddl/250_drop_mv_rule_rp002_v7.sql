-- The rule framework (timeplus-io/apps#198) replaces the rules of 0.22: this view (Sensitive data of 0.22, tool calls) is dropped.
DROP VIEW IF EXISTS {{ .DB }}.mv_rule_rp002_v7
