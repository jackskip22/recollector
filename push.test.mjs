import {test} from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync, spawnSync} from 'node:child_process';
import {mkdtempSync, readFileSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname, join, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';

const RECOLLECTOR = resolve(dirname(fileURLToPath(import.meta.url)), 'recollector.mjs');
const ENV = {...process.env, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null', GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t',
  GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t'};
const git = (cwd, ...args) => execFileSync('git', args, {cwd, encoding: 'utf8', env: ENV});
const run = (root, args) => spawnSync(process.execPath, [RECOLLECTOR, '--root', root, ...args], {encoding: 'utf8', env: ENV});

test('two agents who update the same item and push both land, with both changes and no markers', () => {
  const dir = mkdtempSync(join(tmpdir(), 'push-'));
  const remote = join(dir, 'remote.git'), a = join(dir, 'a'), b = join(dir, 'b');
  git(dir, 'init', '-q', '--bare', '-b', 'main', remote);
  git(dir, 'clone', '-q', remote, a);
  git(a, 'checkout', '-q', '-b', 'main');
  run(a, ['init']);
  git(a, 'add', '-A'); git(a, 'commit', '-qm', 'recollector init');
  run(a, ['item', 'open', 'Ship blue', '--holder', 'me']);
  const made = run(a, ['push']);
  assert.equal(made.status, 0, made.stderr + made.stdout);
  git(dir, 'clone', '-q', remote, b);
  run(a, ['item', 'update', 'ship-blue', '--status', 'running']);
  run(b, ['item', 'update', 'ship-blue', '--holder', 'you', '--note', 'from b']);
  const first = run(a, ['push']), second = run(b, ['push']);
  assert.equal(first.status, 0, first.stderr);
  assert.equal(second.status, 0, second.stderr);
  assert.match(second.stdout, /pushed the records to main/);
  const item = readFileSync(join(b, 'records', 'work', 'ship-blue.md'), 'utf8');
  assert.match(item, /status: running/);
  assert.match(item, /holder: you/);
  assert.doesNotMatch(item, /<<<<<<<|>>>>>>>/);
});

test('push with nothing new says so and still lands', () => {
  const dir = mkdtempSync(join(tmpdir(), 'push-'));
  const remote = join(dir, 'remote.git'), a = join(dir, 'a');
  git(dir, 'init', '-q', '--bare', '-b', 'main', remote);
  git(dir, 'clone', '-q', remote, a);
  git(a, 'checkout', '-q', '-b', 'main');
  run(a, ['init']);
  assert.equal(run(a, ['push']).status, 0);
  const again = run(a, ['push']);
  assert.equal(again.status, 0, again.stderr);
  assert.match(again.stdout, /nothing new to commit/);
});

test('push never shares a record with conflict markers in it', () => {
  const dir = mkdtempSync(join(tmpdir(), 'push-'));
  const remote = join(dir, 'remote.git'), a = join(dir, 'a');
  git(dir, 'init', '-q', '--bare', '-b', 'main', remote);
  git(dir, 'clone', '-q', remote, a);
  git(a, 'checkout', '-q', '-b', 'main');
  run(a, ['init']);
  run(a, ['item', 'open', 'Ship blue', '--holder', 'me']);
  const file = join(a, 'records', 'work', 'ship-blue.md');
  writeFileSync(file, readFileSync(file, 'utf8').replace('status: open\n', '<<<<<<< HEAD\nstatus: open\n=======\nstatus: running\n>>>>>>> other\n'));
  const refused = run(a, ['push']);
  assert.equal(refused.status, 1);
  assert.match(refused.stderr, /conflict markers in records\/work\/ship-blue\.md/);
});
