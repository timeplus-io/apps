-- The threats folded from the findings of the replaced rules (see 121_delete_old_rule_events.sql).
DELETE FROM {{ .DB }}.agentguard_threats
WHERE rule_name IN ('Prompt Injection Shield', 'DLP Sentinel', 'Privilege Guard', 'Supply Chain Watch')
