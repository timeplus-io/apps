-- The rows of the rules (timeplus-io/apps#198, step 3). A row names an action or a pattern (`subject`), can
-- narrow it, and gives a severity; each row that fits an event makes a finding in agentguard_security_events.
--   b_actions         for a pattern: the B actions the row is about ([] = any)
--   link              for a pattern: a link that must have held ('' = any)
--   named_by_content  for a pattern: B's target must be named by A's content, and not by the user
--   b_where           fact = value on the action (on B for a pattern); conditions on A are the pattern's
--   severity          info, warning, critical or off
-- A row over several subjects is one stored row per subject, with the same row_id. A row is set to off,
-- never deleted: a deleted row stays in a running view.
CREATE MUTABLE STREAM IF NOT EXISTS {{ .DB }}.agentguard_rule_row
(
  subject          string,
  rule_id          string,
  row_id           string,
  label            string,
  b_actions        array(string),
  link             string DEFAULT '',
  named_by_content bool DEFAULT false,
  b_where          map(string, string),
  severity         string,
  note             string DEFAULT '',
  updated_by       string DEFAULT 'default',
  updated_at       datetime64(3) DEFAULT now64(3)
)
PRIMARY KEY (subject, rule_id, row_id)
