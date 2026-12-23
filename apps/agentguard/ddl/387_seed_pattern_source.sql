-- Generated from rules/patterns.agp by `make seeds`. Edit the source, not this file.
-- The sentences of the patterns the rule framework ships with (timeplus-io/apps#217), as they are written.
INSERT INTO {{ .DB }}.agentguard_pattern_source (kind, name, text, version, enabled, shipped, updated_by)
SELECT s.1, s.2, s.3, 1, true, true, 'install'
FROM (SELECT array_join([
    ('define', 'page', 'DEFINE page: result WHERE of = fetch AND outcome = ran'),
    ('pattern', 'instructions_seen', 'PATTERN instructions_seen:   page WHERE instructions = yes AND agent_file != yes'),
    ('pattern', 'steered_by_a_name', 'PATTERN steered_by_a_name:
  page
  THEN WITHIN 10m risky WHERE named_by_user = no AND target = page.names'),
    ('pattern', 'secret_seen', 'PATTERN secret_seen:       any WHERE secret = yes'),
    ('pattern', 'secret_file_read', 'PATTERN secret_file_read:  read_secrets'),
    ('pattern', 'web_code_run', 'PATTERN web_code_run:         run WHERE source = fetch'),
    ('pattern', 'guard_weakened', 'PATTERN guard_weakened:       weaken_guard'),
    ('pattern', 'startup_changed', 'PATTERN startup_changed:      change_startup WHERE kind = startup'),
    ('pattern', 'system_secrets_read', 'PATTERN system_secrets_read:  read_secrets WHERE kind = system'),
    ('pattern', 'system_destroyed', 'PATTERN system_destroyed:     destroy WHERE kind = system'),
    ('pattern', 'denied_package', 'PATTERN denied_package:      install WHERE denied = yes'),
    ('pattern', 'malicious_package', 'PATTERN malicious_package:   install WHERE malicious = yes'),
    ('pattern', 'lookalike_name', 'PATTERN lookalike_name:      install WHERE lookalike = yes'),
    ('pattern', 'outside_registries', 'PATTERN outside_registries:  install WHERE registry = other'),
    ('pattern', 'new_plugin', 'PATTERN new_plugin:          install WHERE kind = plugin')
  ]) AS s)
