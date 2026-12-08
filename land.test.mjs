import {describe, it, beforeEach, afterEach} from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync, spawn, spawnSync} from 'node:child_process';
import {existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname, join, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const RECOLLECTOR = resolve(HERE, 'recollector.mjs');
const TEST_ENV = {
  ...process.env,
  GIT_ALLOW_PROTOCOL: 'file',
  GIT_TERMINAL_PROMPT: '0',
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_CONFIG_GLOBAL: process.platform === 'win32' ? 'NUL' : '/dev/null',
};
for (const k of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_AUTHOR_NAME', 'GIT_AUTHOR_EMAIL', 'GIT_COMMITTER_NAME', 'GIT_COMMITTER_EMAIL']) delete TEST_ENV[k];

function runCli(root, args, {expectFail = false, input = ''} = {}) {
  const res = spawnSync(process.execPath, [RECOLLECTOR, '--root', root, ...args], {
    cwd: root, timeout: 15000, encoding: 'utf8', env: TEST_ENV, input,
  });
  if (res.error) throw res.error;
  if (expectFail !== null) {
    assert.equal(res.status !== 0, expectFail, `${args.join(' ')}\nstdout:\n${res.stdout}\nstderr:\n${res.stderr}`);
  }
  return res;
}

function git(cwd, args) {
  return execFileSync('git', args, {cwd, env: TEST_ENV, timeout: 10000, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe']});
}

function waitFor(predicate, timeoutMs = 5000, stepMs = 25) {
  return new Promise((res, rej) => {
    const deadline = Date.now() + timeoutMs;
    const tick = () => {
      try {
        const val = predicate();
        if (val) { res(val); return; }
      } catch {}
      if (Date.now() >= deadline) { rej(new Error('timed out waiting for condition')); return; }
      setTimeout(tick, stepMs);
    };
    tick();
  });
}

describe('Recollector 2.0 item 6b: recollector land check|push', () => {
  let root, bare, scratch;

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'recollector2-land-test-'));
    bare = mkdtempSync(join(tmpdir(), 'recollector2-land-bare-'));
    scratch = mkdtempSync(join(tmpdir(), 'recollector2-land-scratch-'));
    runCli(root, ['init', '--no-billing-guard']);
    mkdirSync(join(root, 'src'), {recursive: true});
    writeFileSync(join(root, 'src', 'index.js'), 'export const value = 1;\n');
    writeFileSync(join(root, 'records', 'config.json'), JSON.stringify({
      timezone: 'UTC',
      tzLabel: 'UTC',
      mainBranches: ['main'],
      land: {
        branch: 'main',
        steps: [
          {name: 'unit', cmd: `${JSON.stringify(process.execPath)} -e "console.log('unit ok')"`},
          {name: 'lint', cmd: `${JSON.stringify(process.execPath)} -e "console.log('lint ok')"`},
        ],
      },
    }, null, 2));
    git(root, ['init', '-q', '-b', 'main']);
    git(root, ['add', '-A']);
    git(root, ['-c', 'user.name=lead', '-c', 'user.email=lead@example.test', 'commit', '-q', '-m', 'initial']);
    git(bare, ['init', '-q', '--bare', '-b', 'main']);
    git(root, ['remote', 'add', 'origin', bare]);
    git(root, ['push', '-q', 'origin', 'HEAD:refs/heads/main']);
  });

  afterEach(() => {
    rmSync(root, {recursive: true, force: true});
    rmSync(bare, {recursive: true, force: true});
    rmSync(scratch, {recursive: true, force: true});
  });

  it('1. refuses land push on an unchecked HEAD, accepts HEAD checked or differing only under records/, and refuses non-record changes', () => {
    // New code commit C1
    writeFileSync(join(root, 'src', 'index.js'), 'export const value = 2;\n');
    git(root, ['add', 'src/index.js']);
    git(root, ['-c', 'user.name=lead', '-c', 'user.email=lead@example.test', 'commit', '-q', '-m', 'feature commit']);
    const c1 = git(root, ['rev-parse', 'HEAD']).trim();

    // land push before land check MUST fail
    const noCheck = runCli(root, ['land', 'push', root], {expectFail: true});
    assert.match(noCheck.stderr, /no passing land check|run.*land check/i);
    assert.notEqual(git(bare, ['rev-parse', 'refs/heads/main']).trim(), c1);

    // land check runs steps and keeps PASS summary lines in records/runs/
    const checkOut = runCli(root, ['land', 'check', root]).stdout;
    assert.match(checkOut, /PASS\s+unit/);
    assert.match(checkOut, /PASS\s+lint/);
    assert.match(checkOut, /ALL PASS/);
    assert.doesNotMatch(checkOut, /\brapier|\bjxl\b|\bCarbon\b|\b(?:his|him|he)\b/i);

    const runsOut = runCli(root, ['runs']).stdout;
    assert.match(runsOut, new RegExp(`land-check-${c1.slice(0, 12)}`));

    // Now make commit C2 changing ONLY files under records/
    runCli(root, ['item', 'open', 'Records update after check', '--next', 'Push verified commit']);
    git(root, ['add', 'records']);
    git(root, ['-c', 'user.name=lead', '-c', 'user.email=lead@example.test', 'commit', '-q', '-m', 'records only update']);
    const c2 = git(root, ['rev-parse', 'HEAD']).trim();
    assert.notEqual(c2, c1);

    // land push ACCEPTS C2 because it differs from checked C1 only under records/
    const pushOut = runCli(root, ['land', 'push', root]).stdout;
    assert.match(pushOut, /pushed|LANDED/i);
    assert.equal(git(bare, ['rev-parse', 'refs/heads/main']).trim(), c2);

    // Now make commit C3 changing src/index.js (outside records/) -> land push MUST refuse
    writeFileSync(join(root, 'src', 'index.js'), 'export const value = 3;\n');
    git(root, ['add', 'src/index.js']);
    git(root, ['-c', 'user.name=lead', '-c', 'user.email=lead@example.test', 'commit', '-q', '-m', 'unchecked code edit']);
    const c3 = git(root, ['rev-parse', 'HEAD']).trim();

    const failAfterCode = runCli(root, ['land', 'push', root], {expectFail: true});
    assert.match(failAfterCode.stderr, /src\/index\.js|no passing land check/i);
    assert.equal(git(bare, ['rev-parse', 'refs/heads/main']).trim(), c2);
    assert.notEqual(c3, c2);
  });

  it('2. reruns a lone failing step alone before blaming it; fails when rerun fails or two steps fail', () => {
    const flakyCountFile = join(scratch, 'flaky.count');
    const flakyScript = `const fs=require('fs'); const p=${JSON.stringify(flakyCountFile)}; const n=(fs.existsSync(p)?Number(fs.readFileSync(p,'utf8')):0)+1; fs.writeFileSync(p,String(n)); if(n===1){console.error('transient timeout'); process.exit(1);} console.log('passed on retry');`;

    writeFileSync(join(root, 'records', 'config.json'), JSON.stringify({
      timezone: 'UTC',
      tzLabel: 'UTC',
      mainBranches: ['main'],
      land: {
        branch: 'main',
        steps: [
          {name: 'fast-unit', cmd: `${JSON.stringify(process.execPath)} -e "console.log('ok')"`},
          {name: 'flaky-step', cmd: `${JSON.stringify(process.execPath)} -e ${JSON.stringify(flakyScript)}`},
          {name: 'post-check', cmd: `${JSON.stringify(process.execPath)} -e "console.log('ok')"`},
        ],
      },
    }, null, 2));
    writeFileSync(join(root, 'src', 'index.js'), 'export const value = 10;\n');
    git(root, ['add', 'src/index.js', 'records/config.json']);
    git(root, ['-c', 'user.name=lead', '-c', 'user.email=lead@example.test', 'commit', '-q', '-m', 'flaky test commit']);

    const checkOut = runCli(root, ['land', 'check', root]).stdout;
    assert.equal(readFileSync(flakyCountFile, 'utf8'), '2', 'lone failing step must be rerun once');
    assert.match(checkOut, /RERUN\s+flaky-step/i);
    assert.match(checkOut, /PASS\s+flaky-step/);
    assert.match(checkOut, /ALL PASS/);

    // Checked HEAD pushes cleanly
    runCli(root, ['land', 'push', root]);

    // Case A2: lone failing step that fails AGAIN on rerun -> ran twice, still fails, push refused
    const alwaysFailCount = join(scratch, 'always-fail.count');
    const bumpAndFail = f => `${JSON.stringify(process.execPath)} -e ${JSON.stringify(`const fs=require('fs'); const p=${JSON.stringify(f)}; const n=(fs.existsSync(p)?Number(fs.readFileSync(p,'utf8')):0)+1; fs.writeFileSync(p,String(n)); process.exit(1);`)}`;
    writeFileSync(join(root, 'records', 'config.json'), JSON.stringify({
      timezone: 'UTC',
      tzLabel: 'UTC',
      mainBranches: ['main'],
      land: {
        branch: 'main',
        steps: [
          {name: 'ok-step', cmd: `${JSON.stringify(process.execPath)} -e "console.log('ok')"`},
          {name: 'always-red', cmd: bumpAndFail(alwaysFailCount)},
        ],
      },
    }, null, 2));
    writeFileSync(join(root, 'src', 'index.js'), 'export const value = 10.5;\n');
    git(root, ['add', 'src/index.js', 'records/config.json']);
    git(root, ['-c', 'user.name=lead', '-c', 'user.email=lead@example.test', 'commit', '-q', '-m', 'always red commit']);

    const loneRed = runCli(root, ['land', 'check', root], {expectFail: true});
    assert.equal(readFileSync(alwaysFailCount, 'utf8'), '2', 'lone failing step reruns once before blaming');
    assert.match(loneRed.stdout, /RERUN\s+always-red/i);
    assert.match(loneRed.stdout, /FAULT\s+always-red.*failed again on lone rerun/i);
    runCli(root, ['land', 'push', root], {expectFail: true});

    // Case B: two failing steps -> NEITHER is rerun
    const c1File = join(scratch, 'fail1.count');
    const c2File = join(scratch, 'fail2.count');

    writeFileSync(join(root, 'records', 'config.json'), JSON.stringify({
      timezone: 'UTC',
      tzLabel: 'UTC',
      mainBranches: ['main'],
      land: {
        branch: 'main',
        steps: [
          {name: 'fail-one', cmd: bumpAndFail(c1File)},
          {name: 'fail-two', cmd: bumpAndFail(c2File)},
        ],
      },
    }, null, 2));
    writeFileSync(join(root, 'src', 'index.js'), 'export const value = 11;\n');
    git(root, ['add', 'src/index.js', 'records/config.json']);
    git(root, ['-c', 'user.name=lead', '-c', 'user.email=lead@example.test', 'commit', '-q', '-m', 'two failures commit']);

    const twoFail = runCli(root, ['land', 'check', root], {expectFail: true});
    assert.equal(readFileSync(c1File, 'utf8'), '1', 'two failing steps must not trigger lone rerun');
    assert.equal(readFileSync(c2File, 'utf8'), '1');
    assert.match(twoFail.stdout, /FAULT\s+fail-one/);
    assert.match(twoFail.stdout, /FAULT\s+fail-two/);

    // land push must refuse the failed HEAD
    runCli(root, ['land', 'push', root], {expectFail: true});
  });

  it('3. enforces one check run per HEAD (idempotent reuse + concurrent lock), voids on HEAD move, and refuses push when remote moved', async () => {
    const runCountFile = join(scratch, 'once.count');
    const bump = `${JSON.stringify(process.execPath)} -e ${JSON.stringify(`const fs=require('fs'); const p=${JSON.stringify(runCountFile)}; const n=(fs.existsSync(p)?Number(fs.readFileSync(p,'utf8')):0)+1; fs.writeFileSync(p,String(n)); console.log('run '+n);`)}`;

    writeFileSync(join(root, 'records', 'config.json'), JSON.stringify({
      timezone: 'UTC',
      tzLabel: 'UTC',
      mainBranches: ['main'],
      land: {branch: 'main', steps: [{name: 'count-step', cmd: bump}]},
    }, null, 2));
    writeFileSync(join(root, 'src', 'index.js'), 'export const value = 20;\n');
    git(root, ['add', 'src/index.js', 'records/config.json']);
    git(root, ['-c', 'user.name=lead', '-c', 'user.email=lead@example.test', 'commit', '-q', '-m', 'once commit']);

    runCli(root, ['land', 'check', root]);
    assert.equal(readFileSync(runCountFile, 'utf8'), '1');

    // Second check on same HEAD reuses existing PASS without re-running step
    const secondOut = runCli(root, ['land', 'check', root]).stdout;
    assert.match(secondOut, /ALREADY CHECKED/i);
    assert.equal(readFileSync(runCountFile, 'utf8'), '1');

    // --force reruns it
    runCli(root, ['land', 'check', root, '--force']);
    assert.equal(readFileSync(runCountFile, 'utf8'), '2');

    // Concurrent check on the same tree while lock is held is refused
    const readyFile = join(scratch, 'slow.ready');
    const releaseFile = join(scratch, 'slow.release');
    const slowScript = `const fs=require('fs'); fs.writeFileSync(${JSON.stringify(readyFile)},'1'); const t=setInterval(()=>{if(fs.existsSync(${JSON.stringify(releaseFile)})){clearInterval(t);process.exit(0);}},30);`;
    writeFileSync(join(root, 'records', 'config.json'), JSON.stringify({
      timezone: 'UTC',
      tzLabel: 'UTC',
      mainBranches: ['main'],
      land: {branch: 'main', steps: [{name: 'slow-step', cmd: `${JSON.stringify(process.execPath)} -e ${JSON.stringify(slowScript)}`}]},
    }, null, 2));
    git(root, ['add', 'records/config.json']);
    git(root, ['-c', 'user.name=lead', '-c', 'user.email=lead@example.test', 'commit', '-q', '-m', 'slow commit']);

    const bg = spawn(process.execPath, [RECOLLECTOR, '--root', root, 'land', 'check', root], {
      cwd: root, env: TEST_ENV, stdio: ['ignore', 'pipe', 'pipe'],
    });
    try {
      await waitFor(() => existsSync(readyFile));
      const dup = runCli(root, ['land', 'check', root], {expectFail: true});
      assert.match(dup.stderr, /already running|holds/i);
    } finally {
      writeFileSync(releaseFile, '1');
      await new Promise(resolveExit => bg.once('exit', resolveExit));
    }

    // Remote branch moves ahead -> land push refuses
    const other = mkdtempSync(join(tmpdir(), 'recollector2-land-other-'));
    try {
      git(other, ['clone', '-q', '-b', 'main', bare, '.']);
      writeFileSync(join(other, 'other.txt'), 'concurrent landing\n');
      git(other, ['add', 'other.txt']);
      git(other, ['-c', 'user.name=other', '-c', 'user.email=o@example.test', 'commit', '-q', '-m', 'other lead landed']);
      git(other, ['push', '-q', 'origin', 'HEAD:refs/heads/main']);
    } finally {
      rmSync(other, {recursive: true, force: true});
    }
    const behind = runCli(root, ['land', 'push', root], {expectFail: true});
    assert.match(behind.stderr, /moved/i);

    // HEAD moving during a land check voids the result
    writeFileSync(join(root, 'records', 'config.json'), JSON.stringify({
      timezone: 'UTC',
      tzLabel: 'UTC',
      mainBranches: ['main'],
      land: {
        branch: 'main',
        steps: [{
          name: 'move-head',
          cmd: 'git -c user.name=lead -c user.email=lead@example.test commit -q --allow-empty -m "moved mid-check"',
        }],
      },
    }, null, 2));
    git(root, ['add', 'records/config.json']);
    git(root, ['-c', 'user.name=lead', '-c', 'user.email=lead@example.test', 'commit', '-q', '-m', 'void check setup']);
    const voided = runCli(root, ['land', 'check', root], {expectFail: true});
    assert.match(voided.stdout, /VOID:/);
  });
});
