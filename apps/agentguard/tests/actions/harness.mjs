// The functions of step 1 of the rule framework (timeplus-io/apps#217) as Timeplus runs them, each from the
// sources `make udf` joins, and the roll-up of the shipped definitions as task_vocab_current writes it.
// The rest of step 1 is SQL (mv_call, mv_action): the live check `make test-actions` covers it.
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { rows } from '../../rules/actions.mjs';
import { UDFS } from '../../udf/build.mjs';

const here = new URL('../../udf/', import.meta.url);
const load = name => {
  const u = UDFS.find(x => x.name === name), ctx = vm.createContext({});
  for (const s of u.sources || [name]) vm.runInContext(readFileSync(new URL(`${s}.js`, here), 'utf8'), ctx);
  return ctx;
};
export const FIT = load('ag_fit'), SCAN = load('ag_scan'), EXTRACT = load('ag_tool_extract');

const tsv = (...x) => x.join('\t');
const sorted = a => [...a].sort((x, y) => (x < y ? -1 : x > y ? 1 : 0));

/**
 * The row agentguard_vocab_current holds for `rows` ([kind, name, part, op, value, gives, needs], all in force),
 * written the way ddl/355_task_vocab_current.sql writes it. A unit test keeps the two the same.
 */
export function rollup(list = rows) {
  const fit = sorted(list.filter(r => ['action', 'fact'].includes(r[0]) && r[3] !== '').map(r => tsv(...r))).join('\n');
  const scan = sorted(list.filter(r => ['install', 'secret'].includes(r[0])).map(r => tsv(r[1], r[2], r[3], r[4], r[5]))).join('\n');
  const parse = [
    ...list.filter(r => r[0] === 'call').map(r => tsv('action:call', r[4], r[2], '')),
    ...list.filter(r => r[0] === 'action' && r[1] === 'run' && r[2] === 'program' && r[5] !== 'builtin').map(r => tsv('action:run', r[4], 'program', r[5])),
  ];
  const about = list.filter(r => r[0] === 'action' && r[3] === '' && r[2] !== 'known').map(r => tsv(r[1], r[2], r[4]));
  const known = [...new Set(list.filter(r => (r[0] === 'action' && ['known', 'program'].includes(r[2])) || (r[0] === 'action' && r[3] === 'command') || (r[0] === 'install' && r[3] === 'starts'))
    .map(r => (['command', 'starts'].includes(r[3]) ? r[4].split(' ')[0] : r[4])))];
  return { fit, scan, parse, about, known };
}
export const CONF = rollup();

/** The parsed call of a tool event, as ag_tool_extract gives it with the names of Call and Run. */
export const parse = (tool, input, result = '', conf = CONF) =>
  EXTRACT.ag_tool_extract([tool], [typeof input === 'string' ? input : JSON.stringify(input)], [result], [conf.parse])[0];

/** ag_fit: [[kind, name, value, needs, matched_by, part], ...] for the parts [kind, text]. */
export const fit = (parts, conf = CONF) => JSON.parse(FIT.ag_fit([parts.map(p => p[0])], [parts.map(p => p[1])], [conf.fit])[0]);

/** ag_scan: [[part, text, segment, facts], ...] for one event. */
export function scan({ type = 'tool_invoke', tool = 'Bash', input = {}, result = '', message = '', conf = CONF }) {
  const call = type.startsWith('tool_') ? parse(tool, input, result, conf) : '';
  return JSON.parse(SCAN.ag_scan([type], [call], [message], [conf.scan])[0]);
}

/** The names of the actions whose rows fit the parts, each once, sorted. */
export const fits = (parts, conf) => [...new Set(fit(parts, conf).filter(m => m[0] === 'action').map(m => m[1]))].sort();
/** The facts the rows set on the parts, as 'name=value', sorted. */
export const facts = (parts, conf) => [...new Set(fit(parts, conf).filter(m => m[0] === 'fact').map(m => `${m[1]}=${m[2]}`))].sort();
