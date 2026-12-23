import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdirSync, mkdtempSync, readFileSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';

function root(decision) {
  const r = mkdtempSync(join(tmpdir(), 'burn-'));
  mkdirSync(join(r, 'records/procedures'), {recursive: true}); mkdirSync(join(r, 'records/decisions'), {recursive: true});
  writeFileSync(join(r, 'records/procedures/pictures.md'), '---\nid: pictures\ntitle: Pictures\n---\n1. Never send pictures of a hand-made page from the packet chat.\n2. Run the build with the tool.\n3. On 9 Dec 18:31 the lead sent mock pictures.\n');
  if (decision) writeFileSync(join(r, 'records/decisions/pictures-real.md'), '---\nid: pictures-real\ntitle: Pictures sent from the packet chat are never of a hand-made page\nstatus: live\nwords: 2026-12-09#w-1\n---\nbody\n');
  return r;
}
const cfg = {recordsDir: 'records', timezone: 'UTC', raw: {}};







test('burn --archive moves a decision out of the live records', async () => {
  const {archiveDecisions} = await import('./burn.mjs');
  const {existsSync} = await import('node:fs');
  const r = root(true);
  assert.deepEqual(archiveDecisions(r, cfg, ['pictures-real', 'missing'], 'his 16 Dec 20:37 (2026-12-16#w-x) says otherwise'), ['pictures-real']);
  assert.ok(!existsSync(join(r, 'records/decisions/pictures-real.md')) && existsSync(join(r, 'records/archive/decisions/pictures-real.md')));
  assert.match(readFileSync(join(r, 'records/archive/decisions/pictures-real.md'), 'utf8'), /^---\narchived: .*\narchived_because: his 16 Dec 20:37 \(2026-12-16#w-x\) says otherwise\n/);
});






