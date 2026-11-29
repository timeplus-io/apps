// Reading from and writing to Timeplus, on either of its two HTTP surfaces:
//  - `sql`:  the SQL-over-HTTP port of timeplusd (8123), as the app's live checks use;
//  - `rest`: the REST API of the console / app server (8000 or its HTTPS ingress), as the agent
//            plugins use with AGENTGUARD_INGEST_API=rest.
// Settings come from SIM_* variables, then the variables of the live checks (TIMEPLUS_*).
//
// The variables of the agent plugins (AGENTGUARD_*) name the Timeplus the real agents of this
// machine report to. They are used for reading only (`plugin: true`, as record.mjs asks): the
// real sessions are there. Simulated rows are never written to it by default; a write needs a
// URL that was given for the purpose.
import { COLUMNS } from './profile.mjs';

export function settings(env = process.env, { plugin = false } = {}) {
  const first = (...names) => names.filter(n => plugin || !n.startsWith('AGENTGUARD_')).map(n => env[n]).find(v => v !== undefined && v !== '');
  const given = first('SIM_TIMEPLUS_URL', 'TIMEPLUS_URL'), url = (given || first('AGENTGUARD_TIMEPLUS_URL') || '').replace(/\/$/, '');
  if (!url) throw new Error('No Timeplus given. Set SIM_TIMEPLUS_URL (and SIM_TIMEPLUS_USER, SIM_TIMEPLUS_PASSWORD), for example SIM_TIMEPLUS_URL=http://localhost:8123.');
  const api = first('SIM_TIMEPLUS_API') || (!given && first('AGENTGUARD_INGEST_API') === 'rest' ? 'rest' : '') || (/:8000$|^https:/.test(url) ? 'rest' : 'sql');
  // The plugin's account goes with the plugin's URL only.
  const names = (...list) => given ? list.filter(n => !n.startsWith('AGENTGUARD_')) : list;
  return {
    url, api,
    user: first(...names('SIM_TIMEPLUS_USER', 'TIMEPLUS_USER', 'AGENTGUARD_USERNAME')) || 'default',
    password: first(...names('SIM_TIMEPLUS_PASSWORD', 'TIMEPLUS_PASSWORD', 'AGENTGUARD_PASSWORD')) ?? '',
    db: first('SIM_TIMEPLUS_DB', 'TIMEPLUS_DB', 'AGENTGUARD_DATABASE') || 'ag',
    workspace: first('SIM_TIMEPLUS_WORKSPACE', 'AGENTGUARD_WORKSPACE') || 'default',
    stream: 'agentguard_hook_events',
  };
}

const auth = s => ({ Authorization: 'Basic ' + Buffer.from(`${s.user}:${s.password}`).toString('base64') });
const stamp = ms => new Date(ms).toISOString().replace('T', ' ').replace('Z', '');

async function send(url, init, what) {
  const res = await fetch(url, init);
  const text = await res.text();
  if (!res.ok) throw new Error(`${what}: HTTP ${res.status} ${text.trim().slice(0, 400)}`);
  return text;
}

/** Rows of a bounded SELECT, as objects. */
export async function query(s, sql) {
  if (s.api === 'sql') {
    const text = await send(`${s.url}/?query=${encodeURIComponent(sql + ' FORMAT JSONEachRow')}`, { method: 'POST', headers: auth(s) }, 'query');
    return text.split('\n').filter(Boolean).map(line => JSON.parse(line));
  }
  // The REST query API answers with server-sent events: the header, then batches of rows.
  const text = await send(`${s.url}/${s.workspace}/api/v1beta2/queries`, {
    method: 'POST', body: JSON.stringify({ sql }), headers: { ...auth(s), 'Content-Type': 'application/json', Accept: 'text/event-stream' },
  }, 'query');
  let header = [];
  const rows = [];
  for (const block of text.split(/\n\n+/)) {
    const event = (block.match(/^event: ?(.*)$/m) || [])[1] || 'message';
    const data = block.split('\n').filter(l => l.startsWith('data:')).map(l => l.slice(5).trimStart()).join('\n');
    if (!data) continue;
    let parsed;
    try { parsed = JSON.parse(data); } catch { continue; }
    if (event === 'query') header = parsed.result.header.map(h => h.name);
    else if (event === 'message' && Array.isArray(parsed)) rows.push(...parsed);
    else if (event === 'error') throw new Error('query: ' + data.slice(0, 400));
  }
  return rows.map(r => Object.fromEntries(header.map((name, i) => [name, r[i]])));
}

/**
 * Write hook rows. A row may carry `_tp_time` (epoch ms): the time it is stored under, which is
 * otherwise the time of the write. Past sessions are written with it, so that a page reading
 * "the last hour" finds them where a live session would have put them.
 */
export async function insert(s, rows) {
  if (!rows.length) return;
  const backdated = rows[0]._tp_time !== undefined;
  const columns = backdated ? [...COLUMNS, '_tp_time'] : COLUMNS;
  const data = rows.map(row => columns.map(c => c === 'event_time' || c === '_tp_time' ? stamp(row[c])
    : c === 'event_data' ? (typeof row[c] === 'string' ? row[c] : JSON.stringify(row[c])) : row[c] ?? ''));
  if (s.api === 'sql') {
    await send(`${s.url}/?query=${encodeURIComponent(`INSERT INTO ${s.db}.${s.stream} (${columns.join(', ')}) FORMAT JSONCompactEachRow`)}`,
      { method: 'POST', headers: auth(s), body: data.map(r => JSON.stringify(r)).join('\n') }, 'insert');
  } else {
    await send(`${s.url}/${s.workspace}/api/v1beta2/streams/${s.stream}/ingest?db=${s.db}`,
      { method: 'POST', headers: { ...auth(s), 'Content-Type': 'application/json' }, body: JSON.stringify({ columns, data }) }, 'insert');
  }
}
