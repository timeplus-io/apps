-- Packages known to be malicious (timeplus-io/apps#119), for example the MAL- advisories of the
-- OSV malicious-packages feed. Empty at install: load it with your own sync job. rp-004 reports
-- an install of a listed package as critical.
CREATE MUTABLE STREAM IF NOT EXISTS {{ .DB }}.agentguard_pkg_malicious
(
  ecosystem  string,
  package    string,
  advisory   string DEFAULT '',
  updated_at datetime64(3) DEFAULT now64(3)
)
PRIMARY KEY (ecosystem, package)
