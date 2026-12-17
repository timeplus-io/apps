-- Writes the roll-up of ddl/320 once, at install, so that the row of rule_id 'shared' is there
-- before mv_tool_event joins it: the task first runs up to 5 seconds later, and a tool call in
-- between would find no settings and be left out. The query is the task's (a unit test compares them).
-- It runs several files after the seed (ddl/315): an insert is not readable at once by the next file.
INSERT INTO {{ .DB }}.agentguard_rule_config_current (rule_id, lists, nums, texts, updated_at)
SELECT
  rule_id,
  map_from_arrays(array_distinct(array_filter(k -> k != '', lks)),
    array_map(k -> array_filter((v, kk, e) -> kk = k AND e AND v != '', array_concat(vs, vs), lks, array_concat(es, es)), array_distinct(array_filter(k -> k != '', lks)))) AS lists,
  map_from_arrays(array_map((k, v) -> if(v = '', k, concat(k, ':', v)), ks, vs), ns) AS nums,
  map_from_arrays(array_map((k, v) -> if(v = '', k, concat(k, ':', v)), ks, vs), ts) AS texts,
  now64(3) AS updated_at
FROM (
  SELECT rule_id, ks, vs, ns, ts, es, array_concat(ks, array_map((k, f) -> if(f = '', '', concat(k, ':', f)), ks, fs)) AS lks
  FROM (
    SELECT rid AS rule_id, group_array(key) AS ks, group_array(value) AS vs, group_array(if(enabled, value_num, 0)) AS ns,
           group_array(if(enabled, value_text, '')) AS ts, group_array(enabled) AS es, group_array(form) AS fs
    FROM (SELECT array_join(if(rule_id = 'shared', ['shared', 'rp-001', 'rp-002', 'rp-003', 'rp-004'], [rule_id])) AS rid, key, value, value_num, value_text, enabled, form
          FROM table({{ .DB }}.agentguard_rule_config) WHERE scope = '*')
    GROUP BY rid
  )
)
