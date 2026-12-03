-- Each secret rp-002 found, once per session and flow (timeplus-io/apps#116): what it is, its
-- fingerprint, how far it went and where it was last seen. The value is not stored. The same
-- fingerprint in two sessions is the same secret.
CREATE MUTABLE STREAM IF NOT EXISTS {{ .DB }}.agentguard_secret_flows
(
  session_id    string,
  fingerprint   string,
  flow          string,
  secret_type   string,
  pack          string,
  masked        string,
  where_found   string,
  agent_id      string,
  deployment_id string,
  agent_type    string,
  tool_name     string,
  last_seen     datetime64(3),
  last_event_id string
)
PRIMARY KEY (session_id, fingerprint, flow)
