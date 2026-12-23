-- timeplus-io/apps#217: the SQL of the issue, one statement per file.
-- The segments whose line names a text (a host, a file, inline code); segment 0, the whole call, when no line does.
CREATE OR REPLACE FUNCTION ag_segments_of AS (text, lines) -> if(array_exists(l -> position(l, text) > 0, lines),
  array_filter(i -> position(lines[i], text) > 0, array_enumerate(lines)), [0])
