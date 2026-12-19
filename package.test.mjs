import {test} from 'node:test';
import assert from 'node:assert/strict';
import {existsSync, readFileSync, readdirSync, statSync} from 'node:fs';
import {dirname, join, normalize} from 'node:path';
import {fileURLToPath} from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));

test('every module a shipped module imports ships too, so the published tool can start', () => {
  const {files} = JSON.parse(readFileSync(join(here, 'package.json'), 'utf8'));
  const shipped = new Set(files.flatMap(f => f.endsWith('.mjs') ? [f] : existsSync(join(here, f)) && statSync(join(here, f)).isDirectory() ? readdirSync(join(here, f)).map(x => `${f}/${x}`) : []));
  const missing = [];
  for (const f of shipped) {
    if (!f.endsWith('.mjs') || f.endsWith('.test.mjs')) continue;
    for (const m of readFileSync(join(here, f), 'utf8').matchAll(/(?:from|import\()\s*'(\.{1,2}\/[^']+\.mjs)'/g)) {
      const target = normalize(join(dirname(f), m[1]));
      if (!shipped.has(target)) missing.push(`${f} imports ${target}`);
    }
  }
  assert.deepEqual(missing, []);
});
