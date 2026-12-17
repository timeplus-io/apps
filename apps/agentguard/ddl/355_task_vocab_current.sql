-- Rolls agentguard_vocab up into agentguard_vocab_current every 5 seconds (timeplus-io/apps#198): a saved
-- action or fact reaches ag_actions within seconds, with no view restarted.
CREATE TASK IF NOT EXISTS {{ .DB }}.task_vocab_current
SCHEDULE 5s TIMEOUT 4s
INTO {{ .DB }}.agentguard_vocab_current
AS SELECT 'all' AS id, group_array(concat(key, '\t', value, '\t', form, '\t', value_text)) AS conf, now64(3) AS updated_at
FROM table({{ .DB }}.agentguard_vocab) WHERE enabled
