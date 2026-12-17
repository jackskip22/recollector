import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdirSync, mkdtempSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {recordsSize, sizeLines} from './size.mjs';

const cfg = {recordsDir: 'records', timezone: 'UTC', raw: {size: {decisions: 2}}};
function root() {
  const r = mkdtempSync(join(tmpdir(), 'size-'));
  mkdirSync(join(r, 'records/procedures'), {recursive: true}); mkdirSync(join(r, 'records/decisions'), {recursive: true});
  writeFileSync(join(r, 'records/procedures/send.md'), '---\nid: send\ntitle: Send a packet\n---\n' +
    Array.from({length: 30}, (_, i) => `${i + 1}. Step ${i + 1}. (2026-12-0${i % 9 + 1}#w-${i})`).join('\n') + '\n');
  const d = (id, words) => writeFileSync(join(r, `records/decisions/${id}.md`), `---\nid: ${id}\ntitle: ${id}\nstatus: live\n${words ? `words: ${words}\n` : ''}---\nbody\n`);
  d('carried', '2026-12-01#w-0'); d('own', '2026-12-05#w-other'); d('bare', '');
  return r;
}

test('procedures have no total size, so a rule is never dropped to make room', () => {
  const s = recordsSize(root(), cfg);
  assert.equal(s.procKB, undefined);
  assert.equal(s.inSteps, 1);
  const line = sizeLines(root(), cfg).join('\n');
  assert.match(line, /3 live decisions \(keep under 2: 1 have no words of the person, 1 are already carried whole by procedure steps\)/);
  assert.doesNotMatch(line, /KB|steps \(/);
});
