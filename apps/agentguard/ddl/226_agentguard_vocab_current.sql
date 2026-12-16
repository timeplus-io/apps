-- The rows of agentguard_vocab in force, as one row (timeplus-io/apps#198), so that mv_tool_event_v4
-- joins them with one key: conf holds "key<TAB>value<TAB>form<TAB>value_text" for every enabled row.
-- Written by task_vocab_current every 5 seconds, and once at install by ddl/228.
CREATE MUTABLE STREAM IF NOT EXISTS {{ .DB }}.agentguard_vocab_current
(
  id         string,
  conf       array(string),
  updated_at datetime64(3) DEFAULT now64(3)
)
PRIMARY KEY (id)
