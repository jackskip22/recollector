import {describe, it, beforeEach, afterEach} from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync, spawn, spawnSync} from 'node:child_process';
import {mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname, join, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';

const RECOLLECTOR = resolve(dirname(fileURLToPath(import.meta.url)), 'recollector.mjs');
const TEST_ENV = {...process.env, GIT_ALLOW_PROTOCOL: 'file', GIT_TERMINAL_PROMPT: '0',
  GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: process.platform === 'win32' ? 'NUL' : '/dev/null'};
for (const key of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_AUTHOR_NAME', 'GIT_AUTHOR_EMAIL', 'GIT_COMMITTER_NAME', 'GIT_COMMITTER_EMAIL']) delete TEST_ENV[key];

const run = (root, args) => {
  const result = spawnSync(process.execPath, [RECOLLECTOR, '--root', root, ...args], {cwd: root, timeout: 10000, encoding: 'utf8', env: TEST_ENV});
  assert.equal(result.status, 0, `${args.join(' ')}\n${result.stdout}${result.stderr}`);
  return result;
};
const git = (cwd, args) => execFileSync('git', args, {cwd, env: TEST_ENV, timeout: 5000, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe']});

describe('mail send', () => {
  let root;
  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'recollector-mail-'));
    git(root, ['init', '--initial-branch=main']);
    run(root, ['init', '--mail']);
    const file = join(root, 'records', 'config.json');
    const cfg = JSON.parse(readFileSync(file, 'utf8'));
    writeFileSync(file, JSON.stringify({...cfg, timezone: 'Australia/Perth', tzLabel: 'AWST',
      lanes: {web: {name: 'The website', holder: 'the web lead', inbox: 'web-lead'}}}, null, 2) + '\n');
  });
  afterEach(() => rmSync(root, {recursive: true, force: true}));

  const sent = (to) => {
    const path = git(root, ['ls-tree', '-r', '--name-only', 'mail']).trim().split('\n').find(name => name.startsWith(`mail/${to}/`));
    return git(root, ['show', `mail:${path}`]);
  };

  it('writes the header itself: from, to, the time by the clock in the records time zone, and the subject', () => {
    run(root, ['mail', 'send', 'web-lead', 'Deploy notes', '--from', 'writer', '--body', 'The body as written.']);
    const text = sent('web-lead');
    assert.match(text, /^---\nfrom: writer\nto: web-lead\nsent: \d{4}-\d{2}-\d{2} \d{2}:\d{2} AWST\nsubject: Deploy notes\n---\n\nThe body as written\.\n$/);
    assert.doesNotMatch(text, /^ask:/m);
  });

  it('an ask opens an item on the lane whose inbox is the receiver, and only the asker closes it', () => {
    const out = run(root, ['mail', 'send', 'web-lead', 'Merge the fix today', '--from', 'writer', '--ask', '--body', 'Please merge it.']).stdout;
    assert.match(sent('web-lead'), /^ask: open, only writer closes it$/m);
    assert.match(out, /ask opened ask-from-writer-merge-the-fix-today on lane web/);
    const item = readFileSync(join(root, 'records', 'work', readdirSync(join(root, 'records', 'work')).find(name => name.startsWith('ask-from-writer'))), 'utf8');
    assert.match(item, /holder: the web lead/);
    assert.match(item, /Only writer closes it/);
  });

  it('an ask to an inbox no lane reads is held by the receiver', () => {
    run(root, ['mail', 'send', 'reviewer', 'Read the plan', '--from', 'writer', '--ask', '--body', 'Please read it.']);
    const item = readFileSync(join(root, 'records', 'work', readdirSync(join(root, 'records', 'work')).find(name => name.startsWith('ask-from-writer'))), 'utf8');
    assert.match(item, /holder: reviewer/);
  });
});

describe('team', () => {
  let root;
  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'recollector-team-'));
    git(root, ['init', '--initial-branch=main']);
    run(root, ['init', '--mail']);
  });
  afterEach(() => rmSync(root, {recursive: true, force: true}));

  it('names a worker whose report waits on the lead, and not one the lead has answered', async () => {
    const send = (to, from, body) => run(root, ['mail', 'send', to, '--from', from, '--body', body]);
    const tick = () => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 1100);
    send('ig5', 'lead', 'work');
    send('ig9', 'lead', 'work');
    tick();
    send('lead', 'ig5', 'done');
    send('lead', 'ig9', 'done');
    tick();
    send('ig9', 'lead', 'more work');
    const {teamBoxes} = await import('./mail.mjs');
    const rows = teamBoxes(root, {branch: 'mail', inbox: 'lead'}, {nowMs: Date.now() + 3 * 3600000});
    assert.deepEqual(rows.map(r => [r.box, r.waitingHours >= 2]), [['ig5', true], ['ig9', false]]);
    assert.deepEqual(teamBoxes(root, {branch: 'mail', inbox: 'lead', team: ['ig9']}, {nowMs: Date.now()}).map(r => r.box), ['ig9']);
  });
});

describe('mail wipe alert', () => {
  let root;
  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'recollector-wipe-'));
    git(root, ['init', '--initial-branch=main']);
    run(root, ['init', '--mail']);
  });
  afterEach(() => rmSync(root, {recursive: true, force: true}));

  it('an agent that clears the mail by accident is named the next time anyone reads it', () => {
    for (const n of [1, 2, 3, 4]) run(root, ['mail', 'send', 'lead', `Note ${n}`, '--from', 'writer', '--body', `Body ${n}.`]);
    const wt = join(root, '.wipe');
    git(root, ['worktree', 'add', '-q', wt, 'mail']);
    git(wt, ['rm', '-q', '-r', 'mail/lead']);
    git(wt, ['-c', 'user.name=agent', '-c', 'user.email=agent@example.invalid', 'commit', '-q', '-m', 'tidy']);
    const out = run(root, ['mail', 'list', 'lead']).stdout;
    assert.match(out, /ALERT: unrecorded mail wipe in [0-9a-f]{10} .* by agent\) — removed 4\/4 mail files/);
  });
});

describe('mail watch', () => {
  let root;
  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'recollector-mail-watch-'));
    git(root, ['init', '--initial-branch=main']);
    run(root, ['init', '--mail']);
  });
  afterEach(() => rmSync(root, {recursive: true, force: true}));

  it('waits from now and exits on new mail to the name, printing it, and an ask wakes it at once', async () => {
    run(root, ['mail', 'send', 'lead', 'Old news', '--from', 'helper', '--body', 'Seen before the watch.']);
    const child = spawn(process.execPath, [RECOLLECTOR, '--root', root, 'mail', 'watch', 'lead', '--every', '5', '--batch', '600'], {cwd: root, env: TEST_ENV});
    let out = '';
    child.stdout.on('data', d => { out += d; });
    const exited = new Promise(done => child.on('exit', done));
    await new Promise(done => setTimeout(done, 1500));
    run(root, ['mail', 'send', 'lead', 'Please decide the order', '--from', 'helper', '--body', 'Which lands first?']);
    const code = await Promise.race([exited, new Promise(done => setTimeout(() => { child.kill(); done('timeout'); }, 15000))]);
    assert.equal(code, 0, out);
    assert.match(out, /watching mail\/lead\/ from now/);
    assert.match(out, /mail\/lead\/\S+ {2}Please decide the order/);
    assert.doesNotMatch(out, /Old news/);
  });
});
