-- timeplus-io/apps#217: the SQL of the issue, one statement per file.
-- The definitions a user edits: one row per name. kind is 'action' or 'fact', read by mv_action, or
-- 'call', 'install' or 'secret', read by the two functions that take an event apart (mv_call).
CREATE MUTABLE STREAM IF NOT EXISTS {{ .DB }}.agentguard_vocab (
  kind string, name string,
  part string,     -- the part of the call the row looks at: tool, mcp, program, script, line, env, host, reads, writes, arg:<name>, code, package, secret, result, text, event
                   -- or, for an action only: group, target, not
  op string,       -- any, is, has, starts, matches (a JavaScript regular expression), command, path, host: see ag_fit
  value string,
  gives string,    -- a fact row: the value the fact takes ('' = the part's own text, '$1' = every piece its pattern captures). An action row: its kind
  needs string,    -- an action row: a fact its segment must have, as 'fact=value'. A fact row: the action it belongs to, with its Result ('' = any action of the segment)
  enabled bool DEFAULT true,
  note string DEFAULT '', updated_by string DEFAULT 'default', updated_at datetime64(3) DEFAULT now64(3)   -- as in 0.26.2
) PRIMARY KEY (kind, name, part, op, value, needs)
