// The settings of a rule as the page edits them (timeplus-io/apps#120). Pure.
// Stored rows are keyed by `key` and `value`; a draft holds the rows the viewer changed.

const id = (key, value) => key + '\u0000' + value;

export class Settings {
  constructor(rows = []) { this.stored = new Map(rows.map(r => [id(r.key, r.value), r])); this.draft = new Map(); }
  /** The row as it would be after a save: the draft over what is stored. */
  get(key, value = '') { return this.draft.get(id(key, value)) || this.stored.get(id(key, value)); }
  /** The items of a list setting, enabled or not, in a stable order. */
  items(key) {
    const out = new Map();
    for (const r of this.stored.values()) if (r.key === key && r.value !== '') out.set(r.value, r);
    for (const r of this.draft.values()) if (r.key === key && r.value !== '') out.set(r.value, r);
    return [...out.values()].sort((a, b) => a.value < b.value ? -1 : 1);
  }
  num(key, fallback = 0) { const r = this.get(key); return r ? Number(r.value_num) : fallback; }
  text(key, value = '', fallback = '') { const r = this.get(key, value); return r && r.value_text !== '' ? r.value_text : fallback; }
  /** Change one row. A change back to the stored state leaves the draft. */
  set(key, value, patch) {
    const k = id(key, value), was = this.stored.get(k);
    const base = this.draft.get(k) || was || { key, value, value_num: 0, value_text: '', enabled: true, note: '', revision: 0 };
    const next = { ...base, ...patch };
    const same = was && ['value_num', 'value_text', 'enabled'].every(f => String(was[f]) === String(next[f]));
    if (same || (!was && next.enabled === false)) this.draft.delete(k); else this.draft.set(k, next);
  }
  get dirty() { return this.draft.size > 0; }
  changes() { return [...this.draft.values()]; }
  /** A line per change, for the confirmation next to Save. */
  describe() {
    return this.changes().map(r => {
      const was = this.stored.get(id(r.key, r.value)), what = r.value === '' ? r.key : `${r.key}: ${r.value}`;
      if (!was) return `add ${what}`;
      if (was.enabled !== false && r.enabled === false) return `remove ${what}`;
      if (was.enabled === false && r.enabled !== false) return `restore ${what}`;
      return `${what} → ${r.value_text !== was.value_text ? r.value_text : r.value_num}`;
    });
  }
}

/** A pattern the rule will be able to use: it compiles, as the server-side matcher compiles it. */
export function patternError(p) {
  const body = p.startsWith('(?i)') ? p.slice(4) : p;
  if (!body.trim()) return 'empty';
  try { new RegExp(body); return ''; } catch (e) { return String(e.message || e).replace(/^Invalid regular expression: /, ''); }
}
