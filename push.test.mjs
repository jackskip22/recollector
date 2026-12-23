import {test} from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync, spawn, spawnSync} from 'node:child_process';
import {mkdirSync, mkdtempSync, readFileSync, writeFileSync} from 'node:fs';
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
  const made = run(a, ['sync']);
  assert.equal(made.status, 0, made.stderr + made.stdout);
  git(dir, 'clone', '-q', remote, b);
  run(a, ['item', 'update', 'ship-blue', '--status', 'running']);
  run(b, ['item', 'update', 'ship-blue', '--holder', 'you', '--note', 'from b']);
  const first = run(a, ['sync']), second = run(b, ['sync']);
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
  assert.equal(run(a, ['sync']).status, 0);
  const again = run(a, ['sync']);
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
  const refused = run(a, ['sync']);
  assert.equal(refused.status, 1);
  assert.match(refused.stderr, /conflict markers in records\/work\/ship-blue\.md/);
});

test('what a one-sided merge dropped is put back before anything is sent, and named', () => {
  const dir = mkdtempSync(join(tmpdir(), 'push-'));
  const remote = join(dir, 'remote.git'), a = join(dir, 'a'), b = join(dir, 'b'), bin = join(dir, 'bin');
  git(dir, 'init', '-q', '--bare', '-b', 'main', remote);
  git(dir, 'clone', '-q', remote, a);
  git(a, 'checkout', '-q', '-b', 'main');
  run(a, ['init']);
  for (const [f, t] of [['notes/list.md', 'short\n'], ['notes/gone.md', 'x\n'], ['notes/mine.md', 'x\n']]) { mkdirSync(join(a, 'notes'), {recursive: true}); writeFileSync(join(a, f), t); }
  git(a, 'add', '-A'); git(a, 'commit', '-qm', 'start'); git(a, 'push', '-q', '-u', 'origin', 'main');
  git(dir, 'clone', '-q', remote, b);
  writeFileSync(join(b, 'notes/list.md'), 'a long list of words\n'); writeFileSync(join(b, 'notes/a new one.md'), 'new\n');
  git(b, 'rm', '-q', 'notes/gone.md'); git(b, 'add', '-A'); git(b, 'commit', '-qm', 'theirs'); git(b, 'push', '-q');
  writeFileSync(join(a, 'notes/mine.md'), 'ours\n'); git(a, 'commit', '-qam', 'ours');
  const real = execFileSync('sh', ['-c', 'command -v git'], {encoding: 'utf8'}).trim();
  mkdirSync(bin);
  writeFileSync(join(bin, 'git'), `#!/bin/bash\nfor x in "$@"; do if [ "$x" = merge ]; then exec ${real} "\${@/#--no-edit/--strategy=ours}"; fi; done\nexec ${real} "$@"\n`, {mode: 0o755});
  const res = spawnSync(process.execPath, [RECOLLECTOR, '--root', a, 'sync'], {encoding: 'utf8', env: {...ENV, PATH: `${bin}:${process.env.PATH}`}});
  assert.equal(res.status, 0, res.stderr + res.stdout);
  assert.match(res.stdout, /^put back 3 files a merge had dropped: notes\/a new one\.md, notes\/gone\.md, notes\/list\.md$/m);
  const there = f => { try { return git(remote, 'show', `main:${f}`); } catch { return null; } };
  assert.equal(there('notes/list.md'), 'a long list of words\n');
  assert.equal(there('notes/a new one.md'), 'new\n');
  assert.equal(there('notes/gone.md'), null);
  assert.equal(there('notes/mine.md'), 'ours\n');
});

test('two syncs in one checkout at the same moment both finish, and nothing of the other machine is lost', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'push-'));
  const remote = join(dir, 'remote.git'), a = join(dir, 'a'), b = join(dir, 'b');
  git(dir, 'init', '-q', '--bare', '-b', 'main', remote);
  git(dir, 'clone', '-q', remote, a);
  git(a, 'checkout', '-q', '-b', 'main');
  run(a, ['init']);
  git(a, 'add', '-A'); git(a, 'commit', '-qm', 'start'); git(a, 'push', '-q', '-u', 'origin', 'main');
  git(dir, 'clone', '-q', remote, b);
  const start = (root, args) => new Promise(done => { const p = spawn(process.execPath, [RECOLLECTOR, '--root', root, ...args], {env: ENV}); let out = ''; p.stdout.on('data', d => { out += d; }); p.stderr.on('data', d => { out += d; }); p.on('close', code => done({code, out})); });
  for (let i = 0; i < 4; i++) {
    writeFileSync(join(b, `from-b-${i}.md`), `b ${i}\n`); git(b, 'add', '-A'); git(b, 'commit', '-qm', `b ${i}`); git(b, 'pull', '-q', '--no-rebase', '--no-edit'); git(b, 'push', '-q');
    const jobs = await Promise.all([start(a, ['save', `word one of round ${i}`]), start(a, ['sync']), start(a, ['item', 'open', `Round ${i}`, '--holder', 'me']), start(a, ['sync'])]);
    for (const j of jobs) assert.equal(j.code, 0, j.out);
  }
  const last = run(a, ['sync']);
  assert.equal(last.status, 0, last.stderr);
  const files = git(remote, 'ls-tree', '-r', '--name-only', 'main');
  for (let i = 0; i < 4; i++) { assert.match(files, new RegExp(`^from-b-${i}\\.md$`, 'm')); assert.match(files, new RegExp(`^records/work/round-${i}\\.md$`, 'm')); }
});

test('words saved between the commit and the merge do not stop a sync', () => {
  const dir = mkdtempSync(join(tmpdir(), 'push-'));
  const remote = join(dir, 'remote.git'), a = join(dir, 'a'), b = join(dir, 'b'), bin = join(dir, 'bin');
  git(dir, 'init', '-q', '--bare', '-b', 'main', remote);
  git(dir, 'clone', '-q', remote, a);
  git(a, 'checkout', '-q', '-b', 'main');
  run(a, ['init']); run(a, ['save', 'the first words']); assert.equal(run(a, ['sync']).status, 0);
  git(dir, 'clone', '-q', remote, b);
  run(b, ['save', 'said on the other machine']); assert.equal(run(b, ['sync']).status, 0);
  const real = execFileSync('sh', ['-c', 'command -v git'], {encoding: 'utf8'}).trim(), once = join(dir, 'once');
  mkdirSync(bin);
  writeFileSync(join(bin, 'git'), `#!/bin/bash\nfor x in "$@"; do if [ "$x" = merge ] && [ ! -e ${once} ]; then touch ${once}; PATH=\${PATH#*:} ${process.execPath} ${RECOLLECTOR} --root ${a} save "said in the middle of it" >/dev/null; fi; done\nexec ${real} "$@"\n`, {mode: 0o755});
  const res = spawnSync(process.execPath, [RECOLLECTOR, '--root', a, 'sync'], {encoding: 'utf8', env: {...ENV, PATH: `${bin}:${process.env.PATH}`}});
  assert.equal(res.status, 0, res.stderr + res.stdout);
  assert.equal(run(a, ['sync']).status, 0);
  const day = git(remote, 'ls-tree', '-r', '--name-only', 'main').split('\n').find(f => /^records\/words\/.*\.md$/.test(f)), text = git(remote, 'show', `main:${day}`);
  for (const said of ['the first words', 'said on the other machine', 'said in the middle of it']) assert.ok(text.includes(said), said);
});

const pair = () => {
  const dir = mkdtempSync(join(tmpdir(), 'push-')), remote = join(dir, 'remote.git'), a = join(dir, 'a'), b = join(dir, 'b');
  git(dir, 'init', '-q', '--bare', '-b', 'main', remote); git(dir, 'clone', '-q', remote, a); git(a, 'checkout', '-q', '-b', 'main');
  run(a, ['init']); run(a, ['item', 'open', 'Print the list', '--holder', 'ada', '--next', 'first']); run(a, ['save', 'words of the start']);
  git(a, 'add', '-A'); git(a, 'commit', '-qm', 'start'); assert.equal(run(a, ['sync']).status, 0);
  git(dir, 'clone', '-q', remote, b);
  return {dir, remote, a, b, there: f => { try { return git(remote, 'show', `main:${f}`); } catch { return null; } }};
};

test('a file one side renamed and the other changed keeps the change', () => {
  const {a, b, there} = pair();
  git(a, 'mv', 'records/work/print-the-list.md', 'records/work/list-print.md'); assert.equal(run(a, ['sync']).status, 0);
  run(b, ['item', 'update', 'print-the-list', '--next', 'an edit that must stay']);
  const res = run(b, ['sync']);
  assert.equal(res.status, 0, res.stderr);
  assert.doesNotMatch(res.stdout, /put back/);
  assert.match(there('records/work/list-print.md'), /next: an edit that must stay/);
});

test('an item closed on one machine and changed on the other stays, is named, and the next sync goes on', () => {
  for (const closer of ['a', 'b']) {
    const p = pair(), other = closer === 'a' ? 'b' : 'a';
    run(p[closer], ['item', 'done', 'print-the-list', '--outcome', 'printed', '--proof', `commit:${git(p[closer], 'rev-parse', 'HEAD').trim()}@main`]);
    run(p[other], ['item', 'update', 'print-the-list', '--next', 'one page is still missing']);
    assert.equal(run(p.a, ['sync']).status, 0);
    const res = run(p.b, ['sync']);
    assert.equal(res.status, 0, res.stderr);
    assert.match(res.stdout, /^kept open: records\/work\/print-the-list\.md was closed or renamed on one machine/m);
    assert.match(p.there('records/work/print-the-list.md'), /next: one page is still missing/);
    assert.equal(run(p.b, ['sync']).status, 0);
  }
});

test('a dropped merge gives back the lines of a file both sides wrote in', () => {
  const {dir, a, b, there} = pair(), bin = join(dir, 'bin');
  run(b, ['save', 'said on the other machine']); assert.equal(run(b, ['sync']).status, 0);
  run(a, ['save', 'said on this machine']);
  const real = execFileSync('sh', ['-c', 'command -v git'], {encoding: 'utf8'}).trim();
  mkdirSync(bin);
  writeFileSync(join(bin, 'git'), `#!/bin/bash\nfor x in "$@"; do if [ "$x" = merge ]; then exec ${real} "\${@/#--no-edit/--strategy=ours}"; fi; done\nexec ${real} "$@"\n`, {mode: 0o755});
  const res = spawnSync(process.execPath, [RECOLLECTOR, '--root', a, 'sync'], {encoding: 'utf8', env: {...ENV, PATH: `${bin}:${process.env.PATH}`}});
  assert.equal(res.status, 0, res.stderr);
  const day = git(a, 'ls-files', 'records/words').trim().split('\n').at(-1);
  for (const said of ['words of the start', 'said on the other machine', 'said on this machine']) assert.ok(there(day).includes(said), said);
});

test('one item renamed on both machines is one item again, with the edits of both', () => {
  const {a, b, there, remote} = pair();
  run(a, ['item', 'update', 'print-the-list', '--holder', 'ann']); git(a, 'mv', 'records/work/print-the-list.md', 'records/work/list-a.md'); assert.equal(run(a, ['sync']).status, 0);
  run(b, ['item', 'update', 'print-the-list', '--next', 'an edit that must stay']); git(b, 'mv', 'records/work/print-the-list.md', 'records/work/list-b.md');
  const res = run(b, ['sync']);
  assert.equal(res.status, 0, res.stderr);
  assert.deepEqual(git(remote, 'ls-tree', '--name-only', 'main', 'records/work/').trim().split('\n'), ['records/work/list-a.md']);
  assert.match(there('records/work/list-a.md'), /holder: ann\nnext: an edit that must stay/);
  assert.equal(run(b, ['sync']).status, 0);
});

test('the same new item opened on both machines keeps what both wrote', () => {
  const {a, b, there} = pair();
  run(a, ['item', 'open', 'Cut the paper', '--holder', 'ann', '--next', 'A next step']); assert.equal(run(a, ['sync']).status, 0);
  run(b, ['item', 'open', 'Cut the paper', '--holder', 'bob', '--next', 'B next step']); assert.equal(run(b, ['sync']).status, 0);
  for (const said of ['A next step', 'B next step', 'ann', 'bob']) assert.ok(there('records/work/cut-the-paper.md').includes(said), said);
});

test('a record with a fault stops its page, never the push', () => {
  const {a, there} = pair();
  git(a, 'mv', 'records/work/print-the-list.md', 'records/work/list-2.md');
  const twice = run(a, ['item', 'open', 'Print the list', '--next', 'again']);
  assert.equal(twice.status, 1);
  assert.match(twice.stderr, /already exists: print-the-list/);
  writeFileSync(join(a, 'records/work/print-the-list.md'), readFileSync(join(a, 'records/work/list-2.md')));
  run(a, ['save', 'words that must reach the server']);
  const res = run(a, ['sync']);
  assert.equal(res.status, 0, res.stderr);
  assert.match(res.stderr, /pages in docs\/ were not written: .*duplicate record id print-the-list/);
  assert.ok(git(a, 'show', `origin/main:${git(a, 'ls-files', 'records/words').trim().split('\n').at(-1)}`).includes('words that must reach the server'));
  assert.ok(there('records/work/list-2.md'));
});

test('every sentence written into an item stands in it or in its log, and the log stays one block', () => {
  const {a} = pair(), item = (...args) => assert.equal(run(a, ['item', 'update', 'print-the-list', ...args]).status, 0), file = join(a, 'records/work/print-the-list.md');
  item('--next', 'second step'); item('--ask', 'Which paper?'); item('--title', 'Print the long list');
  writeFileSync(file, `${readFileSync(file, 'utf8')}\n## Notes\n\nBy hand.\n`);
  item('--ask', 'Which ink?'); item('--title', 'Print all of it'); item('--next', 'third step'); item('--note', 'a last line');
  const text = readFileSync(file, 'utf8');
  for (const said of ['first', 'second step', 'third step', 'Which paper?', 'Which ink?', 'Print the list', 'Print the long list', 'Print all of it', 'By hand.']) assert.ok(text.includes(said), said);
  assert.match(text, /: a last line\n\n## Notes\n\nBy hand\.\n$/);
  assert.equal(text.match(/^## Log/gm).length, 1);
});
