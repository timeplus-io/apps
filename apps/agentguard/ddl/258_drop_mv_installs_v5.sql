-- The rule framework (timeplus-io/apps#198) replaces the rules of 0.22: this view (the install inventory of Supply chain of 0.22) is dropped.
DROP VIEW IF EXISTS {{ .DB }}.mv_installs_v5
