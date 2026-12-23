import {test} from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync, spawnSync} from 'node:child_process';
import {mkdtempSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname, join, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';

const RECOLLECTOR = resolve(dirname(fileURLToPath(import.meta.url)), 'recollector.mjs');
const ENV = {...process.env, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null'};
const run = (root, args) => spawnSync(process.execPath, [RECOLLECTOR, '--root', root, ...args], {encoding: 'utf8', env: ENV});

test('a parked topic parks matching work, brief warns, and unpark brings it back', () => {
  const root = mkdtempSync(join(tmpdir(), 'park-'));
  execFileSync('git', ['init', '-q'], {cwd: root, env: ENV});
  run(root, ['init']);
  writeFileSync(join(root, 'records/config.json'), JSON.stringify({timezone: 'UTC'}, null, 2));
  const cite = /recorded (\S+)/.exec(run(root, ['save', 'printing is parked, it is not important now']).stdout)[1];
  for (const t of ['Printing: margins on the second page', 'Printing in the phone app keeps its preview', 'Save conflict copies']) assert.equal(run(root, ['item', 'open', t]).status, 0);
  assert.notEqual(run(root, ['item', 'park', 'Printing', '--match', '^printing\\b']).status, 0, 'park without the person\'s words is refused');
  const p = run(root, ['item', 'park', 'Printing', '--match', '^printing\\b', '--except', '\\bphone\\b', '--words', cite]);
  assert.equal(p.status, 0, p.stderr);
  assert.match(p.stdout, /parked printing: 1 live item/);
  const listed = run(root, ['about', '--parked', 'printing']).stdout;
  assert.match(listed, /Printing: margins/);
  assert.doesNotMatch(listed, /phone app|Save conflict/);
  assert.match(run(root, ['about', 'printing margins fix']).stdout, /^PARKED: "printing margins fix" falls under Printing/);
  assert.doesNotMatch(run(root, ['about', 'save conflict copies']).stdout, /PARKED:/);
  assert.match(run(root, ['board', '--full']).stdout, /PARKED BY THE PERSON'S WORDS .*Printing \(1\)/);
  assert.equal(run(root, ['item', 'unpark', 'printing', '--words', cite]).status, 0);
  assert.doesNotMatch(run(root, ['board', '--full']).stdout, /PARKED BY THE PERSON'S WORDS/);
});
