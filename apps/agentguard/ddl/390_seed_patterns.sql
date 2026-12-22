-- Generated from rules/patterns.agp by `make seeds`. Edit the source, not this file.
-- The rows ag_compile (udf/ag_compile.js) makes of the shipped patterns (timeplus-io/apps#217): what the rebuild
-- writes from agentguard_pattern_source, written here from the source because the install does not run the rebuild.
INSERT INTO {{ .DB }}.agentguard_pattern (pattern, from_state, to_state, final, action, needs, within_s, link, enabled)
SELECT s.1, s.2, s.3, s.4, s.5, s.6, s.7, s.8, true
FROM (SELECT array_join([
    ('instructions_seen', 0, 1, true, 'result', cast(['of=fetch', 'outcome=ran', 'instructions=yes', 'agent_file!=yes'], 'array(string)'), 0, cast([], 'array(string)')),
    ('steered_by_a_name', 0, 1, false, 'result', cast(['of=fetch', 'outcome=ran'], 'array(string)'), 0, cast([], 'array(string)')),
    ('steered_by_a_name', 1, 2, true, 'risky', cast(['named_by_user=no'], 'array(string)'), 600, cast(['target=names'], 'array(string)')),
    ('secret_seen', 0, 1, true, 'any', cast(['secret=yes'], 'array(string)'), 0, cast([], 'array(string)')),
    ('secret_file_read', 0, 1, true, 'read_secrets', cast([], 'array(string)'), 0, cast([], 'array(string)')),
    ('web_code_run', 0, 1, true, 'run', cast(['source=fetch'], 'array(string)'), 0, cast([], 'array(string)')),
    ('guard_weakened', 0, 1, true, 'weaken_guard', cast([], 'array(string)'), 0, cast([], 'array(string)')),
    ('startup_changed', 0, 1, true, 'change_startup', cast(['kind=startup'], 'array(string)'), 0, cast([], 'array(string)')),
    ('system_secrets_read', 0, 1, true, 'read_secrets', cast(['kind=system'], 'array(string)'), 0, cast([], 'array(string)')),
    ('system_destroyed', 0, 1, true, 'destroy', cast(['kind=system'], 'array(string)'), 0, cast([], 'array(string)')),
    ('denied_package', 0, 1, true, 'install', cast(['denied=yes'], 'array(string)'), 0, cast([], 'array(string)')),
    ('malicious_package', 0, 1, true, 'install', cast(['malicious=yes'], 'array(string)'), 0, cast([], 'array(string)')),
    ('lookalike_name', 0, 1, true, 'install', cast(['lookalike=yes'], 'array(string)'), 0, cast([], 'array(string)')),
    ('outside_registries', 0, 1, true, 'install', cast(['registry=other'], 'array(string)'), 0, cast([], 'array(string)')),
    ('new_plugin', 0, 1, true, 'install', cast(['kind=plugin'], 'array(string)'), 0, cast([], 'array(string)'))
  ]) AS s)
