-- What a person decided about a finding (timeplus-io/apps#129). A finding with no row here, or
-- with an empty status, still needs a look when it is critical or a warning.
--   finding_id  the rule and the id of the flagged event: 'rp-003|<event_id>'
--   status      'reviewed' (someone looked at it), 'expected' (it was allowed as an exception),
--               '' (reopened)
-- Written by the Threat Monitoring page with the viewer's session. No rule reads it.
CREATE MUTABLE STREAM IF NOT EXISTS {{ .DB }}.agentguard_finding_status
(
  finding_id  string,
  status      string,
  note        string DEFAULT '',
  updated_by  string DEFAULT 'console',
  updated_at  datetime64(3) DEFAULT now64(3)
)
PRIMARY KEY (finding_id)
