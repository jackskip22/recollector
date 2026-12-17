import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {execFileSync} from 'node:child_process';
import {errorLines, failureKind, noteFailure, sameFailureLines} from './failures.mjs';

const repo = () => { const r = mkdtempSync(join(tmpdir(), 'fail-')); execFileSync('git', ['init', '-q', r]); return r; };
const run = (out, description = 'Run the release') => ({tool_input: {command: 'bash release.sh', description}, tool_response: {stdout: out, stderr: ''}});

test('only the machine running out of room counts as a failure', () => {
  assert.equal(failureKind('cp: error writing: No space left on device'), 'out of disk');
  assert.equal(failureKind('step 4\nKilled\n'), 'out of memory');
  assert.equal(failureKind('npm ERR! code 137\nexit code 137'), 'out of memory');
  assert.equal(failureKind('FAIL tests/save.test.mjs'), '');
  assert.equal(failureKind('the worker was killed off in the story'), '');
});

test('the same failure twice prints one line, once is quiet', () => {
  const r = repo();
  noteFailure(r, run('Killed\n'));
  assert.deepEqual(sameFailureLines(r), []);
  noteFailure(r, run('fine'));
  noteFailure(r, run('Killed\n', 'Rerun the release'));
  const lines = sameFailureLines(r);
  assert.equal(lines.length, 1);
  assert.match(lines[0], /^SAME FAILURE 2 TIMES: out of memory .*Rerun the release.*Fix the cause first/);
});

test('failures older than three hours are forgotten', () => {
  const r = repo();
  noteFailure(r, run('No space left on device'));
  noteFailure(r, run('No space left on device'));
  assert.equal(sameFailureLines(r, {nowMs: Date.now() + 4 * 3600e3}).length, 0);
});

test('records and quotes that mention a failure are not the machine failing', () => {
  const r = repo();
  const quote = '- 09:33 the release was killed for memory: "JavaScript heap out of memory", then Killed\n> exit code 137\n';
  noteFailure(r, {tool_input: {command: 'grep -rn memory records/decisions', description: 'Find memory decisions'}, tool_response: {stdout: 'Killed\nOut of memory', stderr: ''}});
  noteFailure(r, {tool_input: {command: 'node build.mjs', description: 'Build'}, tool_response: {stdout: quote, stderr: ''}});
  noteFailure(r, {tool_input: {command: 'git log -S foo', description: 'Search history'}, tool_response: {stdout: '', stderr: 'Killed'}});
  noteFailure(r, {tool_input: {command: 'git log -S foo', description: 'Search history again'}, tool_response: {stdout: '', stderr: 'Killed'}});
  const lines = sameFailureLines(r);
  assert.equal(lines.length, 1);
  assert.match(lines[0], /^SAME FAILURE 2 TIMES: out of memory .*Search history again/);
  assert.equal(errorLines('step 4\nKilled\n', 'bash release.sh'), 'step 4\nKilled\n');
});
