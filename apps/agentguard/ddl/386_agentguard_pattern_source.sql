-- timeplus-io/apps#217: the SQL of the issue, one statement per file.
-- The text of each sentence, as the user wrote it. The rows of agentguard_pattern are compiled from it.
CREATE MUTABLE STREAM IF NOT EXISTS {{ .DB }}.agentguard_pattern_source (
  kind    string,          -- 'pattern' or 'define'
  name    string,
  text    string,          -- the sentence as it was written
  version uint32,          -- goes up by one on every save
  enabled bool DEFAULT true,
  label   string DEFAULT '', note string DEFAULT '',                                                   -- the name on the page, and what it is for
  shipped bool DEFAULT false, updated_by string DEFAULT 'default', updated_at datetime64(3) DEFAULT now64(3)   -- as in 0.26.2
) PRIMARY KEY (kind, name)
