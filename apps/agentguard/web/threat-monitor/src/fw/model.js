// The settings of the rule framework (timeplus-io/apps#198, step 4) as the Settings pages edit them. Pure:
// rows in, a model and SQL out. Four settings streams, each a mutable stream keyed by its primary key:
//   agentguard_vocab      (key, value, form)            the names of the actions and facts
//   agentguard_pattern    (then_action, pattern)        one row per B action of a pattern
//   agentguard_rule       (rule_id)                     a rule's name and description
//   agentguard_rule_row   (subject, rule_id, row_id)    one row per subject of a rule row
// The names also say how a call is read (#212): the lists of the action Call and the programs of Run.
// Nothing is deleted: a running view keeps a deleted row. A value is removed with enabled = false, a
// pattern or a B action switched off with enabled = false, a rule row set to severity 'off'.
import { q, ident } from '../queries.js';

export const SEVERITIES = ['critical', 'warning', 'info', 'off'];
// Same call: in one call, the second reads what the first put out (a pipe); same file: it uses the file the first saved or read
export const LINKS = [['', 'None'], ['same_call', 'Same call'], ['same_file', 'Same file'], ['same_call_or_file', 'Same call or same file']];
// The lists of an action, in the order the page shows them (form, title, what a value is)
export const ACTION_LISTS = [
  ['program', 'Programs', 'A program a command runs'], ['command', 'Commands', 'The first words of a command'],
  ['tool', 'Tool words', "A word in a tool's name"], ['mcp', 'MCP servers', '* is every tool of an MCP server'],
  ['path', 'Paths', 'Files the call touches'], ['pattern', 'Patterns', 'A regular expression of a command'],
  ['variable', 'Variables', 'An environment variable set for a command'], ['not', 'Not this action', 'A tool, host, path or text that is never this action'],
];
// The lists of Call: how a tool call is read, whatever it then does (form, title, what a value is, an example)
export const CALL_LISTS = [
  ['arg_command', 'Command', 'Arguments that hold a command line', 'cmdline'], ['arg_code', 'Code', 'Arguments that hold code for an interpreter', 'snippet'],
  ['arg_url', 'URL', 'Arguments that hold a URL to read or call', 'address'], ['arg_path', 'File', 'Arguments that hold a file or directory', 'document'],
  ['arg_cwd', 'Working directory', 'Arguments that hold the directory a command runs in', 'folder'], ['arg_content', 'Content', 'Arguments that hold text to write or send', 'note'],
  ['mcp_name', 'MCP names', 'How the name of an MCP tool is written: a regular expression, group 1 the server, group 2 the tool', '^mcp__(.+?)__(.+)$'],
];
// The kinds of a program of Run: what the code it is handed (-c, a heredoc) is read as
export const RUN_KINDS = [['interpreter', 'An interpreter: -c is code'], ['shell', 'A shell: -c is a command line']];
// The forms a value of a fact can be written in
export const FACT_FORMS = [['host', 'Host'], ['path', 'Path'], ['pattern', 'Pattern'], ['program', 'Program'], ['tool', 'Tool word'], ['package', 'Package'],
  ['result', 'Result text'], ['secret', 'Secret pattern'], ['allow', 'Never a secret'], ['canary', 'Planted secret'], ['number', 'Number']];
// The facts step 1 sets for one action; every other fact is on every call (shown on Call)
const FACT_OF = { registry: 'install', ecosystem: 'install', lookalike: 'install', malicious: 'install', denied: 'install', saved: 'fetch' };
const NEUTRAL = ['call', 'message'];

const key = (...a) => a.join('\u0000');
const bool = v => v !== false && v !== 0 && v !== 'false';
const norm = v => v && typeof v === 'object' ? JSON.stringify(Array.isArray(v) ? v : Object.fromEntries(Object.entries(v).sort())) : String(v ?? '');
const same = (a, b) => norm(a) === norm(b);

/** Rows of one settings stream as the page edits them: stored rows, and a draft over them. */
export class Rows {
  constructor(rows, pk) { this.pk = pk; this.stored = new Map(rows.map(r => [this.id(r), r])); this.draft = new Map(); }
  id(r) { return key(...this.pk.map(f => r[f])); }
  get(r) { const k = this.id(r); return this.draft.get(k) || this.stored.get(k); }
  all() { const m = new Map(this.stored); for (const [k, r] of this.draft) m.set(k, r); return [...m.values()]; }
  set(row) {
    const k = this.id(row), was = this.stored.get(k), next = { ...(this.draft.get(k) || was || {}), ...row };
    // a change back to what is stored leaves the draft
    if (was && Object.keys(next).every(f => same(next[f], was[f]))) this.draft.delete(k);
    else this.draft.set(k, next);
  }
  changes() { return [...this.draft.values()]; }
  get dirty() { return this.draft.size > 0; }
  discard() { this.draft.clear(); }
}

// ---- reading ----
export const vocabSQL = db => `SELECT key, value, form, value_text, enabled, note FROM table(${ident(db)}.agentguard_vocab)`;
export const patternsSQL = db => `SELECT then_action, pattern, label, first_action, first_where, then_where, window_s, link, enabled, note FROM table(${ident(db)}.agentguard_pattern)`;
export const rulesSQL = db => `SELECT rule_id, name, description, shipped, enabled FROM table(${ident(db)}.agentguard_rule)`;
export const ruleRowsSQL = db => `SELECT subject, rule_id, row_id, label, b_actions, link, named_by_content, b_where, severity FROM table(${ident(db)}.agentguard_rule_row)`;
/** The roll-up the views read was made after `since` (ms): the saved names are in force. */
export const vocabInForceSQL = db => `SELECT to_unix_timestamp64_milli(updated_at) AS ts FROM table(${ident(db)}.agentguard_vocab_current) WHERE id = 'all' LIMIT 1`;

/** The settings of the framework: the four streams as Rows, with their drafts. */
export class Framework {
  constructor({ vocab = [], patterns = [], rules = [], rows = [] } = {}) {
    this.vocab = new Rows(vocab.map(r => ({ ...r, enabled: bool(r.enabled) })), ['key', 'value', 'form']);
    this.patterns = new Rows(patterns.map(r => ({ ...r, enabled: bool(r.enabled), window_s: Number(r.window_s) })), ['then_action', 'pattern']);
    // shipped is true only when the stream says so: a rule with no value is a user's
    this.rules = new Rows(rules.map(r => ({ ...r, enabled: bool(r.enabled), shipped: r.shipped === true || r.shipped === 1 || r.shipped === 'true' })), ['rule_id']);
    this.rows = new Rows(rows.map(r => ({ ...r, named_by_content: bool(r.named_by_content) })), ['subject', 'rule_id', 'row_id']);
  }
  get dirty() { return this.vocab.dirty || this.patterns.dirty || this.rules.dirty || this.rows.dirty; }
  discard() { for (const s of [this.vocab, this.patterns, this.rules, this.rows]) s.discard(); }

  // ---- actions and facts ----
  /** The actions, in the order they were written: name, label, meaning and the values of each list. */
  actions() {
    const out = new Map(), on = this.vocab.all().filter(r => r.key.startsWith('action:'));
    for (const r of on.filter(r => r.form === 'about')) out.set(r.key.slice(7), { name: r.key.slice(7), label: r.value_text || r.key.slice(7), meaning: r.note || '', enabled: r.enabled, lists: {} });
    for (const r of on.filter(r => r.form !== 'about' && r.enabled)) {
      const a = out.get(r.key.slice(7)); if (!a) continue;
      (a.lists[r.form] ||= []).push(r);
    }
    return [...out.values()].filter(a => a.enabled);
  }
  /** The facts: label, meaning, the actions they are on, and their values. */
  facts() {
    const out = new Map(), all = this.vocab.all().filter(r => r.key.startsWith('fact:'));
    for (const r of all.filter(r => r.form === 'about' && r.enabled)) out.set(r.key.slice(5), { name: r.key.slice(5), label: r.value_text || r.key.slice(5), meaning: (r.note || '').replace(/ \(on the (action|event)\)$/, ''), values: [], on: [] });
    for (const r of all.filter(r => r.form !== 'about' && r.enabled)) {
      const f = out.get(r.key.slice(5)); if (!f) continue;
      if (r.form === 'on') f.on.push(r.value); else f.values.push(r);
    }
    for (const f of out.values()) if (!f.on.length) f.on = FACT_OF[f.name] ? [FACT_OF[f.name]] : ['call'];
    return [...out.values()];
  }
  /** The facts shown on an action: its own, and on Call every fact that is on every call. */
  factsOf(action) { return this.facts().filter(f => f.on.includes(action)); }
  /** Add a value to a list: an action's (`action:x`) or a fact's (`fact:x`). */
  addValue(k, value, form, text = '') {
    const err = valueError(form, value);
    if (err) return err;
    // a value put back keeps the kind and the note it had, unless a kind is given
    const was = this.vocab.get({ key: k, value, form });
    // a program of Run is a shell or an interpreter: that is how the code handed to it is read. The page sends the
    // kind its box shows; a caller that gives none keeps the kind the program had.
    if (k === 'action:run' && form === 'program' && !RUN_KINDS.some(x => x[0] === text)) text = RUN_KINDS.some(x => x[0] === was?.value_text) ? was.value_text : RUN_KINDS[0][0];
    this.vocab.set({ key: k, value, form, value_text: text || was?.value_text || '', enabled: true, note: was?.note || '' });
    return '';
  }
  removeValue(k, value, form) { const r = this.vocab.get({ key: k, value, form }); if (r) this.vocab.set({ ...r, enabled: false }); }
  /** A new action: a name and its meaning. Its lists are then filled like any other. */
  addAction(name, label, meaning) {
    if (!NAME.test(name)) return 'A name is lower-case letters, digits and _, starting with a letter';
    if (this.actions().some(a => a.name === name)) return `There is an action ${name} already`;
    this.vocab.set({ key: 'action:' + name, value: '', form: 'about', value_text: label || name, note: meaning || '', enabled: true });
    return '';
  }
  /** A new fact, set on one action (or on every call when `action` is call). */
  addFact(name, label, meaning, action) {
    if (!NAME.test(name)) return 'A name is lower-case letters, digits and _, starting with a letter';
    if (this.facts().some(f => f.name === name)) return `There is a fact ${name} already`;
    this.vocab.set({ key: 'fact:' + name, value: '', form: 'about', value_text: label || name, note: meaning || '', enabled: true });
    if (action && action !== 'call') this.vocab.set({ key: 'fact:' + name, value: action, form: 'on', value_text: '', note: '', enabled: true });
    return '';
  }

  // ---- patterns ----
  /** One entry per pattern: A, its conditions, the B actions in force, the window and the link. */
  patternList() {
    const out = new Map();
    for (const r of this.patterns.all()) {
      const p = out.get(r.pattern) || { pattern: r.pattern, label: r.label, first: r.first_action, firstWhere: { ...r.first_where }, thenWhere: { ...r.then_where }, window: Number(r.window_s), link: r.link, then: [], off: [], note: r.note || '' };
      (r.enabled ? p.then : p.off).push(r.then_action);
      out.set(r.pattern, p);
    }
    for (const p of out.values()) p.enabled = p.then.length > 0;
    return [...out.values()];
  }
  /** Write a pattern back: every B row gets A, the window, the link and the label; a B no longer listed is switched off. */
  setPattern(p) {
    const err = patternError(p, this.actions().map(a => a.name));
    if (err) return err;
    const was = this.patterns.all().filter(r => r.pattern === p.pattern);
    const base = b => ({ then_action: b, pattern: p.pattern, label: p.label, first_action: p.first, first_where: p.firstWhere, then_where: p.thenWhere || { phase: 'invoke' }, window_s: p.window, link: p.link, note: p.note || '' });
    for (const b of p.then) this.patterns.set({ ...base(b), enabled: p.enabled !== false });
    for (const r of was) if (!p.then.includes(r.then_action)) this.patterns.set({ ...base(r.then_action), enabled: false });
    return '';
  }
  /** A pattern on or off: its B rows, all of them. A pattern switched on again gets the B actions it had. */
  switchPattern(name, on) {
    for (const r of this.patterns.all().filter(r => r.pattern === name)) this.patterns.set({ ...r, enabled: on });
  }

  // ---- rules ----
  ruleList() {
    const rows = this.rows.all();
    return this.rules.all().map(r => {
      const mine = new Map();
      for (const w of rows.filter(w => w.rule_id === r.rule_id)) {
        const e = mine.get(w.row_id) || { row: w.row_id, label: w.label, subjects: [], actions: [...(w.b_actions || [])], link: w.link, named: w.named_by_content, where: { ...w.b_where }, severity: w.severity };
        if (w.severity !== 'off') { e.subjects.push(w.subject); e.severity = w.severity; }
        mine.set(w.row_id, e);
      }
      return { id: r.rule_id, name: r.name, description: r.description || '', shipped: !!r.shipped, enabled: r.enabled, rows: [...mine.values()].filter(e => e.subjects.length) };
    });
  }
  /** The name and the description of a rule a user added. A note: what a rule finds is its rows (#213). */
  renameRule(id, name, description) {
    const r = this.rules.get({ rule_id: id });
    if (!r) return 'No such rule';
    if (r.shipped) return 'A rule AgentGuard ships keeps its name and description';
    if (!String(name).trim()) return 'A rule needs a name';
    const same = this.rules.all().find(x => x.rule_id !== id && x.name.trim().toLowerCase() === String(name).trim().toLowerCase());
    if (same) return `There is a rule ${same.name} already`;
    this.rules.set({ ...r, name: String(name).trim(), description: String(description || '').trim() });
    return '';
  }
  addRule(id, name, description) {
    if (!/^[a-z][a-z0-9-]{1,31}$/.test(id)) return 'An id is lower-case letters, digits and -, such as my-001';
    if (!String(name).trim()) return 'A rule needs a name';
    // a renamed rule keeps its id, so the id of a new name can be taken by a rule that shows another name
    const held = this.rules.get({ rule_id: id }), same = this.rules.all().find(x => x.name.trim().toLowerCase() === String(name).trim().toLowerCase());
    if (same) return `There is a rule ${same.name} already`;
    if (held) return `The id ${id} belongs to the rule ${held.name} already: choose another name`;
    this.rules.set({ rule_id: id, name: name.trim(), description: String(description || '').trim(), shipped: false, enabled: true });
    return '';
  }
  /** The severity of a row: every subject of it. Off removes the row. */
  setSeverity(rule, row, severity) {
    if (!SEVERITIES.includes(severity)) return;
    const e = this.ruleList().find(r => r.id === rule)?.rows.find(w => w.row === row);
    if (!e) return;
    for (const s of e.subjects) this.rows.set({ ...this.rows.get({ subject: s, rule_id: rule, row_id: row }), severity });
  }
  /** A new row: a label, one or more subjects (actions, or one pattern), what narrows it, a severity. */
  addRow(rule, e) {
    const pats = this.patternList().map(p => p.pattern), acts = this.actions().map(a => a.name);
    const err = rowError(e, { acts, pats, facts: this.facts().map(f => f.name), rows: this.ruleList().find(r => r.id === rule)?.rows || [] });
    if (err) return err;
    for (const s of e.subjects) this.rows.set({ subject: s, rule_id: rule, row_id: e.row, label: e.label, b_actions: e.actions || [], link: e.link || '', named_by_content: !!e.named, b_where: e.where || {}, severity: e.severity });
    return '';
  }

  /** What the draft changes, in words, for the bar above Save. */
  summary() {
    const out = [];
    for (const r of this.vocab.changes()) {
      const was = this.vocab.stored.get(this.vocab.id(r)), what = r.key.replace(':', ' ');
      if (r.form === 'about') out.push(`${what} ${was ? 'changed' : 'added'}`);
      else out.push(`${r.value || '(empty)'} ${r.enabled ? (was && was.enabled ? 'changed in' : 'added to') : 'removed from'} ${what}`);
    }
    const pats = new Set(this.patterns.changes().map(r => r.pattern));
    for (const p of pats) out.push(`pattern ${this.patterns.all().find(r => r.pattern === p).label} ${[...this.patterns.stored.values()].some(r => r.pattern === p) ? 'changed' : 'added'}`);
    for (const r of this.rules.changes()) out.push(`rule ${r.name} ${this.rules.stored.has(this.rules.id(r)) ? 'changed' : 'added'}`);
    const rows = new Map(this.rows.changes().map(r => [r.rule_id + '/' + r.row_id, r]));
    for (const r of rows.values()) out.push(`row ${r.label} ${r.severity === 'off' ? 'removed from' : [...this.rows.stored.values()].some(w => w.rule_id === r.rule_id && w.row_id === r.row_id) ? 'changed in' : 'added to'} ${this.rules.get({ rule_id: r.rule_id })?.name || r.rule_id}`);
    return out;
  }
  /** The statements that store the draft, one per stream that changed. */
  saveSQL(db, user = 'console') {
    const d = ident(db), out = [], m = o => `map_from_arrays([${Object.keys(o || {}).map(q).join(', ')}], [${Object.values(o || {}).map(v => q(v)).join(', ')}])`;
    const arr = a => `cast([${(a || []).map(q).join(', ')}], 'array(string)')`, b = v => v ? 'true' : 'false', u = q(user);
    if (this.vocab.dirty) out.push(`INSERT INTO ${d}.agentguard_vocab (key, value, form, value_text, enabled, note, updated_by) VALUES ` +
      this.vocab.changes().map(r => `(${q(r.key)}, ${q(r.value)}, ${q(r.form)}, ${q(r.value_text || '')}, ${b(r.enabled)}, ${q(r.note || '')}, ${u})`).join(', '));
    if (this.patterns.dirty) out.push(`INSERT INTO ${d}.agentguard_pattern (then_action, pattern, label, first_action, first_where, then_where, window_s, link, enabled, note, updated_by) VALUES ` +
      this.patterns.changes().map(r => `(${q(r.then_action)}, ${q(r.pattern)}, ${q(r.label)}, ${q(r.first_action)}, ${m(r.first_where)}, ${m(r.then_where)}, ${Math.round(Number(r.window_s))}, ${q(r.link || '')}, ${b(r.enabled)}, ${q(r.note || '')}, ${u})`).join(', '));
    if (this.rules.dirty) out.push(`INSERT INTO ${d}.agentguard_rule (rule_id, name, description, shipped, enabled, updated_by) VALUES ` +
      this.rules.changes().map(r => `(${q(r.rule_id)}, ${q(r.name)}, ${q(r.description || '')}, ${b(!!r.shipped)}, ${b(r.enabled)}, ${u})`).join(', '));
    if (this.rows.dirty) out.push(`INSERT INTO ${d}.agentguard_rule_row (subject, rule_id, row_id, label, b_actions, link, named_by_content, b_where, severity, updated_by) VALUES ` +
      this.rows.changes().map(r => `(${q(r.subject)}, ${q(r.rule_id)}, ${q(r.row_id)}, ${q(r.label)}, ${arr(r.b_actions)}, ${q(r.link || '')}, ${b(r.named_by_content)}, ${m(r.b_where)}, ${q(r.severity)}, ${u})`).join(', '));
    return out;
  }
}

// ---- checks, where a value is entered ----
const NAME = /^[a-z][a-z0-9_]{0,39}$/;
/** Why a value cannot be stored, or ''. A pattern is a JavaScript regular expression, as ag_actions reads it. */
export function valueError(form, value) {
  const v = String(value ?? '');
  if (!v.trim()) return 'Enter a value';
  if (v.length > 500) return 'At most 500 characters';
  if (v.includes('{{')) return '{{ cannot be stored: the installer reads it as a template';
  if (['pattern', 'result', 'secret'].includes(form)) {
    try { new RegExp(v.startsWith('(?i)') ? v.slice(4) : v); } catch (e) { return 'Not a regular expression: ' + e.message; }
  }
  // ag_tool_extract compiles it as written (no (?i)) and takes the server and the tool from its first two groups
  if (form === 'mcp_name') {
    let groups = 0;
    try { new RegExp(v); groups = (new RegExp(v + '|').exec('') || []).length - 1; } catch (e) { return 'Not a regular expression: ' + e.message; }
    if (groups < 2) return 'Give it two groups: the server, then the tool, as in ^mcp__(.+?)__(.+)$';
  }
  if (form.startsWith('arg_') && /\s/.test(v)) return 'An argument name has no space';
  // a command's program is compared as it is read: its file name, in lower case, a version at its end taken off (agNormProgram)
  if (form === 'program') {
    if (/[\s/\\]/.test(v) || v !== v.toLowerCase()) return 'Write the name of the program alone, in lower case: tclsh, not /usr/bin/Tclsh';
    const ver = /^(python|pip|ruby|perl|php|node|lua)[0-9][0-9.]*$/.exec(v);
    if (ver) return `Write ${ver[1]}: a version at the end of this name is taken off when a command is read`;
  }
  if (form === 'package' && !/^[a-z0-9.-]+:.+$/i.test(v)) return 'Write it as ecosystem:name, such as npm:left-pad';
  if (form === 'number' && !Number.isFinite(Number(v))) return 'Enter a number';
  return '';
}
export function patternError(p, actions) {
  if (!NAME.test(p.pattern)) return 'A pattern name is lower-case letters, digits and _';
  if (!String(p.label || '').trim()) return 'A pattern needs a title';
  if (!actions.includes(p.first)) return 'Choose the first action';
  // every call and message has Call or Message: the matcher does not keep them (ddl/400_mv_pattern_match.sql)
  if (p.first === 'call' || p.first === 'message') return 'A pattern cannot start with Call or Message';
  if (!p.then.length) return 'Add at least one action that follows';
  for (const b of p.then) if (!actions.includes(b)) return `${b} is not an action`;
  const w = Number(p.window);
  if (!Number.isInteger(w) || w < 1 || w > 1800) return 'Within is 1 to 30 minutes';
  if (!LINKS.some(l => l[0] === p.link)) return 'Choose a link';
  return '';
}
export function rowError(e, { acts, pats, facts, rows }) {
  if (!NAME.test(e.row)) return 'A row id is lower-case letters, digits and _';
  if (rows.some(r => r.row === e.row)) return `This rule has a row ${e.row} already`;
  if (!String(e.label || '').trim()) return 'A row needs a title';
  if (!e.subjects || !e.subjects.length) return 'Choose an action or a pattern';
  const isPat = e.subjects.some(s => pats.includes(s));
  if (isPat && e.subjects.length > 1) return 'A row is over one pattern, or over actions';
  for (const s of e.subjects) if (!acts.includes(s) && !pats.includes(s)) return `${s} is neither an action nor a pattern`;
  if (!isPat && ((e.actions || []).length || e.link || e.named)) return 'Then actions, a link and named by content are for a pattern';
  for (const f of Object.keys(e.where || {})) if (!facts.includes(f)) return `${f} is not a fact`;
  if (!SEVERITIES.includes(e.severity) || e.severity === 'off') return 'Choose a severity';
  return '';
}

// ---- the Test page ----
/**
 * One query: each call read as mv_tool_event reads it (ag_tool_extract with the names of Call and Run in
 * force, then ag_actions with all the names in force), once as it starts and once as it completes (with no
 * result), as a real call is. `calls` are { tool, input } from parseCall.
 */
export function testActionsSQL(db, calls, prompt = '') {
  const d = ident(db);
  const list = calls.flatMap((c, i) => ['tool_invoke', 'tool_complete'].map(t => `(${i + 1}, ${q(t)}, ${q(c.tool)}, ${q(c.input)})`)).join(', ');
  const conf = `(SELECT conf FROM table(${d}.agentguard_vocab_current) WHERE id = 'all' LIMIT 1)`;
  return `SELECT n, type, tool, ag_actions(type, tool, ag_tool_extract(tool, input, '', array_filter(r -> starts_with(r, 'action:call\\t') OR starts_with(r, 'action:run\\t'), conf)), ${q(prompt)}, true, '', conf) AS y
FROM (SELECT ${conf} AS conf, t.1 AS n, t.2 AS type, t.3 AS tool, t.4 AS input FROM (SELECT array_join([${list}]) AS t)) ORDER BY n, type DESC`;
}
