-- Writes the roll-up of ddl/355 once, at install, so that the row is there before mv_tool_event and mv_call
-- join it: the task first runs up to 5 seconds later. The query is the task's (a unit test compares them).
INSERT INTO {{ .DB }}.agentguard_vocab_current (id, fit, scan, parse, about, known, updated_at)
SELECT 'all' AS id,
  array_string_concat(array_sort(group_array_if(concat(kind, '\t', name, '\t', part, '\t', op, '\t', value, '\t', gives, '\t', needs), kind IN ('action', 'fact') AND op != '')), '\n') AS fit,
  array_string_concat(array_sort(group_array_if(concat(name, '\t', part, '\t', op, '\t', value, '\t', gives), kind IN ('install', 'secret'))), '\n') AS scan,
  array_concat(group_array_if(concat('action:call\t', value, '\t', part, '\t'), kind = 'call'),
               group_array_if(concat('action:run\t', value, '\tprogram\t', gives), kind = 'action' AND name = 'run' AND part = 'program' AND gives != 'builtin')) AS parse,   -- builtin: eval, source and . are read by the parser itself
  group_array_if(concat(name, '\t', part, '\t', value), kind = 'action' AND op = '' AND part != 'known') AS about,
  -- recognised: a name of the list Known, a program of any action, and the program a command starts with
  group_uniq_array_if(if(op IN ('command', 'starts'), split_by_char(' ', value)[1], value),
    (kind = 'action' AND part IN ('known', 'program')) OR (kind = 'action' AND op = 'command') OR (kind = 'install' AND op = 'starts')) AS known,
  now64(3) AS updated_at
FROM table({{ .DB }}.agentguard_vocab) WHERE enabled
