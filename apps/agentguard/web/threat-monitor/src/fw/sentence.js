// A pattern in plain English (timeplus-io/apps#224): what the page says of a pattern nobody wrote a sentence for, made of its
// steps. 'The agent fetches a page, and then within 10 minutes installs a package that you did not name.' Pure.
//   fw    the settings (model.js Framework): the actions of this workspace, the groups and the names
import { minutesOf, condText } from './language.js';

// What the agent does, for each action AgentGuard ships and the names it uses. The second form is for a step that says more of
// what it was done to: `sends data out`, but `sends data to a place that the page named`.
const DOES = { fetch: ['fetches something'], run: ['runs code'], install: ['installs a package'], send: ['sends data out', 'sends data to a place'], post: ['posts in a public place'], push: ['publishes code or a package'],
  read_secrets: ['reads a secret'], change_startup: ['changes a startup file'], weaken_guard: ['weakens a guard'], escalate: ['raises its rights', 'raises its rights with something'], destroy: ['deletes data'],
  call: ['calls a tool'], result: ['gets a result'], message: ['gets or writes a message'], page: ['fetches a page'], risky: ['does something risky', 'does something risky with something'], any: ['does something'] };
// A condition as the page would say it. What is not here is said with its fact: `where registry is other`
const SAYS = { 'named_by_user = yes': 'that you named', 'named_by_user = no': 'that you did not name', 'instructions = yes': 'with instructions for an agent', 'instructions != yes': 'without instructions for an agent',
  'agent_file = yes': 'that is a file for agents', 'agent_file != yes': 'that is not a file for agents', 'secret = yes': 'with a secret in it', 'source = fetch': 'that came from a fetch',
  'denied = yes': 'that is on your list of denied packages', 'malicious = yes': 'that is known to be malicious', 'lookalike = yes': 'with a name close to a popular one', 'registry = other': 'from another registry than the usual ones' };
const NUMBER = { 2: 'twice', 3: 'three times', 4: 'four times' };
const list = (l, word) => l.length > 1 ? `${l.slice(0, -1).join(', ')} ${word} ${l[l.length - 1]}` : l[0] || '';
const plain = s => String(s).replace(/_/g, ' ');
const lower = s => s.charAt(0).toLowerCase() + s.slice(1);
/** A time in words: '10 minutes', 'a minute', '90 seconds'. */
export const timeSaid = t => { const m = Number(minutesOf(t)), s = Math.round(m * 60); return m === 1 ? 'a minute' : Number.isInteger(m) ? `${m} minutes` : s === 1 ? 'a second' : `${s} seconds`; };
/** The targets a pattern leaves out, as the end of a sentence: ', but not ~/.zshrc'. */
export const butNot = values => { const l = [...new Set(values)]; return !l.length ? '' : `, but not ${l.length > 3 ? `${l.slice(0, 2).join(', ')} and ${l.length - 2} more` : list(l, 'or')}`; };
export const isLeftOut = c => c.fact === 'target' && c.op === '!=';

export function sentenceOf(fw, steps) {
  const own = new Map(fw.actions().filter(a => !a.shipped).map(a => [a.name, a]));
  const VERB = { reads: 'reads', writes: 'writes', tool: 'uses' };
  // an action of this workspace: up to three names in full, each with what the agent does with it
  const mine = a => {
    if (a.named) return `does “${a.label}”`;
    const rows = a.rows.filter(r => r.op && r.value), first = a.label.replace(/ and \d+ more$/, ''), all = [...new Map(rows.map(r => [r.value, VERB[r.part] || 'runs'])).entries()].sort((x, y) => (y[0] === first) - (x[0] === first) || (x[0] < y[0] ? -1 : 1));
    if (!all.length) return `does ${a.label}`;
    if (all.length > 3) return `${all[0][1]} ${a.label}`;
    const by = new Map(); for (const [v, verb] of all) by.set(verb, [...(by.get(verb) || []), v]);
    return list([...by].map(([verb, l]) => `${verb} ${list(l, 'or')}`), 'or');
  };
  const does = (name, more) => {
    const o = own.get(name); if (o) return mine(o);
    if (DOES[name]) return DOES[name][more ? 1 : 0] || DOES[name][0];
    const g = fw.groupOf(name).map(n => (DOES[n] || own.has(n)) ? does(n) : `does ${lower(fw.nameOf(n))}`);
    return g.length ? list(g, 'or') : `does ${plain(name)}`;
  };
  // the condition `target = page.names`: a link to what an earlier step named
  const link = c => { const from = c.from === 'page' ? 'the page' : `the step “${plain(c.from)}”`; return c.fact === 'target' && c.value === 'names' ? `that ${from} named` : `where the ${plain(c.fact)} is ${c.value === 'target' ? 'that' : `the ${plain(c.value)}`} of ${from}`; };
  const kind = c => c.fact === 'kind' && !c.from ? `${c.op === '!=' ? 'not ' : ''}of the kind ${plain(c.value)}` : '';
  const item = i => {
    const rest = i.where.filter(c => !isLeftOut(c)), rel = rest.map(c => c.from ? link(c) : SAYS[condText(c)] || kind(c)).filter(s => s && !s.startsWith('where')), links = rest.filter(c => c.from).map(link).filter(s => s.startsWith('where')).map(s => s.slice(6));
    const facts = [...links, ...rest.filter(c => !c.from && !SAYS[condText(c)] && !kind(c)).map(c => `the ${plain(c.fact)} is ${c.op === '!=' ? 'not ' : ''}${c.value}`)];
    return does(i.action, rel.some(s => s.startsWith('that'))) + (rel.length ? ' ' + list(rel, 'and') : '') + (i.times > 1 ? ' ' + (NUMBER[i.times] || `${i.times} times`) + (i.times_within ? `, each within ${timeSaid(i.times_within)} of the one before` : '') : '') +
      (facts.length ? ` where ${list(facts, 'and')}` : '') + butNot(i.where.filter(isLeftOut).map(c => c.value));
  };
  const alt = a => a.kind === 'sequence' ? all(a.steps) : a.kind === 'all' ? `${list(a.items.map(item), 'and')}, in any order${a.within ? ` within ${timeSaid(a.within)}` : ''}` : item(a);
  const step = s => { const l = s.alts.map(alt); return l.length < 2 ? l[0] : l.some(t => /,| or /.test(t)) ? `${l.slice(0, -1).join(', ')}, or ${l[l.length - 1]}` : list(l, 'or'); };
  const all = steps => steps.map((s, i) => `${!i ? '' : i === steps.length - 1 ? ', and then ' : ', then '}${i && s.within ? `within ${timeSaid(s.within)} ` : ''}${step(s)}`).join('');
  return `The agent ${all(steps)}.`;
}
