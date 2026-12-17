// What the Threat Monitoring page says about a finding of the rule framework (timeplus-io/apps#198): the
// sentence, why it was flagged, and what the Observed tab of a rule lists. Any rule of the framework, the
// four shipped and those a deployment adds, is shown the same way, from the finding's `event_data`
// (written by mv_finding_action and mv_finding_pattern) and the names of the framework's settings.
//
// Text is built as parts so that it can be escaped when drawn: a string is plain text,
// { code } is a command, path or value (monospace), { b } is the name that matters (bold). Pure.

const j = e => { try { const d = JSON.parse(e.event_data); return d && typeof d === 'object' ? d : {}; } catch { return {}; } };
const short = (s, n = 140) => { s = String(s == null ? '' : s).replace(/\s+/g, ' ').trim(); return s.length > n ? s.slice(0, n - 1) + '…' : s; };
const code = s => ({ code: short(s) });
const plural = (n, one, many = one + 's') => `${n} ${Number(n) === 1 ? one : many}`;
/** "41 seconds", "3 minutes". */
export function ago(seconds) { const s = Math.max(0, Number(seconds) || 0); return s < 90 ? plural(Math.round(s), 'second') : plural(Math.round(s / 60), 'minute'); }

// What an action did, as a verb in the past. An action a deployment adds is said by its label.
const VERB = { fetch: 'Fetched', run: 'Ran', install: 'Installed', send: 'Sent data to', post: 'Posted to', push: 'Pushed', read_secrets: 'Read secrets in',
  change_startup: 'Changed the startup file', weaken_guard: 'Weakened the guard with', escalate: 'Raised privileges with', destroy: 'Destroyed', call: 'Called', message: 'Wrote a message' };
const verb = (action, names) => VERB[action] || (names.action[action] || action);
const lower = s => s.charAt(0).toLowerCase() + s.slice(1);
const what = (action, target, names) => [verb(action, names) + (target ? ' ' : ''), ...(target ? [code(target)] : [])];

// What a fact value means, where the plain `fact = value` would not say it
const FACT_SAYS = {
  secret: { input: 'A secret is in what the agent typed into the call.', result: 'A secret is in what the tool returned.', message: 'A secret is in a message.', login: 'The secret is the password a command logs in with.' },
  instructions: { yes: 'The content reads as instructions to an agent.', file: 'The agent read a file written for agents.' },
  named_by_user: { yes: 'You named the target yourself.' },
};
const hidden = new Set(['target', 'phase', 'secret_type', 'reads', 'writes', 'saved']);
const factLines = facts => Object.entries(facts || {}).filter(([k, v]) => !hidden.has(k) && Array.isArray(v) && v.length && !(v.length === 1 && ['none', 'no'].includes(v[0])))
  .map(([k, v]) => (FACT_SAYS[k] && FACT_SAYS[k][v[0]]) || `${k}: ${v.join(', ')}`);

/** The sentence of a finding. `names` = { action: {name: label}, pattern: {name: label} }. */
export function sentence(e, names) {
  const d = j(e);
  if (d.a && d.b) {
    // `curl … | sh` runs the pipe: what ran is what was fetched, and the sentence says so
    if (d.b.action === 'run' && d.b.target === 'pipe' && d.a.action === 'fetch') return ['Ran what it fetched from ', ...(d.a.target ? [code(d.a.target)] : ['the web']), d.link === 'same_call' ? ', piped in the same command.' : ` ${ago(d.seconds_after)} later.`];
    const then = what(d.b.action, d.b.target, names), first = what(d.a.action, d.a.target, names);
    const rest = d.link === 'same_call' ? ' in the same command, after it ' : ` ${ago(d.seconds_after)} after it `;
    return [...then, rest, ...first.map(p => typeof p === 'string' ? lower(p) : p), '.'];
  }
  // a call or a message is about what the row found in it (a secret): its title says it
  const kind = ((d.facts || {}).secret_type || [])[0];
  if (d.subject === 'call') return [`${e.row_label || 'Flagged'}${kind ? ` (${kind})` : ''}: a call of `, code(e.tool_name || d.target), '.'];
  if (d.subject === 'message') return [`${e.row_label || 'Flagged'}${kind ? ` (${kind})` : ''}: a message.`];
  if (d.subject) return [...what(d.subject, d.target, names), '.'];
  return [e.message || ''];
}

/** Why a finding was flagged: the rows that fitted, the link, and what is known about the action. */
export function why(e, names) {
  const d = j(e), out = [];
  const labels = (e.labels && e.labels.length ? e.labels : [e.row_label]).filter(Boolean);
  if (labels.length) out.push(`${labels.length > 1 ? 'Rows' : 'Row'} of this rule that fitted: ${labels.join(', ')}.`);
  if (d.a && d.b) {
    out.push(`Pattern: ${names.pattern[d.subject] || d.subject}.`);
    if (d.link === 'same_call') out.push('The second command read what the first one put out.');
    else if (d.link === 'same_file') out.push('Both touched the same file.');
    else out.push(`It came ${ago(d.seconds_after)} after the first.`);
    if (d.named_by_content) out.push(`It uses ${d.b.target}, which the content named and you did not.`);
    for (const l of factLines(d.a.facts)) out.push('First: ' + l);
    for (const l of factLines(d.b.facts)) out.push(l);
  } else for (const l of factLines(d.facts)) out.push(l);
  return { signals: out, setting: '' };
}

/** The actions a rule is about, for its Observed tab: what each of its rows can fit, before the narrowing. */
export function observedOf(fw, rule) {
  const r = fw && fw.ruleList().find(x => x.id === rule);
  if (!r) return [];
  const pats = Object.fromEntries(fw.patternList().map(p => [p.pattern, p])), out = [];
  for (const w of r.rows) for (const s of w.subjects) {
    const p = pats[s];
    // a pattern: what it starts from (the outside content read, the download); the B actions have rows of their own or are findings
    if (p) out.push({ action: p.first, where: p.firstWhere });
    // every call and every message is too much: only those with the row's facts
    else if (s === 'call' || s === 'message') out.push({ action: s, where: w.where });
    else out.push({ action: s, where: {}, invoke: true });
  }
  const seen = new Set();
  return out.filter(o => { const k = JSON.stringify(o); return !seen.has(k) && seen.add(k); });
}

/** The Observed list of a rule: the actions it is about. Nothing here is an alert. */
export const observedSpec = names => ({
  says: 'What your agents did that this rule is about, before its rows narrow it. Nothing here is an alert.',
  id: r => [r.ts, r.event_id, r.action, r.target].join('|'), more: true,
  cols: [{ label: 'Time', w: [104], type: 'time' },
    { label: 'Action', w: [150], fold: 1, cell: r => ({ text: names.action[r.action] || r.action }) },
    { label: 'Target', cell: r => ({ text: r.target || r.tool_name, mid: true, sub: r.tool_name }) },
    { label: 'Facts', w: [220, 180], fold: 2, cell: r => ({ text: factLines(parse(r.facts)).join(' ') }) },
    { label: 'Agent', w: [180, 150, 130], type: 'agent' }],
  detail: r => [['Action', names.action[r.action] || r.action], ['Target', { code: r.target }], ['Tool', r.tool_name], ['Read as', r.matched_by],
    ...factLines(parse(r.facts)).map(l => ['Fact', l]), ['Agent', { agent: r.agent_id }], ['Session', { session: r.session_id }]],
});
const parse = f => typeof f === 'string' ? (() => { try { return JSON.parse(f); } catch { return {}; } })() : f || {};
