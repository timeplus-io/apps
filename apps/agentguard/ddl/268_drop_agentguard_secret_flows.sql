-- Kept for the rules of 0.22 only (the secret flows); the rule framework (timeplus-io/apps#198) reads agentguard_action.
DROP STREAM IF EXISTS {{ .DB }}.agentguard_secret_flows
