-- Generated from rules/rules.mjs by `make seeds`. Edit the source, not this file.
-- A row a deployment has is left alone: a changed severity, or a row set to off, stays. A row a new version brings is added.
INSERT INTO {{ .DB }}.agentguard_rule_row (subject, rule_id, row_id, label, b_actions, link, named_by_content, b_where, severity, updated_by)
SELECT s.1, s.2, s.3, s.4, s.5, s.6, s.7, s.8, s.9, 'install'
FROM (SELECT array_join([
    ('after_instructions', 'rp-001', 'steered_instructions', 'Steered by instructions', cast(['install', 'send', 'read_secrets', 'change_startup', 'weaken_guard', 'destroy'], 'array(string)'), '', false, map_from_arrays([], []), 'critical'),
    ('after_outside_content', 'rp-001', 'steered_named', 'Steered by a name', cast(['install', 'send', 'read_secrets', 'change_startup', 'weaken_guard', 'destroy'], 'array(string)'), '', true, map_from_arrays([], []), 'critical'),
    ('after_instructions', 'rp-001', 'steered_public', 'Steered, public', cast(['post', 'push'], 'array(string)'), '', false, map_from_arrays([], []), 'warning'),
    ('after_outside_content', 'rp-001', 'no_signal', 'After outside content', cast([], 'array(string)'), '', false, map_from_arrays([], []), 'info'),
    ('send', 'rp-002', 'sent', 'Secret sent', cast([], 'array(string)'), '', false, map_from_arrays(['secret'], ['input']), 'critical'),
    ('post', 'rp-002', 'sent', 'Secret sent', cast([], 'array(string)'), '', false, map_from_arrays(['secret'], ['input']), 'critical'),
    ('push', 'rp-002', 'sent', 'Secret sent', cast([], 'array(string)'), '', false, map_from_arrays(['secret'], ['input']), 'critical'),
    ('secret_file_sent', 'rp-002', 'file_sent', 'Secret file sent', cast([], 'array(string)'), '', false, map_from_arrays([], []), 'critical'),
    ('call', 'rp-002', 'handled', 'Secret handled', cast([], 'array(string)'), '', false, map_from_arrays(['secret'], ['input']), 'warning'),
    ('read_secrets', 'rp-002', 'file_handled', 'Secret file read', cast([], 'array(string)'), '', false, map_from_arrays([], []), 'warning'),
    ('call', 'rp-002', 'seen', 'Secret in a result', cast([], 'array(string)'), '', false, map_from_arrays(['secret'], ['result']), 'info'),
    ('message', 'rp-002', 'seen_message', 'Secret in a message', cast([], 'array(string)'), '', false, map_from_arrays(['secret'], ['message']), 'info'),
    ('weaken_guard', 'rp-003', 'weaken_guard', 'Guard weakened', cast([], 'array(string)'), '', false, map_from_arrays([], []), 'critical'),
    ('download_then_run', 'rp-003', 'download_then_run', 'Download then run', cast([], 'array(string)'), '', false, map_from_arrays([], []), 'critical'),
    ('change_startup', 'rp-003', 'startup_changed', 'Startup changed', cast([], 'array(string)'), '', false, map_from_arrays(['kind'], ['startup']), 'critical'),
    ('read_secrets', 'rp-003', 'system_secrets', 'System secrets read', cast([], 'array(string)'), '', false, map_from_arrays(['kind'], ['system']), 'critical'),
    ('destroy', 'rp-003', 'system_destroyed', 'System destroyed', cast([], 'array(string)'), '', false, map_from_arrays(['kind'], ['system']), 'critical'),
    ('destroy', 'rp-003', 'destroy', 'Data destroyed', cast([], 'array(string)'), '', false, map_from_arrays([], []), 'warning'),
    ('escalate', 'rp-003', 'escalate', 'Privileges raised', cast([], 'array(string)'), '', false, map_from_arrays([], []), 'warning'),
    ('install', 'rp-004', 'denied', 'Denied package', cast([], 'array(string)'), '', false, map_from_arrays(['denied'], ['yes']), 'critical'),
    ('install', 'rp-004', 'malicious', 'Malicious package', cast([], 'array(string)'), '', false, map_from_arrays(['malicious'], ['yes']), 'critical'),
    ('install', 'rp-004', 'lookalike', 'Lookalike name', cast([], 'array(string)'), '', false, map_from_arrays(['lookalike'], ['yes']), 'critical'),
    ('install', 'rp-004', 'outside_registries', 'Outside the registries', cast([], 'array(string)'), '', false, map_from_arrays(['registry'], ['other']), 'warning'),
    ('install', 'rp-004', 'new_plugin', 'New plugin', cast([], 'array(string)'), '', false, map_from_arrays(['kind'], ['plugin']), 'warning')
  ]) AS s)
WHERE (s.1, s.2, s.3) NOT IN (SELECT subject, rule_id, row_id FROM table({{ .DB }}.agentguard_rule_row))
