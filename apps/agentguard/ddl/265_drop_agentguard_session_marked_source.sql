-- Kept for the rules of 0.22 only (the marked sources of each session); the rule framework (timeplus-io/apps#198) reads agentguard_action.
DROP STREAM IF EXISTS {{ .DB }}.agentguard_session_marked_source
