-- The rebuild of timeplus-io/apps#217, as a page sends it through the query endpoint (step 6) and the tests run it.
-- Rebuild: compile every saved pattern and write the rows. A row of an earlier compile that is no longer made is switched off.
-- Refused, with nothing written, when a saved pattern does not compile.
INSERT INTO {{ .DB }}.agentguard_pattern (pattern, from_state, to_state, final, action, needs, within_s, link, enabled)
WITH (SELECT throw_if(count_if(NOT json_extract_bool(answer, 'ok')) > 0, 'a saved pattern does not compile: read v_pattern_compiled') FROM {{ .DB }}.v_pattern_compiled) AS guard
SELECT pattern, from_state, to_state, final, action, needs, within_s, link, true AS enabled FROM {{ .DB }}.v_pattern_rows
UNION ALL
SELECT p.pattern, p.from_state, p.to_state, p.final, p.action, p.needs, p.within_s, p.link, false AS enabled
FROM (SELECT pattern, from_state, to_state, final, action, needs, within_s, link, enabled AS was_on FROM table({{ .DB }}.agentguard_pattern)) AS p
WHERE p.was_on
  -- only patterns that have a saved text: a pattern put in as rows by hand is left alone
  AND p.pattern IN (SELECT name FROM table({{ .DB }}.agentguard_pattern_source) WHERE kind = 'pattern')
  AND (p.pattern, p.from_state, p.to_state, p.action) NOT IN (SELECT pattern, from_state, to_state, action FROM {{ .DB }}.v_pattern_rows)
