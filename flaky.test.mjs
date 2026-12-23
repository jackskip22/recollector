import {test} from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {existsSync, mkdtempSync, readFileSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname, join, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {guards, nameOf, redIn, runsTests} from './plugins/flaky.mjs';

const RECOLLECTOR = resolve(dirname(fileURLToPath(import.meta.url)), 'recollector.mjs');
const ENV = {...process.env, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null'};
const run = (root, ...args) => spawnSync(process.execPath, [RECOLLECTOR, '--root', root, ...args], {encoding: 'utf8', env: ENV});
const failed = (root, error, command = 'npm test') => spawnSync(process.execPath, [RECOLLECTOR, '--root', root, 'hook', 'tool'],
  {encoding: 'utf8', env: ENV, input: JSON.stringify({hook_event_name: 'PostToolUseFailure', tool_name: 'Bash', tool_input: {command}, error})}).stdout;
function project(config = null) {
  const root = mkdtempSync(join(tmpdir(), 'flaky-'));
  spawnSync('git', ['init', '-q', root], {env: ENV});
  run(root, 'init');
  if (config) {
    const path = join(root, 'records', 'config.json'), had = existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) : {};
    writeFileSync(path, JSON.stringify({...had, ...config}));
  }
  return root;
}

test('red tests are found in what the common runners print', () => {
  assert.deepEqual(redIn('ok 1 - adds\nnot ok 2 - the lake is drawn\n    not ok 1 - inner # time 3\n'), ['the lake is drawn', 'inner']);
  assert.deepEqual(redIn('✔ adds (1.2ms)\n✖ the lake is drawn (30.5ms)\n✖ failing tests:\n'), ['the lake is drawn']);
  assert.deepEqual(redIn(' FAIL  src/lake.test.ts > draws\nPASS src/a.test.ts'), ['lake > draws']);
  assert.deepEqual(redIn('FAIL src/menu.test.js\n  ● menu › opens at a tap\n  ● menu › undo restores the deleted text\nFAIL src/lake.test.js\n'), ['menu > menu > opens at a tap', 'menu > menu > undo restores the deleted text', 'lake']);
  assert.deepEqual(redIn('not ok 3 - later # TODO\nnot ok 4 - never # SKIP no card\n'), []);
  assert.deepEqual(redIn('ERROR handling\nERROR 2026-12-23\nERROR in ./src/a.js'), []);
  assert.deepEqual(redIn('FAILED tests/test_lake.py::test_draws - AssertionError'), ['tests/test_lake.py::test_draws']);
  assert.deepEqual(redIn('--- FAIL: TestLake (0.00s)\ntest lake::draws ... FAILED\nLakeTest > draws the lake FAILED'), ['TestLake', 'lake::draws', 'LakeTest > draws the lake']);
  assert.deepEqual(redIn('all 12 passed, 0 failed\nError: disk full'), []);
  assert.equal(nameOf('tools/water-lake.test.mjs'), 'water-lake');
});

test('whoever meets a flaky test second is told who has it, by itself', () => {
  const root = project(), out = 'Exit code 1\nnot ok 4 - tools/lake.test.mjs\n';
  const first = failed(root, out);
  assert.match(first, /"hookEventName":"PostToolUseFailure"/);
  assert.match(first, /RED AND NEW: lake\. Play it once more, alone, on the same code/);
  assert.equal(failed(root, out), '', 'said once an hour');
  const added = run(root, 'flaky', 'tools/lake.test.mjs', '--red', '1/2', '--holder', 'Ana', 'the graphics card was gone');
  assert.equal(added.status, 0, added.stderr);
  const second = project();
  writeFileSync(join(second, 'records', 'flaky.tsv'), readFileSync(join(root, 'records', 'flaky.tsv')));
  assert.match(failed(second, out), /FLAKY, red 1 of 2: lake\. Ana has it\. Go on, don't play it again\. the graphics card was gone/);
  assert.match(run(second, 'flaky').stdout, /^- lake: red 1 of 2 \| Ana \| since \d{4}-\d\d-\d\d/);
  assert.equal(run(second, 'flaky', 'lake', '--gone').status, 0);
  assert.match(run(second, 'flaky', 'lake').stdout, /RED AND NEW/);
});

test('a test that guards somebody\'s data is never put down as flaky', () => {
  const root = project({flaky: {guards: ['door']}});
  assert.match(failed(root, 'not ok 1 - held-page-saves'), /IT GUARDS SOMEBODY'S DATA: held-page-saves\. Find out from its log/);
  for (const name of ['held-page-saves', 'doorEvents', 'test_undo_twice']) {
    const refused = run(root, 'flaky', name, '--red', '1/9', '--holder', 'Ana', 'came once');
    assert.equal(refused.status, 1, name);
    assert.match(refused.stderr, /is a find, not a flaky test/);
  }
  assert.equal(existsSync(join(root, 'records', 'flaky.tsv')), false);
  for (const name of ['keeps unsaved text', 'test_no_data_loss', 'testAutoSave', 'signs in again after a login', 'deletes nothing of the user', 'persists notes']) assert.equal(guards({raw: {}}, name), true, name);
  for (const name of ['lake-outdoors', 'renders synchronously', 'closes the menu', 'draws a drafty window']) assert.equal(guards({raw: {}}, name), false, name);
});

test('always red is not flaky, many reds say nothing new, and an old row stands on the board', () => {
  const root = project({flaky: {known: ['known-red.tsv']}});
  writeFileSync(join(root, 'known-red.tsv'), 'tools/old.test.mjs\tBo\twaits for the new parser\n');
  assert.match(failed(root, 'not ok 1 - tools/old.test.mjs'), /ALWAYS RED: old\. Bo has it\. Go on, don't play it again\. waits for the new parser/);
  assert.equal(run(root, 'flaky', 'lake', '--red', '2/2', '--holder', 'Ana', 'x').status, 1);
  const many = failed(root, `${Array.from({length: 9}, (_, i) => `not ok ${i} - part ${i}`).join('\n')}\nnot ok 10 - restores a backup`);
  assert.match(many, /10 RED TESTS AT ONCE that are on no list: most likely one cause\. The first: part 0/);
  assert.match(many, /IT GUARDS SOMEBODY'S DATA: restores a backup/);
  writeFileSync(join(root, 'records', 'flaky.tsv'), 'lake\t1/2\tAna\t2026-01-02\tthe card was gone\n');
  assert.match(run(root, 'board').stdout, /FLAKY FOR \d+ DAYS: lake \(Ana\)\. Cure the test or take it out\./);
  const off = project({flaky: false});
  assert.equal(failed(off, 'not ok 1 - lake'), '');
});

test('a site that refuses is remembered from a download that failed', () => {
  const root = project(), input = 'Exit code 22\ncurl: (22) The requested URL returned error: 429\nHTTP/2 429';
  failed(root, input, 'curl -sf https://files.example.org/a.png');
  assert.match(readFileSync(join(root, 'records', 'walls.tsv'), 'utf8'), /\texample\.org\t429\n/);
});

test('only what a test run printed is read, and two machines keep the rows of both', () => {
  for (const command of ['npm test', 'cd app && npx vitest run', 'CI=1 node --test tool/*.test.mjs 2>&1 | tail -5', 'timeout 60 cargo test', './gradlew check', 'pytest -q']) assert.equal(runsTests(command), true, command);
  for (const command of ['cat test.log', 'git log --oneline', 'tail -50 out/test.txt', 'npx webpack', 'grep -rn FAILED tests | head', 'npx eslint tests/', 'cd tests && cat last.log', 'docker logs test-runner', 'bash -c "cat test.log"', 'bat test.log']) assert.equal(runsTests(command, 'not ok 1 - lake\n# tests 3\n# fail 1'), false, command);
  for (const [command, out] of [['make', '# tests 3\n# fail 1'], ['bash scripts/ci.sh', 'Tests:       1 failed, 4 passed, 5 total'], ['node tools/run-all.mjs', 'ℹ tests 3'], ['just all', '==== 1 failed, 2 passed in 0.3s ===='], ['npm run ci', 'test result: FAILED. 3 passed; 1 failed']]) assert.equal(runsTests(command, out), true, command);
  assert.equal(runsTests('npm t'), true);
  assert.equal(runsTests('make', 'src/a.c:3: ERROR'), false);
  assert.deepEqual(redIn('✖ 2 problems (2 errors, 0 warnings)'), []);
  const root = project();
  assert.equal(failed(root, 'not ok 1 - lake', 'cat test.log'), '');
  assert.match(readFileSync(join(root, '.gitattributes'), 'utf8'), /^records\/flaky\.tsv merge=union$/m);
});

test('a test taken off the list stays off when another machine sends its older rows', () => {
  const git = (cwd, ...args) => { const r = spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], {cwd, encoding: 'utf8', env: ENV}); assert.equal(r.status, 0, r.stderr); };
  const add = (root, name) => assert.equal(run(root, 'flaky', name, '--red', '1/2', '--holder', 'Ana', 'the card was gone').status, 0);
  const one = project();
  add(one, 'lake'); add(one, 'packages/a/menu.test.js');
  git(one, 'add', '-A'); git(one, 'commit', '-qm', 'a');
  const two = mkdtempSync(join(tmpdir(), 'flaky-'));
  git(two, 'clone', '-q', one, '.');
  add(two, 'river'); git(two, 'commit', '-qam', 'b');
  assert.equal(run(one, 'flaky', 'lake', '--gone').status, 0);
  git(one, 'commit', '-qam', 'c'); git(one, 'pull', '-q', '--no-rebase', '--no-edit', two, 'HEAD');
  const list = run(one, 'flaky').stdout;
  assert.match(list, /river/); assert.doesNotMatch(list, /lake/);
  assert.match(failed(one, 'FAIL packages/b/menu.test.js'), /RED AND NEW: menu/);
  add(one, 'lake'); assert.match(run(one, 'flaky').stdout, /lake/);
});
