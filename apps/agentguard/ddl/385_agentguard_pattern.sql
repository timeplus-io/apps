-- timeplus-io/apps#217: the SQL of the issue, one statement per file.
-- The patterns a user edits: one row per transition of a pattern's state machine.
CREATE MUTABLE STREAM IF NOT EXISTS {{ .DB }}.agentguard_pattern (
  pattern    string,          -- the pattern this transition belongs to
  from_state uint8,           -- 0 = the start
  to_state   uint8,
  final      bool,            -- reaching to_state is a match
  action     string,          -- the action that makes the transition: an action or a group
  needs      array(string),   -- conditions on the action's facts: 'fact=value' or 'fact!=value'. All must hold
  within_s   uint32,          -- at most this many seconds after the transition before (0 = no limit of its own)
  link       array(string),   -- 'fact=earlier': a fact of this action shares a value with a fact of an earlier action.
                              -- earlier is 'fact' (the action before) or 'N.fact' (the action that reached state N)
  enabled    bool DEFAULT true
) PRIMARY KEY (pattern, from_state, to_state, action)
