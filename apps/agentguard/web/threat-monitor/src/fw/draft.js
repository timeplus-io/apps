// What a viewer changed in the rules and did not save yet (timeplus-io/apps#217), and the statements that save it.
// Pure: the stored rows and the changes in, a Framework with both out. A row is never deleted: what is taken away is
// switched off (a deleted row stays in the join of a running view). Every statement is refused by the server, with nothing
// written, when a row it changes is not as this page read it: someone else saved it first.
import { ident, q } from '../queries.js';
import { Framework, ACTIONS, FIXED_GROUPS, cond, looksAt, idOf } from './model.js';
import { condText, toForm, itemsOf, lastItems, patternText, defineText, noComments, hasComments } from './language.js';
import { isLeftOut } from './sentence.js';

const SEP = '\u0000';
export const vkey = r => [r.kind, r.name, r.part, r.op, r.value, r.needs].join(SEP);
const KEY = { vocab: vkey, sources: r => r.kind + SEP + r.name, rules: r => r.rule_id, rulePatterns: r => r.rule_id + SEP + r.pattern };
const HOLDS = { vocab: ['gives', 'enabled'], sources: ['text', 'enabled', 'note', 'label'], rules: ['name', 'description', 'enabled'], rulePatterns: ['severity', 'label'] };
const bool = v => v !== false && v !== 0 && v !== 'false' && v !== undefined;
const KINDS = Object.keys(KEY);
const empty = () => ({ vocab: {}, sources: {}, rules: {}, rulePatterns: {} });
export const NAME = /^[a-z][a-z0-9_]{0,39}$/;
export const RULE_ID = /^[a-z][a-z0-9-]{0,31}$/;

export class Settings {
  constructor(stored = {}) { this.changed = empty(); this.made = {}; this.says = {}; this.load(stored); }

  /** The rows as they are stored now. The changes stay; one that is stored by now is none any more. */
  load(stored) {
    this.stored = stored; this.at = {};
    for (const k of KINDS) {
      this.at[k] = new Map((stored[k] || []).map(r => [KEY[k](r), k === 'rulePatterns' ? r : { ...r, enabled: bool(r.enabled) }]));
      for (const [key, d] of Object.entries(this.changed[k])) if (this.settled(k, key, d.row)) delete this.changed[k][key];
    }
    for (const name of Object.keys(this.says)) if (!this.changed.sources['pattern' + SEP + name]) delete this.says[name];
    for (const name of Object.keys(this.made)) if (!this.touched(name)) delete this.made[name];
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
    return (this._fw = new Framework({ vocab: list('vocab'), sources: list('sources'), patterns: this.stored.patterns, rules: list('rules'), rulePatterns: list('rulePatterns'), order: this.stored.rulePatterns }));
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

  /** Another text for a pattern or a name. What is written down of a pattern (its note) goes with a text it no longer fits,
   *  and comes back with the text it was written for: the page then says the pattern by its steps. A name added in this
   *  rule only (split) stays what is written, as it would in the shared action. */
  sentence(kind, name, change) {
    const s = this.fw.sources.find(x => x.kind === kind && x.name === name), was = this.at.sources.get(kind + SEP + name); if (!s) return;
    this.put('sources', { ...s, note: 'text' in change ? ([s, was].find(x => x && x.note && stillSaid(x.text, change.text)) || {}).note || '' : s.note, ...change });
    if (!this.changed.sources[kind + SEP + name]) delete this.says[name];      // back to what is stored: nothing is said of it
  }
  /** The severity of a pattern in a rule, which puts it in the rule. One that is Off stays in it: its row keeps a label, if
   *  only the id of the pattern, by which a row that was taken out is told apart. */
  severity(rule, pattern, severity) {
    const has = this.row(rule, pattern), other = this.fw.rulePatterns.find(r => r.pattern === pattern && r.label && r.label !== pattern), s = this.fw.source(pattern);
    const label = (has && has.label) || (other && (s && s.shipped || !has) ? other.label : '');
    this.put('rulePatterns', { rule_id: rule, pattern, severity, label: severity === 'off' ? label || pattern : label === pattern ? '' : label });
  }
  row(rule, pattern) { return this.fw.rulePatterns.find(r => r.rule_id === rule && r.pattern === pattern); }
  /** Taken out of a rule. The row stays, switched off and without a label. A pattern that was never saved goes with it. */
  takeOut(rule, pattern) {
    this.put('rulePatterns', { rule_id: rule, pattern, severity: 'off', label: '' });
    if (!this.at.sources.has('pattern' + SEP + pattern) && !this.fw.rulesOf(pattern).length) { delete this.changed.sources['pattern' + SEP + pattern]; delete this.says[pattern]; this.touch(); }
    this.tidy();
  }
  /** The name a rule gives a pattern: its label in that rule. */
  rename(rule, pattern, label) { const r = this.row(rule, pattern); if (r) this.put('rulePatterns', { ...r, label: label || (r.severity === 'off' ? pattern : '') }); }
  rule(id, change) {
    const r = this.fw.rules.find(x => x.rule_id === id); if (!r) return;
    this.put('rules', { ...r, ...change });
    // a new rule taken away again takes its patterns with it
    if (change.enabled === false && !this.at.rules.has(id)) this.forget(id);
  }
  forget(id) { for (const k of ['rules', 'rulePatterns']) for (const [key, d] of Object.entries(this.changed[k])) if (d.row.rule_id === id) delete this.changed[k][key]; this.touch(); this.tidy(); }
  /** New actions that no pattern asks for any more, and were never saved, are dropped with their names. */
  tidy() {
    const asked = new Set(this.fw.sources.filter(s => s.kind === 'pattern').flatMap(s => [...this.fw.asksFor(s.name)])), was = new Set((this.stored.vocab || []).map(ownerOf));
    let n = 0; for (const [key, d] of Object.entries(this.changed.vocab)) { const o = ownerOf(d.row); if (d.row.kind === 'action' && o && !was.has(o) && !ACTIONS.some(a => a[0] === o) && !asked.has(o)) { delete this.changed.vocab[key]; n++; } }
    if (n) this.touch();
  }
  copyRule(id, name) {
    const r = this.fw.ruleList().find(x => x.id === id), to = this.newRule(name, r.written), rows = this.fw.rulePatterns.filter(p => p.rule_id === id);
    for (const p of r.patterns) this.put('rulePatterns', { ...rows.find(x => x.pattern === p.pattern), rule_id: to });
    return to;
  }
  /** A new rule: its id from its name. The id of a rule that was taken away is not used again: its rows are still stored. */
  newRule(name, description, also = []) {
    const base = slug(name, '-').slice(0, 28).replace(/-+$/, ''), all = [...this.fw.rules, ...also], reserved = ['attention', 'settings', 'new'];
    let id = RULE_ID.test(base) && !reserved.includes(base) ? base : ('rule-' + base).slice(0, 28).replace(/-+$/, ''), n = 1;
    const root = id;
    while (all.some(r => r.rule_id === id)) id = `${root}-${++n}`;
    this.put('rules', { rule_id: id, name, description, enabled: true, shipped: false, note: '' });
    return id;
  }

  // ---- actions of this workspace and new patterns ----
  /** A free id: not that of an action, a group, a name or a pattern, also not one that is written on another page
   *  (`also`) or was used before, as switched-off rows stay stored. */
  freeId(first, also = []) {
    const taken = new Set([...ACTIONS.map(a => a[0]), ...FIXED_GROUPS, ...[this.stored, ...also.map(o => o.stored)].flatMap(st => [...(st.vocab || []).flatMap(r => [r.name, r.part === 'group' ? r.value : '']), ...(st.sources || []).map(r => r.name)]),
      ...[this, ...also].flatMap(o => [...Object.values(o.changed.vocab).map(d => d.row.name), ...Object.values(o.changed.sources).map(d => d.row.name)])]);
    const base = idOf(first); let id = base, n = 1; while (taken.has(id) || RESERVED.test(id)) id = `${base}_${++n}`; return id;
  }
  /** One action from the names that were typed: [{ part, op, value, gives }]. The id is made from the first and stays. */
  newAction(names, also) { const id = this.freeId(names[0].value, also); this.addNames(id, names); return id; }
  addNames(action, names) { for (const n of names) this.vocab({ kind: 'action', name: action, part: n.part, op: n.op, value: n.value, gives: n.gives || '' }); }
  /** A pattern of one step, in a rule. Returns its id. */
  newPattern(rule, action, severity = 'warning', also) {
    const id = this.freeId(action, also);
    this.put('sources', { kind: 'pattern', name: id, text: `PATTERN ${id}:\n  ${action}`, enabled: true, label: '', note: '', shipped: false }); this.severity(rule, id, severity); return id;
  }

  // ---- shared or not ----
  /** The rows changed of an action, without its name and meaning. */
  touched(action) { const l = Object.values(this.changed.vocab).filter(d => d.row.kind !== 'label' && ownerOf(d.row) === action); return l.length ? l : null; }
  /** What the changes reach outside the rule they were made in: [{ what: 'action' | 'pattern', name, rules, from, own }].
   *  `rules` are all the rules that use it, before or after the change; `from` the place it was changed in, or null. */
  wide() {
    const out = [], all = (now, was) => [...new Map([...was, ...now].map(r => [r.id, r])).values()].map(({ id, name }) => ({ id, name }));
    for (const name of new Set(Object.values(this.changed.vocab).filter(d => d.row.kind !== 'label').map(d => ownerOf(d.row)).filter(Boolean))) {
      const rules = all(this.fw.uses(name), this.saved.uses(name)); if (rules.length > 1 || (rules.length && !this.made[name])) out.push({ what: 'action', name, rules, from: this.made[name] || null, own: !ACTIONS.some(a => a[0] === name) });
    }
    for (const d of Object.values(this.changed.sources)) if (d.row.kind === 'pattern' && this.at.sources.has(KEY.sources(d.row))) {
      const rules = all(this.fw.rulesOf(d.row.name), this.saved.rulesOf(d.row.name)); if (rules.length > 1) out.push({ what: 'pattern', name: d.row.name, rules, from: this.made['pattern ' + d.row.name] || null });
    }
    return out;
  }
  /** Can a wide change be kept to the rule it was made in? A name is, by an action beside the one that is shared; a
   *  definition of a shipped action changed in another way is not, nor a name in ALL(…), where no "or" fits. */
  canSplit(w) {
    if (!w.from) return false;
    const f = this.fw.form(w.from.pattern || w.name); if (w.what === 'pattern') return !!f;
    if (w.own) return true;
    return !!f && this.touched(w.name).every(d => d.row.kind === 'action' && d.row.op && d.row.enabled) && altsWith(f.steps, w.name).length > 0;
  }
  /** "Only in this rule": what is shared goes back to what is stored, and the rule gets its own. A name added to a shipped
   *  action becomes an action of the rule, joined with "or" and never a copy of the list; an own action or a pattern is
   *  copied with its change. Returns where a pattern went: { old id: new id }. */
  split(rule, also) {
    const moved = {}, mine = w => w.from && w.from.rule === rule && this.canSplit(w), back = action => { const l = this.touched(action) || []; for (const d of l) delete this.changed.vocab[vkey(d.row)]; this.touch(); return l.map(d => d.row); };
    const write = (pattern, change) => { const s = this.fw.source(pattern), file = toForm(s.text); change(file.patterns[0]); this.sentence('pattern', pattern, { text: fileText(file), note: s.note || '' }); this.made['pattern ' + pattern] = { rule, pattern }; };
    for (const w of this.wide().filter(w => w.what === 'action' && mine(w))) {
      if (w.own) {
        const now = [...this.fw.vocab, ...this.fw.labels].filter(r => ownerOf(r) === w.name), id = this.freeId(w.name.replace(/_\d+$/, ''), also); back(w.name);
        for (const r of now) this.vocab(r.kind === 'fact' ? { ...r, needs: id } : { ...r, name: id });
        for (const p of this.fw.ruleList().find(r => r.id === rule).patterns) if (this.fw.asksFor(p.pattern).has(w.name) && this.fw.form(p.pattern)) write(p.pattern, f => { for (const i of itemsOf(f.steps)) if (i.action === w.name) i.action = id; });
      } else {
        const rows = back(w.name), own = this.fw.actions().filter(a => !a.shipped);
        write(w.from.pattern, f => {
          const [alts, at] = altsWith(f.steps, w.name)[0], mate = alts.find(x => plainAct(x) && own.some(a => a.name === x.action) && this.fw.uses(x.action).every(r => r.id === rule));
          if (mate) this.addNames(mate.action, rows); else alts.splice(at + 1, 0, { kind: 'action', action: this.newAction(rows, also), label: '', where: [], times: 1, times_within: '' });
        });
      }
      delete this.made[w.name];
    }
    for (const w of this.wide().filter(w => w.what === 'pattern' && mine(w))) {
      const s = this.fw.source(w.name), row = this.row(rule, w.name), name = this.fw.patternName(w.name, rule), id = this.freeId(`${w.name}_${rule}`.slice(0, 34), also), says = this.says[w.name], file = toForm(s.text); file.patterns[0].name = id;
      delete this.changed.sources[KEY.sources(s)]; delete this.says[w.name]; delete this.made['pattern ' + w.name]; this.touch();
      this.put('sources', { kind: 'pattern', name: id, text: hasNotes(s.text) ? s.text.replace(/(\bPATTERN\s+)[^\s:]+/i, `$1${id}`) : fileText(file), enabled: true, label: '', note: s.note || '', shipped: false });
      this.takeOut(rule, w.name); this.put('rulePatterns', { rule_id: rule, pattern: id, severity: row.severity, label: row.label && row.label !== w.name ? row.label : s.shipped ? name : row.severity === 'off' ? id : '' });
      if (says) this.says[id] = says; moved[w.name] = id;
    }
    return moved;
  }
  /** The name and meaning the pages show for an action of this workspace: rows of kind label, which no view reads. */
  labelAction(name, label, meaning) {
    this.vocab({ kind: 'label', name, part: 'name', op: '', value: '', gives: label, needs: '' }, !!label);
    this.vocab({ kind: 'label', name, part: 'meaning', op: '', value: '', gives: meaning, needs: '' }, !!meaning);
  }
  dropAction(name) {
    for (const [key, d] of Object.entries(this.changed.vocab)) if (ownerOf(d.row) === name) delete this.changed.vocab[key];
    this.touch();
    this.off([...this.fw.vocab, ...this.fw.labels].filter(r => ownerOf(r) === name));
  }
  // ---- keeping and dropping ----
  get dirty() { return !!(KINDS.some(k => Object.keys(this.changed[k]).length) ); }
  discard() { this.changed = empty(); this.made = {}; this.says = {}; this.touch(); }
  dump() { return JSON.stringify({ v: 2, changed: this.changed, made: this.made, says: this.says }); }
  /** The changes of an earlier visit of this tab, over the rows as they are stored now. */
  restore(text) {
    let d; try { d = JSON.parse(text); } catch { return false; }
    if (!d || d.v !== 2 || !d.changed || !KINDS.every(k => d.changed[k] && typeof d.changed[k] === 'object') || !d.made || !d.says) return false;
    this.changed = d.changed; this.made = d.made; this.says = d.says; this.load(this.stored); return this.dirty;
  }
  /** What someone else saved is taken as the base of the changes: the next save is over it. */
  rebase() { for (const k of KINDS) for (const [key, d] of Object.entries(this.changed[k])) { const s = this.at[k].get(key); d.base = s ? Number(k === 'sources' ? s.version : s.at) || 0 : 0; } }
  /** The changes that no longer fit what is stored: [kind, stored row]. */
  conflicts() { return KINDS.flatMap(k => Object.entries(this.changed[k]).filter(([key, d]) => { const s = this.at[k].get(key); return d.base !== (s ? Number(k === 'sources' ? s.version : s.at) || 0 : 0); }).map(([key]) => [k, this.at[k].get(key) || null])); }

  // ---- what changed, in words: [[text or { b }]] ----
  /** `bad(kind, name)`: why a sentence cannot be saved, or ''. `here`: the rule that is on the page. */
  changes(bad = () => '', here = '') {
    const out = [], say = (...parts) => out.push(parts.filter(p => p !== '')), stored = this.saved, now = this.fw, B = b => ({ b });
    const act = n => (now.actions().find(a => a.name === n && a.rows.length) || stored.actions().find(a => a.name === n) || { label: n }), label = n => act(n).label;
    const short = t => t.length > 60 ? t.slice(0, 60) + '…' : t, list = l => l.length > 5 ? [...l.slice(0, 5).flatMap((v, i) => [i ? ', ' : '', B(short(v))]), ` and ${l.length - 5} more`] : l.flatMap((v, i) => [!i ? '' : i === l.length - 1 ? ' and ' : ', ', B(short(v))]);
    const RL = now.ruleList(), ruleName = id => (RL.find(r => r.id === id) || { name: id }).name, inRule = id => id === here ? 'this rule' : ruleName(id);
    // the names and definitions of the actions, one sentence for each kind of change
    const by = new Map();
    for (const d of Object.values(this.changed.vocab)) { const o = ownerOf(d.row) || now.home(d.row); (by.get(o) || by.set(o, []).get(o)).push(d.row); }
    for (const [name, rows] of by) {
      const was = stored.vocab.some(r => r.kind === 'action' && r.name === name), is = now.vocab.some(r => r.kind === 'action' && r.name === name), own = !ACTIONS.some(a => a[0] === name);
      if (own && !was) continue;                                                          // a new action is named by the pattern that asks for it
      if (own && !is) { say('The action ', B(stored.nameOf(name)), ' is removed.'); continue; }
      const values = new Map();
      for (const r of rows.filter(r => r.kind !== 'label')) {
        const type = r.kind === 'fact' ? 'fact' : r.kind === 'action' && r.part === 'known' ? 'known' : r.part === 'group' ? 'group' : r.part === 'target' ? 'target' : r.part === 'not' ? 'exception' : 'value';
        const text = type === 'fact' ? r.name : type === 'target' ? (r.value ? looksAt(r.value) : '') : type === 'exception' ? cond(r.value) : r.op === 'any' ? looksAt(r.part) : r.value, what = type === 'target' ? type : `${type} ${r.part} ${text}`;
        const v = values.get(what) || values.set(what, { text, type, on: 0, off: 0 }).get(what); v[r.enabled ? 'on' : 'off']++; if (r.enabled) v.text = text;
      }
      const all = [...values.values()]; if (!all.length) say('The name of ', B(label(name)), ' is changed.');
      for (const [how, pick] of [['on', v => v.on && !v.off], ['off', v => v.off && !v.on], ['new', v => v.on && v.off]]) for (const type of ['value', 'known', 'fact', 'group', 'exception', 'target']) {
        const l = all.filter(v => v.type === type && pick(v)).map(v => v.text); if (!l.length) continue;
        const s = l.length === 1 ? 's' : '', be = l.length === 1 ? 'is' : 'are';
        if (type === 'target') say('The target of ', B(label(name)), how === 'off' ? ' is automatic.' : ` is ${l[0].toLowerCase()}.`);
        else if (type === 'value' && how !== 'new' && !(name === 'call')) say(...list(l), own ? (how === 'on' ? ' added.' : ' removed.') : how === 'on' ? ` count${s} as ${label(name)}.` : ` no longer count${s} as ${label(name)}.`);
        else if (type === 'known') say(...list(l), how === 'on' ? ` ${be} known.` : ` ${be} no longer known.`);
        else say(type === 'fact' ? 'The fact ' : type === 'group' ? 'The group ' : type === 'exception' ? 'Not when ' : '', ...list(l), how === 'on' ? ' added to ' : how === 'off' ? ' removed from ' : ' changed in ', `${label(name)}.`);
      }
    }
    // patterns, and the names written with DEFINE
    for (const d of Object.values(this.changed.sources)) {
      const r = d.row, s = this.at.sources.get(KEY.sources(r)), name = r.kind === 'pattern' ? now.patternName(r.name, here) : r.name;
      if (bad(`${r.kind}:${r.name}`)) say(B(name), ' has an error and is not saved.');
      else if (s && r.kind === 'define') say('The name ', B(name), r.enabled ? ' changed.' : ' removed.');
      else if (s && s.text === r.text && s.enabled !== r.enabled) say(B(name), r.enabled ? ' switched on.' : ' switched off.');
      else if (s) { const l = this.says[r.name] || ['changed']; for (const x of [...new Set(l)].slice(-4)) say(B(name), `${x === 'changed' || x.startsWith(LEFT_OUT) ? ' ' : ': '}${x}.`); }
    }
    // rules
    const SEV = { critical: 'Critical', warning: 'Warning', info: 'Info', off: 'Off' }, fresh = new Set();
    for (const d of Object.values(this.changed.rules)) { const r = d.row, s = this.at.rules.get(r.rule_id), was = s && s.enabled;
      if (!was && r.enabled && !r.shipped) { fresh.add(r.rule_id); say('The rule ', B(r.name), ' added.'); }
      else if (was !== r.enabled) say(...(r.shipped ? [B(r.name), r.enabled ? ' is on.' : ' is off: it makes no findings.'] : ['The rule ', B(r.name), ' is removed.']));
      else say('The rule ', B(r.name), s.name !== r.name ? ` renamed, it was ${s.name}.` : ' has a new description.'); }
    for (const d of Object.values(this.changed.rulePatterns)) { const r = d.row, s = this.at.rulePatterns.get(KEY.rulePatterns(r)), was = s && (s.severity !== 'off' || s.label), is = r.severity !== 'off' || r.label, name = B((is ? now : stored).patternName(r.pattern, r.rule_id));
      if (fresh.has(r.rule_id) || (!was && !is)) continue;
      if (!was) say(name, ` added to ${inRule(r.rule_id)}.`);
      else if (!is) { if (!Object.values(this.changed.rulePatterns).some(x => x.row.rule_id === r.rule_id && x.row.pattern.startsWith(r.pattern + '_') && x !== d)) say(name, ` removed from ${inRule(r.rule_id)}.`); }
      else if (s.severity !== r.severity) say(name, ` is ${SEV[r.severity]} in ${inRule(r.rule_id)}.`);
      else say(name, ` renamed in ${inRule(r.rule_id)}, it was ${stored.patternName(r.pattern, r.rule_id)}.`); }
    return out;
  }

  /** The rows a save writes, without what has an error. */
  ready(bad = () => '') {
    const out = { vocab: Object.values(this.changed.vocab), sources: Object.values(this.changed.sources).filter(d => !bad(`${d.row.kind}:${d.row.name}`)), rules: Object.values(this.changed.rules) };
    const patterns = new Set([...(this.stored.sources || []).filter(s => s.kind === 'pattern').map(s => s.name), ...out.sources.map(d => d.row.name)]);
    out.rulePatterns = Object.values(this.changed.rulePatterns).filter(d => patterns.has(d.row.pattern));
    return out;
  }
}
const RESERVED = /^(define|pattern|then|or|where|and|within|as|times|all|no|not|across|count|sum|next|once|more)$/;
/** The choices of a step that hold an action: [[alts, index]], at any depth but not inside ALL(…). */
export const altsWith = (steps, action) => steps.flatMap(s => s.alts.flatMap((a, i) => a.kind === 'sequence' ? altsWith(a.steps, action) : a.kind === 'action' && a.action === action ? [[s.alts, i]] : []));
/** How the bar says that a pattern leaves a target out. */
export const LEFT_OUT = 'no longer matches ';
/** Does a pattern still do what was written of it? It does with another time, and with a target left out, which is said after it. */
function stillSaid(was, now) {
  let a, b; try { a = toForm(was).patterns[0].steps; b = toForm(now).patterns[0].steps; } catch { return true; }      // while a text has a mistake
  const same = x => JSON.stringify(x, (k, v) => k === 'within' || k === 'times_within' ? '' : k === 'where' ? v.filter(c => !isLeftOut(c)) : v);
  return same(a) === same(b);
}
/** A pattern that leaves a target out: its text with `target != value` on the step that matched, or null when it cannot be said
 *  (a text with a mistake, a value with a double quote or a line break, or it is left out already). `action` is what the last
 *  step matched: every choice of that step that stands for it gets the condition, as another one would find the target again.
 *  `sure`: the pattern is the one the action was found by; another pattern of the same finding may end with another action. */
export function leaveOut(fw, pattern, action, target, sure = true) {
  const s = fw.source(pattern), c = { fact: 'target', op: '!=', value: target, from: '' }, is = x => isLeftOut(x) && x.value === target;
  if (!s || !target || target !== target.trim() || /["\u0000-\u001f\u007f]/.test(target)) return null;
  try {
    const f = toForm(s.text); if (f.patterns.length !== 1) return null;
    const own = new Map(f.defines.map(d => [d.name, d.item.action])), ends = lastItems(f.patterns[0].steps), fit = ends.filter(i => fw.answers(own.get(i.action) || i.action, action)), all = (fit.length || sure ? fit : ends).filter(i => !i.where.some(is));
    if (!all.length) return null; for (const i of all) i.where.push(c);
    // the form holds no comments: they stay, in front of the text
    const notes = hasComments(s.text) ? s.text.split(/\r\n|\n|\r/).map(l => l.slice(noComments(l).length).trim()).filter(Boolean).map(l => l + '\n').join('') : '', text = notes + fileText(f);
    return JSON.stringify(toForm(text)) === JSON.stringify(f) ? { pattern, text, cond: condText(c) } : null;
  } catch { return null; }
}
/** An action that asks for nothing else. */
export const plainAct = a => a.kind === 'action' && !a.where.length && a.times === 1 && !a.label;
/** A text of a pattern from its parts: the names it defines for itself stay in front. */
export const fileText = f => [...f.defines.map(defineText), patternText(f.patterns[0])].join('\n');
const hasNotes = text => /#/.test(text);
/** The action a row belongs to, or '' when it is a list every action reads. */
export const ownerOf = r => ['action', 'label'].includes(r.kind) ? r.name : r.kind === 'fact' ? r.needs : '';
/** The name a sentence gives itself. A pattern can write names of its own (DEFINE) before it. */
export const nameIn = text => { const t = noComments(text).replace(/"[^"]*"/g, '""'), m = /(?:^|\s)PATTERN\s+([^\s:]+)\s*:/i.exec(t) || /^\s*DEFINE\s+([^\s:]+)\s*:/i.exec(t); return m && NAME.test(m[1]) ? m[1] : ''; };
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
