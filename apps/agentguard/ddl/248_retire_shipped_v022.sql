-- 0.23.0 (timeplus-io/apps#198): an upgrade from 0.22 switches off the shipped values that a week of real
-- sessions showed too broad; 0.23.0 ships narrower ones beside them (ddl/183, ddl/184, ddl/188):
--   rp-001 instruction_marker_pattern  "AI agents must avoid expressing …" in a news article read as
--                                       instructions to the agent
--   shared outside_file readme.*         a script named readme.py read as a package README
--   shared outside_command gh … run|checks, gh api   the status of the user's own CI runs, and a repo's
--                                       metadata, read as outside content
-- Only a shipped row is switched off: one a user edited or switched on again keeps its state.
INSERT INTO {{ .DB }}.agentguard_rule_config (rule_id, key, value, value_num, value_text, form, note, enabled, updated_by)
SELECT rule_id, key, value, value_num, value_text, form, note, false, 'upgrade'
FROM table({{ .DB }}.agentguard_rule_config)
WHERE scope = '*' AND enabled AND updated_by IN ('install', 'default')
  AND ((rule_id = 'rp-001' AND key = 'instruction_marker_pattern' AND value = '(?i)\\b(ai|llm|coding|automated) (agents?|assistants?)( reading this| processing this)?[ ,:]+(must|should|shall|need to|are required to|please)\\b')
    OR (rule_id = 'shared' AND key = 'outside_file' AND value = 'readme.*')
    OR (rule_id = 'shared' AND key = 'outside_command' AND value IN ('^gh (issue|pr|release|run) (view|list|diff|checks)', '^gh api ')))
