-- Generated from rules/shared.mjs by `make seeds`. Edit the source, not this file.
-- 0.22.0 (timeplus-io/apps#174): the rows ddl/217 copied to rule_id 'shared' are deleted from the rules,
-- so that a list is stored once. signal_llm_judge, a switch no view ever read, goes with them.
DELETE FROM {{ .DB }}.agentguard_rule_config WHERE rule_id IN ('rp-001', 'rp-002', 'rp-003', 'rp-004') AND key IN ('credential_path', 'sensitive_path', 'sensitive_path_ignore', 'persistence_path', 'protected_path', 'tamper_path', 'local_target', 'watch_window_minutes', 'outside_source_type', 'trusted_source', 'outside_tool', 'outside_issue_word', 'outside_command', 'outside_file', 'outside_any_url', 'outside_no_content_tool', 'signal_llm_judge')
