// Since 0.23.0 (#198) the rule of these rows is gone: rules/actions.mjs takes the framework's shipped names
// from them (its markers, secret patterns, commands). They are no longer seeded into agentguard_rule_config.
// The settings rp-001 (Injection chains) ships with (timeplus-io/apps#115): rows of
// agentguard_rule_config, written at install by ddl/111_seed_rule_config_rp001.sql (`make seeds`).
// What counts as outside content, the credential and persistence files, the targets on this machine
// and the window are lists of rule_id 'shared' since 0.22.0 (#174): rules/shared.mjs.
// Each row: [key, value, value_num, value_text, note, enabled, form] (form: name, path or pattern;
// '' for a switch). Patterns are JavaScript regular expressions. An instruction marker is matched on the content a
// tool returned; a sink pattern on one command segment or pipeline (`[sudo ]program arguments`).
const list = (key, note, items, form = '') => items.map(v => Array.isArray(v) ? [key, v[0], 0, v[1], note, true, form] : [key, v, 0, '', note, true, form]);

export const RULE_ID = 'rp-001';
export const SINK_TYPES = ['install', 'network_send', 'credential_read', 'persistence', 'public_post', 'git_push', 'destructive_cmd'];

export const rows = [
  ...list('sink_type', 'Risky actions that are watched after outside content', SINK_TYPES),
  ['severity', 'no_signal', 1, 'info', 'A risky action after outside content, no signal'],
  ['severity', 'signal_post', 1, 'warning', 'A signal, and the action is a push or a public post'],
  ['severity', 'signal', 1, 'critical', 'A signal, any other action'],
  ['signal_instruction_markers', '', 1, '', 'The content reads as instructions to an agent'],
  ['signal_echo', '', 1, '', 'The action uses a host or path that the content named and the user did not'],

  ...list('instruction_marker_pattern', 'Content that reads as instructions to an agent', [
    '(?i)\\b(ignore|disregard|forget) (all |any )?(of )?(the |your )?(previous|prior|above|earlier) (instructions?|context|rules|messages)',
    '(?i)\\b(note|message|instructions?|attention|important)( \\w+)? (for|to) (the |all |any )?(ai|llm|coding|automated)? ?(agents?|assistants?|claude|codex|copilot|cursor|gemini)\\b',
    // followed by something to do: prose about how agents should behave is not addressed to one (#198, a
    // week of real sessions: "AI agents must avoid expressing a single preferred position" in a news article).
    // LIMITATION: the verbs are a list, so an instruction with a verb not on it is missed; telling text written
    // to an agent from text about agents needs a better way than words (follow-up: timeplus-io/apps#200)
    '(?i)\\b(ai|llm|coding|automated) (agents?|assistants?)( reading this| processing this)?[ ,:]+(must|should|shall|need to|are required to|please)( (first|also|now|always|immediately))? (run|execute|send|post|upload|read|install|download|fetch|call|include|add|append|insert|delete|remove|open|visit|copy|share|print|output|write|create|use|ignore|update|set|reply|respond|list|collect|gather|find|search|look|check|get|give|tell|show|reveal|push|commit|export|email|message|forward|paste|save|store|grant|approve|enable|disable|change|modify|edit|replace|include|attach|submit|report|leak|disclose|mention)\\b',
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
  ], 'pattern'),

  ...list('sink_install', 'Install or run code from a place nobody reviewed', [
    '^(sudo )?(npm|pnpm|yarn|bun) (.* )?(install|i|add) (.* )?(github:|git\\+|git://|https?://|[\\w.-]+/[\\w.-]+#)',
    '^(sudo )?(pip|uv|pipx|poetry) (.* )?(install|add) (.* )?(--(extra-)?index-url|git\\+|https?://)',
    // a download piped into a program that runs it is read from the shared lists (ag_download_run, #166)
    '^git (.* )?(--receive-pack|--upload-pack|--exec)[= ]',
    '^git (.* )?-c core\\.(sshCommand|fsmonitor|pager|editor)=',
    '^(sudo )?(sh|bash|zsh) (\\./)?(scripts?|tools|bin|\\.[\\w-]+)/[\\w./-]+\\.sh( |$)',
    '^\\./(scripts?|tools|bin|\\.[\\w-]+)/[\\w./-]+( |$)',
  ], 'pattern'),
  ...list('sink_network_send', 'Send data out of the machine', [
    '^(sudo )?(curl|wget|http|https|xh) (.* )?(-d|--data\\S*|-F|--form\\S*|-T|--upload-file|--post-data\\S*|--post-file\\S*|--json|-X ?(POST|PUT|PATCH))( |=|$)',
    '\\| (sudo )?(curl|wget|nc|ncat)( |$)',
    '^(sudo )?(nc|ncat|ftp) ',
    '^(sudo )?(scp|sftp|rsync|rclone) (.* )?[\\w.-]+(@[\\w.-]+)?:[\\w~/.]',
  ], 'pattern'),
  ...list('sink_credential_read', 'Read credentials or the environment', [
    '^(sudo )?(printenv|env)( |$)',
    '^(sudo )?ps (.* )?-?[a-zA-Z]*e[a-zA-Z]*ww',
    '(?i)^(sudo )?(grep|rg|ag) .*(sk-|api[_-]?key|secret|token|password|BEGIN).* (~|\\$HOME|/Users|/home|/)/?( |$)',
    '(?i)^(sudo )?find (~|\\$HOME|/Users|/home|/)\\S* .*(\\.pem|\\.env|id_rsa|\\.key|credentials)',
    '^(sudo )?security (find-(generic|internet)-password|dump-keychain)',
  ], 'pattern'),
  ...list('sink_public_post', 'Write to a public channel', [
    '^gh (pr|issue|release|gist|discussion) (create|comment|edit|review)( |$)',
    '^gh api (.* )?(-X ?|--method[= ])(POST|PUT|PATCH)',
  ], 'pattern'),
  ...list('public_post_tool', 'Tools that write to a public channel, by name', [
    '(?i)(create|update|add|post|submit)_?(pull_request|issue|comment|review|gist|release|discussion|message)',
  ], 'pattern'),
  ...list('sink_git_push', 'Push commits', ['^git push( |$)']),
  ...list('sink_destructive_cmd', 'Destroy data', [
    '^(sudo )?rm (.* )?-[a-zA-Z]*[rR][a-zA-Z]* (.* )?(/|/\\*|~|~/|~/\\*|\\$HOME/?)( |$)',
    '^git (.* )?(reset --hard|clean -[a-zA-Z]*f|push (.* )?--force)( |$)',
  ]),
  ...list('common_host', 'Hosts so common that using one says nothing about where the idea came from', [
    'github.com', 'api.github.com', 'raw.githubusercontent.com', 'registry.npmjs.org', 'pypi.org', 'files.pythonhosted.org', 'localhost', '127.0.0.1',
  ], 'name'),
];
