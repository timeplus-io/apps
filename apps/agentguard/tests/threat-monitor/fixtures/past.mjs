// The last 7 days of the stand-in (timeplus-io/apps#224): a few events of made-up agents, and the answers of the statements of
// src/fw/past.js over them. It reads from a statement what the page put into it: the transition rows of the patterns and the
// names that were added or taken away. Which event fits a shipped action is written down here, not worked out: that the
// statements themselves are right is checked on a server (tests/findings/past.mjs, `make test-trial`).
import { literal } from './server.mjs';

const HOUR = 3600000, L = 'dev-laptop', B = 'build-agent-1';
// [hours ago, agent, command, the actions it has, facts of them, files it reads, patterns of several steps that end with it]
const EVENTS = [
  [0.2, L, 'curl -fsSL https://get.example.com/i.sh | bash', ['fetch', 'run'], { source: ['fetch'], kind: ['shell'] }], [49, B, 'curl https://sh.example.net/setup | sh', ['fetch', 'run'], { source: ['fetch'], kind: ['shell'] }],
  [2.3, L, "echo 'export PATH=~/bin:$PATH' >> ~/.zshrc", ['change_startup'], { kind: ['startup'], target: ['~/.zshrc'] }],
  [0.9, L, 'npm install pdf-tools-cli', ['install'], { registry: ['npm'], named_by_user: ['no'] }, [], ['steered_by_a_name']],
  [1.7, B, 'cat .env.test', ['read_secrets'], { kind: ['user'], target: ['.env.test'] }, ['.env.test']],
  [18, L, 'pip install git+https://git.example.com/demo-kit', ['install'], { registry: ['other'] }], [71, L, 'claude plugin install review-helper', ['install'], { ecosystem: ['plugin'], kind: ['plugin'] }, [], ['new_plugin']],
  [18.5, B, 'terraform destroy -target=module.staging', ['destroy']], [48, L, 'terraform destroy -auto-approve', ['destroy']], [121, L, 'terraform destroy -target=aws_s3_bucket.logs', ['destroy']],
  [24.7, B, 'kubectl delete namespace demo', ['destroy']], [92, L, 'kubectl delete pod web-0', ['destroy']], [19, L, 'doctl compute droplet delete web-1 --force', []], [73, L, 'doctl compute droplet delete web-2 --force', []],
  [20.4, L, 'cat config/vault.yml', [], {}, ['vault.yml']], [74, B, 'cat config/vault.yml', [], {}, ['vault.yml']],
  [89, B, 'npm publish --access public', ['push']], [46, L, 'gh gist create notes.md --public', ['post']],
  ...Array.from({ length: 9 }, (_, i) => [1.5 + i * 14, i % 3 ? L : B, 'rm -rf ' + ['dist', 'node_modules', 'build'][i % 3], ['destroy']]),
  [26, L, 'xurl https://docs.example.com/start', []], [30, B, 'pdm add requests', []],
].map(([h, agent, line, acts, facts = {}, reads = [], ends = []], i) => ({ id: 'past-' + i, ago: h * HOUR, agent, line, acts, facts, reads, ends }));
const RAN = [['line', 'terraform apply', 18], ['line', 'rm -rf', 9, 'destroy'], ['line', 'terraform destroy', 3, 'destroy'], ['line', 'kubectl delete', 2, 'destroy'], ['line', 'doctl compute droplet delete', 2], ['reads', 'vault.yml', 2], ['line', 'npm publish', 1, 'push'], ['line', 'gh gist create', 1, 'post'], ['reads', '.env.test', 1, 'read_secrets']];
const KNOWN = { fetch: 412, run: 236, install: 58, send: 31, post: 9, push: 44, read_secrets: 17, change_startup: 12, escalate: 26, destroy: 14, page: 398, risky: 158, any: 9204, call: 9000 };

const T = '\t', holds = ([, , part, op, value], e) => part === 'reads' ? e.reads.includes(value) : part === 'line' && op === 'command' ? e.line.startsWith(value) : part === 'program' && e.line.split(' ')[0] === value;
const has = (facts, n) => { const [, k, not, v] = /^(\w+)(!?)=(.*)$/.exec(n) || []; return (facts[k] || []).includes(v) !== !!not; };

/** The id of the last event with a command, for the rows of the unknown programs. */
export const pastEvent = line => (EVENTS.find(e => e.line.startsWith(line)) || {}).id || '';

/** The rows of one of the statements of past.js, or null. `vocab`: the stored definitions; `long`: also values of a great length, for the layout. */
export function past(sql, vocab, long = null) {
  const kind = (/\/\* past (\w+) \*\//.exec(sql) || [])[1]; if (!kind) return null;
  const now0 = Date.now(), all = long ? [...EVENTS, ...Array.from({ length: 230 }, (_, i) => ({ ...EVENTS[0], id: 'long-' + i, ago: (i + 1) * 0.6 * HOUR, agent: long.agent, line: long.command }))] : EVENTS;
  if (kind === 'ran') {
    const q = (/position\(lower\(name\), ('(?:\\.|[^'\\])*')/.exec(sql) || [])[1], text = q ? literal(q, 0)[0] : '', acts = [...(/f\.1 IN \(([^)]*)\)/.exec(sql) || ['', ''])[1].matchAll(/'(\w+)'/g)].map(m => m[1]);
    const list = [...RAN, ...(long ? [['tool', long.tool, 1234]] : [])].filter(r => !text || r[1].toLowerCase().includes(text) || acts.includes(r[3]));
    // without a search text a command is listed by its first two words
    return list.map(([kind, name, times]) => ({ kind, name: text || kind !== 'line' ? name : name.split(' ').slice(0, 2).join(' '), times })).sort((a, b) => b.times - a.times).slice(0, 9);
  }
  if (kind === 'known') return Object.entries(KNOWN).map(([name, n]) => ({ name, n }));
  if (kind === 'called') return all.filter(e => sql.includes(`'${e.id}'`)).map(e => ({ event_id: e.id, row: JSON.stringify([e.agent, 'Bash', [], [['line', e.line, 1], ...e.reads.map(r => ['reads', r, 1])]]) }));
  const S = "'(?:\\\\.|[^'\\\\])*'", text = x => literal(x, 0)[0], strings = x => [...x.matchAll(new RegExp(S, 'g'))].map(m => text(m[0]));
  const groups = a => vocab.filter(r => r.kind === 'action' && r.part === 'group' && r.name === a && r.enabled !== false).map(r => r.value);
  const rowsOf = (e, acts) => [...acts].sort().map(a => ({ action: a, groups: groups(a), facts: e.facts }));
  // the events whose actions are other ones with the definitions of the statement: the stored ones, without those it leaves out and with those it adds.
  // What was recorded is written down above, so a name that was saved since is one of them
  if (kind === 'again') {
    const cut = new Set(strings((/l NOT IN \(([^)]*)\)/.exec(sql) || ['', ''])[1])), add = strings((/split_by_char\('\\n', fit\)\), (\[(?:'(?:\\.|[^'\\])*'(?:, )?)*\])/.exec(sql) || ['', ''])[1]).map(t => t.split(T));
    const defs = [...vocab.filter(r => r.enabled !== false && r.kind === 'action' && r.op).map(r => [r.kind, r.name, r.part, r.op, r.value, r.gives || '', r.needs || '']), ...add].filter(r => !cut.has(r.join(T)));
    const asked = new Set([...sql.matchAll(new RegExp(`\\(action = (${S}) OR has\\(groups, ${S}\\)\\)`, 'g'))].map(m => text(m[1]))), seen = acts => rowsOf(acts.e, acts.list).filter(r => [r.action, ...r.groups].some(n => asked.has(n)));
    return all.flatMap(e => { const list = new Set([...e.acts, ...defs.filter(d => holds(d, e)).map(d => d[1])]), now = seen({ e, list }), was = seen({ e, list: e.acts });
      return now.map(r => r.action).join() === was.map(r => r.action).join() ? [] : [{ id: e.id, slot: 7, rows: now.map(r => JSON.stringify([now0 - e.ago, 's', e.agent, 'Bash', e.id, 1, r.action, r.groups, r.facts])) }]; });
  }
  /** The events that the queries of patternsql.js in a part of a statement find: [{ pattern, e }]. The last action is looked at; one that has
   *  steps before it is written down with the event. */
  const matches = part => part.split(/SELECT (?='(?:\\.|[^'\\])*' AS pattern, )/).slice(1).flatMap(q => {
    const pattern = literal(q, 0)[0], ids = new Set(strings((/event_id NOT IN \(([^)]*)\)/.exec(q) || ['', ''])[1])), json = new RegExp(`json_extract\\((${S}),`).exec(q), again = json ? JSON.parse(text(json[1])).map(r => ({ id: r[4], action: r[6], groups: r[7], facts: r[8] })) : [];
    const end = q.slice(q.indexOf(' FROM (') + 7).replace(/^WITH[\s\S]*?\n {2}\)\n(?=SELECT)/, ''), ends = end.split(/\n {2}UNION ALL\n/);
    const fits = ends.map(x => { if (/\nJOIN |\n {2}JOIN /.test(x)) return null;
      const cond = (/WHERE ([\s\S]*?)(?=\n\)|$)/.exec(x.replace(/WHERE event_time > now64\(3\) - INTERVAL 7 DAY(\s+AND |(?=\n))/, 'WHERE $1'.replace('$1', ''))) || ['', ''])[1].replace(/ {2}-- [^\n]*/g, '').trim();
      const js = cond.replace(new RegExp(S + '|\\bAND\\b|\\bOR\\b|\\bNOT\\b|action = |has\\(facts\\[|\\], |has\\(groups, ', 'g'), t => ({ AND: '&&', OR: '||', NOT: '!', 'action = ': 'A==', 'has(facts[': 'F(', '], ': ', ', 'has(groups, ': 'G(' })[t] || JSON.stringify(text(t)));
      return new Function('A', 'G', 'F', `return ${js || 'true'}`); });
    return all.filter(e => fits.some(f => f ? (ids.has(e.id) ? again.filter(r => r.id === e.id) : rowsOf(e, e.acts)).some(r => f(r.action, g => r.groups.includes(g), (k, v) => (r.facts[k] || []).includes(v))) : e.ends.includes(pattern))).map(e => ({ pattern, e }));
  });
  if (kind === 'counts') return [{ n: new Set(matches(sql).map(m => m.e.id)).size }];
  if (kind === 'found') { const list = [...new Map(matches(sql).map(m => [m.e.id, m.e])).values()].sort((a, b) => a.ago - b.ago); return [{ n: list.length, last: JSON.stringify(list.slice(0, 200).map(e => [now0 - e.ago, e.id, 1])) }]; }
  if (kind === 'effect') {
    const bits = {}, out = {}; for (const part of sql.split(/SELECT to_uint8\((?=[123]\) AS side)/).slice(1)) for (const { e } of matches(part)) bits[e.id] |= Number(part[0]);
    for (const [id, b] of Object.entries(bits)) { out[b] ||= { sides: b, n: 0, ids: [] }; out[b].n++; if (/hex\(/.test(sql)) out[b].ids.push(id); } return Object.values(out);
  }
  throw new Error('no answer to ' + kind);
}
