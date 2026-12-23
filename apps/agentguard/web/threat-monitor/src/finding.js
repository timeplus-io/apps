// What the Threat Monitoring page says about a finding of the rule framework (timeplus-io/apps#198, #217): the
// sentence, why it was flagged, and what the Observed tab of a rule lists. Any rule of the framework, the
// four shipped and those a deployment adds, is shown the same way, from the finding's columns and its
// `event_data` (written by mv_security_event: the pattern, the patterns of the rule that matched, the path of
// the match as [event_id, action, segment] from first to last, and `seen`, the facts of each step as '<step>.<fact>').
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
  change_startup: 'Changed the startup file', weaken_guard: 'Weakened the guard with', escalate: 'Raised privileges with', destroy: 'Destroyed', call: 'Called', message: 'Wrote a message',
  result: 'Got a result from' };
// the same when the action has no target (`printenv` names no file): only the verbs that would end on a loose word
const VERB_ALONE = { send: 'Sent data', post: 'Posted data', read_secrets: 'Read secrets', change_startup: 'Changed a startup file', weaken_guard: 'Weakened the guard',
  escalate: 'Raised privileges', result: 'Got a result' };
const verb = (action, names) => VERB[action] || (names.action[action] || action);
const lower = s => s.charAt(0).toLowerCase() + s.slice(1);
const what = (action, target, names) => target ? [verb(action, names) + ' ', code(target)] : [VERB_ALONE[action] || verb(action, names)];

/** The steps of a match: for each, its action and the facts seen on it. One step for a pattern of one action. */
export function steps(e) {
  const d = j(e), path = (Array.isArray(d.path) ? d.path : []).map(p => Array.isArray(p) ? { event_id: p[0], action: p[1], segment: Number(p[2]) || 0 } : p);
  const seen = d.seen && typeof d.seen === 'object' ? d.seen : {}, out = path.map(p => ({ ...p, facts: {} }));
  for (const [k, v] of Object.entries(seen)) {
    const m = /^(\d+)\.(.+)$/.exec(k); if (!m) continue;
    const i = Number(m[1]) - 1; if (!out[i]) out[i] = { action: '', facts: {} };
    out[i].facts[m[2]] = Array.isArray(v) ? v : [v];
  }
  if (!out.length) out.push({ event_id: e.event_id, action: e.subject || '', segment: 0, facts: {} });
  return out;
}
const first1 = (f, k) => ((f || {})[k] || [])[0] || '';
// a Result of a Fetch is the page: said as what was fetched
const isPage = s => s.action === 'result' && ((s.facts || {}).of || []).includes('fetch');

// What a fact value means, where the plain `fact = value` would not say it
const FACT_SAYS = {
  instructions: { yes: 'The content reads as instructions to an agent.' },
  named_by_user: { yes: 'You named the target yourself.' },
  source: { fetch: 'What it ran came from a fetch.' },
};
// facts that are links between actions or say nothing to a reader
const hidden = new Set(['target', 'secret_type', 'reads', 'writes', 'gives', 'uses', 'call_id', 'turn', 'of', 'outcome', 'recognised', 'unknown', 'url', 'data', 'piped', 'code_given', 'local', 'names']);
const factLines = facts => Object.entries(facts || {}).filter(([k, v]) => !hidden.has(k) && Array.isArray(v) && v.length && !(v.length === 1 && ['none', 'no'].includes(v[0])))
  .map(([k, v]) => (FACT_SAYS[k] && FACT_SAYS[k][v[0]]) || `${k}: ${v.join(', ')}`);

// `curl … | sh`, or another run of what the same command fetched
const ranFetched = s => s.length === 1 && s[0].action === 'run' && (s[0].facts.source || []).includes('fetch');
/** The call whose result tells whether that run failed; '' for any other finding, or when the call has no id. */
export const fetchedRunCall = e => ranFetched(steps(e)) ? String(j(e).call_id || '') : '';

/** The sentence of a finding; `e.failed` when the recorded result of its call says it failed, was blocked or was denied. `names` = { action: {name: label}, pattern: {name: label} }. */
export function sentence(e, names) {
  const s = steps(e), last = s[s.length - 1], target = first1(last.facts, 'target');
  const said = st => isPage(st) ? what('fetch', first1(st.facts, 'target'), names) : what(st.action, first1(st.facts, 'target'), names);
  if (s.length > 1) {
    const before = said(s[0]);
    return [...said(last), ' after it ', ...before.map(p => typeof p === 'string' ? lower(p) : p), '.'];
  }
  // `curl … | sh` runs the pipe: what ran is what was fetched, and the sentence says so
  if (ranFetched(s))
    return [e.failed === true ? 'Tried to run what it fetched' : 'Ran what it fetched', ...(target ? [' from ', code(target)] : []), first1(last.facts, 'piped') === 'yes' ? ', piped in the same command.' : '.'];
  // a call or a message is about what the pattern found in it (a secret): its title says it
  const kind = first1(last.facts, 'secret_type'), title = `${e.row_label || 'Flagged'}${kind ? ` (${kind})` : ''}`;
  if (last.action === 'call') { const of = e.tool_name || target; return of ? [`${title}: a call of `, code(of), '.'] : [`${title}: a tool call.`]; }
  if (last.action === 'message') return [`${title}: a ${first1(last.facts, 'kind') === 'reply' ? 'reply' : 'message'}.`];
  if (isPage(last)) { const from = target || e.tool_name; return from ? [`${title}: a page fetched from `, code(from), '.'] : [`${title}: a fetched page.`]; }
  // what a call returned: said with the call, and the file it read when there is one
  const read = first1(last.facts, 'reads');
  if (last.action === 'result') return [...(e.tool_name ? [`${title}: what a call of `, code(e.tool_name)] : [`${title}: what a tool call`]), ' returned', ...(read ? [' from ', code(read)] : []), '.'];
  if (last.action) return [...what(last.action, target, names), '.'];
  return [e.message || ''];
}

/** Why a finding was flagged: the patterns of the rule that matched, how the steps link, and what is known about the actions. */
export function why(e, names) {
  const d = j(e), s = steps(e), out = [];
  const labels = (e.labels && e.labels.length ? e.labels : [e.row_label]).filter(Boolean);
  if (labels.length) out.push(`${labels.length > 1 ? 'Patterns' : 'Pattern'} of this rule that matched: ${labels.join(', ')}.`);
  if (Number(d.matches) > 1) out.push(`It matched ${d.matches} times on this event.`);
  if (s.length > 1) {
    const last = s[s.length - 1], target = first1(last.facts, 'target'), names = s[0].facts.names || [];
    // the name as the content wrote it: the link of a package ignores capitals (mv_pattern_step)
    const named = names.includes(target) ? target : last.action === 'install' ? names.find(n => n.toLowerCase() === target.toLowerCase()) : '';
    if (target && named && first1(last.facts, 'named_by_user') === 'no') out.push(`It uses ${target}, which the content named${named === target ? '' : ` (as ${named})`} and you did not.`);
    // a fact line has a colon of its own (`host: docs.example.com`), a sentence has none: one colon in either
    for (const l of factLines(s[0].facts)) out.push((/^\w+: /.test(l) ? 'First, ' : 'First: ') + l);
    for (const l of factLines(last.facts)) out.push(l);
  } else for (const l of factLines(s[0].facts)) out.push(l);
  return { signals: out, setting: '' };
}

/**
 * The actions a rule is about, for its Observed tab and the first number of its funnel: what each of its patterns
 * starts from, before the rest narrows it. A pattern that is one step on an action of its own (Install, Destroy)
 * lists every action of that kind, without its WHERE; one on a group or a neutral action (any, call, result,
 * message) keeps its facts, since without them it would list every call (as 0.26.2 did for its rows).
 */
export function observedOf(fw, rule) {
  const r = fw && fw.ruleList().find(x => x.id === rule);
  if (!r) return [];
  const own = new Set(fw.actions().map(a => a.name).filter(a => !['call', 'result', 'message'].includes(a))), out = [];
  for (const p of r.patterns) for (const st of fw.starts(p.pattern))
    out.push({ action: st.action, needs: st.alone && own.has(st.action) ? [] : [...st.needs].sort() });
  const seen = new Set();
  return out.filter(o => { const k = JSON.stringify(o); return !seen.has(k) && seen.add(k); });
}

/** The Observed list of a rule: the actions it is about. Nothing here is an alert. */
export const observedSpec = names => ({
  says: 'What your agents did that this rule is about, before its patterns narrow it. Nothing here is an alert.',
  id: r => [r.ts, r.event_id, r.action, r.target].join('|'), more: true,
  cols: [{ label: 'Time', w: [104], type: 'time' },
    { label: 'Action', w: [150], fold: 1, cell: r => ({ text: names.action[r.action] || r.action }) },
    { label: 'Target', cell: r => ({ text: r.target || r.tool_name, mid: true, sub: r.target ? r.tool_name : '' }) },
    { label: 'Facts', w: [220, 180], fold: 2, cell: r => ({ text: factLines(parse(r.facts)).join(' ') }) },
    { label: 'Agent', w: [180, 150, 130], type: 'agent' }],
  detail: r => [['Action', names.action[r.action] || r.action], ['Target', { code: r.target }], ['Tool', r.tool_name], ['Read as', r.matched_by],
    ...factLines(parse(r.facts)).map(l => ['Fact', l]), ['Agent', { agent: r.agent_id, type: r.agent_type }], ['Session', { session: r.session_id }]],
});
const parse = f => typeof f === 'string' ? (() => { try { return JSON.parse(f); } catch { return {}; } })() : f || {};
