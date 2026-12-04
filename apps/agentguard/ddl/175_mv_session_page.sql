-- Fills agentguard_session_page from the browser calls of every agent (timeplus-io/apps#141).
-- The page is the URL the call was given (`url` when it is an argument of its own, not text inside
-- a script), or else the one its result reports: `- Page URL: …` (Playwright), `URL: …` and
-- `Navigated to …` (Claude in Chrome), or the tab the call ran on in a `Tab Context` block.
-- The same expressions are in mv_outside_content_v3; change both together.
CREATE MATERIALIZED VIEW IF NOT EXISTS {{ .DB }}.mv_session_page
INTO {{ .DB }}.agentguard_session_page AS
SELECT session_id, event_time AS at, tool_name, if(target_url != '', target_url, result_url) AS url, event_id
FROM (
  SELECT *,
    if(url != '' AND position(command, url) = 0, url, '') AS target_url,
    multi_if(
      extract(result_text, '(?m)(?:^- Page URL: |^URL: |Navigated to )(\\S+)') != '', extract(result_text, '(?m)(?:^- Page URL: |^URL: |Navigated to )(\\S+)'),
      extract(result_text, 'Executed on tabId: (\\d+)') != '',
        extract(array_first(t -> starts_with(t, concat(extract(result_text, 'Executed on tabId: (\\d+)'), ':')), split_by_string('• tabId ', result_text)), '^\\d+: "[^\\n]*" \\("([^"\\n]+)"\\)'),
      '') AS result_url
  FROM {{ .DB }}.agentguard_tool_event
  WHERE event_type = 'tool_complete' AND session_id != '' AND command_kind != 'shell'
    AND match(lower(tool_name), 'browser|chrome|playwright|puppeteer|navigate')
)
WHERE target_url != '' OR result_url != ''
