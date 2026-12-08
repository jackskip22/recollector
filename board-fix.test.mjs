import {describe, it, beforeEach, afterEach} from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync, spawnSync} from 'node:child_process';
import {existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname, join, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {loadConfig, nowInZone, parseFrontMatter, serializeFrontMatter} from './core.mjs';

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

function countBoardStale(root) {
  const out = runCli(root, ['board']).stdout;
  return (out.match(/ STALE\)/g) || []).length;
}

describe('Item 7: board sync --fix', () => {
  let root, bare;

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'recollector2-boardfix-test-'));
    bare = mkdtempSync(join(tmpdir(), 'recollector2-boardfix-bare-'));
    runCli(root, ['init', '--no-billing-guard']);
    writeFileSync(join(root, 'records', 'config.json'), JSON.stringify({
      timezone: 'UTC',
      tzLabel: 'UTC',
      mainBranches: ['main'],
      inputs: [{dir: 'returns', label: 'return'}],
    }, null, 2));
    git(root, ['init', '-q', '-b', 'main']);
    git(root, ['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--allow-empty', '-m', 'base']);
    git(bare, ['init', '-q', '--bare']);
    git(root, ['remote', 'add', 'origin', bare]);
    git(root, ['push', '-q', 'origin', 'HEAD:refs/heads/main']);
  });

  afterEach(() => {
    rmSync(root, {recursive: true, force: true});
    rmSync(bare, {recursive: true, force: true});
  });

  it('proposes item done with commit proof when a STALE item packet name appears in a newer LANDED line', () => {
    const cfg = loadConfig(root);
    runCli(root, ['item', 'open', 'Packet PKT-LAND: Ship parser fix', '--status', 'running', '--holder', 'PKT-LAND', '--tags', 'packet,pkt-land', '--next', 'Port to main']);
    backdateItem(root, cfg, 'packet-pkt-land-ship-parser-fix', 8);

    git(root, ['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--allow-empty', '-m', 'Ship parser fix']);
    git(root, ['push', '-q', 'origin', 'HEAD:refs/heads/main']);
    const sha = git(root, ['rev-parse', 'HEAD']).trim();
    const shortSha = sha.slice(0, 12);

    const landedPath = join(root, 'records', 'lanes', 'landed.tsv');
    mkdirSync(dirname(landedPath), {recursive: true});
    const nowStamp = nowInZone(cfg).stamp;
    writeFileSync(landedPath, `${nowStamp}\t\tPort PKT-LAND parser fix\tmerged cleanly\tcommit:${shortSha}@main\n`);

    const out = runCli(root, ['board', 'sync', '--fix']).stdout;
    assert.match(out, /packet-pkt-land-ship-parser-fix/);
    assert.match(out, /LANDED/i);
    assert.match(out, new RegExp(`item done packet-pkt-land-ship-parser-fix --outcome "[^"]+" --proof commit:${shortSha}@main`));
    assert.doesNotMatch(out, /\brapier|\bjxl\b|\bCarbon\b|\b(?:his|him|he)\b/i);

    // Dry-run --fix did NOT modify the item
    assert.ok(existsSync(join(root, 'records', 'work', 'packet-pkt-land-ship-parser-fix.md')));

    // Applying the named id closes the item with verified proof
    assert.equal(countBoardStale(root), 1);
    runCli(root, ['board', 'sync', '--fix', '--apply', 'packet-pkt-land-ship-parser-fix']);
    assert.ok(!existsSync(join(root, 'records', 'work', 'packet-pkt-land-ship-parser-fix.md')));
    assert.equal(countBoardStale(root), 0);
  });

  it('proposes item update --next for a newer return, branch tip, mail subject, or item 5 run', () => {
    const cfg = loadConfig(root);

    // 1. Newer return filed
    runCli(root, ['item', 'open', 'Packet PKT-RET: Trim stylesheet', '--status', 'running', '--holder', 'PKT-RET', '--tags', 'packet,pkt-ret', '--next', 'Wait for return, then port to main']);
    backdateItem(root, cfg, 'packet-pkt-ret-trim-stylesheet', 8);
    const todayCompact = new Date().toISOString().slice(0, 10).replaceAll('-', '');
    mkdirSync(join(root, 'returns', `PKT-RET-${todayCompact}`), {recursive: true});

    // 2. Newer mail subject naming item
    runCli(root, ['item', 'open', 'Packet PKT-MAIL: Check fonts', '--status', 'running', '--holder', 'PKT-MAIL', '--tags', 'packet,pkt-mail', '--next', 'Review font report']);
    backdateItem(root, cfg, 'packet-pkt-mail-check-fonts', 8);
    mkdirSync(join(root, 'mail', 'lead'), {recursive: true});
    writeFileSync(join(root, 'mail', 'lead', '20991207T100000Z-peer-note.md'), 'Subject: PKT-MAIL font audit ready\n\nLooks good.\n');

    // 3. Newer item 5 run naming item
    runCli(root, ['item', 'open', 'Build widget-smoke check', '--status', 'running', '--holder', 'worker-a', '--tags', 'widget-smoke', '--next', 'Verify smoke results']);
    backdateItem(root, cfg, 'build-widget-smoke-check', 8);
    runCli(root, ['run', 'widget-smoke-run', '--', process.execPath, '-e', 'console.log("PASS 3/3 smoke");']);

    // 4. Newer branch tip naming item
    runCli(root, ['item', 'open', 'Finish feature-alpha', '--status', 'running', '--holder', 'worker-b', '--branch', 'feat/feature-alpha', '--next', 'Merge into main']);
    backdateItem(root, cfg, 'finish-feature-alpha', 8);
    git(root, ['checkout', '-q', '-b', 'feat/feature-alpha']);
    git(root, ['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--allow-empty', '-m', 'complete feature-alpha']);
    git(root, ['checkout', '-q', 'main']);

    const out = runCli(root, ['board', 'sync', '--fix']).stdout;
    assert.match(out, /item update packet-pkt-ret-trim-stylesheet --next "[^"]*PKT-RET[^"]*, then port to main"/);
    assert.match(out, /item update packet-pkt-mail-check-fonts --next "[^"]*PKT-MAIL font audit ready[^"]*, then Review font report"/);
    assert.match(out, /item update build-widget-smoke-check --next "[^"]*widget-smoke-run[^"]*, then Verify smoke results"/);
    assert.match(out, /item update finish-feature-alpha --next "[^"]*feat\/feature-alpha[^"]*, then Merge into main"/);
  });

  it('--apply of one id changes that item only, drops board STALE count by one, and refuses unnamed --apply', () => {
    const cfg = loadConfig(root);
    runCli(root, ['item', 'open', 'Packet PKT-ONE: First task', '--status', 'running', '--holder', 'PKT-ONE', '--tags', 'packet,pkt-one', '--next', 'Wait for return, then port one']);
    runCli(root, ['item', 'open', 'Packet PKT-TWO: Second task', '--status', 'running', '--holder', 'PKT-TWO', '--tags', 'packet,pkt-two', '--next', 'Wait for return, then port two']);
    const stamp1 = backdateItem(root, cfg, 'packet-pkt-one-first-task', 9);
    const stamp2 = backdateItem(root, cfg, 'packet-pkt-two-second-task', 9);

    const todayCompact = new Date().toISOString().slice(0, 10).replaceAll('-', '');
    mkdirSync(join(root, 'returns', `PKT-ONE-${todayCompact}`), {recursive: true});
    mkdirSync(join(root, 'returns', `PKT-TWO-${todayCompact}`), {recursive: true});

    assert.equal(countBoardStale(root), 2);

    // Unnamed --apply is refused
    runCli(root, ['board', 'sync', '--fix', '--apply'], {expectFail: true});
    assert.equal(countBoardStale(root), 2);

    // Apply ONLY the first id
    const applyOut = runCli(root, ['board', 'sync', '--fix', '--apply', 'packet-pkt-one-first-task']).stdout;
    assert.match(applyOut, /applied/i);
    assert.match(applyOut, /packet-pkt-one-first-task/);

    // Board STALE count dropped by exactly 1
    assert.equal(countBoardStale(root), 1);

    // Item 1 was updated with the return and remainder; Item 2 is untouched
    const item1 = parseFrontMatter(readFileSync(join(root, 'records', 'work', 'packet-pkt-one-first-task.md'), 'utf8')).meta;
    const item2 = parseFrontMatter(readFileSync(join(root, 'records', 'work', 'packet-pkt-two-second-task.md'), 'utf8')).meta;
    assert.notEqual(item1.updated, stamp1);
    assert.match(item1.next, /PKT-ONE.*then port one/);
    assert.equal(item2.updated, stamp2);
    assert.equal(item2.next, 'Wait for return, then port two');

    // No words or decisions were created by --apply
    assert.equal(readdirSync(join(root, 'records', 'words')).length, 0);
    assert.ok(!existsSync(join(root, 'records', 'decisions')) || readdirSync(join(root, 'records', 'decisions')).length === 0);
  });

  it('prints NO NEWS: ask its holder and no proposal for a STALE item with no newer events', () => {
    const cfg = loadConfig(root);
    runCli(root, ['item', 'open', 'Packet PKT-QUIET: Silent task', '--status', 'running', '--holder', 'PKT-QUIET', '--tags', 'packet,pkt-quiet', '--next', 'Waiting']);
    backdateItem(root, cfg, 'packet-pkt-quiet-silent-task', 10);

    const out = runCli(root, ['board', 'sync', '--fix']).stdout;
    assert.match(out, /packet-pkt-quiet-silent-task/);
    assert.match(out, /NO NEWS: ask its holder/);
    assert.doesNotMatch(out, /recollector item (?:done|update) packet-pkt-quiet-silent-task/);

    // Attempting to --apply a NO NEWS item fails without touching it
    runCli(root, ['board', 'sync', '--fix', '--apply', 'packet-pkt-quiet-silent-task'], {expectFail: true});
    assert.equal(countBoardStale(root), 1);
  });

  it('preserves board <lane> when a lane is named sync while supporting board sync --fix per lane and ignoring older landings', () => {
    runCli(root, ['lane', 'sync', '--name', 'Sync lane', '--holder', 'sync-lead']);
    runCli(root, ['lane', 'core', '--name', 'Core lane', '--holder', 'core-lead']);
    const cfg = loadConfig(root);

    runCli(root, ['item', 'open', 'Packet PKT-SYNC: Sync task', '--lane', 'sync', '--status', 'running', '--holder', 'PKT-SYNC', '--tags', 'packet,pkt-sync', '--next', 'Wait for return, then port']);
    runCli(root, ['item', 'open', 'Packet PKT-OLD: Already updated after old landing', '--lane', 'core', '--status', 'running', '--holder', 'PKT-OLD', '--tags', 'packet,pkt-old', '--next', 'Finish follow-up']);
    backdateItem(root, cfg, 'packet-pkt-sync-sync-task', 8);
    backdateItem(root, cfg, 'packet-pkt-old-already-updated-after-old-landing', 8);

    // Write an OLD landing from 12 hours ago for PKT-OLD (before its update 8h ago)
    const landedPath = join(root, 'records', 'lanes', 'landed.tsv');
    mkdirSync(dirname(landedPath), {recursive: true});
    const oldStamp = nowInZone(cfg, new Date(Date.now() - 12 * 3600000)).stamp;
    writeFileSync(landedPath, `${oldStamp}\tcore\tOld PKT-OLD partial commit\tpart 1\t\n`);

    // Newer return for PKT-SYNC
    const todayCompact = new Date().toISOString().slice(0, 10).replaceAll('-', '');
    mkdirSync(join(root, 'returns', `PKT-SYNC-${todayCompact}`), {recursive: true});

    // Plain `board sync` still prints the `sync` lane's board (no regression for a lane named `sync`)
    const boardOut = runCli(root, ['board', 'sync']).stdout;
    assert.match(boardOut, /BOARD: Sync lane/);
    assert.match(boardOut, /Packet PKT-SYNC: Sync task/);
    assert.doesNotMatch(boardOut, /Packet PKT-OLD/);

    // `board sync --fix` targets the `sync` lane and proposes the return update
    const fixSync = runCli(root, ['board', 'sync', '--fix']).stdout;
    assert.match(fixSync, /BOARD SYNC \(sync\)/);
    assert.match(fixSync, /item update packet-pkt-sync-sync-task --next "[^"]*PKT-SYNC[^"]*, then port"/);
    assert.doesNotMatch(fixSync, /packet-pkt-old/);

    // `board sync core --fix` ignores the older landing from 12h ago -> NO NEWS
    const fixCore = runCli(root, ['board', 'sync', 'core', '--fix']).stdout;
    assert.match(fixCore, /BOARD SYNC \(core\)/);
    assert.match(fixCore, /packet-pkt-old-already-updated-after-old-landing/);
    assert.match(fixCore, /NO NEWS: ask its holder/);
    assert.doesNotMatch(fixCore, /item done/);
  });

  it('ignores version/generic tags and unrelated landings when matching STALE items, and formats journal returns once', () => {
    const cfg = loadConfig(root);
    runCli(root, ['item', 'open', 'Core lane alpha-cut: trim bundle size', '--status', 'running', '--holder', 'worker-a', '--tags', '8.6.0,size', '--next', 'Trim bundle']);
    runCli(root, ['item', 'open', 'Core lane beta-meter: unified meter checks', '--status', 'running', '--holder', 'worker-b', '--tags', '8.6.0,meter', '--next', 'Verify meter']);
    runCli(root, ['item', 'open', 'Packet PKT-JRN2: Check journal label', '--status', 'running', '--holder', 'PKT-JRN2', '--tags', 'packet,pkt-jrn2', '--next', 'Wait for return, then port']);
    backdateItem(root, cfg, 'core-lane-alpha-cut-trim-bundle-size', 8);
    backdateItem(root, cfg, 'core-lane-beta-meter-unified-meter-checks', 8);
    backdateItem(root, cfg, 'packet-pkt-jrn2-check-journal-label', 8);

    // An unrelated 8.6.0 landing mentioning size and meter must NOT propose closing alpha-cut or beta-meter
    const landedPath = join(root, 'records', 'lanes', 'landed.tsv');
    mkdirSync(dirname(landedPath), {recursive: true});
    const nowStamp = nowInZone(cfg).stamp;
    writeFileSync(landedPath, `${nowStamp}\t\tPacket OTHER-860: 8.6.0 size and meter audit\tall green\tcommit:111122223333@main\n`);
    writeFileSync(join(root, 'records', 'lanes', 'journal.tsv'), `${nowStamp}\t\treturn filed: PKT-JRN2\n`);

    const out = runCli(root, ['board', 'sync', '--fix']).stdout;
    assert.doesNotMatch(out, /item done core-lane-alpha-cut/);
    assert.doesNotMatch(out, /item done core-lane-beta-meter/);
    assert.match(out, /return filed \(PKT-JRN2\)/);
    assert.doesNotMatch(out, /return filed \(return filed:/i);
  });

  it('ignores plain single-word topic tags so unrelated returns are not attributed to topic-tagged items', () => {
    const cfg = loadConfig(root);
    runCli(root, ['item', 'open', 'Store Pro unlock on web', '--status', 'running', '--holder', 'sync-lead', '--tags', 'pro,off,mcp,cloudflare', '--next', 'Ships with release']);
    backdateItem(root, cfg, 'store-pro-unlock-on-web', 8);

    const todayCompact = new Date().toISOString().slice(0, 10).replaceAll('-', '');
    mkdirSync(join(root, 'returns', `CLOUDFLARE-R2-STEP-${todayCompact}`), {recursive: true});

    const out = runCli(root, ['board', 'sync', '--fix']).stdout;
    assert.match(out, /store-pro-unlock-on-web[\s\S]*NO NEWS: ask its holder/);
    assert.doesNotMatch(out, /item update store-pro-unlock-on-web/);
  });
});
