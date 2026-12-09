-- rp-002 (timeplus-io/apps#165): its own list of commands that send, egress_command, is no longer
-- read; the shared list "Sends data out" (rule_id 'shared', role_send) is, and ddl/191 moved the
-- commands a user had added to it. The rows are switched off, so the page does not show a list
-- that does nothing.
INSERT INTO {{ .DB }}.agentguard_rule_config (rule_id, key, value, value_num, value_text, form, scope, enabled, note, revision, updated_by)
SELECT rule_id, key, value, value_num, value_text, form, scope, false, note, revision + 1, 'install'
FROM table({{ .DB }}.agentguard_rule_config)
WHERE rule_id = 'rp-002' AND key = 'egress_command' AND enabled
