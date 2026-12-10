-- rp-003 Dangerous commands (timeplus-io/apps#118). A finding is an alert: no agent is stopped.
-- Replaces mv_rule_rp003_v7: the credential and persistence files are shared lists, read by their
-- kind (#174).
--
-- A coding agent lives in the shell, so shell use is not privilege. This rule reports a tool call
-- only when the agent gains power (escape, system credentials), keeps it (persistence), runs what
-- it just downloaded, weakens the controls (guard tampering), or escalates or destroys. One event
-- per call, for its highest tier.
--
-- It reads agentguard_tool_event, so it sees the programs a command really runs (also inside
-- `sh -c`, `eval`, `docker exec`), never text in a heredoc, a commit message or a description,
-- and gives the same result for every agent. Files are checked whatever tool writes them.
--
-- The query is fixed. Its lists are rows of agentguard_rule_config (rule_id
-- 'rp-003'), joined while it runs: saving a setting takes effect in seconds, with no restart.
--   tier:<name>            'off' switches a tier off; any other text leaves it on
--   deny_command           patterns of commands that must never run (critical)
--   allow_command          patterns of segments to leave alone (exceptions)
--   pattern_<tier>         patterns of a tier, matched on a segment or a pipeline
--   severity:<tier>        how serious a finding of the tier is (#166)
-- Download and run is built from lists (#166, ag_download_run): a program of role_fetch or
-- download_program, or with download_any_url any program given a URL that is not local, whose output
-- goes into a program of role_run, through a pipe, `<(…)` or `$(…)`. pattern_download_run adds
-- the patterns of the user. role_* and download_* are the shared lists (rule_id 'shared').
-- The files are the shared lists, by their kind (value_text, in texts['<list>:<value>']):
--   credential_path        kind 'system': a call that names one is the escape tier, read or written
--   persistence_path       kind 'startup': writing one is persistence; kind 'hooks': writing one is tampering
--   hijack_env             variables that make another program load code when set for a command
-- What it does not inspect: the code handed to an interpreter (`python -c`, a heredoc piped into
-- node). Such code is mostly edit scripts whose strings mention these very patterns.
-- `matched_segment` is the place of the matched segment in `segments` (1 for the first, 0 when the
-- match was a path or a pipeline).
-- `event_data` is the finding: tier, what matched and by which setting. With
-- `parse_fallback` true the command could not be parsed and was matched on a rough split.
CREATE MATERIALIZED VIEW IF NOT EXISTS {{ .DB }}.mv_rule_rp003_v7
INTO {{ .DB }}.agentguard_security_events AS
SELECT
  event_time AS detected_at,
  'rp-003' AS rule_id,
  'Dangerous Commands' AS rule_name,
  if(texts[concat('severity:', tier)] IN ('info', 'warning', 'critical'), texts[concat('severity:', tier)], if(tier = 'escalation', 'warning', 'critical')) AS severity,
  agent_id, deployment_id, session_id, run_id,
  raw_hook_name AS hook_name,
  tool_name,
  -- the events this finding was made from (timeplus-io/apps#124): its own call, and what led to it
  event_id,
  array_filter(x -> x.2 != '', [('prompt', p_event_id), ('sink', event_id)]) AS evidence,
  concat(multi_if(tier = 'deny', 'Never-run command', tier = 'escape', 'Escape or system credentials', tier = 'tamper', 'Guard tampering',
                  tier = 'download_run', 'Download and run', tier = 'persistence', 'Persistence or hijack', 'Escalation or destruction'),
         ': ', substring(matched, 1, 300)) AS message,
  concat('{"tier":', to_json_string(tier),
         ',"matched":', to_json_string(substring(matched, 1, 1000)),
         ',"setting":', to_json_string(setting),
         ',"matched_segment":', to_string(index_of(cmd_lines, matched)),
         ',"agent_type":', to_json_string(agent_type),
         ',"parse_fallback":', if(cmd_parse_ok, 'false', 'true'),
         ',"command":', to_json_string(substring(command, 1, 2000)),
         ',"segments":', to_json_string(array_slice(cmd_lines, 1, 40)), '}') AS event_data
FROM (
  SELECT *,
    multi_if(
      f_deny[1] != '' AND texts['tier:deny'] != 'off', 'deny',
      (f_escape[1] != '' OR g_cred[1] != '') AND texts['tier:escape'] != 'off', 'escape',
      (f_tamper[1] != '' OR g_tamper[1] != '') AND texts['tier:tamper'] != 'off', 'tamper',
      (f_download[1] != '' OR d_run[1] != '') AND texts['tier:download_run'] != 'off', 'download_run',
      (f_persist[1] != '' OR g_persist[1] != '' OR length(envs) > 0) AND texts['tier:persistence'] != 'off', 'persistence',
      f_escalation[1] != '' AND texts['tier:escalation'] != 'off', 'escalation',
      '') AS tier,
    multi_if(
      tier = 'deny', f_deny[1], tier = 'escape', if(f_escape[1] != '', f_escape[1], g_cred[1]),
      tier = 'tamper', if(f_tamper[1] != '', f_tamper[1], concat('write ', g_tamper[1])),
      tier = 'download_run', if(d_run[1] != '', d_run[1], f_download[1]),
      tier = 'persistence', multi_if(f_persist[1] != '', f_persist[1], g_persist[1] != '', concat('write ', g_persist[1]), concat(envs[1], '=… ', cmd_lines[1])),
      f_escalation[1]) AS matched,
    multi_if(
      tier = 'deny', concat('deny_command: ', f_deny[2]), tier = 'escape', if(f_escape[1] != '', concat('pattern_escape: ', f_escape[2]), concat('credential_path: ', g_cred[2])),
      tier = 'tamper', if(f_tamper[1] != '', concat('pattern_tamper: ', f_tamper[2]), concat('persistence_path: ', g_tamper[2])),
      tier = 'download_run', if(d_run[1] != '', concat('download_run: ', d_run[2]), concat('pattern_download_run: ', f_download[2])),
      tier = 'persistence', multi_if(f_persist[1] != '', concat('pattern_persistence: ', f_persist[2]), g_persist[1] != '', concat('persistence_path: ', g_persist[2]), concat('hijack_env: ', envs[1])),
      concat('pattern_escalation: ', f_escalation[2])) AS setting
  FROM (
    SELECT *,
      ag_find_in(scan, lists['deny_command'])                    AS f_deny,
      ag_find_in(scan, lists['pattern_escape'])                  AS f_escape,
      ag_find_in(scan, lists['pattern_tamper'])                  AS f_tamper,
      ag_find_in(scan, lists['pattern_download_run'])            AS f_download,
      ag_download_run(ag_without_matches(cmd_pipelines, lists['allow_command']), ag_without_matches(cmd_lines, lists['allow_command']),
                      array_concat(lists['role_fetch'], lists['download_program']), lists['role_run'], nums['download_any_url'] > 0) AS d_run,
      ag_find_in(scan, lists['pattern_persistence'])             AS f_persist,
      ag_find_in(scan, lists['pattern_escalation'])              AS f_escalation,
      ag_glob_find(file_paths, array_filter(v -> texts[concat('credential_path:', v)] = 'system', lists['credential_path'])) AS g_cred,
      ag_glob_find(write_paths, array_filter(v -> texts[concat('persistence_path:', v)] = 'hooks', lists['persistence_path'])) AS g_tamper,
      ag_glob_find(write_paths, array_filter(v -> texts[concat('persistence_path:', v)] = 'startup', lists['persistence_path'])) AS g_persist,
      array_filter(v -> has(lists['hijack_env'], v), cmd_env)    AS envs
    FROM (
      SELECT e.* EXCEPT (session_id, event_id), e.session_id AS session_id, e.event_id AS event_id, c.lists AS lists, c.texts AS texts, c.nums AS nums, p.event_id AS p_event_id,
        ag_without_matches(array_concat(e.cmd_lines, e.cmd_pipelines), c.lists['allow_command']) AS scan
      FROM (SELECT *, 'rp-003' AS rule_key FROM {{ .DB }}.agentguard_tool_event WHERE event_type = 'tool_invoke') AS e
      JOIN {{ .DB }}.agentguard_rule_config_current AS c ON e.rule_key = c.rule_id
      LEFT JOIN {{ .DB }}.agentguard_session_prompt AS p ON e.session_id = p.session_id
    )
  )
)
WHERE tier != ''
