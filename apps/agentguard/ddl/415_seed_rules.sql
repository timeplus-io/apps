-- Generated from rules/rules.mjs by `make seeds`. Edit the source, not this file.
INSERT INTO {{ .DB }}.agentguard_rule (rule_id, name, description, shipped, enabled, updated_by)
SELECT s.1, s.2, s.3, true, true, 'install'
FROM (SELECT array_join([
    ('rp-001', 'Injection chains', 'The agent takes a risky action within 10 minutes after it read outside content.'),
    ('rp-002', 'Sensitive data', 'A secret appears in an event, graded by where it goes.'),
    ('rp-003', 'Dangerous commands', 'The agent takes an action that gains, keeps or misuses power on the machine.'),
    ('rp-004', 'Supply chain', 'The agent installs something, graded by what it is and where it comes from.')
  ]) AS s)
