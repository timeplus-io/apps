// Loads ag_actions as Timeplus runs it (the sources `make udf` joins) and the shipped vocabulary.
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { rows } from '../../rules/actions.mjs';
import { UDFS } from '../../udf/build.mjs';

const here = new URL('../../udf/', import.meta.url);
const ctx = vm.createContext({});
for (const s of UDFS.find(u => u.name === 'ag_actions').sources) vm.runInContext(readFileSync(new URL(`${s}.js`, here), 'utf8'), ctx);
vm.runInContext(readFileSync(new URL('ag_tool_extract.js', here), 'utf8'), ctx);

/** The rows of agentguard_vocab that are in force, as the task hands them over. */
export const CONF = rows.filter(r => r[5] !== false).map(([key, value, form, text]) => [key, value, form, text].join('\t'));

/** The parsed call of a tool event, as ag_tool_extract_v2 gives it. */
export const parse = (tool, input, result = '') => JSON.stringify(ctx.agExtract(tool, typeof input === 'string' ? input : JSON.stringify(input), result));

/** ag_actions for one event. */
export function actions({ type = 'tool_invoke', tool = 'Bash', input = {}, result = '', prompt = '', success = true, decision = '', message = '', conf = CONF }) {
  const call = type.startsWith('tool_') ? parse(tool, input, result) : message;
  return JSON.parse(ctx.ag_actions([type], [tool], [call], [prompt], [success], [decision], [conf])[0]);
}
