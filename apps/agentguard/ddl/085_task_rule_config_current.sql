-- Rolls agentguard_rule_config up into agentguard_rule_config_current every 5 seconds, so a saved
-- setting reaches the running rule views within seconds.
CREATE TASK IF NOT EXISTS {{ .DB }}.task_rule_config_current
SCHEDULE 5s TIMEOUT 4s
INTO {{ .DB }}.agentguard_rule_config_current
AS SELECT
  rule_id,
  map_from_arrays(array_distinct(ks), array_map(k -> array_filter((v, kk, e) -> kk = k AND e AND v != '', vs, ks, es), array_distinct(ks))) AS lists,
  map_from_arrays(array_map((k, v) -> if(v = '', k, concat(k, ':', v)), ks, vs), ns) AS nums,
  map_from_arrays(array_map((k, v) -> if(v = '', k, concat(k, ':', v)), ks, vs), ts) AS texts,
  now64(3) AS updated_at
FROM (
  SELECT rule_id, group_array(key) AS ks, group_array(value) AS vs, group_array(if(enabled, value_num, 0)) AS ns,
         group_array(if(enabled, value_text, '')) AS ts, group_array(enabled) AS es
  FROM table({{ .DB }}.agentguard_rule_config)
  WHERE scope = '*'
  GROUP BY rule_id
)
