// Browser check of what the Agent Monitor shows before anything is selected (timeplus-io/apps#157):
// `make test-monitor-ui`. The page opens quiet: no activity map, no live trace, and in a session
// trace no turn waterfall and no span detail. Each of them shows after the viewer selects what it
// is about, and closes when that is selected again.
//
// The page is served by a small stand-in for the console in this file: it serves the bundles of
// web/ where the console serves them and answers the page's queries with two sessions of sample
// rows. A bounded query ends; a streaming one stays open with no rows.
//
// SHOTS=<directory> also saves a picture of each state.
//
// Needs Playwright with Chromium (`npm install` in apps/agentguard, then `npx playwright install chromium`).
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';
import { extname, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';

let chromium;
try { ({ chromium } = await import('playwright')); }
catch { console.error('Playwright is not installed: run `npm install` in apps/agentguard, then `npx playwright install chromium`.'); process.exit(2); }

const WEB = fileURLToPath(new URL('../../../web/', import.meta.url));
const APP = '/default/apps/io.timeplus.agentguard/ui/';
const PAGE = APP + 'agent-monitor/index.html?workspace=default&app_id=io.timeplus.agentguard&db=ag';
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.woff2': 'font/woff2', '.css': 'text/css' };

// ---- sample rows: session A has a start, then two turns (three parts in the turn band); session B is one prompt old ----
const A = 'aaaa1111-0000-4000-8000-000000000001', B = 'bbbb2222-0000-4000-8000-000000000002', now = Date.now(), ago = s => now - s * 1000;
const ev = (session_id, ts, event_type, more = {}) => ({ ts, event_type, agent_type: 'claudecode', agent_id: 'host.local', session_id, tool_name: '', tool_arg: '', tool_success: true, tool_duration_ms: 0,
  raw_hook_name: '', user_message: '', assistant_message: '', ask_text: '', note: '', cwd: session_id === A ? '/w/payments-api' : '/w/docs', source: '', call_id: '', sub_id: '', sub_name: '', asked: '', side: '', ...more });
const tool = (sid, id, name, arg, start, ms) => [ev(sid, start, 'tool_invoke', { tool_name: name, tool_arg: arg, call_id: id, raw_hook_name: 'before_tool_call' }),
  ev(sid, start + ms, 'tool_complete', { tool_name: name, call_id: id, tool_duration_ms: ms, raw_hook_name: 'after_tool_call' })];
const EVENTS = [
  ev(A, ago(300), 'session_start'), ev(A, ago(290), 'user_input', { user_message: 'Run the tests' }),
  ...tool(A, 'a1', 'Bash', 'npm test', ago(280), 4000), ...tool(A, 'a2', 'Read', '/w/payments-api/src/a.ts', ago(270), 300),
  ev(A, ago(260), 'llm_response', { assistant_message: 'Two tests fail.' }),
  ev(A, ago(120), 'user_input', { user_message: 'Fix the first one' }),
  ...tool(A, 'a3', 'Edit', '/w/payments-api/src/a.ts', ago(110), 200), ...tool(A, 'a4', 'Bash', 'npm test', ago(100), 5000),
  ev(A, ago(90), 'llm_response', { assistant_message: 'Fixed.' }),
  ev(B, ago(200), 'session_start'), ev(B, ago(190), 'user_input', { user_message: 'Summarize the README' }), ...tool(B, 'b1', 'Read', '/w/docs/README.md', ago(180), 250),
];
const llm = (session_id, ts) => Object.entries({ 'llm.call': 1, 'llm.latency_ms': 2000, 'llm.input_tokens': 10, 'llm.output_tokens': 100, 'llm.cache_read_tokens': 50000, 'llm.cache_write_tokens': 500 })
  .map(([metric_name, metric_value]) => ({ ts, session_id, agent_type: 'claudecode', metric_name, metric_value, model: 'claude-x', provider: 'anthropic', side: '' }));
const METRICS = [llm(A, ago(284)), llm(A, ago(262)), llm(A, ago(112)), llm(A, ago(92)), llm(B, ago(184))].flat();

const asked = []; // every statement the page sent
function answer(sql) {
  const mine = rows => { const m = /session_id = '([^']+)'/.exec(sql); return m ? rows.filter(r => r.session_id === m[1]) : rows; };
  if (sql.includes('input_chars') || sql.includes('agentguard_hook_events')) return []; // span detail, compactions
  if (sql.includes('agentguard_cim_metrics')) return mine(METRICS);
  if (sql.includes('agentguard_cim_event')) return mine(EVENTS);
  return [];
}
const head = rows => `event: query\ndata: ${JSON.stringify({ status: 'running', result: { header: Object.keys(rows[0] || { ts: 0 }).map(name => ({ name, type: 'string' })) } })}\n\n`;
const server = createServer((req, res) => {
  const path = decodeURIComponent(req.url.split('?')[0]);
  if (req.method === 'POST' && path.endsWith('/api/v1beta2/queries')) {
    let body = '';
    req.on('data', c => { body += c; }).on('end', () => {
      let sql = ''; try { sql = JSON.parse(body).sql || ''; } catch { /* answered as an empty result */ }
      asked.push(sql); res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      if (!sql.includes('table(')) { res.write(head([])); return; } // a streaming query: open, nothing new
      const rows = answer(sql);
      res.end(head(rows) + (rows.length ? `data: ${JSON.stringify(rows.map(r => Object.values(r)))}\n\n` : '') + `event: query\ndata: ${JSON.stringify({ status: 'finished' })}\n\n`);
    });
    return;
  }
  if (req.method === 'GET' && path.startsWith(APP)) {
    const file = normalize(WEB + path.slice(APP.length));
    if (file.startsWith(WEB)) try { const data = readFileSync(file); res.writeHead(200, { 'Content-Type': TYPES[extname(file)] || 'application/octet-stream' }); res.end(data); return; } catch { /* not found */ }
  }
  res.writeHead(404); res.end('not found'); // also the agent's status: no model, so no AI buttons
});
await new Promise(done => server.listen(0, '127.0.0.1', done));
const url = `http://127.0.0.1:${server.address().port}`;

// Runs in the page: what is shown and what is selected.
const look = () => {
  const shown = id => { const e = document.getElementById(id); return !!e && e.getClientRects().length > 0; };
  const pressed = sel => [...document.querySelectorAll(sel)].filter(b => b.getAttribute('aria-pressed') === 'true').length;
  const w = id => Math.round(document.getElementById(id).getBoundingClientRect().width);
  return { map: shown('map'), showMap: shown('show-map'), focus: shown('focus'), lanes: document.querySelectorAll('#lanes .lane').length, lanesOn: pressed('#lanes button'), bubblesOn: pressed('#bubbles button'),
    name: document.getElementById('focus-h').textContent, river: shown('river'), wf: shown('wf'), detail: shown('detail'), band: shown('band'), turns: document.querySelectorAll('#turns button').length,
    turnsOn: pressed('#turns button'), spans: document.querySelectorAll('#spans .sp').length, spansOn: pressed('#spans .sp'), wfHead: document.getElementById('wf-h').textContent, wfWide: shown('wf') ? w('wf') / w('trace') : 0,
    hash: location.hash, errors: document.getElementById('err').hidden ? '' : document.getElementById('errmsg').textContent };
};

const browser = await chromium.launch(), errors = [];
let steps = 0;
try {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  page.on('pageerror', e => errors.push(String(e)));
  const see = async (what, want) => { await page.waitForTimeout(120); if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/${String(steps + 1).padStart(2, '0')}-${what.replace(/\W+/g, '-')}.png`, fullPage: true }); const got = await page.evaluate(look); steps++; for (const k in want) assert.deepEqual(got[k], want[k], `${what}: ${k} is ${JSON.stringify(got[k])}, not ${JSON.stringify(want[k])}`); return got; };
  const details = () => asked.filter(q => q.includes('input_chars') || q.includes('llm_call') || q.includes('post_model_request')).length;

  // ---- the monitor
  await page.goto(url + PAGE); await page.waitForSelector('#lanes .lane');
  await see('first load', { map: false, showMap: true, focus: false, lanes: 2, lanesOn: 0, errors: '' });
  await page.waitForTimeout(1300); // the page draws again every second: still nothing selected
  await see('a second later', { focus: false, lanesOn: 0 });
  await page.click('#lanes .lane:first-child button');
  await see('a lane selected', { focus: true, lanesOn: 1, name: 'payments-api · aaaa1111' });
  await page.click('#lanes .lane:first-child button');
  await see('the same lane again', { focus: false, lanesOn: 0 });
  await page.click('#show-map');
  await see('map shown', { map: true, showMap: false, bubblesOn: 0, focus: false });
  await page.click('#bubbles button');
  await see('a bubble selected', { focus: true, bubblesOn: 1, lanesOn: 1 });
  await page.reload(); await page.waitForSelector('#lanes .lane');
  await see('after a reload', { map: true, focus: false, lanesOn: 0, bubblesOn: 0 });
  await page.click('#hide-map');
  await see('map hidden again', { map: false, showMap: true });

  // ---- the session trace
  await page.click('#lanes .lane:first-child button'); await page.click('#f-sum a.btn');
  await page.waitForSelector('#turns button');
  await see('a session opened', { river: true, wf: false, detail: false, band: false, turns: 3, turnsOn: 0, hash: '#s=' + A, errors: '' });
  assert.equal(details(), 0, 'a session opened: a span detail was read before a span was selected');
  await page.click('#turns button:nth-child(2)');
  const one = await see('turn 1 selected', { wf: true, detail: false, band: true, turnsOn: 1, spansOn: 0, hash: '#s=' + A + '&t=1' });
  assert.ok(one.wfHead.startsWith('Turn 1 of 2') && one.spans > 2, 'turn 1 selected: the waterfall shows ' + one.wfHead);
  assert.ok(one.wfWide > 0.95, `turn 1 selected: the waterfall has ${Math.round(one.wfWide * 100)}% of the row with no span detail beside it`);
  assert.equal(details(), 0, 'turn 1 selected: a span detail was read before a span was selected');
  await page.click('#spans .sp:nth-child(3)');
  await see('a span selected', { wf: true, detail: true, spansOn: 1 });
  assert.ok(details() > 0, 'a span selected: its detail was not read');
  await page.click('#spans .sp:nth-child(3)');
  await see('the same span again', { wf: true, detail: false, spansOn: 0 });
  await page.click('#spans .sp:nth-child(1)');
  await see('another span selected', { detail: true, spansOn: 1 });
  await page.click('#turns button:nth-child(3)');
  const two = await see('turn 2 selected', { wf: true, detail: false, turnsOn: 1, spansOn: 0, hash: '#s=' + A + '&t=2' });
  assert.ok(two.wfHead.startsWith('Turn 2 of 2'), 'turn 2 selected: the waterfall shows ' + two.wfHead);
  await page.click('#turns button:nth-child(3)');
  await see('the same turn again', { wf: false, detail: false, band: false, turnsOn: 0, hash: '#s=' + A });

  // ---- back: no session is selected for the viewer
  await page.click('#back'); await page.waitForSelector('#lanes .lane');
  await see('back to all agents', { focus: false, lanesOn: 0, river: false });

  // ---- a link with a turn selects that turn, and nothing more
  await page.goto('about:blank'); await page.goto(url + PAGE + '#s=' + A + '&t=2'); await page.waitForSelector('#turns button');
  const linked = await see('a link with a turn', { wf: true, detail: false, band: true, turnsOn: 1, spansOn: 0 });
  assert.ok(linked.wfHead.startsWith('Turn 2 of 2'), 'a link with a turn: the waterfall shows ' + linked.wfHead);
  await page.close();
} finally { await browser.close(); server.closeAllConnections(); await new Promise(r => server.close(r)); }
assert.deepEqual(errors, [], 'errors in the page');
console.log(`ok: ${steps} states of the Agent Monitor: it opens with no activity map and no live trace, a session trace opens with no turn and no span selected, each panel shows for what is selected and closes when that is selected again, and Back to all agents selects no session`);
