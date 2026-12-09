// reconcile.test.mjs: what slipped through is found without anyone asking.
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname, join, resolve} from 'node:path';
import {describe, it} from 'node:test';
import {fileURLToPath} from 'node:url';
import {cachePath, returnIdeas, shortName} from './reconcile.mjs';

const HERE = dirname(fileURLToPath(import.meta.url)), RECOLLECTOR = resolve(HERE, 'recollector.mjs');
const ENV = {...process.env, GIT_TERMINAL_PROMPT: '0', GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t'};
const run = (cwd, cmd, args) => { const r = spawnSync(cmd, args, {cwd, encoding: 'utf8', env: ENV, timeout: 30000}); assert.equal(r.status, 0, `${cmd} ${args.join(' ')}\n${r.stdout}\n${r.stderr}`); return r.stdout; };
const git = (cwd, ...a) => run(cwd, 'git', a);
const cli = (root, ...a) => run(root, process.execPath, [RECOLLECTOR, '--root', root, ...a]);
const commit = (cwd, file, text, msg, at) => { mkdirSync(dirname(join(cwd, file)), {recursive: true}); writeFileSync(join(cwd, file), text); git(cwd, 'add', '-A'); run(cwd, 'git', ['commit', '-q', '-m', msg, ...(at ? ['--date', at] : [])]); };

function project() {
  const base = mkdtempSync(join(tmpdir(), 'reconcile-')), origin = join(base, 'origin.git'), root = join(base, 'work');
  git(base, 'init', '-q', '--bare', origin);
  git(base, 'clone', '-q', origin, root);
  git(root, 'checkout', '-q', '-b', 'main');
  cli(root, 'init', '--no-billing-guard');
  writeFileSync(join(root, 'records', 'config.json'), JSON.stringify({mainBranches: ['main'], looseAfterHours: 0, reconcile: {paths: ['src/']}}, null, 2));
  commit(root, 'src/a.js', 'a\n', 'start');
  git(root, 'push', '-q', 'origin', 'main');
  return {base, root};
}

describe('reconcile', () => {
  it('names a lane by its short name and reads its returns for ideas', () => {
    assert.equal(shortName('carbon/neon-e9-land-20261207'), 'e9-land');
    assert.equal(shortName('carbon/video-jxl-2-return-20261206-4'), 'video-jxl-2');
    const ideas = returnIdeas('# Report\n## Results\n- a result line that is long enough to count here\n## Worth sharing\n- try the 32x32 merge on calm regions at effort 7 too\n');
    assert.deepEqual(ideas, ['try the 32x32 merge on calm regions at effort 7 too']);
    assert.deepEqual(returnIdeas('## Not run\n- jxl7-build.mjs full bundle rebuild: not run on this host\n## Next steps\n- node tools/x.mjs --check passed on the base\n- price the 64x64 merge once the meter lands on 9.0\n'),
      ['price the 64x64 merge once the meter lands on 9.0'], 'unrun checks and command results are not ideas');
  });

  it('finds an open item whose lane is merged, a finished lane no home holds, a return idea nobody holds and a cut-off link', () => {
    const {base, root} = project();
    try {
      // merged lane, still open on the board
      git(root, 'checkout', '-q', '-b', 'carbon/neon-fast-path-20261201');
      commit(root, 'src/fast.js', 'fast\n', 'fast path', '2026-12-01T10:00:00Z');
      git(root, 'push', '-q', 'origin', 'carbon/neon-fast-path-20261201');
      git(root, 'checkout', '-q', 'main');
      run(root, 'git', ['merge', '-q', '--no-ff', '-m', 'Merge fast-path', 'carbon/neon-fast-path-20261201']);
      git(root, 'push', '-q', 'origin', 'main');
      // finished lane nobody folded or holds
      git(root, 'checkout', '-q', '-b', 'carbon/neon-lost-idea-20261202', 'main~1');
      commit(root, 'src/lost.js', 'lost\n', 'the lost improvement', '2026-12-02T10:00:00Z');
      git(root, 'push', '-q', 'origin', 'carbon/neon-lost-idea-20261202');
      // a lane cut from main and never worked is neither done nor lost
      git(root, 'checkout', '-q', 'main');
      git(root, 'push', '-q', 'origin', 'main:refs/heads/carbon/neon-not-started-20261203');
      git(root, 'fetch', '-q', 'origin');

      cli(root, 'item', 'open', 'Neon lane fast-path: the fast path', '--holder', 'NX5', '--next', 'LANE FINISHED, waits to merge');
      cli(root, 'item', 'open', 'Neon lane not-started: the slow path', '--holder', 'NX6', '--next', 'Started');
      mkdirSync(join(root, 'records', 'returns'), {recursive: true});
      const today = new Date().toISOString().slice(0, 10).replace(/-/g, '');
      writeFileSync(join(root, 'records', 'returns', `${today}-trace.md`), '# TRACE return\n## Worth sharing\n- vectorise gradient fills with OKLab clustering before spline fitting\n');
    } catch (e) { rmSync(base, {recursive: true, force: true}); throw e; }
    try {
      const d = join(root, 'records', 'decisions');
      mkdirSync(d, {recursive: true});
      writeFileSync(join(d, 'new-route.md'), '---\nid: new-route\ntitle: The new route replaces the old one\nstatus: live\nsupersedes: the-old-rou\nupdated: 2026-12-09 09:00 UTC\n---\n');

      const out = cli(root, 'reconcile', '--full');
      assert.match(out, /DONE BUT OPEN \(1\)[\s\S]*neon-lane-fast-path[\s\S]*carbon\/neon-fast-path-20261201/, out);
      assert.match(out, /UNFOLDED \(1\)[\s\S]*carbon\/neon-lost-idea-20261202: 1 commit[\s\S]*held by nobody/, out);
      assert.doesNotMatch(out, /neon-not-started/, 'a lane cut from main and never worked is not listed');
      assert.match(out, /IDEAS NOBODY HOLDS \(1 returns\)[\s\S]*-trace \(1\): vectorise gradient fills/, out);
      assert.match(out, /LINKS TO NO DECISION \(1\)[\s\S]*new-route names the-old-rou/, out);

      // an item that names the return holds its ideas
      cli(root, 'item', 'open', 'TRACE ideas', '--next', `${new Date().toISOString().slice(0, 10).replace(/-/g, '')}-trace: gradient fills taken by the trace lane`);
      assert.doesNotMatch(cli(root, 'reconcile'), /IDEAS NOBODY HOLDS/);
    } finally { rmSync(base, {recursive: true, force: true}); }
  });

  it('runs without being asked: now saves a run, and the board line reads it', () => {
    const {base, root} = project();
    try {
      git(root, 'checkout', '-q', '-b', 'carbon/neon-lost-idea-20261202');
      commit(root, 'src/lost.js', 'lost\n', 'the lost improvement', '2026-12-02T10:00:00Z');
      git(root, 'push', '-q', 'origin', 'carbon/neon-lost-idea-20261202');
      git(root, 'checkout', '-q', 'main');
      git(root, 'fetch', '-q', 'origin');
      const p = cachePath(root);
      assert.ok(!existsSync(p));
      assert.match(cli(root, 'now'), /RECONCILE \(1,[\s\S]*UNFOLDED \(1\)/);
      assert.ok(existsSync(p), 'now saved the run');
      assert.equal(JSON.parse(readFileSync(p, 'utf8')).unfolded[0].branch, 'carbon/neon-lost-idea-20261202');
    } finally { rmSync(base, {recursive: true, force: true}); }
  });
});
