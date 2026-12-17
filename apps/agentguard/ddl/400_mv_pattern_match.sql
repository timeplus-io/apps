-- Step 2 of the rule framework (timeplus-io/apps#198): one view matches every pattern of agentguard_pattern.
--   b  each new action, once per enabled pattern it can be the B of (and whose then_where it meets)
--   a  the action stream again, with only the columns the match uses and without Call and Message, which
--      every call and message has (a pattern cannot start with them). The join keeps 30 minutes of this
--      side: the whole stream with every column passed the engine's 500 MB limit of a streaming join on a
--      week of real sessions replayed 10 times faster (#198), and the view then failed on every retry.
--      The b side keeps only its columns too; both keep _tp_time, without which the range join matches nothing. Then date_diff_within makes this a range join: the engine keeps 30 minutes of
--      actions on each side and drops older ones by watermark. The WHERE keeps A before B, inside the
--      pattern's own window, A's conditions and the link the pattern requires.
-- Every earlier A inside the window is paired with B, not only the latest, so a later action cannot hide
-- an earlier one. `date_diff_within` is the range condition: `date_diff(…) BETWEEN 0 AND 1800` matched
-- pairs with A after B on 3.5.1. Live, A 9 minutes before B matches; but an action that reaches the stream
-- late is dropped by the watermark: 5 minutes late was matched, 8 minutes late was not (3.5.1-rc.4).
--   same_call  A and B are on one event and B reads what A put out (b.fed_by: a pipe, $(…), <(…)). Two
--              commands of one call that share nothing are not linked: on a week of real sessions
--              `gh issue view …; python3 - <<EOF` was Download then run (#198)
--   same_file  A and B share a file key (on one event too: `curl -d @.env …` reads the secret file and sends it)
CREATE MATERIALIZED VIEW IF NOT EXISTS {{ .DB }}.mv_pattern_match
INTO {{ .DB }}.agentguard_pattern_match AS
SELECT
  b.event_time AS event_time, b.session_id AS session_id, b.agent_type AS agent_type, b.agent_id AS agent_id,
  b.deployment_id AS deployment_id, b.run_id AS run_id, b.tool_name AS tool_name, b.pattern AS pattern,
  multi_if(a.event_id = b.event_id AND has(b.fed_by, a.action), 'same_call',
           has_any(array_filter(k -> starts_with(k, 'file:'), a.keys), b.keys), 'same_file', '') AS link_held,
  b.target != '' AND has(b.facts['named_by_user'], 'no') AND position(lower(a.content), lower(b.target)) > 0
    AND position(lower(a.tool_name), lower(b.target)) = 0 AS named_by_content,   -- the Playwright tool's pages name playwright
  to_int32(date_diff('second', a.event_time, b.event_time)) AS seconds_after,
  a.event_id AS a_event_id, a.action AS a_action, a.target AS a_target, a.facts AS a_facts,
  b.event_id AS b_event_id, b.action AS b_action, b.target AS b_target, b.facts AS b_facts, b.detail AS b_detail,
  link_held AS link
FROM (
  SELECT x._tp_time AS _tp_time, x.event_time AS event_time, x.session_id AS session_id, x.agent_type AS agent_type, x.agent_id AS agent_id,
         x.deployment_id AS deployment_id, x.run_id AS run_id, x.tool_name AS tool_name, x.event_id AS event_id,
         x.action AS action, x.segment AS segment, x.fed_by AS fed_by, x.target AS target, x.keys AS keys,
         x.facts AS facts, x.detail AS detail, p.pattern AS pattern, p.first_action AS first_action,
         p.first_where AS first_where, p.window_s AS window_s, p.link AS need
  FROM {{ .DB }}.agentguard_action AS x
  JOIN {{ .DB }}.agentguard_pattern AS p ON x.action = p.then_action
  WHERE p.enabled AND array_all(f -> has(x.facts[f], p.then_where[f]), map_keys(p.then_where))
) AS b
JOIN (
  SELECT _tp_time, event_time, session_id, event_id, tool_name, action, segment, target, keys, facts, content
  FROM {{ .DB }}.agentguard_action
  WHERE action NOT IN ('call', 'message')
) AS a
  ON a.session_id = b.session_id AND a.action = b.first_action AND date_diff_within(30m, a.event_time, b.event_time)
WHERE b.event_time >= a.event_time
  AND date_diff('second', a.event_time, b.event_time) <= b.window_s
  AND (a.event_id != b.event_id OR a.segment < b.segment OR (a.segment = b.segment AND a.action != b.action) OR has(b.fed_by, a.action))
  AND array_all(f -> has(a.facts[f], b.first_where[f]), map_keys(b.first_where))
  AND (b.need = '' OR b.need = link_held OR (b.need = 'same_call_or_file' AND link_held != ''))
SETTINGS max_join_range = 3600
