-- Until its official release AgentGuard has no upgrade path (timeplus-io/apps#202): a new version is
-- installed clean. This first file stops an upgrade before it changes anything: over an installed
-- version the later files would create views beside the ones that run (every row written twice) and
-- write the shipped settings over the ones a user changed. Uninstall the app, then install.
SELECT throw_if(count() > 0, 'AgentGuard has no upgrade path before its official release: uninstall the app, then install this version (timeplus-io/apps#202)')
FROM system.tables WHERE database = '{{ .DB }}'
