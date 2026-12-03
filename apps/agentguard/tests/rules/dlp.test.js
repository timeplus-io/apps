// Unit tests of rp-002's secret scanner with the settings the rule ships with
// (timeplus-io/apps#116). No server: `make test`. The live check (`make test-rules`) replays the
// same cases through the installed views, once per agent format.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { rows, PACKS_ON, FLOWS } from '../../rules/rp002.mjs';
import { FAKE, withFakes } from '../lib/agents.mjs';

const load = (file, names) => new Function(readFileSync(new URL(`../../udf/${file}`, import.meta.url), 'utf8') + `; return { ${names} };`)();
const { agDlpScan, agSha256Hex8, agEntropy } = load('ag_dlp.js', 'agDlpScan, agSha256Hex8, agEntropy');
const { agExtract } = load('ag_tool_extract.js', 'agExtract');
const { ag_glob_find } = load('ag_match.js', 'ag_glob_find');
const of = key => rows.filter(r => r[0] === key && r[5] !== false).map(r => r[1]);
const P = rows.filter(r => r[0] === 'secret_pattern');
const scan = (texts, names, segments = [], packs = PACKS_ON) =>
  agDlpScan(texts, names, segments, P.map(r => r[1]), P.map(r => r[3]), packs, of('allow_value'), [], of('egress_command'), of('local_target'), 3.5);
const { cases } = JSON.parse(readFileSync(new URL('./cases-rp002.json', import.meta.url), 'utf8'));
const RANK = { '': 0, seen: 1, handled: 2, leaves: 3 };

test('SHA-256 and entropy are computed right', () => {
  assert.equal(agSha256Hex8('abc'), 'ba7816bf');
  assert.equal(agSha256Hex8(''), 'e3b0c442');
  for (const s of ['é'.repeat(70), 'x'.repeat(55), 'x'.repeat(56), 'x'.repeat(64), '密钥 key']) {   // block edges, multi-byte text
    assert.equal(agSha256Hex8(s), createHash('sha256').update(s).digest('hex').slice(0, 8), JSON.stringify(s.slice(0, 12)));
  }
  assert.equal(agEntropy('aaaa'), 0);
  assert.equal(agEntropy('abcd'), 2);
});

test('every case gives its flow, as the rule view computes it', () => {
  assert.ok(cases.filter(c => c.flow === null).length >= 10, 'benign cases');
  for (const f of FLOWS) assert.ok(cases.some(c => c.flow === f), `no case for flow ${f}`);
  for (const c of cases) {
    let top = '';
    const up = f => { if (RANK[f] > RANK[top]) top = f; };
    for (const a of withFakes(c.actions)) {
      if (a.kind === 'prompt' || a.kind === 'reply') { up(scan([a.text], ['message'])[0]); continue; }
      const input = { shell: { command: a.command }, write: { file_path: a.path, content: a.content }, fetch: { url: a.url }, read: { file_path: a.path } }[a.kind];
      const x = agExtract('Tool', JSON.stringify([input]), a.result ?? '');
      up(scan([x.command, x.content, x.tool_args_flat, x.urls.join(' ')], ['command', 'content', 'args', 'url'], [...x.cmd_lines, ...x.cmd_pipelines])[0]);
      if (a.result !== undefined) up(scan([x.result_text], ['result'])[0]);
      const [path] = ag_glob_find([x.file_paths], [of('sensitive_path')])[0];
      if (path && !ag_glob_find([[path]], [of('sensitive_path_ignore')])[0][0]) up(x.write_paths.includes(path) ? 'handled' : 'seen');
    }
    assert.equal(top || null, c.flow, c.id);
  }
});

test('a finding never carries the value, and names the most specific type', () => {
  const [flow, f] = scan([`GITHUB_TOKEN=${FAKE.GHP}`], ['result']);
  const o = JSON.parse(f);
  assert.deepEqual([flow, o.type, o.pack, o.fp.length], ['seen', 'GitHub token', 'vcs_tokens', 8]);
  assert.ok(!f.includes(FAKE.GHP) && o.masked.length < 14, f);
  assert.equal(JSON.parse(scan([`again ${FAKE.GHP}`], ['message'])[1]).fp, o.fp, 'the same secret has the same fingerprint anywhere');
});

test('a pack that is off finds nothing; personal data needs its pack and a valid card number', () => {
  assert.deepEqual(scan([`x ${FAKE.GHP}`], ['result'], [], ['cloud_keys']), ['']);
  const pii = 'ssn 078-05-1120, card 4111 1111 1111 1111, not a card 4111 1111 1111 1112';
  assert.deepEqual(scan([pii], ['result']), [''], 'pii_basic is off by default');
  const types = scan([pii], ['result'], [], ['pii_basic']).slice(1).map(f => JSON.parse(f).type).sort();
  assert.deepEqual(types, ['Payment card number', 'US social security number']);
});

test('every seeded pattern compiles, and each has a pack', () => {
  for (const r of P) {
    assert.doesNotThrow(() => new RegExp(r[1].replace(/^\(\?i\)/, '')), r[1]);
    assert.match(r[3], /^[a-z_]+\/[^/]+(\/entropy)?$/, r[1]);
  }
});
