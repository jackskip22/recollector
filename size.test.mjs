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
    '1. A packet zip carries every file its work needs. (2026-12-01#w-0)\n' +
    Array.from({length: 29}, (_, i) => `${i + 2}. Step ${i + 2}. (2026-12-0${(i + 1) % 9 + 1}#w-${i + 1})`).join('\n') + '\n');
  const d = (id, words, title = id) => writeFileSync(join(r, `records/decisions/${id}.md`), `---\nid: ${id}\ntitle: ${title}\nstatus: live\n${words ? `words: ${words}\n` : ''}---\nbody\n`);
  d('carried', '2026-12-01#w-0', 'Every packet zip carries the files its work needs'); d('cited', '2026-12-02#w-1', 'Watercolor looks are parked');
  d('own', '2026-12-05#w-other'); d('bare', '');
  return r;
}

test('procedures have no total size, so a rule is never dropped to make room', () => {
  const s = recordsSize(root(), cfg);
  assert.equal(s.procKB, undefined);
  assert.equal(s.inSteps, 1);
  const line = sizeLines(root(), cfg).join('\n');
  assert.match(line, /4 live decisions \(keep under 2: 1 have no words of the person, 1 are already carried whole by procedure steps\)/);
  assert.doesNotMatch(line, /KB|steps \(/);
});

test('a step that cites the same words for another rule does not carry the decision', () => {
  const s = recordsSize(root(), cfg);
  assert.equal(s.inSteps, 1, 'step 2 cites the words of "Watercolor looks are parked" but says something else');
});
