-- timeplus-io/apps#217: the SQL of the issue, one statement per file.
-- Step: an action that fits a transition out of state N moves a partial match that waits in state N.
-- The view reads its own output, so a pattern can have any number of states.
CREATE MATERIALIZED VIEW IF NOT EXISTS {{ .DB }}.mv_pattern_step INTO {{ .DB }}.agentguard_pattern_match AS
SELECT b.event_time AS event_time, b.session_id AS session_id,
       b.agent_type AS agent_type, b.agent_id AS agent_id, b.deployment_id AS deployment_id, b.run_id AS run_id,
       b.pattern AS pattern, b.to_state AS state, b.final AS final,
       b.event_id AS event_id, b.tool_name AS tool_name, b.call_id AS call_id, b.action AS action, b.segment AS segment,
       array_push_back(a.path, (b.event_id, b.action, b.segment)) AS path,
       map_update(a.seen, map_from_arrays(array_map(k -> concat(to_string(b.to_state), '.', k), map_keys(b.facts)), map_values(b.facts))) AS seen
FROM (
  SELECT x._tp_time AS _tp_time, x.event_time AS event_time, x.session_id AS session_id,
         x.agent_type AS agent_type, x.agent_id AS agent_id, x.deployment_id AS deployment_id, x.run_id AS run_id,
         x.event_id AS event_id, x.tool_name AS tool_name, x.call_id AS call_id, x.action AS action, x.segment AS segment, x.facts AS facts,
         p.pattern AS pattern, p.from_state AS from_state, p.to_state AS to_state, p.final AS final, p.within_s AS within_s,
         -- a link 'fact=earlier' as two lists: this action's fact, and the key of the earlier fact in `seen`
         array_map(l -> substring(l, 1, position(l, '=') - 1), p.link) AS link_fact,
         array_map(l -> if(position(l, '.') > 0, substring(l, position(l, '=') + 1),
                           concat(to_string(p.from_state), '.', substring(l, position(l, '=') + 1))), p.link) AS link_key,
         -- the package an Install names, in small letters: a link on its target ignores capitals (a page says Playwright). Not a
         -- path, a URL, a git repository or a package file: there capitals matter, and a link compares the values as they are
         if(x.action = 'install', array_map(t -> lower(t), array_filter(t -> match(t, '^(@[\\w.-]+/)?[\\w.-]+$') AND NOT match(t, '\\.(tgz|gz|zip|whl|gem|deb|rpm|vsix)$'), x.facts['target'])), []) AS package
  FROM (SELECT _tp_time, event_time, session_id, agent_type, agent_id, deployment_id, run_id, event_id, tool_name, call_id, action, segment, facts, akey
        FROM {{ .DB }}.agentguard_action ARRAY JOIN array_concat([action, 'any'], groups) AS akey) AS x
  JOIN {{ .DB }}.agentguard_pattern AS p ON x.akey = p.action
  WHERE p.enabled AND p.from_state > 0
    AND array_all(n -> ag_has(x.facts, n), p.needs)
) AS b
JOIN (SELECT _tp_time, event_time, session_id, pattern, state, path, event_id, segment, seen
      FROM {{ .DB }}.agentguard_pattern_match WHERE NOT final) AS a
  ON a.session_id = b.session_id AND a.pattern = b.pattern AND a.state = b.from_state
 AND date_diff_within(30m, a.event_time, b.event_time)
WHERE b.event_time >= a.event_time
  -- the window: seconds since the transition before
  AND (b.within_s = 0 OR date_diff('second', a.event_time, b.event_time) <= b.within_s)
  -- a later action: a later event, or a later segment of the same tool call
  AND (a.event_id != b.event_id OR a.segment < b.segment)
  -- every link holds: the two facts share a value
  AND array_all((f, k) -> has_any(b.facts[f], a.seen[k]) OR (f = 'target' AND has_any(b.package, array_map(n -> lower(n), a.seen[k]))), b.link_fact, b.link_key)
SETTINGS max_join_range = 3600
