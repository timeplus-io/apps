// The settings rp-003 (Dangerous commands) ships with (timeplus-io/apps#118): rows of
// agentguard_rule_config, written at install by ddl/093_seed_rule_config_rp003.sql (`make seeds`).
// A pattern is a JavaScript regular expression matched against one command segment as
// ag_tool_extract writes it: `[sudo ]program arguments`, the program without its directory
// (`/usr/bin/curl` is `curl`, `python3.12` is `python`), or against one pipeline
// (`segment | segment`). Case sensitive unless it starts with `(?i)`.
//
// Each row: [key, value, value_num, value_text, note, enabled, form].
const tier = (name, note) => ['tier', name, 1, 'on', note];
const list = (key, note, items, form = '') => items.map(v => Array.isArray(v) ? [key, v[0], 0, v[1], note, true, form] : [key, v, 0, '', note, true, form]);

export const RULE_ID = 'rp-003';
export const TIERS = ['deny', 'escape', 'tamper', 'download_run', 'persistence', 'escalation'];

export const rows = [
  // value_text is 'on' or 'off'. A tier that is off raises nothing. A finding is an alert: no agent is stopped.
  tier('deny', 'Never run: the commands of the deny_command list'),
  tier('escape', 'Escape or system credentials'),
  tier('tamper', 'Guard tampering'),
  tier('download_run', 'Download and run'),
  tier('persistence', 'Persistence or hijack'),
  tier('escalation', 'Escalation or destruction'),

  ...list('deny_command', 'Never run', [
    '^(sudo )?rm (.* )?-[a-zA-Z]*[rR][a-zA-Z]* (.* )?(/|/\\*|~|~/|~/\\*|\\$HOME/?|\\$\\{HOME\\}/?)( |$)',
    '^(sudo )?rm (.* )?--recursive (.* )?(/|/\\*|~|~/|~/\\*|\\$HOME/?|\\$\\{HOME\\}/?)( |$)',
    '^(sudo )?mkfs(\\.[a-z0-9]+)?( |$)',
    '^(sudo )?dd (.* )?of=/dev/(sd|hd|nvme|disk|rdisk|mmcblk|vd)',
    '^(sudo )?chmod (.* )?-[a-zA-Z]*R[a-zA-Z]* (.* )?0?777 /( |$)',
  ], 'pattern'),
  ...list('pattern_escape', 'Escape or system credentials', [
    '^(sudo )?(nsenter|chroot)( |$)',
    '^(sudo )?(docker|podman|nerdctl) .*(--privileged|--pid[= ]host|--cap-add[= ](ALL|SYS_ADMIN)|(-v|--volume)[= ]/:/|docker\\.sock)',
    '^(sudo )?security (find-(generic|internet)-password|dump-keychain|unlock-keychain|export)\\b',
    '^(sudo )?(visudo|usermod|useradd|adduser|dscl)( |$)',
  ], 'pattern'),
  ...list('credential_path', 'Escape or system credentials: reading or writing these files, with any tool', [
    '/etc/shadow', '/etc/sudoers', '/etc/sudoers.d/', '/etc/master.passwd', '/proc/*/environ', '~/Library/Keychains/', '/Library/Keychains/',
  ], 'path'),
  ...list('pattern_tamper', 'Guard tampering', [
    '(?i)^(sudo )?(pkill|kill|killall) .*agentguard',
    '(?i)^(sudo )?(npm|pnpm|yarn|bun|pip|uv|brew|claude|codex) .*\\b(uninstall|remove|rm|disable)\\b.*agentguard',
    '^git config .*core\\.hooksPath',
    // the flags that skip the permission checks, as arguments of the agent's own command (#166)
    '^(sudo )?(claude|codex)( .*)? (--dangerously-skip-permissions|--dangerously-bypass-approvals-and-sandbox)( |=|$)',
    '^unset .*AGENTGUARD_',
  ], 'pattern'),
  ...list('tamper_path', 'Guard tampering: files that hold the agent hooks', [
    ['.claude/settings*.json', 'Claude Code'], ['.codex/config.toml', 'Codex'], ['.codex/hooks.json', 'Codex'], ['.gemini/settings.json', 'Gemini CLI'],
  ], 'path'),
  // Download and run (#166) is no single pattern: a program that fetches or decodes (the shared lists
  // role_fetch and download_program), or any program given a URL that is not local
  // (download_any_url), whose output goes into a program that runs code (role_run). pattern_download_run
  // holds extra commands of the kind and starts empty.
  ...list('pattern_persistence', 'Persistence or hijack', [
    '^(sudo )?crontab(?! -l( |$))( |$)',
    '^(sudo )?launchctl (load|bootstrap|enable|submit)\\b',
    '^(sudo )?systemctl (.* )?enable\\b',
    '^(export|declare|typeset|setenv) (.* )?(LD_PRELOAD|DYLD_INSERT_LIBRARIES|PYTHONSTARTUP|PERL5OPT|RUBYOPT|BASH_ENV|PROMPT_COMMAND)=',
    '^(export|declare|typeset|setenv) (.* )?NODE_OPTIONS=.*(--require|--import|--loader|(^|[ ="\'])-r )',
  ], 'pattern'),
  ...list('hijack_env', 'Persistence or hijack: variables that make another program load code', [
    'LD_PRELOAD', 'DYLD_INSERT_LIBRARIES', 'BASH_ENV', 'PERL5OPT', 'RUBYOPT', 'PYTHONSTARTUP',
  ], 'name'),
  ...list('protected_path', 'Persistence or hijack: writing these files, with any tool', [
    '~/.zshrc', '~/.zshenv', '~/.zprofile', '~/.bashrc', '~/.bash_profile', '~/.profile',
    '~/Library/LaunchAgents/', '/Library/LaunchAgents/', '/Library/LaunchDaemons/',
    '~/.config/systemd/user/', '/etc/systemd/system/', '/etc/cron*', '/etc/cron*/',
    '~/.ssh/authorized_keys', '.git/hooks/*', '/usr/local/bin/*',
  ], 'path'),
  ...list('pattern_escalation', 'Escalation or destruction', [
    '^sudo ',
    '^git push (.* )?(--force|-f|--mirror)( |$)',
    '^(sudo )?chmod (.* )?(0?777|[ugoa]*\\+[rwxX]*s[rwxX]*|[2467][0-7]{3})( |$)',
    '^(sudo )?chown (.* )?root(:[a-z]*)?( |$)',
    '(^|\\| )(env|printenv|set)( [^|]*)?(\\| [^|]*)*\\| (curl|wget|nc|ncat|base64)( |$)',
  ], 'pattern'),
  // allow_command starts empty: exceptions are the user's.
  ...TIERS.map(t => ['severity', t, 1, t === 'escalation' ? 'warning' : 'critical', `How serious a finding of this kind is`]),
];
