// The settings of the rule framework (timeplus-io/apps#217) as the Settings pages show them. Pure: rows in, a
// model out. What a viewer changed and did not save is draft.js, the pattern language is language.js.
// Five settings streams, each a mutable stream:
//   agentguard_vocab            (kind, name, part, op, value, needs)   the definitions of actions and facts (step 1). Rows of
//                                kind label hold the name and meaning of an action of this workspace; only the pages read them
//   agentguard_pattern_source   (kind, name)                           a pattern or a DEFINE, as its sentence (step 2)
//   agentguard_pattern          (pattern, from_state, to_state, action) the rows a sentence compiles to
//   agentguard_rule             (rule_id)                              a rule's name and description (step 3)
//   agentguard_rule_pattern     (rule_id, pattern)                     the severity of each pattern in a rule
import { ident } from '../queries.js';
import { oneLine, noComments } from './language.js';
export * from './language.js';

export const SEVERITIES = ['critical', 'warning', 'info', 'off'];
// The actions AgentGuard ships, their names on the pages and what they mean: rules/actions.mjs ACTIONS (a unit test
// compares them). The streams hold no label; an action a user defines is shown by its name.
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
  ['result', 'Result', 'Neutral: what a call returned, a denial or a failure, tied to its call by call_id'],
  ['message', 'Message', 'Neutral: a prompt or a model reply'],
];
// How a call is read (rows of kind call, list call): one list per part, [part, title, what it holds]
export const CALL_LISTS = [
  ['arg_command', 'Command', 'Arguments that hold a command line'], ['arg_code', 'Code', 'Arguments that hold code for an interpreter'],
  ['arg_url', 'URL', 'Arguments that hold a URL to read or call'], ['arg_path', 'File', 'Arguments that hold a file or directory'],
  ['arg_cwd', 'Working directory', 'Arguments that hold the directory a command runs in'], ['arg_content', 'Content', 'Arguments that hold text to write or send'],
  ['mcp_name', 'MCP names', 'How the name of an MCP tool is written: a regular expression, group 1 the server, group 2 the tool'],
];
// The base actions: what a segment, a result or a message is when no other action fits
export const BASE = ['call', 'result', 'message'];
// The facts AgentGuard sets on these itself (mv_action, and ag_scan for a package); there is no row for them
export const SET_FACTS = { result: ['outcome', 'of'], message: ['kind'], install: ['kind', 'ecosystem', 'registry', 'lookalike', 'resembles', 'denied', 'malicious'] };

// What the views set beside the rows (rules/actions.mjs VIEW_FACTS, compared by a unit test), and the groups no row makes
export const VIEW_FACTS = ['kind', 'target', 'named_by_user', 'gives', 'uses', 'source', 'call_id', 'turn', 'outcome', 'recognised',
  'unknown', 'of', 'piped', 'ecosystem', 'registry', 'lookalike', 'resembles', 'denied', 'malicious'];
export const FIXED_GROUPS = ['call', 'any'];

// ---- how a definition is said ----
// What a row looks at (its part), by name
const LOOKS = { program: 'Program', script: 'Script file', tool: 'Tool name', mcp: 'MCP tool', line: 'Command', code: 'Inline code', reads: 'File read', writes: 'File written',
  env: 'Variable', host: 'Host', package: 'Package', package_source: 'Registry', secret: 'Secret', result: 'Result', text: 'Message', event: 'Event' };
export const looksAt = part => LOOKS[part] || (part.startsWith('arg:') ? `Argument ${part.slice(4)}` : part);
// The lists of Recognised by, in the order the page shows them: [part|op, title, what it is compared with]
const LISTS = [
  ['program|is', 'Programs', 'In a command'], ['script|matches', 'Scripts', 'Patterns on the file that is run'],
  ['tool|is', 'Tools', 'By name'], ['tool|has', 'Tool words', "In a tool's name"], ['tool|matches', 'Tool patterns', "On a tool's name"], ['mcp|any', 'MCP tools', 'Any of them'],
  ['line|command', 'Commands', 'By their first words'], ['line|starts', 'Commands', 'By how they start'], ['line|has', 'Command words', 'In a command'], ['line|matches', 'Patterns', 'On a command'],
  ['code|matches', 'Code patterns', 'On code given inline'], ['host|host', 'Hosts', 'By name or address'],
  ['reads|path', 'Files read', 'By path'], ['writes|path', 'Files written', 'By path'], ['env|is', 'Variables', 'Set in a command'],
  ['package|any', 'Packages', 'Any package a command installs'], ['event|is', 'Events', 'What was recorded'],
];
const listOf = r => LISTS.find(l => l[0] === `${r.part}|${r.op}`) || [`${r.part}|${r.op}`, r.part.startsWith('arg:') ? 'Arguments' : looksAt(r.part), r.part.startsWith('arg:') ? `${r.op}, on ${r.part.slice(4)}` : r.op];
/** A condition as the pages write it: `data=yes` is `data = yes`. */
export const cond = text => String(text).replace(/^([\w.]+)\s*(!?=)\s*/, '$1 $2 ');
// What a row sets on its action (its gives), as facts
function setsOf(r) {
  if (!r.gives) return [];
  const at = r.gives.indexOf('/'), a = at < 0 ? r.gives : r.gives.slice(0, at), b = at < 0 ? '' : r.gives.slice(at + 1);
  if (r.kind === 'secret') return [`secret_type = ${b.replace(/\/entropy$/, '') || a}`];
  if (r.kind === 'install') return r.name === 'install' ? [`ecosystem = ${a}`, ...(b ? [`kind = ${b}`] : [])] : [`${r.name} = ${r.gives}`];
  return r.gives === 'of' ? ['of'] : [`kind = ${r.gives}`];
}
const takes = r => r.gives === '' ? 'the text' : /^\$\d$/.test(r.gives) ? 'the captured piece' : r.gives;
const valueText = r => r.op === 'any' ? 'any' : r.value;
const by = (rows, key) => { const m = new Map(); for (const r of rows) (m.get(key(r)) || m.set(key(r), []).get(key(r))).push(r); return m; };
const alpha = (a, b) => a.localeCompare(b, 'en') || (a < b ? -1 : a > b ? 1 : 0);
const one = r => ({ text: valueText(r), rows: [r] });

// ---- what can be added: [id, what the list calls it, the row, what to type, what else is asked] ----
const own = (id, label, op, ask = '') => [id, label, { kind: 'action', part: id.split('|')[0], op }, ask];
export const ADD = [own('program|is', 'Program', 'is', 'A program: xurl'), own('line|command', 'Command', 'command', 'The first words of a command: gh gist create'), own('line|has', 'Command word', 'has', 'A word in a command'),
  own('line|matches', 'Command pattern', 'matches', 'A regular expression on a command'), own('script|matches', 'Script', 'matches', 'A regular expression on the file that is run'), own('code|matches', 'Code pattern', 'matches', 'A regular expression on code given inline'),
  own('tool|is', 'Tool', 'is', 'The name of a tool'), own('tool|has', 'Tool word', 'has', "A word in a tool's name"), own('tool|matches', 'Tool pattern', 'matches', "A regular expression on a tool's name"),
  ['arg|matches', 'Argument pattern', { kind: 'action', part: 'arg:', op: 'matches' }, 'A regular expression on the argument', ['arg', 'Argument, such as query']],
  own('reads|path', 'File read', 'path', 'A path: ~/.ssh/id_*'), own('writes|path', 'File written', 'path', 'A path: ~/.zshrc'), own('host|host', 'Host', 'host', 'A host: example.com'), own('env|is', 'Variable', 'is', 'A variable set in a command')];
// Run: what a program is, as the parser of a command needs it (`bash -c`, `python3 -c`)
export const RUN_KINDS = [['shell', 'a shell'], ['interpreter', 'an interpreter'], ['', 'neither']];
export const ADD_INSTALL = [['install', 'Install command', { kind: 'install', name: 'install', part: 'line', op: 'starts' }, 'How the command starts: pdm add', ['gives', 'Ecosystem, such as npm']],
  ['registry', 'Registry', { kind: 'install', name: 'registry', part: 'package_source', op: 'is', gives: 'trusted' }, 'The host of a registry you trust'],
  ['lookalike', 'Popular package', { kind: 'install', name: 'lookalike', part: 'package', op: 'near', gives: 'yes' }, 'Ecosystem and name: npm:react'],
  ['denied', 'Denied package', { kind: 'install', name: 'denied', part: 'package', op: 'is', gives: 'yes' }, 'Ecosystem and name: npm:evil-package']];
export const ADD_CALL = CALL_LISTS.map(([part, title]) => [part, title, { kind: 'call', name: 'call', part, op: '' }, part === 'mcp_name' ? 'A regular expression: group 1 the server, group 2 the tool' : 'The name of an argument']);
export const ADD_SECRET = [['finds', 'Secret pattern', { kind: 'secret', name: 'secret', part: 'secret', op: 'finds' }, 'A regular expression', ['gives', 'What it finds, such as API token']],
  ['allow', 'Never a secret', { kind: 'secret', name: 'secret', part: 'secret', op: 'allow' }, 'An example value']];
export const ADDS = { action: ADD, install: ADD_INSTALL, call: ADD_CALL, secret: ADD_SECRET };
// The tests of a fact, and the parts of an event it can look at
export const TESTS = ['is', 'has', 'starts', 'matches', 'command', 'path', 'host', 'any'];
export const PARTS = Object.keys(LOOKS).filter(p => p !== 'package_source' && p !== 'secret');
// What the target of an action can be: a part of the event, or an argument by its name
export const TARGETS = ['host', 'package', 'reads', 'writes', 'line', 'script', 'code', 'tool'];

/** The rows of one list as lines: values that set the same facts under the same conditions share a line. A value has one
 *  row per condition, so each value keeps the rows it stands for: a row left out of the page is a row no value holds. */
export function linesOf(rows) {
  const values = [...by(rows, r => JSON.stringify([valueText(r), r.gives, !r.needs])).values()]
    .map(g => ({ text: valueText(g[0]), rows: g, when: [...g.map(r => r.needs).filter(Boolean).map(cond).sort(alpha), ...(g[0].kind === 'secret' && /\/entropy$/.test(g[0].gives) ? ['the value looks random'] : [])], sets: setsOf(g[0]) }))
    .sort((a, b) => alpha(a.text, b.text));
  return [...by(values, v => JSON.stringify([v.when, v.sets])).values()]
    .map(g => ({ when: g[0].when, by: g[0].when.map(c => g.flatMap(v => v.rows.filter(r => r.needs && cond(r.needs) === c))), sets: g[0].sets, values: g.map(({ text, rows }) => ({ text, rows })) }))
    .sort((a, b) => a.when.length - b.when.length || a.sets.length - b.sets.length);
}
const list = (id, title, says, rows) => ({ id, title, says, lines: linesOf(rows) });
const cap = s => s.charAt(0).toUpperCase() + s.slice(1).replace(/_/g, ' ');

/** A long list shows its first values until the viewer asks for all of them. */
export function few(all, id, ui, n = 12) {
  const open = !!(ui.more && ui.more[id]);
  return { id, show: open ? all : all.slice(0, n), rest: Math.max(0, all.length - n), open };
}
/** A long value (a regular expression can have 2,000 characters) shows its start until the viewer asks for all of it. */
export function cut(text, id, ui, n = 200) {
  const s = String(text), open = !!(ui.more && ui.more[id]), long = s.length > n + 40;
  return { id, text: long && !open ? s.slice(0, n) + '…' : s, long, open, length: s.length };
}

const bool = v => v !== false && v !== 0 && v !== 'false';
const arr = v => Array.isArray(v) ? v : [];

// ---- reading ----
export const vocabSQL = db => `SELECT kind, name, part, op, value, gives, needs, enabled, note, to_unix_timestamp64_milli(updated_at) AS at FROM table(${ident(db)}.agentguard_vocab)`;
export const sourcesSQL = db => `SELECT kind, name, text, version, enabled, label, note, shipped FROM table(${ident(db)}.agentguard_pattern_source)`;
export const patternRowsSQL = db => `SELECT pattern, from_state, to_state, final, action, needs, within_s, link, enabled FROM table(${ident(db)}.agentguard_pattern)`;
export const rulesSQL = db => `SELECT rule_id, name, description, enabled, shipped, note, to_unix_timestamp64_milli(updated_at) AS at FROM table(${ident(db)}.agentguard_rule)`;
// The programs and tools of the last 7 days that fit no action: the plain Calls that mv_action marked not recognised
export const UNKNOWN_MAX = 500;
export const unknownSQL = db => `SELECT name, count() AS times, count_distinct(session_id) AS sessions, max(event_time) AS last, max(name = tool_name) AS tool FROM (SELECT session_id, event_time, tool_name, array_join(facts['unknown']) AS name FROM table(${ident(db)}.agentguard_action) WHERE event_time > add_hours(now(), -168) AND action = 'call' AND has(facts['recognised'], 'no')) WHERE name != '' GROUP BY name ORDER BY times DESC, name LIMIT ${UNKNOWN_MAX}`;
export const rulePatternsSQL = db => `SELECT rule_id, pattern, severity, label, to_unix_timestamp64_milli(updated_at) AS at FROM table(${ident(db)}.agentguard_rule_pattern)`;

/** The settings of the framework, as they are stored. */
export class Framework {
  constructor({ vocab = [], sources = [], patterns = [], rules = [], rulePatterns = [], action = null } = {}) {
    // `i` names a row on the page; `fresh` is the action being defined (draft.js)
    const every = vocab.map((r, i) => ({ ...r, i, enabled: bool(r.enabled) })), all = every.filter(r => r.kind !== 'label');
    this.every = every; this.labels = every.filter(r => r.kind === 'label' && r.enabled); this.fresh = action;
    this.vocab = all.filter(r => r.enabled); this.off = all.filter(r => !r.enabled);
    this.sources = sources.map(r => ({ ...r, enabled: bool(r.enabled), shipped: r.shipped === true || r.shipped === 1 || r.shipped === 'true' }));
    this.patterns = patterns.map(r => ({ ...r, from_state: Number(r.from_state), to_state: Number(r.to_state), final: bool(r.final), within_s: Number(r.within_s) || 0, enabled: bool(r.enabled), needs: arr(r.needs), link: arr(r.link) })).filter(r => r.enabled);
    this.rules = rules.map(r => ({ ...r, enabled: bool(r.enabled), shipped: r.shipped === true || r.shipped === 1 || r.shipped === 'true' }));
    this.rulePatterns = rulePatterns;
  }
  /** The stored rows a control of the page stands for: '12,13'. */
  rowsAt(ids) { return String(ids).split(',').filter(Boolean).map(i => this.every[Number(i)]).filter(Boolean); }

  // ---- actions and facts (step 1) ----
  /** The actions: those AgentGuard ships, then any a user defined, each with its rows of kind action. */
  actions() {
    const mine = name => this.vocab.filter(r => r.kind === 'action' && r.name === name);
    const out = ACTIONS.map(([name, label, meaning]) => ({ name, label, meaning, shipped: true, rows: mine(name) }));
    const label = (name, part) => (this.labels.find(r => r.name === name && r.part === part) || {}).gives;
    for (const name of new Set([...this.vocab.filter(r => r.kind === 'action').map(r => r.name), ...(this.fresh ? [this.fresh.name] : [])]))
      if (!out.some(a => a.name === name)) out.push({ name, label: label(name, 'name') || name, meaning: label(name, 'meaning') || 'An action defined in this workspace', shipped: false, rows: mine(name) });
    return out;
  }
  /** The facts set by rows of kind fact: their name, the rows, and the actions they belong to ('' = every action of a segment). */
  facts() {
    const out = new Map();
    for (const r of this.vocab.filter(r => r.kind === 'fact')) {
      const f = out.get(r.name) || out.set(r.name, { name: r.name, rows: [], on: [] }).get(r.name);
      f.rows.push(r); if (!f.on.includes(r.needs)) f.on.push(r.needs);
    }
    return [...out.values()];
  }
  /** The lists the functions read: how a call is read (kind call), the installers and package lists (install), the secret patterns (secret). */
  lists() {
    const out = new Map();
    for (const r of this.vocab.filter(r => ['call', 'install', 'secret'].includes(r.kind))) {
      // the list call is one list per part (the argument names of a kind, the MCP name form)
      const name = r.kind === 'call' ? r.part : r.name, k = `${r.kind}:${name}`;
      (out.get(k) || out.set(k, { kind: r.kind, name, rows: [] }).get(k)).rows.push(r);
    }
    return [...out.values()];
  }
  /** The list Known of the action Call: the tools and programs that count as recognised. */
  known() { return this.vocab.filter(r => r.kind === 'action' && r.name === 'call' && r.part === 'known').map(r => r.value).sort(); }

  /** Where a program or tool is recognised: 'Known', the name of an action, or ''. The names a roll-up counts (ddl/355), and the tools an action lists. */
  covers(name) {
    const r = this.vocab.find(r => (r.kind === 'action' && ((r.part === 'known' || r.part === 'program' || (r.part === 'tool' && r.op === 'is')) && r.value === name || r.op === 'command' && r.value.split(' ')[0] === name)) || (r.kind === 'install' && r.op === 'starts' && r.value.split(' ')[0] === name));
    return !r ? '' : r.part === 'known' ? 'Known' : r.kind === 'install' ? 'Install' : (this.actions().find(a => a.name === r.name) || { label: r.name }).label;
  }

  /** The action whose part of the page holds a row: every stored row has one, Call when nothing else does. */
  home(r) {
    const has = name => ACTIONS.some(a => a[0] === name) || (this.fresh && this.fresh.name === name) || this.vocab.some(v => v.kind === 'action' && v.name === name);
    const name = r.kind === 'action' ? r.name : r.kind === 'fact' ? r.needs : r.kind === 'install' ? 'install' : 'call';
    return has(name) ? name : 'call';
  }
  /** The two sections of the Actions page: the actions in their own order, then the base actions. */
  sections() {
    const all = this.actions().map(a => this.action(a)), fresh = a => !!this.fresh && a.name === this.fresh.name;
    return { actions: all.filter(a => !BASE.includes(a.name) && !fresh(a)), base: all.filter(a => BASE.includes(a.name)), fresh: all.find(fresh) || null };
  }
  /** One action as the page shows it. Each value holds the stored rows it stands for (`rows`); each row is held once. */
  action(a) {
    const k = 'action:' + a.name, call = a.name === 'call', mine = this.vocab.filter(r => this.home(r) === a.name);
    const own = mine.filter(r => r.kind === 'action'), about = part => own.filter(r => r.op === '' && r.part === part).sort((x, y) => alpha(x.value, y.value));
    const order = r => { const i = LISTS.findIndex(l => l[0] === `${r.part}|${r.op}`); return i < 0 ? LISTS.length : i; };
    const recognised = [...by(own.filter(r => r.op !== '').sort((x, y) => order(x) - order(y)), r => `${r.part}|${r.op}`).values()]
      .map(rows => { const [id, title, says] = listOf(rows[0]); return list(`${k}|${id}`, title, says, rows); });
    const facts = mine.filter(r => r.kind === 'fact' && (call ? r.needs === '' : true));
    const names = new Set(facts.map(r => r.name)).size, lists = name => mine.filter(r => r.kind === 'install' && r.name === name);
    const groups = about('group').map(one);
    // the lists the parse of a call reads: how it is read and the secrets under Call, the packages under Install
    const blocks = [];
    const block = (title, says, add, all) => { const some = all.filter(l => l.lines.length); if (some.length) blocks.push({ title, says, lists: some, add }); };
    if (a.name === 'install') {
      const L = [['install', 'Commands', 'By how they start'], ['registry', 'Registries', 'Where a package comes from'], ['lookalike', 'Popular packages', 'A name close to one of these is a lookalike'], ['denied', 'Denied packages', 'An install of one has the fact denied']];
      const rest = [...new Set(mine.filter(r => r.kind === 'install').map(r => r.name))].filter(n => !L.some(l => l[0] === n));
      block('How an install is read', 'The commands that install, and the names a package is compared with', 'install', [...L, ...rest.map(n => [n, cap(n), ''])].map(([n, title, says]) => list(`install:${n}`, title, says, lists(n))));
    }
    if (call) {
      const read = mine.filter(r => r.kind === 'call'), other = [...new Set(read.map(r => r.part))].filter(p => !CALL_LISTS.some(l => l[0] === p));
      block('How a call is read', 'Which argument of a tool call holds what', 'call', [...CALL_LISTS, ...other.map(p => [p, p, ''])].map(([p, title, says]) => list(`call:${p}`, title, says, read.filter(r => r.part === p))));
      const secret = mine.filter(r => r.kind === 'secret'), PACKS = { cloud_keys: 'Cloud keys', vcs_tokens: 'Repository tokens', ai_keys: 'AI keys', saas_tokens: 'Service tokens', private_keys: 'Private keys', db_urls: 'Database URLs', key_value: 'Names and values' };
      const OPS = { allow: ['Never a secret', 'Example values'], min_entropy: ['Least randomness', 'For a value to look random'] };
      block('Secrets looked for', 'What makes the facts secret and secret_type', 'secret',
        [...by(secret, r => r.op === 'finds' ? r.gives.split('/')[0] : `|${r.op}`)].sort((x, y) => x[0].startsWith('|') - y[0].startsWith('|'))
          .map(([g, rows]) => { const [title, says] = g.startsWith('|') ? OPS[g.slice(1)] || [cap(g.slice(1)), ''] : [PACKS[g] || cap(g), 'Patterns']; return list(`secret:${g}`, title, says, rows); }));
      const known = r => ['action', 'fact', 'install', 'secret', 'call'].includes(r.kind);
      const loose = mine.filter(r => !known(r) || (r.kind === 'fact' && r.needs !== '') || (r.kind === 'action' && r.name !== 'call'));
      if (loose.length) blocks.push({ title: 'Other definitions', says: 'They name an action or a kind that AgentGuard does not have', lists: [{ id: `${k}|loose`, title: 'Stored', says: '', lines: [{ when: [], sets: [], values: loose.map(r => ({ text: this.said(r), rows: [r] })) }] }] });
    }
    const other = own.filter(r => r.op === '' && !['group', 'target', 'not', ...(call ? ['known'] : [])].includes(r.part));
    if (other.length) recognised.push(...[...by(other, r => r.part)].map(([part, rows]) => list(`${k}|${part}|`, cap(part), '', rows)));
    const off = this.off.filter(r => this.home(r) === a.name).map(r => ({ text: this.said(r), rows: [r] }));
    const knownList = call ? about('known').map(one) : [], values = [...recognised, ...blocks.filter(b => a.name === 'install').flatMap(b => b.lists.filter(l => l.id === 'install:install'))]
      .flatMap(l => l.lines.flatMap(x => x.values.filter(v => v.rows[0].op !== 'any').map(v => `${l.id} ${v.text}`)));
    const n = new Set(values).size, set = (SET_FACTS[a.name] || []).length, count = (x, w) => `${x} ${w}${x === 1 ? '' : 's'}`;
    return {
      name: a.name, label: a.label, meaning: a.meaning, shipped: a.shipped, base: BASE.includes(a.name),
      // the group call is the plain Call itself, set by mv_action
      groups: call && !groups.some(g => g.text === 'call') ? [{ text: 'call', rows: [] }, ...groups] : groups,
      count: call ? `${knownList.length} known · ${count(names, 'shared fact')}` : BASE.includes(a.name) ? (SET_FACTS[a.name] || []).join(', ')
        : [n ? count(n, 'name') : '', names + set ? count(names + set, 'fact') : ''].filter(Boolean).join(' · '),
      known: knownList, recognised, not: about('not').map(r => ({ text: cond(r.value), rows: [r] })), target: about('target').map(r => ({ text: looksAt(r.value), rows: [r] })),
      facts: [...by(facts, r => JSON.stringify([r.name, r.part, r.op, r.gives])).values()]
        .map(rows => ({ id: `fact:${a.name}|${rows[0].name}|${rows[0].part}|${rows[0].op}|${rows[0].gives}`, fact: rows[0].name, looks: looksAt(rows[0].part), test: rows[0].op, takes: takes(rows[0]), values: rows.map(r => ({ text: r.op === 'any' ? '' : r.value, rows: [r] })).sort((x, y) => alpha(x.text, y.text)) }))
        .sort((x, y) => alpha(x.fact, y.fact) || alpha(x.looks, y.looks)),
      setFacts: SET_FACTS[a.name] || [], blocks, off,
    };
  }
  // a row as one text, where no list gives its place
  said(r) { return [r.kind === 'action' ? '' : r.kind, r.name, r.part, r.op, r.value].filter(Boolean).join(' ') + (r.needs ? ` when ${cond(r.needs)}` : ''); }

  // ---- patterns (step 2) ----
  /** The rows of the Patterns page: in the order of the rules and the severity they give, those of no rule last. */
  patternRows() {
    const rank = s => SEVERITIES.indexOf(s), rules = this.ruleList();
    return this.patternList().map(p => ({ ...p, line: oneLine(p.text), rules: rules.flatMap(r => r.patterns.filter(x => x.pattern === p.pattern).map(x => ({ id: r.id, name: r.name, severity: x.severity }))) }))
      .map(p => ({ p, at: p.rules.length ? rules.findIndex(r => r.id === p.rules[0].id) : rules.length, sev: p.rules.length ? rank(p.rules[0].severity) : 9 }))
      .sort((a, b) => a.at - b.at || a.sev - b.sev || alpha(a.p.pattern, b.p.pattern)).map(x => x.p);
  }
  /** The names written with DEFINE, each with how many patterns use it as an action. */
  defineRows() {
    const uses = (text, name) => { const w = noComments(text).match(/"[^"]*"|!?=|[^\s()=!<>,~":]+/g) || []; return w.some((x, i) => x === name && i > 1 && !/=$/.test(w[i - 1]) && !/^as$/i.test(w[i - 1])); };
    return this.defines().map(d => ({ ...d, line: oneLine(d.text), usedBy: this.patternList().filter(p => uses(p.text, d.name)).length })).sort((a, b) => alpha(a.name, b.name));
  }
  /** One entry per pattern sentence. Its title is the label a rule gives it, else its own label, else its name. */
  patternList() {
    return this.sources.filter(s => s.kind === 'pattern').map(s => ({
      pattern: s.name, label: (this.rulePatterns.find(r => r.pattern === s.name && r.label) || {}).label || s.label || s.name,
      text: s.text, enabled: s.enabled, shipped: s.shipped, version: Number(s.version) || 0, note: s.note || '', fresh: s.fresh || '',
    }));
  }
  /** The DEFINE sentences: names a pattern can use in place of an action. */
  defines() { return this.sources.filter(s => s.kind === 'define').map(s => ({ name: s.name, text: s.text, enabled: s.enabled, fresh: s.fresh || '' })); }
  /** The rows in force of a pattern. */
  rowsOf(pattern) { return this.patterns.filter(r => r.pattern === pattern); }
  /** What the form of a pattern can ask for: [heading, names]. */
  choices() {
    const acts = this.actions().map(a => a.name).filter(n => !(this.fresh && n === 'new_action')), groups = [...new Set([...this.vocab.filter(r => r.kind === 'action' && r.part === 'group').map(r => r.value), ...FIXED_GROUPS])].filter(g => !acts.includes(g)).sort();
    return [['Names', this.defines().filter(d => d.enabled).map(d => d.name).sort()], ['Actions', acts], ['Groups', groups]];
  }
  factNames() { return [...new Set([...this.vocab.filter(r => r.kind === 'fact').map(r => r.name), ...VIEW_FACTS])].sort(); }
  /** What a pattern starts from: its transitions out of the start, as the action (or group) and the facts it needs;
   *  `alone` when that step is the whole pattern. */
  starts(pattern) {
    const mine = this.patterns.filter(r => r.pattern === pattern), alone = !mine.some(r => r.from_state > 0);
    return mine.filter(r => r.from_state === 0).map(r => ({ action: r.action, needs: r.needs, alone: alone && bool(r.final) }));
  }

  // ---- rules (step 3) ----
  /** The rules, each with its patterns in force and their severity. */
  ruleList() {
    const labels = Object.fromEntries(this.patternList().map(p => [p.pattern, p.label]));
    return this.rules.map(r => ({
      id: r.rule_id, name: r.name, description: r.description || '', shipped: r.shipped, enabled: r.enabled,
      off: this.rulePatterns.filter(p => p.rule_id === r.rule_id && p.severity === 'off').map(p => p.pattern),
      patterns: this.rulePatterns.filter(p => p.rule_id === r.rule_id && SEVERITIES.includes(p.severity) && p.severity !== 'off')
        .map(p => ({ pattern: p.pattern, label: p.label || labels[p.pattern] || p.pattern, severity: p.severity })),
    }));
  }
}
