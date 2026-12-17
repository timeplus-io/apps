-- The rule framework (timeplus-io/apps#198) replaces the rules of 0.22: this view (the secret flows of Sensitive data of 0.22) is dropped.
DROP VIEW IF EXISTS {{ .DB }}.mv_secret_flows_v2
