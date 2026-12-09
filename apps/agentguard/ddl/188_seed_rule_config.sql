-- Adds the shipped settings a deployment does not have yet (timeplus-io/apps#162). A row that is
-- there is left alone: an edited value keeps the edit, and a value the user deleted (kept with
-- enabled = false) does not come back. A value a new version brings is added, and the page marks it
-- as new once.
INSERT INTO {{ .DB }}.agentguard_rule_config (rule_id, key, value, value_num, value_text, form, note, enabled, updated_by)
SELECT rule_id, key, value, value_num, value_text, form, note, enabled, 'install'
FROM table({{ .DB }}.agentguard_rule_defaults)
WHERE (rule_id, key, value) NOT IN (SELECT rule_id, key, value FROM table({{ .DB }}.agentguard_rule_config) WHERE scope = '*')
