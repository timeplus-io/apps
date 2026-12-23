// What a viewer changed on the Settings pages and did not save yet (timeplus-io/apps#217), and the statements that save it.
// Pure: the stored rows and the changes in, a Framework with both out. A row is never deleted: what is taken away is
// switched off (a deleted row stays in the join of a running view). Every statement is refused by the server, with nothing
// written, when a row it changes is not as this page read it: someone else saved it first.
import { ident, q } from '../queries.js';
import { Framework, ACTIONS, FIXED_GROUPS, cond, looksAt } from './model.js';
import { condText, toForm, itemsOf } from './language.js';

const SEP = '\u0000';
const vkey = r => [r.kind, r.name, r.part, r.op, r.value, r.needs].join(SEP);
const KEY = { vocab: vkey, sources: r => r.kind + SEP + r.name, rules: r => r.rule_id, rulePatterns: r => r.rule_id + SEP + r.pattern };
const HOLDS = { vocab: ['gives', 'enabled'], sources: ['text', 'enabled'], rules: ['name', 'description', 'enabled'], rulePatterns: ['severity', 'label'] };
const bool = v => v !== false && v !== 0 && v !== 'false' && v !== undefined;
const KINDS = Object.keys(KEY);
const empty = () => ({ vocab: {}, sources: {}, rules: {}, rulePatterns: {} });
export const NAME = /^[a-z][a-z0-9_]{0,39}$/;
export const RULE_ID = /^[a-z][a-z0-9-]{0,31}$/;

export class Settings {
  constructor(stored = {}) { this.changed = empty(); this.fresh = []; this.action = null; this.load(stored); }

  /** The rows as they are stored now. The changes stay; one that is stored by now is none any more. */
  load(stored) {
    this.stored = stored; this.at = {};
    for (const k of KINDS) {
      this.at[k] = new Map((stored[k] || []).map(r => [KEY[k](r), k === 'rulePatterns' ? r : { ...r, enabled: bool(r.enabled) }]));
      for (const [key, d] of Object.entries(this.changed[k])) if (this.settled(k, key, d.row)) delete this.changed[k][key];
    }
    // a new sentence that is stored by now
    this.fresh = this.fresh.filter(f => { const s = this.at.sources.get(f.kind + SEP + nameIn(f.text)); return !(s && s.text === f.text); });
    if (this.action && !Object.values(this.changed.vocab).some(d => ownerOf(d.row) === this.action.name) && this.stored.vocab && this.stored.vocab.some(r => r.kind === 'label' && r.name === this.action.name && bool(r.enabled))) this.action = null;
    this.touch();
  }
  touch() { this._fw = null; this._saved = this._saved && this._savedOf === this.stored ? this._saved : null; }
  settled(k, key, row) { const s = this.at[k].get(key); return s ? HOLDS[k].every(f => String(s[f] ?? '') === String(row[f] ?? '')) : k === 'rulePatterns' ? row.severity === 'off' : !row.enabled; }

  /** The settings in force, and the same with the changes. */
  get saved() { if (!this._saved) { this._saved = new Framework(this.stored); this._savedOf = this.stored; } return this._saved; }
  get fw() {
    if (this._fw) return this._fw;
    const list = k => { const seen = new Set(), out = (this.stored[k] || []).map(r => { const key = KEY[k](r); seen.add(key); return this.changed[k][key] ? { ...r, ...this.changed[k][key].row } : r; });
      for (const [key, d] of Object.entries(this.changed[k])) if (!seen.has(key)) out.push({ ...d.row, added: true }); return out; };
    const names = new Set((this.stored.sources || []).map(s => s.name));
    const fresh = this.fresh.filter(f => { const n = nameIn(f.text); return n && !names.has(n) && names.add(n); }).map(f => ({ kind: f.kind, name: nameIn(f.text), text: f.text, version: 0, enabled: true, label: '', note: '', shipped: false, fresh: f.id }));
    return (this._fw = new Framework({ vocab: list('vocab'), sources: [...list('sources'), ...fresh], patterns: this.stored.patterns, rules: list('rules'), rulePatterns: list('rulePatterns'), action: this.action }));
  }

  // ---- a change ----
  put(k, row) {
    const key = KEY[k](row), old = this.changed[k][key], stored = this.at[k].get(key);
    if (this.settled(k, key, row)) delete this.changed[k][key];
    else this.changed[k][key] = { row: stored ? { ...stored, ...row } : row, base: old ? old.base : stored ? Number(k === 'sources' ? stored.version : stored.at) || 0 : 0 };
    this.touch();
  }
  vocab(row, on = true) {
    const { kind, name, part, op, value, gives = '', needs = '' } = row, s = this.at.vocab.get(vkey({ kind, name, part, op, value, needs }));
    this.put('vocab', { kind, name, part, op, value, needs, note: s ? s.note || '' : '', gives: on || !s ? gives : s.gives, enabled: on });
  }
  off(rows) { for (const r of rows) this.vocab(r, false); }
  /** Take one condition (`only when`) off the rows that have it: a value without any other fits always. */
  dropCondition(rows) {
    for (const r of rows) {
      this.vocab(r, false);
      if (!this.fw.vocab.some(x => ['kind', 'name', 'part', 'op', 'value'].every(f => x[f] === r[f]))) this.vocab({ ...r, needs: '' });
    }
  }
  addCondition(rows, needs) {
    for (const r of rows) { this.vocab({ ...r, needs }); if (!r.needs) this.vocab(r, false); }
  }
  /** Another value for the same rows: the old ones switched off, the new ones with the same kind and conditions. */
  replace(rows, value) { for (const r of rows) { this.vocab(r, false); this.vocab({ ...r, value }); } }

  sentence(kind, name, change) { const s = this.fw.sources.find(x => x.kind === kind && x.name === name); if (s) this.put('sources', { ...s, ...change }); }
  severity(rule, pattern, severity) {
    const has = this.fw.rulePatterns.find(r => r.rule_id === rule && r.pattern === pattern), other = this.fw.rulePatterns.find(r => r.pattern === pattern && r.label);
    this.put('rulePatterns', { rule_id: rule, pattern, severity, label: has ? has.label : other ? other.label : '' });
  }
  rule(id, change) {
    const r = this.fw.rules.find(x => x.rule_id === id); if (!r) return;
    this.put('rules', { ...r, ...change });
    // a new rule taken away again takes its patterns with it
    if (change.enabled === false && !this.at.rules.has(id)) { for (const [key, d] of Object.entries(this.changed.rulePatterns)) if (d.row.rule_id === id) delete this.changed.rulePatterns[key]; this.touch(); }
  }
  /** The text of a new sentence. A rule that lists it already follows its name. */
  setFresh(id, text) {
    const f = this.fresh.find(x => x.id === id); if (!f) return;
    const was = nameIn(f.text), now = nameIn(text); f.text = text;
    if (was && now && was !== now) for (const [key, d] of Object.entries(this.changed.rulePatterns)) if (d.row.pattern === was && !this.at.sources.has('pattern' + SEP + was)) { delete this.changed.rulePatterns[key]; this.put('rulePatterns', { ...d.row, pattern: now }); }
    this.touch();
  }
  dropFresh(id) {
    const f = this.fresh.find(x => x.id === id), name = f && nameIn(f.text); this.fresh = this.fresh.filter(x => x.id !== id);
    if (name && !this.at.sources.has('pattern' + SEP + name)) for (const [key, d] of Object.entries(this.changed.rulePatterns)) if (d.row.pattern === name) delete this.changed.rulePatterns[key];
    this.touch();
  }
  /** A new rule: its id from its name. One taken away before comes back under its id, with the patterns it had. */
  newRule(name, description) {
    const base = slug(name, '-').slice(0, 28).replace(/-+$/, ''), all = this.fw.rules, reserved = ['attention', 'settings'];
    let id = RULE_ID.test(base) && !reserved.includes(base) ? base : ('rule-' + base).slice(0, 28).replace(/-+$/, ''), n = 1;
    const root = id;
    while (all.some(r => r.rule_id === id && (r.enabled || r.shipped))) id = `${root}-${++n}`;
    const old = all.find(r => r.rule_id === id);
    this.put('rules', { rule_id: id, name, description, enabled: true, shipped: false, note: old ? old.note || '' : '' });
    return id;
  }

  // ---- a new action: rows of agentguard_vocab under a name made from its label ----
  startAction(value = null) {
    if (!this.action) { this.action = { name: 'new_action', label: '', meaning: '' }; this.touch(); }
    if (value) this.vocab({ kind: 'action', name: this.action.name, ...value });
  }
  nameAction(label, meaning) {
    const a = this.action, name = slug(label, '_').slice(0, 40).replace(/_+$/, '') || 'new_action', was = a.name;
    // a name that is taken keeps the rows apart until another is typed; actionError says so
    const taken = name !== was && (ACTIONS.some(x => x[0] === name) || (this.stored.vocab || []).some(r => bool(r.enabled) && ((r.kind === 'action' && (r.name === name || (r.part === 'group' && r.value === name))))));
    a.label = label; a.meaning = meaning; a.taken = taken ? name : '';
    const to = taken ? 'new_action' : name;
    if (to !== was) {
      const mine = Object.values(this.changed.vocab).map(d => d.row).filter(r => ownerOf(r) === was);
      for (const r of mine) delete this.changed.vocab[vkey(r)];
      a.name = to;
      for (const r of mine) this.vocab(r.kind === 'fact' ? { ...r, needs: to } : { ...r, name: to }, r.enabled);
    }
    if (!taken) this.labelAction(to, label, meaning);
    this.touch();
  }
  /** The name and meaning the pages show for an action of this workspace: rows of kind label, which no view reads. */
  labelAction(name, label, meaning) {
    this.vocab({ kind: 'label', name, part: 'name', op: '', value: '', gives: label, needs: '' }, !!label);
    this.vocab({ kind: 'label', name, part: 'meaning', op: '', value: '', gives: meaning, needs: '' }, !!meaning);
  }
  dropAction(name) {
    for (const [key, d] of Object.entries(this.changed.vocab)) if (ownerOf(d.row) === name) delete this.changed.vocab[key];
    this.touch();
    if (this.action && this.action.name === name) { this.action = null; this.touch(); return; }
    this.off([...this.fw.vocab, ...this.fw.labels].filter(r => ownerOf(r) === name));
  }
  get actionError() {
    const a = this.action; if (!a) return '';
    if (a.taken) return `There is an action or a group ${a.taken} already. Choose another name.`;
    if (!a.label.trim()) return 'Give the action a name.';
    if (!/^[a-z]/.test(a.name) || !NAME.test(a.name)) return 'A name starts with a letter, a to z.';
    if (/[\u0000-\u001f\u007f]/.test(a.label + a.meaning)) return 'A name holds no tab and no line break.';
    if (!this.fw.vocab.some(r => r.kind === 'action' && r.name === a.name && r.op !== '')) return 'Say what the action is recognised by: add one value at least.';
    return '';
  }

  // ---- keeping and dropping ----
  get dirty() { return !!(KINDS.some(k => Object.keys(this.changed[k]).length) || this.fresh.some(f => f.text !== f.start) || this.action && (this.action.label || Object.values(this.changed.vocab).some(d => ownerOf(d.row) === this.action.name))); }
  discard() { this.changed = empty(); this.fresh = []; this.action = null; this.touch(); }
  dump() { return JSON.stringify({ v: 1, changed: this.changed, fresh: this.fresh, action: this.action }); }
  /** The changes of an earlier visit of this tab, over the rows as they are stored now. */
  restore(text) {
    let d; try { d = JSON.parse(text); } catch { return false; }
    if (!d || d.v !== 1 || !d.changed || !KINDS.every(k => d.changed[k] && typeof d.changed[k] === 'object') || !Array.isArray(d.fresh)) return false;
    this.changed = d.changed; this.fresh = d.fresh; this.action = d.action; this.load(this.stored); return this.dirty;
  }
  /** What someone else saved is taken as the base of the changes: the next save is over it. */
  rebase() { for (const k of KINDS) for (const [key, d] of Object.entries(this.changed[k])) { const s = this.at[k].get(key); d.base = s ? Number(k === 'sources' ? s.version : s.at) || 0 : 0; } }
  /** The changes that no longer fit what is stored: [kind, stored row]. */
  conflicts() { return KINDS.flatMap(k => Object.entries(this.changed[k]).filter(([key, d]) => { const s = this.at[k].get(key); return d.base !== (s ? Number(k === 'sources' ? s.version : s.at) || 0 : 0); }).map(([key]) => [k, this.at[k].get(key) || null])); }

  // ---- what changed, in words: [{ page, parts: [text or { b }] }] ----
  /** `bad(kind, name)`: why a sentence cannot be saved, or ''. */
  changes(bad = () => '') {
    const out = [], say = (page, ...parts) => out.push({ page, parts: parts.filter(p => p !== '') }), stored = this.saved, now = this.fw;
    const label = n => (now.actions().find(a => a.name === n) || stored.actions().find(a => a.name === n) || { label: n }).label, B = b => ({ b });
    // actions: one sentence an action
    const by = new Map();
    for (const d of Object.values(this.changed.vocab)) { const o = ownerOf(d.row) || now.home(d.row); (by.get(o) || by.set(o, []).get(o)).push(d.row); }
    if (this.action && !by.has(this.action.name)) by.set(this.action.name, []);
    for (const [name, rows] of by) {
      const values = new Map();
      for (const r of rows.filter(r => r.kind !== 'label')) {
        const known = r.kind === 'action' && r.part === 'known', what = r.kind === 'fact' ? 'fact ' + r.name : known ? 'known ' + r.value : r.part === 'group' ? 'group ' + r.value : r.part === 'target' ? 'target' : r.part === 'not' ? 'exception ' + cond(r.value) : [r.part, r.op, r.value].join(' ');
        const text = r.kind === 'fact' ? r.name : r.part === 'target' ? (r.value ? looksAt(r.value) : '') : r.part === 'not' ? cond(r.value) : r.op === 'any' ? looksAt(r.part) : r.value;
        const v = values.get(what) || values.set(what, { text, type: r.kind === 'fact' ? 'fact' : known ? 'known' : r.part === 'group' ? 'group' : r.part === 'target' ? 'target' : r.part === 'not' ? 'exception' : 'value', on: 0, off: 0 }).get(what);
        v[r.enabled ? 'on' : 'off']++; if (r.enabled && v.type === 'target') v.text = looksAt(r.value);
      }
      const all = [...values.values()], short = t => t.length > 60 ? t.slice(0, 60) + '…' : t;
      if (this.action && this.action.name === name) {
        const err = this.actionError, facts = all.filter(v => v.type === 'fact').map(v => v.text), named = this.action.label || 'New action';
        if (err) say('actions', 'action ', B(named), ' is not saved: ' + err.charAt(0).toLowerCase() + err.slice(1).replace(/\.$/, ''));
        else say('actions', 'action ', B(named), ' added', ...(facts.length ? [facts.length > 1 ? ', with facts ' : ', with fact ', ...facts.flatMap((f, i) => [i ? (i === facts.length - 1 ? ' and ' : ', ') : '', B(f)])] : []));
        continue;
      }
      if (!all.length) { if (rows.length) say('actions', 'action ', B(label(name)), now.vocab.some(r => r.kind === 'action' && r.name === name) ? ' renamed' : ' removed'); continue; }
      if (!now.vocab.some(r => r.kind === 'action' && r.name === name) && stored.vocab.some(r => r.kind === 'action' && r.name === name)) { say('actions', 'action ', B(label(name)), ' removed'); continue; }
      const place = v => v.type === 'known' ? 'Known' : label(name);
      for (const type of ['known', 'value', 'fact', 'group', 'exception', 'target']) for (const [how, pick, link] of [['added', v => v.on && !v.off, 'to'], ['removed', v => v.off && !v.on, 'from'], ['changed', v => v.on && v.off, 'in']]) {
        const some = all.filter(v => v.type === type && pick(v)); if (!some.length) continue;
        if (type === 'target') { say('actions', 'the target of ', B(label(name)), how === 'removed' ? ' is automatic' : ` set to ${some[0].text}`); continue; }
        const word = type === 'fact' ? 'fact ' : type === 'group' ? 'group ' : type === 'exception' ? 'not when ' : '';
        say('actions', word, ...some.slice(0, 5).flatMap((v, i) => [i ? ', ' : '', B(short(v.text))]), some.length > 5 ? ` and ${some.length - 5} more` : '', ` ${how} ${link} ${place(some[0])}`);
      }
    }
    // patterns and names
    for (const f of this.fresh.filter(f => f.text !== f.start)) { const n = nameIn(f.text), e = bad(f.id), what = f.kind === 'pattern' ? 'pattern ' : 'name ';
      if (e) say('patterns', ...(n ? [B(n)] : [`the new ${what.trim()}`]), ' has an error and is not saved'); else say('patterns', what, B(n), ' added'); }
    for (const d of Object.values(this.changed.sources)) {
      const r = d.row, s = this.at.sources.get(KEY.sources(r)), what = r.kind === 'pattern' ? 'pattern ' : 'name ';
      if (bad(`${r.kind}:${r.name}`)) say('patterns', B(r.name), ' has an error and is not saved');
      else say('patterns', what, B(r.name), s && s.text !== r.text ? ' changed' : '', s && s.enabled !== r.enabled ? (s.text !== r.text ? ' and ' : ' ') + (r.kind === 'define' ? (r.enabled ? 'put back' : 'removed') : r.enabled ? 'switched on' : 'switched off') : '');
    }
    // rules
    const SEV = { critical: 'Critical', warning: 'Warning', info: 'Info', off: 'Off' }, rule = id => (now.rules.find(r => r.rule_id === id) || { name: id }).name;
    for (const d of Object.values(this.changed.rules)) { const s = this.at.rules.get(d.row.rule_id);
      say('rules', 'rule ', B(d.row.name), !s || (!s.enabled && d.row.enabled) ? ' added' : !d.row.enabled ? ' removed' : s.name !== d.row.name ? ` renamed, it was ${s.name}` : ' has a new description'); }
    for (const d of Object.values(this.changed.rulePatterns)) { const r = d.row, s = this.at.rulePatterns.get(KEY.rulePatterns(r)), was = s && s.severity !== 'off';
      if (r.severity === 'off') say('rules', B(r.pattern), ` in ${rule(r.rule_id)} set to Off`);
      else if (was) say('rules', B(r.pattern), ` in ${rule(r.rule_id)} set to ${SEV[r.severity]}`);
      else say('rules', B(r.pattern), ` added to ${rule(r.rule_id)} as ${SEV[r.severity]}`); }
    return out;
  }

  /** The rows a save writes, without what has an error. */
  ready(bad = () => '') {
    const mine = this.action && this.actionError ? this.action.name : null, out = {
      vocab: Object.values(this.changed.vocab).filter(d => !mine || ownerOf(d.row) !== mine),
      sources: [...Object.values(this.changed.sources).filter(d => !bad(`${d.row.kind}:${d.row.name}`)), ...this.fresh.filter(f => f.text !== f.start && !bad(f.id)).map(f => ({ base: 0, row: { kind: f.kind, name: nameIn(f.text), text: f.text, enabled: true, label: '', note: '', shipped: false } }))],
      rules: Object.values(this.changed.rules) };
    const patterns = new Set([...(this.stored.sources || []).filter(s => s.kind === 'pattern').map(s => s.name), ...out.sources.map(d => d.row.name)]);
    out.rulePatterns = Object.values(this.changed.rulePatterns).filter(d => patterns.has(d.row.pattern));
    return out;
  }
}
/** The action a row belongs to, or '' when it is a list every action reads. */
export const ownerOf = r => ['action', 'label'].includes(r.kind) ? r.name : r.kind === 'fact' ? r.needs : '';
/** The name a sentence gives itself. */
export const nameIn = text => { const m = /^\s*(?:#[^\n]*\n\s*)*(?:PATTERN|DEFINE)\s+([^\s:]+)\s*:/i.exec(text); return m && NAME.test(m[1]) ? m[1] : ''; };
export const slug = (s, sep) => String(s).normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, sep).replace(new RegExp(`^[${sep}]+|[${sep}]+$`, 'g'), '');

// ---- is what was typed a value? ----
/** What is wrong with a value of a row, or ''. The pattern is checked as ag_fit and ag_scan read it: a JavaScript regular expression, (?i) in front ignores capitals. */
export function valueError({ kind = 'action', part = '', op = '', value = '' }) {
  if (op === 'any') return '';
  if (!String(value).trim()) return 'Type a value first.';
  if (/[\u0000-\u001f\u007f\u0085\u2028\u2029]/.test(value)) return 'A value holds no tab and no line break.';
  if (value.length > 4000) return 'A value has at most 4,000 characters.';
  if (op === 'matches' || op === 'finds' || part === 'mcp_name') {
    let re; const i = value.startsWith('(?i)'), body = i ? value.slice(4) : value;
    if (!body) return 'Type a pattern after (?i).';
    try { re = new RegExp(body, i ? 'i' : ''); } catch (e) { return 'Not a regular expression: ' + String(e.message).replace(/^Invalid regular expression: /, ''); }
    if (part === 'mcp_name' && new RegExp(re.source + '|').exec('').length < 3) return 'The pattern needs two groups: the server, then the tool.';
  }
  if (part === 'program' && /[\s/\\]/.test(value)) return 'A program is one word, without its path: xurl';
  if (op === 'min_entropy' && !(Number(value) > 0)) return 'A number, such as 3.5';
  if (kind === 'call' && part !== 'mcp_name' && /\s/.test(value)) return 'The name of an argument has no space.';
  return '';
}
/** A condition of a row, `fact = value`, as it is stored. Throws what is wrong with it. */
export function needsOf(text) {
  const m = /^\s*([a-z][a-z0-9_]*)\s*=\s*(.+?)\s*$/.exec(text), v = valueError({ value: text });
  if (v && text.trim()) throw new Error(v);
  if (!m) throw new Error(/!=/.test(text) ? 'Only fact = value works here.' : 'Write it as fact = value, such as data = yes');
  return `${m[1]}=${m[2]}`;
}
/** The names ag_compile checks a sentence against: 'action:fetch', 'group:risky', 'fact:host'. */
export function namesOf(fw, viewFacts) {
  const A = fw.vocab.filter(r => r.kind === 'action');
  return [...new Set([...ACTIONS.map(a => 'action:' + a[0]), ...A.map(r => 'action:' + r.name), ...A.filter(r => r.part === 'group').map(r => 'group:' + r.value), ...FIXED_GROUPS.map(g => 'group:' + g),
    ...fw.vocab.filter(r => r.kind === 'fact').map(r => 'fact:' + r.name), ...viewFacts.map(f => 'fact:' + f)])];
}
/** The patterns that use a name (an action, a group or a DEFINE). */
export const usedBy = (fw, names) => fw.sources.filter(s => { if (!s.enabled) return false; try { const f = toForm(s.text); return [...f.patterns.flatMap(p => itemsOf(p.steps)), ...f.defines.map(d => d.item)].some(i => names.includes(i.action)); } catch { return false; } }).map(s => s.name);
export { condText };

// ---- the statements ----
const S = db => `${ident(db)}.agentguard_`;
const lit = v => typeof v === 'boolean' ? String(v) : typeof v === 'number' ? String(Math.trunc(v)) : q(v);
const tuple = vs => `(${vs.map(lit).join(', ')})`;
const LATE = { vocab: 'someone else changed these definitions: load them again', rules: 'someone else changed this rule: load it again', rulePatterns: 'someone else changed the patterns of this rule: load them again', sources: 'someone else saved this pattern: load it again' };
// the rows a statement changes are as this page read them: as many stored as it knew, each as it was
const guard = (table, cols, stamp, all, late) => {
  const old = all.filter(d => d.base), key = d => cols.map(c => d.row[c]);
  return { withs: `(SELECT count() FROM table(${table}) WHERE (${cols.join(', ')}) IN [${all.map(d => tuple(key(d))).join(', ')}]) AS stored,
     ${old.length ? `(SELECT count() FROM table(${table}) WHERE (${cols.join(', ')}, ${stamp}) IN [${old.map(d => `(${key(d).map(lit).join(', ')}, to_int64(${lit(d.base)}))`).join(', ')}])` : 'to_uint64(0)'} AS same`,
    where: `throw_if(stored != ${old.length} OR same != ${old.length}, ${q(late)}) = 0` };
};
const insert = (db, table, key, cols, k, all) => {
  const t = S(db) + table, g = guard(t, key, 'to_unix_timestamp64_milli(updated_at)', all, LATE[k]);
  return `INSERT INTO ${t} (${cols.join(', ')}, updated_by, updated_at)
WITH ${g.withs}
SELECT ${cols.map((_, i) => `s.${i + 1}`).join(', ')}, 'console', now64(3)
FROM (SELECT array_join([${all.map(d => tuple(cols.map(c => d.row[c] ?? ''))).join(', ')}]) AS s)
WHERE ${g.where}`;
};
export const saveVocabSQL = (db, all) => insert(db, 'vocab', ['kind', 'name', 'part', 'op', 'value', 'needs'], ['kind', 'name', 'part', 'op', 'value', 'gives', 'needs', 'enabled', 'note'], 'vocab', all);
export const saveRulesSQL = (db, all) => insert(db, 'rule', ['rule_id'], ['rule_id', 'name', 'description', 'enabled', 'shipped', 'note'], 'rules', all);
export const saveRulePatternsSQL = (db, all) => insert(db, 'rule_pattern', ['rule_id', 'pattern'], ['rule_id', 'pattern', 'severity', 'label'], 'rulePatterns', all);

const NONE = "cast([], 'array(string)')", COMPILES = (text, defines) => `json_extract_bool(ag_compile(${text}, ${defines}, ${NONE}), 'ok')`;
/** The check of #217: ag_compile of one sentence, on the server. `defines` are the saved ones with the changes of this page. */
export const checkSQL = (kind, text, defines, known) => `SELECT ag_compile(${q(kind === 'define' ? `${text}\nPATTERN this_name:\n  ${nameIn(text) || 'any'}` : text)}, ${q(defines)}, [${known.map(q).join(', ')}]) AS answer`;
/** The save of #217 for all changed sentences at once: refused when one does not compile, when another pattern would not
 *  compile with the names as they will be, or when someone else saved one first. */
export function saveSourcesSQL(db, all) {
  const t = S(db) + 'pattern_source', cols = ['kind', 'name', 'text', 'version', 'enabled', 'label', 'note', 'shipped'], g = guard(t, ['kind', 'name'], 'to_int64(version)', all, LATE.sources);
  const define = all.filter(d => d.row.kind === 'define'), names = l => `[${l.map(d => q(d.row.name)).join(', ')}]`, on = define.filter(d => d.row.enabled);
  const list = `SELECT text FROM table(${t}) WHERE kind = 'define' AND enabled${define.length ? ` AND NOT has(${names(define)}, name)` : ''}` + (on.length ? ` UNION ALL SELECT array_join([${on.map(d => q(d.row.text)).join(', ')}]) AS text` : '');
  const mine = all.filter(d => d.row.kind === 'pattern');
  return `INSERT INTO ${t} (${cols.join(', ')}, updated_by, updated_at)
WITH (SELECT array_string_concat(group_array(text), '\\n') FROM (${list})) AS defines,
     ${g.withs}${define.length ? `,
     (SELECT count_if(NOT ${COMPILES('text', 'defines')}) FROM table(${t}) WHERE kind = 'pattern' AND enabled${mine.length ? ` AND NOT has(${names(mine)}, name)` : ''}) AS broken` : ''}
SELECT s.1, s.2, s.3, to_uint32(s.4), s.5, s.6, s.7, s.8, 'console', now64(3)
FROM (SELECT array_join([${all.map(d => tuple(cols.map(c => c === 'version' ? d.base + 1 : d.row[c] ?? (c === 'shipped' ? false : '')))).join(', ')}]) AS s)
WHERE throw_if(s.5 AND NOT ${COMPILES('s.3', 'defines')}, 'the pattern does not compile: run the check to see why') = 0
  AND ${g.where}${define.length ? `
  AND throw_if(broken > 0, 'another pattern does not compile with this name') = 0` : ''}`;
}
/** rules/rebuild.sql (a unit test compares them): every saved pattern compiled, its rows written, the rows no longer made switched off. */
export const rebuildSQL = db => { const D = ident(db); return `INSERT INTO ${D}.agentguard_pattern (pattern, from_state, to_state, final, action, needs, within_s, link, enabled)
WITH (SELECT throw_if(count_if(NOT json_extract_bool(answer, 'ok')) > 0, 'a saved pattern does not compile: read v_pattern_compiled') FROM ${D}.v_pattern_compiled) AS guard
SELECT pattern, from_state, to_state, final, action, needs, within_s, link, true AS enabled FROM ${D}.v_pattern_rows
UNION ALL
SELECT p.pattern, p.from_state, p.to_state, p.final, p.action, p.needs, p.within_s, p.link, false AS enabled
FROM (SELECT pattern, from_state, to_state, final, action, needs, within_s, link, enabled AS was_on FROM table(${D}.agentguard_pattern)) AS p
WHERE p.was_on
  AND p.pattern IN (SELECT name FROM table(${D}.agentguard_pattern_source) WHERE kind = 'pattern')
  AND (p.pattern, p.from_state, p.to_state, p.action) NOT IN (SELECT pattern, from_state, to_state, action FROM ${D}.v_pattern_rows)`; };
export const compiledSQL = db => `SELECT pattern, from_state, to_state, final, action, needs, within_s, link FROM ${ident(db)}.v_pattern_rows`;
/** Are the rows in force those the saved sentences compile to? A pattern with no sentence (rows put in by hand) is left out. */
export function rebuilt(rows, compiled, sources) {
  const mine = new Set(sources.filter(s => s.kind === 'pattern').map(s => s.name)), key = r => JSON.stringify([r.pattern, Number(r.from_state), Number(r.to_state), bool(r.final), r.action, r.needs, Number(r.within_s), r.link]);
  return JSON.stringify(rows.filter(r => bool(r.enabled) && mine.has(r.pattern)).map(key).sort()) === JSON.stringify(compiled.map(key).sort());
}

/** The roll-up the running views read. */
export const rollupSQL = db => `SELECT fit, scan, parse, about, known, to_unix_timestamp64_milli(updated_at) AS at FROM table(${S(db)}vocab_current)`;
/** Does the roll-up hold these rows as they were saved? `after`: when they were written. */
export function inRollup(roll, rows, after) {
  if (!roll || Number(roll.at) < after) return false;
  const T = '\t', fit = new Set(String(roll.fit).split('\n')), scan = new Set(String(roll.scan).split('\n')), parse = new Set(roll.parse), about = new Set(roll.about), known = new Set(roll.known);
  return rows.every(r => {
    if (r.kind === 'label') return true;
    if (r.kind === 'action' && r.op === '' && r.part === 'known') return known.has(r.value) || !r.enabled;      // a name taken off Known can still be there for an action
    const has = r.kind === 'action' && r.op === '' ? about.has([r.name, r.part, r.value].join(T)) : r.kind === 'call' ? parse.has(['action:call', r.value, r.part, ''].join(T))
      : ['install', 'secret'].includes(r.kind) ? scan.has([r.name, r.part, r.op, r.value, r.gives].join(T)) : fit.has([r.kind, r.name, r.part, r.op, r.value, r.gives, r.needs].join(T));
    return has === r.enabled;
  });
}
/** The message of the server in a few words: `code: 395, message: someone else …: while executing …`. */
export const said = e => { const m = String((e && e.message) || e), x = /(someone else [^:]+: load (?:it|them) again|the pattern does not compile|another pattern does not compile with this name|a saved pattern does not compile)/.exec(m); return x ? x[1] : m.replace(/^code: \d+, message: /, '').split(': while executing')[0].slice(0, 300); };
export const isLate = e => /someone else/.test(said(e));
