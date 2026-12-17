-- The findings of the rule framework (timeplus-io/apps#198) are written here, where the Threat Monitoring page
-- and the dashboards read them; the four rule views of 0.22 are dropped (ddl/249 to 259). One row per rule row that
-- fits an action (mv_finding_action) or a pattern match (mv_finding_pattern); one event can give several.
--   agent_type  the agent's kind
--   row_id      the rule row that fitted, row_label its title ('' on a row the 0.22 rules wrote)
--   subject     the action or pattern of the row
--   evidence    [('first', id of A), ('then', id of B)] for a pattern, [('action', id)] for an action
--   event_data  JSON: subject, phase, the action (or A and B) with target, facts and keys, the link, detail
-- ddl/028 has the columns on a fresh install.
ALTER STREAM {{ .DB }}.agentguard_security_events
  ADD COLUMN IF NOT EXISTS agent_type low_cardinality(string),
  ADD COLUMN IF NOT EXISTS row_id low_cardinality(string),
  ADD COLUMN IF NOT EXISTS row_label string,
  ADD COLUMN IF NOT EXISTS subject low_cardinality(string)
