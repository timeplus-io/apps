-- rp-003 and rp-001 (timeplus-io/apps#166): "Download and run" is built from lists (the programs that
-- fetch or decode, the programs that run code) and no longer from the shipped pattern that named
-- them in each rule. That pattern is switched off where nobody edited it; the lists keep the user's own.
INSERT INTO {{ .DB }}.agentguard_rule_config (rule_id, key, value, value_num, value_text, form, scope, enabled, note, revision, updated_by)
SELECT rule_id, key, value, value_num, value_text, form, scope, false, note, revision + 1, 'install'
FROM table({{ .DB }}.agentguard_rule_config)
WHERE updated_by = 'install' AND enabled AND scope = '*'
  AND ((rule_id = 'rp-003' AND key = 'pattern_download_run') OR (rule_id = 'rp-001' AND key = 'sink_install'))
  AND starts_with(value, '(^|\\| )(sudo )?(curl|wget|fetch|nc|ncat|base64|xxd|openssl|dig|nslookup')
