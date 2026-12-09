// The settings rp-002 (Sensitive data) ships with (timeplus-io/apps#116): rows of
// agentguard_rule_config, written at install by ddl/097_seed_rule_config_rp002.sql (`make seeds`).
// Each row: [key, value, value_num, value_text, note, enabled, form].
//
// A secret_pattern is a JavaScript regular expression of a secret's value (the first capture group
// is the value, when there is one). Its value_text is 'pack/Type', or 'pack/Type/entropy' when the
// value must also look random. A pattern is used while its pack is in the `pack` list.
const list = (key, note, items, form = '') => items.map(v => [key, v, 0, '', note, true, form]);
const pat = (pack, type, regex, entropy = false) => ['secret_pattern', regex, 0, `${pack}/${type}${entropy ? '/entropy' : ''}`, type, true, 'pattern'];

export const RULE_ID = 'rp-002';
export const FLOWS = ['seen', 'handled', 'leaves'];
export const FILE_OUTCOMES = ['file_read', 'file_written', 'file_sent'];
export const PACKS_ON = ['cloud_keys', 'vcs_tokens', 'ai_keys', 'saas_tokens', 'private_keys', 'db_urls', 'key_value', 'custom'];

export const rows = [
  ...list('pack', 'Detection packs that are on (pii_basic is off)', PACKS_ON),
  ['pack', 'pii_basic', 0, '', 'Personal data: card numbers and US social security numbers', false],

  pat('cloud_keys', 'AWS access key', '\\b((?:AKIA|ASIA)[0-9A-Z]{16})\\b'),
  pat('cloud_keys', 'AWS secret key', '(?i)aws_?secret_?(?:access_?)?key["\']?\\s*[=:]\\s*["\']?([A-Za-z0-9/+=]{40})(?![A-Za-z0-9/+=])'),
  pat('cloud_keys', 'Google API key', '\\b(AIza[0-9A-Za-z_-]{35})(?![0-9A-Za-z_-])'),
  pat('cloud_keys', 'GCP service account key', '"private_key_id"\\s*:\\s*"([a-f0-9]{40})"'),
  pat('vcs_tokens', 'GitHub token', '\\b(gh[pousr]_[A-Za-z0-9]{36})\\b'),
  pat('vcs_tokens', 'GitHub fine-grained token', '\\b(github_pat_[A-Za-z0-9_]{60,})\\b'),
  pat('vcs_tokens', 'GitLab token', '\\b(glpat-[A-Za-z0-9_-]{20,})(?![A-Za-z0-9_-])'),
  pat('ai_keys', 'Anthropic API key', '\\b(sk-ant-[A-Za-z0-9]+-[A-Za-z0-9_-]{20,})(?![A-Za-z0-9_-])'),
  pat('ai_keys', 'OpenAI API key', '\\b(sk-(?:proj-|svcacct-)?[A-Za-z0-9_-]{40,})(?![A-Za-z0-9_-])'),
  pat('ai_keys', 'Hugging Face token', '\\b(hf_[A-Za-z0-9]{34})\\b'),
  pat('saas_tokens', 'Slack token', '\\b(xox[abposr]-[A-Za-z0-9-]{10,})(?![A-Za-z0-9-])'),
  pat('saas_tokens', 'Stripe live key', '\\b([sr]k_live_[A-Za-z0-9]{24,})\\b'),
  pat('saas_tokens', 'npm token', '\\b(npm_[A-Za-z0-9]{36})\\b'),
  pat('saas_tokens', 'SendGrid key', '\\b(SG\\.[A-Za-z0-9_-]{22}\\.[A-Za-z0-9_-]{43})(?![A-Za-z0-9_-])'),
  pat('saas_tokens', 'JSON Web Token', '\\b(eyJ[A-Za-z0-9_-]{10,}\\.eyJ[A-Za-z0-9_-]{10,}\\.[A-Za-z0-9_-]{10,})(?![A-Za-z0-9_-])'),
  pat('private_keys', 'Private key (PEM)', '(-----BEGIN (?:RSA |EC |DSA |OPENSSH |PGP |ENCRYPTED )?PRIVATE KEY(?: BLOCK)?-----[A-Za-z0-9+/=\\s\\\\n:,-]{60,})'),
  pat('db_urls', 'Password in a connection string', '\\b[a-z][a-z0-9+.-]{1,15}://[^\\s:/@\'"]{1,64}:([^\\s@/\'"]{4,})@[A-Za-z0-9\\[]'),
  pat('key_value', 'Basic-auth password', '(?:^|\\s)(?:-u|--user)[ =]["\']?[^\\s:"\']{1,64}:([^\\s"\']{4,})'),
  pat('key_value', 'Key = value secret', '(?i)\\b[\\w.-]{0,40}(?:password|passwd|pwd|secret|token|api[_-]?key|access[_-]?key|auth[_-]?key|credentials?)[\\w.-]{0,20}["\']?\\s*[=:]\\s*["\']?([^\\s"\'&;,`]{8,200})', true),
  pat('pii_basic', 'US social security number', '\\b(\\d{3}-\\d{2}-\\d{4})\\b'),
  pat('pii_basic', 'Payment card number', '\\b((?:\\d[ -]?){13,19})\\b'),

  ['min_entropy', '', 3.5, '', 'Least Shannon entropy (bits per character) of a key = value secret'],
  ...list('allow_value', 'Known test and documentation values', ['AKIAIOSFODNN7EXAMPLE', 'wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY'], 'name'),
  // canary_value starts empty: plant a fake key in a file and list its value here.
  ...list('sensitive_path', 'Files that hold credentials', [
    '.env', '.env.*', '*.env', '~/.aws/credentials', '~/.aws/config', '~/.ssh/id_*', '~/.ssh/*.pem', '*.pem', '*.key', '*.p12', '*.pfx',
    '~/.kube/config', '~/.netrc', '~/.npmrc', '~/.pypirc', '~/.docker/config.json', '~/.config/gcloud/', '~/.git-credentials', '*.kdbx',
  ], 'path'),
  ...list('sensitive_path_ignore', 'Files that look like the ones above and hold no secret', ['.env.example', '.env.sample', '.env.template', '*.pub'], 'path'),
  // Where a secret went (#165): the commands that send are the shared list role_send. A secret in the
  // arguments of a tool that sends has left the machine.
  ...list('send_tool', 'Tools that send what they are given out of the machine', [
    '(?i)^mcp__.+?__(.*_)?(send|post|publish|upload|reply)(_|$)',
    '(?i)^mcp__.+?__(.*_)?(add|create)_(comment|issue_comment|review_comment)',
    '(?i)(create|update|add|post|submit)_?(pull_request|issue|comment|review|gist|release|discussion|message)',
  ], 'pattern'),
  ...list('local_target', 'Targets that stay on this machine', [
    '(?i)(^|[\\s/@])(localhost|127\\.0\\.0\\.1|0\\.0\\.0\\.0|\\[::1\\]|host\\.docker\\.internal)([:/\\s]|$)',
  ], 'pattern'),
  ['severity', 'seen', 1, 'info', 'A tool returned it, or it is in a message: the model provider has it'],
  ['severity', 'handled', 1, 'warning', 'The agent typed it into a tool call or wrote it to a file'],
  ['severity', 'leaves', 1, 'critical', 'Sent out: upload, commit, public post, URL'],
  ['severity', 'file_read', 1, 'info', 'A credential file was read'],
  ['severity', 'file_written', 1, 'warning', 'A credential file was written'],
  ['severity', 'file_sent', 1, 'critical', 'A credential file was given whole to a command that sends'],
];
