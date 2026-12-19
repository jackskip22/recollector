import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname, join, resolve} from 'node:path';
import {describe, it} from 'node:test';
import {fileURLToPath} from 'node:url';
import {cachePath, ownsAll, reconcileBoardLine, reconcileCount, reconcileLines, returnIdeas, sharedBranches, shortName} from './reconcile.mjs';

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

  it('drops STUCK, keeps the unmoved-holder flag, keeps DONE BUT OPEN wording, and sorts UNFOLDED unheld-or-unmoved first then newest finished', () => {
    const {base, root} = project();
    try {
      const iso = h => new Date(Date.now() - h * 3600e3).toISOString().replace(/\.\d+Z$/, 'Z');
      git(root, 'checkout', '-q', '-b', 'carbon/aaa-older-unheld-20261210');
      commit(root, 'src/old.js', 'old\n', 'older unheld work', iso(72), iso(72));
      git(root, 'push', '-q', 'origin', 'carbon/aaa-older-unheld-20261210');
      git(root, 'checkout', '-q', '-b', 'carbon/zzz-moving-20261213', 'main');
      commit(root, 'src/moving.js', 'moving\n', 'moving work', iso(2), iso(2));
      git(root, 'push', '-q', 'origin', 'carbon/zzz-moving-20261213');
      git(root, 'checkout', '-q', '-b', 'carbon/heic-decode-return-20261213', 'main');
      commit(root, 'src/heic.js', 'heic\n', 'images/heic: decode HEIC', iso(36), iso(36));
      git(root, 'push', '-q', 'origin', 'carbon/heic-decode-return-20261213');
      git(root, 'checkout', '-q', '-b', 'carbon/newest-unheld-20261213', 'main');
      commit(root, 'src/new.js', 'new\n', 'newest unheld work', iso(12), iso(12));
      git(root, 'push', '-q', 'origin', 'carbon/newest-unheld-20261213');
      git(root, 'checkout', '-q', 'main');
      git(root, 'fetch', '-q', 'origin');

      const w = join(root, 'records', 'work');
      mkdirSync(w, {recursive: true});
      writeFileSync(join(w, 'heic-decode.md'), '---\nid: heic-decode\ntitle: packet HEIC-DECODE (HEIC on every host)\nstatus: open\nholder: lead\nnext: held from the train until libheif ships from our own site\nupdated: 2026-12-12 00:08 UTC\n---\n');
      writeFileSync(join(w, 'older.md'), '---\nid: older\ntitle: An older ask\nstatus: waiting\nholder: Carbon\nupdated: 2026-12-11 09:00 UTC\n---\n');
      cli(root, 'item', 'open', 'Fresh work on zzz-moving', '--holder', 'W5', '--next', 'carbon/zzz-moving-20261213 running');

      const out = cli(root, 'reconcile', '--full');
      assert.doesNotMatch(out, /^STUCK \(/m, 'reconcile must not print STUCK');
      assert.match(out, /^RECONCILE \(4,/m, 'count excludes stuck items');
      assert.match(out, /carbon\/heic-decode-return-20261213: 1 commit[^\n]*held by heic-decode \(unmoved a day or more\)/, out);
      const unfolded = out.slice(out.indexOf('UNFOLDED (4):'));
      const order = ['carbon/newest-unheld-20261213', 'carbon/heic-decode-return-20261213', 'carbon/aaa-older-unheld-20261210', 'carbon/zzz-moving-20261213'].map(b => unfolded.indexOf(b));
      assert.ok(order.every(i => i > 0) && order[0] < order[1] && order[1] < order[2] && order[2] < order[3], `wrong UNFOLDED sort order ${order}:\n${unfolded}`);

      const legacy = {at: '2026-12-14 12:00 UTC', homes: ['main'], done: [{id: 'd1', branches: ['b1'], close: ''}], unfolded: [], stuck: [{id: 's1'}], ideas: [], replaced: [], links: []};
      assert.equal(reconcileCount(legacy), 1);
      assert.doesNotMatch(reconcileLines(legacy).join('\n'), /STUCK/);
      assert.match(reconcileLines(legacy).join('\n'), /LANDED \(1\): every branch each names is home, so the next saved run closes it/);
      assert.doesNotMatch(reconcileBoardLine(root, legacy), /stuck/);
      const shared = {...legacy, done: [{id: 'plan-a', branches: ['carbon/batch-return (its commits are home by subject)'], next: 'L2 plan: build it'}, {id: 'plan-b', branches: ['carbon/batch-return (named in a home commit)'], next: 'L3 plan'}, {id: 'own-c', branches: ['carbon/own-c'], next: ''}]};
      const sharedOut = reconcileLines(shared).join('\n');
      assert.match(sharedOut, /LANDED \(1\)[^\n]*\n- own-c/, sharedOut);
      assert.match(sharedOut, /A SHARED BRANCH IS HOME \(2\)[\s\S]*plan-a[\s\S]*plan-b/, sharedOut);
    } finally { rmSync(base, {recursive: true, force: true}); }
  });

  it('now shows whole reconcile sections without cutting mid-section at 16 lines', () => {
    const {base, root} = project();
    try {
      const p = cachePath(root);
      const make = (n, fn) => Array.from({length: n}, (_, i) => fn(i + 1));
      const rec = {
        at: '2026-12-14 12:00 UTC', atMs: Date.now(), homes: ['main'],
        done: make(4, i => ({id: `done-${i}`, branches: [`carbon/done-${i}`], close: `recollector item done done-${i} --outcome 'ok'`})),
        unfolded: make(4, i => ({branch: `carbon/unfolded-${i}`, commits: 1, last: `2026-12-1${i} 10:00Z`, subject: `work ${i}`, holders: [], stuck: []})),
        ideas: make(4, i => ({ret: `2026121${i}-ret`, count: 1, idea: `idea number ${i} with enough detail`})),
        replaced: [], links: [],
      };
      writeFileSync(p, JSON.stringify(rec));
      const out = cli(root, 'now');
      assert.match(out, /LANDED \(4\)[\s\S]*done-3[\s\S]*\+ 1 more: recollector reconcile --full/, out);
      assert.match(out, /UNFOLDED \(4\):[\s\S]*carbon\/unfolded-4[\s\S]*carbon\/unfolded-2[\s\S]*\+ 1 more: recollector reconcile --full/, out);
      assert.match(out, /IDEAS NOBODY HOLDS \(4 returns\):[\s\S]*20261213-ret[\s\S]*\+ 1 more: recollector reconcile --full/, out);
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

it('an item owns a branch only by whole words in its id, and a branch several items name closes none', () => {
  assert.equal(ownsAll({id: 'carbon-packet-editor-speed-build-backlog-web-7s-six-editor-speed', branches: ['carbon/backlog-web-7-return-20261218 (its commits are home by subject)']}), false);
  assert.equal(ownsAll({id: 'carbon-packet-backlog-web-7-29-findings', branches: ['carbon/backlog-web-7-return-20261218']}), true);
  assert.equal(ownsAll({id: 'lane-fast-path-the-fast-path', branches: ['carbon/fast-path-20261201']}), true);
  const shared = sharedBranches([{branches: ['carbon/batch-return (x)']}, {branches: ['carbon/batch-return (y)']}, {branches: ['carbon/own']}]);
  assert.ok(shared.has('carbon/batch-return') && !shared.has('carbon/own'));
});
