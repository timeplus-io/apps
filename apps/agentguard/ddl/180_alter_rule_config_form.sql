-- How a value of a list is written (timeplus-io/apps#162): 'name', 'path' or 'pattern', and '' for a
-- row written before 0.21.0, which has the form its list always had. A user adds the program `xurl`
-- or the tool `read_email` as a name and never writes a regular expression.
ALTER STREAM {{ .DB }}.agentguard_rule_config ADD COLUMN IF NOT EXISTS form string DEFAULT ''
