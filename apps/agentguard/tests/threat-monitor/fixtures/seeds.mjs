// The settings AgentGuard ships, as the rows the Settings pages read (timeplus-io/apps#217), made from rules/*.mjs
// as `make seeds` writes them.
import * as A from '../../../rules/actions.mjs';
import * as P from '../../../rules/patterns.mjs';
import * as R from '../../../rules/rules.mjs';
import { compiledRows } from '../../../rules/build.mjs';

export const seeds = () => ({
  vocab: A.rows.map(([kind, name, part, op, value, gives, needs]) => ({ kind, name, part, op, value, gives, needs, enabled: true, note: '' })),
  sources: P.SENTENCES.map(s => ({ kind: s.kind, name: s.name, text: s.text, version: 1, enabled: true, label: '', note: s.kind === 'pattern' ? P.SAYS[s.name] : '', shipped: true })),
  patterns: compiledRows().map(r => ({ ...r, enabled: true })),
  rules: R.RULES.map(r => ({ rule_id: r.id, name: r.name, description: r.description, enabled: true, shipped: true })),
  rulePatterns: R.rows.map(([rule_id, pattern, severity, label]) => ({ rule_id, pattern, severity, label })),
});
