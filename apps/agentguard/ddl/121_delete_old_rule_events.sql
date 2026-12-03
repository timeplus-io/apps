-- The findings of the rules that 0.16.0 replaced (timeplus-io/apps#115, #116, #118, #119) are
-- removed: they were almost all false alarms, and their `event_data` is the raw hook event, not a
-- finding. The current rules write other names (Injection Chains, Sensitive Data, Dangerous
-- Commands, Supply Chain), so this deletes nothing on a fresh install or on a later upgrade.
DELETE FROM {{ .DB }}.agentguard_security_events
WHERE rule_name IN ('Prompt Injection Shield', 'DLP Sentinel', 'Privilege Guard', 'Supply Chain Watch')
