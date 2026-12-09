-- rp-002 (timeplus-io/apps#165): the commands that send are the shared list "Sends data out"
-- (rule_id 'shared', key role_send), which Injection chains reads too. A command a user added to
-- rp-002's own list before 0.21.0 is moved there, as a pattern.
INSERT INTO {{ .DB }}.agentguard_rule_config (rule_id, key, value, value_num, value_text, form, note, updated_by)
SELECT 'shared', 'role_send', value, 0, '', 'pattern', note, updated_by
FROM table({{ .DB }}.agentguard_rule_config)
WHERE rule_id = 'rp-002' AND key = 'egress_command' AND updated_by != 'install' AND enabled AND scope = '*'
  AND ('shared', 'role_send', value) NOT IN (SELECT rule_id, key, value FROM table({{ .DB }}.agentguard_rule_config) WHERE scope = '*')
