// The replay of real sessions (week.mjs, timeplus-io/apps#217 step 7), on made-up ones. No server: `make test`.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { withFakes } from '../lib/agents.mjs';
import { parseEnv, sourceEnv, inOrder, double, canaries, batches, lastCalls, lastPrompts, tally, differ, pair, summary, about, mask, COLS, CANARY, COPY } from './week-lib.mjs';

const T = Date.UTC(2026, 0, 1);
const ev = (session_id, s, o = {}) => ({ ...Object.fromEntries(COLS.map(c => [c, ''])), hook_name: 'before_tool_call', tool_name: 'Bash', session_id, t: T + s * 1000, at: T + s * 1000 + 50, sn: s, event_data: JSON.stringify({ session_id, cwd: '/work/shop', tool_input: { command: 'ls' } }), ...o });
const f = (event_id, severity, rule_id = 'rp-001', row_id = 'x', session_id = 's1') => ({ event_id, severity, rule_id, row_id, session_id });

test('the login of the source is read from its file, plain or in base64', () => {
  const want = { TIMEPLUS_URL: 'https://x.test', TIMEPLUS_USER: 'ann', TIMEPLUS_PASSWORD: 'a:b=c', TIMEPLUS_API: 'rest', TIMEPLUS_WORKSPACE: 'w1', TIMEPLUS_DB: 'ag' };
  for (const auth of ['ann:a:b=c', '"ann:a:b=c"', Buffer.from('ann:a:b=c').toString('base64'), 'Basic ' + Buffer.from('ann:a:b=c').toString('base64')])
    assert.deepEqual(sourceEnv(parseEnv(`# a note\nTIMEPLUS_URL=https://x.test\nexport TIMEPLUS_TENANT=w1\nTIMEPLUS_BASIC_AUTH=${auth}\n`)), want);
  assert.throws(() => sourceEnv({ TIMEPLUS_URL: 'https://x.test' }), /needs/);
});

test('events are written in the order they arrived, a minute at a time, with their own times', () => {
  const late = ev('s1', 5, { at: T + 200e3 }), list = inOrder([late, ev('s1', 70), ev('s1', 10)]);
  assert.deepEqual(list.map(e => (e.t - T) / 1000), [10, 70, 5], 'a late event stays late');
  assert.deepEqual(batches(list).map(b => b.length), [1, 1, 1]);
  assert.deepEqual(batches([ev('a', 0), ev('b', 59), ev('a', 61)]).map(b => b.length), [2, 1]);
  assert.deepEqual([...lastCalls([ev('a', 3), ev('b', 1), ev('a', 9, { hook_name: 'after_tool_call' }), ev('a', 12, { hook_name: 'permission_request' }), ev('c', 13, { tool_name: '' })])],
    [['a', T + 9000], ['b', T + 1000]], 'the rows before and after a call, for each session');
});

test('no batch holds a call and a prompt of one session: the views look the last prompt up', () => {
  const say = (s, at, text = 'go') => ev(s, at, { hook_name: 'user_prompt_submit', tool_name: '', event_data: JSON.stringify({ prompt: text }) });
  const cut = list => batches(list).map(b => b.length);
  assert.deepEqual(cut([say('a', 0), ev('a', 2)]), [1, 1], 'the call after the prompt');
  assert.deepEqual(cut([ev('a', 0), say('a', 2), ev('a', 3), ev('a', 4)]), [1, 1, 2], 'the prompt after the call');
  assert.deepEqual(cut([say('a', 0), ev('b', 2), ev('b', 3)]), [3], 'another session does not matter');
  assert.deepEqual(cut([say('a', 0, ''), ev('a', 2)]), [2], 'an empty prompt is not stored');
  assert.deepEqual([...lastPrompts([say('a', 0), say('b', 1), say('a', 4), ev('c', 5)])], [['a', T + 4000], ['b', T + 1000]]);
});

test('the double load is a second set of sessions at the same times', () => {
  const [a, b, c] = double([ev('s1', 1), ev('', 2)]);
  assert.equal(b.session_id, COPY + 's1'); assert.equal(b.t, a.t);
  assert.equal(JSON.parse(b.event_data).session_id, COPY + 's1', 'its name in the data follows');
  assert.equal(c.session_id, '');
});

test('canary sessions run through the whole recording and one after it', () => {
  const list = canaries([ev('s1', 0), ev('s1', 13 * 3600)]);
  assert.deepEqual([...new Set(list.map(e => e.session_id))], [0, 1, 2].map(i => CANARY + i));
  assert.ok(Math.max(...list.map(e => e.t)) > T + 13 * 3600e3);
  for (const e of list) assert.deepEqual(Object.keys(e).sort(), [...COLS, 't', 'at', 'sn'].sort());
});

test('a copy is held against its source per hour, in events and in bytes', () => {
  const list = [ev('s1', 0), ev('s2', 10), ev('s1', 4000)], a = tally(list);
  assert.equal(a.events, 3); assert.equal(a.sessions, 2);
  assert.deepEqual(differ(a, tally(list)), []);
  assert.equal(differ(a, tally(list.slice(1))).length, 1, 'an event is missing');
  assert.equal(differ(a, tally([ev('s1', 0, { event_data: '{}' }), ...list.slice(1)])).length, 1, 'the text was cut');
});

test('findings pair by tool call, and the highest severity of each version counts', () => {
  const calls = new Map([['e1', 'c1'], ['e1b', 'c1']]);
  const pairs = pair([f('e1', 'critical'), f('e1', 'info', 'rp-004'), f('e2', 'warning'), f('e3', 'warning'), f('e5', 'Critical')],
    [f('e1b', 'critical', 'rp-003'), f('e2', 'info'), f('e4', 'critical'), f('e5', 'warning')], calls);
  const by = Object.fromEntries(pairs.map(p => [p.key, p.kind]));
  assert.deepEqual(by, { 's1|c1': 'same', 's1|e2': 'lower', 's1|e3': 'only old', 's1|e4': 'only new', 's1|e5': 'lower' });
  const s = summary(pairs);
  assert.deepEqual(s.old, { critical: 2, warning: 2, info: 0 });
  assert.deepEqual(s.new, { critical: 2, warning: 1, info: 1 });
  assert.deepEqual(s.alarms, { old: 4, new: 3, gone: 2, lowered: 1, added: 1, new_critical: 1 });
  assert.equal(s.changes['only new']['- → rp-001/x:critical'], 1);
  assert.equal(pair([f('e1', 'info')], [f('e1', 'info', 'rp-001', 'x', 's2')]).length, 2, 'the same event id in another session is another event');
});

test('what a session is about: its directory and the input of its calls', () => {
  const x = about([ev('s1', 0, { event_data: JSON.stringify({ cwd: '/w/AgentGuard/x' }) }), ev('s1', 1), ev('s1', 2, { event_data: JSON.stringify({ cwd: '/w', tool_input: { command: 'cd agentguard' } }) }), ev('s1', 3, { event_data: 'not json' })], 'agentguard').get('s1');
  assert.deepEqual(x, { events: 4, cwd: 1, calls: 4, named: 2 });
});

test('a text for the list holds no secret', () => {
  const secrets = ['<<GHP>>', '<<AKIA>>'].map(withFakes);
  for (const s of secrets) { assert.notEqual(s, '<<GHP>>'); assert.ok(!mask(`curl -H 'X: ${s}' https://x.test`).includes(s)); }
  for (const [text, hidden] of [['curl -u ann:hunter2222 https://x.test', 'hunter2222'], ['psql postgres://ann:pa55word@db/x', 'pa55word'], ['Authorization: Bearer abcdefgh1234', 'abcdefgh1234'],
    ['https://x.test/a?access_token=zz9&b=1', 'zz9'], ['x ' + 'a1b2c3d4'.repeat(4), 'a1b2c3d4'], ['DB_PASSWORD="correct horse"', 'correct']]) assert.ok(!mask(text).includes(hidden), text);
  assert.equal(mask('git push origin main'), 'git push origin main');
  assert.ok(mask('ab '.repeat(300)).length < 410);
});
