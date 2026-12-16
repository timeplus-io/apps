// Writes the SQL of each JavaScript UDF from its source in this directory: `make udf`.
// `--check` writes nothing and fails when a ddl file is not what the source gives (unit test).
import { readFileSync, writeFileSync } from 'node:fs';

const here = new URL('.', import.meta.url);
export const UDFS = [
  { name: 'ag_tool_extract', file: '080_ag_tool_extract.sql', args: 'tool_name string, tool_input string, tool_result string', returns: 'string' },
  { name: 'ag_tool_extract_v2', source: 'ag_tool_extract', file: '195_ag_tool_extract_v2.sql', args: 'tool_name string, tool_input string, tool_result string, conf array(string)', returns: 'string' },
  { name: 'ag_download_run', file: '198_ag_download_run.sql', args: 'pipelines array(string), lines array(string), fetch array(string), run array(string), any_url bool', returns: 'array(string)' },
  { name: 'ag_installs_v2', sources: ['ag_download_run', 'ag_installs'], file: '199_ag_installs_v2.sql', args: 'lines array(string), pipelines array(string), write_paths array(string), content string, popular array(string), installers array(string), fetch array(string), run array(string), any_url bool', returns: 'array(string)' },
  { name: 'ag_dlp_scan_v2', source: 'ag_dlp', file: '200_ag_dlp_scan_v2.sql', args: 'texts array(string), names array(string), segments array(string), patterns array(string), labels array(string), packs array(string), allow array(string), canary array(string), send_names array(string), send_patterns array(string), local array(string), min_entropy float64, send_tool bool', returns: 'array(string)' },
  { name: 'ag_sends', source: 'ag_dlp', file: '201_ag_sends.sql', args: 'segments array(string), send_names array(string), send_patterns array(string), local array(string)', returns: 'array(string)' },
  { name: 'ag_match_any', source: 'ag_match', file: '086_ag_match_any.sql', args: 'text string, patterns array(string)', returns: 'string' },
  { name: 'ag_find_in', source: 'ag_match', file: '087_ag_find_in.sql', args: 'texts array(string), patterns array(string)', returns: 'array(string)' },
  { name: 'ag_without_matches', source: 'ag_match', file: '091_ag_without_matches.sql', args: 'texts array(string), patterns array(string)', returns: 'array(string)' },
  { name: 'ag_dlp_scan', source: 'ag_dlp', file: '096_ag_dlp_scan.sql', args: 'texts array(string), names array(string), segments array(string), patterns array(string), labels array(string), packs array(string), allow array(string), canary array(string), egress array(string), local array(string), min_entropy float64', returns: 'array(string)' },
  { name: 'ag_installs', file: '114_ag_installs.sql', args: 'lines array(string), pipelines array(string), write_paths array(string), content string, popular array(string)', returns: 'array(string)' },
  // step 1 of the rule framework (#198): the actions and facts of an event
  { name: 'ag_actions', sources: ['ag_match', 'ag_download_run', 'ag_installs', 'ag_dlp', 'ag_actions'], file: '225_ag_actions.sql', args: 'event_type string, tool_name string, call string, prompt string, tool_success bool, hook_decision string, conf array(string)', returns: 'string' },
  { name: 'ag_glob_find', source: 'ag_match', file: '088_ag_glob_find.sql', args: 'paths array(string), globs array(string)', returns: 'array(string)' },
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
