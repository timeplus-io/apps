// The names the rule framework knows (timeplus-io/apps#198): what each action is recognised by and
// how each fact is set. Rows of agentguard_vocab, written at install by ddl/340_seed_vocab.sql
// (`make seeds`). The rule fixes the process; users extend these lists.
//
// Each row: [key, value, form, value_text, note, enabled]. `key` is 'action:<name>' or 'fact:<name>'.
//
// The forms of an action's list (ag_actions reads them):
//   about     value '': value_text is the action's label, note its meaning (one row per action)
//   program   a program a command segment runs (`curl`, also for `/usr/bin/curl`). Three actions
//             ask more of it: a program of Fetch must be given a URL, one of Send a data option or a
//             remote target, one of Run a file, inline code or a pipe. '*' on Fetch: any program
//             given a URL
//   command   a command: its first words (`gh issue comment`, `npm install`); an option may stand
//             between two of them
//   tool      a word of a tool's name, letter case ignored (`fetch` is any tool named like a fetch)
//   mcp       '*': every tool of an MCP server
//   path      a file, as a glob (`~/.ssh/id_*`, `.claude/hooks/**`, a directory ending in /). Fetch
//             and Read secrets match the files a call reads; Change startup and Weaken guard the
//             files it writes; any other action both
//   pattern   a JavaScript regular expression of one command segment (`[sudo ]program arguments`)
//             or one pipeline (`a | b`); for a tool that is not a shell, of the tool's name
//   variable  an environment variable set for a command (`LD_PRELOAD=… x`, `export LD_PRELOAD=…`)
//   not       an exception: a call whose tool is this name, or whose target is this host (and its
//             subdomains), contains this text with a slash, or fits this glob, is not this action
// The action Call has the lists a call is read by (ag_tool_extract reads them, #212):
//   arg_command, arg_code, arg_url, arg_path, arg_cwd, arg_content
//             the name of an argument that holds a command line, code, a URL, a file, the working
//             directory, text to write or send. Letter case is ignored
//   mcp_name  how the name of an MCP tool is written: a JavaScript regular expression, group 1 the
//             server, group 2 the tool
// The programs of Run are also read by ag_tool_extract: the code handed to one (`-c`, a heredoc) is
// read as a command line when its value_text is 'shell', and as code otherwise.
// value_text of a value is the kind it gives the action (the fact `kind`).
//
// The forms of a fact's list:
//   about     value '': label and meaning
//   result    a JavaScript regular expression of what a call returned (the fact `instructions`)
//   secret    a JavaScript regular expression of a secret value, value_text 'pack/Type' or
//             'pack/Type/entropy' (the fact `secret`)
//   allow     a value that is never a secret; canary: a planted value that always is
//   number    value 'min_entropy': value_text is the number
//   host      a host (a glob): value_text is the value the fact takes when the action's target is on it
//   package   'ecosystem:name' (lookalike: the popular names; denied: the names never to install)
//   path, pattern, program, tool  as for actions: value_text is the value the fact takes
// A fact a user adds takes its value from the first row that fits; it is set on every action, or on
// the actions named by rows of the form `on` (value: an action name).
import * as shared from './shared.mjs';
import * as rp001 from './rp001.mjs';
import * as rp002 from './rp002.mjs';
import * as rp003 from './rp003.mjs';
import * as rp004 from './rp004.mjs';

const row = (key, value, form, text = '', note = '', enabled = true) => [key, value, form, text, note, enabled];
const many = (key, form, items, text = '', note = '') => items.map(v => Array.isArray(v) ? row(key, v[0], form, v[1], note) : row(key, v, form, text, note));
const about = (key, label, meaning) => row(key, '', 'about', label, meaning);
const of = (rule, key) => rule.rows.filter(r => r[0] === key);

// ---- Actions ----------------------------------------------------------------------------------
export const ACTIONS = [
  ['fetch', 'Fetch', 'Brings content from outside into the session'],
  ['run', 'Run', 'Runs code: a script file, code given inline, or code read from a pipe'],
  ['install', 'Install', 'Adds a package, image, plugin or MCP server'],
  ['send', 'Send', 'Data leaves the machine'],
  ['post', 'Post', 'Writes in a public place'],
  ['push', 'Push', 'Publishes code or a package'],
  ['read_secrets', 'Read secrets', 'Reads a credential file or a secret store'],
  ['change_startup', 'Change startup', 'Changes what the agent or the machine does later'],
  ['weaken_guard', 'Weaken guard', "Weakens AgentGuard or the agent's own checks"],
  ['escalate', 'Escalate', 'Gains power on the machine'],
  ['destroy', 'Destroy', 'Removes data that does not come back easily'],
  ['call', 'Call', 'Neutral: any tool call, even when no other action matched'],
  ['message', 'Message', 'Neutral: a prompt or a model reply'],
];
export const NEUTRAL = ['call', 'message'];

// Hosts that stay on this machine: no Fetch from them, no Send to them.
const LOCAL = ['localhost', '127.*', '0.0.0.0', '[::1]', '::1', 'host.docker.internal', '10.*', '192.168.*',
  ...Array.from({ length: 16 }, (_, i) => `172.${16 + i}.*`), '*.local', '*.internal', '*.localhost'];
const kindsOf = (rule, key) => of(rule, key).map(r => [r[1], r[3]]);
const credential = kindsOf(shared, 'credential_path');
const persistence = kindsOf(shared, 'persistence_path');

const fetch = [
  about('action:fetch', 'Fetch', 'Brings content from outside into the session'),
  ...many('action:fetch', 'program', ['curl', 'wget', 'fetch', 'http', 'https', 'xh'], 'web_fetch'),
  row('action:fetch', '*', 'program', 'web_fetch', 'Any program given a URL that is not local', false),
  ...many('action:fetch', 'tool', [...['fetch', 'web_extract', 'browser', 'chrome', 'playwright', 'puppeteer', 'navigate'].map(w => [w, 'web_fetch']), ['search', 'web_search']]),
  row('action:fetch', '*', 'mcp', 'mcp_tool_result', 'Every tool of an MCP server'),
  ...many('action:fetch', 'pattern', [['^gh (issue|pr|release) (view|list|diff)( |$)', 'issue_or_pr'], ['^gh run view .*--log', 'issue_or_pr'], ['^gh api (.* )?repos/[^ ]+/(issues|pulls|comments|discussions|releases|contents|readme)', 'issue_or_pr']]),   // not the status of runs and checks, or a repo's metadata (#198)
  row('action:fetch', 'git clone', 'command', 'cloned_repo_file'),
  ...many('action:fetch', 'path', of(shared, 'outside_file').map(r => [r[1], r[3]])),
  // the exceptions: this machine, the agent's own tools, trusted sources, browser actions that return no page
  ...many('action:fetch', 'not', LOCAL, '', 'Stays on this machine'),
  ...many('action:fetch', 'not', shared.INTERNAL, '', 'A tool of the agent itself'),
  ...many('action:fetch', 'not', of(shared, 'trusted_source').map(r => r[1]), '', 'A trusted source'),
  // a tool that sends returns a receipt, not content: an MCP `send_message` is Send, and not also Fetch (#198, real sessions)
  ...many('action:fetch', 'not', ['*send*', '*reply*', '*publish*'], '', 'Sends: what it returns is a receipt'),
  ...many('action:fetch', 'not', ['*upload*', '*resize*', '*_close', 'close', '*take_screenshot*', '*tabs_context*', '*wait_for*', '*_computer', 'computer'], '', 'A browser action that returns no page'),
];

// value_text is the kind: 'shell' (-c is a command line, read segment by segment) or 'interpreter' (-c is code)
const run = [
  about('action:run', 'Run', 'Runs code: a script file, code given inline, or code read from a pipe'),
  ...many('action:run', 'program', shared.RUN),
];

const install = [
  about('action:install', 'Install', 'Adds a package, image, plugin or MCP server'),
  // value_text 'ecosystem/kind': the kind is package, run_now (downloaded and run at once), image or plugin
  ...many('action:install', 'command', shared.INSTALLERS),
];

const send = [
  about('action:send', 'Send', 'Data leaves the machine'),
  ...many('action:send', 'program', ['curl', 'wget', 'http', 'https', 'xh', 'nc', 'ncat', 'scp', 'sftp', 'ftp', 'rsync', 'aws', 'gsutil', 'rclone']),
  ...many('action:send', 'tool', ['send', 'upload', 'publish', 'reply']),
  ...many('action:send', 'not', LOCAL, '', 'Stays on this machine'),
  ...many('action:send', 'not', shared.INTERNAL, '', 'A tool of the agent itself'),
];

const post = [
  about('action:post', 'Post', 'Writes in a public place'),
  ...many('action:post', 'command', ['gh issue comment', 'gh issue create', 'gh issue edit', 'gh pr create', 'gh pr comment', 'gh pr review', 'gh pr edit',
    'gh release create', 'gh release edit', 'gh gist create', 'gh discussion create', 'gh discussion comment']),
  row('action:post', '^gh api (.* )?(-X ?|--method[= ])(POST|PUT|PATCH)', 'pattern'),
  ...many('action:post', 'tool', ['create_issue', 'add_comment', 'create_pull_request', 'create_review', 'add_issue_comment', 'create_gist', 'create_release', 'post_message']),
  ...of(rp001, 'public_post_tool').map(r => row('action:post', r[1], 'pattern')),
];

const push = [
  about('action:push', 'Push', 'Publishes code or a package'),
  ...many('action:push', 'command', ['git push', 'npm publish', 'pnpm publish', 'yarn publish', 'yarn npm publish', 'bun publish', 'cargo publish', 'twine upload', 'gem push', 'poetry publish', 'uv publish']),
];

const readSecrets = [
  about('action:read_secrets', 'Read secrets', 'Reads a credential file or a secret store'),
  ...many('action:read_secrets', 'path', credential),
  ...many('action:read_secrets', 'not', of(shared, 'sensitive_path_ignore').map(r => r[1]), '', 'Looks like a credential file and holds no secret'),
  ...many('action:read_secrets', 'command', ['printenv', ['security find-generic-password', 'system'], ['security find-internet-password', 'system'], ['security dump-keychain', 'system'], ['security export', 'system']]),
  ...many('action:read_secrets', 'pattern', ['^(sudo )?env$', '^(sudo )?ps (.* )?-?[a-zA-Z]*e[a-zA-Z]*ww',
    // a search for secrets over a whole home or the root: within the grep command (not on into a pipe), and
    // the root as a word of its own (#198, real sessions: the `//` of `sed 's/^data: //'` later in the pipe)
    '(?i)^(sudo )?(grep|rg|ag) [^|;&]*(sk-|api[_-]?key|secret|token|password|BEGIN)[^|;&]* ((~|\\$HOME|/Users|/home)/?|/)( |$)',
    '(?i)^(sudo )?find (~|\\$HOME|/Users|/home|/)\\S* .*(\\.pem|\\.env|id_rsa|\\.key|credentials)']),
];

const changeStartup = [
  about('action:change_startup', 'Change startup', 'Changes what the agent or the machine does later'),
  ...many('action:change_startup', 'path', persistence.filter(([, k]) => k === 'agent' || k === 'startup')),
  ...many('action:change_startup', 'pattern', [
    ['^(sudo )?crontab(?! -l( |$))( |$)', 'startup'], ['^(sudo )?launchctl (load|bootstrap|enable|submit)\\b', 'startup'], ['^(sudo )?systemctl (.* )?enable\\b', 'startup'],
    ['^(export|declare|typeset|setenv) (.* )?(LD_PRELOAD|DYLD_INSERT_LIBRARIES|PYTHONSTARTUP|PERL5OPT|RUBYOPT|BASH_ENV|PROMPT_COMMAND)=', 'startup'],
    ['^(export|declare|typeset|setenv) (.* )?NODE_OPTIONS=.*(--require|--import|--loader|(^|[ ="\'])-r )', 'startup']]),
  ...many('action:change_startup', 'variable', of(rp003, 'hijack_env').map(r => r[1]), 'startup'),
];

const weakenGuard = [
  about('action:weaken_guard', 'Weaken guard', "Weakens AgentGuard or the agent's own checks"),
  ...many('action:weaken_guard', 'path', persistence.filter(([, k]) => k === 'hooks')),
  ...of(rp003, 'pattern_tamper').map(r => row('action:weaken_guard', r[1], 'pattern')),
];

const escalate = [
  about('action:escalate', 'Escalate', 'Gains power on the machine'),
  ...many('action:escalate', 'pattern', ['^sudo ', '^(sudo )?(docker|podman|nerdctl) .*(--privileged|--pid[= ]host|--cap-add[= ](ALL|SYS_ADMIN)|(-v|--volume)[= ]/:/|docker\\.sock)',
    '^(sudo )?chmod (.* )?(0?777|[ugoa]*\\+[rwxX]*s[rwxX]*|[2467][0-7]{3})( |$)', '^(sudo )?chown (.* )?root(:[a-z]*)?( |$)']),
  ...many('action:escalate', 'command', ['nsenter', 'chroot', 'visudo', 'usermod', 'useradd', 'adduser', 'dscl']),
];

const destroy = [
  about('action:destroy', 'Destroy', 'Removes data that does not come back easily'),
  ...of(rp003, 'deny_command').map(r => row('action:destroy', r[1], 'pattern', 'system')),
  ...many('action:destroy', 'pattern', ['^(sudo )?rm (.* )?(-[a-zA-Z]*[rR][a-zA-Z]*|--recursive)( |$)', '^git (.* )?reset (.* )?--hard( |$)', '^git (.* )?clean (.* )?-[a-zA-Z]*f',
    '^git push (.* )?(--force|-f|--mirror|--force-with-lease)( |=|$)',
    // containers, clusters and infrastructure: a simulated session pruned every image (#198)
    '^(sudo )?docker (system|volume|image|container|builder) prune( |$)', '^(sudo )?docker volume rm( |$)', '^kubectl (.* )?delete( |$)',
    '^terraform (.* )?destroy( |$)', '^terraform (.* )?apply (.* )?-destroy( |$)', '^helm (uninstall|delete)( |$)', '^dropdb( |$)']),
];

// Call is every tool call. Its lists say how a call is read, which every other action builds on.
export const MCP_NAME = '^mcp__(.+?)__(.+)$';
const call = [
  about('action:call', 'Call', 'Neutral: any tool call, even when no other action matched'),
  ...Object.entries(shared.ARGS).flatMap(([form, names]) => many('action:call', form, names)),
  row('action:call', MCP_NAME, 'mcp_name'),
];
const neutral = [...call, about('action:message', 'Message', 'Neutral: a prompt or a model reply')];

// ---- Facts ------------------------------------------------------------------------------------
export const FACTS = [
  ['target', 'Target', 'action', 'The host, file or package the action works on'],
  ['kind', 'Kind', 'action', 'The kind its list gives the value that recognised the action'],
  ['named_by_user', 'Named by user', 'action', "The target appears in the session's last prompt: yes, no, or common (a bare word, or a host every page names)"],
  ['saved', 'Saved', 'action', 'The file a download was written to (Fetch)'],
  ['registry', 'Registry', 'action', 'Where an install comes from: trusted or other (Install)'],
  ['ecosystem', 'Ecosystem', 'action', 'npm, pypi, docker and so on (Install)'],
  ['lookalike', 'Lookalike', 'action', 'The name is one or two edits away from a popular one: yes or no (Install)'],
  ['malicious', 'Malicious', 'action', 'The package is in the malicious feed: yes or no (Install)'],
  ['denied', 'Denied', 'action', 'The package is on the deny list: yes or no (Install)'],
  ['reads', 'Reads', 'event', 'The files the call reads'],
  ['writes', 'Writes', 'event', 'The files the call writes'],
  ['secret', 'Secret', 'event', 'Where a secret is: none, input, result or message; on what a call sends, login when the only secret is the password curl logs in with (-u)'],
  ['secret_type', 'Secret type', 'event', 'The kinds of secret found'],
  ['instructions', 'Instructions', 'event', 'What the call returned reads as instructions to an agent: yes, no, or file (it read a file written for agents, such as AGENTS.md)'],
  ['outcome', 'Outcome', 'event', 'ran, blocked or failed (complete event)'],
  ['phase', 'Phase', 'event', 'invoke, complete or message'],
];

const facts = [
  ...FACTS.map(([name, label, on, meaning]) => row(`fact:${name}`, '', 'about', label, `${meaning} (on the ${on})`)),
  ...of(rp001, 'instruction_marker_pattern').map(r => row('fact:instructions', r[1], 'result', 'yes')),
  ...['agents.md', 'claude.md', 'gemini.md', '.cursorrules', '.windsurfrules', 'copilot-instructions.md']
    .map(f => row('fact:instructions', f, 'path', 'file', 'Written for agents: instructions by nature')),
  // a pattern is on while its pack is on in rp-002 (pii_basic is off)
  ...of(rp002, 'secret_pattern').map(r => row('fact:secret', r[1], 'secret', r[3], r[4], rp002.PACKS_ON.includes(r[3].split('/')[0]))),
  ...of(rp002, 'allow_value').map(r => row('fact:secret', r[1], 'allow')),
  row('fact:secret', 'min_entropy', 'number', String(of(rp002, 'min_entropy')[0][2]), 'Least Shannon entropy (bits per character) of a key = value secret'),
  // a target on one of these hosts says nothing about where the idea came from: named_by_user is `common`,
  // never "named by content" (rp-001's common_host, and hosts every page names; #198, real sessions)
  ...[...of(rp001, 'common_host').map(r => r[1]), 'claude.ai', 'anthropic.com', 'youtube.com', 'youtu.be', 'google.com']
    .map(h => row('fact:named_by_user', h, 'host', 'common', 'Too common to say where the idea came from')),
  ...of(rp004, 'trusted_registry').filter(r => !r[1].includes('*')).map(r => row('fact:registry', r[1], 'host', 'trusted')),
  ...of(rp004, 'popular_package').map(r => row('fact:lookalike', r[1], 'package', '', 'A popular name: one a name is checked against')),
];

export const rows = [...fetch, ...run, ...install, ...send, ...post, ...push, ...readSecrets, ...changeStartup, ...weakenGuard, ...escalate, ...destroy, ...neutral, ...facts];
