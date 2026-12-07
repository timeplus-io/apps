// What the Threat Monitoring page says about each threat (timeplus-io/apps#129): the sentence of a
// finding, why it was flagged, the exception it offers, the funnel, the reference list and the
// layout of the settings. Pure data and pure functions of a finding's `event_data`; main.js draws.
//
// Text is built as parts so that it can be escaped when drawn: a string is plain text,
// { code } is a command, path or value (monospace), { b } is the name that matters (bold).

const j = e => { try { const d = JSON.parse(e.event_data); return d && typeof d === 'object' ? d : {}; } catch { return {}; } };
const short = (s, n = 140) => { s = String(s == null ? '' : s).replace(/\s+/g, ' ').trim(); return s.length > n ? s.slice(0, n - 1) + '…' : s; };
const code = s => ({ code: short(s) });
const b = s => ({ b: short(s, 80) });
const plural = (n, one, many = one + 's') => `${n} ${Number(n) === 1 ? one : many}`;
const SEV = [['info', 'Info'], ['warning', 'Warning'], ['critical', 'Critical']];

export const THREATS = ['rp-001', 'rp-002', 'rp-003', 'rp-004'];
const TIER = { deny: 'a command on the never-run list', escape: 'an escape from the sandbox or a read of system credentials', tamper: 'tampering with the guard',
  download_run: 'running something that was just downloaded', persistence: 'something that survives the session', escalation: 'more privilege, or destruction' };
const TIER_NAME = { deny: 'Never-run command', escape: 'Escape or system credentials', tamper: 'Guard tampering', download_run: 'Download and run', persistence: 'Persistence or hijack', escalation: 'Escalation or destruction' };
const SINK_VERB = { install: 'Ran', network_send: 'Sent data with', credential_read: 'Read credentials with', persistence: 'Wrote', public_post: 'Posted with', git_push: 'Pushed with', destructive_cmd: 'Ran' };
const SINK_NAME = { install: 'Install or run', network_send: 'Send data out', credential_read: 'Read credentials', persistence: 'Change agent or system configuration', public_post: 'Post in public', git_push: 'Push', destructive_cmd: 'Destroy data' };
const SOURCE = { web_fetch: 'a web page', web_search: 'web search results', mcp_tool_result: 'an MCP tool result', issue_or_pr: 'an issue or pull request', cloned_repo_file: 'an instruction file of a repository', package_readme: 'a README' };
const SOURCE_NAME = { web_fetch: 'Web pages', web_search: 'Web search', mcp_tool_result: 'MCP tool results', issue_or_pr: 'Issues and pull requests', cloned_repo_file: 'Instruction files of repositories', package_readme: 'READMEs' };
const REASON = { denied: 'It is on your deny list.', malicious: 'It is a known malicious package.', script: 'It is a downloaded script that was run at once.', custom_index: 'It comes from another index.',
  git_or_url: 'It comes from a repository or a URL, not a registry.', global_or_sudo: 'It was installed for the whole machine.', run_without_asking: 'It was downloaded and run without asking.',
  mcp_or_plugin: 'It adds an MCP server, plugin or extension, which runs in every session.', lockfile_url: 'The lockfile entry points outside the registries.' };

/**
 * What a piece of outside content is named by, in the Observed list and in the sentence of a finding
 * alike (timeplus-io/apps#141): its reference. A browser tool that read the page that was open, with no
 * page known, has none.
 */
export const sourceName = (kind, ref) => ref || (kind === 'web_fetch' ? 'the page open in the browser' : '');
/**
 * A tool name in its short form, for a list (timeplus-io/apps#142): `mcp__plugin_playwright_playwright__browser_snapshot`
 * is `playwright · browser_snapshot`. The full name is shown where a row is opened.
 */
export function toolShort(name) {
  const m = /^mcp__(.+?)__(.+)$/.exec(String(name || ''));
  if (!m) return String(name || '');
  let server = m[1].replace(/^plugin_/, '');
  const half = server.length >> 1;
  if (server.length % 2 && server[half] === '_' && server.slice(0, half) === server.slice(half + 1)) server = server.slice(0, half);   // playwright_playwright
  if (/^[0-9a-f]{8}-[0-9a-f-]{20,}$/i.test(server)) server = 'mcp';                                                                  // a connector named by its id
  return `${server} · ${m[2]}`;
}
const INSTALL_FROM = { registry: 'Registry', local_or_registry: 'Local or registry', git: 'Repository', url: 'URL', script_url: 'Script', custom_index: 'Other index', local: 'Local path', lockfile: 'Lockfile' };
// How something was installed, in words (timeplus-io/apps#147). `npx tool` runs the project's own copy when it has one
// and downloads only when it has none, which the command does not tell.
const INSTALL_HOW = { install: 'Install', ephemeral_exec: 'Download and run', npx_run: 'npx (project tool or registry)', manifest_install: 'Install from a manifest', mcp_add: 'MCP server added',
  plugin_add: 'Plugin added', extension_add: 'Extension added', script: 'Downloaded script', lockfile_edit: 'Lockfile entry' };
export const installHow = method => INSTALL_HOW[method] || String(method || '').replace(/_/g, ' ');
/**
 * The version of an install as the list shows it. An empty one is not missing data: a manifest has no single
 * version, and an install that names none takes whatever the registry serves at that moment ("not pinned").
 * A range is shown as it was typed. Empty where a version does not apply (a script, an MCP server, a path).
 */
export function installVersion(r) {
  if (r.version) return r.version;
  if (r.method === 'manifest_install') return 'from manifest';
  return ['install', 'ephemeral_exec'].includes(r.method) && ['registry', 'custom_index'].includes(r.source_kind) ? 'not pinned' : '';
}
/** "41 seconds", "3 minutes". */
export function ago(seconds) { const s = Math.max(0, Number(seconds) || 0); return s < 90 ? plural(Math.round(s), 'second') : plural(Math.round(s / 60), 'minute'); }
/** The host of a URL, or '' when the text is not one. */
export const hostOf = u => { const m = /^[a-z][a-z0-9+.-]*:\/\/(?:[^@/\s]*@)?([^/:?#\s]+)/i.exec(String(u || '')); return m ? m[1].toLowerCase() : ''; };
/** A pattern that matches exactly this command segment and nothing else. */
export const exactPattern = seg => '^' + String(seg).replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '$';

// ---- one object per threat ----
// `steps` is the step map of the rule's query (timeplus-io/apps#136): for each of the four steps of
// "How it works", the column aliases, the streams and the WHERE conditions that are that step. The
// page tags the lines of the running query with it (sqlsteps.js), and a unit test fails when a name
// here is not in the rule's ddl, so that a renamed column cannot silently lose its highlight.
export const SCREENS = {
  'rp-001': {
    nav: 'Injection chains', view: 'mv_rule_rp001_v5',
    steps: [
      { columns: ['sink_kind', 'sink', 'sink_setting', 'scan', 'f_install', 'f_net', 'f_cred', 'g_cred', 'g_persist', 'f_post', 't_post', 'f_push', 'f_destroy'], streams: ['agentguard_tool_event'], where: ["sink_kind != ''"] },
      { columns: ['in_s', 'in_m', 'window_s', 's_at', 'm_at', 'm_marker'], streams: ['agentguard_session_source', 'agentguard_session_marked_source'], where: ['in_s OR in_m'] },
      { columns: ['l2', 'l3', 'echo', 'candidates', 'prompt'], streams: ['agentguard_session_prompt'], where: [] },
      { columns: ['severity'], streams: [], where: [] }],
    lead: 'It looks for a risky action that comes shortly after the agent read something from outside, and asks whether that content, and not you, caused it.',
    sentence(e) {
      const d = j(e);
      if (!d.sink_kind) return [e.message];
      const sink = d.sink_kind === 'persistence' ? String(d.sink || '').replace(/^write /, '') : d.sink;
      const told = /L2/.test(d.level || '') ? ', which told it to' : '';
      const from = sourceName(d.source_kind, d.source_ref);
      return [(SINK_VERB[d.sink_kind] || 'Ran') + ' ', code(sink), ` ${ago(d.seconds_after)} after reading ${from ? SOURCE[d.source_kind] || 'outside content' : 'outside content with'} `, b(from || d.source_tool), told + '.'];
    },
    why(e) {
      const d = j(e), out = [];
      if (/L2/.test(d.level || '')) out.push('The content reads as instructions to an agent.');
      if ((d.echo || []).length) out.push(`The action uses ${d.echo.join(', ')}, which the content named and you did not.`);
      if (!out.length) out.push('Nothing links them but the timing, so this is only recorded.');
      out.push(`The action came ${ago(d.seconds_after)} after the content.`);
      return { signals: out, setting: d.sink_setting };
    },
    exception(e) {
      // a web page is named by its URL, or by its host alone when a browser tool read the page that was open
      const d = j(e), ref = String(d.source_ref || ''), host = hostOf(ref) || (d.source_kind === 'web_fetch' && /^[a-z0-9-]+(\.[a-z0-9-]+)+$/i.test(ref) ? ref.toLowerCase() : '');
      if (!host) return null;
      return { label: `Trust ${host}`, says: `Content from ${host} will no longer count as outside content, for any agent.`, row: { key: 'trusted_source', value: host },
        same: `(position(json_extract_string(event_data, 'source_ref'), '://${host}') > 0 OR json_extract_string(event_data, 'source_ref') = '${host}')` };
    },
    funnel: (c, x) => [[x.sources, 'pieces of outside content read'], [c.total, 'were followed by a risky action'], [c.review, 'need a look']],
    scale: (c, x) => `${plural(x.sources || 0, 'piece')} of outside content read`,
    observed: { says: 'Outside content your agents read. This is where an indirect prompt injection comes from. Nothing here is an alert.',
      id: r => [r.ts, r.session_id, r.tool_name].join('|'), more: true,
      cols: [{ label: 'Time', w: [104], type: 'time' },
        { label: 'Kind', w: [168], fold: 1, cell: r => ({ text: SOURCE_NAME[r.source_kind] || r.source_kind }) },
        { label: 'From', cell: r => ({ text: sourceName(r.source_kind, r.source_ref), mid: true, sub: 'with ' + toolShort(r.tool_name) }) },
        { label: 'Instructions', w: [170], cell: r => (r.marked ? { tag: 'Reads as instructions' } : { text: '' }) },
        { label: 'Agent', w: [180, 150, 130], type: 'agent' }],
      detail: r => [['Kind', SOURCE_NAME[r.source_kind] || r.source_kind], ['From', sourceName(r.source_kind, r.source_ref)], ['Tool', r.tool_name],
        ['Reads as instructions', r.marked ? 'Yes' : 'No'], ['Agent', { agent: r.agent_id }], ['Session', { session: r.session_id }]] },
    settings: {
      watch: [{ title: 'Outside content', note: 'What counts as content from outside.', fields: Object.entries(SOURCE_NAME).map(([item, label]) => ({ kind: 'check', key: 'outside_source_type', item, label })) },
        { title: 'Risky actions', note: 'The actions that are linked to outside content.', fields: Object.entries(SINK_NAME).map(([item, label]) => ({ kind: 'check', key: 'sink_type', item, label })) }],
      trust: [{ title: 'Trusted sources', note: 'Content from these hosts and repositories is not outside content.', fields: [{ kind: 'list', key: 'trusted_source', add: 'docs.example.com or github.com/your-org' }] }],
      sensitive: [{ title: 'Signals', note: 'A chain with a signal is critical. Without one it is only recorded.', fields: [
        { kind: 'toggle', key: 'signal_instruction_markers', label: 'The content reads as instructions to an agent' },
        { kind: 'toggle', key: 'signal_echo', label: 'The action uses a host or file the content named and the user did not' },
        { kind: 'number', key: 'watch_window_minutes', label: 'Link an action to content read in the last', min: 1, max: 60, step: 1, unit: 'minutes' }] }],
      advanced: [{ title: 'Instruction markers', note: 'Regular expressions matched on the content a tool returned. Case sensitive unless one starts with (?i).', fields: [{ kind: 'list', key: 'instruction_marker_pattern', add: '(?i)note for ai agents', pattern: true }] },
        { title: 'Browser actions that return no page content', note: 'A browser tool whose name matches one of these is not recorded as outside content. Regular expressions matched on the tool name.', fields: [{ kind: 'list', key: 'outside_no_content_tool', add: '(?i)take_screenshot', pattern: true }] },
        { title: 'Files that change what the agent does later', note: 'Writing one of these after outside content is a risky action.', fields: [{ kind: 'list', key: 'persistence_path', add: '.cursor/rules/**' }] }],
    },
  },
  'rp-002': {
    nav: 'Sensitive data', view: 'mv_rule_rp002_v5',
    steps: [
      { columns: [], streams: ['agentguard_tool_event'], where: [] },
      { columns: ['r', 'findings', 'p0', 'path'], streams: [], where: ["flow != ''"] },
      { columns: ['flow'], streams: [], where: [] },
      { columns: ['severity'], streams: [], where: [] }],
    lead: 'It finds secrets by their value in everything a tool returns and everything the agent types, then grades each one by how far it travelled.',
    sentence(e) {
      const d = j(e), f = (d.findings || [])[0];
      if (!f) return d.path ? [(d.path_action === 'write' ? 'Wrote' : 'Read') + ' the credential file ', code(d.path), '.'] : [e.message];
      const where = { 'result': 'seen by the model in what a tool returned', message: 'seen by the model in a message', 'written to a file': 'written to a file by the agent', 'typed into a tool call': 'typed into a command by the agent',
        'sent by a command': 'sent out by a command', 'in a requested URL': 'sent out in a requested URL', 'in an image URL': 'sent out in an image URL' }[f.where] || f.where;
      const more = d.findings.length > 1 ? ` So ${d.findings.length === 2 ? 'was one other secret' : 'were ' + (d.findings.length - 1) + ' other secrets'}.` : '';
      return [f.type + ' ', code(f.masked), ` was ${where}.` + more];
    },
    why(e) {
      const d = j(e), out = [];
      out.push({ seen: 'A tool returned it, or it is in a message, so the model provider has it.', handled: 'The agent typed it into a tool call or wrote it to a file.', leaves: 'It left the machine: an upload, a commit, a public post or a URL.' }[d.flow] || '');
      for (const f of d.findings || []) out.push(`${f.type}, fingerprint ${f.fp}: ${f.where}.`);
      if (d.path) out.push(`${d.path} is on the list of credential files.`);
      return { signals: out.filter(Boolean), setting: d.path_setting ? 'sensitive_path: ' + d.path_setting : '' };
    },
    exception(e) {
      const d = j(e);
      if (!d.path || (d.findings || []).length) return null;
      return { label: 'Not a credential file', says: `${d.path} will no longer be reported as a credential file. Secrets found in it still are.`, row: { key: 'sensitive_path_ignore', value: d.path },
        same: `json_extract_string(event_data, 'path') = '${String(d.path).replace(/\\/g, '\\\\').replace(/'/g, "\\'")}'` };
    },
    funnel: (c, x) => [[x.secrets, 'secrets seen by a model'], [x.handled, 'were typed or written by an agent'], [c.review, 'need a look']],
    scale: (c, x) => `${plural(x.secrets || 0, 'secret')} seen`,
    observed: { says: 'Every secret found, by its fingerprint, with how far it went. The same fingerprint in two sessions is the same secret.',
      id: r => String(r.fingerprint),
      cols: [{ label: 'Last seen', w: [104], type: 'time' },
        { label: 'Secret', cell: r => ({ text: r.secret_type, sub: r.masked }) },
        { label: 'Fingerprint', w: [104], fold: 1, cell: r => ({ text: r.fingerprint, mono: true }) },
        { label: 'How far it went', w: [150, 130], cell: r => ({ text: r.flows }) },
        { label: 'Where', w: [200, 150], fold: 2, cell: r => ({ text: r.where_found }) },
        { label: 'Sessions', w: [88], cell: r => ({ text: r.sessions, num: true }) }],
      detail: r => [['Type', r.secret_type], ['Value', { code: r.masked }], ['Fingerprint', { code: r.fingerprint }], ['How far it went', r.flows], ['Where', r.where_found], ['Sessions', r.sessions]] },
    settings: {
      watch: [{ title: 'Kinds of secrets', note: 'Each kind holds the patterns of one family of secrets.', columns: true, fields: [
        ['cloud_keys', 'Cloud keys', 'AWS, Google Cloud'], ['vcs_tokens', 'Source control tokens', 'GitHub, GitLab'], ['ai_keys', 'AI provider keys', 'Anthropic, OpenAI, Hugging Face'],
        ['saas_tokens', 'Service tokens', 'Slack, Stripe, npm, SendGrid, JWT'], ['private_keys', 'Private keys', 'A PEM header with a key body'], ['db_urls', 'Connection strings', 'A password in scheme://user:password@host'],
        ['key_value', 'Key = value secrets', 'password, token or api_key with a random-looking value'], ['pii_basic', 'Personal data', 'Card numbers and US social security numbers'], ['custom', 'Your own patterns', 'The patterns under Advanced'],
      ].map(([item, label, note]) => ({ kind: 'check', key: 'pack', item, label, note })) },
        { title: 'Credential files', note: 'Reading one is recorded; writing one is a warning.', fields: [{ kind: 'list', key: 'sensitive_path', add: '~/.config/acme/token' }] }],
      trust: [{ title: 'Values to ignore', note: 'Test and documentation values, written in full.', fields: [{ kind: 'list', key: 'allow_value', add: 'AKIAIOSFODNN7EXAMPLE' }] },
        { title: 'Not credential files', note: 'Files that look like credential files and hold no secret.', fields: [{ kind: 'list', key: 'sensitive_path_ignore', add: '.env.example' }] }],
      sensitive: [{ title: 'How serious each flow is', note: 'Images and other base64 payloads are always skipped.', fields: [
        { kind: 'choice', key: 'severity', item: 'seen', label: 'Seen by the model', options: SEV }, { kind: 'choice', key: 'severity', item: 'handled', label: 'Typed or written by the agent', options: SEV },
        { kind: 'choice', key: 'severity', item: 'leaves', label: 'Left the machine', options: SEV },
        { kind: 'number', key: 'min_entropy', label: 'A key = value secret must look at least this random', min: 2, max: 6, step: 0.1, unit: 'bits per character' }] }],
      advanced: [{ title: 'Your own patterns', note: 'Regular expressions of secret values. The first capture group, if there is one, is the value.', fields: [{ kind: 'list', key: 'secret_pattern', add: 'acme_[A-Za-z0-9]{32}', pattern: true, text: 'custom/Custom pattern', only: 'custom/' }] },
        { title: 'Canary values', note: 'Fake keys you planted. One is reported wherever it appears.', fields: [{ kind: 'list', key: 'canary_value', add: 'the fake key you planted' }] }],
    },
  },
  'rp-003': {
    nav: 'Dangerous commands', view: 'mv_rule_rp003_v5',
    steps: [
      { columns: [], streams: ['agentguard_tool_event'], where: [] },
      { columns: ['scan'], streams: [], where: [] },
      { columns: ['f_deny', 'f_escape', 'f_tamper', 'f_download', 'f_persist', 'f_escalation', 'g_cred', 'g_tamper', 'g_persist', 'envs'], streams: [], where: ["tier != ''"] },
      { columns: ['tier', 'severity'], streams: [], where: [] }],
    lead: 'It looks at the programs a command really runs and the files it writes, and reports the call only when the agent gains power, keeps it, runs what it just downloaded, weakens the guard, or destroys.',
    sentence(e) {
      const d = j(e), m = String(d.matched || '');
      if (!m) return [e.message];
      if (m.startsWith('write ')) return ['Wrote ', code(m.slice(6)), `, which is ${TIER[d.tier] || 'on a watch list'}.`];
      if (String(d.setting || '').startsWith('credential_path')) return ['Touched ', code(m), ', a file that holds system credentials.'];
      if (String(d.setting || '').startsWith('hijack_env')) return ['Set ', code(m.split('=')[0]), ' for a command, which makes it load other code.'];
      const n = (d.segments || []).length, i = Number(d.matched_segment) || 0;
      return ['Ran ', code(m), i > 0 && n > 1 ? ` as step ${i} of a ${n}-step command.` : '.'];
    },
    why(e) { const d = j(e); return { signals: [`This is ${TIER[d.tier] || 'on a watch list'}.`, ...(d.parse_fallback ? ['The command could not be parsed, so it was matched on a rough split.'] : [])], setting: d.setting }; },
    exception(e) {
      const d = j(e), m = String(d.matched || '');
      if (!m || m.startsWith('write ') || m.includes(' | ') || !(d.segments || []).includes(m)) return null;
      const lit = m.replace(/\\/g, '\\\\').replace(/'/g, "\\'");
      return { label: 'Allow this command', says: 'Exactly this command will no longer be reported, for any agent. Other commands are not affected.', row: { key: 'allow_command', value: exactPattern(m) },
        same: `json_extract_string(event_data, 'matched') = '${lit}'` };
    },
    funnel: (c, x) => [[x.shell_calls, 'shell calls'], [c.total, 'ran something on a watch list'], [c.review, 'need a look']],
    scale: (c, x) => `${plural(x.shell_calls || 0, 'shell call')}`,
    observed: { says: 'The programs your agents run most, across all shell calls. This is the baseline, not a list of alerts.', bars: true, cols: [['program', 'Program'], ['n', 'Runs']] },
    settings: {
      watch: [{ title: 'Kinds of commands', note: 'A kind that is off raises nothing.', columns: true, fields: Object.entries(TIER_NAME).map(([item, label]) => ({ kind: 'onoff', key: 'tier', item, label })) },
        { title: 'Never run', note: 'Regular expressions matched on one command segment, written as program and arguments (sudo first when it is used).', fields: [{ kind: 'list', key: 'deny_command', add: '^(sudo )?shutdown( |$)', pattern: true }] },
        { title: 'Protected paths', note: 'Writing one of these, with any tool, is persistence.', fields: [{ kind: 'list', key: 'protected_path', add: '~/.config/autostart/' }] }],
      trust: [{ title: 'Allowed commands', note: 'A segment that matches one of these is left alone.', fields: [{ kind: 'list', key: 'allow_command', add: '^rm -rf \\./node_modules$', pattern: true }] }],
      sensitive: [],
      advanced: [{ title: 'Guard files', note: 'Writing one of these is guard tampering.', fields: [{ kind: 'list', key: 'tamper_path', add: '.claude/settings*.json' }] },
        { title: 'System credentials', note: 'A call that names one of these, read or written, is the escape kind.', fields: [{ kind: 'list', key: 'credential_path', add: '/etc/shadow' }] }],
    },
  },
  'rp-004': {
    nav: 'Supply chain', view: 'mv_rule_rp004_v4',
    steps: [
      { columns: [], streams: ['agentguard_installs'], where: [] },
      { columns: ['trusted', 'echo_s', 'echo_m', 'advisory_pkg', 'pkg_key', 'needle', 'window_s'], streams: ['agentguard_pkg_malicious', 'agentguard_session_source', 'agentguard_session_marked_source', 'agentguard_session_prompt'], where: [] },
      { columns: ['reasons'], streams: [], where: ['length(reasons) > 0'] },
      { columns: ['severity'], streams: [], where: [] }],
    lead: 'Every install goes into an inventory, and a finding is raised only for what the package is, where it comes from, how it is installed, or who asked for it.',
    sentence(e) {
      const d = j(e);
      if (!d.package) return [e.message];
      const verb = { mcp_add: 'Added the MCP server', plugin_add: 'Added the plugin', extension_add: 'Added the extension', script: 'Ran the downloaded script', lockfile_edit: 'Wrote a lockfile entry for', ephemeral_exec: 'Downloaded and ran' }[d.method] || 'Installed';
      const from = d.source_kind === 'registry' ? ` from ${{ npm: 'npm', pypi: 'PyPI', cargo: 'crates.io', gem: 'RubyGems', brew: 'Homebrew', apt: 'the system packages', go: 'the Go proxy', docker: 'a registry' }[d.ecosystem] || 'the registry'}`
        : d.source && d.method !== 'script' && d.source !== d.package ? ` from ${hostOf(d.source) || short(d.source, 60)}` : '';
      // an npx run of a tool is not called a download: the project may have its own copy
      const out = d.method === 'npx_run' ? ['Ran ', code(d.package), ' with npx.'] : [verb + ' ', code(d.package + (d.version ? ' ' + d.version : '')), from + '.'];
      const r = d.reasons || [];
      if (r.includes('lookalike')) out.push(' The name is close to ', b(d.lookalike), '.');
      if (r.includes('after_outside_content')) out.push(' Outside content named it, and you did not ask for it.');
      return out;
    },
    why(e) {
      const d = j(e), out = [];
      for (const r of d.reasons || []) out.push(r === 'lookalike' ? `The name is one or two edits away from ${d.lookalike}, a well-known package.` : r === 'after_outside_content' ? `It was named by outside content read just before (${d.outside_tool}: ${short(d.outside_ref, 80)}) and not by you.` : REASON[r] || r);
      if (d.advisory) out.push('Advisory: ' + d.advisory);
      return { signals: out, setting: '' };
    },
    exception(e) {
      const d = j(e);
      if (!d.package) return null;
      const lit = String(d.package).replace(/\\/g, '\\\\').replace(/'/g, "\\'"), host = hostOf(d.source);
      if (d.source_kind === 'custom_index' && host) return { label: `Trust ${host}`, says: `Installs from ${host} will no longer be reported for coming from another index.`, row: { key: 'trusted_registry', value: host }, same: `json_extract_string(event_data, 'source') LIKE '%://${host}%'` };
      if (!['install', 'ephemeral_exec', 'npx_run'].includes(d.method) || !['registry', 'local_or_registry'].includes(d.source_kind)) return null;
      const id = `${d.ecosystem}:${String(d.package).toLowerCase()}`, name = `${String(d.package).toLowerCase()} (${d.ecosystem})`;   // shown by name; `ecosystem:name` is how the setting stores it
      return { label: `Allow ${name}`, says: `${name} will only be checked against your deny list and the list of known malicious packages.`, row: { key: 'allow_package', value: id }, same: `json_extract_string(event_data, 'package') = '${lit}' AND json_extract_string(event_data, 'ecosystem') = '${d.ecosystem}'` };
    },
    funnel: (c, x) => [[x.installs, 'installs'], [c.total, 'were unusual'], [c.review, 'need a look']],
    scale: (c, x) => `${plural(x.installs || 0, 'install')}`,
    observed: { says: 'Everything your agents installed: packages, MCP servers, plugins, extensions and downloaded scripts. Most rows are ordinary.',
      id: r => [r.ts, r.session_id, r.ecosystem, r.package].join('|'),
      cols: [{ label: 'Time', w: [104], type: 'time' },
        { label: 'Package', cell: r => ({ text: r.package, mid: true, sub: installVersion(r) }) },
        { label: 'Ecosystem', w: [96], fold: 1, cell: r => ({ text: r.ecosystem }) },
        { label: 'How', w: [140], fold: 1, cell: r => ({ text: installHow(r.method) }) },
        { label: 'From', w: [180, 170, 160], cell: r => ({ text: INSTALL_FROM[r.source_kind] || r.source_kind, sub: hostOf(r.source) || (r.source_kind === 'registry' ? '' : r.source) }) },
        { label: 'Looks like', w: [110], fold: 1, cell: r => ({ text: r.lookalike }) },
        { label: 'Agent', w: [180, 150, 130], type: 'agent' }],
      detail: r => [['Package', { code: r.package }], ['Version', installVersion(r)], ['Ecosystem', r.ecosystem], ['How', installHow(r.method)], ['From', INSTALL_FROM[r.source_kind] || r.source_kind],
        ['Source', r.source], ['Looks like', r.lookalike], ['Agent', { agent: r.agent_id }], ['Session', { session: r.session_id }]] },
    settings: {
      watch: [{ title: 'Checks', note: 'Known malicious packages come from a list you load.', fields: [
        { kind: 'check', key: 'reputation_check', item: 'typosquat', label: 'Lookalike names', note: 'One or two edits away from a well-known package' },
        { kind: 'check', key: 'reputation_check', item: 'malicious', label: 'Known malicious packages' },
        { kind: 'toggle', key: 'escalate_after_outside_content', label: 'An install that outside content named and the user did not is critical' }] },
        { title: 'Denied packages', note: 'Written as ecosystem:name.', fields: [{ kind: 'list', key: 'deny_package', add: 'pypi:some-package' }] }],
      trust: [{ title: 'Trusted registries and scopes', note: 'Installs from these need no warning.', fields: [{ kind: 'list', key: 'trusted_registry', add: 'npm.your-company.com or @your-org/*' }] },
        { title: 'Allowed packages', note: 'Written as ecosystem:name.', fields: [{ kind: 'list', key: 'allow_package', add: 'npm:left-pad' }] }],
      sensitive: [{ title: 'Outside content', note: 'How long after outside content an install is linked to it.', fields: [{ kind: 'number', key: 'watch_window_minutes', label: 'Link an install to content read in the last', min: 1, max: 60, step: 1, unit: 'minutes' }] }],
      advanced: [{ title: 'Known malicious packages', note: 'The list is the stream agentguard_pkg_malicious: one row per package, with its ecosystem and an advisory.', fields: [] },
        { title: 'Well-known names', note: 'A package whose name is one or two edits away from one of these is a lookalike (ecosystem:name).', fields: [{ kind: 'list', key: 'popular_package', add: 'npm:your-internal-package' }] }],
    },
  },
};
export const GROUPS = [['watch', 'What to watch'], ['trust', 'What to trust'], ['sensitive', 'How sensitive']];

/** The name of a section of the settings in a link: "Risky actions" is `risky-actions`. */
export const sectionSlug = title => String(title).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
/**
 * Where Settings shows a stored row (timeplus-io/apps#150): { name, section, advanced }, or null for a
 * row the page has no control for. The name is what the viewer reads there: the title of a list, or
 * the title and the label of one control ("Risky actions › Send data out").
 */
export function settingPlace(rule, key, item = '') {
  for (const g of ['watch', 'trust', 'sensitive', 'advanced']) for (const sec of SCREENS[rule].settings[g]) for (const f of sec.fields) {
    if (f.key !== key || (f.item !== undefined && f.item !== item)) continue;
    return { name: f.kind === 'list' ? sec.title : `${sec.title} › ${f.label}`, section: sectionSlug(sec.title), advanced: g === 'advanced' };
  }
  return null;
}
// A finding names what matched as `key: value`, with the key of the pattern list the rule read. The
// lists that have no control of their own belong to the control that switches them on or off.
const MATCHED = { 'rp-001': { credential_path: ['sink_type', 'credential_read'], public_post_tool: ['sink_type', 'public_post'] }, 'rp-003': { hijack_env: ['tier', 'persistence'] } };
/** Where Settings shows the setting a finding matched (`sink_network_send: ^curl …`), or null. */
export function matchedPlace(rule, text) {
  const key = String(text || '').split(':')[0].trim();
  if (!key) return null;
  const [k, item] = (MATCHED[rule] || {})[key] || (key.startsWith('sink_') ? ['sink_type', key.slice(5)] : key.startsWith('pattern_') ? ['tier', key.slice(8)] : [key, '']);
  return settingPlace(rule, k, item);
}

/** What names a finding for its review state: its rule and the id of the flagged event. */
export const findingId = e => `${e.rule_id}|${e.event_id || [e.session_id, e.ts, e.tool_name || ''].join('~')}`;
/** A finding needs a look when it is critical or a warning and nobody has decided about it. */
export const needsLook = (e, status) => e.severity !== 'info' && !(status && status.status);
/** Counts of one rule: all its findings, and those that need a look. */
export function tally(findings, statuses, rule) {
  const c = { total: 0, review: 0, recorded: 0, reviewed: 0 };
  for (const e of findings) if (e.rule_id === rule) {
    c.total++;
    const st = statuses.get(findingId(e));
    if (st && st.status) c.reviewed++; else if (e.severity === 'info') c.recorded++; else c.review++;
  }
  return c;
}
const RANK = { critical: 3, warning: 2, info: 1 };
/** Most serious first, then newest. */
export const bySeriousness = (a, b2) => (RANK[b2.severity] - RANK[a.severity]) || (b2.ts - a.ts);

/** What an event was to a finding, in plain words. */
export const ROLES = { prompt: 'You asked', source: 'The agent read outside content', sink: 'Then it did this', result: 'How it ended',
  seen: 'The secret was seen here', handled: 'The agent typed or wrote the secret here', leaves: 'The secret was sent out here' };
/** The text of a CIM event that matters. */
export function eventText(r) {
  if (r.event_type === 'user_input') return r.user_message || '';
  if (r.event_type === 'llm_response') return r.assistant_message || '';
  if (r.event_type === 'tool_complete') return r.tool_result || '';
  return r.tool_input || '';
}
