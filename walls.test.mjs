import {test} from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname, join, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {hostsIn, siteOf} from './plugins/walls.mjs';

const RECOLLECTOR = resolve(dirname(fileURLToPath(import.meta.url)), 'recollector.mjs');
const ENV = {...process.env, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null'};
const hook = (root, sub, input) => spawnSync(process.execPath, [RECOLLECTOR, '--root', root, 'hook', sub], {encoding: 'utf8', input: JSON.stringify(input), env: ENV});
const bash = command => ({tool_name: 'Bash', tool_input: {command}});
function project(step = '') {
  const root = mkdtempSync(join(tmpdir(), 'walls-'));
  spawnSync('git', ['init', '-q', root], {env: ENV});
  spawnSync(process.execPath, [RECOLLECTOR, '--root', root, 'init'], {encoding: 'utf8', env: ENV});
  mkdirSync(join(root, 'records', 'procedures'), {recursive: true});
  if (step) writeFileSync(join(root, 'records', 'procedures', 'this-machine.md'), `---\nid: this-machine\ntitle: This machine: disk and tools\nowner: the lead\nwhen: disk\non: git push\n---\n1. One heavy job at a time.\n11. ${step}\n`);
  return root;
}

test('a site is found by its own name', () => {
  assert.deepEqual(hostsIn('curl https://commons.wikimedia.org/w/api.php https://user:key@files.example.co.jp/a'), ['commons.wikimedia.org', 'files.example.co.jp']);
  assert.deepEqual(siteOf('commons.wikimedia.org'), {domain: 'wikimedia.org', name: 'wikimedia'});
  assert.deepEqual(siteOf('files.example.co.jp'), {domain: 'example.co.jp', name: 'example'});
});

test('a recorded line that a site refuses comes up before a command that names it, wherever it stands', () => {
  const root = project('Wikimedia always blocks our machines: no worker retries it. Send the person the links.');
  const first = hook(root, 'pre', bash('python3 - <<E\nurlopen("https://commons.wikimedia.org/w/api.php")\nE'));
  assert.match(first.stdout, /REFUSES US, KNOWN: Wikimedia always blocks our machines.*Send the person the links/);
  assert.match(first.stdout, /this-machine\.md/);
  assert.doesNotMatch(hook(root, 'pre', bash('curl https://commons.wikimedia.org/x')).stdout, /REFUSES US/, 'said once an hour');
  assert.doesNotMatch(hook(root, 'pre', bash('curl https://example.org/x')).stdout, /REFUSES US/);
});

test('a line that only mentions a site, or in which it refuses something else, says nothing', () => {
  for (const line of ['Photos from Wikimedia carry their license. A blocked push waits for the lead.', "If Wikimedia's review refuses it, it becomes the plain button."]) {
    const root = project(line);
    assert.doesNotMatch(hook(root, 'pre', bash('curl https://commons.wikimedia.org/x')).stdout, /REFUSES US/, line);
  }
});

test('refusals are written down by themselves and said from the second one', () => {
  const root = project(), refused = {...bash('curl -s https://files.example.org/a.png'), tool_response: {stdout: '', stderr: 'curl: (22) HTTP/2 429'}};
  hook(root, 'tool', refused);
  assert.doesNotMatch(hook(root, 'pre', bash('curl https://files.example.org/b.png')).stdout, /REFUSES US/);
  hook(root, 'tool', refused);
  assert.match(readFileSync(join(root, 'records', 'walls.tsv'), 'utf8'), /\texample\.org\t429\n/);
  assert.match(hook(root, 'pre', bash('curl https://www.example.org/b.png')).stdout, /example\.org refused our machines 2 times, last .*\(429\)/);
});

test('two sites in one command, a number in a text and an answer without a refusal are not written down', () => {
  const root = project();
  hook(root, 'tool', {...bash('curl https://a.example.org; curl https://b.example.net'), tool_response: {stdout: 'HTTP/2 403', stderr: ''}});
  hook(root, 'tool', {...bash('curl https://a.example.org'), tool_response: {stdout: 'page 429 of 512', stderr: ''}});
  assert.equal(existsSync(join(root, 'records', 'walls.tsv')), false);
});

test('a step that names the script about to run comes up with it, whatever procedure it stands in, once', () => {
  const root = project('Send mail with `bash tools/mail-send.sh`: it keeps the order, a plain push loses one of two.');
  assert.match(hook(root, 'pre', bash('cd /x && bash tools/mail-send.sh --to a "b"')).stdout, /STEP THAT NAMES mail-send\.sh: 11\. Send mail with .*a plain push loses one of two\. \(procedure this-machine\)/);
  assert.doesNotMatch(hook(root, 'pre', bash('bash tools/mail-send.sh')).stdout, /STEP THAT NAMES/);
  assert.doesNotMatch(hook(root, 'pre', bash('cat tools/mail-send.sh.txt')).stdout, /STEP THAT NAMES/);
});
