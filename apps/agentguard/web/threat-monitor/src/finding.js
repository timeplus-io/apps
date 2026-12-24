// What the Threat Monitoring page says about a finding of the rule framework (timeplus-io/apps#198, #217): the
// sentence, and why it was flagged. Any rule of the framework, the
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
// An action a deployment adds has a name but no verb and mostly no target: what was called says it (`e.called`, main.js)
const CALLED = [['line', 'Ran'], ['reads', 'Read'], ['writes', 'Wrote'], ['tool', 'Called']];
const calledOf = (e, st) => { const all = ((e.called || {})[st.event_id] || []); for (const [part, says] of CALLED) { const hit = all.find(p => p[0] === part && (part !== 'line' || Number(p[2]) === Number(st.segment))); if (hit && hit[1]) return [says, hit[1]]; } return null; };
const isAdded = st => !!st.action && !VERB[st.action];
/** The events whose call has to be read to say what an added action did. */
export const addedCalls = e => steps(e).filter(st => isAdded(st) && st.event_id).map(st => st.event_id);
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

// What a fact value means, said beside `fact = value` where that alone does not say it
const FACT_SAYS = { 'instructions = yes': 'written to an agent', 'named_by_user = yes': 'you named it', 'named_by_user = no': 'you did not name it', 'source = fetch': 'came from a fetch', 'kind = startup': 'runs at login' };
// facts that are links between actions or say nothing to a reader
const hidden = new Set(['target', 'secret_type', 'reads', 'writes', 'gives', 'uses', 'call_id', 'turn', 'of', 'outcome', 'recognised', 'unknown', 'url', 'data', 'piped', 'code_given', 'local', 'names']);
// the facts of a step that say something: `no` and `none` do not, but for a name the user did not give
const factsOf = facts => Object.entries(facts || {}).filter(([k, v]) => !hidden.has(k) && Array.isArray(v) && v.length && !(v.length === 1 && ['none', 'no'].includes(v[0]) && k !== 'named_by_user'))
  .map(([k, v]) => { const text = `${k} = ${v.join(', ')}`; return { text, value: FACT_SAYS[text] || '' }; });

// `curl … | sh`, or another run of what the same command fetched
const ranFetched = s => s.length === 1 && s[0].action === 'run' && (s[0].facts.source || []).includes('fetch');
/** The call whose result tells whether that run failed; '' for any other finding, or when the call has no id. */
export const fetchedRunCall = e => ranFetched(steps(e)) ? String(j(e).call_id || '') : '';

/** The sentence of a finding; `e.failed` when the recorded result of its call says it failed, was blocked or was denied. `names` = { action: {name: label}, pattern: {name: label} }. */
export function sentence(e, names) {
  const s = steps(e), last = s[s.length - 1], target = first1(last.facts, 'target');
  const added = st => { const c = isAdded(st) && calledOf(e, st); return c ? [c[0] + ' ', code(c[1])] : null; };
  const said = st => added(st) || (isPage(st) ? what('fetch', first1(st.facts, 'target'), names) : what(st.action, first1(st.facts, 'target'), names));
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
  if (last.action) return [...said(last), '.'];
  return [e.message || ''];
}

/** The names of the patterns of the rule that matched, the one that set the severity first; `patterns` holds (name, severity). */
export function patternsOf(e) { const d = j(e); return [...new Set([d.pattern, ...(Array.isArray(d.patterns) ? d.patterns : []).map(p => Array.isArray(p) ? p[0] : p)].filter(Boolean))]; }

/**
 * Why a finding was flagged, as rows of a tree: the pattern, its steps with what each was aimed at, and the facts of each
 * step; then the other patterns of the rule that matched the same event. A row is { level, kind, text, value, pattern }.
 */
export function flagged(e, names) {
  const d = j(e), s = steps(e), all = patternsOf(e), pattern = all[0] || '', out = [];
  const label = p => names.pattern[p] || (p === pattern && e.row_label) || p;
  out.push({ level: 1, kind: 'pattern', text: label(pattern) || 'Flagged', value: Number(d.matches) > 1 ? `${d.matches} times` : '', pattern });
  const last = s[s.length - 1], target = first1(last.facts, 'target'), from = s.length > 1 ? s[0].facts.names || [] : [];
  // the name as the content wrote it: the link of a package ignores capitals (mv_pattern_step)
  const named = from.includes(target) ? target : last.action === 'install' ? from.find(n => n.toLowerCase() === target.toLowerCase()) : '';
  for (const st of s) {
    out.push({ level: 2, kind: 'action', text: isPage(st) ? 'Page' : names.action[st.action] || st.action, value: short(first1(st.facts, 'target') || (isAdded(st) && calledOf(e, st) || [])[1], 80), pattern });
    for (const f of factsOf(st.facts)) out.push({ level: 3, kind: 'fact', text: short(f.text, 100), value: st === last && target && named && f.text === 'named_by_user = no' ? `only the page named it${named === target ? '' : ` (as ${named})`}` : f.value, pattern });
  }
  for (const p of all.slice(1)) out.push({ level: 1, kind: 'pattern', text: label(p), value: '', pattern: p });
  return out;
}
/** What "This is fine" is about: the patterns of the rule that matched, and the action and the target of the last step. */
export function aimOf(e) { const s = steps(e), last = s[s.length - 1]; return { rule: e.rule_id, patterns: patternsOf(e), action: last.action, target: String(first1(last.facts, 'target')) }; }
