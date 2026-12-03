-- A tier of rp-003 is on or off. Installations seeded with a response as the tier's text (block,
-- ask, alert) get 'on'; a tier that was switched off stays off.
INSERT INTO {{ .DB }}.agentguard_rule_config (rule_id, key, value, value_num, value_text, scope, enabled, note, revision, updated_by)
SELECT rule_id, key, value, value_num, 'on', scope, enabled, note, revision + 1, 'install'
FROM table({{ .DB }}.agentguard_rule_config)
WHERE rule_id = 'rp-003' AND key = 'tier' AND value_text IN ('block', 'ask', 'alert')
