-- Records the query of every materialized view of this app that has no record yet
-- (timeplus-io/apps#136). It runs at every install and upgrade and has to stay the last resource,
-- after every view is created. A view that already has a row is skipped, so an upgrade never
-- records a query that was changed by hand as the installed one. A new view version (`_v6`) has a
-- new name and is recorded by the release that brings it.
-- On the first upgrade from a version before 0.20.0 the views are recorded as they are then.
-- The views that have a record are read as one array: `name NOT IN (SELECT …)` over system.tables is
-- refused at install ("Not-ready Set", Timeplus 3.5.1).
-- The version below is this release's: a unit test compares it with manifest.yaml.
INSERT INTO {{ .DB }}.agentguard_view_installed (view, app_version, query)
SELECT name, '0.20.10', create_table_query
FROM system.tables
WHERE database = '{{ .DB }}' AND engine = 'MaterializedView'
  AND NOT has((SELECT group_array(view) FROM table({{ .DB }}.agentguard_view_installed)), name)
