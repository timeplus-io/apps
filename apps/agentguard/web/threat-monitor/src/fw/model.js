// The settings of the rule framework (timeplus-io/apps#217) as the Settings pages show them. Pure: rows in, a
// model out. Read only in this version: the editor of the new settings is step 6 of #217, whose design is not
// settled, so nothing here writes a row. Five settings streams, each a mutable stream:
//   agentguard_vocab            (kind, name, part, op, value, needs)   the definitions of actions and facts (step 1)
//   agentguard_pattern_source   (kind, name)                           a pattern or a DEFINE, as its sentence (step 2)
//   agentguard_pattern          (pattern, from_state, to_state, action) the rows a sentence compiles to
//   agentguard_rule             (rule_id)                              a rule's name and description (step 3)
//   agentguard_rule_pattern     (rule_id, pattern)                     the severity of each pattern in a rule
import { ident } from '../queries.js';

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
// The groups a pattern may name in place of an action: `call` (every action of a tool call, not its Result) and
// `any` (every action) are added by mv_action and the matcher; the others are rows of kind action, part group.
// How a call is read (rows of kind call, list call): one list per part, [part, title, what it holds]
export const CALL_LISTS = [
  ['arg_command', 'Command', 'Arguments that hold a command line'], ['arg_code', 'Code', 'Arguments that hold code for an interpreter'],
  ['arg_url', 'URL', 'Arguments that hold a URL to read or call'], ['arg_path', 'File', 'Arguments that hold a file or directory'],
  ['arg_cwd', 'Working directory', 'Arguments that hold the directory a command runs in'], ['arg_content', 'Content', 'Arguments that hold text to write or send'],
  ['mcp_name', 'MCP names', 'How the name of an MCP tool is written: a regular expression, group 1 the server, group 2 the tool'],
];
export const GROUP_LABELS = { any: 'Any action', call: 'Any call', risky: 'Risky', leaves: 'Leaves the machine', public: 'Public' };

const bool = v => v !== false && v !== 0 && v !== 'false';
const arr = v => Array.isArray(v) ? v : [];

// ---- reading ----
export const vocabSQL = db => `SELECT kind, name, part, op, value, gives, needs, enabled, note FROM table(${ident(db)}.agentguard_vocab)`;
export const sourcesSQL = db => `SELECT kind, name, text, version, enabled, label, note, shipped FROM table(${ident(db)}.agentguard_pattern_source)`;
export const patternRowsSQL = db => `SELECT pattern, from_state, to_state, final, action, needs, within_s, link, enabled FROM table(${ident(db)}.agentguard_pattern)`;
export const rulesSQL = db => `SELECT rule_id, name, description, enabled, shipped FROM table(${ident(db)}.agentguard_rule)`;
export const rulePatternsSQL = db => `SELECT rule_id, pattern, severity, label FROM table(${ident(db)}.agentguard_rule_pattern)`;

/** The settings of the framework, as they are stored. */
export class Framework {
  constructor({ vocab = [], sources = [], patterns = [], rules = [], rulePatterns = [] } = {}) {
    this.vocab = vocab.map(r => ({ ...r, enabled: bool(r.enabled) })).filter(r => r.enabled);
    this.sources = sources.map(r => ({ ...r, enabled: bool(r.enabled), shipped: r.shipped === true || r.shipped === 1 || r.shipped === 'true' }));
    this.patterns = patterns.map(r => ({ ...r, from_state: Number(r.from_state), to_state: Number(r.to_state), enabled: bool(r.enabled), needs: arr(r.needs), link: arr(r.link) })).filter(r => r.enabled);
    this.rules = rules.map(r => ({ ...r, enabled: bool(r.enabled), shipped: r.shipped === true || r.shipped === 1 || r.shipped === 'true' }));
    this.rulePatterns = rulePatterns;
  }
  // Nothing is edited here; the page asks before it leaves only when something is not saved.
  get dirty() { return false; }

  // ---- actions and facts (step 1) ----
  /** The actions: those AgentGuard ships, then any a user defined, each with its rows of kind action. */
  actions() {
    const mine = name => this.vocab.filter(r => r.kind === 'action' && r.name === name);
    const out = ACTIONS.map(([name, label, meaning]) => ({ name, label, meaning, shipped: true, rows: mine(name) }));
    for (const name of new Set(this.vocab.filter(r => r.kind === 'action').map(r => r.name)))
      if (!out.some(a => a.name === name)) out.push({ name, label: name, meaning: 'An action defined in this workspace', shipped: false, rows: mine(name) });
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

  // ---- patterns (step 2) ----
  /** One entry per pattern sentence. Its title is the label a rule gives it, else its own label, else its name. */
  patternList() {
    return this.sources.filter(s => s.kind === 'pattern').map(s => ({
      pattern: s.name, label: (this.rulePatterns.find(r => r.pattern === s.name && r.label) || {}).label || s.label || s.name,
      text: s.text, enabled: s.enabled, shipped: s.shipped, version: Number(s.version) || 0, note: s.note || '',
    }));
  }
  /** The DEFINE sentences: names a pattern can use in place of an action. */
  defines() { return this.sources.filter(s => s.kind === 'define').map(s => ({ name: s.name, text: s.text, enabled: s.enabled })); }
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
      patterns: this.rulePatterns.filter(p => p.rule_id === r.rule_id && SEVERITIES.includes(p.severity) && p.severity !== 'off')
        .map(p => ({ pattern: p.pattern, label: p.label || labels[p.pattern] || p.pattern, severity: p.severity })),
    }));
  }
}
