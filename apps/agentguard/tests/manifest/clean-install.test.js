// AgentGuard is installed clean until its official release (timeplus-io/apps#202): no file of the manifest
// exists only to move an installed version forward, and no resource carries a version in its name.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';

const here = new URL('../../', import.meta.url);
const manifest = readFileSync(new URL('manifest.yaml', here), 'utf8');
const files = [...manifest.matchAll(/^  - file: (ddl\/\S+)\n    type: (\S+)\n    name: (\S+)$/gm)].map(m => ({ file: m[1], type: m[2], name: m[3] }));
const body = f => readFileSync(new URL(f, here), 'utf8').split('\n').filter(l => !l.trim().startsWith('--')).join('\n').trim();

test('every ddl file is in the manifest, once, in the order of its number', () => {
  const disk = readdirSync(new URL('ddl/', here)).map(f => 'ddl/' + f).sort();
  assert.deepEqual(files.map(f => f.file), disk);
});

test('no file drops, alters or deletes: a new version is a clean install (#202)', () => {
  for (const f of files) assert.doesNotMatch(body(f.file), /^(DROP|ALTER|DELETE)\b/i, f.file);
  // the first file refuses an upgrade; every other system file seeds rows
  assert.equal(files[0].file, 'ddl/001_clean_install_only.sql');
  assert.match(body(files[0].file), /^SELECT throw_if\(count\(\) > 0, [^\n]+\nFROM system\.tables WHERE database = '\{\{ \.DB \}\}'$/);
  for (const f of files.slice(1).filter(f => f.type === 'system')) assert.match(body(f.file), /^INSERT INTO /, `${f.file}: a system file seeds rows`);
});

test('no resource has a version in its name (#202)', () => {
  for (const f of files) {
    assert.doesNotMatch(f.name, /_v\d+$/, f.file);
    assert.doesNotMatch(f.file, /_v\d+\.sql$/, f.file);
  }
  // a name of the database (`{{ .DB }}.x_v2`), the resources a file reads or writes
  for (const f of files) assert.doesNotMatch(body(f.file), /\{\{ \.DB \}\}\.[a-z_]+_v\d+\b/, `${f.file} names a versioned resource`);
});
