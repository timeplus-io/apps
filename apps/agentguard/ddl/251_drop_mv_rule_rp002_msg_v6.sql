-- The rule framework (timeplus-io/apps#198) replaces the rules of 0.22: this view (Sensitive data of 0.22, messages) is dropped.
DROP VIEW IF EXISTS {{ .DB }}.mv_rule_rp002_msg_v6
