-- task_rule_config_current does not copy the shared lists into each rule. task_rule_config_current_v2
-- replaces it and writes the same stream; the old one is dropped first, so that the two never write
-- it by turns.
DROP TASK IF EXISTS {{ .DB }}.task_rule_config_current
