-- The patterns of the rule framework (timeplus-io/apps#198, step 2): one action (A) followed by another
-- (B) in the same session, within a window, tied by a link. One row per B action of a pattern.
--   first_where, then_where  conditions on A and on B: fact = value (the fact has that value)
--   window_s                 seconds from A to B, at most 1800 (the range of mv_pattern_match's join)
--   link                     the link required: '' (none), same_call, same_file, same_call_or_file
-- mv_pattern_match joins this stream directly, so a saved row applies to the next action. A pattern is
-- switched off with enabled = false, never deleted: a deleted row stays in a running view.
CREATE MUTABLE STREAM IF NOT EXISTS {{ .DB }}.agentguard_pattern
(
  then_action  string,
  pattern      string,
  label        string,
  first_action string,
  first_where  map(string, string),
  then_where   map(string, string),
  window_s     uint32,
  link         string DEFAULT '',
  enabled      bool DEFAULT true,
  note         string DEFAULT '',
  updated_by   string DEFAULT 'default',
  updated_at   datetime64(3) DEFAULT now64(3)
)
PRIMARY KEY (then_action, pattern)
