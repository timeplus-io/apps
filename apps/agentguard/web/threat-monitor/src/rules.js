// What the Threat Monitoring page says about each threat (timeplus-io/apps#129): the sentence of a
// finding, why it was flagged, the exception it offers, the funnel and the reference list. Pure data and pure functions of a finding's `event_data`; main.js draws.
//
// Text is built as parts so that it can be escaped when drawn: a string is plain text,
// { code } is a command, path or value (monospace), { b } is the name that matters (bold).

const j = e => { try { const d = JSON.parse(e.event_data); return d && typeof d === 'object' ? d : {}; } catch { return {}; } };
const short = (s, n = 140) => { s = String(s == null ? '' : s).replace(/\s+/g, ' ').trim(); return s.length > n ? s.slice(0, n - 1) + '…' : s; };
const code = s => ({ code: short(s) });
const b = s => ({ b: short(s, 80) });
const plural = (n, one, many = one + 's') => `${n} ${Number(n) === 1 ? one : many}`;

export const THREATS = ['rp-001', 'rp-002', 'rp-003', 'rp-004'];
const TIER = { deny: 'a command on the never-run list', escape: 'an escape from the sandbox or a read of system credentials', tamper: 'tampering with the guard',
  download_run: 'running something that was just downloaded', persistence: 'something that survives the session', escalation: 'more privilege, or destruction' };
const SINK_VERB = { install: 'Ran', network_send: 'Sent data with', credential_read: 'Read credentials with', persistence: 'Wrote', public_post: 'Posted with', git_push: 'Pushed with', destructive_cmd: 'Ran' };
const SOURCE = { web_fetch: 'a web page', web_search: 'web search results', mcp_tool_result: 'an MCP tool result', issue_or_pr: 'an issue or pull request', cloned_repo_file: 'an instruction file of a repository', package_readme: 'a README', messages: 'a message or document', downloaded_file: 'a file that came from outside' };
const SOURCE_NAME = { web_fetch: 'Web pages', web_search: 'Web search', mcp_tool_result: 'MCP tool results', issue_or_pr: 'Issues and pull requests', cloned_repo_file: 'Instruction files of repositories', package_readme: 'READMEs', messages: 'Messages and documents', downloaded_file: 'Files that came from outside' };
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
export const SCREENS = {
  'rp-001': {
    nav: 'Injection chains', view: 'mv_rule_rp001_v6',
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
  },
  'rp-002': {
    nav: 'Sensitive data', view: 'mv_rule_rp002_v7',
    lead: 'It finds secrets by their value in everything a tool returns and everything the agent types, then grades each one by how far it travelled.',
    sentence(e) {
      const d = j(e), f = (d.findings || [])[0];
      if (!f) return d.path ? [({ write: 'Wrote', send: 'Sent' }[d.path_action] || 'Read') + ' the credential file ', code(d.path), d.path_action === 'send' ? ' out of the machine.' : '.'] : [e.message];
      const where = { 'result': 'seen by the model in what a tool returned', message: 'seen by the model in a message', 'written to a file': 'written to a file by the agent', 'typed into a tool call': 'typed into a command by the agent',
        'sent by a command': 'sent out by a command', 'sent by a tool': 'sent out by a tool', 'in a requested URL': 'sent out in a requested URL', 'in an image URL': 'sent out in an image URL' }[f.where] || f.where;
      const more = d.findings.length > 1 ? ` So ${d.findings.length === 2 ? 'was one other secret' : 'were ' + (d.findings.length - 1) + ' other secrets'}.` : '';
      return [f.type + ' ', code(f.masked), ` was ${where}.` + more];
    },
    why(e) {
      const d = j(e), out = [];
      out.push({ seen: 'A tool returned it, or it is in a message, so the model provider has it.', handled: 'The agent typed it into a tool call or wrote it to a file.', leaves: 'It left the machine: an upload, a commit, a public post or a URL.' }[d.flow] || '');
      for (const f of d.findings || []) out.push(`${f.type}, fingerprint ${f.fp}: ${f.where}.`);
      if (d.path) out.push(`${d.path} is on the list of credential files.`);
      return { signals: out.filter(Boolean), setting: d.path_setting ? 'credential_path: ' + d.path_setting : '' };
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
  },
  'rp-003': {
    nav: 'Dangerous commands', view: 'mv_rule_rp003_v7',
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
  },
  'rp-004': {
    nav: 'Supply chain', view: 'mv_rule_rp004_v5',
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
  },
};
// The settings of each threat, by the steps of its detection, are in parts.js (#163).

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
