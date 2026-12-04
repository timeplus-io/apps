-- The query of each materialized view as AgentGuard installed it (timeplus-io/apps#136).
-- The Threat Monitoring page compares it with the query the view runs now. When someone has
-- recreated a view with other SQL, "How it works" hides its explanation, which describes the
-- installed query, and shows the lines that differ.
--   view          the name of the materialized view
--   app_version   the AgentGuard version that recorded the row
--   query         its `create_table_query` from system.tables, as the server stored it
-- Filled by 173_record_view_installed.sql. The earliest row of a view counts, so a later row can
-- never replace what was installed. Nothing else writes it and no rule reads it.
CREATE MUTABLE STREAM IF NOT EXISTS {{ .DB }}.agentguard_view_installed
(
  view          string,
  app_version   string,
  query         string,
  installed_at  datetime64(3) DEFAULT now64(3)
)
PRIMARY KEY (view, installed_at)
