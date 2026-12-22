-- timeplus-io/apps#217: the SQL of the issue, one statement per file.
-- An event, parsed into parts. One row per event.
CREATE STREAM IF NOT EXISTS {{ .DB }}.agentguard_call (
  event_time datetime64(3), session_id string, agent_type string, agent_id string, deployment_id string, run_id string,
  event_id string, event_type string, tool_name string,
  call_id string,                                                             -- the tool call: the same on its call event and its result event
  prompt string, turn string, outcome string,
  part_kind array(string), part_text array(string), part_seg array(uint8),   -- one entry per part; seg 0 = the whole call
  part_facts array(array(string)),                                            -- the facts a part brings with it, as 'fact=value' (a package has them)
  fed array(array(uint8))                                                     -- fed[i]: the segments whose output segment i reads, through |, $(...) or <(...)
) SETTINGS event_time_column='event_time'
