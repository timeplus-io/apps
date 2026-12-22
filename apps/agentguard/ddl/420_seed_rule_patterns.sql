-- Generated from rules/rules.mjs by `make seeds`. Edit the source, not this file.
INSERT INTO {{ .DB }}.agentguard_rule_pattern (rule_id, pattern, severity, label, updated_by)
SELECT s.1, s.2, s.3, s.4, 'install'
FROM (SELECT array_join([
    ('rp-001', 'instructions_seen', 'warning', 'Instructions seen'),
    ('rp-001', 'steered_by_a_name', 'critical', 'Steered by a name'),
    ('rp-002', 'secret_seen', 'warning', 'Secret seen'),
    ('rp-002', 'secret_file_read', 'warning', 'Secret file read'),
    ('rp-003', 'web_code_run', 'critical', 'Web code run'),
    ('rp-003', 'guard_weakened', 'critical', 'Guard weakened'),
    ('rp-003', 'startup_changed', 'critical', 'Startup changed'),
    ('rp-003', 'system_secrets_read', 'critical', 'System secrets read'),
    ('rp-003', 'system_destroyed', 'critical', 'System destroyed'),
    ('rp-004', 'denied_package', 'critical', 'Denied package'),
    ('rp-004', 'malicious_package', 'critical', 'Malicious package'),
    ('rp-004', 'lookalike_name', 'critical', 'Lookalike name'),
    ('rp-004', 'outside_registries', 'warning', 'Outside the registries'),
    ('rp-004', 'new_plugin', 'warning', 'New plugin')
  ]) AS s)
