-- The findings the rules of 0.22 wrote are removed with the rules (timeplus-io/apps#198): their event_data is
-- not a finding of the rule framework, which writes row_id on every row. The rule views are dropped before this.
DELETE FROM {{ .DB }}.agentguard_security_events WHERE row_id = ''
