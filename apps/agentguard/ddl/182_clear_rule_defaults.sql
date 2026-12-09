-- The shipped settings of the version before are taken out, so that a value this version no longer
-- ships is not put back by "Reset list". ddl/183 to ddl/187 write this version's.
DELETE FROM {{ .DB }}.agentguard_rule_defaults WHERE rule_id != ''
