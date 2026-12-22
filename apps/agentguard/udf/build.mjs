// Writes the SQL of each JavaScript UDF from its source in this directory: `make udf`.
// `--check` writes nothing and fails when a ddl file is not what the source gives (unit test).
import { readFileSync, writeFileSync } from 'node:fs';

const here = new URL('.', import.meta.url);
export const UDFS = [
  // how a tool call is read: its parameters and the programs of its shell command, with the names of Call and Run (`conf`, rows of agentguard_vocab)
  { name: 'ag_tool_extract', file: '330_ag_tool_extract.sql', args: 'tool_name string, tool_input string, tool_result string, conf array(string)', returns: 'string' },
  // the rule framework (#217), step 1: which definition rows fit the parts of an event, and the packages and secrets in it.
  // The other sources are parts of it; the ones it uses come first.
  { name: 'ag_fit', sources: ['ag_match', 'ag_installs', 'ag_fit'], file: '345_ag_fit.sql', args: 'kinds array(string), texts array(string), rows string', returns: 'string' },
  { name: 'ag_scan', sources: ['ag_installs', 'ag_dlp', 'ag_scan'], file: '346_ag_scan.sql', args: 'event_type string, call string, message string, lists string', returns: 'string' },
  // step 2: the pattern language, compiled to rows of agentguard_pattern
  { name: 'ag_compile', file: '381_ag_compile.sql', args: 'text string, defines string, known array(string)', returns: 'string' },
];

export function render(u) {
  // a function may be built from several sources: the ones it uses come first
  const js = (u.sources || [u.source || u.name]).map(s => readFileSync(new URL(`${s}.js`, here), 'utf8').trimEnd()).join('\n\n');
  // The body sits between two-dollar quotes, and the installer renders `{{ }}` in every ddl file.
  if (js.includes('$$')) throw new Error(`${u.source || u.name}.js contains $$, which ends the SQL function body`);
  if (js.includes('{{')) throw new Error(`${u.source || u.name}.js contains {{, which the installer reads as a template`);
  // Timeplus expands \$\{name\} in a function body as a configuration property, and \$\{ before anything
  // but a name fails CREATE FUNCTION with "Circular reference: Too many property references
  // encountered" (3.5.1). In a character class write $} { in place of ${}.
  if (/\$\{(?![A-Za-z_])/.test(js)) throw new Error(`${u.source || u.name}.js has a dollar sign and an opening brace before no name, which Timeplus cannot read in a function body`);
  return `-- Generated from udf/${(u.sources || [u.source || u.name]).join('.js, udf/')}.js by \`make udf\`. Edit the source, not this file.\n` +
    `CREATE OR REPLACE FUNCTION ${u.name}(${u.args})\nRETURNS ${u.returns}\nLANGUAGE JAVASCRIPT AS $$\n${js}\n$$\n`;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  let stale = 0;
  for (const u of UDFS) {
    const path = new URL(`../ddl/${u.file}`, here), sql = render(u);
    if (process.argv.includes('--check')) {
      let have = ''; try { have = readFileSync(path, 'utf8'); } catch {}
      if (have !== sql) { console.error(`ddl/${u.file} is not up to date: run \`make udf\``); stale++; }
    } else { writeFileSync(path, sql); console.log(`ddl/${u.file}`); }
  }
  process.exit(stale ? 1 : 0);
}
