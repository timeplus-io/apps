-- timeplus-io/apps#217: the SQL of the issue, one statement per file.
CREATE MATERIALIZED VIEW IF NOT EXISTS {{ .DB }}.mv_action INTO {{ .DB }}.agentguard_action AS
SELECT a.event_time AS event_time, a.session_id AS session_id, a.agent_type AS agent_type, a.agent_id AS agent_id, a.deployment_id AS deployment_id, a.run_id AS run_id,
  a.event_id AS event_id, a.tool_name AS tool_name, a.call_id AS call_id, a.action AS action, a.groups AS groups, a.segment AS segment, a.matched_by AS matched_by,
  -- malicious: the package is in the list of reported packages, which is too long for rows of agentguard_vocab
  if(m.package != '', map_update(a.facts, map_from_arrays(['malicious'], [['yes']])), a.facts) AS facts
FROM (
SELECT event_time, session_id, agent_type, agent_id, deployment_id, run_id, event_id, tool_name, call_id,
  h.1 AS action,
  -- its groups: those its rows name, and the base action of its event (a Fetch is also a call). The group call is the
  -- call itself only: a Result, what the call returned, is not in it (decided 2026-12-22; tests/actions/replay.mjs)
  array_concat(ag_about(about, h.1, 'group'),
               if(h.6 != 'event' AND base.1 != '', [base.1], [])) AS groups,
  h.2 AS segment, h.3 AS matched_by,
  -- the target: the part or the fact its `target` row names, else the host of its segment, else the file or argument that
  -- matched; a home folder is written ~
  ag_about(about, h.1, 'target')[1] AS target_part,
  array_first(t -> t != '', [
    if(h.6 = target_part, h.5, ''),
    array_first(p -> p.1 = target_part AND (p.3 = h.2 OR p.3 = 0), P).2,
    if(target_part = '', '', substring(array_first(f -> f.1 = h.2 AND starts_with(f.2, concat(target_part, '=')), F).2, length(target_part) + 2)),
    array_first(p -> p.1 = 'host' AND (p.3 = h.2 OR p.3 = 0), P).2,
    if(h.6 IN ('event', 'tool', 'program', 'line'), '', replace_regexp_one(h.5, '^/(home|Users)/[^/]+/', '~/'))]) AS target,
  array_map(p -> p.2, array_filter(p -> p.1 IN ('reads', 'writes') AND h.2 > 0 AND (p.3 = h.2 OR p.3 = 0), P)) AS seg_files,
  -- the name of a segment: its program, else the tool
  if(array_first(p -> p.1 = 'program' AND p.3 = h.2, P).2 != '', array_first(p -> p.1 = 'program' AND p.3 = h.2, P).2, tool_name) AS seg_name,
  array_concat(
    -- facts found by rows: those of the segment and of the whole event; a row for the whole event has all of them;
    -- a fact that belongs to an action lands only on that action, and on the Result of its call
    array_map(f -> (substring(f.2, 1, position(f.2, '=') - 1), substring(f.2, position(f.2, '=') + 1)),
              array_filter(f -> (h.2 = 0 OR f.1 = h.2 OR f.1 = 0) AND (f.3 = '' OR f.3 = h.1 OR (is_result AND has(of_actions, f.3)))
                -- a page does not name what the tool that read it is called (#198: the Playwright tool and `npm install playwright`):
                -- a whole part of the tool's name, `-` and `_` the same, without what every MCP tool starts with
                AND NOT (is_result AND starts_with(f.2, 'names=')
                  AND position(concat('_', replace_regexp_all(replace_regexp_one(lower(tool_name), '^mcp_+(plugin_)?', ''), '[^a-z0-9]+', '_'), '_'),
                               concat('_', replace_regexp_all(lower(substring(f.2, 7)), '[-_]+', '_'), '_')) > 0), F)),
    -- kind: of every row of this action that fits this segment, so the order of the rows does not matter
    array_map(k -> ('kind', k.4), array_filter(k -> k.1 = h.1 AND k.2 = h.2 AND k.4 NOT IN ('', 'of'), H0)),
    array_map(f -> (substring(f, 1, position(f, '=') - 1), substring(f, position(f, '=') + 1)), h.7),
    if(target != '', [('target', target)], []),
    if(target != '' AND prompt != '', [('named_by_user', multi_if(position(lower(prompt), lower(target)) > 0, 'yes',
      -- a host that every page names (github.com) says nothing about who asked for it
      array_exists(f -> (f.1 = h.2 OR f.1 = 0) AND f.2 = 'common_host=yes', F), 'common', 'no'))], []),
    -- what the segment puts out and what it takes in: its files, and its place in a pipe
    array_map(x -> ('gives', x), array_concat(seg_files, if(h.2 > 0, [concat(call_id, '#', to_string(h.2))], []))),
    array_map(x -> ('uses', x), array_concat(seg_files, if(h.2 > 0, array_map(j -> concat(call_id, '#', to_string(j)), fed[h.2]), []))),
    -- source: the actions that feed this one. A command that names its own code (`python3 a.py`) takes what comes in as data, so it has none
    if(h.2 > 0 AND NOT array_exists(f -> f.1 = h.2 AND f.2 = 'code_given=yes' AND f.3 = h.1, F),
       array_map(g -> ('source', g.1), array_filter(g -> has(fed[h.2], g.2), S)), []),
    if(call_id != '', [('call_id', call_id)], []), if(turn != '', [('turn', turn)], []),
    if(outcome != '', [('outcome', outcome)], []),
    -- on a plain Call: recognised when Known holds the segment's name or a list of some action names it
    if(h.6 = 'event' AND h.2 > 0,
       if(has(known, seg_name), [('recognised', 'yes')], [('recognised', 'no'), ('unknown', seg_name)]), []),
    -- on Result: the actions of the call it is about
    if(is_result, array_map(a -> ('of', a), of_actions), [])
  ) AS pairs,
  array_distinct(array_map(x -> x.1, pairs)) AS fact_names,
  map_from_arrays(fact_names, array_map(n -> array_distinct(array_map(x -> x.2, array_filter(x -> x.1 = n, pairs))), fact_names)) AS facts,
  if(h.1 = 'install', facts['ecosystem'][1], '') AS ecosystem, if(h.1 = 'install', lower(h.5), '') AS package
FROM (
  SELECT *,
    array_first(h -> h.6 = 'event', H) AS base,
    array_filter(h -> h.6 != 'event', H) AS S,
    -- an event whose base action gives 'of' is about a call that has its own event: only the base action is written
    base.4 = 'of' AS is_result,
    array_distinct(array_map(h -> h.1, S)) AS of_actions,
    array_filter(h -> h.1 != '', multi_if(
      is_result OR segments = 0, [base],
      -- each segment: the actions found on it, else the base action
      array_concat(S, array_map(s -> (base.1, to_uint8(s), base.3, base.4, '', 'event', cast([], 'array(string)')),
                                array_filter(s -> NOT array_exists(h -> h.2 = s, S), range(1, segments + 1)))))) AS E
  FROM (
    SELECT *,
      -- an action row fits a part, and its segment has the fact the row needs; then the exceptions; one per action and segment,
      -- and one per part when the parts bring facts of their own (an Install per package)
      array_map(m -> (m.2, to_uint8(if(P[m.6].3 = 0 AND P[m.6].1 != 'event' AND segments > 0, 1, P[m.6].3)), m.5, m.3, P[m.6].2, P[m.6].1, P[m.6].4),
        array_filter(m -> m.1 = 'action' AND (m.4 = '' OR array_exists(f -> (f.1 = P[m.6].3 OR f.1 = 0) AND f.2 = m.4, F)), M)) AS H0,
      array_filter((h, i) ->
          NOT array_exists(n -> array_exists(f -> (f.1 = h.2 OR f.1 = 0) AND f.2 = n, F), ag_about(about, h.1, 'not'))
          AND array_first_index(g -> g.1 = h.1 AND g.2 = h.2 AND g.7 = h.7 AND (empty(h.7) OR g.5 = h.5), H0) = i,
        H0, array_enumerate(H0)) AS H
    FROM (
      SELECT *,
        -- a fact row fits a part: the fact is set on that part's segment (0 = the whole event)
        array_concat(array_map(m -> (P[m.6].3, concat(m.2, '=', m.3), m.4), array_filter(m -> m.1 = 'fact', M)),
          array_map(i -> (to_uint8(i), 'piped=yes', ''), array_filter(i -> length(fed[i]) > 0, array_enumerate(fed)))) AS F
      FROM (
        SELECT c.*, array_zip(c.part_kind, c.part_text, c.part_seg, c.part_facts) AS P,
               json_extract(ag_fit(c.part_kind, c.part_text, v.fit), 'array(tuple(string, string, string, string, string, uint16))') AS M,
               v.about AS about, v.known AS known,
               -- the segments of a tool call: the commands of a shell line, else one
               if(c.tool_name = '', 0, greatest(length(c.fed), 1)) AS segments
        FROM (SELECT *, 'all' AS k FROM {{ .DB }}.agentguard_call) AS c
        JOIN {{ .DB }}.agentguard_vocab_current AS v ON c.k = v.id
      )
    )
  )
)
ARRAY JOIN E AS h
) AS a
LEFT JOIN {{ .DB }}.agentguard_pkg_malicious AS m ON a.ecosystem = m.ecosystem AND a.package = m.package
