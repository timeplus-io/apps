// A data source of rules/actions.mjs (#198): the rule framework takes its shipped names from these rows
// (markers, secret patterns, commands). They are stored nowhere as written here.
// The settings rp-004 (Supply chain) ships with (timeplus-io/apps#119), once rows of
// a settings stream of its own (removed, #212).
// Each row: [key, value, value_num, value_text, note, enabled, form].
const list = (key, note, items, form = '') => items.map(v => [key, v, 0, '', note, true, form]);
const popular = (eco, names) => names.split(' ').map(n => ['popular_package', `${eco}:${n}`, 0, '', 'Well-known names: a name one or two edits away from one of these is a lookalike', true, 'name']);

export const RULE_ID = 'rp-004';
export const REASONS = ['denied', 'malicious', 'lookalike', 'script', 'after_outside_content', 'custom_index', 'git_or_url', 'global_or_sudo', 'run_without_asking', 'mcp_or_plugin', 'lockfile_url'];
export const CRITICAL = ['denied', 'malicious', 'lookalike', 'script', 'after_outside_content'];
// The reasons switched by a row of their own. Three are switched by the rows they always had:
// malicious and lookalike by reputation_check, after_outside_content by escalate_after_outside_content.
export const SWITCHED = REASONS.filter(r => !['malicious', 'lookalike', 'after_outside_content'].includes(r));

export const rows = [
  ...list('trusted_registry', 'Registries and package scopes that need no warning', ['registry.npmjs.org', 'pypi.org', 'files.pythonhosted.org', '@timeplus/*'], 'name'),
  // allow_package and deny_package start empty: entries are 'ecosystem:name', for example 'npm:left-pad'.
  ...list('reputation_check', 'Reputation checks that are on', ['malicious', 'typosquat']),
  ['escalate_after_outside_content', '', 1, '', 'An install that outside content named and the user did not is critical (uses the content rp-001 records)'],
  // each reason on or off (value_text), and how serious it is (#167)
  ...SWITCHED.map(r => ['reason', r, 1, 'on', 'A reason that is off raises nothing']),
  ...REASONS.map(r => ['severity', r, 1, CRITICAL.includes(r) ? 'critical' : 'warning', 'How serious a finding for this reason is']),
  ...list('machine_wide_ecosystem', 'Ecosystems where installing for the whole machine is normal', ['brew', 'apt'], 'name'),
  ...popular('npm', 'react react-dom lodash express axios chalk commander typescript webpack eslint prettier vitest jest moment debug request dotenv uuid yargs inquirer puppeteer playwright nodemon mongoose socket.io tailwindcss next vue angular svelte rollup esbuild electron cross-env rimraf'),
  ...popular('pypi', 'requests numpy pandas colorama urllib3 setuptools django flask boto3 pyyaml cryptography pytest scipy pillow beautifulsoup4 matplotlib tensorflow pytorch torch fastapi pydantic sqlalchemy selenium jinja2 httpx uvicorn celery redis psycopg2 python-dotenv openai anthropic langchain transformers'),
  ...popular('cargo', 'serde tokio clap anyhow reqwest regex ripgrep'),
];
