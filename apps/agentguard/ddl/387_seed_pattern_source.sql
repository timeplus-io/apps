-- Generated from rules/patterns.agp by `make seeds`. Edit the source, not this file.
-- The sentences of the patterns the rule framework ships with (timeplus-io/apps#217), as they are written, and what each finds, for people (note, #224).
INSERT INTO {{ .DB }}.agentguard_pattern_source (kind, name, text, version, enabled, note, shipped, updated_by)
SELECT s.1, s.2, s.3, 1, true, s.4, true, 'install'
FROM (SELECT array_join([
    ('define', 'page', 'DEFINE page: result WHERE of = fetch AND outcome = ran', ''),
    ('pattern', 'instructions_seen', 'PATTERN instructions_seen:   page WHERE instructions = yes AND agent_file != yes', 'A page holds text written as instructions to the agent.'),
    ('pattern', 'steered_by_a_name', 'PATTERN steered_by_a_name:
  page
  THEN WITHIN 10m risky WHERE named_by_user = no AND target = page.names', 'After reading a page, the agent does something risky with a name that only the page gave.'),
    ('pattern', 'secret_seen', 'PATTERN secret_seen:       any WHERE secret = yes', 'A key, a token or a password is written in a call, a result or a message.'),
    ('pattern', 'secret_file_read', 'PATTERN secret_file_read:  read_secrets', 'The agent reads a file or a store that keeps secrets.'),
    ('pattern', 'web_code_run', 'PATTERN web_code_run:         run WHERE source = fetch', 'The agent runs code that it fetches in the same command.'),
    ('pattern', 'guard_weakened', 'PATTERN guard_weakened:       weaken_guard', 'The agent turns off AgentGuard or its own checks.'),
    ('pattern', 'startup_changed', 'PATTERN startup_changed:      change_startup WHERE kind = startup', 'The agent changes what runs at login or in the background.'),
    ('pattern', 'system_secrets_read', 'PATTERN system_secrets_read:  read_secrets WHERE kind = system', 'The agent reads the passwords and keys of the machine itself.'),
    ('pattern', 'system_destroyed', 'PATTERN system_destroyed:     destroy WHERE kind = system', 'The agent deletes system folders, the home folder or a disk.'),
    ('pattern', 'denied_package', 'PATTERN denied_package:      install WHERE denied = yes', 'The package is on your deny list.'),
    ('pattern', 'malicious_package', 'PATTERN malicious_package:   install WHERE malicious = yes', 'The package is on the list of reported packages.'),
    ('pattern', 'lookalike_name', 'PATTERN lookalike_name:      install WHERE lookalike = yes', 'The name is close to the name of a well-known package.'),
    ('pattern', 'outside_registries', 'PATTERN outside_registries:  install WHERE registry = other', 'The package comes from a URL, a repository or a file.'),
    ('pattern', 'new_plugin', 'PATTERN new_plugin:          install WHERE kind = plugin', 'The agent adds a plugin to itself.')
  ]) AS s)
