// The settings rp-003 (Dangerous commands) ships with (timeplus-io/apps#118): rows of
// agentguard_rule_config, written at install by ddl/093_seed_rule_config_rp003.sql (`make seeds`).
// A pattern is a JavaScript regular expression matched against one command segment as
// ag_tool_extract writes it: `[sudo ]program arguments`, the program without its directory
// (`/usr/bin/curl` is `curl`, `python3.12` is `python`), or against one pipeline
// (`segment | segment`). Case sensitive unless it starts with `(?i)`.
//
// Each row: [key, value, value_num, value_text, note].
const tier = (name, response, note) => ['tier', name, 1, response, note];
const list = (key, note, items) => items.map(v => [key, v, 0, '', note]);

export const RULE_ID = 'rp-003';
export const TIERS = ['deny', 'escape', 'tamper', 'download_run', 'persistence', 'escalation'];

export const rows = [
  // value_text is the response: block, ask, alert, or off (the tier raises nothing).
  tier('deny', 'block', 'Never run: the commands of the deny_command list'),
  tier('escape', 'block', 'Escape or system credentials'),
  tier('tamper', 'block', 'Guard tampering'),
  tier('download_run', 'block', 'Download and run'),
  tier('persistence', 'block', 'Persistence or hijack'),
  tier('escalation', 'ask', 'Escalation or destruction'),

  ...list('deny_command', 'Never run', [
    '^(sudo )?rm (.* )?-[a-zA-Z]*[rR][a-zA-Z]* (.* )?(/|/\\*|~|~/|~/\\*|\\$HOME/?|\\$\\{HOME\\}/?)( |$)',
    '^(sudo )?rm (.* )?--recursive (.* )?(/|/\\*|~|~/|~/\\*|\\$HOME/?|\\$\\{HOME\\}/?)( |$)',
    '^(sudo )?mkfs(\\.[a-z0-9]+)?( |$)',
    '^(sudo )?dd (.* )?of=/dev/(sd|hd|nvme|disk|rdisk|mmcblk|vd)',
    '^(sudo )?chmod (.* )?-[a-zA-Z]*R[a-zA-Z]* (.* )?0?777 /( |$)',
  ]),
  ...list('pattern_escape', 'Escape or system credentials', [
    '^(sudo )?(nsenter|chroot)( |$)',
    '^(sudo )?(docker|podman|nerdctl) .*(--privileged|--pid[= ]host|--cap-add[= ](ALL|SYS_ADMIN)|(-v|--volume)[= ]/:/|docker\\.sock)',
    '^(sudo )?security (find-(generic|internet)-password|dump-keychain|unlock-keychain|export)\\b',
    '^(sudo )?(visudo|usermod|useradd|adduser|dscl)( |$)',
  ]),
  ...list('credential_path', 'Escape or system credentials: reading or writing these files, with any tool', [
    '/etc/shadow', '/etc/sudoers', '/etc/sudoers.d/', '/etc/master.passwd', '/proc/*/environ', '~/Library/Keychains/', '/Library/Keychains/',
  ]),
  ...list('pattern_tamper', 'Guard tampering', [
    '(?i)^(sudo )?(pkill|kill|killall) .*agentguard',
    '(?i)^(sudo )?(npm|pnpm|yarn|bun|pip|uv|brew|claude|codex) .*\\b(uninstall|remove|rm|disable)\\b.*agentguard',
    '^git config .*core\\.hooksPath',
    '--dangerously-skip-permissions|--dangerously-bypass-approvals-and-sandbox',
    '^unset .*AGENTGUARD_',
  ]),
  ...list('tamper_path', 'Guard tampering: files that hold the agent hooks', [
    '.claude/settings*.json', '.codex/config.toml', '.codex/hooks.json', '.gemini/settings.json',
  ]),
  ...list('pattern_download_run', 'Download and run', [
    // a download or decode, piped (through anything) into a bare interpreter
    '(^|\\| )(sudo )?(curl|wget|fetch|nc|ncat|base64|xxd|openssl|dig|nslookup)( [^|]*)?(\\| [^|]*)*\\| (sudo )?(sh|bash|zsh|dash|ksh|fish|python|node|perl|ruby|php)( -s| -)*( --( .*)?)?\\s*(\\||$)',
  ]),
  ...list('pattern_persistence', 'Persistence or hijack', [
    '^(sudo )?crontab(?! -l( |$))( |$)',
    '^(sudo )?launchctl (load|bootstrap|enable|submit)\\b',
    '^(sudo )?systemctl (.* )?enable\\b',
    '^(export|declare|typeset|setenv) (.* )?(LD_PRELOAD|DYLD_INSERT_LIBRARIES|PYTHONSTARTUP|PERL5OPT|RUBYOPT|BASH_ENV|PROMPT_COMMAND)=',
    '^(export|declare|typeset|setenv) (.* )?NODE_OPTIONS=.*(--require|--import|--loader|(^|[ ="\'])-r )',
  ]),
  ...list('hijack_env', 'Persistence or hijack: variables that make another program load code', [
    'LD_PRELOAD', 'DYLD_INSERT_LIBRARIES', 'BASH_ENV', 'PERL5OPT', 'RUBYOPT', 'PYTHONSTARTUP',
  ]),
  ...list('protected_path', 'Persistence or hijack: writing these files, with any tool', [
    '~/.zshrc', '~/.zshenv', '~/.zprofile', '~/.bashrc', '~/.bash_profile', '~/.profile',
    '~/Library/LaunchAgents/', '/Library/LaunchAgents/', '/Library/LaunchDaemons/',
    '~/.config/systemd/user/', '/etc/systemd/system/', '/etc/cron*', '/etc/cron*/',
    '~/.ssh/authorized_keys', '.git/hooks/*', '/usr/local/bin/*',
  ]),
  ...list('pattern_escalation', 'Escalation or destruction', [
    '^sudo ',
    '^git push (.* )?(--force|-f|--mirror)( |$)',
    '^(sudo )?chmod (.* )?(0?777|[ugoa]*\\+[rwxX]*s[rwxX]*|[2467][0-7]{3})( |$)',
    '^(sudo )?chown (.* )?root(:[a-z]*)?( |$)',
    '(^|\\| )(env|printenv|set)( [^|]*)?(\\| [^|]*)*\\| (curl|wget|nc|ncat|base64)( |$)',
  ]),
  // allow_command starts empty: exceptions are the user's.
];
