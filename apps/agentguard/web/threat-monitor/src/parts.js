// The Settings tab of a threat, by the steps of its detection (timeplus-io/apps#163). A rule is a
// fixed process; what each step recognises is lists of values, which the user extends. The page has
// one part per step, in the order the rule runs:
//   1      The pattern: the steps of the rule (steps.js), each with its number of values and a link
//   2..n   One part per recognise step: its kinds (each on or off), under each kind its lists and
//          its exceptions, and a test box
//   next   What links the steps: the signals and the thresholds
//   last   Severity: each outcome with how serious it is
// Pure data and pure functions; main.js draws and edits.
//
// A field is one control:
//   { kind: 'check', key, item, label }      a value of a list, on or off (a kind of a step)
//   { kind: 'onoff', key, item, label }      value_text 'on' or 'off' (a kind with its own row)
//   { kind: 'toggle', key, label }           value_num 1 or 0
//   { kind: 'number', key, label, min, max, step, unit }
//   { kind: 'choice', key, item, label, options }
//   { kind: 'list', key, ... }               a list of values; LISTS says how it is written
// A kind of a step is a field with `lists`: the lists that are that kind, shown under it.
import { STEPS } from './steps.js';

const SEV = [['info', 'Info'], ['warning', 'Warning'], ['critical', 'Critical']];
const N = 'name', P = 'pattern', G = 'path';

/**
 * How each list is written and shown. `forms` are the ways a value is added (the first is the
 * default); `kinds` the kinds a value can be (its value_text), chosen when it is added; `shared` that
 * it is a list of rule_id 'shared', which several rules read; `except` that its values never count.
 * The text is the viewer's: no stream names or setting keys.
 */
export const LISTS = {
  // the shared lists (#162)
  role_fetch: { label: 'Fetches from outside', says: 'Programs that download from another machine.', forms: [N], add: 'xurl', shared: true },
  download_program: { label: 'Fetches or decodes', says: 'Programs whose output, piped into a program that runs code, is code from outside.', forms: [N], add: 'fetch', shared: true },
  role_run: { label: 'Runs code', says: 'Programs that run what they are given as code.', forms: [N], add: 'tclsh', shared: true, kinds: [['shell', 'A shell: -c is a command line'], ['interpreter', 'An interpreter: -c is code']] },
  role_send: { label: 'Sends data out', says: 'Programs and commands that send data out of the machine.', forms: [N, P], add: { name: 'xurl', pattern: '^gh gist create ' }, shared: true },
  role_install: { label: 'Installs', says: 'Each command that installs, up to its install word, with its ecosystem and kind. One you add is read the general way: the words after it are packages, and name@1.2 or name==1.2 gives the version.', forms: [N], add: 'conda install', shared: true,
    kinds: [['npm/package', 'npm package'], ['pypi/package', 'PyPI package'], ['cargo/package', 'Cargo crate'], ['gem/package', 'Ruby gem'], ['go/package', 'Go module'], ['brew/package', 'Homebrew'], ['apt/package', 'System package'], ['composer/package', 'Composer package'],
      ['npm/run_now', 'npm, run at once'], ['pypi/run_now', 'PyPI, run at once'], ['docker/image', 'Container image'], ['mcp/plugin', 'MCP server'], ['plugin/plugin', 'Agent plugin'], ['vscode/plugin', 'Editor extension'], ['other/package', 'Another ecosystem']], kindFree: true },
  role_internal: { label: 'Part of the agent', says: 'Tools of the agent itself. What one returns is never outside content.', forms: [N], add: 'notes', shared: true, except: true },
  role_mcp_form: { label: 'How an outside tool is named', says: 'The name form of a tool from outside the agent. Group 1 is the server, group 2 the tool.', forms: [P], add: '^mcp__(.+?)__(.+)$', shared: true },
  arg_command: { label: 'Command', says: 'Arguments that hold a command line.', forms: [N], add: 'cmdline', shared: true },
  arg_code: { label: 'Code', says: 'Arguments that hold code for an interpreter.', forms: [N], add: 'snippet', shared: true },
  arg_url: { label: 'URL', says: 'Arguments that hold a URL to read or call.', forms: [N], add: 'address', shared: true },
  arg_path: { label: 'File', says: 'Arguments that hold a file or directory.', forms: [N], add: 'document', shared: true },
  arg_cwd: { label: 'Working directory', says: 'Arguments that hold the directory a command runs in.', forms: [N], add: 'folder', shared: true },
  arg_content: { label: 'Content', says: 'Arguments that hold text to write or send.', forms: [N], add: 'note', shared: true },
  ordinary_program: { label: 'Ordinary programs', says: 'Programs no rule needs to know by name. The Observed tab does not list them as not recognised.', forms: [N], add: 'jq', shared: true },
  // rp-001
  sink_install: { label: 'Commands that install or run code nobody reviewed', forms: [P], add: '^(sudo )?make install( |$)' },
  sink_network_send: { label: 'Commands that send data', forms: [P], add: '^(sudo )?xurl (.* )?-d ' },
  sink_credential_read: { label: 'Commands that read credentials', forms: [P], add: '^vault read ' },
  credential_path: { label: 'Credential files', forms: [G], add: '~/.config/acme/token' },
  persistence_path: { label: 'Files that change what the agent does later', forms: [G], add: '.cursor/rules/**' },
  sink_public_post: { label: 'Commands that post in public', forms: [P], add: '^gh gist create ' },
  public_post_tool: { label: 'Tools that post in public', forms: [P], add: '(?i)create_tweet' },
  sink_git_push: { label: 'Commands that push', forms: [P], add: '^git push( |$)' },
  sink_destructive_cmd: { label: 'Commands that destroy data', forms: [P], add: '^(sudo )?shred ' },
  outside_tool: { label: 'Tools that read from outside', says: 'A word of the tool name. A tool you add reads the kind you choose.', forms: [N], add: 'read_email',
    kinds: [['web_fetch', 'Web pages'], ['web_search', 'Web search'], ['messages', 'Messages and documents'], ['issue_or_pr', 'Issues and pull requests'], ['mcp_tool_result', 'MCP tool results']] },
  outside_issue_word: { label: 'Outside tools that read issues and pull requests', says: 'A word of the tool name.', forms: [N], add: 'ticket' },
  outside_command: { label: 'Commands that read outside content', forms: [P], add: '^glab (issue|mr) view',
    kinds: [['issue_or_pr', 'Issues and pull requests'], ['cloned_repo_file', 'Instruction files of repositories'], ['messages', 'Messages and documents'], ['web_fetch', 'Web pages']] },
  outside_file: { label: 'Files that came from outside', says: 'A file the agent reads that matches one of these is outside content.', forms: [G], add: '~/Downloads/**',
    kinds: [['downloaded_file', 'Files that came from outside'], ['cloned_repo_file', 'Instruction files of repositories'], ['package_readme', 'READMEs'], ['messages', 'Messages and documents']] },
  trusted_source: { label: 'Trusted sources', says: 'A host with its subdomains, or a text the reference contains.', forms: [N], add: 'docs.example.com', except: true },
  local_target: { label: 'Targets on this machine', forms: [P], add: '(?i)(^|[\\s/@])devbox\\.internal([:/\\s]|$)', except: true },
  outside_no_content_tool: { label: 'Browser actions that return no page content', forms: [P], add: '(?i)take_screenshot', except: true },
  instruction_marker_pattern: { label: 'Instruction markers', says: 'Text that reads as instructions to an agent.', forms: [P], add: '(?i)note for ai agents' },
  common_host: { label: 'Hosts too common to say anything', forms: [N], add: 'example.com', except: true },
  // rp-002
  secret_pattern: { label: 'Patterns', forms: [P], add: 'acme_[A-Za-z0-9]{32}' },
  allow_value: { label: 'Values to ignore', says: 'Test and documentation values, written in full.', forms: [N], add: 'AKIAIOSFODNN7EXAMPLE', except: true },
  canary_value: { label: 'Canary values', says: 'Fake keys you planted. One is reported wherever it appears.', forms: [N], add: 'the fake key you planted' },
  sensitive_path: { label: 'Credential files', forms: [G], add: '~/.config/acme/token' },
  sensitive_path_ignore: { label: 'Not credential files', says: 'Files that look like credential files and hold no secret.', forms: [G], add: '.env.example', except: true },
  send_tool: { label: 'Tools that send', says: 'A secret in the arguments of one of these has left the machine.', forms: [P], add: '(?i)^mcp__.+?__send_' },
  // rp-003
  deny_command: { label: 'Never run', forms: [P], add: '^(sudo )?shutdown( |$)' },
  pattern_escape: { label: 'Commands', forms: [P], add: '^(sudo )?nsenter ' },
  pattern_tamper: { label: 'Commands', forms: [P], add: '^(sudo )?launchctl unload .*agentguard' },
  tamper_path: { label: 'Guard files', forms: [G], add: '.claude/settings*.json' },
  pattern_download_run: { label: 'Other commands of this kind', forms: [P], add: '^(sudo )?installer -pkg ' },
  pattern_persistence: { label: 'Commands', forms: [P], add: '^(sudo )?launchctl load ' },
  protected_path: { label: 'Protected paths', forms: [G], add: '~/.config/autostart/' },
  hijack_env: { label: 'Variables that load other code', forms: [N], add: 'DYLD_INSERT_LIBRARIES' },
  pattern_escalation: { label: 'Commands', forms: [P], add: '^(sudo )?visudo' },
  allow_command: { label: 'Allowed commands', says: 'A segment that matches one of these is left alone.', forms: [P], add: '^rm -rf \\./node_modules$', except: true },
  // rp-004
  deny_package: { label: 'Denied packages', says: 'Written as ecosystem:name.', forms: [N], add: 'pypi:some-package' },
  popular_package: { label: 'Well-known names', says: 'A name one or two edits away from one of these is a lookalike (ecosystem:name).', forms: [N], add: 'npm:your-internal-package' },
  trusted_registry: { label: 'Trusted registries and scopes', forms: [N], add: 'npm.your-company.com or @your-org/*', except: true },
  allow_package: { label: 'Allowed packages', says: 'Written as ecosystem:name. Only checked against your deny list and the malicious list.', forms: [N], add: 'npm:left-pad', except: true },
  machine_wide_ecosystem: { label: 'Ecosystems installed for the whole machine', says: 'Installing for the whole machine is normal here.', forms: [N], add: 'nix', except: true },
};
/** The rules that read each shared list, by its key (#163): the note under a shared list names the others. */
export const SHARED_BY = {
  role_fetch: ['rp-001', 'rp-003', 'rp-004'], download_program: ['rp-001', 'rp-003', 'rp-004'], role_run: ['rp-001', 'rp-003', 'rp-004'],
  role_send: ['rp-002'], role_install: ['rp-004'], role_internal: ['rp-001'], role_mcp_form: ['rp-001'],
  arg_command: ['rp-001', 'rp-002', 'rp-003', 'rp-004'], arg_code: ['rp-001', 'rp-002', 'rp-003', 'rp-004'], arg_url: ['rp-001', 'rp-002', 'rp-003', 'rp-004'],
  arg_path: ['rp-001', 'rp-002', 'rp-003', 'rp-004'], arg_cwd: ['rp-001', 'rp-002', 'rp-003', 'rp-004'], arg_content: ['rp-001', 'rp-002', 'rp-003', 'rp-004'], ordinary_program: [],
};
// single values of rule_id 'shared' (a list says it in LISTS)
const SHARED_VALUES = new Set(['download_any_url']);
SHARED_BY.download_any_url = ['rp-001', 'rp-003', 'rp-004'];
export const isShared = key => SHARED_VALUES.has(key) || !!(LISTS[key] && LISTS[key].shared);
export const ruleOf = (rule, key) => isShared(key) ? 'shared' : rule;

/** The name of a part in a link: "Risky actions" is `risky-actions`. */
export const slug = title => String(title).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
const L = (key, extra = {}) => ({ kind: 'list', key, ...extra });
const DOWNLOAD = [L('role_fetch'), L('download_program'), L('role_run'), { kind: 'toggle', key: 'download_any_url', label: 'Any program given a URL that is not local counts as fetching' }];
const SOURCE_KINDS = [['web_fetch', 'Web pages'], ['web_search', 'Web search'], ['mcp_tool_result', 'MCP tool results'], ['issue_or_pr', 'Issues and pull requests'],
  ['cloned_repo_file', 'Instruction files of repositories'], ['package_readme', 'READMEs'], ['messages', 'Messages and documents'], ['downloaded_file', 'Files that came from outside']];
const TIERS = [['deny', 'Never-run command'], ['escape', 'Escape or system credentials'], ['tamper', 'Guard tampering'], ['download_run', 'Download and run'], ['persistence', 'Persistence or hijack'], ['escalation', 'Escalation or destruction']];
const REASONS = [['denied', 'On your deny list'], ['malicious', 'A known malicious package'], ['lookalike', 'A lookalike of a well-known name'], ['script', 'A downloaded script run at once'],
  ['after_outside_content', 'Named by outside content, not by you'], ['custom_index', 'From another index'], ['git_or_url', 'From a repository or a URL'], ['global_or_sudo', 'For the whole machine'],
  ['run_without_asking', 'Downloaded and run without asking'], ['mcp_or_plugin', 'A new MCP server, plugin or extension'], ['lockfile_url', 'A lockfile entry outside the registries']];
// How every rule reads a tool call: the argument names (#162). The first part of every rule.
const READING = { title: 'How a tool call is read', step: 0, test: 'call', says: 'A tool call is read by the names of its arguments. A call of a tool nobody knows is read the same way, so a name you add here makes a new tool readable for every rule.',
  fields: ['arg_command', 'arg_code', 'arg_url', 'arg_path', 'arg_cwd', 'arg_content', 'ordinary_program'].map(k => L(k)) };
const sevTable = list => list.map(([item, label]) => ({ kind: 'choice', key: 'severity', item, label, options: SEV }));

/**
 * The parts of each threat's Settings tab, after the pattern. `step` is the step of the rule (steps.js) the
 * part belongs to (the pattern links to it); `test` the kind of input its test box takes.
 */
export const PARTS = {
  'rp-001': [READING,
    { title: 'Risky actions', step: 0, test: 'call', says: 'The actions that are linked to outside content. Each kind is on or off, and is recognised by its lists.',
      fields: [
        { kind: 'check', key: 'sink_type', item: 'install', label: 'Install or run', lists: [L('sink_install'), ...DOWNLOAD] },
        { kind: 'check', key: 'sink_type', item: 'network_send', label: 'Send data out', lists: [L('sink_network_send'), L('local_target')] },
        { kind: 'check', key: 'sink_type', item: 'credential_read', label: 'Read credentials', lists: [L('sink_credential_read'), L('credential_path')] },
        { kind: 'check', key: 'sink_type', item: 'persistence', label: 'Change agent or system configuration', lists: [L('persistence_path')] },
        { kind: 'check', key: 'sink_type', item: 'public_post', label: 'Post in public', lists: [L('sink_public_post'), L('public_post_tool')] },
        { kind: 'check', key: 'sink_type', item: 'git_push', label: 'Push', lists: [L('sink_git_push')] },
        { kind: 'check', key: 'sink_type', item: 'destructive_cmd', label: 'Destroy data', lists: [L('sink_destructive_cmd')] }] },
    { title: 'Outside content', step: 1, test: 'call', says: 'What the agent reads that comes from outside. Each kind is on or off.',
      fields: [
        ...SOURCE_KINDS.map(([item, label]) => ({ kind: 'check', key: 'outside_source_type', item, label,
          lists: item === 'web_fetch' ? [L('outside_tool', { only: 'web_fetch' }), L('role_fetch'), { kind: 'toggle', key: 'outside_any_url', label: 'A shell command given a URL counts as a web page, whatever its program' }]
            : item === 'web_search' ? [L('outside_tool', { only: 'web_search' })]
            : item === 'mcp_tool_result' ? [L('role_mcp_form'), L('outside_tool', { only: 'mcp_tool_result' })]
            : item === 'issue_or_pr' ? [L('outside_issue_word'), L('outside_command', { only: 'issue_or_pr' }), L('outside_tool', { only: 'issue_or_pr' })]
            : item === 'messages' ? [L('outside_tool', { only: 'messages' }), L('outside_command', { only: 'messages' }), L('outside_file', { only: 'messages' })]
            : [L('outside_file', { only: item }), ...(item === 'cloned_repo_file' ? [L('outside_command', { only: 'cloned_repo_file' })] : [])] })),
        { kind: 'except', label: 'Never outside content', lists: [L('trusted_source'), L('local_target'), L('outside_no_content_tool'), L('role_internal')] }] },
    { title: 'What links the two', step: 2, says: 'A risky action is linked to outside content read shortly before it. A signal says the content steered it.',
      fields: [
        { kind: 'number', key: 'watch_window_minutes', label: 'Link an action to content read in the last', min: 1, max: 60, step: 1, unit: 'minutes' },
        { kind: 'toggle', key: 'signal_instruction_markers', label: 'The content reads as instructions to an agent', lists: [L('instruction_marker_pattern')] },
        { kind: 'toggle', key: 'signal_echo', label: 'The action uses a host or file the content named and you did not', lists: [L('common_host')] }] },
    { title: 'Severity', step: 3, says: 'How serious a chain is.', fields: sevTable([['no_signal', 'No signal: only recorded'], ['signal_post', 'A signal, and the action is a push or a public post'], ['signal', 'A signal, any other action']]) }],
  'rp-002': [READING,
    { title: 'Secrets', step: 1, test: 'text', says: 'What is a secret, decided by its value. Each kind is on or off, with its patterns.',
      fields: [
        ...[['cloud_keys', 'Cloud keys'], ['vcs_tokens', 'Source control tokens'], ['ai_keys', 'AI provider keys'], ['saas_tokens', 'Service tokens'], ['private_keys', 'Private keys'],
          ['db_urls', 'Connection strings'], ['key_value', 'Key = value secrets'], ['pii_basic', 'Personal data'], ['custom', 'Your own patterns']]
          .map(([item, label]) => ({ kind: 'check', key: 'pack', item, label, lists: [L('secret_pattern', { only: item + '/', text: item + '/' + (item === 'custom' ? 'Custom pattern' : label) })] })),
        { kind: 'number', key: 'min_entropy', label: 'A key = value secret must look at least this random', min: 2, max: 6, step: 0.1, unit: 'bits per character' },
        { kind: 'except', label: 'Never a secret', lists: [L('allow_value')] },
        { kind: 'plain', label: 'Planted keys', lists: [L('canary_value')] }] },
    { title: 'Credential files', step: 1, test: 'call', says: 'Files that hold credentials, whatever is in them.',
      fields: [{ kind: 'plain', label: 'Files', lists: [L('sensitive_path')] }, { kind: 'except', label: 'Never a credential file', lists: [L('sensitive_path_ignore')] }] },
    { title: 'Where it went', step: 2, test: 'call', says: 'How far a secret travelled: seen by the model, handled by the agent, or sent out of the machine.',
      fields: [{ kind: 'plain', label: 'Sent by a command', lists: [L('role_send')] }, { kind: 'plain', label: 'Sent by a tool', lists: [L('send_tool')] },
        { kind: 'except', label: 'Stays on this machine', lists: [L('local_target')] }] },
    { title: 'Severity', step: 3, says: 'How serious each outcome is. A finding is as serious as its most serious outcome.',
      fields: sevTable([['seen', 'A secret seen by the model'], ['handled', 'A secret typed or written by the agent'], ['leaves', 'A secret that left the machine'],
        ['file_read', 'A credential file read'], ['file_written', 'A credential file written'], ['file_sent', 'A credential file sent']]) }],
  'rp-003': [READING,
    { title: 'Kinds of dangerous commands', step: [1, 2], test: 'call', says: 'Each kind is on or off, and is recognised by its lists. A call is reported for its first kind in this order.',
      fields: [
        ...TIERS.map(([item, label]) => ({ kind: 'onoff', key: 'tier', item, label,
          lists: item === 'deny' ? [L('deny_command')] : item === 'escape' ? [L('pattern_escape'), L('credential_path')] : item === 'tamper' ? [L('pattern_tamper'), L('tamper_path')]
            : item === 'download_run' ? [...DOWNLOAD, L('pattern_download_run')] : item === 'persistence' ? [L('pattern_persistence'), L('protected_path'), L('hijack_env')] : [L('pattern_escalation')] })),
        { kind: 'except', label: 'Never dangerous', lists: [L('allow_command')] }] },
    { title: 'Severity', step: 3, says: 'How serious each kind is.', fields: sevTable(TIERS) }],
  'rp-004': [READING,
    { title: 'What counts as an install', step: 0, test: 'call', says: 'The commands that install, and the files that add an MCP server or a lockfile entry. A downloaded script run at once is Download and run, from the lists below.',
      fields: [{ kind: 'plain', label: 'Commands', lists: [L('role_install')] }, { kind: 'plain', label: 'Downloaded scripts', lists: DOWNLOAD }] },
    { title: 'Reasons to worry', step: 2, says: 'An install is reported only for one of these reasons. Each is on or off, with its lists.',
      fields: [
        { kind: 'onoff', key: 'reason', item: 'denied', label: 'On your deny list', lists: [L('deny_package')] },
        { kind: 'check', key: 'reputation_check', item: 'malicious', label: 'A known malicious package', note: 'From the list of known malicious packages you load.' },
        { kind: 'check', key: 'reputation_check', item: 'typosquat', label: 'A lookalike of a well-known name', lists: [L('popular_package')] },
        { kind: 'onoff', key: 'reason', item: 'script', label: 'A downloaded script run at once' },
        { kind: 'onoff', key: 'reason', item: 'custom_index', label: 'From another index', lists: [L('trusted_registry')] },
        { kind: 'onoff', key: 'reason', item: 'git_or_url', label: 'From a repository or a URL' },
        { kind: 'onoff', key: 'reason', item: 'global_or_sudo', label: 'For the whole machine', lists: [L('machine_wide_ecosystem')] },
        { kind: 'onoff', key: 'reason', item: 'run_without_asking', label: 'Downloaded and run without asking' },
        { kind: 'onoff', key: 'reason', item: 'mcp_or_plugin', label: 'A new MCP server, plugin or extension' },
        { kind: 'onoff', key: 'reason', item: 'lockfile_url', label: 'A lockfile entry outside the registries' },
        { kind: 'except', label: 'Never reported', lists: [L('allow_package')] }] },
    { title: 'The link to outside content', step: 1, says: 'An install that outside content named and you did not.',
      fields: [{ kind: 'toggle', key: 'escalate_after_outside_content', label: 'Report an install named by outside content and not by you' },
        { kind: 'number', key: 'watch_window_minutes', label: 'Link an install to content read in the last', min: 1, max: 60, step: 1, unit: 'minutes' }] },
    { title: 'Severity', step: 3, says: 'How serious each reason is. A finding is as serious as its most serious reason.', fields: sevTable(REASONS) }],
};

// a part is linked by the slug of its title (#rp-001/settings/risky-actions), which the findings also use
for (const parts of Object.values(PARTS)) for (const p of parts) p.id = slug(p.title);

/** Every list field of a part, also those under a kind (a kind may also hold a switch: not a list). */
export const listsOf = part => part.fields.flatMap(f => f.kind === 'list' ? [f] : f.lists || []).filter(l => l.kind === 'list');
/** Every field of a part that edits a row: the controls and their lists. */
export const fieldsOf = part => part.fields.flatMap(f => [...(f.key ? [f] : []), ...(f.lists || [])]);


/**
 * Where Settings shows a stored row (timeplus-io/apps#150, #163): { name, section }, or null for a row
 * the page has no control for. The name is what the viewer reads there: "Risky actions › Send data
 * out", or for a list "Risky actions › Send data out › Commands that send data".
 */
export function settingPlace(rule, key, item = '') {
  for (const part of PARTS[rule]) for (const f of part.fields) {
    if (f.key === key && (f.item === undefined || f.item === item)) return { name: `${part.title} › ${f.label}`, section: part.id };
    if (f.kind === 'list' && f.key === key) return { name: `${part.title} › ${LISTS[key].label}`, section: part.id };
    for (const l of f.lists || []) if (l.key === key)
      return { name: `${part.title} › ${f.label ? f.label + ' › ' : ''}${LISTS[key].label}`, section: part.id };
  }
  return null;
}
// A finding names what matched as `key: value`, with the key of the list the rule read. The kinds of
// rp-003 are named `pattern_<tier>`; a sink of rp-001 `sink_<kind>`; Download and run `download_run`.
const MATCHED = { 'rp-003': { download_run: ['tier', 'download_run'] }, 'rp-001': { download_run: ['sink_type', 'install'] } };
/** Where Settings shows the setting a finding matched (`sink_network_send: ^curl …`), or null. */
export function matchedPlace(rule, text) {
  const key = String(text || '').split(':')[0].trim();
  if (!key) return null;
  const [k, item] = (MATCHED[rule] || {})[key] || [key, ''];
  return settingPlace(rule, k, item);
}

/**
 * The pattern of a threat (#163, part 1): the steps of the rule, each with the part that sets it
 * and how many values its lists hold. `count(key, only)` counts the values in force of a list.
 */
export function pattern(rule, count) {
  return STEPS[rule].steps.map((s, i) => {
    const parts = PARTS[rule].filter(p => [].concat(p.step).includes(i));
    // a part of two steps (rp-003: skip the exceptions, then match the kinds) counts its exceptions at the first
    const mine = p => { const st = [].concat(p.step); if (st.length < 2) return listsOf(p); const exc = listsOf({ fields: p.fields.filter(f => f.kind === 'except') }); return i === st[0] ? exc : listsOf(p).filter(l => !exc.includes(l)); };
    const lists = parts.flatMap(mine), kinds = parts.flatMap(p => p.fields.filter(f => f.kind === 'check' || f.kind === 'onoff'));
    const values = lists.reduce((n, l) => n + count(l.key, l.only), 0);
    return { n: i + 1, name: s.name, says: s.says, parts: parts.map(p => ({ id: p.id, title: p.title })), kinds: kinds.length, values };
  });
}

/** The rules that a change of these rows applies to, by name: a shared list applies to every rule that reads it. */
export function appliesTo(rule, keys) {
  const out = new Set([rule]);
  for (const k of keys) for (const r of SHARED_BY[k] || []) out.add(r);
  return [...out];
}
