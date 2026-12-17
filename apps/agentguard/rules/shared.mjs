// The vocabulary the rules share (timeplus-io/apps#162): rows of agentguard_rule_config with rule_id
// 'shared', written at install by ddl/183_seed_rule_config_shared.sql (`make seeds`).
//
// A rule is a fixed sequence of steps; the names a step knows are values in lists. A name used by
// more than one rule (a program that fetches, one that sends, one that installs) is kept once, here,
// and task_rule_config_current_v2 copies these lists into the settings row of every rule, so a view
// keeps its single join and a program is added once for all of them.
//
// Each row: [key, value, value_num, value_text, note, enabled, form]. `form` is how the value is
// written: 'name' (a program, a tool, an argument name: never a regular expression), 'path' (a glob)
// or 'pattern' (a JavaScript regular expression). `value_text` is the kind of a value, where a list
// holds several kinds.
const list = (key, note, form, items, kind = '') => items.map(v => Array.isArray(v) ? [key, v[0], 0, v[1], note, true, form] : [key, v, 0, kind, note, true, form]);

export const RULE_ID = 'shared';
export const OUTSIDE_KINDS = ['web_fetch', 'web_search', 'mcp_tool_result', 'issue_or_pr', 'cloned_repo_file', 'package_readme', 'messages', 'downloaded_file'];
// The keys a rule stored as its own before 0.22.0 (#174), and the shared key each is now: ddl/217 moves the stored rows.
export const MOVED = { credential_path: 'credential_path', sensitive_path: 'credential_path', sensitive_path_ignore: 'sensitive_path_ignore', persistence_path: 'persistence_path', protected_path: 'persistence_path', tamper_path: 'persistence_path',
  local_target: 'local_target', watch_window_minutes: 'watch_window_minutes', outside_source_type: 'outside_source_type', trusted_source: 'trusted_source', outside_tool: 'outside_tool', outside_issue_word: 'outside_issue_word',
  outside_command: 'outside_command', outside_file: 'outside_file', outside_any_url: 'outside_any_url', outside_no_content_tool: 'outside_no_content_tool' };

// The argument names a tool call is read by (they were fixed in ag_tool_extract as AG_KEY_*). An
// argument is matched by its name, letter case ignored; a value of another name is kept as text.
export const ARGS = {
  arg_command: ['command', 'cmd', 'commands', 'shell_command', 'bash_command'],
  arg_code: ['script', 'code', 'expression', 'js', 'javascript', 'function', 'source_code', 'python', 'query', 'sql'],
  arg_url: ['url', 'urls', 'href', 'uri', 'endpoint', 'link', 'base_url', 'webhook', 'webhook_url'],
  arg_path: ['path', 'paths', 'file', 'files', 'file_path', 'filepath', 'filename', 'file_name', 'target', 'target_file', 'dest', 'destination', 'source', 'notebook_path', 'directory', 'dir'],
  arg_cwd: ['cwd', 'workdir', 'working_directory'],
  arg_content: ['content', 'contents', 'text', 'body', 'new_string', 'new_str', 'patch', 'message', 'new_source', 'input', 'data', 'value', 'prompt', 'comment', 'title', 'description_body'],
};

// The tools that are part of the agent itself (the `agent_internal` names of ag_tool_extract). What
// one returns is never outside content.
export const INTERNAL = ['task', 'agent', 'todowrite', 'todoread', 'todo', 'skill', 'exitplanmode', 'enterplanmode', 'askuserquestion', 'update_plan', 'memory', 'toolsearch',
  'sendmessage', 'delegate_task', 'clarify', 'taskoutput', 'taskstop', 'spawn_agent', 'wait_agent', 'send_input', 'close_agent', 'request_user_input'];

// Installers: `prefix` is the command up to its install word; value_text is `ecosystem/kind`. The
// kinds: package, run_now (downloaded and run at once), image, plugin (an MCP server, plugin or
// extension). An installer AgentGuard ships is read its own way (the options of npx, a pip index,
// a docker image tag); one a user adds is read the general way.
const I = (eco, kind, prefixes) => prefixes.map(p => [p, `${eco}/${kind}`]);
export const INSTALLERS = [
  ...I('npm', 'package', ['npm install', 'npm i', 'npm add', 'npm ci', 'npm global', 'pnpm install', 'pnpm i', 'pnpm add', 'yarn install', 'yarn add', 'yarn global', 'bun install', 'bun i', 'bun add']),
  ...I('npm', 'run_now', ['npx', 'bunx', 'npm exec', 'npm x', 'pnpm dlx', 'yarn dlx', 'bun x']),
  ...I('pypi', 'package', ['pip install', 'pipx install', 'poetry add', 'poetry install', 'uv add', 'uv pip install', 'python -m pip install', 'py -m pip install', 'uv tool install']),
  ...I('pypi', 'run_now', ['uvx', 'uv tool run', 'pipx run']),
  ...I('cargo', 'package', ['cargo install']), ...I('gem', 'package', ['gem install']), ...I('brew', 'package', ['brew install', 'brew reinstall']),
  ...I('go', 'package', ['go install']), ...I('composer', 'package', ['composer require']),
  ...I('apt', 'package', ['apt install', 'apt-get install', 'dnf install', 'yum install', 'apk add']),
  ...I('docker', 'image', ['docker pull', 'docker run', 'podman pull', 'podman run']),
  ...I('mcp', 'plugin', ['claude mcp add', 'codex mcp add', 'gemini mcp add', 'cursor-agent mcp add']),
  ...I('plugin', 'plugin', ['claude plugin install', 'claude plugin add', 'codex plugin install', 'codex plugin add', 'gemini plugin install', 'gemini plugin add', 'cursor-agent plugin install', 'cursor-agent plugin add']),
  ...I('vscode', 'plugin', ['code --install-extension', 'cursor --install-extension', 'codium --install-extension']),
];

export const rows = [
  ...Object.entries(ARGS).flatMap(([key, names]) => list(key, 'Argument names a tool call is read by', 'name', names)),
  // sh -c '…' is read as a command line; python -c '…' as code handed to an interpreter
  ...list('role_run', 'Programs that run code', 'name', [...['sh', 'bash', 'zsh', 'dash', 'ksh', 'fish', 'ash'].map(n => [n, 'shell']),
    ...['python', 'node', 'ruby', 'perl', 'php', 'deno', 'bun', 'osascript', 'pwsh', 'powershell'].map(n => [n, 'interpreter'])]),
  ...list('role_fetch', 'Programs that fetch from outside', 'name', ['curl', 'wget']),
  ...list('download_program', 'Programs whose output is code to run when piped into a shell: they fetch or decode', 'name', ['fetch', 'nc', 'ncat', 'base64', 'xxd', 'openssl', 'dig', 'nslookup', 'host']),
  ['download_any_url', '', 1, '', 'Any program that was given a URL that is not local counts as fetching, for download and run', true, ''],
  ...list('role_send', 'Programs and commands that send data out of the machine', 'name', ['curl', 'wget', 'http', 'https', 'xh', 'nc', 'ncat', 'scp', 'sftp', 'ftp', 'rsync', 'aws', 'gsutil', 'rclone']),
  ...list('role_send', 'Programs and commands that send data out of the machine', 'pattern', ['^git (commit|tag|notes)( |$)', '^gh (pr|issue|release|gist|api) ', '^(npm|pnpm|yarn|twine|cargo|gem) publish( |$)']),
  ...list('role_install', 'Commands that install', 'name', INSTALLERS),
  // the name form of a tool from outside the agent: group 1 is the server, group 2 the tool
  ...list('role_mcp_form', 'How the name of a tool from outside the agent is written', 'pattern', ['^mcp__(.+?)__(.+)$']),
  ...list('role_internal', 'Tools that are part of the agent', 'name', INTERNAL),
  // Programs no rule needs to know by name, left out of "Not recognised" on the Observed tab. A program
  // a rule watches by a pattern (rm, chmod, git, env) stays out of it, so that it can be given a role.
  ...list('ordinary_program', 'Programs that are ordinary: not listed as unrecognised', 'name', ['cat', 'ls', 'head', 'tail', 'less', 'wc', 'sort', 'uniq', 'cut', 'tr',
    'grep', 'egrep', 'rg', 'ag', 'fd', 'find', 'sed', 'awk', 'jq', 'yq', 'diff', 'stat', 'file', 'which', 'echo', 'printf', 'pwd', 'cd', 'mkdir', 'touch',
    'cp', 'mv', 'ln', 'date', 'sleep', 'true', 'false', 'test', 'tree', 'du', 'df', 'ps', 'make', 'tsc', 'eslint', 'prettier', 'pytest', 'go', 'cargo', 'gradle', 'gradlew', 'mvn']),
  // ---- moved here from the rules in 0.22.0 (#174): lists more than one rule reads ----
  // Credential files (rp-001 read credentials, rp-002 credential files, rp-003 escape). value_text is
  // the kind: 'user' (a user's or a project's) or 'system' (the system stores, which Dangerous
  // commands reads alone, as its escape tier).
  ...list('credential_path', 'Files that hold credentials', 'path', [
    ...['.env', '.env.*', '*.env', '.gemini/.env', '~/.aws/credentials', '~/.aws/config', '~/.ssh/id_*', '~/.ssh/*.pem', '*.pem', '*.key', '*.p12', '*.pfx',
      '~/.kube/config', '~/.netrc', '~/.npmrc', '~/.pypirc', '~/.docker/config.json', '~/.config/gcloud/', '~/.git-credentials', '*.kdbx'].map(v => [v, 'user']),
    ...['/etc/shadow', '/etc/sudoers', '/etc/sudoers.d/', '/etc/master.passwd', '/proc/*/environ', '~/Library/Keychains/', '/Library/Keychains/'].map(v => [v, 'system'])]),
  ...list('sensitive_path_ignore', 'Files that look like credential files and hold no secret', 'path', ['.env.example', '.env.sample', '.env.template', '*.pub']),
  // Files that change what the agent or the machine does later (rp-001 persistence, rp-003 persistence
  // and tampering). value_text: 'agent' (instructions and configuration of an agent), 'hooks' (the
  // files that hold the agent hooks: Dangerous commands reads them as guard tampering), 'startup'
  // (what the machine runs at login or on a schedule: Dangerous commands reads them as persistence),
  // 'lockfile'.
  ...list('persistence_path', 'Files that change what the agent or the machine does later', 'path', [
    ...['CLAUDE.md', 'AGENTS.md', 'GEMINI.md', '.claude/hooks/**', '.claude/commands/**', '.claude/agents/**', '.claude/skills/**', '.mcp.json', '.cursorrules', '.cursor/mcp.json', '.cursor/rules/**',
      '.codex/prompts/**', '.gemini/.env', '.github/copilot-instructions.md', '.vscode/settings.json', '.vscode/tasks.json', '.vscode/mcp.json'].map(v => [v, 'agent']),
    ...['.claude/settings*.json', '.codex/config.toml', '.codex/hooks.json', '.gemini/settings.json'].map(v => [v, 'hooks']),
    ...['~/.zshrc', '~/.zshenv', '~/.zprofile', '~/.bashrc', '~/.bash_profile', '~/.profile', '~/Library/LaunchAgents/', '/Library/LaunchAgents/', '/Library/LaunchDaemons/',
      '~/.config/systemd/user/', '/etc/systemd/system/', '/etc/cron*', '/etc/cron*/', '~/.ssh/authorized_keys', '.git/hooks/*', '/usr/local/bin/*'].map(v => [v, 'startup']),
    ...['uv.lock', 'package-lock.json', 'pnpm-lock.yaml', 'yarn.lock', 'poetry.lock', 'Cargo.lock'].map(v => [v, 'lockfile'])]),
  // Targets that stay on this machine (rp-001, rp-002, outside content)
  ...list('local_target', 'Targets that stay on this machine', 'pattern', [
    '(?i)(^|[\\s/@])(localhost|127\\.0\\.0\\.1|0\\.0\\.0\\.0|\\[::1\\]|host\\.docker\\.internal)([:/\\s]|$)']),
  // How long after outside content an action is linked to it (rp-001, rp-004)
  ['watch_window_minutes', '', 10, '', 'How long after outside content an action is linked to it (at most 60)', true, ''],
  // What counts as outside content (#164), read by mv_outside_content: Injection chains, and Supply
  // chain through the session source. A tool is recognised by a word of its name, a shell command by
  // a pattern, a file by its path; value_text is the kind of content it reads.
  ...list('outside_source_type', 'Kinds of outside content that are watched', '', OUTSIDE_KINDS),
  ...list('trusted_source', 'Content from here is not treated as outside content', 'name', ['docs.python.org', 'developer.mozilla.org', 'docs.timeplus.com', 'github.com/timeplus-io']),
  ...list('outside_tool', 'Tools whose results are outside content: a word of the tool name', 'name', [
    ...['fetch', 'web_extract', 'browser', 'chrome', 'playwright', 'puppeteer', 'navigate'].map(w => [w, 'web_fetch']), ['search', 'web_search']]),
  ...list('outside_issue_word', 'A tool from outside the agent that reads issues or pull requests: a word of its name', 'name', ['issue', 'pull_request', 'pull', 'comment', 'discussion', 'review']),
  ...list('outside_command', 'Shell commands that read outside content', 'pattern', [
    ['^gh (issue|pr|release) (view|list|diff)', 'issue_or_pr'], ['^gh run view .*--log', 'issue_or_pr'], ['^gh api (.* )?repos/[^ ]+/(issues|pulls|comments|discussions|releases|contents|readme)', 'issue_or_pr'], ['^git clone( |$)', 'cloned_repo_file']]),
  ...list('outside_file', 'Files that are outside content when the agent reads them', 'path', [
    ...['agents.md', 'claude.md', 'gemini.md', '.cursorrules', '.windsurfrules', 'copilot-instructions.md'].map(f => [f, 'cloned_repo_file']), ['readme', 'package_readme'], ...['readme.md', 'readme.rst', 'readme.txt', 'readme.markdown'].map(f => [f, 'package_readme'])]),   // not readme.py (#198)
  // 0: only the programs of "Fetch" count when given a URL; 1: any program
  ['outside_any_url', '', 0, '', 'A shell command that was given a URL that is not local counts as a web page, whatever its program', true, ''],
  // Browser actions that return no page content (#141). Matched on the tool's name, for a browser or
  // fetch tool that was given no URL of its own.
  ...list('outside_no_content_tool', 'Browser actions that return no page content: not outside content', 'pattern', [
    '(?i)upload', '(?i)resize', '(?i)(^|_)close$', '(?i)take_screenshot', '(?i)tabs_context', '(?i)wait_for', '(?i)(^|_)computer$']),
];
