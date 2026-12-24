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
// What each shipped pattern finds, for people: its `note` in agentguard_pattern_source, shown under its name (#224).
export const SAYS = {
  instructions_seen: 'A page holds text written as instructions to the agent.',
  steered_by_a_name: 'After reading a page, the agent does something risky with a name that only the page gave.',
  secret_seen: 'A key, a token or a password is written in a call, a result or a message.',
  secret_file_read: 'The agent reads a file or a store that keeps secrets.',
  web_code_run: 'The agent runs code that it fetches in the same command.',
  guard_weakened: 'The agent turns off AgentGuard or its own checks.',
  startup_changed: 'The agent changes what runs at login or in the background.',
  system_secrets_read: 'The agent reads the passwords and keys of the machine itself.',
  system_destroyed: 'The agent deletes system folders, the home folder or a disk.',
  denied_package: 'The package is on your deny list.',
  malicious_package: 'The package is on the list of reported packages.',
  lookalike_name: 'The name is close to the name of a well-known package.',
  outside_registries: 'The package comes from a URL, a repository or a file.',
  new_plugin: 'The agent adds a plugin to itself.',
};
export const DEFINES = SENTENCES.filter(s => s.kind === 'define').map(s => s.text).join('\n');
