import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdirSync, mkdtempSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {newestLines, statusLines} from './brief.mjs';

const cfg = {recordsDir: 'records', timezone: 'UTC', views: [], areas: ['team'], raw: {}};
function root() {
  const r = mkdtempSync(join(tmpdir(), 'newest-'));
  for (const d of ['procedures', 'words', 'work', 'decisions']) mkdirSync(join(r, 'records', d), {recursive: true});
  writeFileSync(join(r, 'records/procedures/product-video-shrinker.md'), '---\nid: product-video-shrinker\ntitle: Video Shrinker\nspec: video-shrinker\nnames: Video Shrinker, shrinker.video\n---\n1. Build it.\n');
  writeFileSync(join(r, 'records/words/2026-12-10.md'), '---\ndate: 2026-12-10\n---\n## w-old\ntime: 2026-12-10 09:00 AWST\nsource: prompt\n\n> video shrinker for android save is broken, fix the save\n\n## w-sub\ntime: 2026-12-10 22:14 AWST\nsource: prompt\n\n> shrinker and opus both submitted to play now\n\n## w-agent\ntime: 2026-12-10 23:00 AWST\nsource: docs/RELEASING.md\n\n> shrinker is live everywhere\n');
  writeFileSync(join(r, 'records/work/vs-android-save.md'), '---\nid: vs-android-save\ntitle: Video Shrinker for Android save\nstatus: in-flight\n---\n');
  writeFileSync(join(r, 'records/work/vs-ios.md'), '---\nid: vs-ios\ntitle: Video Shrinker for iOS\nstatus: in-flight\n---\n');
  return r;
}

test("a brief that names a product shows his newest words on it first, a short status word on top, and no agent's words", () => {
  const lines = newestLines(root(), cfg, 'Video Shrinker for Android save');
  assert.match(lines[0], /^OWNER NEWEST WORDS ON VIDEO SHRINKER/);
  assert.match(lines[1], /STATUS: "shrinker and opus both submitted to play now" \(2026-12-10#w-sub\)/);
  assert.match(lines[2], /w-old/);
  assert.equal(lines.length, 3);
  assert.deepEqual(newestLines(root(), cfg, 'the Door logger'), []);
});

test('his status word lists the open items of that product on the platform he names', () => {
  const lines = statusLines(root(), cfg, 'shrinker and opus both submitted to play now');
  assert.match(lines[0], /^OWNER GAVE A STATUS FOR VIDEO SHRINKER/);
  assert.deepEqual(lines.slice(1).map(l => l.split(':')[0]), ['- vs-android-save']);
  assert.deepEqual(statusLines(root(), cfg, 'video shrinker save is still broken'), []);
});
