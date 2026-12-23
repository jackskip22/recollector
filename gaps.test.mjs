import {test} from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync, spawnSync} from 'node:child_process';
import {mkdtempSync, readFileSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname, join, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {jobWords} from './health.mjs';

const RECOLLECTOR = resolve(dirname(fileURLToPath(import.meta.url)), 'recollector.mjs');
const ENV = {...process.env, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null', GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t'};
const run = (root, args, input = '') => spawnSync(process.execPath, [RECOLLECTOR, '--root', root, ...args], {encoding: 'utf8', input, env: ENV});
const pre = (root, command) => run(root, ['hook', 'pre'], JSON.stringify({tool_name: 'Bash', tool_input: {command}})).stdout;
const git = (root, args) => execFileSync('git', args, {cwd: root, env: ENV, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe']});
function project() {
  const root = mkdtempSync(join(tmpdir(), 'gaps-'));
  git(root, ['init', '-q']);
  run(root, ['init']);
  writeFileSync(join(root, 'records', 'config.json'), JSON.stringify({timezone: 'UTC'}, null, 2));
  return root;
}
const APK = 'OUT=/tmp/a ALPHA=1 bash tools/alpha-apk.sh video && adb install -r /tmp/a/app-alpha.apk';

test('a job is what makes or moves something people get, never a read or a quoted word', () => {
  assert.deepEqual(jobWords('bash handover/tools/lead/play-bundle.sh video'), ['bundle']);
  assert.deepEqual(jobWords('gradle -p android :app:assembleVideoDebug'), ['assemble']);
  assert.deepEqual(jobWords("grep -n x records/work/a-publish-note.md | cut -d: -f1 | xargs -I{} sed -n '{}p' records/work/a-publish-note.md | fold -w 300"), [], 'xargs runs a reader');
  assert.deepEqual(jobWords('ls | xargs -n1 bash tools/alpha-apk.sh'), ['apk'], 'xargs runs a job');
  assert.deepEqual(jobWords(APK).sort(), ['apk']);
  assert.deepEqual(jobWords('grep -rn "build the apk" tools/'), []);
  assert.deepEqual(jobWords('git commit -m "deploy the door"'), []);
  assert.deepEqual(jobWords('node --test tools/build.test.mjs'), []);
  assert.deepEqual(jobWords("python3 - <<'EOF'\nprint('deploy')\nEOF"), []);
  assert.deepEqual(jobWords('for b in carbon/cv1-walk-20261210 release-notes; do git fetch -q origin $b; done'), []);
  assert.deepEqual(jobWords('find . -maxdepth 4 -type d \\( -name build -o -name .gradle \\) -prune'), []);
  assert.deepEqual(jobWords('for t in a b; do bash tools/release.sh $t; done'), ['release'], 'the loop body still runs a job');
});

test('the tool hook says NO PROCEDURE for a job nothing covers, logs it once, and stays quiet once a procedure covers it', () => {
  const root = project();
  const out = pre(root, APK);
  assert.match(out, /NO PROCEDURE for this job \(apk\): write or extend one this turn/);
  assert.equal(pre(root, APK), '', 'the same job is not repeated within ten minutes');
  assert.equal(readFileSync(join(root, 'records/lanes/gaps.tsv'), 'utf8').trim().split('\n').length, 1, 'one gap row');
  assert.equal(pre(root, 'ls dist/release'), '', 'a read is no job');
  run(root, ['decide', '--procedure', '--title', 'Test APK', '--when', 'test apk', '--tool', 'bash tools/alpha-apk.sh video', '--body', '1. Build it with the tool.']);
  assert.doesNotMatch(pre(root, 'OUT=/tmp/b bash tools/alpha-apk.sh opus'), /NO PROCEDURE/, 'its tool: covers the job');
});

test('the board lists jobs without a procedure until a procedure covers them', () => {
  const root = project();
  pre(root, APK);
  assert.match(run(root, ['board']).stdout, /JOBS WITHOUT A PROCEDURE \(1[^\n]*\n- [^\n]*apk: OUT=\/tmp\/a ALPHA=1 bash tools\/alpha-apk\.sh/);
  run(root, ['decide', '--procedure', '--title', 'Test APK', '--when', 'test apk', '--on', 'alpha-apk.sh', '--body', '1. Build it with the tool.']);
  assert.doesNotMatch(run(root, ['board']).stdout, /JOBS WITHOUT A PROCEDURE/, 'its on: covers the logged job');
});

test('a correction opens no procedure rewrite and puts nothing owed on the board', () => {
  const root = project();
  run(root, ['decide', '--procedure', '--title', 'Phone tests', '--when', 'phone test, phone page', '--body', 'Run only the cells the question needs.']);
  git(root, ['add', '-A']); git(root, ['commit', '-qm', 'start']);
  const out = run(root, ['hook', 'prompt'], JSON.stringify({prompt: 'why is the phone test so long, you made it tie up my phone'})).stdout;
  assert.doesNotMatch(out, /PROCEDURE REWRITE OPEN/);
  assert.doesNotMatch(run(root, ['board']).stdout, /PROCEDURE REWRITES OWED/);
});

test('before passes a message that delivers what a job with no procedure built', () => {
  const root = project();
  pre(root, APK);
  for (const text of ['The test APK is ready: it installs beside the Play app.', 'The bundle is signed. The apk is ready.', 'The colors look right now.'])
    assert.equal(run(root, ['check', '--kind', 'message', text]).status, 0, text);
});
