import {describe, it, beforeEach, afterEach} from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync, spawn, spawnSync} from 'node:child_process';
import {existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname, join, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {loadConfig, nowInZone, parseFrontMatter, serializeFrontMatter} from './core.mjs';
import {nextDueMs} from './watch.mjs';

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

function git(cwd, args) {
  return execFileSync('git', args, {cwd, env: TEST_ENV, timeout: 5000, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe']});
}

function backdateItem(root, cfg, id, hoursAgo) {
  const p = join(root, 'records', 'work', `${id}.md`);
  const parsed = parseFrontMatter(readFileSync(p, 'utf8'));
  const stamp = nowInZone(cfg, new Date(Date.now() - hoursAgo * 3600000)).stamp;
  parsed.meta.updated = stamp;
  writeFileSync(p, serializeFrontMatter(parsed.meta, parsed.body));
  return stamp;
}

describe('Item 4: built-in watch, session-start recovery, and board SILENT', () => {
  let root;

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'recollector2-watch-test-'));
    runCli(root, ['init', '--no-billing-guard']);
    writeFileSync(join(root, 'records', 'config.json'), JSON.stringify({
      timezone: 'UTC',
      tzLabel: 'UTC',
      inputs: [{dir: 'returns', label: 'return'}],
    }, null, 2));
  });

  afterEach(() => {
    rmSync(root, {recursive: true, force: true});
  });

  it('a timed duty lives in the records and falls due at its wall-clock time in the records\' zone', () => {
    const perth = {timezone: 'Australia/Perth'};
    const after = Date.UTC(2026, 11, 21, 10, 0);
    assert.equal(nextDueMs(perth, '08:41', 86400000, after), Date.UTC(2026, 11, 22, 0, 41));
    assert.equal(nextDueMs(perth, '18:30', 86400000, after), Date.UTC(2026, 11, 21, 10, 30));
    assert.equal(nextDueMs(perth, '08:41', 3600000, after), Date.UTC(2026, 11, 21, 10, 41));

    const addOut = runCli(root, ['watch', 'add', 'daily-read', '--at', '08:41', '--do', 'read the day\'s calls']).stdout;
    assert.match(addOut, /watching daily-read \(time: 08:41, next \d{4}-\d{2}-\d{2} 08:41 UTC\)/);
    assert.match(runCli(root, ['watch', 'list']).stdout, /daily-read: time 08:41 every 24 h, next .*: read the day's calls/);
    assert.match(runCli(root, ['watch', '--once']).stdout, /No watch moved/);

    const file = join(root, 'records', 'watches.json');
    const {watches} = JSON.parse(readFileSync(file, 'utf8'));
    watches[0].baseline -= 86400000;
    writeFileSync(file, JSON.stringify({watches}));
    assert.match(runCli(root, ['watch', '--once']).stdout, /^DUE daily-read: due .* 08:41 UTC: read the day's calls/m);
    assert.ok(JSON.parse(readFileSync(file, 'utf8')).watches[0].baseline > Date.now(), 'the duty re-arms for its next time');
    assert.match(runCli(root, ['watch', '--once']).stdout, /No watch moved/);
    runCli(root, ['watch', 'add', 'other', '--at', '09:00', '--do', 'another agent\'s duty']);
    const both = JSON.parse(readFileSync(file, 'utf8'));
    both.watches.find(w => w.name === 'other').baseline -= 86400000;
    writeFileSync(file, JSON.stringify(both));
    assert.match(runCli(root, ['watch', 'daily-read', '--once']).stdout, /No watch moved/, 'a named wait sees only its own watches');
    assert.match(runCli(root, ['watch', '--once']).stdout, /^DUE other: /m);
    runCli(root, ['watch', 'nobody', '--once'], {expectFail: true});
    runCli(root, ['watch', 'add', 'bad', '--at', '25:00', '--do', 'x'], {expectFail: true});
    runCli(root, ['watch', 'add', 'bad', '--at', '08:00'], {expectFail: true});
  });

  it('watch add then a commit on the watched branch makes watch exit within one poll and name the new tip', async () => {
    git(root, ['init', '-q', '-b', 'app/next']);
    git(root, ['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--allow-empty', '-m', 'base commit']);

    const addOut = runCli(root, ['watch', 'add', 'app-next', '--branch', 'app/next']).stdout;
    assert.match(addOut, /watching app-next/i);
    assert.ok(existsSync(join(root, 'records', 'watches.json')));

    const listOut = runCli(root, ['watch', 'list']).stdout;
    assert.match(listOut, /app-next/);
    assert.match(listOut, /app\/next/);

    const watcher = spawn(
      process.execPath,
      [RECOLLECTOR, '--root', root, 'watch', '--interval', '50ms', '--timeout', '5s'],
      {cwd: root, env: TEST_ENV, stdio: ['ignore', 'pipe', 'pipe']},
    );
    let out = '', err = '';
    watcher.stdout.on('data', d => { out += d; });
    watcher.stderr.on('data', d => { err += d; });

    await new Promise(r => setTimeout(r, 120));
    const tCommit = Date.now();
    git(root, ['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--allow-empty', '-m', 'shipped widget']);
    const newSha = git(root, ['rev-parse', 'HEAD']).trim();

    const code = await new Promise(res => watcher.once('exit', res));
    const elapsed = Date.now() - tCommit;
    assert.equal(code, 0, `watch failed (exit ${code}):\n${out}\n${err}`);
    assert.ok(elapsed < 1500, `expected watch to exit within one poll, took ${elapsed}ms`);
    assert.match(out, new RegExp(newSha.slice(0, 7)));
    assert.match(out, /app\/next/);
    assert.doesNotMatch(out, /\brapier|\bjxl\b|\bCarbon\b|\b(?:his|him|he)\b/i);

    const mailDir = join(root, 'mail', 'lead');
    mkdirSync(mailDir, {recursive: true});
    runCli(root, ['watch', 'add', 'lead-mail', '--mail', 'mail/lead']);
    writeFileSync(join(mailDir, '20261207T103000Z-peer-hello.md'), 'Subject: Hello\n\nReady.\n');
    const mailWatch = runCli(root, ['watch', '--once']).stdout;
    assert.match(mailWatch, /lead-mail/);
    assert.match(mailWatch, /20261207T103000Z-peer-hello\.md/);

    runCli(root, ['watch', 'remove', 'lead-mail']);
    assert.doesNotMatch(runCli(root, ['watch', 'list']).stdout, /lead-mail/);

    runCli(root, ['init', '--with', 'mail', '--no-billing-guard']);
    runCli(root, ['watch', 'add', 'git-mail', '--mail', 'mail/sync-lead']);
    runCli(root, ['mail', 'send', 'sync-lead', 'Release ready', '--from', 'lead', '--body', 'All green.']);
    const gitMailOut = runCli(root, ['watch', '--once']).stdout;
    assert.match(gitMailOut, /MOVED git-mail/);
    assert.match(gitMailOut, /release-ready/);

    const today = new Date().toISOString().slice(0, 10);
    const rDir = join(root, 'records', 'runs');
    mkdirSync(rDir, {recursive: true});
    const runId = `${today}/demo-run`;
    writeFileSync(join(rDir, `${today}.jsonl`), JSON.stringify({
      id: runId, name: 'demo-run', status: 'started', pid: process.pid, start: `${today} 10:00 UTC`, startMs: Date.now(), end: null, exit: null,
    }) + '\n');
    runCli(root, ['watch', 'add', 'demo-watch', '--run', runId]);
    writeFileSync(join(rDir, `${today}.jsonl`), JSON.stringify({
      id: runId, name: 'demo-run', status: 'passed', pid: process.pid, start: `${today} 10:00 UTC`, startMs: Date.now(), end: `${today} 10:01 UTC`, endMs: Date.now(), exit: 0, verdicts: ['PASS ok'],
    }) + '\n');
    const runWatchOut = runCli(root, ['watch', '--once']).stdout;
    assert.match(runWatchOut, /MOVED demo-watch/);
    assert.match(runWatchOut, /exit 0/);
  });

  it('session-start reports a recorded run as landed when its target branch holds the commit, otherwise not landed', () => {
    git(root, ['init', '-q', '-b', 'app/next']);
    git(root, ['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--allow-empty', '-m', 'base']);
    git(root, ['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--allow-empty', '-m', 'landed feature']);
    const landedSha = git(root, ['rev-parse', 'HEAD']).trim();
    git(root, ['checkout', '-q', '-b', 'side-branch']);
    git(root, ['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--allow-empty', '-m', 'unlanded feature']);
    const unlandedSha = git(root, ['rev-parse', 'HEAD']).trim();
    git(root, ['checkout', '-q', 'app/next']);

    const today = new Date().toISOString().slice(0, 10);
    const runsDir = join(root, 'records', 'runs');
    mkdirSync(runsDir, {recursive: true});
    const nowMs = Date.now() - 60000;
    const records = [
      {
        id: `${today}/push-landed`,
        name: 'push-landed',
        date: today,
        status: 'started',
        pid: 999999,
        cmd: ['git', 'push', 'origin', `${landedSha}:refs/heads/app/next`],
        command: `git push origin ${landedSha}:refs/heads/app/next`,
        start: `${today} 10:00 UTC`,
        startMs: nowMs,
        end: null,
        exit: null,
        branch: 'app/next',
        commit: landedSha,
        commits: [landedSha],
        branches: ['app/next'],
      },
      {
        id: `${today}/push-missing`,
        name: 'push-missing',
        date: today,
        status: 'started',
        pid: 999999,
        cmd: ['git', 'push', 'origin', `${unlandedSha}:refs/heads/app/next`],
        command: `git push origin ${unlandedSha}:refs/heads/app/next`,
        start: `${today} 10:01 UTC`,
        startMs: nowMs + 1000,
        end: null,
        exit: null,
        branch: 'app/next',
        commit: unlandedSha,
        commits: [unlandedSha],
        branches: ['app/next'],
      },
      {
        id: `${today}/build-zip`,
        name: 'build-zip',
        date: today,
        status: 'started',
        pid: 999999,
        cmd: ['bash', 'build.sh'],
        command: 'bash build.sh',
        start: `${today} 10:02 UTC`,
        startMs: nowMs + 2000,
        end: null,
        exit: null,
        file: 'dist/release.zip',
      },
    ];
    writeFileSync(join(runsDir, `${today}.jsonl`), records.map(r => JSON.stringify(r)).join('\n') + '\n');

    runCli(root, ['watch', 'add', 'watch-landed', '--run', `${today}/push-landed`]);
    runCli(root, ['watch', 'add', 'watch-missing', '--run', `${today}/push-missing`]);
    runCli(root, ['watch', 'add', 'watch-zip', '--run', `${today}/build-zip`]);
    runCli(root, ['watch', 'add', 'watch-main', '--branch', 'app/next']);

    const out = runCli(root, ['session-start']).stdout;
    const shortLanded = landedSha.slice(0, 11);
    const shortUnlanded = unlandedSha.slice(0, 11);
    assert.match(out, new RegExp(`${shortLanded}[\\s\\S]*app/next is ${shortLanded}[^\\n]*it landed`));
    assert.match(out, new RegExp(`${shortUnlanded}[^\\n]*not landed, run it again`));
    assert.match(out, /dist\/release\.zip[^\n]*not landed, run it again/);
    assert.match(out, /watch-main[^\n]*re-armed/i);
    assert.doesNotMatch(out, /\brapier|\bjxl\b|\bCarbon\b|\b(?:his|him|he)\b/i);

    mkdirSync(join(root, 'dist'), {recursive: true});
    writeFileSync(join(root, 'dist', 'release.zip'), 'zip-bytes');
    const out2 = runCli(root, ['session-start']).stdout;
    assert.match(out2, /dist\/release\.zip[^\n]*it landed/);
  });

  it('board prints SILENT with last event time for a packet item with no return and no mail for 7 hours, and stays quiet when heard from', () => {
    git(root, ['init', '-q', '-b', 'main']);
    git(root, ['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--allow-empty', '-m', 'base']);

    const cfg = loadConfig(root);

    runCli(root, ['item', 'open', 'Packet PKT-QUIET: Fix parser', '--status', 'running', '--holder', 'PKT-QUIET', '--tags', 'packet,pkt-quiet', '--next', 'Sent; waiting for return']);
    const quietStamp = backdateItem(root, cfg, 'packet-pkt-quiet-fix-parser', 7);

    runCli(root, ['item', 'open', 'Packet PKT-MAIL: Fix cache', '--status', 'running', '--holder', 'PKT-MAIL', '--tags', 'packet,pkt-mail', '--next', 'Sent; waiting for return']);
    backdateItem(root, cfg, 'packet-pkt-mail-fix-cache', 7);
    const oneHourAgo = new Date(Date.now() - 3600000);
    const pad = n => String(n).padStart(2, '0');
    const mailTs = `${oneHourAgo.getUTCFullYear()}${pad(oneHourAgo.getUTCMonth() + 1)}${pad(oneHourAgo.getUTCDate())}T${pad(oneHourAgo.getUTCHours())}${pad(oneHourAgo.getUTCMinutes())}${pad(oneHourAgo.getUTCSeconds())}Z`;
    mkdirSync(join(root, 'mail', 'lead'), {recursive: true});
    writeFileSync(join(root, 'mail', 'lead', `${mailTs}-pkt-mail-status.md`), 'Subject: PKT-MAIL progress\n\nHalfway done.\n');

    runCli(root, ['item', 'open', 'Packet PKT-RET: Fix icons', '--status', 'running', '--holder', 'PKT-RET', '--tags', 'packet,pkt-ret', '--next', 'Sent; waiting for return']);
    backdateItem(root, cfg, 'packet-pkt-ret-fix-icons', 7);
    mkdirSync(join(root, 'returns', `PKT-RET-${new Date().toISOString().slice(0, 10).replaceAll('-', '')}`), {recursive: true});

    runCli(root, ['item', 'open', 'Verify runner output', '--status', 'running', '--holder', 'runner-one', '--next', 'Run checks']);
    backdateItem(root, cfg, 'verify-runner-output', 7);
    runCli(root, ['run', 'runner-one-verify', '--', process.execPath, '-e', 'console.log("PASS ok");']);

    const pastDue = nowInZone(cfg, new Date(Date.now() - 2 * 3600000)).stamp;
    runCli(root, ['item', 'open', 'Integrate release branch', '--status', 'running', '--holder', 'integrator-2', '--due', pastDue, '--next', 'Merge and push']);
    backdateItem(root, cfg, 'integrate-release-branch', 3);

    runCli(root, ['item', 'open', 'Fresh worker task', '--status', 'running', '--holder', 'worker-fresh', '--next', 'Building']);
    backdateItem(root, cfg, 'fresh-worker-task', 2);

    git(root, ['checkout', '-q', '-b', 'lane/worker-git']);
    git(root, ['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--allow-empty', '-m', 'progress commit']);
    git(root, ['checkout', '-q', 'main']);
    runCli(root, ['item', 'open', 'Branch worker task', '--status', 'running', '--holder', 'worker-git', '--branch', 'lane/worker-git', '--next', 'Finish']);
    backdateItem(root, cfg, 'branch-worker-task', 7);

    const boardOut = runCli(root, ['board']).stdout;
    const quietHHMM = quietStamp.slice(11, 16);
    assert.match(boardOut, new RegExp(`SILENT PKT-QUIET[^\\n]*${quietHHMM}`), `expected SILENT PKT-QUIET with time ${quietHHMM}:\n${boardOut}`);
    assert.match(boardOut, /SILENT integrator-2/, `expected SILENT integrator-2:\n${boardOut}`);
    assert.doesNotMatch(boardOut, /SILENT PKT-MAIL/);
    assert.doesNotMatch(boardOut, /SILENT PKT-RET/);
    assert.doesNotMatch(boardOut, /SILENT runner-one/);
    assert.doesNotMatch(boardOut, /SILENT worker-fresh/);
    assert.doesNotMatch(boardOut, /SILENT worker-git/);
    assert.doesNotMatch(boardOut, /\brapier|\bjxl\b|\bCarbon\b|\b(?:his|him|he)\b/i);
  });

  it('uses git commit time (not clone mtime) for tracked returns, avoids double "return return", and skips broad/version tags', () => {
    git(root, ['init', '-q', '-b', 'main']);
    git(root, ['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--allow-empty', '-m', 'base']);

    const oldRetDir = join(root, 'returns', 'PKT-OLD-20261124');
    mkdirSync(oldRetDir, {recursive: true});
    writeFileSync(join(oldRetDir, 'REPORT.md'), 'old report\n');
    const oldDateIso = new Date(Date.now() - 12 * 3600000).toISOString();
    git(root, ['add', 'returns/PKT-OLD-20261124']);
    execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '-m', 'old return'], {
      cwd: root,
      env: {...TEST_ENV, GIT_AUTHOR_DATE: oldDateIso, GIT_COMMITTER_DATE: oldDateIso},
      timeout: 5000,
    });

    const cfg = loadConfig(root);
    runCli(root, ['item', 'open', 'Packet PKT-OLD: Legacy task', '--status', 'running', '--holder', 'PKT-OLD', '--tags', 'packet,pkt-old,8.6.0', '--next', 'Check old return']);
    backdateItem(root, cfg, 'packet-pkt-old-legacy-task', 8);

    runCli(root, ['item', 'open', 'Packet PKT-JRN: Journal task', '--status', 'running', '--holder', 'PKT-JRN', '--tags', 'packet,pkt-jrn,8.6.0', '--next', 'Port journal return']);
    backdateItem(root, cfg, 'packet-pkt-jrn-journal-task', 9);
    const jStamp = nowInZone(cfg, new Date(Date.now() - 7 * 3600000)).stamp;
    mkdirSync(join(root, 'records', 'lanes'), {recursive: true});
    writeFileSync(join(root, 'records', 'lanes', 'journal.tsv'), `${jStamp}\t\treturn filed: PKT-JRN\n`);

    const boardOut = runCli(root, ['board']).stdout;
    assert.match(boardOut, /SILENT PKT-OLD/, `tracked return from 12h ago must not silence 8h-old item via clone mtime:\n${boardOut}`);
    assert.match(boardOut, /SILENT PKT-JRN[^\n]*last: return PKT-JRN\b/, `journal return must not duplicate "return":\n${boardOut}`);
    assert.doesNotMatch(boardOut, /return return\b/i);
  });

  it('flags an active branch worker silent after 1 hour and resolves non-standard mail branch filenames in one batch', () => {
    git(root, ['init', '-q', '-b', 'main']);
    git(root, ['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--allow-empty', '-m', 'base']);

    git(root, ['checkout', '-q', '--orphan', 'mail']);
    const mailSub = join(root, 'mail', 'inbox');
    mkdirSync(mailSub, {recursive: true});
    for (let i = 0; i < 40; i++) writeFileSync(join(mailSub, `note-${i}-20261201.md`), `Subject: Note ${i}\n\nBody.\n`);
    git(root, ['add', 'mail']);
    git(root, ['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '-m', 'mail batch']);
    git(root, ['checkout', '-q', 'main']);
    rmSync(join(root, 'mail'), {recursive: true, force: true});

    const cfg = loadConfig(root);
    runCli(root, ['item', 'open', 'Worker lane alpha (feat/alpha-run)', '--status', 'running', '--holder', 'worker-host-2', '--next', 'Running']);
    backdateItem(root, cfg, 'worker-lane-alpha-feat-alpha-run', 1.25);

    runCli(root, ['item', 'open', 'Async review task', '--status', 'running', '--holder', 'reviewer-1', '--next', 'Waiting']);
    backdateItem(root, cfg, 'async-review-task', 1.25);

    const t0 = Date.now();
    const boardOut = runCli(root, ['board']).stdout;
    const elapsed = Date.now() - t0;
    assert.ok(elapsed < 3000, `board with 40 non-standard mail files took ${elapsed}ms`);
    assert.match(boardOut, /SILENT worker-host-2[^\n]*Worker lane alpha/, `expected branch worker SILENT after 75m:\n${boardOut}`);
    assert.doesNotMatch(boardOut, /SILENT reviewer-1/, `non-branch item should stay quiet at 75m:\n${boardOut}`);
  });

  it('keeps hook start, hook prompt, hook pre, hook tool, board, now, and health --quick within a strict latency budget on a large synthetic mail branch', () => {
    git(root, ['init', '-q', '-b', 'main']);
    git(root, ['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--allow-empty', '-m', 'base']);

    git(root, ['checkout', '-q', '--orphan', 'mail']);
    const mailSub = join(root, 'mail', 'inbox');
    mkdirSync(mailSub, {recursive: true});
    for (let i = 0; i < 200; i++) writeFileSync(join(mailSub, `legacy-note-${i}.md`), `Subject: Legacy ${i}\n\nText.\n`);
    for (let i = 0; i < 200; i++) writeFileSync(join(mailSub, `20261201T1000Z-img-${i}.png`), 'png');
    git(root, ['add', 'mail']);
    git(root, ['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '-m', 'large mail tree']);
    git(root, ['checkout', '-q', 'main']);
    rmSync(join(root, 'mail'), {recursive: true, force: true});

    for (let i = 0; i < 60; i++) {
      const d = join(root, 'returns', `PKT-${i}-20261201`);
      mkdirSync(d, {recursive: true});
      writeFileSync(join(d, 'REPORT.md'), `Report ${i}\n`);
    }
    git(root, ['add', 'returns']);
    git(root, ['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '-m', 'tracked returns']);

    const cfg = loadConfig(root);
    runCli(root, ['lane', 'main-lane', '--name', 'Main work', '--match', 'main|widget', '--mine']);
    runCli(root, ['item', 'open', 'Packet PKT-99: Widget pass', '--lane', 'main-lane', '--status', 'running', '--holder', 'PKT-99', '--tags', 'packet,pkt-99', '--next', 'Waiting']);
    backdateItem(root, cfg, 'packet-pkt-99-widget-pass', 8);

    const budgetMs = 4000;
    const checks = [
      ['hook start', ['hook', 'start'], JSON.stringify({source: 'startup'})],
      ['hook prompt', ['hook', 'prompt'], JSON.stringify({prompt: 'how is main work going'})],
      ['hook pre', ['hook', 'pre'], JSON.stringify({tool_name: 'mcp__remote__send_message', tool_input: {message: 'Keep the widget switch.'}})],
      ['hook tool', ['hook', 'tool'], JSON.stringify({tool_name: 'Bash', tool_input: {command: 'git status'}})],
      ['board', ['board', 'main-lane'], ''],
      ['now', ['now'], ''],
      ['health --quick', ['health', '--quick'], ''],
    ];
    for (const [label, args, input] of checks) {
      const t0 = Date.now();
      runCli(root, args, {input});
      const ms = Date.now() - t0;
      assert.ok(ms < budgetMs, `${label} exceeded ${budgetMs}ms budget: took ${ms}ms`);
    }
  });
});

it('an item whose status starts "parked:" with its reason is parked, never silent', async () => {
  const {statusKind, laneGroup} = await import('./core.mjs');
  const w = {status: 'parked: not now, his 19 Dec 12:01'};
  assert.equal(statusKind(w), 'parked');
  assert.equal(laneGroup(w), 'parked');
  assert.equal(laneGroup({status: 'idea (his 16:07)'}), 'idea');
  assert.equal(laneGroup({status: 'running'}), 'flight');
});
