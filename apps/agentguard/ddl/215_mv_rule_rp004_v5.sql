-- rp-004 Supply chain (timeplus-io/apps#119). Replaces mv_rule_rp004.
--
-- Installing is ordinary work, so an install is not an alert. Every install goes to the inventory
-- (agentguard_installs); this rule reports one for what it is, where it comes from, how it is
-- installed and why:
--   critical  on the deny list or the malicious feed; a lookalike of a well-known name; a
--             downloaded script run at once from a host that is not trusted; an install that
--             outside content named and the user did not (the content rp-001 records)
--   warning   another index or registry; a git repository or a URL; for the whole machine (-g,
--             sudo); run without asking (npx -y); a new MCP server, plugin or editor extension;
--             a lockfile entry that points outside the registries
-- A named package from the default registry, `npm ci`, `pip install -r` and `npx <tool>` raise
-- nothing. Packages of `allow_package` and of a trusted scope (`trusted_registry`, such as
-- @your-org/*) are only checked against the deny list and the malicious feed.
--
-- The query is fixed; its lists are rows of agentguard_rule_config (rule_id 'rp-004'):
-- trusted_registry, allow_package, deny_package, reputation_check, popular_package (applied by
-- mv_installs), escalate_after_outside_content, watch_window_minutes, and (#167) reason:<reason>
-- ('off' switches a reason off), severity:<reason> (a finding is as serious as its most serious
-- reason), machine_wide_ecosystem (where installing for the whole machine is normal).
-- Not in this version: package age and download counts, and new dependencies added by editing a
-- manifest (package.json, requirements.txt).
CREATE MATERIALIZED VIEW IF NOT EXISTS {{ .DB }}.mv_rule_rp004_v5
INTO {{ .DB }}.agentguard_security_events AS
SELECT
  event_time AS detected_at,
  'rp-004' AS rule_id,
  'Supply Chain' AS rule_name,
  multi_if(has(reason_severity, 'critical'), 'critical', has(reason_severity, 'warning'), 'warning', 'info') AS severity,
  agent_id, deployment_id, session_id, run_id,
  raw_hook_name AS hook_name,
  tool_name,
  -- the events this finding was made from (timeplus-io/apps#124): its own call, and what led to it
  event_id,
  array_filter(x -> x.2 != '', [('source', if(has(reasons, 'after_outside_content'), if(echo_m, m_event_id, s_event_id), '')), ('sink', event_id)]) AS evidence,
  concat(multi_if(reasons[1] = 'denied', 'Denied package', reasons[1] = 'malicious', 'Known malicious package', reasons[1] = 'lookalike', concat('Lookalike of ', lookalike),
                  reasons[1] = 'script', 'Downloaded script run at once', reasons[1] = 'after_outside_content', 'Install named by outside content',
                  reasons[1] = 'custom_index', 'Install from another index', reasons[1] = 'git_or_url', 'Install from a repository or URL',
                  reasons[1] = 'global_or_sudo', 'Install for the whole machine', reasons[1] = 'run_without_asking', 'Package downloaded and run without asking',
                  reasons[1] = 'mcp_or_plugin', 'New MCP server, plugin or extension', 'Lockfile entry outside the registries'),
         ': ', ecosystem, ' ', substring(package, 1, 200)) AS message,
  concat('{"reasons":', to_json_string(reasons),
         ',"ecosystem":', to_json_string(ecosystem), ',"package":', to_json_string(substring(package, 1, 300)), ',"version":', to_json_string(version),
         ',"method":', to_json_string(method), ',"source_kind":', to_json_string(source_kind), ',"source":', to_json_string(substring(source, 1, 300)),
         ',"global":', if(is_global, 'true', 'false'), ',"sudo":', if(is_sudo, 'true', 'false'), ',"lookalike":', to_json_string(lookalike),
         ',"advisory":', to_json_string(advisory),
         ',"outside_tool":', to_json_string(if(has(reasons, 'after_outside_content'), if(echo_m, m_tool, s_tool), '')),
         ',"outside_ref":', to_json_string(if(has(reasons, 'after_outside_content'), substring(if(echo_m, m_ref, s_ref), 1, 300), '')),
         ',"user_asked":', to_json_string(substring(prompt, 1, 300)),
         ',"agent_type":', to_json_string(agent_type), ',"segment":', to_json_string(segment), '}') AS event_data
FROM (
  SELECT *,
    array_filter(r -> r != '', [
      if(has(lists['deny_package'], pkg_key) AND texts['reason:denied'] != 'off', 'denied', ''),
      if(advisory_pkg != '' AND has(lists['reputation_check'], 'malicious'), 'malicious', ''),
      if(lookalike != '' AND NOT trusted AND has(lists['reputation_check'], 'typosquat'), 'lookalike', ''),
      if(method = 'script' AND NOT has(lists['trusted_registry'], source_host) AND texts['reason:script'] != 'off', 'script', ''),
      if((echo_s OR echo_m) AND NOT trusted AND nums['escalate_after_outside_content'] > 0 AND method != 'manifest_install', 'after_outside_content', ''),
      if(source_kind = 'custom_index' AND NOT trusted AND NOT has(lists['trusted_registry'], source_host) AND texts['reason:custom_index'] != 'off', 'custom_index', ''),
      if(source_kind IN ('git', 'url') AND method NOT IN ('mcp_add', 'lockfile_edit') AND NOT trusted AND NOT has(lists['trusted_registry'], source_host) AND texts['reason:git_or_url'] != 'off', 'git_or_url', ''),
      if((is_global OR is_sudo) AND NOT trusted AND method IN ('install', 'ephemeral_exec') AND NOT has(lists['machine_wide_ecosystem'], ecosystem) AND texts['reason:global_or_sudo'] != 'off', 'global_or_sudo', ''),
      if(method = 'ephemeral_exec' AND is_yes AND NOT trusted AND texts['reason:run_without_asking'] != 'off', 'run_without_asking', ''),
      if(method IN ('mcp_add', 'plugin_add', 'extension_add') AND NOT trusted AND texts['reason:mcp_or_plugin'] != 'off', 'mcp_or_plugin', ''),
      if(method = 'lockfile_edit' AND texts['reason:lockfile_url'] != 'off', 'lockfile_url', '')]) AS reasons,
    array_map(r -> if(texts[concat('severity:', r)] IN ('info', 'warning', 'critical'), texts[concat('severity:', r)],
                      if(has(['denied', 'malicious', 'lookalike', 'script', 'after_outside_content'], r), 'critical', 'warning')), reasons) AS reason_severity
  FROM (
    SELECT *,
      has(lists['allow_package'], pkg_key) OR array_exists(t -> starts_with(t, '@') AND starts_with(package, replace(t, '*', '')), lists['trusted_registry']) AS trusted,
      length(needle) >= 4 AND position(lower(prompt), needle) = 0 AND s_tool != '' AND event_time > s_at AND event_time <= add_seconds(s_at, window_s) AND position(lower(s_content), needle) > 0 AS echo_s,
      length(needle) >= 4 AND position(lower(prompt), needle) = 0 AND m_tool != '' AND event_time > m_at AND event_time <= add_seconds(m_at, window_s) AND position(lower(m_content), needle) > 0 AS echo_m
    FROM (
      SELECT i.* EXCEPT (session_id, tool_name, package, ecosystem, source_kind, event_id), i.event_id AS event_id, i.session_id AS session_id, i.tool_name AS tool_name, i.package AS package, i.ecosystem AS ecosystem, i.source_kind AS source_kind,
        c.lists AS lists, c.nums AS nums, c.texts AS texts,
        concat(i.ecosystem, ':', lower(i.package)) AS pkg_key,
        lower(if(i.source_kind IN ('git', 'url', 'script_url', 'custom_index') AND i.source_host != '', i.source_host, i.package)) AS needle,
        to_int(least(if(c.nums['watch_window_minutes'] > 0, c.nums['watch_window_minutes'], 10), 60) * 60) AS window_s,
        mal.package AS advisory_pkg, mal.advisory AS advisory,
        s.at AS s_at, s.tool_name AS s_tool, s.source_ref AS s_ref, s.content AS s_content, s.event_id AS s_event_id,
        m.at AS m_at, m.tool_name AS m_tool, m.source_ref AS m_ref, m.content AS m_content, m.event_id AS m_event_id,
        p.prompt AS prompt
      FROM (SELECT *, 'rp-004' AS rule_key, lower(package) AS package_lc FROM {{ .DB }}.agentguard_installs) AS i
      JOIN {{ .DB }}.agentguard_rule_config_current AS c ON i.rule_key = c.rule_id
      LEFT JOIN {{ .DB }}.agentguard_pkg_malicious AS mal ON i.ecosystem = mal.ecosystem AND i.package_lc = mal.package
      LEFT JOIN {{ .DB }}.agentguard_session_source AS s ON i.session_id = s.session_id
      LEFT JOIN {{ .DB }}.agentguard_session_marked_source AS m ON i.session_id = m.session_id
      LEFT JOIN {{ .DB }}.agentguard_session_prompt AS p ON i.session_id = p.session_id
    )
  )
)
WHERE length(reasons) > 0
