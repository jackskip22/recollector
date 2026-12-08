import {describe, it, beforeEach, afterEach} from 'node:test';
import assert from 'node:assert/strict';
import {spawn, spawnSync} from 'node:child_process';
import {existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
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
    cwd: root, timeout: 10000, encoding: 'utf8', env: TEST_ENV, input,
  });
  if (res.error) throw res.error;
  if (expectFail !== null) {
    assert.equal(res.status !== 0, expectFail, `${args.join(' ')}\nstdout:\n${res.stdout}\nstderr:\n${res.stderr}`);
  }
  return res;
}

function readJsonl(filePath) {
  return readFileSync(filePath, 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l));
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

describe('Item 5: recollector run and runs', () => {
  let root;

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'recollector2-run-test-'));
    runCli(root, ['init', '--no-billing-guard']);
    writeFileSync(join(root, 'records', 'config.json'), JSON.stringify({timezone: 'UTC', tzLabel: 'UTC'}, null, 2));
  });

  afterEach(() => {
    rmSync(root, {recursive: true, force: true});
  });

  it('captures two PASS lines, one FAULT line, non-zero exit code, log file, jsonl, runs list, whole verdicts, and board ACTIVITY', () => {
    const longFault = 'FAULT: integration check failed on step 4 because ' + 'x'.repeat(160) + ' END_MARKER';
    const script = [
      'console.log("starting build");',
      'console.log("\\x1b[32mPASS unit tests 14/14\\x1b[0m");',
      'console.log("PASSWORD=not-a-verdict");',
      'console.log("okay this is prose, not TAP");',
      'console.log("PASS lint clean");',
      'console.log("ok 1 - smoke");',
      'console.log("not ok 2 - checksum");',
      `console.log(${JSON.stringify(longFault)});`,
      'console.log("final summary line");',
      'process.exit(2);',
    ].join('\n');

    const res = runCli(root, ['run', 'land-check', '--', process.execPath, '-e', script], {expectFail: null});
    assert.equal(res.status, 2);
    assert.match(res.stdout, /PASS unit tests 14\/14/);
    assert.match(res.stdout, /FAULT: integration check failed/);

    const today = new Date().toISOString().slice(0, 10);
    const logPath = join(root, 'records', 'runs', today, 'land-check.log');
    const jsonlPath = join(root, 'records', 'runs', `${today}.jsonl`);
    const gitignorePath = join(root, 'records', 'runs', '.gitignore');
    assert.ok(existsSync(logPath), `expected log file at ${logPath}`);
    assert.ok(existsSync(jsonlPath), `expected jsonl file at ${jsonlPath}`);
    assert.ok(existsSync(gitignorePath), 'expected records/runs/.gitignore to keep logs outside Git');
    assert.match(readFileSync(gitignorePath, 'utf8'), /\.log/);

    const logText = readFileSync(logPath, 'utf8');
    assert.match(logText, /PASS unit tests 14\/14/);
    assert.match(logText, /END_MARKER/);

    const rows = readJsonl(jsonlPath);
    assert.equal(rows.length, 1);
    const row = rows[0];
    assert.equal(row.name, 'land-check');
    assert.equal(row.exit, 2);
    assert.ok(row.start && row.end, 'completed run has start and end');
    assert.equal(row.lastLine, 'final summary line');
    assert.deepEqual(row.verdicts, [
      'PASS unit tests 14/14',
      'PASS lint clean',
      'ok 1 - smoke',
      'not ok 2 - checksum',
      longFault,
    ]);

    // recollector runs lists today's runs
    const listOut = runCli(root, ['runs']).stdout;
    assert.match(listOut, /land-check/);
    assert.match(listOut, /exit 2/);
    assert.doesNotMatch(listOut, /\brapier|\bjxl\b|\bCarbon\b|\b(?:his|him|he)\b/i);

    // recollector runs <name> prints every verdict line whole (including END_MARKER past 160 chars)
    const detailOut = runCli(root, ['runs', 'land-check']).stdout;
    assert.match(detailOut, /PASS unit tests 14\/14/);
    assert.match(detailOut, /PASS lint clean/);
    assert.match(detailOut, /END_MARKER/);

    // board ACTIVITY shows the run's one line
    const boardOut = runCli(root, ['board']).stdout;
    assert.match(boardOut, /ACTIVITY/);
    assert.match(boardOut, /land-check/);
    assert.match(boardOut, /exit 2/);
  });

  it('leaves started with no end when killed midway, and session-start prints it as interrupted with resume command', async () => {
    const today = new Date().toISOString().slice(0, 10);
    const jsonlPath = join(root, 'records', 'runs', `${today}.jsonl`);

    const child = spawn(
      process.execPath,
      [RECOLLECTOR, '--root', root, 'run', 'long-build', '--', process.execPath, '-e', 'console.log("working..."); setTimeout(() => {}, 15000);'],
      {cwd: root, env: TEST_ENV, detached: true, stdio: ['ignore', 'pipe', 'pipe']},
    );

    try {
      const startedRow = await waitFor(() => {
        if (!existsSync(jsonlPath)) return null;
        const rows = readJsonl(jsonlPath);
        return rows.find(r => r.name === 'long-build' && r.status === 'started');
      });
      assert.equal(startedRow.end, null);
      assert.equal(startedRow.exit, null);

      // Kill the wrapper and its child abruptly (simulates container death)
      process.kill(-child.pid, 'SIGKILL');
      await new Promise(resolveExit => child.once('exit', resolveExit));
    } finally {
      try { process.kill(-child.pid, 'SIGKILL'); } catch {}
    }

    const rowsAfter = readJsonl(jsonlPath);
    assert.equal(rowsAfter.length, 1);
    assert.equal(rowsAfter[0].status, 'started');
    assert.equal(rowsAfter[0].end, null);

    // session-start reports it as interrupted with resume command
    const ssOut = runCli(root, ['session-start']).stdout;
    assert.match(ssOut, /interrupted/i);
    assert.match(ssOut, /long-build/);
    assert.match(ssOut, /recollector run long-build --/);

    // hook start also surfaces the interrupted run
    const hookOut = runCli(root, ['hook', 'start'], {input: JSON.stringify({source: 'startup'})}).stdout;
    assert.match(hookOut, /interrupted/i);
    assert.match(hookOut, /long-build/);
  });

  it('captures commit hashes, branch names, and URLs printed in command output', () => {
    const script = [
      'console.log("To https://github.com/example/project.git");',
      'console.log("   1111aaaa..cac864255ef  app/next -> app/next");',
      'console.log("[release/2.0 a9b8c7d] Tag release");',
      'console.log("Deployed preview at https://preview.example.com/builds/99.");',
      'console.log("PASS deploy verified");',
    ].join('\n');

    runCli(root, ['run', 'push-release', '--', process.execPath, '-e', script]);

    const today = new Date().toISOString().slice(0, 10);
    const rows = readJsonl(join(root, 'records', 'runs', `${today}.jsonl`));
    assert.equal(rows.length, 1);
    const row = rows[0];
    assert.equal(row.exit, 0);
    assert.ok(row.commits.includes('cac864255ef'), `expected cac864255ef in ${JSON.stringify(row.commits)}`);
    assert.ok(row.commits.includes('a9b8c7d'), `expected a9b8c7d in ${JSON.stringify(row.commits)}`);
    assert.ok(row.branches.includes('app/next'), `expected app/next in ${JSON.stringify(row.branches)}`);
    assert.ok(row.branches.includes('release/2.0'), `expected release/2.0 in ${JSON.stringify(row.branches)}`);
    assert.ok(row.urls.includes('https://github.com/example/project.git'), `expected repo url in ${JSON.stringify(row.urls)}`);
    assert.ok(row.urls.includes('https://preview.example.com/builds/99'), `expected preview url in ${JSON.stringify(row.urls)}`);

    // Second run with same name on same day keeps separate log file and runs <name> shows newest
    runCli(root, ['run', 'push-release', '--', process.execPath, '-e', 'console.log("PASS second pass");']);
    const rows2 = readJsonl(join(root, 'records', 'runs', `${today}.jsonl`));
    assert.equal(rows2.length, 2);
    assert.notEqual(rows2[0].log, rows2[1].log);
    assert.ok(existsSync(join(root, rows2[1].log)));
    const detail = runCli(root, ['runs', 'push-release']).stdout;
    assert.match(detail, /PASS second pass/);
  });

  it('captures stderr FAULT lines and produces logs accepted by item done --proof run:<log>', () => {
    const errRes = runCli(root, ['run', 'err-check', '--', process.execPath, '-e', 'console.error("FAULT: stderr failure"); process.exit(1);'], {expectFail: null});
    assert.equal(errRes.status, 1);
    assert.match(errRes.stderr, /FAULT: stderr failure/);
    const today = new Date().toISOString().slice(0, 10);
    const errRow = readJsonl(join(root, 'records', 'runs', `${today}.jsonl`)).find(r => r.name === 'err-check');
    assert.deepEqual(errRow.verdicts, ['FAULT: stderr failure']);

    runCli(root, ['run', 'green-check', '--', process.execPath, '-e', 'console.log("PASS 5/5 checks");']);
    const greenRow = readJsonl(join(root, 'records', 'runs', `${today}.jsonl`)).find(r => r.name === 'green-check');
    runCli(root, ['item', 'open', 'Verify green build', '--status', 'running', '--next', 'Run checks']);
    runCli(root, ['item', 'done', 'verify-green-build', '--outcome', 'checks passed', '--proof', `run:${join(root, greenRow.log)}`]);
    assert.ok(!existsSync(join(root, 'records', 'work', 'verify-green-build.md')));
  });
});
