#!/usr/bin/env node
// Profile the real sessions stored in a Timeplus that has the app installed, and write the result
// to profile/<agent>.json. Run it after an agent or plugin upgrade: `git diff profile/` then shows
// what changed in the rows the agent sends.
//
//   node record.mjs [--agent claudecode|codex] [--days 14] [--exclude <session-id-prefix>,...]
//   node record.mjs --agent codex --fixture ../codex-hooks/hook-rows.json     (no stored session yet)
//
// The profile keeps names, types, counts and timings. Nothing a session said or did is written.
import { readFileSync, writeFileSync } from 'node:fs';
import { settings, query } from './lib/timeplus.mjs';
import { COLUMNS, deriveShapes, deriveClaudeStats } from './lib/profile.mjs';
import { checkLogic } from './lib/check.mjs';

const args = Object.fromEntries(process.argv.slice(2).join(' ').split('--').filter(Boolean).map(a => { const [k, ...v] = a.trim().split(/\s+/); return [k, v.join(' ') || true]; }));
const agent = args.agent || 'claudecode', days = Number(args.days || 14);
const exclude = ['sim-', 'hook-events-', 'codex-hooks-', ...String(args.exclude || '').split(',').filter(Boolean)];
let rows, source;
if (args.fixture) {
  // A file of rows as the live checks keep them: { columns, data }.
  const fixture = JSON.parse(readFileSync(args.fixture, 'utf8'));
  rows = fixture.data.map(r => Object.fromEntries(fixture.columns.map((c, i) => [c, c === 'event_time' ? Date.parse(r[i]) : r[i]]))).filter(r => r.agent_type === agent);
  source = `fixture ${args.fixture.split('/').slice(-2).join('/')}`;
} else {
  const s = settings(process.env, { plugin: true }); // reading: the plugin's Timeplus is where the real sessions are
  const where = `agent_type = '${agent}' AND _tp_time > now() - ${days}d` + exclude.map(p => ` AND NOT starts_with(session_id, '${p}')`).join('')
    + (agent === 'codex' ? ` AND json_extract_string(event_data, 'agentguard.export') = 'hooks'` : '');
  // An alias named like a column would replace the column in WHERE and ORDER BY, so both get other names.
  const plain = COLUMNS.filter(c => c !== 'event_time' && c !== 'event_data').join(', ') + ', to_unix_timestamp64_milli(event_time) AS ts, to_unix_timestamp64_milli(_tp_time) AS at';
  // The context rows carry the conversation: only their size and keys are read.
  const size = `concat('{"prompt_id":"', json_value(event_data, '$.prompt_id'), '","message_count":', json_value(event_data, '$.message_count'), ',"messages":[]}')`;
  const from = `FROM table(${s.db}.${s.stream}) WHERE ${where}`;
  rows = [
    ...await query(s, `SELECT ${plain}, event_data AS data ${from} AND hook_name NOT IN ('prompt_context', 'llm_context') ORDER BY ts LIMIT 200000`),
    ...await query(s, `SELECT ${plain}, ${size} AS data ${from} AND hook_name IN ('prompt_context', 'llm_context') ORDER BY ts LIMIT 200000`),
  ].map(({ ts, data, ...r }) => ({ ...r, event_time: Number(ts), event_data: data, at: Number(r.at) }));
  source = 'sessions stored in Timeplus';
  if (!rows.length) { console.error(`No ${agent} rows in the last ${days} days at ${s.url} (${s.db}).`); process.exit(1); }
}

// The rules have to hold on what was recorded. A broken one means the rule is wrong, or the agent changed.
const broken = checkLogic(rows);
if (broken.length) console.error(`These rules of lib/check.mjs do not hold on the recorded rows:\n  ${broken.join('\n  ')}`);

const profile = {
  agent_type: agent,
  recorded: { source, rows: rows.length, sessions: new Set(rows.map(r => r.session_id)).size, from: new Date(Math.min(...rows.map(r => r.event_time))).toISOString().slice(0, 10), to: new Date(Math.max(...rows.map(r => r.event_time))).toISOString().slice(0, 10) },
  // Timings come from stored sessions only: a fixture is written in one go, so its gaps mean nothing.
  stats: agent === 'claudecode' && !args.fixture ? deriveClaudeStats(rows) : null,
  hooks: deriveShapes(rows),
};
const file = new URL(`./profile/${agent}.json`, import.meta.url);
writeFileSync(file, JSON.stringify(profile, null, 1) + '\n');
console.log(`${agent}: ${profile.recorded.rows} rows of ${profile.recorded.sessions} sessions, ${Object.keys(profile.hooks).length} hooks -> ${file.pathname}`);
