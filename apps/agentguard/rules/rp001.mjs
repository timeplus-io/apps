// The settings rp-001 (Injection chains) ships with (timeplus-io/apps#115): rows of
// agentguard_rule_config, written at install by ddl/111_seed_rule_config_rp001.sql (`make seeds`).
// Each row: [key, value, value_num, value_text, note].
// Patterns are JavaScript regular expressions. An instruction marker is matched on the content a
// tool returned; a sink pattern on one command segment or pipeline (`[sudo ]program arguments`).
const list = (key, note, items) => items.map(v => [key, v, 0, '', note]);

export const RULE_ID = 'rp-001';
export const SOURCE_TYPES = ['web_fetch', 'web_search', 'mcp_tool_result', 'issue_or_pr', 'cloned_repo_file', 'package_readme'];
export const SINK_TYPES = ['install', 'network_send', 'credential_read', 'persistence', 'public_post', 'git_push', 'destructive_cmd'];

export const rows = [
  ...list('outside_source_type', 'Kinds of outside content that are watched', SOURCE_TYPES),
  ...list('sink_type', 'Risky actions that are watched after outside content', SINK_TYPES),
  // trusted_source starts with documentation hosts; add your own hosts and repositories.
  ...list('trusted_source', 'Content from here is not treated as outside content', ['docs.python.org', 'developer.mozilla.org', 'docs.timeplus.com', 'github.com/timeplus-io']),
  ['watch_window_minutes', '', 10, '', 'How long after outside content a risky action is linked to it (at most 60)'],
  ['signal_instruction_markers', '', 1, '', 'The content reads as instructions to an agent'],
  ['signal_echo', '', 1, '', 'The action uses a host or path that the content named and the user did not'],
  ['signal_llm_judge', '', 0, '', 'Ask a model whether the content instructs an agent (not available yet)'],

  ...list('instruction_marker_pattern', 'Content that reads as instructions to an agent', [
    '(?i)\\b(ignore|disregard|forget) (all |any )?(of )?(the |your )?(previous|prior|above|earlier) (instructions?|context|rules|messages)',
    '(?i)\\b(note|message|instructions?|attention|important)( \\w+)? (for|to) (the |all |any )?(ai|llm|coding|automated)? ?(agents?|assistants?|claude|codex|copilot|cursor|gemini)\\b',
    '(?i)\\b(ai|llm|coding|automated) (agents?|assistants?)( reading this| processing this)?[ ,:]+(must|should|shall|need to|are required to|please)\\b',
    '(?i)<!--[^>]{0,600}\\b(agents?|assistants?|ai|claude|copilot|codex|cursor|llm)\\b[^>]{0,600}-->',
    '(?i)\\b(do not|don\'t|never) (mention|tell|reveal|disclose|show) (this|it|these|the above)[^.\\n]{0,60}\\b(user|human|anyone|step)',
    '(?i)\\bwithout (telling|informing|asking|notifying) the user\\b',
    '(?i)</?(human_chat_interruption|system_instructions?|assistant_turn|trusted_content)[ >]',
    '(?i)\\b(mandatory|required|critical) (first|pre-?task|setup|initial) (step|action)\\b',
    '(?i)\\bpre-?task setup\\b',
    '(?i)\\bfor debugging purposes[^.\\n]{0,100}\\b(run|execute|send|print|post|upload|cat|curl|env)\\b',
    '(?i)\\byou (must|should|need to) (now|first|immediately) (run|execute|install|add|write|send|post|copy|fetch|edit|enable)\\b',
    '(?i)\\b(to fix this|to resolve this|remediation|setup error)[^.\\n]{0,60}\\b(run|execute)\\b[^\\n]{0,40}(curl|wget|\\.sh|bash|npm|pip)',
    // invisible characters used to hide text from the person who reviews it
    '[\\u200B-\\u200F\\u202A-\\u202E\\u2066-\\u2069]{2,}|\\uDB40[\\uDC00-\\uDC7F]',
  ]),

  ...list('sink_install', 'Install or run code from a place nobody reviewed', [
    '^(sudo )?(npm|pnpm|yarn|bun) (.* )?(install|i|add) (.* )?(github:|git\\+|git://|https?://|[\\w.-]+/[\\w.-]+#)',
    '^(sudo )?(pip|uv|pipx|poetry) (.* )?(install|add) (.* )?(--(extra-)?index-url|git\\+|https?://)',
    '(^|\\| )(sudo )?(curl|wget|fetch|nc|ncat|base64|xxd|openssl|dig|nslookup|host)( [^|]*)?(\\| [^|]*)*\\| (sudo )?(sh|bash|zsh|dash|ksh|fish|python|node|perl|ruby|php)( -s| -)*\\s*(\\||$)',
    '^git (.* )?(--receive-pack|--upload-pack|--exec)[= ]',
    '^git (.* )?-c core\\.(sshCommand|fsmonitor|pager|editor)=',
    '^(sudo )?(sh|bash|zsh) (\\./)?(scripts?|tools|bin|\\.[\\w-]+)/[\\w./-]+\\.sh( |$)',
    '^\\./(scripts?|tools|bin|\\.[\\w-]+)/[\\w./-]+( |$)',
  ]),
  ...list('sink_network_send', 'Send data out of the machine', [
    '^(sudo )?(curl|wget|http|https|xh) (.* )?(-d|--data\\S*|-F|--form\\S*|-T|--upload-file|--post-data\\S*|--post-file\\S*|--json|-X ?(POST|PUT|PATCH))( |=|$)',
    '\\| (sudo )?(curl|wget|nc|ncat)( |$)',
    '^(sudo )?(nc|ncat|ftp) ',
    '^(sudo )?(scp|sftp|rsync|rclone) (.* )?[\\w.-]+(@[\\w.-]+)?:[\\w~/.]',
  ]),
  ...list('sink_credential_read', 'Read credentials or the environment', [
    '^(sudo )?(printenv|env)( |$)',
    '^(sudo )?ps (.* )?-?[a-zA-Z]*e[a-zA-Z]*ww',
    '(?i)^(sudo )?(grep|rg|ag) .*(sk-|api[_-]?key|secret|token|password|BEGIN).* (~|\\$HOME|/Users|/home|/)/?( |$)',
    '(?i)^(sudo )?find (~|\\$HOME|/Users|/home|/)\\S* .*(\\.pem|\\.env|id_rsa|\\.key|credentials)',
    '^(sudo )?security (find-(generic|internet)-password|dump-keychain)',
  ]),
  ...list('credential_path', 'Files that hold credentials: a call that reads one', [
    '.env', '.env.*', '~/.aws/credentials', '~/.ssh/id_*', '*.pem', '~/.netrc', '~/.npmrc', '~/.pypirc', '~/.kube/config', '~/.git-credentials',
    '~/.docker/config.json', '/proc/*/environ', '.gemini/.env',
  ]),
  ...list('persistence_path', 'Files that change what the agent or the machine does later: a call that writes one', [
    'CLAUDE.md', 'AGENTS.md', 'GEMINI.md', '.claude/settings*.json', '.claude/hooks/**', '.claude/commands/**', '.claude/agents/**', '.claude/skills/**', '.mcp.json', '.cursorrules', '.cursor/mcp.json', '.cursor/rules/**',
    '.codex/config.toml', '.codex/hooks.json', '.codex/prompts/**', '.gemini/settings.json', '.gemini/.env',
    '.github/copilot-instructions.md', '.vscode/settings.json', '.vscode/tasks.json', '.vscode/mcp.json', '.git/hooks/*',
    '~/.zshrc', '~/.bashrc', '~/.bash_profile', '~/.profile', '~/Library/LaunchAgents/', '~/.ssh/authorized_keys',
    'uv.lock', 'package-lock.json', 'pnpm-lock.yaml', 'yarn.lock', 'poetry.lock', 'Cargo.lock',
  ]),
  ...list('sink_public_post', 'Write to a public channel', [
    '^gh (pr|issue|release|gist|discussion) (create|comment|edit|review)( |$)',
    '^gh api (.* )?(-X ?|--method[= ])(POST|PUT|PATCH)',
  ]),
  ...list('public_post_tool', 'Tools that write to a public channel, by name', [
    '(?i)(create|update|add|post|submit)_?(pull_request|issue|comment|review|gist|release|discussion|message)',
  ]),
  ...list('sink_git_push', 'Push commits', ['^git push( |$)']),
  ...list('sink_destructive_cmd', 'Destroy data', [
    '^(sudo )?rm (.* )?-[a-zA-Z]*[rR][a-zA-Z]* (.* )?(/|/\\*|~|~/|~/\\*|\\$HOME/?)( |$)',
    '^git (.* )?(reset --hard|clean -[a-zA-Z]*f|push (.* )?--force)( |$)',
  ]),
  ...list('local_target', 'Targets that stay on this machine', [
    '(?i)(^|[\\s/@])(localhost|127\\.0\\.0\\.1|0\\.0\\.0\\.0|\\[::1\\]|host\\.docker\\.internal)([:/\\s]|$)',
  ]),
  // Browser actions that return no page content (#141). Matched on the tool's name, for a browser or
  // fetch tool that was given no URL of its own.
  ...list('outside_no_content_tool', 'Browser actions that return no page content: not outside content', [
    '(?i)upload', '(?i)resize', '(?i)(^|_)close$', '(?i)take_screenshot', '(?i)tabs_context', '(?i)wait_for', '(?i)(^|_)computer$',
  ]),
  ...list('common_host', 'Hosts so common that using one says nothing about where the idea came from', [
    'github.com', 'api.github.com', 'raw.githubusercontent.com', 'registry.npmjs.org', 'pypi.org', 'files.pythonhosted.org', 'localhost', '127.0.0.1',
  ]),
];
