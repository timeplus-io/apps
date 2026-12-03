-- Settings that named a response to a finding (block, ask). Nothing enforced them: the app raises
-- alerts and stops no agent. They are removed from installations that were seeded with them.
DELETE FROM {{ .DB }}.agentguard_rule_config
WHERE key IN ('response', 'install_method_response')
