// The patterns of the rule framework (timeplus-io/apps#217, step 2), as sentences of the pattern language.
// The sentences are in patterns.agp. Each is kept as it is written in agentguard_pattern_source, and
// ag_compile (udf/ag_compile.js, run here in Node) turns them into the transition rows of agentguard_pattern.
// `make seeds` writes both (ddl/387 and ddl/390): the install does not run the rebuild, because an
// INSERT … SELECT can miss rows that an earlier file of the same install wrote.
import { readFileSync } from 'node:fs';

const here = new URL('.', import.meta.url);
const compiler = new Function(readFileSync(new URL('../udf/ag_compile.js', here), 'utf8') + '; return { agpCompile };')();

// The sentences of a text in the pattern language: one per DEFINE or PATTERN, with its comment and blank
// lines left out (as the test kit of #217 stores them).
export function sentences(text) {
  return text.split(/^(?=(?:DEFINE|PATTERN|define|pattern)\b)/m)
    .map(p => p.split('\n').filter(l => l.trim() && !l.trim().startsWith('#')).join('\n'))
    .filter(b => b.trim())
    .map(b => { const w = b.split(/\s+/); return { kind: w[0].toLowerCase(), name: w[1].replace(/:$/, ''), text: b }; });
}

// ag_compile of one sentence, with the saved DEFINE sentences, as v_pattern_compiled calls it
export const compile = (text, defines, known = []) => compiler.agpCompile(text, defines, known);

export const SOURCE = readFileSync(new URL('patterns.agp', here), 'utf8');
export const SENTENCES = sentences(SOURCE);
export const DEFINES = SENTENCES.filter(s => s.kind === 'define').map(s => s.text).join('\n');
