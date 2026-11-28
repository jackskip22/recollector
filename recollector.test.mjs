import {describe, it, beforeEach, afterEach} from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname, join, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';

const RECOLLECTOR = resolve(dirname(fileURLToPath(import.meta.url)), 'recollector.mjs');

function runCmd(root, args, expectFail = false, extraEnv = {}) {
  try {
    const stdout = execFileSync(process.execPath, [RECOLLECTOR, '--root', root, ...args], {
      encoding: 'utf8',
      env: {...process.env, ...extraEnv},
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    if (expectFail) assert.fail(`Expected failure for: recollector ${args.join(' ')}\nstdout: ${stdout}`);
    return {status: 0, stdout, stderr: ''};
  } catch (err) {
    if (!expectFail) {
      assert.fail(`Unexpected failure (code ${err.status}) for: recollector ${args.join(' ')}\nstdout: ${err.stdout}\nstderr: ${err.stderr}`);
    }
    return {status: err.status, stdout: String(err.stdout || ''), stderr: String(err.stderr || '')};
  }
}

describe('recollector standalone CLI', () => {
  let root;

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'recollector-test-'));
  });

  afterEach(() => {
    rmSync(root, {recursive: true, force: true});
  });

  it('initializes records/config.json and idempotently appends Records section to AGENTS.md', () => {
    writeFileSync(join(root, 'AGENTS.md'), '# Project rules\n\nKeep code simple.\n');

    runCmd(root, ['init']);
    const cfg = JSON.parse(readFileSync(join(root, 'records', 'config.json'), 'utf8'));
    assert.deepEqual(cfg.areas, ['general']);
    assert.ok(typeof cfg.timezone === 'string' && cfg.timezone.length > 0);
    assert.equal(cfg.mail, undefined);

    const agents1 = readFileSync(join(root, 'AGENTS.md'), 'utf8');
    assert.ok(agents1.startsWith('# Project rules\n\nKeep code simple.\n'));
    assert.match(agents1, /recollector brief/);
    assert.match(agents1, /recollector now/);
    assert.match(agents1, /recollector word/);

    // Second run is strictly idempotent
    runCmd(root, ['init']);
    const agents2 = readFileSync(join(root, 'AGENTS.md'), 'utf8');
    assert.equal(agents2, agents1);

    // Mail refuses until enabled
    const mailOff = runCmd(root, ['mail', 'list', 'lead'], true);
    assert.match(mailOff.stderr, /not enabled/);

    // Enabling --mail updates config and AGENTS.md without disturbing other text
    runCmd(root, ['init', '--mail']);
    const cfgMail = JSON.parse(readFileSync(join(root, 'records', 'config.json'), 'utf8'));
    assert.equal(cfgMail.mail.enabled, true);
    assert.equal(cfgMail.mail.branch, 'mail');
    const agentsMail = readFileSync(join(root, 'AGENTS.md'), 'utf8');
    assert.ok(agentsMail.startsWith('# Project rules\n\nKeep code simple.\n'));
    assert.match(agentsMail, /recollector mail/);
  });

  it('records verbatim owner words using the clock and refuses invented times', () => {
    runCmd(root, ['init']);
    const res = runCmd(root, ['word', '--tags', 'pricing, billing', 'keep free tier unlimited']);
    const citeMatch = /recorded (\d{4}-\d{2}-\d{2}#w-\d{8}-01)/.exec(res.stdout);
    assert.ok(citeMatch, `expected citation in stdout: ${res.stdout}`);
    const date = citeMatch[1].split('#')[0];
    const wordsFile = readFileSync(join(root, 'records', 'words', `${date}.md`), 'utf8');
    assert.match(wordsFile, /^---\ndate: \d{4}-\d{2}-\d{2}\n---/);
    assert.match(wordsFile, /> keep free tier unlimited/);
    assert.match(wordsFile, /tags: pricing, billing/);

    const res2 = runCmd(root, ['word', 'charge for sync only']);
    assert.match(res2.stdout, /#w-\d{8}-02/);
    const updated = readFileSync(join(root, 'records', 'words', `${date}.md`), 'utf8');
    assert.match(updated, /> keep free tier unlimited/);
    assert.match(updated, /> charge for sync only/);

    for (const bad of [['--time', '2026-11-28 12:00 UTC'], ['--date', '2026-01-01'], ['--updated', '2026-01-01']]) {
      const failRes = runCmd(root, ['word', ...bad, 'nope'], true);
      assert.match(failRes.stderr, /Refused/);
    }
  });

  it('creates, supersedes, and expires decisions while validating citations and dates', () => {
    mkdirSync(join(root, 'records'), {recursive: true});
    writeFileSync(join(root, 'records', 'config.json'), JSON.stringify({areas: ['general', 'architecture'], timezone: 'UTC'}));

    const w1 = runCmd(root, ['word', '--tags', 'api', 'keep one single endpoint']);
    const cite1 = /recorded (\S+)/.exec(w1.stdout)[1];
    const w2 = runCmd(root, ['word', '--tags', 'api', 'split read and write endpoints']);
    const cite2 = /recorded (\S+)/.exec(w2.stdout)[1];

    assert.match(runCmd(root, ['decide', '--area', 'architecture', '--title', 'Bad', '--words', '2026-01-01#w-20260101-99'], true).stderr, /does not exist/);
    assert.match(runCmd(root, ['decide', '--area', 'architecture', '--title', 'Future', '--since', '2099-01-01'], true).stderr, /ahead of the clock/);
    assert.match(runCmd(root, ['decide', '--area', 'nonexistent', '--title', 'Oops'], true).stderr, /--area must be one of/);

    runCmd(root, ['decide', '--area', 'architecture', '--name', 'api-v1', '--title', 'Single API endpoint', '--words', cite1, '--tags', 'api']);
    const v1Path = join(root, 'records', 'decisions', 'architecture', 'api-v1.md');
    assert.match(readFileSync(v1Path, 'utf8'), /status: live/);

    runCmd(root, [
      'decide', '--area', 'architecture', '--name', 'api-v2',
      '--title', 'Separate read and write endpoints', '--words', cite2,
      '--supersedes', 'architecture/api-v1', '--tags', 'api',
    ]);
    const v1After = readFileSync(v1Path, 'utf8');
    assert.match(v1After, /status: superseded/);
    assert.match(v1After, /superseded_by: architecture\/api-v2/);

    runCmd(root, ['decide', '--expire', 'architecture/api-v2', '--reason', 'API retired']);
    const v2After = readFileSync(join(root, 'records', 'decisions', 'architecture', 'api-v2.md'), 'utf8');
    assert.match(v2After, /status: expired/);
    assert.match(v2After, /API retired/);
  });

  it('opens, moves, and closes work items with holder, status, and log checks', () => {
    runCmd(root, ['init']);
    assert.match(runCmd(root, ['item', 'open', '--area', 'general', '--title', 'Deploy cache'], true).stderr, /requires a --holder/);
    assert.match(runCmd(root, ['item', 'open', '--area', 'general', '--title', 'Deploy cache', '--holder', 'lead', '--status', 'bogus'], true).stderr, /--status must be one of/);

    runCmd(root, [
      'item', 'open', '--area', 'general', '--name', 'deploy-cache',
      '--title', 'Deploy edge cache', '--holder', 'alice',
      '--where', 'branch feat/cache', '--next', 'run load test', '--done-when', 'live in prod',
    ]);
    const itemPath = join(root, 'records', 'work', 'deploy-cache.md');
    assert.ok(existsSync(itemPath));
    assert.match(readFileSync(itemPath, 'utf8'), /status: running/);

    runCmd(root, ['item', 'move', 'deploy-cache', '--status', 'waiting-owner', '--next', 'owner approves budget', '--note', 'load test green']);
    let body = readFileSync(itemPath, 'utf8');
    assert.match(body, /status: waiting on the owner/);
    assert.match(body, /load test green/);

    assert.match(runCmd(root, ['item', 'done', 'deploy-cache'], true).stderr, /requires --outcome/);

    runCmd(root, ['item', 'done', 'deploy-cache', '--outcome', 'shipped in v1.4']);
    assert.ok(existsSync(itemPath));
    body = readFileSync(itemPath, 'utf8');
    assert.match(body, /status: done/);
    assert.match(body, /shipped in v1\.4/);
  });

  it('ranks brief matches (title/tag over body, recent over old) and caps at 25 lines', () => {
    mkdirSync(join(root, 'records'), {recursive: true});
    writeFileSync(join(root, 'records', 'config.json'), JSON.stringify({areas: ['product', 'infra'], timezone: 'UTC'}));

    const w = runCmd(root, ['word', '--tags', 'widgets', 'widgets must load in 50 ms']);
    const cite = /recorded (\S+)/.exec(w.stdout)[1];

    runCmd(root, [
      'decide', '--area', 'infra', '--name', 'old-body', '--title', 'Server defaults',
      '--since', '2026-10-01', '--words', cite, '--body', 'General server settings mentioning widgets in passing.',
    ]);
    runCmd(root, [
      'decide', '--area', 'product', '--name', 'older-live-widgets', '--title', 'Widgets layout legacy',
      '--since', '2026-10-05', '--words', cite, '--tags', 'widgets',
    ]);
    runCmd(root, [
      'decide', '--area', 'product', '--name', 'old-title', '--title', 'Widgets layout v1',
      '--since', '2026-10-06', '--words', cite, '--tags', 'widgets',
    ]);
    runCmd(root, [
      'decide', '--area', 'product', '--name', 'new-title', '--title', 'Widgets layout v2',
      '--words', cite, '--tags', 'widgets', '--supersedes', 'product/old-title',
    ]);
    runCmd(root, [
      'decide', '--area', 'product', '--name', 'no-widget-popups', '--kind', 'declined',
      '--title', 'Widgets popups declined', '--tags', 'widgets', '--body', 'Popups distract readers.',
    ]);

    const briefRes = runCmd(root, ['brief', 'widgets']);
    const lines = briefRes.stdout.trim().split('\n');
    assert.ok(lines.length <= 25, `expected <= 25 lines, got ${lines.length}`);
    const newIdx = lines.findIndex(l => l.includes('product/new-title'));
    const olderLiveIdx = lines.findIndex(l => l.includes('product/older-live-widgets'));
    const bodyIdx = lines.findIndex(l => l.includes('infra/old-body'));
    const declIdx = lines.findIndex(l => l.includes('DECLINED') && l.includes('no-widget-popups'));
    assert.ok(newIdx > 0 && olderLiveIdx > 0 && newIdx < olderLiveIdx, `recent match should beat older match:\n${briefRes.stdout}`);
    assert.ok(olderLiveIdx < bodyIdx, `title/tag match should beat body match:\n${briefRes.stdout}`);
    assert.ok(declIdx > 0, `expected declined entry:\n${briefRes.stdout}`);
    assert.ok(!briefRes.stdout.includes('product/old-title'), 'superseded decision should not appear without --all');

    const briefAll = runCmd(root, ['brief', '--all', 'widgets']);
    assert.ok(briefAll.stdout.includes('product/old-title'));

    for (let i = 0; i < 30; i++) {
      runCmd(root, ['item', 'open', '--area', 'infra', '--name', `flood-${i}`, '--title', `Flood item ${i}`, '--holder', 'bot', '--tags', 'flood']);
    }
    const floodBrief = runCmd(root, ['brief', 'flood']);
    assert.equal(floodBrief.stdout.trim().split('\n').length, 25);
  });

  it('prints a one-screen restart view via now, checks faults via check, and renders live views', () => {
    runCmd(root, ['init']);
    const w = runCmd(root, ['word', '--tags', 'launch', 'ship when tests are green']);
    const cite = /recorded (\S+)/.exec(w.stdout)[1];
    runCmd(root, ['decide', '--area', 'general', '--name', 'ship-green', '--title', 'Ship only when green', '--words', cite]);
    runCmd(root, ['decide', '--area', 'general', '--name', 'old-ship', '--title', 'Old release rule', '--words', cite]);
    runCmd(root, ['decide', '--expire', 'general/old-ship']);

    runCmd(root, ['item', 'open', '--area', 'general', '--name', 'w1', '--title', 'Sign release build', '--status', 'waiting-owner', '--holder', 'owner', '--next', 'approve key']);
    runCmd(root, ['item', 'open', '--area', 'general', '--name', 'b1', '--title', 'CI mirror outage', '--status', 'blocked', '--holder', 'ops', '--next', 'switch mirror']);
    runCmd(root, ['item', 'open', '--area', 'general', '--name', 'r1', '--title', 'Refactor search', '--status', 'running', '--holder', 'alice', '--next', 'benchmark']);
    runCmd(root, ['item', 'open', '--area', 'general', '--name', 'd1', '--title', 'Old task', '--status', 'running', '--holder', 'bob']);
    runCmd(root, ['item', 'done', 'd1', '--outcome', 'completed']);

    const nowRes = runCmd(root, ['now']);
    assert.ok(nowRes.stdout.trim().split('\n').length <= 40);
    const iWait = nowRes.stdout.indexOf('WAITING ON THE OWNER');
    const iBlock = nowRes.stdout.indexOf('BLOCKED');
    const iRun = nowRes.stdout.indexOf('RUNNING BY HOLDER');
    const iWords = nowRes.stdout.indexOf('OWNER WORDS');
    assert.ok(iWait > 0 && iWait < iBlock && iBlock < iRun && iRun < iWords);
    assert.ok(nowRes.stdout.includes('ship when tests are green'));

    assert.match(runCmd(root, ['check']).stdout, /0 error\(s\)/);

    runCmd(root, ['render']);
    const decView = readFileSync(join(root, 'docs', 'decisions.md'), 'utf8');
    const workView = readFileSync(join(root, 'docs', 'open-work.md'), 'utf8');
    assert.ok(decView.startsWith('<!-- Generated by recollector render'));
    assert.ok(workView.startsWith('<!-- Generated by recollector render'));
    assert.ok(decView.includes('Ship only when green'));
    assert.ok(!decView.includes('Old release rule'));
    assert.ok(workView.includes('Refactor search'));
    assert.ok(!workView.includes('Old task'));

    runCmd(root, ['render', '--check']);
    writeFileSync(join(root, 'docs', 'decisions.md'), decView + '\nhand edit\n');
    runCmd(root, ['render', '--check'], true);

    writeFileSync(join(root, 'records', 'work', 'broken.md'), '---\nid: broken\ntitle: No holder\narea: general\nstatus: running\n---\nbody\n');
    assert.match(runCmd(root, ['check'], true).stdout, /active work item \(running\) has no holder/);
  });

  it('sends, lists, reads, and archives mail on an orphan branch against a bare repo with no worktree changes', () => {
    const bare = join(root, 'remote.git');
    const agentA = join(root, 'agent-a');
    const agentB = join(root, 'agent-b');
    const git = (cwd, args) => execFileSync('git', args, {cwd, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe']});

    mkdirSync(bare);
    git(bare, ['init', '--bare', '-b', 'main']);

    git(root, ['clone', bare, agentA]);
    git(agentA, ['config', 'user.email', 'a@example.test']);
    git(agentA, ['config', 'user.name', 'agent-a']);
    writeFileSync(join(agentA, 'README.md'), '# Repo\n');
    runCmd(agentA, ['init', '--mail']);
    git(agentA, ['add', '.']);
    git(agentA, ['commit', '-m', 'init']);
    git(agentA, ['push', '-u', 'origin', 'main']);

    git(root, ['clone', bare, agentB]);
    git(agentB, ['config', 'user.email', 'b@example.test']);
    git(agentB, ['config', 'user.name', 'agent-b']);

    // Agent A sends a message to Agent B from a file outside the worktree
    const msgFile = join(root, 'note.md');
    writeFileSync(msgFile, '# Cache benchmark\n\nLooks ready to merge.\n');
    const send1 = runCmd(agentA, ['mail', 'send', 'agent-b', msgFile, 'cache ready', '--from', 'agent-a']);
    const sentMatch = /sent (mail\/agent-b\/\d{8}T\d{6}Z-agent-a-cache-ready\.md)/.exec(send1.stdout);
    assert.ok(sentMatch, `expected mail path in stdout: ${send1.stdout}`);
    const mailPath = sentMatch[1];

    // Working trees on both agents remain completely clean and on main
    assert.equal(git(agentA, ['status', '--porcelain']).trim(), '');
    assert.equal(git(agentB, ['status', '--porcelain']).trim(), '');
    assert.equal(git(agentA, ['branch', '--show-current']).trim(), 'main');

    // Mail branch is an orphan (no shared merge-base with main)
    let unrelated = false;
    try { git(bare, ['merge-base', 'main', 'mail']); } catch { unrelated = true; }
    assert.equal(unrelated, true, 'mail branch must be an orphan branch apart from main');

    // Agent B lists, filters by --since, reads, and marks done
    const list1 = runCmd(agentB, ['mail', 'list', 'agent-b']);
    assert.ok(list1.stdout.includes(mailPath));

    const listFuture = runCmd(agentB, ['mail', 'list', 'agent-b', '--since', '20990101T000000Z']);
    assert.match(listFuture.stdout, /\(no mail\)/);

    const read1 = runCmd(agentB, ['mail', 'read', mailPath]);
    assert.equal(read1.stdout, '# Cache benchmark\n\nLooks ready to merge.\n');

    const done1 = runCmd(agentB, ['mail', 'done', mailPath]);
    const donePath = mailPath.replace('mail/agent-b/', 'mail/agent-b/done/');
    assert.ok(done1.stdout.includes(donePath));

    // After done: default list is empty, --all shows it in done/, read works on done path
    assert.match(runCmd(agentB, ['mail', 'list', 'agent-b']).stdout, /\(no mail\)/);
    assert.ok(runCmd(agentB, ['mail', 'list', 'agent-b', '--all']).stdout.includes(donePath));
    assert.equal(runCmd(agentB, ['mail', 'read', donePath]).stdout, '# Cache benchmark\n\nLooks ready to merge.\n');
    assert.equal(git(agentB, ['status', '--porcelain']).trim(), '');
  });
});
