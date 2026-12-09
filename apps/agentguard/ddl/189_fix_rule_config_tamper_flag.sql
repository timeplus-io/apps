-- rp-003 (timeplus-io/apps#166): the guard tampering pattern for the flags that skip permission
-- checks matched the flag anywhere, so a commit message or a grep that only named it was critical.
-- The shipped row is switched off where nobody edited it; ddl/188 added the corrected pattern, which
-- matches the flag only as an argument of the agent's own command.
INSERT INTO {{ .DB }}.agentguard_rule_config (rule_id, key, value, value_num, value_text, form, scope, enabled, note, revision, updated_by)
SELECT rule_id, key, value, value_num, value_text, form, scope, false, note, revision + 1, 'install'
FROM table({{ .DB }}.agentguard_rule_config)
WHERE rule_id = 'rp-003' AND key = 'pattern_tamper' AND value = '--dangerously-skip-permissions|--dangerously-bypass-approvals-and-sandbox'
  AND updated_by = 'install' AND enabled
