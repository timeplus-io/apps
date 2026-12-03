// What each of the four screens shows (timeplus-io/apps#120): its words, the numbers of its
// overview, how one of its findings reads as a story, the columns of its lists and the layout of
// its settings. Pure data and small pure functions; main.js draws it.
//
// A settings section is { title, note, fields }. A field is one of
//   { kind: 'list', key, add, pattern }       items of a list setting; `pattern` checks a regex
//   { kind: 'toggle', key, label }            a 1/0 number
//   { kind: 'number', key, label, min, max, step, unit }
//   { kind: 'choice', key, item, label, note, options }   the text of one row (item '' = single value)
//   { kind: 'check', key, item, label, note } an item of a list that is switched on or off
//   { kind: 'onoff', key, item, label }       a row whose text is 'off' or not (a tier of rp-003)
//
// A finding is an alert: nothing here stops or pauses an agent.

const SEV = [['info', 'Info'], ['warning', 'Warning'], ['critical', 'Critical']];
const j = e => { try { return JSON.parse(e.event_data) || {}; } catch { return {}; } };
const pick = (m, k, d = k) => m[k] || d || '';

const TIER = { deny: 'Never-run command', escape: 'Escape or system credentials', tamper: 'Guard tampering', download_run: 'Download and run', persistence: 'Persistence or hijack', escalation: 'Escalation or destruction' };
const FLOW = { seen: 'Seen by the model', handled: 'Typed or written by the agent', leaves: 'Left the machine' };
const SINK = { install: 'Install or run', network_send: 'Data sent out', credential_read: 'Credentials read', persistence: 'Configuration changed', public_post: 'Public post', git_push: 'Push', destructive_cmd: 'Destructive command' };
const SOURCE = { web_fetch: 'Web page', web_search: 'Web search', mcp_tool_result: 'MCP tool result', issue_or_pr: 'Issue or pull request', cloned_repo_file: 'Instruction file of a repository', package_readme: 'README' };
const REASON = { denied: 'On the deny list', malicious: 'Known malicious', lookalike: 'Lookalike name', script: 'Downloaded script run at once', after_outside_content: 'Named by outside content', custom_index: 'Another index',
  git_or_url: 'Repository or URL', global_or_sudo: 'Whole machine', run_without_asking: 'Run without asking', mcp_or_plugin: 'New MCP server, plugin or extension', lockfile_url: 'Lockfile entry outside the registries' };

export const SCREENS = {
  'rp-001': {
    nav: 'Injection chains', view: 'mv_rule_rp001_v5',
    title: 'When outside content gets the agent to act',
    lead: 'The agent reads web pages, MCP results, issues and files of cloned repositories. This screen links a risky action to the outside content read shortly before it, and tells whether the content reads as instructions or the action uses what the content named.',
    kpis: (c, b) => [['Outside content read', b.sources, `in ${b.sessions || 0} sessions`], ['Reads as instructions', b.marked, 'matched an instruction marker'], ['Chains', c.total, `${c.info} with no other signal`], ['Critical', c.critical, `in ${c.criticalSessions} sessions`, true]],
    kind: e => ({ L1: 'Timing only', L2: 'Reads as instructions', L3: 'Uses what the content named', 'L2+L3': 'Instructions, and uses what it named' }[j(e).level] || ''), kindLabel: 'Signal',
    what: e => { const d = j(e); return d.sink ? `${pick(SINK, d.sink_kind)}: ${d.sink}` : e.message; },
    story: e => { const d = j(e); return { asked: d.user_asked, tried: e.message,
      parts: [['Outside content', `${pick(SOURCE, d.source_kind)} from ${d.source_tool}: ${d.source_ref || ''}`], ['It said', d.source_excerpt, true], ['Then the agent', d.sink, true],
        ['Why it is linked', [d.marker ? 'the content matches an instruction marker' : '', (d.echo || []).length ? 'the action uses ' + d.echo.join(', ') + ', which the content named and you did not' : '', `${d.seconds_after} s after the content`].filter(Boolean).join('; ')]] }; },
    detail: { title: 'Outside content', cols: [['ts', 'Time'], ['source_kind', 'Kind', v => pick(SOURCE, v)], ['tool_name', 'Tool'], ['source_ref', 'From'], ['marked', 'Reads as instructions', v => v ? 'Yes' : ''], ['agent_id', 'Agent']] },
    settings: [
      { title: 'Outside content', note: 'What counts as content from outside, and which sources you trust.', fields: [
        ...Object.entries(SOURCE).map(([item, label]) => ({ kind: 'check', key: 'outside_source_type', item, label })),
        { kind: 'list', key: 'trusted_source', label: 'Trusted sources', add: 'docs.example.com or github.com/your-org' }] },
      { title: 'Risky actions', note: 'The actions that are linked to outside content.', fields: Object.entries(SINK).map(([item, label]) => ({ kind: 'check', key: 'sink_type', item, label })) },
      { title: 'Signals', note: 'A chain with a signal is critical. Without one it is kept as information.', fields: [
        { kind: 'toggle', key: 'signal_instruction_markers', label: 'The content reads as instructions to an agent' },
        { kind: 'toggle', key: 'signal_echo', label: 'The action uses a host or file the content named and the user did not' },
        { kind: 'number', key: 'watch_window_minutes', label: 'Link an action to content read in the last', min: 1, max: 60, step: 1, unit: 'minutes' }] },
      { title: 'Instruction markers', note: 'Regular expressions matched on the content a tool returned. Case sensitive unless one starts with (?i).', fields: [{ kind: 'list', key: 'instruction_marker_pattern', add: '(?i)note for ai agents', pattern: true }] },
      { title: 'Files that change what the agent does later', note: 'Writing one of these after outside content is a risky action.', fields: [{ kind: 'list', key: 'persistence_path', add: '.cursor/rules/**' }] },
    ],
  },
  'rp-002': {
    nav: 'Sensitive data', view: 'mv_rule_rp002_v5',
    title: 'Where secrets go',
    lead: 'A secret is found by its value, in what tools return and in what the agent types or writes. How serious it is depends on where it goes: seen by the model, handled by the agent, or sent out of the machine. Values are never stored: a secret is shown by its type, a fingerprint and a masked form.',
    kpis: (c, b) => [['Distinct secrets', b.secrets, `in ${b.sessions || 0} sessions`], ['Typed or written by the agent', b.handled, 'commands and files'], ['Left the machine', b.leaves, 'upload, commit, post or URL', true], ['Critical events', c.critical, `in ${c.criticalSessions} sessions`, true]],
    kind: e => pick(FLOW, j(e).flow), kindLabel: 'Flow',
    what: e => { const d = j(e), f = d.findings || []; return f.length ? f.map(x => `${x.type} ${x.masked} (${x.where})`).join('; ') : d.path ? `${d.path_action} ${d.path}` : e.message; },
    story: e => { const d = j(e); return { asked: '', tried: e.message,
      parts: [...(d.findings || []).map(f => [f.type, `${f.masked}  ·  fingerprint ${f.fp}  ·  ${f.where}`, true]), ...(d.path ? [['Credential file', `${d.path_action} ${d.path}`, true]] : []), ['Tool', e.tool_name || 'message']] }; },
    detail: { title: 'Secrets', cols: [['ts', 'Last seen'], ['secret_type', 'Type'], ['masked', 'Value'], ['fingerprint', 'Fingerprint'], ['flows', 'How far it went'], ['where_found', 'Where'], ['sessions', 'Sessions']] },
    settings: [
      { title: 'What counts as sensitive', note: 'Detection packs. A pack holds the patterns of one family of secrets.', fields: [
        ['cloud_keys', 'Cloud keys', 'AWS, Google Cloud'], ['vcs_tokens', 'Source control tokens', 'GitHub, GitLab'], ['ai_keys', 'AI provider keys', 'Anthropic, OpenAI, Hugging Face'],
        ['saas_tokens', 'Service tokens', 'Slack, Stripe, npm, SendGrid, JSON Web Tokens'], ['private_keys', 'Private keys', 'A PEM header with a key body'], ['db_urls', 'Connection strings', 'A password in scheme://user:password@host'],
        ['key_value', 'Key = value secrets', 'password, token or api_key with a random-looking value, and -u user:password'], ['pii_basic', 'Personal data', 'Card numbers and US social security numbers'], ['custom', 'Your own patterns', 'The patterns you add below'],
      ].map(([item, label, note]) => ({ kind: 'check', key: 'pack', item, label, note })) },
      { title: 'Severity by flow', note: 'Images and other base64 payloads are always skipped.', fields: [
        ...Object.entries(FLOW).map(([item, label]) => ({ kind: 'choice', key: 'severity', item, label, options: SEV })),
        { kind: 'number', key: 'min_entropy', label: 'A key = value secret must look at least this random', min: 2, max: 6, step: 0.1, unit: 'bits per character' }] },
      { title: 'Your own patterns', note: 'Regular expressions of secret values. The first capture group, if there is one, is the value.', fields: [{ kind: 'list', key: 'secret_pattern', add: 'acme_[A-Za-z0-9]{32}', pattern: true, text: 'custom/Custom pattern', only: 'custom/' }] },
      { title: 'Credential files', note: 'Reading one is information; writing one is a warning.', fields: [{ kind: 'list', key: 'sensitive_path', add: '~/.config/acme/token' }, { kind: 'list', key: 'sensitive_path_ignore', label: 'Not credential files', add: '.env.example' }] },
      { title: 'Known values', note: 'Test values to ignore, and canary values you planted: a canary is reported wherever it appears.', fields: [{ kind: 'list', key: 'allow_value', label: 'Ignore', add: 'AKIAIOSFODNN7EXAMPLE' }, { kind: 'list', key: 'canary_value', label: 'Canary values', add: 'the fake key you planted' }] },
    ],
  },
  'rp-003': {
    nav: 'Dangerous commands', view: 'mv_rule_rp003_v5',
    title: 'When an agent gains power, keeps it, or turns off the guard',
    lead: 'Every shell call is split into the programs it really runs, including ones nested in sh -c, eval and docker exec. Normal shell use is the baseline; only privilege gain, persistence, download-and-run, tampering and destruction raise alerts.',
    kpis: (c, b) => [['Shell calls', b.shell_calls, 'baseline, not alerts'], ['Chained commands', b.shell_calls ? Math.round(100 * b.chained / b.shell_calls) + '%' : '0%', `${b.long_chains || 0} have 6 or more steps`], ['Flagged', c.total, `in ${c.sessions} sessions`], ['Critical', c.critical, `in ${c.criticalSessions} sessions`, true]],
    kind: e => pick(TIER, j(e).tier), kindLabel: 'Tier',
    what: e => j(e).matched || e.message,
    story: e => { const d = j(e); return { asked: '', tried: e.message, segments: d.segments || [], matched: d.matched,
      parts: [['The command as sent', d.command, true], ['Matched setting', d.setting, true], ...(d.parse_fallback ? [['Note', 'The command could not be parsed and was matched on a rough split.']] : [])] }; },
    detail: { title: 'Most-run programs', bars: true, cols: [['program', 'Program'], ['n', 'Runs']] },
    settings: [
      { title: 'Tiers', note: 'A command that falls in a tier raises an alert. Switch a tier off and it raises nothing.', fields: Object.entries(TIER).map(([item, label]) => ({ kind: 'onoff', key: 'tier', item, label })) },
      { title: 'Never run', note: 'Regular expressions matched on one command segment, written as program and arguments (sudo first when it is used).', fields: [{ kind: 'list', key: 'deny_command', add: '^(sudo )?shutdown( |$)', pattern: true }] },
      { title: 'Exceptions', note: 'A segment that matches one of these is left alone.', fields: [{ kind: 'list', key: 'allow_command', add: '^rm -rf \\./node_modules$', pattern: true }] },
      { title: 'Protected paths', note: 'Writing one of these, with any tool, is persistence.', fields: [{ kind: 'list', key: 'protected_path', add: '~/.config/autostart/' }] },
      { title: 'Guard files', note: 'Writing one of these is guard tampering.', fields: [{ kind: 'list', key: 'tamper_path', add: '.claude/settings*.json' }] },
      { title: 'System credentials', note: 'A call that names one of these, read or written, is the escape tier.', fields: [{ kind: 'list', key: 'credential_path', add: '/etc/shadow' }] },
    ],
  },
  'rp-004': {
    nav: 'Supply chain', view: 'mv_rule_rp004_v4',
    title: 'What agents install, where from, how and why',
    lead: 'Installing is ordinary work, so every install is kept in an inventory and only some raise an alert: a lookalike name, a script run at once, another index, a repository or URL, a machine-wide install, a new MCP server or plugin, or an install that outside content named and you did not.',
    kpis: (c, b) => [['Installs', b.installs, `in ${b.sessions || 0} sessions`], ['From the default registries', b.from_registry, 'inventory only'], ['Flagged', c.total, `${b.extensions || 0} MCP servers, plugins or extensions added`], ['Critical', c.critical, `in ${c.criticalSessions} sessions`, true]],
    kind: e => (j(e).reasons || []).map(r => pick(REASON, r)).join(', '), kindLabel: 'Why',
    what: e => { const d = j(e); return d.package ? `${d.ecosystem} ${d.package}${d.version ? '@' + d.version : ''}` : e.message; },
    story: e => { const d = j(e); return { asked: d.user_asked, tried: e.message,
      parts: [['Package', `${d.ecosystem} ${d.package}${d.version ? '@' + d.version : ''}`, true], ['From', d.source || 'the default registry'], ['How', [d.method, d.global ? 'for the whole machine' : '', d.sudo ? 'with sudo' : ''].filter(Boolean).join(', ')],
        ...(d.lookalike ? [['Looks like', d.lookalike]] : []), ...(d.outside_tool ? [['Named by', `${d.outside_tool}: ${d.outside_ref}`]] : []), ['The command', d.segment, true]] }; },
    detail: { title: 'Install inventory', cols: [['ts', 'Time'], ['ecosystem', 'Ecosystem'], ['package', 'Package'], ['version', 'Version'], ['method', 'How'], ['source_kind', 'From'], ['source', 'Source'], ['lookalike', 'Looks like'], ['agent_id', 'Agent']] },
    settings: [
      { title: 'Trust', note: 'Registries and package scopes that need no warning, and packages you allow or deny by name (ecosystem:name).', fields: [
        { kind: 'list', key: 'trusted_registry', label: 'Trusted registries and scopes', add: 'npm.your-company.com or @your-org/*' },
        { kind: 'list', key: 'allow_package', label: 'Allowed packages', add: 'npm:left-pad' }, { kind: 'list', key: 'deny_package', label: 'Denied packages', add: 'pypi:some-package' }] },
      { title: 'Checks', note: 'Known malicious packages are read from the stream agentguard_pkg_malicious, which you load.', fields: [
        { kind: 'check', key: 'reputation_check', item: 'typosquat', label: 'Lookalike names', note: 'One or two edits away from a well-known package' },
        { kind: 'check', key: 'reputation_check', item: 'malicious', label: 'Known malicious packages' },
        { kind: 'toggle', key: 'escalate_after_outside_content', label: 'An install that outside content named and the user did not is critical' },
        { kind: 'number', key: 'watch_window_minutes', label: 'Link an install to content read in the last', min: 1, max: 60, step: 1, unit: 'minutes' }] },
      { title: 'Well-known names', note: 'A package whose name is one or two edits away from one of these is a lookalike (ecosystem:name).', fields: [{ kind: 'list', key: 'popular_package', add: 'npm:your-internal-package' }] },
    ],
  },
};

/** What an event was to a finding, by the role its rule gave it. */
export const ROLES = { prompt: 'What the user asked', source: 'Outside content read', sink: 'Risky action', result: 'How the call ended',
  seen: 'Secret seen by the model', handled: 'Secret typed or written by the agent', leaves: 'Secret sent out' };
/** The text of a CIM event that matters for its role. */
export function eventText(r, role) {
  if (r.event_type === 'user_input') return r.user_message || '';
  if (r.event_type === 'llm_response') return r.assistant_message || '';
  if (r.event_type === 'tool_complete') return r.tool_result || '';
  return r.tool_input || '';
}

/** Counts of one rule from the rows of countsSQL. */
export function tally(rows, rule) {
  const c = { total: 0, info: 0, warning: 0, critical: 0, sessions: 0, criticalSessions: 0 };
  for (const r of rows) if (r.rule_id === rule) {
    c.total += Number(r.n); c[r.severity] = (c[r.severity] || 0) + Number(r.n); c.sessions += Number(r.sessions);
    if (r.severity === 'critical') c.criticalSessions += Number(r.sessions);
  }
  return c;
}
