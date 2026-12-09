-- Rolls agentguard_rule_config up into agentguard_rule_config_current every 5 seconds, so a saved
-- setting reaches the running rule views within seconds (timeplus-io/apps#117, #162).
-- The lists of rule_id 'shared' are copied into the row of every rule, so a view keeps its single
-- join and reads lists['role_fetch'] as it reads its own. The 'shared' row itself is written too,
-- for mv_tool_event_v3.
-- A list is also written per form: lists['role_send:name'] and lists['role_send:pattern'] hold the
-- values of that form, for the lists that mix them. lists['role_send'] holds them all.
CREATE TASK IF NOT EXISTS {{ .DB }}.task_rule_config_current_v2
SCHEDULE 5s TIMEOUT 4s
INTO {{ .DB }}.agentguard_rule_config_current
AS SELECT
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
