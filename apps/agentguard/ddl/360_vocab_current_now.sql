-- Writes the roll-up of ddl/355 once, at install, so that the row is there before mv_tool_event joins
-- it: the task first runs up to 5 seconds later. The query is the task's (a unit test compares them).
INSERT INTO {{ .DB }}.agentguard_vocab_current (id, conf, updated_at)
SELECT 'all' AS id, group_array(concat(key, '\t', value, '\t', form, '\t', value_text)) AS conf, now64(3) AS updated_at
FROM table({{ .DB }}.agentguard_vocab) WHERE enabled
