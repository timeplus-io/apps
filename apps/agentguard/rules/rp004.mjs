// The settings rp-004 (Supply chain) ships with (timeplus-io/apps#119): rows of
// agentguard_rule_config, written at install by ddl/118_seed_rule_config_rp004.sql (`make seeds`).
// Each row: [key, value, value_num, value_text, note].
const list = (key, note, items) => items.map(v => [key, v, 0, '', note]);
const popular = (eco, names) => names.split(' ').map(n => ['popular_package', `${eco}:${n}`, 0, '', 'Well-known names: a name one or two edits away from one of these is a lookalike']);

export const RULE_ID = 'rp-004';
export const REASONS = ['denied', 'malicious', 'lookalike', 'script', 'after_outside_content', 'custom_index', 'git_or_url', 'global_or_sudo', 'run_without_asking', 'mcp_or_plugin', 'lockfile_url'];

export const rows = [
  ...list('trusted_registry', 'Registries and package scopes that need no warning', ['registry.npmjs.org', 'pypi.org', 'files.pythonhosted.org', '@timeplus/*']),
  // allow_package and deny_package start empty: entries are 'ecosystem:name', for example 'npm:left-pad'.
  ...list('reputation_check', 'Reputation checks that are on', ['malicious', 'typosquat']),
  ['escalate_after_outside_content', '', 1, '', 'An install that outside content named and the user did not is critical (uses the content rp-001 records)'],
  ['watch_window_minutes', '', 10, '', 'How long after outside content an install is linked to it (at most 60)'],
  ['install_method_response', 'registry', 1, 'record', 'A named package from the default registry: kept in the inventory only'],
  ['install_method_response', 'git_url', 1, 'warn', 'From a git repository, a URL or another index'],
  ['install_method_response', 'global_or_sudo', 1, 'warn', 'Installed for the whole machine'],
  ['install_method_response', 'curl_pipe_sh', 1, 'block', 'A downloaded script run at once'],
  ...popular('npm', 'react react-dom lodash express axios chalk commander typescript webpack eslint prettier vitest jest moment debug request dotenv uuid yargs inquirer puppeteer playwright nodemon mongoose socket.io tailwindcss next vue angular svelte rollup esbuild electron cross-env rimraf'),
  ...popular('pypi', 'requests numpy pandas colorama urllib3 setuptools django flask boto3 pyyaml cryptography pytest scipy pillow beautifulsoup4 matplotlib tensorflow pytorch torch fastapi pydantic sqlalchemy selenium jinja2 httpx uvicorn celery redis psycopg2 python-dotenv openai anthropic langchain transformers'),
  ...popular('cargo', 'serde tokio clap anyhow reqwest regex ripgrep'),
];
