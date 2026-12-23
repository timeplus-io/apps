-- timeplus-io/apps#217: the SQL of the issue, one statement per file.
-- The roll-up of the definitions: every 5 seconds (as task_vocab_current today), so a saved change applies to the next events.
CREATE TASK IF NOT EXISTS {{ .DB }}.task_vocab_current SCHEDULE 5s TIMEOUT 4s INTO {{ .DB }}.agentguard_vocab_current AS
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
