-- The settings of the rules of 0.22 (timeplus-io/apps#198): rp-001..rp-004 are rules of the framework now, set as
-- rows of agentguard_rule_row; nothing reads their rows of agentguard_rule_config any more. Runs after ddl/217
-- has moved the lists every rule shares to rule_id 'shared', which the framework still reads.
DELETE FROM {{ .DB }}.agentguard_rule_config WHERE rule_id IN ('rp-001', 'rp-002', 'rp-003', 'rp-004')
