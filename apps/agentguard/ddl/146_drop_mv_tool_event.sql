-- mv_tool_event_v2 replaces mv_tool_event: it carries the ids of the events a row was made from
-- (timeplus-io/apps#124). Dropped after the new view exists.
DROP VIEW IF EXISTS {{ .DB }}.mv_tool_event
