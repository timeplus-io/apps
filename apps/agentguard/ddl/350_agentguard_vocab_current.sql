-- timeplus-io/apps#217: the SQL of the issue, one statement per file.
-- The definitions in force in one row, so a view reads them with one join. The lists are texts, one definition per line:
-- a text costs a view far less per event than an array of hundreds of texts.
CREATE MUTABLE STREAM IF NOT EXISTS {{ .DB }}.agentguard_vocab_current (
  id string,
  fit   string,          -- the rows that look at a part, for ag_fit
  scan  string,          -- the rows of kind install and secret, for ag_scan
  parse array(string),   -- the argument names, the MCP name form and the programs of Run, for ag_tool_extract
  about array(string),   -- the rows of an action that look at no part, as 'action<TAB>part<TAB>value': group, target, not
  known array(string),   -- the names of programs and tools that count as recognised
  updated_at datetime64(3) DEFAULT now64(3)
) PRIMARY KEY (id)
