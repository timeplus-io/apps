// The settings of a rule as the page edits them (timeplus-io/apps#120, lists of values in #163). Pure.
// A row is { rule_id, key, value, value_num, value_text, form, enabled, note, revision, updated_by, ts }.
// Rows are keyed by `key` and `value`: the keys of a rule and of the shared lists it reads never meet.
// A draft holds the rows the viewer changed; nothing is stored until the page saves.
//
// A list is one list of values (decision of 2026-12-09): the page does not say who added a value.
// Deleting a value keeps its row with enabled = false, so that an upgrade does not bring a shipped
// value back. "Reset list" puts a list back to the values AgentGuard ships (`defaults`).

const id = (key, value) => key + '\u0000' + value;
const SAME = ['value_num', 'value_text', 'enabled', 'form'];
const NEW_MS = 60000;   // the rows one install or upgrade wrote are this close in time

export class Settings {
  /**
   * `rows` are the stored rows of the rule and of rule_id 'shared'; `defaults` the rows AgentGuard
   * ships for both; `ruleOf(key)` the rule_id a new row of a key is stored under.
   */
  constructor(rows = [], { defaults = [], ruleOf = () => '' } = {}) {
    this.stored = new Map(rows.map(r => [id(r.key, r.value), r]));
    this.defaults = new Map(defaults.map(r => [id(r.key, r.value), r]));
    this.ruleOf = ruleOf;
    this.draft = new Map();
    // The values the latest upgrade brought: rows it seeded, written with the latest install and
    // later than an earlier one (a first install brings nothing "new").
    const inst = rows.filter(r => r.updated_by === 'install').map(r => Number(r.ts) || 0);
    const last = inst.length ? Math.max(...inst) : 0, first = inst.length ? Math.min(...inst) : 0;
    this.upgradedAt = last - first > NEW_MS ? last : 0;
  }
  /** The row as it would be after a save: the draft over what is stored. */
  get(key, value = '') { return this.draft.get(id(key, value)) || this.stored.get(id(key, value)); }
  /** The values of a list, in force or deleted, in a stable order. `only` keeps those whose kind (value_text) starts with it. */
  items(key, only = '') {
    const out = new Map();
    for (const m of [this.stored, this.draft]) for (const r of m.values()) if (r.key === key && r.value !== '') out.set(r.value, r);
    return [...out.values()].filter(r => !only || String(r.value_text).startsWith(only)).sort((a, b) => a.value < b.value ? -1 : 1);
  }
  /** How many values of a list are in force. */
  count(key, only = '') { return this.items(key, only).filter(r => r.enabled !== false).length; }
  num(key, fallback = 0) { const r = this.get(key); return r ? Number(r.value_num) : fallback; }
  text(key, value = '', fallback = '') { const r = this.get(key, value); return r && r.value_text !== '' ? r.value_text : fallback; }
  /** Whether a row is changed and not saved: 'added', 'deleted', 'changed' or ''. */
  state(key, value) {
    const k = id(key, value), d = this.draft.get(k);
    if (!d) return '';
    const was = this.stored.get(k);
    if (!was || was.enabled === false) return d.enabled === false ? '' : 'added';
    return d.enabled === false ? 'deleted' : 'changed';
  }
  /** A value an upgrade brought, shown as "New" until the viewer has seen it (`seen` is the upgrade the viewer saw). */
  isNew(r, seen = 0) {
    return !!this.upgradedAt && this.upgradedAt > seen && r.updated_by === 'install' && r.enabled !== false && Number(r.ts) >= this.upgradedAt - NEW_MS && this.defaults.has(id(r.key, r.value));
  }
  /** Change one row. A change back to the stored state leaves the draft. */
  set(key, value, patch) {
    const k = id(key, value), was = this.stored.get(k);
    const base = this.draft.get(k) || was || { rule_id: this.ruleOf(key), key, value, value_num: 0, value_text: '', form: '', enabled: true, note: '', revision: 0 };
    const next = { ...base, ...patch };
    const same = was && SAME.every(f => String(was[f] ?? '') === String(next[f] ?? ''));
    if (same || ((!was || was.enabled === false) && next.enabled === false)) this.draft.delete(k); else this.draft.set(k, next);
  }
  /** Take a value back from the draft: an unsaved delete, add or edit is undone. */
  undo(key, value) { this.draft.delete(id(key, value)); }
  /** Replace a value by another one (an edit in place): the old value is deleted and the new one added with its kind and form. */
  /** Edit a value into another. Refused (false) when the new value is in the list already: the two would merge and the kept one would take the edited one's kind. */
  rename(key, from, to, patch = {}) {
    if (from === to) return true;
    const there = this.get(key, to);
    if (there && there.enabled !== false) return false;
    const old = this.get(key, from) || {};
    this.set(key, from, { enabled: false });
    this.set(key, to, { value_num: old.value_num || 0, value_text: old.value_text || '', form: old.form || '', note: 'edited in the console', ...patch, enabled: true });
    return true;
  }
  /**
   * Put a list back to what AgentGuard ships: every shipped value in force as shipped, every other
   * value deleted. `only` limits it to the values of one kind.
   */
  reset(key, only = '') {
    const shipped = [...this.defaults.values()].filter(r => r.key === key && r.value !== '' && (!only || String(r.value_text).startsWith(only)));
    const keep = new Set(shipped.map(r => r.value));
    for (const r of this.items(key, only)) if (!keep.has(r.value)) this.set(key, r.value, { enabled: false });
    for (const r of shipped) this.set(key, r.value, { value_num: r.value_num, value_text: r.value_text, form: r.form, enabled: r.enabled !== false, note: r.note });
  }
  /** Whether a list holds what AgentGuard ships. */
  isShipped(key, only = '') {
    const now = this.items(key, only).filter(r => r.enabled !== false), shipped = [...this.defaults.values()].filter(r => r.key === key && r.value !== '' && r.enabled !== false && (!only || String(r.value_text).startsWith(only)));
    return now.length === shipped.length && shipped.every(d => { const r = this.get(d.key, d.value); return r && r.enabled !== false && String(r.value_text) === String(d.value_text); });
  }
  get dirty() { return this.draft.size > 0; }
  changes() { return [...this.draft.values()]; }
}

/**
 * Whether a value can be added to a list, as it is written in `form` (#163): '' when it can, or why
 * not. A pattern must compile as the functions of the rules compile it (JavaScript, a leading (?i) as a flag).
 */
export function valueError(v, form) {
  const s = String(v);
  if (!s.trim()) return 'empty';
  if (form !== 'pattern' && s !== s.trim()) return 'it starts or ends with a space';   // a pattern may end with one: `^xurl `
  if (form === 'name' && /[|;&<>]/.test(s)) return 'a name has no | ; & < >: add it as a pattern';
  if (form === 'pattern') return patternError(s);
  return '';
}

/** A pattern the rule will be able to use: it compiles, as the server-side matcher compiles it. */
export function patternError(p) {
  // As the functions of the rules read it (agRegex in udf/ag_match.js, ag_dlp.js): a JavaScript regular
  // expression, case-insensitive when it starts with (?i). They skip a pattern that does not compile,
  // without a word, so this is the only place it is refused.
  const body = p.startsWith('(?i)') ? p.slice(4) : p;
  if (!body.trim()) return 'empty';
  try { new RegExp(body, p.startsWith('(?i)') ? 'i' : ''); return ''; } catch (e) { return String(e.message || e).replace(/^Invalid regular expression: /, ''); }
}
