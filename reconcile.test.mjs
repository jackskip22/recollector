import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname, join, resolve} from 'node:path';
import {describe, it} from 'node:test';
import {fileURLToPath} from 'node:url';
import {cachePath} from './core.mjs';
import {fetchNamed, freshReconcile, ownsAll, reconcile, reconcileCount, reconcileLines, returnIdeas, sharedBranches, shortName} from './plugins/reconcile.mjs';

const HERE = dirname(fileURLToPath(import.meta.url)), RECOLLECTOR = resolve(HERE, 'recollector.mjs');
const ENV = {...process.env, GIT_TERMINAL_PROMPT: '0', GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t'};
const run = (cwd, cmd, args, extraEnv = {}) => { const r = spawnSync(cmd, args, {cwd, encoding: 'utf8', env: {...ENV, ...extraEnv}, timeout: 30000}); assert.equal(r.status, 0, `${cmd} ${args.join(' ')}\n${r.stdout}\n${r.stderr}`); return r.stdout; };
const git = (cwd, ...a) => run(cwd, 'git', a);
const cli = (root, ...a) => run(root, process.execPath, [RECOLLECTOR, '--root', root, ...a]);
const commit = (cwd, file, text, msg, at, cdate = '') => { mkdirSync(dirname(join(cwd, file)), {recursive: true}); writeFileSync(join(cwd, file), text); git(cwd, 'add', '-A'); run(cwd, 'git', ['commit', '-q', '-m', msg, ...(at ? ['--date', at] : [])], cdate ? {GIT_COMMITTER_DATE: cdate} : {}); };

function project() {
  const base = mkdtempSync(join(tmpdir(), 'reconcile-')), origin = join(base, 'origin.git'), root = join(base, 'work');
  git(base, 'init', '-q', '--bare', origin);
  git(base, 'clone', '-q', origin, root);
  git(root, 'checkout', '-q', '-b', 'main');
  cli(root, 'init');
  writeFileSync(join(root, 'records', 'config.json'), JSON.stringify({plugins: ['reconcile'], mainBranches: ['main'], looseAfterHours: 0, reconcile: {paths: ['src/']}}, null, 2));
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
    assert.deepEqual(returnIdeas('### L1177 (`idea-850-gr-4`)\n- Verdict: dropped, the gradient path already covers this line\n'), [], 'a backlog line named by its idea id is a verdict');
  });

  it('finds an open item whose lane is merged, a finished lane no home holds, a return idea nobody holds and a cut-off link', () => {
    const {base, root} = project();
    try {
      git(root, 'checkout', '-q', '-b', 'carbon/neon-fast-path-20261201');
      commit(root, 'src/fast.js', 'fast\n', 'fast path', '2026-12-01T10:00:00Z');
      git(root, 'push', '-q', 'origin', 'carbon/neon-fast-path-20261201');
      git(root, 'checkout', '-q', 'main');
      run(root, 'git', ['merge', '-q', '--no-ff', '-m', 'Merge fast-path', 'carbon/neon-fast-path-20261201']);
      git(root, 'push', '-q', 'origin', 'main');
      git(root, 'checkout', '-q', '-b', 'carbon/neon-copied-path-20261201', 'main~1');
      commit(root, 'src/copied.js', 'copied\n', 'copied path', '2026-12-01T11:00:00Z');
      git(root, 'push', '-q', 'origin', 'carbon/neon-copied-path-20261201');
      git(root, 'checkout', '-q', 'main');
      commit(root, 'src/copied.js', 'copied\n', 'Fold carbon/neon-copied-path-20261201: the copied path');
      git(root, 'push', '-q', 'origin', 'main');
      git(root, 'checkout', '-q', '-b', 'carbon/neon-lost-idea-20261202', 'main~1');
      commit(root, 'src/lost.js', 'lost\n', 'the lost improvement', '2026-12-02T10:00:00Z');
      git(root, 'push', '-q', 'origin', 'carbon/neon-lost-idea-20261202');
      git(root, 'checkout', '-q', 'main');
      git(root, 'push', '-q', 'origin', 'main:refs/heads/carbon/neon-not-started-20261203');
      git(root, 'fetch', '-q', 'origin');

      cli(root, 'item', 'open', 'Lane fast-path: the fast path', '--holder', 'W5', '--next', 'LANE FINISHED, waits to merge');
      cli(root, 'item', 'open', 'Lane not-started: the slow path', '--holder', 'W6', '--next', 'Started');
      cli(root, 'item', 'open', 'Lane copied-path: the copied path', '--holder', 'W6', '--next', 'carbon/neon-copied-path-20261201 waits to fold');
      mkdirSync(join(root, 'records', 'returns'), {recursive: true});
      const today = new Date().toISOString().slice(0, 10).replace(/-/g, '');
      writeFileSync(join(root, 'records', 'returns', `${today}-trace.md`), '# TRACE return\n## Worth sharing\n- vectorise gradient fills with OKLab clustering before spline fitting\n');
    } catch (e) { rmSync(base, {recursive: true, force: true}); throw e; }
    try {
      const d = join(root, 'records', 'decisions');
      mkdirSync(d, {recursive: true});
      writeFileSync(join(d, 'new-route.md'), '---\nid: new-route\ntitle: The new route replaces the old one\nstatus: live\nsupersedes: the-old-rou\nupdated: 2026-12-09 09:00 UTC\n---\n');

      const out = cli(root, 'reconcile', '--full');
      assert.match(out, /LANDED \(2\)[\s\S]*lane-fast-path[\s\S]*carbon\/neon-fast-path-20261201/, out);
      assert.match(out, /still to do: LANE FINISHED, waits to merge/, out);
      assert.doesNotMatch(out, /item done|^  close: /m, out);
      assert.match(out, /UNFOLDED \(1\)[\s\S]*carbon\/neon-lost-idea-20261202: 1 commit[\s\S]*held by nobody/, out);
      assert.doesNotMatch(out, /neon-not-started/, 'a lane cut from main and never worked is not listed');
      assert.match(out, /IDEAS NOBODY HOLDS \(1 returns\)[\s\S]*-trace \(1\): vectorise gradient fills/, out);
      assert.match(out, /LINKS TO NO DECISION \(1\)[\s\S]*new-route names the-old-rou/, out);

      cli(root, 'item', 'open', 'TRACE ideas', '--next', `${new Date().toISOString().slice(0, 10).replace(/-/g, '')}-trace: gradient fills taken by the trace lane`);
      assert.doesNotMatch(cli(root, 'reconcile'), /IDEAS NOBODY HOLDS/);

      cli(root, 'item', 'decline', 'trace-ideas', '--because', 'gradient fills dropped by name');
      assert.doesNotMatch(cli(root, 'reconcile'), /IDEAS NOBODY HOLDS/, 'a declined item still holds the return it named');
    } finally { rmSync(base, {recursive: true, force: true}); }
  });

  it('counts a lane home when each of its commits is on a home under a new sha, even after the home changed the same file', () => {
    const {base, root} = project();
    try {
      git(root, 'checkout', '-q', '-b', 'carbon/neon-picked-path-20261201');
      commit(root, 'src/picked.js', 'one\ntwo\nthree\nfour\nfive\n', 'picked path', '2026-12-01T10:00:00Z');
      git(root, 'push', '-q', 'origin', 'carbon/neon-picked-path-20261201');
      git(root, 'checkout', '-q', 'main');
      run(root, 'git', ['cherry-pick', '-x', 'carbon/neon-picked-path-20261201']);
      run(root, 'git', ['commit', '-q', '--amend', '-m', 'A different subject on the home']);
      commit(root, 'src/picked.js', 'one\ntwo\nthree\nfour\nFIVE changed later on the home\n', 'later change on the home');
      git(root, 'push', '-q', 'origin', 'main');
      git(root, 'fetch', '-q', 'origin');
      cli(root, 'item', 'open', 'Lane picked-path: the picked path', '--holder', 'W5', '--next', 'carbon/neon-picked-path-20261201 waits to fold');
      assert.match(cli(root, 'reconcile', '--full'), /LANDED \(1\)[\s\S]*lane-picked-path/);
    } finally { rmSync(base, {recursive: true, force: true}); }
  });



  it('asks about a decision\'s closest older one only: once they are linked, the next closest is not asked about', () => {
    const {base, root} = project();
    try {
      const d = join(root, 'records', 'decisions'), stamp = h => { const t = new Date(Date.now() - h * 3600e3); return `${t.toISOString().slice(0, 10)} ${t.toISOString().slice(11, 16)} UTC`; };
      mkdirSync(d, {recursive: true});
      const dec = (id, title, h, extra = '') => writeFileSync(join(d, `${id}.md`), `---\nid: ${id}\ntitle: ${title}\nstatus: live\n${extra}updated: ${stamp(h)}\n---\n`);
      for (const [i, t] of ['Video files shrink with AV1 by default', 'The door answers agents with no account', 'Watercolor brushes paint on paper grain', 'Notes keep their pins in front matter', 'Releases ship their whole scope'].entries()) dec(`other-${i}`, t, 40 + i);
      dec('panel-old', 'The settings panel theme switcher sits under the mode selector', 30);
      dec('panel-mid', 'The settings panel theme switcher loses its title under the mode selector', 20);
      dec('panel-new', 'The settings panel theme switcher title goes, under the mode selector, with a gap', 10);
      const pairs = () => (cli(root, 'reconcile', '--full').match(/^- panel-new vs older \S+/gm) || []);
      assert.deepEqual(pairs(), ['- panel-new vs older panel-mid'], 'the closest older is asked about');
      const was = readFileSync(join(d, 'panel-new.md'), 'utf8').match(/^updated: .*$/m)[0];
      cli(root, 'decide', '--name', 'panel-new', '--beside', 'panel-mid');
      assert.equal(readFileSync(join(d, 'panel-new.md'), 'utf8').match(/^updated: .*$/m)[0], was, 'a link alone keeps when the decision was made');
      assert.deepEqual(pairs(), [], 'linked to its closest, it is settled: panel-old is not asked about next');
    } finally { rmSync(base, {recursive: true, force: true}); }
  });


  it('saves one run at a time, frees the lock of a run that died, and stops at its time limit', () => {
    const {base, root} = project();
    try {
      const p = cachePath(root), lock = `${p}.running`;
      writeFileSync(lock, String(process.pid));
      assert.match(cli(root, 'reconcile', '--write'), /still running here/);
      assert.ok(!existsSync(p), 'a second run beside a live one does nothing');
      writeFileSync(lock, String(spawnSync(process.execPath, ['-e', '']).pid));
      cli(root, 'reconcile', '--write', '--quiet');
      assert.ok(existsSync(p) && !existsSync(lock), 'a dead holder is passed over, and the lock goes with the run');
      git(root, 'checkout', '-q', '-b', 'carbon/neon-lost-idea-20261202');
      commit(root, 'src/lost.js', 'lost\n', 'the lost improvement', '2026-12-02T10:00:00Z');
      git(root, 'push', '-q', 'origin', 'carbon/neon-lost-idea-20261202');
      const cfg = {mainBranches: ['main'], recordsDir: 'records', raw: {looseAfterHours: 0, reconcile: {paths: ['src/']}}};
      const stopped = reconcile(root, cfg, {items: [], decisions: [], limitMs: -1});
      assert.equal(stopped.partial, true); assert.deepEqual(stopped.unfolded, []);
      assert.match(reconcileLines(stopped)[0], /the time ran out/);
      assert.equal(reconcile(root, cfg, {items: [], decisions: []}).partial, undefined);
    } finally { rmSync(base, {recursive: true, force: true}); }
  });

  it('fetches the homes and the branches open work names, by name, and never every branch', () => {
    const {base, root} = project();
    try {
      const other = join(base, 'other');
      git(base, 'clone', '-q', join(base, 'origin.git'), other);
      for (const name of ['work/named', 'work/closed', 'work/unnamed']) { git(other, 'checkout', '-q', '-B', name, 'origin/main'); commit(other, 'src/x.js', name, name); git(other, 'push', '-q', 'origin', name); }
      const cfg = {mainBranches: ['main'], raw: {}}, row = (status, next) => ({title: 't', next, status, meta: {}, updated: ''});
      const items = [row('running', 'fold work/named'), row('done', 'fold work/closed')];
      assert.deepEqual(fetchNamed(root, cfg, items, {freeGb: 9}), [], 'too little room: nothing is fetched');
      assert.deepEqual(fetchNamed(root, cfg, items, {freeGb: 50}), ['work/named']);
      assert.deepEqual(git(root, 'for-each-ref', '--format=%(refname:strip=3)', 'refs/remotes/origin').split('\n').filter(n => n.startsWith('work/')), ['work/named']);
      assert.deepEqual(fetchNamed(root, cfg, items, {freeGb: 50}), [], 'an unmoved branch is not fetched again');
      const many = Array.from({length: 60}, (_, i) => 'many/b' + i);
      git(other, 'push', '-q', 'origin', ...many.map(n => `HEAD:refs/heads/${n}`));
      assert.equal(fetchNamed(root, cfg, [row('running', many.join(' '))], {freeGb: 50}).length, 39, 'forty with the home');
    } finally { rmSync(base, {recursive: true, force: true}); }
  });

  it('no part of the tool fetches every branch', () => {
    const walk = dir => readdirSync(dir, {withFileTypes: true}).flatMap(e => e.name === 'node_modules' ? [] : e.isDirectory() ? walk(join(dir, e.name)) : [join(dir, e.name)]);
    const files = walk(HERE).filter(f => /\.(?:mjs|js|cjs|sh)$/.test(f) && !/\.test\.mjs$/.test(f));
    assert.ok(files.some(f => f.endsWith('reconcile.mjs')));
    for (const f of files) {
      const text = readFileSync(f, 'utf8');
      assert.doesNotMatch(text, /refs\/heads\/\*:|refs\/\*:|--all['"\s][^\n]*\bfetch\b|\bfetch\b[^\n]*(?:--all\b|--mirror\b|\/\*)/, f);
      for (const m of text.matchAll(/\['fetch',([^\]]*)\]/g)) assert.match(m[1].replace(/'(?:-[^']*|origin)'/g, ''), /[A-Za-z]/, `${f}: a fetch names its branch`);
    }
  });

  it('a hook only reads the last saved run: it starts none, however old that run is', () => {
    const {base, root} = project();
    try {
      const p = cachePath(root), old = JSON.stringify({done: [], unfolded: [], ideas: [], replaced: [], links: [], at: 'then', atMs: 1, homes: []});
      writeFileSync(p, old);
      assert.equal(freshReconcile(root, {}, {background: true}).at, 'then');
      assert.ok(!existsSync(`${p}.running`)); assert.equal(readFileSync(p, 'utf8'), old);
    } finally { rmSync(base, {recursive: true, force: true}); }
  });
});

it('an item owns a branch only by whole words in its id, and a branch several items name closes none', () => {
  assert.equal(ownsAll({id: 'carbon-packet-editor-speed-build-backlog-web-7s-six-editor-speed', branches: ['carbon/backlog-web-7-return-20261218 (its commits are home by subject)']}), false);
  assert.equal(ownsAll({id: 'carbon-packet-backlog-web-7-29-findings', branches: ['carbon/backlog-web-7-return-20261218']}), true);
  assert.equal(ownsAll({id: 'lane-fast-path-the-fast-path', branches: ['carbon/fast-path-20261201']}), true);
  const shared = sharedBranches([{branches: ['carbon/batch-return (x)']}, {branches: ['carbon/batch-return (y)']}, {branches: ['carbon/own']}]);
  assert.ok(shared.has('carbon/batch-return') && !shared.has('carbon/own'));
});
