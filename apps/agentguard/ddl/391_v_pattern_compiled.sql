-- timeplus-io/apps#217: the SQL of the issue, one statement per file.
-- Every saved pattern, compiled now with the saved definitions: one answer of ag_compile per pattern.
CREATE VIEW IF NOT EXISTS {{ .DB }}.v_pattern_compiled AS
SELECT s.name AS name, s.version AS version, ag_compile(s.text, d.defines, cast([], 'array(string)')) AS answer
FROM table({{ .DB }}.agentguard_pattern_source) AS s
CROSS JOIN (SELECT array_string_concat(group_array(text), '\n') AS defines
            FROM table({{ .DB }}.agentguard_pattern_source) WHERE kind = 'define' AND enabled) AS d
WHERE s.kind = 'pattern' AND s.enabled
