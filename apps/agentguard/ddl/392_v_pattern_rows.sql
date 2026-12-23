-- timeplus-io/apps#217: the SQL of the issue, one statement per file.
-- The rows those answers hold, in the columns of agentguard_pattern.
CREATE VIEW IF NOT EXISTS {{ .DB }}.v_pattern_rows AS
SELECT json_extract_string(x, 'pattern') AS pattern,
       to_uint8(json_extract_uint(x, 'from_state')) AS from_state, to_uint8(json_extract_uint(x, 'to_state')) AS to_state,
       json_extract_bool(x, 'final') AS final, json_extract_string(x, 'action') AS action,
       json_extract(x, 'needs', 'array(string)') AS needs, to_uint32(json_extract_uint(x, 'within_s')) AS within_s,
       json_extract(x, 'link', 'array(string)') AS link
FROM (SELECT array_join(json_extract_array_raw(answer, 'rows')) AS x FROM {{ .DB }}.v_pattern_compiled)
