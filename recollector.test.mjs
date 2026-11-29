import {describe, it, beforeEach, afterEach} from 'node:test';
import assert from 'node:assert/strict';
import {execFile, execFileSync, spawnSync} from 'node:child_process';
import {existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname, join, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {promisify} from 'node:util';
import {parseFrontMatter, parseTimestamp} from './recollector.mjs';

const RECOLLECTOR = resolve(dirname(fileURLToPath(import.meta.url)), 'recollector.mjs');

function runCmd(root, args, expectFail = false, extraEnv = {}, input = '') {
  const result = spawnSync(process.execPath, [RECOLLECTOR, '--root', root, ...args], {
    encoding: 'utf8', env: {...process.env, ...extraEnv}, input,
  });
  if (result.error) throw result.error;
  assert.equal(result.status !== 0, expectFail, `${args.join(' ')}\n${result.stdout}${result.stderr}`);
  return result;
}

const runAsync = promisify(execFile);
const agent = (root, args) => runAsync(process.execPath, [RECOLLECTOR, '--root', root, ...args]);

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

  it('initializes a handoff and agent guide, with config and mail only on request', () => {
    writeFileSync(join(root, 'AGENTS.md'), '# Workspace rules\n\nKeep notes clear.\n');

    runCmd(root, ['init']);
    assert.ok(!existsSync(join(root, 'records', 'config.json')));
    assert.ok(!existsSync(join(root, '.github', 'workflows', 'recollector-mail-guard.yml')));
    runCmd(root, ['init', '--config']);
    const cfg = JSON.parse(readFileSync(join(root, 'records', 'config.json'), 'utf8'));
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
    assert.match(agents1, /after every compaction, run `recollector now` and read it whole/i);
    assert.equal(readFileSync(join(root, 'CLAUDE.md'), 'utf8'), '@AGENTS.md\n', 'init writes a CLAUDE.md that imports AGENTS.md');
    assert.match(agents1, /recollector brief <the task>/);
    assert.match(agents1, /recollector ask <your question>/);
    for (const cmd of ['`word`', '`intent`', '`item`', '`procedure update`']) assert.ok(agents1.includes(cmd), `agent guide names ${cmd}`);
    assert.match(agents1, /never a new check that refuses/);
    assert.match(agents1, /Only the owner's recorded words approve anything/);
    assert.match(agents1, /LOOSE ENDS/);

    // Editing HANDOFF.md is preserved on re-init, and the tool never parses or ranks HANDOFF.md
    writeFileSync(join(root, 'HANDOFF.md'), handoff1 + '\nUnique token: xyzzy-handoff-only\n');

    runCmd(root, ['init']);
    assert.equal(readFileSync(join(root, 'AGENTS.md'), 'utf8'), agents1);
    assert.match(readFileSync(join(root, 'HANDOFF.md'), 'utf8'), /xyzzy-handoff-only/);
    assert.match(runCmd(root, ['brief', 'xyzzy-handoff-only']).stdout, /0 live matches/);

    // Mail refuses until enabled
    assert.match(runCmd(root, ['mail', 'list', 'lead'], true).stderr, /Enable mail/);

    // Enabling --mail updates config, writes mail guard workflow, and updates AGENTS.md without disturbing other text
    runCmd(root, ['init', '--mail']);
    const cfgMail = JSON.parse(readFileSync(join(root, 'records', 'config.json'), 'utf8'));
    assert.equal(cfgMail.mail.enabled, true);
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

  it('keeps abridged quotes and flag text verbatim and warns about an identical quote', () => {
    assert.match(runCmd(root, ['word', '--help']).stdout, /use \.\.\. where you cut/);
    const quoted = ['word', '--context', 'editorial guide', 'keep', '--verbose', 'out', '... end with --quiet'];
    const first = runCmd(root, quoted).stdout.match(/recorded (\S+)/)[1];
    assert.match(runCmd(root, quoted).stderr, /quote already recorded/);
    runCmd(root, ['word', '--', '--date is an example']);
    const [day] = first.split('#');
    const words = readFileSync(join(root, 'records', 'words', `${day}.md`), 'utf8');
    assert.equal(words.match(/> keep --verbose out \.\.\. end with --quiet/g).length, 2);
    assert.match(words, /> --date is an example/);
    assert.match(runCmd(root, ['check']).stdout, /duplicate quote/);
  });

  it('creates, supersedes, and expires intent entries while validating citations and dates', () => {
    mkdirSync(join(root, 'records'), {recursive: true});
    writeFileSync(join(root, 'records', 'config.json'), JSON.stringify({areas: ['general', 'policy'], timezone: 'UTC'}));

    const w1 = runCmd(root, ['word', '--tags', 'schedule', 'publish weekly on Fridays']);
    const cite1 = /recorded (\S+)/.exec(w1.stdout)[1];
    const w2 = runCmd(root, ['word', '--tags', 'schedule', 'publish twice weekly on Tuesdays and Fridays']);
    const cite2 = /recorded (\S+)/.exec(w2.stdout)[1];

    assert.match(runCmd(root, ['intent', '--area', 'policy', '--title', 'New rule', '--words', '2026-01-01#w-20260101-99', '--supersedes', 'policy/missing']).stderr, /cited words entry does not exist[\s\S]*supersedes target does not exist/);
    assert.match(runCmd(root, ['check', '--strict']).stdout, /broken words citation[\s\S]*broken supersedes/);
    assert.match(runCmd(root, ['intent', '--area', 'policy', '--title', 'Future', '--since', '2099-01-01'], true).stderr, /ahead of the clock/);
    runCmd(root, ['intent', '--area', 'Editorial Policy', '--title', 'Leave space between headings']);
    assert.match(readFileSync(join(root, 'records', 'intent', 'editorial-policy', 'leave-space-between-headings.md'), 'utf8'), /area: Editorial Policy/);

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
    runCmd(root, ['item', 'open', 'Prepare budget']);
    assert.match(readFileSync(join(root, 'records', 'work', 'prepare-budget.md'), 'utf8'), /status: open/);
    runCmd(root, ['item', 'update', 'prepare-budget', '--status', 'In copyedit']);
    assert.match(runCmd(root, ['now']).stdout, /In copyedit .*Prepare budget/);
    runCmd(root, ['item', 'decline', 'prepare-budget']);
    assert.match(readFileSync(join(root, 'records', 'work', 'prepare-budget.md'), 'utf8'), /status: declined/);

    runCmd(root, [
      'item', 'open', '--area', 'general', '--name', 'prepare-quarterly-budget', '--status', 'running',
      '--title', 'Prepare quarterly budget', '--holder', 'alice',
      '--where', 'sheet Q4', '--next', 'collect vendor quotes', '--done-when', 'owner signs off',
    ]);
    const itemPath = join(root, 'records', 'work', 'prepare-quarterly-budget.md');
    assert.ok(existsSync(itemPath));
    assert.match(readFileSync(itemPath, 'utf8'), /status: running/);

    runCmd(root, ['item', 'move', 'prepare-quarterly-budget', '--status', 'waiting-owner', '--next', 'owner approves budget', '--note', 'quotes collected']);
    let body = readFileSync(itemPath, 'utf8');
    assert.match(body, /status: waiting on the owner/);
    assert.match(body, /quotes collected/);

    runCmd(root, ['item', 'done', 'prepare-quarterly-budget']);
    runCmd(root, ['item', 'done', 'prepare-quarterly-budget', '--outcome', 'approved and filed']);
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

  it('lists loose ends in now: untouched running work, unmerged branches and uncited words', () => {
    runCmd(root, ['init', '--config']);
    git(root, ['init', '-q', '-b', 'main']);
    git(root, ['-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-q', '--allow-empty', '-m', 'base']);
    git(root, ['branch', 'side']);
    git(root, ['checkout', '-q', 'side']);
    git(root, ['-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-q', '--allow-empty', '-m', 'side work']);
    git(root, ['checkout', '-q', 'main']);
    const cfgPath = join(root, 'records', 'config.json');
    const cfg = JSON.parse(readFileSync(cfgPath, 'utf8'));
    writeFileSync(cfgPath, JSON.stringify({...cfg, mainBranches: ['main'], looseAfterHours: 12}, null, 2));
    const cited = /recorded (\S+)/.exec(runCmd(root, ['word', 'ship the small page']).stdout)[1];
    runCmd(root, ['word', 'an idea nobody wrote down']);
    runCmd(root, ['item', 'open', '--name', 'page', '--title', 'Small page', '--status', 'running', '--holder', 'ann', '--branch', 'side', '--note', `from ${cited}`]);
    runCmd(root, ['item', 'open', '--name', 'old', '--title', 'Old lane', '--status', 'running', '--holder', 'bo']);
    const oldPath = join(root, 'records', 'work', 'old.md');
    writeFileSync(oldPath, readFileSync(oldPath, 'utf8').replace(/^updated: .*$/m, 'updated: 2020-01-01 09:00 UTC'));
    const out = runCmd(root, ['now']).stdout;
    assert.match(out, /LOOSE ENDS/);
    assert.match(out, /unmerged: side \(page, running\)/);
    assert.match(out, /untouched \d+h: old \[bo\]/);
    assert.match(out, /uncited word .*an idea nobody wrote down/);
    assert.doesNotMatch(out, /uncited word .*ship the small page/);
    git(root, ['merge', '-q', '--ff-only', 'side']);
    assert.doesNotMatch(runCmd(root, ['now']).stdout, /unmerged: side/);
    runCmd(root, ['item', 'update', 'page', '--branch', 'not-here']);
    assert.match(runCmd(root, ['now']).stdout, /not checked: 1 named branch not fetched here/);
  });

  it('ask prints his past words on a topic before anyone asks him again', () => {
    runCmd(root, ['init']);
    runCmd(root, ['word', 'the store name is Acme Audio Converter']);
    runCmd(root, ['word', 'ship the small page']);
    const out = runCmd(root, ['ask', 'acme', 'name']).stdout;
    assert.match(out, /HIS WORDS holding "acme name" \(1\)/);
    assert.match(out, /Acme Audio Converter/);
    assert.doesNotMatch(out, /small page/);
    assert.match(runCmd(root, ['ask', 'quest']).stdout, /none: he has not said it/);
  });

  it('lists inputs nobody assessed and work parked without the owner\'s word', () => {
    runCmd(root, ['init', '--config']);
    const cfgPath = join(root, 'records', 'config.json');
    const cfg = JSON.parse(readFileSync(cfgPath, 'utf8'));
    writeFileSync(cfgPath, JSON.stringify({...cfg, inputs: [{dir: 'returns', label: 'return'}], inputsWithinDays: 3}, null, 2));
    const today = new Date().toISOString().slice(0, 10).replace(/-/g, '');
    for (const name of [`research-${today}`, `labs-${today}`, 'old-report-20200101']) mkdirSync(join(root, 'returns', name), {recursive: true});
    runCmd(root, ['item', 'open', '--name', 'labs', '--title', 'Lab ideas', '--status', 'running', '--holder', 'ann', '--note', `from returns/labs-${today}`]);
    const word = /recorded (\S+)/.exec(runCmd(root, ['word', 'park the headset app']).stdout)[1];
    runCmd(root, ['item', 'open', '--name', 'headset', '--title', 'Headset app', '--status', 'parked', '--holder', 'ann', '--note', `parked by ${word}`]);
    runCmd(root, ['item', 'open', '--name', 'quiet', '--title', 'Quietly parked', '--status', 'parked', '--holder', 'bo']);
    const out = runCmd(root, ['now']).stdout;
    assert.match(out, new RegExp(`unassessed return: returns/research-${today}`));
    assert.doesNotMatch(out, /unassessed return: returns\/labs-/);
    assert.doesNotMatch(out, /old-report-20200101/);
    assert.match(out, /parked without his word: 1 item .*e\.g\. quiet/);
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
    assert.match(nowRes.stdout, /HANDOFF \(HANDOFF\.md, read whole\):/, 'now prints the handoff first');
    assert.ok(nowRes.stdout.trim().split('\n').length <= 40);
    const iWait = nowRes.stdout.indexOf('WAITING ON THE OWNER');
    const iBlock = nowRes.stdout.indexOf('BLOCKED');
    const iRun = nowRes.stdout.indexOf('RUNNING BY HOLDER');
    const iWords = nowRes.stdout.indexOf('OWNER WORDS');
    assert.ok(iWait > 0 && iWait < iBlock && iBlock < iRun && iRun < iWords);
    assert.ok(nowRes.stdout.includes('publish only after final review'));

    assert.match(runCmd(root, ['check']).stdout, /0 warning\(s\)/);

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

    writeFileSync(join(root, 'records', 'work', 'broken.md'), '---\nid: broken\ntitle missing a colon\n---\nbody\n');
    assert.match(runCmd(root, ['check', '--strict']).stdout, /WARN:.*malformed front matter/);
  });

  it('prints the whole first matching procedure, skips path warnings, and shows principles first in now', () => {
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
      '--title', 'Publish package v1', '--status', 'running', '--holder', 'lead', '--tags', 'publish, package, release',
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
    assert.match(runCmd(root, ['procedure', '--title', 'Check a draft', '--body', '1. Read the draft.', '--words', '2026-01-01#w-20260101-99']).stderr, /does not exist/);
    assert.match(runCmd(root, ['procedure', '--title', 'Missing steps'], true).stderr, /--body is required/);

    // Action query ranks PROCEDURE first, then INTENT, then WORK
    const actionBrief = runCmd(root, ['brief', 'publish', 'package']);
    const aLines = actionBrief.stdout.trim().split('\n');
    const iProc = aLines.findIndex(l => l.startsWith('[PROCEDURE]') && l.includes('publish-package'));
    const iIntent = aLines.findIndex(l => l.startsWith('[INTENT live]') && l.includes('publish-policy'));
    const iWork = aLines.findIndex(l => l.startsWith('[WORK running]') && l.includes('publish-v1'));
    assert.equal(iProc, 1, `expected PROCEDURE #1 on action query:\n${actionBrief.stdout}`);
    assert.ok(iIntent > iProc && iWork > iIntent, `expected procedure -> intent -> work order:\n${actionBrief.stdout}`);
    assert.match(actionBrief.stdout, /1\. Run .*publish\.sh[^\n]*\n  2\. Run .*missing-helper\.mjs/);

    const howBrief = runCmd(root, ['brief', 'how', 'to', 'publish', 'a', 'package']);
    assert.ok(howBrief.stdout.trim().split('\n')[1].startsWith('[PROCEDURE]'));

    // now shows PRINCIPLES first, before WAITING ON THE OWNER
    const nowRes = runCmd(root, ['now']);
    assert.ok(nowRes.stdout.trim().split('\n').length <= 40);
    const iPrin = nowRes.stdout.indexOf('PRINCIPLES (1):');
    const iWait = nowRes.stdout.indexOf('WAITING ON THE OWNER');
    assert.ok(iPrin > 0 && iPrin < iWait, `expected PRINCIPLES before WAITING ON THE OWNER:\n${nowRes.stdout}`);
    assert.ok(nowRes.stdout.includes('Keep the system minimal'));

    assert.doesNotMatch(runCmd(root, ['check', '--strict']).stdout, /missing-helper\.mjs|scripts\/publish\.sh/);
    runCmd(root, ['procedure', 'update', 'publish-package', '--body', '1. Run `bash scripts/publish.sh`.']);
    assert.doesNotMatch(runCmd(root, ['brief', 'publish', 'package']).stdout, /missing-helper/);

    runCmd(root, ['procedure', '--title', 'Start a job', '--when', 'start a job', '--body', '1. Send the job brief.']);
    runCmd(root, ['procedure', '--title', 'Start of a session', '--when', 'start, session start', '--body', '1. Read the handoff.']);
    const start = runCmd(root, ['brief', 'start']).stdout;
    assert.match(start.split('\n')[1], /\[PROCEDURE\] start-of-a-session/);
    assert.match(start, /1\. Read the handoff/);
    assert.doesNotMatch(start, /1\. Send the job brief/);
  });

  it('preserves intent and procedure fields and body unless an edit replaces them', () => {
    runCmd(root, ['init']);
    const cite = runCmd(root, ['word', 'Keep the original draft.']).stdout.match(/recorded (\S+)/)[1];
    runCmd(root, ['intent', '--title', 'Draft rules', '--words', cite, '--tags', 'drafting', '--body', '- Original draft.']);
    runCmd(root, ['procedure', '--title', 'Read a draft', '--when', 'read draft', '--body', '-', '--words', cite], false, {}, '1. Read.\n2. Reply.\n');
    const records = [
      ['intent', 'draft-rules', 'intent/general', '- Original draft.', ['--tags', 'editorial']],
      ['procedure', 'read-a-draft', 'procedures', '1. Read.\n2. Reply.', ['--when', 'review draft']],
    ];
    for (const [command, id, folder, body, flags] of records) {
      const file = join(root, 'records', folder, `${id}.md`);
      const original = readFileSync(file, 'utf8');
      writeFileSync(file, original.replace('\n---\n', '\ncustom: keep this\n---\n'));
      const before = parseFrontMatter(readFileSync(file, 'utf8'));
      runCmd(root, [command, '--update', '--name', id, ...flags]);
      const updated = parseFrontMatter(readFileSync(file, 'utf8'));
      assert.equal(updated.meta.custom, 'keep this');
      assert.equal(updated.meta.words, cite);
      assert.equal(updated.meta.since, before.meta.since);
      assert.equal(updated.body.trim(), body);
    }
    runCmd(root, ['intent', '--update', '--name', 'general/draft-rules', '--body', '-'], false, {}, '- Replaced draft.\n');
    assert.match(readFileSync(join(root, 'records', 'intent', 'general', 'draft-rules.md'), 'utf8'), /Replaced draft/);
  });

  it('keeps the active successor when another intent names an already replaced record', () => {
    runCmd(root, ['intent', '--title', 'First rule']);
    runCmd(root, ['intent', '--title', 'Second rule', '--supersedes', 'general/first-rule']);
    const result = runCmd(root, ['intent', '--title', 'Another rule', '--supersedes', 'general/first-rule']);
    assert.match(result.stderr, /superseded by general\/second-rule/);
    const folder = join(root, 'records', 'intent', 'general');
    assert.match(readFileSync(join(folder, 'first-rule.md'), 'utf8'), /superseded_by: general\/second-rule/);
    assert.doesNotMatch(readFileSync(join(folder, 'another-rule.md'), 'utf8'), /supersedes: /);
    writeFileSync(join(folder, 'cycle.md'), '---\ntitle: Cycle\nstatus: superseded\nsuperseded_by: general/cycle\n---\n');
    assert.match(runCmd(root, ['check']).stdout, /supersession cycle: general\/cycle/);
  });

  it('reads BOM, empty headers, and CRLF and leaves views intact if a source cannot be read', () => {
    assert.equal(parseFrontMatter('---\n---\nBody\n').body, 'Body\n');
    assert.equal(parseFrontMatter('\uFEFF---\r\ntitle: Draft\r\n---  \r\n').meta.title, 'Draft');
    writeFileSync(join(root, 'AGENTS.md'), '# Workspace\r\n\r\nKeep these words.\r\n');
    runCmd(root, ['init']);
    assert.match(readFileSync(join(root, 'AGENTS.md'), 'utf8'), /Keep these words\.\r\n\r\n<!-- recollector:start -->\r\n/);
    runCmd(root, ['item', 'open', 'Review draft']);
    runCmd(root, ['render']);
    const viewPath = join(root, 'docs', 'open-work.md');
    const previous = readFileSync(viewPath, 'utf8').replace(/\n/g, '\r\n');
    writeFileSync(viewPath, previous);
    runCmd(root, ['render', '--check']);
    writeFileSync(join(root, 'records', 'work', 'broken.md'), '---\nnot a field\n---\nKeep this.\n');
    assert.match(runCmd(root, ['render'], true).stderr, /Cannot render.*broken\.md/);
    assert.equal(readFileSync(viewPath, 'utf8'), previous);
    mkdirSync(join(root, 'records', 'work', 'copy'));
    writeFileSync(join(root, 'records', 'work', 'copy', 'review-draft.md'), '---\ntitle: Duplicate draft\norder: high\n---\n');
    writeFileSync(join(root, 'records', 'words', '2020-01-01.md'), '---\ndate: 2020-01-01\n---\n> orphaned text\n');
    const warnings = runCmd(root, ['check']).stdout;
    assert.match(warnings, /duplicate record id review-draft/);
    assert.match(warnings, /invalid order "high"/);
    assert.match(warnings, /words outside an entry/);
    runCmd(root, ['init', '--config']);
    const config = join(root, 'records', 'config.json');
    writeFileSync(config, '{"timezone":"unknown"}');
    assert.match(runCmd(root, ['check', '--strict']).stdout, /WARN:.*invalid IANA timezone/);
  });

  it('warns about future timestamps and preserves earlier clock readings', () => {
    runCmd(root, ['init', '--config']);
    writeFileSync(join(root, 'records', 'config.json'), '{"timezone":"UTC"}');
    assert.equal(parseTimestamp('2020-01-01 12:30 +08:00').epochMs, Date.UTC(2020, 0, 1, 4, 30));
    const time = minutes => new Date(Date.now() + minutes * 60000).toISOString().slice(0, 16).replace('T', ' ') + ' UTC';
    const near = time(2);
    const ahead = time(180);
    const record = join(root, 'records', 'work', 'clock.md');
    writeFileSync(record, `---\ntitle: Clock\nupdated: ${near}\n---\n`);
    assert.doesNotMatch(runCmd(root, ['check']).stdout, /future timestamp/);
    writeFileSync(record, `---\ntitle: Clock\nupdated: ${ahead}\n---\n## Log\n\n- ${ahead}: Original clock\n`);
    assert.match(runCmd(root, ['check']).stdout, /future timestamp/);
    assert.match(runCmd(root, ['item', 'update', 'clock', '--note', 'New reading']).stderr, /clock is behind/);
    assert.match(runCmd(root, ['check']).stdout, /timestamps out of order/);
    assert.match(readFileSync(record, 'utf8'), /Original clock[\s\S]*New reading/);
  });

  it('finds Unicode names and free text without relying on tags', () => {
    runCmd(root, ['item', 'open', '記事を送信']);
    runCmd(root, ['item', 'open', 'Отправить документ']);
    runCmd(root, ['intent', '--title', 'Éditer le fichier']);
    runCmd(root, ['word', 'Use punctuation in the title.']);
    assert.match(runCmd(root, ['brief', '送信']).stdout, /記事を送信/);
    assert.match(runCmd(root, ['brief', 'документ']).stdout, /Отправить документ/);
    assert.match(runCmd(root, ['brief', 'E\u0301diter']).stdout, /Éditer le fichier/);
    assert.match(runCmd(root, ['brief', 'the', 'punctuation.']).stdout, /\[WORDS\]/);
    assert.doesNotMatch(runCmd(root, ['brief', 'it']).stdout, /Éditer/);
  });

  it('reads configured records, logs, and views with Windows-style paths', () => {
    runCmd(root, ['init', '--config']);
    writeFileSync(join(root, 'records', 'config.json'), JSON.stringify({
      recordsDir: 'notes\\records',
      views: [{id: 'intent', type: 'intent', path: 'notes\\decisions.md', title: 'Decisions'}],
      logs: [{path: 'notes\\events.tsv', label: 'Editorial log'}],
    }));
    runCmd(root, ['intent', '--title', 'Leave space for the index']);
    writeFileSync(join(root, 'notes', 'events.tsv'), 'brief-index\tindexed\tRebuilt the news index\r\n');
    runCmd(root, ['render']);
    assert.match(readFileSync(join(root, 'notes', 'decisions.md'), 'utf8'), /Leave space for the index/);
    const brief = runCmd(root, ['brief', '--full', 'Rebuilt the news index']).stdout;
    assert.match(brief, /\[Editorial log\] brief-index.*notes\/events\.tsv/);
    assert.doesNotMatch(brief, /\r/);
  });

  it('starts from a symlinked package bin', {skip: process.platform === 'win32'}, () => {
    const bin = join(root, 'recollector');
    symlinkSync(RECOLLECTOR, bin);
    const output = execFileSync(process.execPath, [bin, '--root', root, 'init'], {encoding: 'utf8'});
    assert.match(output, /initialized recollector/);
    assert.ok(existsSync(join(root, 'HANDOFF.md')));
  });

  it('preserves concurrent quotes, item logs, and local mail', async () => {
    git(root, ['init', '--initial-branch=main']);
    runCmd(root, ['init', '--mail']);
    runCmd(root, ['item', 'open', 'Shared draft']);
    const ids = Array.from({length: 6}, (_, index) => index + 1);
    await Promise.all(ids.flatMap(id => [
      agent(root, ['word', `Quote ${id}`]),
      agent(root, ['item', 'update', 'shared-draft', '--note', `Draft note ${id}`]),
      agent(root, ['mail', 'send', '校閲', '--from', 'writer', '--body', `Mail text ${id}`]),
    ]));
    const [day] = readdirSync(join(root, 'records', 'words'));
    const quotes = readFileSync(join(root, 'records', 'words', day), 'utf8');
    const log = readFileSync(join(root, 'records', 'work', 'shared-draft.md'), 'utf8');
    assert.equal(new Set([...quotes.matchAll(/^## (.*)$/gm)].map(match => match[1])).size, ids.length);
    for (const id of ids) assert.match(log, new RegExp(`Draft note ${id}`));
    const inbox = git(root, ['-c', 'core.quotepath=false', 'ls-tree', '-r', '--name-only', 'mail']).trim().split('\n');
    assert.equal(inbox.length, ids.length);
    const bodies = inbox.map(path => git(root, ['show', `mail:${path}`]).trim());
    assert.deepEqual(bodies.sort(), ids.map(id => `Mail text ${id}`));
  });

  it('reports missing mail files or repositories and can send without Git author settings', () => {
    runCmd(root, ['init', '--mail']);
    assert.match(runCmd(root, ['mail', 'send', 'editor', '--body', 'A note'], true).stderr, /not a Git repository/);
    git(root, ['init', '--initial-branch=main']);
    assert.match(runCmd(root, ['mail', 'send', 'editor', join(root, 'missing.md')], true).stderr, /message file not found/);
    const config = join(root, 'empty-gitconfig');
    writeFileSync(config, '');
    runCmd(root, ['mail', 'send', 'editor', 'Draft update', '--body', 'A note', '--from', 'writer'], false, {
      GIT_CONFIG_GLOBAL: config,
      GIT_CONFIG_NOSYSTEM: '1',
      GIT_AUTHOR_NAME: '',
      GIT_AUTHOR_EMAIL: '',
      GIT_COMMITTER_NAME: '',
      GIT_COMMITTER_EMAIL: '',
    });
    assert.equal(git(root, ['log', '-1', '--format=%an <%ae>', 'mail']).trim(), 'writer <writer@recollector.local>');
  });

  it('syncs concurrent writers and regenerates their shared view from both records', async () => {
    const remote = join(root, 'remote.git');
    const alpha = join(root, 'alpha');
    const beta = join(root, 'beta');
    const readback = join(root, 'readback');
    git(root, ['init', '--bare', '--initial-branch=main', remote]);
    git(root, ['clone', remote, alpha]);
    git(alpha, ['config', 'user.name', 'Writer A']);
    git(alpha, ['config', 'user.email', 'a@example.test']);
    runCmd(alpha, ['item', 'open', 'Shared draft']);
    runCmd(alpha, ['sync']);
    git(root, ['clone', remote, beta]);
    git(beta, ['config', 'user.name', 'Writer B']);
    git(beta, ['config', 'user.email', 'b@example.test']);
    runCmd(alpha, ['item', 'open', 'Check the links']);
    runCmd(beta, ['item', 'open', 'Correct the captions']);
    await Promise.all([agent(alpha, ['sync']), agent(beta, ['sync'])]);

    git(root, ['clone', remote, readback]);
    runCmd(readback, ['render', '--check']);
    const view = readFileSync(join(readback, 'docs', 'open-work.md'), 'utf8');
    assert.match(view, /Check the links/);
    assert.match(view, /Correct the captions/);
    assert.match(git(readback, ['log', '--merges', '--format=%s']), /Merge Recollector records/);

    git(readback, ['config', 'user.name', 'Writer C']);
    git(readback, ['config', 'user.email', 'c@example.test']);
    writeFileSync(join(readback, 'other.txt'), 'A staged change outside the records.\n');
    git(readback, ['add', 'other.txt']);
    runCmd(readback, ['item', 'open', 'Share the draft']);
    runCmd(readback, ['sync']);
    assert.equal(git(readback, ['diff', '--cached', '--name-only']).trim(), 'other.txt');
    assert.doesNotMatch(git(readback, ['ls-tree', '--name-only', 'HEAD']), /other\.txt/);
  });

  it('leaves edits to the same source for Git to resolve and clears the generated view conflict', () => {
    const remote = join(root, 'remote.git');
    const alpha = join(root, 'alpha');
    const beta = join(root, 'beta');
    git(root, ['init', '--bare', '--initial-branch=main', remote]);
    git(root, ['clone', remote, alpha]);
    git(alpha, ['config', 'user.name', 'Writer A']);
    git(alpha, ['config', 'user.email', 'a@example.test']);
    runCmd(alpha, ['item', 'open', 'Shared draft']);
    runCmd(alpha, ['sync']);
    git(root, ['clone', remote, beta]);
    git(beta, ['config', 'user.name', 'Writer B']);
    git(beta, ['config', 'user.email', 'b@example.test']);
    runCmd(alpha, ['item', 'update', 'shared-draft', '--title', 'Review the draft']);
    runCmd(beta, ['item', 'update', 'shared-draft', '--title', 'Publish the draft']);
    runCmd(alpha, ['sync']);
    assert.match(runCmd(beta, ['sync'], true).stderr, /Resolve Git conflicts at records\/work\/shared-draft\.md/);
    assert.equal(git(beta, ['diff', '--name-only', '--diff-filter=U']).trim(), 'records/work/shared-draft.md');
    assert.match(git(beta, ['show', 'HEAD:records/work/shared-draft.md']), /Publish the draft/);
    assert.match(git(beta, ['show', 'MERGE_HEAD:records/work/shared-draft.md']), /Review the draft/);
    assert.doesNotMatch(readFileSync(join(beta, 'docs', 'open-work.md'), 'utf8'), /<<<<<<<|>>>>>>>/);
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
    assert.match(runCmd(workspace, ['check']).stdout, /running item\(s\) silent.*draft-friday-brief/);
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
