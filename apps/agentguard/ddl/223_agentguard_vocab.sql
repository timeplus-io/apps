-- The names the rule framework knows (timeplus-io/apps#198): one row per value of an action's or a
-- fact's list. ag_actions reads them, through agentguard_vocab_current, to say what each event did.
-- The rule fixes the process; users extend these lists, and a saved row applies to the next event.
--   key         'action:<name>' or 'fact:<name>' (an action or a fact a user adds is a new name)
--   value       the program, command, tool word, path, host or pattern ('' for the row `about`)
--   form        how the value is written: about, program, command, tool, mcp, path, pattern,
--               variable, not (an exception); for a fact also result, secret, allow, canary,
--               number, host, package, on. rules/actions.mjs describes each.
--   value_text  the kind the value gives the action, the value a fact takes, or the label (`about`)
-- A row is switched off with enabled = false, never deleted: a deleted row stays in a running view.
CREATE MUTABLE STREAM IF NOT EXISTS {{ .DB }}.agentguard_vocab
(
  key        string,
  value      string,
  form       string,
  value_text string DEFAULT '',
  enabled    bool DEFAULT true,
  note       string DEFAULT '',
  updated_by string DEFAULT 'default',
  updated_at datetime64(3) DEFAULT now64(3)
)
PRIMARY KEY (key, value, form)
