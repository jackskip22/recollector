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

function git(cwd, args, opts = {}) {
  return execFileSync('git', args, {cwd, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'], ...opts});
}

describe('recollector standalone CLI', () => {
  let root;

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'recollector-test-'));
  });

  afterEach(() => {
    rmSync(root, {recursive: true, force: true});
  });

  it('initializes records/config.json, HANDOFF.md, optional guard workflow, and idempotent AGENTS.md', () => {
    writeFileSync(join(root, 'AGENTS.md'), '# Workspace rules\n\nKeep notes clear.\n');

    runCmd(root, ['init']);
    const cfg = JSON.parse(readFileSync(join(root, 'records', 'config.json'), 'utf8'));
    assert.deepEqual(cfg.areas, ['general']);
    assert.ok(typeof cfg.timezone === 'string' && cfg.timezone.length > 0);
    assert.equal(cfg.mail, undefined);
    assert.ok(existsSync(join(root, 'records', 'intent', 'general')));
    assert.ok(existsSync(join(root, 'records', 'procedures')));

    const handoff1 = readFileSync(join(root, 'HANDOFF.md'), 'utf8');
    assert.match(handoff1, /## Who is who/);
    assert.match(handoff1, /## Where things are/);
    assert.match(handoff1, /## Three things that matter now/);
    assert.match(handoff1, /## How to start/);
    assert.match(handoff1, /after every compaction/i);

    const agents1 = readFileSync(join(root, 'AGENTS.md'), 'utf8');
    assert.ok(agents1.startsWith('# Workspace rules\n\nKeep notes clear.\n'));
    assert.match(agents1, /HANDOFF\.md.*after every compaction/i);
    assert.match(agents1, /recollector brief/);
    assert.match(agents1, /recollector now/);
    assert.match(agents1, /recollector word/);
    assert.match(agents1, /recollector intent/);
    assert.match(agents1, /recollector procedure/);

    // Editing HANDOFF.md is preserved on re-init, and the tool never parses or ranks HANDOFF.md
    writeFileSync(join(root, 'HANDOFF.md'), handoff1 + '\nUnique token: xyzzy-handoff-only\n');

    runCmd(root, ['init']);
    assert.equal(readFileSync(join(root, 'AGENTS.md'), 'utf8'), agents1);
    assert.match(readFileSync(join(root, 'HANDOFF.md'), 'utf8'), /xyzzy-handoff-only/);
    assert.match(runCmd(root, ['brief', 'xyzzy-handoff-only']).stdout, /0 live matches/);

    // Mail refuses until enabled
    assert.match(runCmd(root, ['mail', 'list', 'lead'], true).stderr, /not enabled/);

    // Enabling --mail updates config, writes mail guard workflow, and updates AGENTS.md without disturbing other text
    runCmd(root, ['init', '--mail']);
    const cfgMail = JSON.parse(readFileSync(join(root, 'records', 'config.json'), 'utf8'));
    assert.equal(cfgMail.mail.enabled, true);
    assert.equal(cfgMail.mail.branch, 'mail');
    assert.equal(cfgMail.mail.alarmFraction, 0.25);
    assert.equal(cfgMail.mail.alarmMaxFiles, 20);
    const wfPath = join(root, '.github', 'workflows', 'recollector-mail-guard.yml');
    assert.ok(existsSync(wfPath));
    assert.match(readFileSync(wfPath, 'utf8'), /mail check --write-alerts/);
    const agentsMail = readFileSync(join(root, 'AGENTS.md'), 'utf8');
    assert.ok(agentsMail.startsWith('# Workspace rules\n\nKeep notes clear.\n'));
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
      assert.match(runCmd(root, ['word', ...bad, 'nope'], true).stderr, /Refused/);
    }
  });

  it('creates, supersedes, and expires intent entries while validating citations and dates', () => {
    mkdirSync(join(root, 'records'), {recursive: true});
    writeFileSync(join(root, 'records', 'config.json'), JSON.stringify({areas: ['general', 'policy'], timezone: 'UTC'}));

    const w1 = runCmd(root, ['word', '--tags', 'schedule', 'publish weekly on Fridays']);
    const cite1 = /recorded (\S+)/.exec(w1.stdout)[1];
    const w2 = runCmd(root, ['word', '--tags', 'schedule', 'publish twice weekly on Tuesdays and Fridays']);
    const cite2 = /recorded (\S+)/.exec(w2.stdout)[1];

    assert.match(runCmd(root, ['intent', '--area', 'policy', '--title', 'Bad', '--words', '2026-01-01#w-20260101-99'], true).stderr, /does not exist/);
    assert.match(runCmd(root, ['intent', '--area', 'policy', '--title', 'Future', '--since', '2099-01-01'], true).stderr, /ahead of the clock/);
    assert.match(runCmd(root, ['intent', '--area', 'nonexistent', '--title', 'Oops'], true).stderr, /--area must be one of/);

    runCmd(root, ['intent', '--area', 'policy', '--name', 'cadence-v1', '--title', 'Weekly Friday schedule', '--words', cite1, '--tags', 'schedule']);
    const v1Path = join(root, 'records', 'intent', 'policy', 'cadence-v1.md');
    assert.match(readFileSync(v1Path, 'utf8'), /status: live/);
    assert.match(readFileSync(v1Path, 'utf8'), /kind: intent/);

    runCmd(root, [
      'intent', '--area', 'policy', '--name', 'cadence-v2',
      '--title', 'Twice weekly schedule', '--words', cite2,
      '--supersedes', 'policy/cadence-v1', '--tags', 'schedule',
    ]);
    const v1After = readFileSync(v1Path, 'utf8');
    assert.match(v1After, /status: superseded/);
    assert.match(v1After, /superseded_by: policy\/cadence-v2/);

    runCmd(root, ['intent', '--expire', 'policy/cadence-v2', '--reason', 'Schedule retired']);
    const v2After = readFileSync(join(root, 'records', 'intent', 'policy', 'cadence-v2.md'), 'utf8');
    assert.match(v2After, /status: expired/);
    assert.match(v2After, /Schedule retired/);
  });

  it('opens, moves, and closes work items with holder, status, and log checks', () => {
    runCmd(root, ['init']);
    assert.match(runCmd(root, ['item', 'open', '--area', 'general', '--title', 'Prepare budget'], true).stderr, /requires a --holder/);
    assert.match(runCmd(root, ['item', 'open', '--area', 'general', '--title', 'Prepare budget', '--holder', 'lead', '--status', 'bogus'], true).stderr, /--status must be one of/);

    runCmd(root, [
      'item', 'open', '--area', 'general', '--name', 'prepare-budget',
      '--title', 'Prepare quarterly budget', '--holder', 'alice',
      '--where', 'sheet Q4', '--next', 'collect vendor quotes', '--done-when', 'owner signs off',
    ]);
    const itemPath = join(root, 'records', 'work', 'prepare-budget.md');
    assert.ok(existsSync(itemPath));
    assert.match(readFileSync(itemPath, 'utf8'), /status: running/);

    runCmd(root, ['item', 'move', 'prepare-budget', '--status', 'waiting-owner', '--next', 'owner approves budget', '--note', 'quotes collected']);
    let body = readFileSync(itemPath, 'utf8');
    assert.match(body, /status: waiting on the owner/);
    assert.match(body, /quotes collected/);

    assert.match(runCmd(root, ['item', 'done', 'prepare-budget'], true).stderr, /requires --outcome/);

    runCmd(root, ['item', 'done', 'prepare-budget', '--outcome', 'approved and filed']);
    assert.ok(existsSync(itemPath));
    body = readFileSync(itemPath, 'utf8');
    assert.match(body, /status: done/);
    assert.match(body, /approved and filed/);
  });

  it('ranks brief matches (title/tag over body, recent over old), searches configured append-only logs, and caps at 25 lines', () => {
    mkdirSync(join(root, 'records'), {recursive: true});
    mkdirSync(join(root, 'docs'), {recursive: true});
    writeFileSync(join(root, 'docs', 'decisions-log.tsv'), 'vendor-alpha\t2026-11-28\tapproved\tWidgets supplier selected\n');
    writeFileSync(join(root, 'records', 'config.json'), JSON.stringify({
      areas: ['product', 'ops'],
      timezone: 'UTC',
      logs: [{path: 'docs/decisions-log.tsv', format: 'tsv', label: 'LOG vendor', tag: 'vendor'}],
    }));

    const w = runCmd(root, ['word', '--tags', 'widgets', 'widgets must stay lightweight']);
    const cite = /recorded (\S+)/.exec(w.stdout)[1];

    runCmd(root, [
      'intent', '--area', 'ops', '--name', 'old-body', '--title', 'General defaults',
      '--since', '2026-10-01', '--words', cite, '--body', 'General notes mentioning widgets in passing.',
    ]);
    runCmd(root, [
      'intent', '--area', 'product', '--name', 'older-live-widgets', '--title', 'Widgets layout legacy',
      '--since', '2026-10-05', '--words', cite, '--tags', 'widgets',
    ]);
    runCmd(root, [
      'intent', '--area', 'product', '--name', 'old-title', '--title', 'Widgets layout v1',
      '--since', '2026-10-06', '--words', cite, '--tags', 'widgets',
    ]);
    runCmd(root, [
      'intent', '--area', 'product', '--name', 'new-title', '--title', 'Widgets layout v2',
      '--words', cite, '--tags', 'widgets', '--supersedes', 'product/old-title',
    ]);
    runCmd(root, [
      'intent', '--area', 'product', '--name', 'no-widget-popups', '--kind', 'declined',
      '--title', 'Widgets popups declined', '--tags', 'widgets', '--body', 'Popups distract readers.',
    ]);

    const briefRes = runCmd(root, ['brief', 'widgets']);
    const lines = briefRes.stdout.trim().split('\n');
    assert.ok(lines.length <= 25, `expected <= 25 lines, got ${lines.length}`);
    const newIdx = lines.findIndex(l => l.includes('product/new-title'));
    const olderLiveIdx = lines.findIndex(l => l.includes('product/older-live-widgets'));
    const bodyIdx = lines.findIndex(l => l.includes('ops/old-body'));
    const declIdx = lines.findIndex(l => l.includes('DECLINED') && l.includes('no-widget-popups'));
    assert.ok(newIdx > 0 && olderLiveIdx > 0 && newIdx < olderLiveIdx, `recent match should beat older:\n${briefRes.stdout}`);
    assert.ok(olderLiveIdx < bodyIdx, `title/tag match should beat body:\n${briefRes.stdout}`);
    assert.ok(declIdx > 0, `expected declined entry:\n${briefRes.stdout}`);
    assert.ok(briefRes.stdout.includes('[LOG vendor] vendor-alpha'), `expected configured log entry:\n${briefRes.stdout}`);
    assert.ok(!briefRes.stdout.includes('product/old-title'), 'superseded intent should not appear without --all');

    const briefAll = runCmd(root, ['brief', '--all', 'widgets']);
    assert.ok(briefAll.stdout.includes('product/old-title'));

    for (let i = 0; i < 30; i++) {
      runCmd(root, ['item', 'open', '--area', 'ops', '--name', `flood-${i}`, '--title', `Flood item ${i}`, '--holder', 'bot', '--tags', 'flood']);
    }
    assert.equal(runCmd(root, ['brief', 'flood']).stdout.trim().split('\n').length, 25);
  });

  it('prints a one-screen restart view via now, checks faults via check, and renders intent, open-work, and procedures', () => {
    runCmd(root, ['init']);
    const w = runCmd(root, ['word', '--tags', 'launch', 'publish only after final review']);
    const cite = /recorded (\S+)/.exec(w.stdout)[1];
    runCmd(root, ['intent', '--area', 'general', '--name', 'review-first', '--title', 'Publish only after review', '--words', cite]);
    runCmd(root, ['intent', '--area', 'general', '--name', 'old-rule', '--title', 'Old schedule rule', '--words', cite]);
    runCmd(root, ['intent', '--expire', 'general/old-rule']);
    runCmd(root, ['procedure', '--name', 'send-newsletter', '--title', 'Send newsletter', '--when', 'sending the weekly issue', '--body', '1. Proofread.\n2. Publish.']);

    runCmd(root, ['item', 'open', '--area', 'general', '--name', 'w1', '--title', 'Approve announcement', '--status', 'waiting-owner', '--holder', 'owner', '--next', 'approve draft']);
    runCmd(root, ['item', 'open', '--area', 'general', '--name', 'b1', '--title', 'Calendar sync outage', '--status', 'blocked', '--holder', 'ops', '--next', 'switch feed']);
    runCmd(root, ['item', 'open', '--area', 'general', '--name', 'r1', '--title', 'Draft Q4 roadmap', '--status', 'running', '--holder', 'alice', '--next', 'gather notes']);
    runCmd(root, ['item', 'open', '--area', 'general', '--name', 'd1', '--title', 'Old task', '--status', 'running', '--holder', 'bob']);
    runCmd(root, ['item', 'done', 'd1', '--outcome', 'completed']);

    const nowRes = runCmd(root, ['now']);
    assert.ok(nowRes.stdout.trim().split('\n').length <= 40);
    const iWait = nowRes.stdout.indexOf('WAITING ON THE OWNER');
    const iBlock = nowRes.stdout.indexOf('BLOCKED');
    const iRun = nowRes.stdout.indexOf('RUNNING BY HOLDER');
    const iWords = nowRes.stdout.indexOf('OWNER WORDS');
    assert.ok(iWait > 0 && iWait < iBlock && iBlock < iRun && iRun < iWords);
    assert.ok(nowRes.stdout.includes('publish only after final review'));

    assert.match(runCmd(root, ['check']).stdout, /0 error\(s\)/);

    runCmd(root, ['render']);
    const intentView = readFileSync(join(root, 'docs', 'intent.md'), 'utf8');
    const workView = readFileSync(join(root, 'docs', 'open-work.md'), 'utf8');
    const procView = readFileSync(join(root, 'docs', 'procedures.md'), 'utf8');
    assert.ok(intentView.startsWith('<!-- Generated by recollector render'));
    assert.ok(workView.startsWith('<!-- Generated by recollector render'));
    assert.ok(procView.startsWith('<!-- Generated by recollector render'));
    assert.ok(intentView.includes('Publish only after review'));
    assert.ok(!intentView.includes('Old schedule rule'));
    assert.ok(workView.includes('Draft Q4 roadmap'));
    assert.ok(!workView.includes('Old task'));
    assert.ok(procView.includes('Send newsletter') && procView.includes('sending the weekly issue'));

    runCmd(root, ['render', '--check']);
    writeFileSync(join(root, 'docs', 'intent.md'), intentView + '\nhand edit\n');
    runCmd(root, ['render', '--check'], true);

    writeFileSync(join(root, 'records', 'work', 'broken.md'), '---\nid: broken\ntitle: No holder\narea: general\nstatus: running\n---\nbody\n');
    assert.match(runCmd(root, ['check'], true).stdout, /active work item \(running\) has no holder/);
  });

  it('manages procedures, ranks them first on action queries, checks missing files, and shows principles first in now', () => {
    runCmd(root, ['init']);
    mkdirSync(join(root, 'scripts'), {recursive: true});
    writeFileSync(join(root, 'scripts', 'publish.sh'), '#!/bin/sh\necho ok\n');

    const w = runCmd(root, ['word', '--tags', 'release', 'always run the publish script before shipping']);
    const cite = /recorded (\S+)/.exec(w.stdout)[1];

    runCmd(root, [
      'intent', '--area', 'general', '--kind', 'principle', '--name', 'minimal-core',
      '--title', 'Keep the system minimal and plain', '--words', cite, '--tags', 'core',
    ]);
    runCmd(root, [
      'intent', '--area', 'general', '--name', 'publish-policy',
      '--title', 'Publish package only from main', '--words', cite, '--tags', 'publish, package, release',
    ]);
    runCmd(root, [
      'item', 'open', '--area', 'general', '--name', 'publish-v1',
      '--title', 'Publish package v1', '--holder', 'lead', '--tags', 'publish, package, release',
      '--next', 'run publish script', '--done-when', 'live',
    ]);
    runCmd(root, [
      'procedure', '--name', 'publish-package',
      '--title', 'Publish a package',
      '--when', 'publishing a package, cutting a release, shipping a new version',
      '--words', cite, '--tags', 'publish, package, release',
      '--body', '1. Run `bash scripts/publish.sh`.\n2. Run `node scripts/missing-helper.mjs`.',
    ]);

    assert.match(runCmd(root, ['procedure', '--title', 'Bad', '--when', 'testing', '--updated', '2026-01-01'], true).stderr, /Refused/);
    assert.match(runCmd(root, ['procedure', '--title', 'Bad', '--when', 'testing', '--words', '2026-01-01#w-20260101-99'], true).stderr, /does not exist/);

    // Action query ranks PROCEDURE first, then INTENT, then WORK
    const actionBrief = runCmd(root, ['brief', 'publish', 'package']);
    const aLines = actionBrief.stdout.trim().split('\n');
    const iProc = aLines.findIndex(l => l.startsWith('[PROCEDURE]') && l.includes('publish-package'));
    const iIntent = aLines.findIndex(l => l.startsWith('[INTENT live]') && l.includes('publish-policy'));
    const iWork = aLines.findIndex(l => l.startsWith('[WORK running]') && l.includes('publish-v1'));
    assert.equal(iProc, 1, `expected PROCEDURE #1 on action query:\n${actionBrief.stdout}`);
    assert.ok(iIntent > iProc && iWork > iIntent, `expected procedure -> intent -> work order:\n${actionBrief.stdout}`);

    const howBrief = runCmd(root, ['brief', 'how', 'to', 'publish', 'a', 'package']);
    assert.ok(howBrief.stdout.trim().split('\n')[1].startsWith('[PROCEDURE]'));

    // now shows PRINCIPLES first, before WAITING ON THE OWNER
    const nowRes = runCmd(root, ['now']);
    assert.ok(nowRes.stdout.trim().split('\n').length <= 40);
    const iPrin = nowRes.stdout.indexOf('PRINCIPLES (1):');
    const iWait = nowRes.stdout.indexOf('WAITING ON THE OWNER');
    assert.ok(iPrin > 0 && iPrin < iWait, `expected PRINCIPLES before WAITING ON THE OWNER:\n${nowRes.stdout}`);
    assert.ok(nowRes.stdout.includes('Keep the system minimal'));

    // check flags missing file/tool in procedure (and not the existing scripts/publish.sh)
    const chkWarn = runCmd(root, ['check']);
    assert.match(chkWarn.stdout, /procedure publish-package names missing file\/tool: scripts\/missing-helper\.mjs/);
    assert.ok(!chkWarn.stdout.includes('scripts/publish.sh'));
    runCmd(root, ['check', '--strict'], true);

    // Fix the mistake by updating the procedure itself -> strict check passes
    runCmd(root, ['procedure', 'update', 'publish-package', '--body', '1. Run `bash scripts/publish.sh`.']);
    assert.match(runCmd(root, ['check', '--strict']).stdout, /0 error\(s\), 0 warning\(s\)/);
  });

  it('reads plain-file records and mail written directly without the CLI (connector-only agents)', () => {
    const bare = join(root, 'plain-remote.git');
    const workspace = join(root, 'workspace');
    mkdirSync(bare);
    git(bare, ['init', '--bare', '-b', 'main']);
    git(root, ['clone', bare, workspace]);
    git(workspace, ['config', 'user.email', 'agent@example.test']);
    git(workspace, ['config', 'user.name', 'connector-agent']);

    // Write config + all four record types as plain files with NO CLI calls
    mkdirSync(join(workspace, 'records', 'words'), {recursive: true});
    mkdirSync(join(workspace, 'records', 'intent', 'general'), {recursive: true});
    mkdirSync(join(workspace, 'records', 'work'), {recursive: true});
    mkdirSync(join(workspace, 'records', 'procedures'), {recursive: true});
    writeFileSync(join(workspace, 'records', 'config.json'), JSON.stringify({
      areas: ['general'],
      timezone: 'UTC',
      mail: {enabled: true, branch: 'mail', remote: 'origin', folder: 'mail'},
    }, null, 2));
    writeFileSync(join(workspace, 'records', 'words', '2026-11-28.md'), [
      '---',
      'date: 2026-11-28',
      '---',
      '',
      '## w-20261128-01',
      'time: 2026-11-28 08:00 UTC',
      'tags: editorial',
      '',
      '> keep every weekly brief under one page',
      '',
    ].join('\n'));
    writeFileSync(join(workspace, 'records', 'intent', 'general', 'one-page-brief.md'), [
      '---',
      'title: Weekly brief stays under one page',
      'words: 2026-11-28#w-20261128-01',
      'tags: editorial, brief',
      '---',
      '',
      '- **Weekly brief stays under one page**: "keep every weekly brief under one page".',
      '',
    ].join('\n'));
    writeFileSync(join(workspace, 'records', 'work', 'draft-friday-brief.md'), [
      '---',
      'title: Draft Friday editorial brief',
      'holder: editor-bot',
      'next: gather highlights',
      'done_when: owner approves draft',
      'tags: editorial',
      '---',
      '',
      '## Log',
      '',
      '- 2026-11-28: Opened directly via connector.',
      '',
    ].join('\n'));
    writeFileSync(join(workspace, 'records', 'procedures', 'compile-weekly-brief.md'), [
      '---',
      'title: Compile the weekly brief',
      'when: compiling or editing the weekly brief',
      'words: 2026-11-28#w-20261128-01',
      'tags: editorial, brief',
      '---',
      '',
      '1. Gather top three updates.',
      '2. Trim to under one page.',
      '',
    ].join('\n'));
    git(workspace, ['add', '.']);
    git(workspace, ['commit', '-m', 'plain records without cli']);
    git(workspace, ['push', '-u', 'origin', 'main']);

    // Commit a plain mail file onto the orphan mail branch with plain Git commands (NO recollector mail send)
    const mailClone = join(root, 'mail-writer');
    git(root, ['clone', bare, mailClone]);
    git(mailClone, ['config', 'user.email', 'connector@example.test']);
    git(mailClone, ['config', 'user.name', 'connector']);
    git(mailClone, ['checkout', '--orphan', 'mail']);
    git(mailClone, ['rm', '-rf', '.']);
    mkdirSync(join(mailClone, 'mail', 'editor-bot'), {recursive: true});
    const plainMailPath = 'mail/editor-bot/20261128T050000Z-connector-friday-notes.md';
    writeFileSync(join(mailClone, plainMailPath), '# Friday notes\n\nThree highlights ready.\n');
    git(mailClone, ['add', plainMailPath]);
    git(mailClone, ['commit', '-m', 'plain mail from connector']);
    git(mailClone, ['push', 'origin', 'mail']);

    // CLI reads, checks, renders, and acts on all plain-file records and mail seamlessly
    assert.match(runCmd(workspace, ['check']).stdout, /0 error\(s\)/);
    const briefAction = runCmd(workspace, ['brief', 'compile', 'weekly', 'brief']).stdout;
    assert.match(briefAction.trim().split('\n')[1], /\[PROCEDURE\].*compile-weekly-brief/);
    const briefTopic = runCmd(workspace, ['brief', 'weekly', 'brief']).stdout;
    assert.match(briefTopic, /\[INTENT live\].*one-page-brief/);
    assert.match(briefTopic, /\[WORDS\].*2026-11-28#w-20261128-01/);
    assert.match(runCmd(workspace, ['now']).stdout, /editor-bot.*Draft Friday editorial brief/);
    runCmd(workspace, ['render']);
    assert.match(readFileSync(join(workspace, 'docs', 'intent.md'), 'utf8'), /Weekly brief stays under one page/);
    assert.match(readFileSync(join(workspace, 'docs', 'open-work.md'), 'utf8'), /Draft Friday editorial brief/);
    assert.match(readFileSync(join(workspace, 'docs', 'procedures.md'), 'utf8'), /Compile the weekly brief/);

    assert.ok(runCmd(workspace, ['mail', 'list', 'editor-bot']).stdout.includes(plainMailPath));
    assert.equal(runCmd(workspace, ['mail', 'read', plainMailPath]).stdout, '# Friday notes\n\nThree highlights ready.\n');
    runCmd(workspace, ['mail', 'done', plainMailPath]);
    assert.match(runCmd(workspace, ['mail', 'list', 'editor-bot']).stdout, /\(no mail\)/);
    assert.ok(runCmd(workspace, ['mail', 'list', 'editor-bot', '--all']).stdout.includes('mail/editor-bot/done/'));
  });

  it('supports mail send/list/read/done, logged cleanups, unrecorded wipe alarm, ALERT.md, and restore', () => {
    const bare = join(root, 'remote.git');
    const agentA = join(root, 'agent-a');
    const agentB = join(root, 'agent-b');

    mkdirSync(bare);
    git(bare, ['init', '--bare', '-b', 'main']);

    git(root, ['clone', bare, agentA]);
    git(agentA, ['config', 'user.email', 'a@example.test']);
    git(agentA, ['config', 'user.name', 'agent-a']);
    writeFileSync(join(agentA, 'README.md'), '# Workspace\n');
    runCmd(agentA, ['init', '--mail']);
    git(agentA, ['add', '.']);
    git(agentA, ['commit', '-m', 'init']);
    git(agentA, ['push', '-u', 'origin', 'main']);

    git(root, ['clone', bare, agentB]);
    git(agentB, ['config', 'user.email', 'b@example.test']);
    git(agentB, ['config', 'user.name', 'agent-b']);

    // Send 8 messages across two inboxes using CLI plumbing (zero worktree changes)
    const msgFile = join(root, 'note.md');
    const sentPaths = [];
    for (let i = 1; i <= 8; i++) {
      writeFileSync(msgFile, `# Note ${i}\n\nBody of message ${i}.\n`);
      const recipient = i <= 6 ? 'agent-b' : 'agent-c';
      const res = runCmd(agentA, ['mail', 'send', recipient, msgFile, `topic-${i}`, '--from', 'agent-a']);
      const m = /sent (mail\/[^\s]+)/.exec(res.stdout);
      assert.ok(m, `expected mail path: ${res.stdout}`);
      sentPaths.push(m[1]);
    }

    assert.equal(git(agentA, ['status', '--porcelain']).trim(), '');
    assert.equal(git(agentB, ['status', '--porcelain']).trim(), '');
    assert.equal(git(agentA, ['branch', '--show-current']).trim(), 'main');

    // Mail branch is an orphan apart from main
    let unrelated = false;
    try { git(bare, ['merge-base', 'main', 'mail']); } catch { unrelated = true; }
    assert.equal(unrelated, true, 'mail branch must be an orphan branch');

    // List, --since, read, and done
    assert.ok(runCmd(agentB, ['mail', 'list', 'agent-b']).stdout.includes(sentPaths[0]));
    assert.match(runCmd(agentB, ['mail', 'list', 'agent-b', '--since', '20990101T000000Z']).stdout, /\(no mail\)/);
    assert.equal(runCmd(agentB, ['mail', 'read', sentPaths[0]]).stdout, '# Note 1\n\nBody of message 1.\n');

    // Move 2 messages to done/ (renames must NEVER trigger wipe alarm)
    runCmd(agentB, ['mail', 'done', sentPaths[0]]);
    runCmd(agentB, ['mail', 'done', sentPaths[1]]);
    assert.match(runCmd(agentB, ['mail', 'check']).stdout, /0 alerts/);

    // 1. Intentional cleanup removes done messages and logs mail/CLEANUPS.md -> 0 alerts
    const cleanRes = runCmd(agentB, ['mail', 'clean', '--done', '--who', 'agent-b', '--why', 'weekly tidy']);
    assert.match(cleanRes.stdout, /cleaned 2 mail file\(s\) and logged to mail\/CLEANUPS\.md/);
    assert.match(runCmd(agentB, ['mail', 'read', 'mail/CLEANUPS.md']).stdout, /who: agent-b \| removed: 2 \| .*why: weekly tidy/);
    assert.match(runCmd(agentB, ['mail', 'check']).stdout, /0 alerts/);

    // Now 6 mail files remain (threshold = min(20, floor(6 * 0.25)) = 1; deleting 1 does NOT alert, deleting 4 DOES alert)
    const rogue = join(root, 'rogue');
    git(root, ['clone', '-b', 'mail', bare, rogue]);
    git(rogue, ['config', 'user.email', 'rogue@example.test']);
    git(rogue, ['config', 'user.name', 'rogue-bot']);

    // 2. Small unrecorded deletion under/at threshold (1 of 6) -> NO alert
    git(rogue, ['rm', sentPaths[2]]);
    git(rogue, ['commit', '-m', 'remove one stale note']);
    git(rogue, ['push', 'origin', 'mail']);
    assert.match(runCmd(agentB, ['mail', 'check']).stdout, /0 alerts/);

    // 3. Large unrecorded wipe (3 of 5 remaining = 60% > 25%, no CLEANUPS.md line) -> ALERT (exit code 2)
    const wipedPaths = [sentPaths[3], sentPaths[4], sentPaths[5]];
    git(rogue, ['rm', ...wipedPaths]);
    git(rogue, ['commit', '-m', 'accidental wipe']);
    const wipeSha = git(rogue, ['rev-parse', 'HEAD']).trim();
    git(rogue, ['push', 'origin', 'mail']);

    const checkFail = runCmd(agentB, ['mail', 'check'], true);
    assert.equal(checkFail.status, 2, `expected exit code 2 on wipe alert, got ${checkFail.status}`);
    assert.match(checkFail.stdout, new RegExp(`ALERT: unrecorded mail wipe in ${wipeSha.slice(0, 10)}`));
    assert.match(checkFail.stdout, /rogue-bot/);
    assert.match(checkFail.stdout, new RegExp(`recollector mail restore ${wipeSha}`));

    // Alert is also printed FIRST by mail list and by recollector now
    const listAlert = runCmd(agentB, ['mail', 'list', 'agent-b']);
    assert.ok(listAlert.stdout.startsWith('ALERT: unrecorded mail wipe'), `expected ALERT first in mail list:\n${listAlert.stdout}`);
    const nowAlert = runCmd(agentB, ['now']);
    assert.ok(nowAlert.stdout.startsWith('ALERT: unrecorded mail wipe'), `expected ALERT first in now:\n${nowAlert.stdout}`);

    // --write-alerts writes ALERT.md into every inbox and exits 2
    const writeAlertFail = runCmd(agentB, ['mail', 'check', '--write-alerts'], true);
    assert.equal(writeAlertFail.status, 2);
    assert.match(writeAlertFail.stdout, /wrote ALERT\.md to 2 inbox\(es\): agent-b, agent-c/);
    assert.match(runCmd(agentB, ['mail', 'read', 'mail/agent-b/ALERT.md']).stdout, new RegExp(`recollector mail restore ${wipeSha}`));
    assert.match(runCmd(agentB, ['mail', 'read', 'mail/agent-c/ALERT.md']).stdout, new RegExp(`recollector mail restore ${wipeSha}`));

    // 4. Restore brings back the exact deleted files, clears ALERT.md, logs CLEANUPS.md, and clears the alarm
    const restoreRes = runCmd(agentB, ['mail', 'restore', wipeSha, '--who', 'agent-b']);
    assert.match(restoreRes.stdout, new RegExp(`restored 3 file\\(s\\) from ${wipeSha.slice(0, 10)}`));
    assert.equal(runCmd(agentB, ['mail', 'read', sentPaths[3]]).stdout, '# Note 4\n\nBody of message 4.\n');
    assert.equal(runCmd(agentB, ['mail', 'read', sentPaths[4]]).stdout, '# Note 5\n\nBody of message 5.\n');
    assert.equal(runCmd(agentB, ['mail', 'read', sentPaths[5]]).stdout, '# Note 6\n\nBody of message 6.\n');
    runCmd(agentB, ['mail', 'read', 'mail/agent-b/ALERT.md'], true);
    assert.match(runCmd(agentB, ['mail', 'read', 'mail/CLEANUPS.md']).stdout, new RegExp(`restored: ${wipeSha}`));
    assert.match(runCmd(agentB, ['mail', 'check']).stdout, /0 alerts/);
    assert.ok(!runCmd(agentB, ['now']).stdout.startsWith('ALERT:'));
    assert.equal(git(agentB, ['status', '--porcelain']).trim(), '');
  });
});
