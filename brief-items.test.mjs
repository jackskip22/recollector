import {describe, it, beforeEach, afterEach} from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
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

function setItemTimes(root, cfg, id, {updatedHoursAgo = null, dueHoursAgo = null} = {}) {
  const p = join(root, 'records', 'work', `${id}.md`);
  const parsed = parseFrontMatter(readFileSync(p, 'utf8'));
  if (updatedHoursAgo !== null) {
    parsed.meta.updated = nowInZone(cfg, new Date(Date.now() - updatedHoursAgo * 3600000)).stamp;
  }
  if (dueHoursAgo !== null) {
    parsed.meta.due = nowInZone(cfg, new Date(Date.now() - dueHoursAgo * 3600000)).stamp;
  }
  writeFileSync(p, serializeFrontMatter(parsed.meta, parsed.body));
}

describe('Recollector 2.0 item 3: brief shows where work stands', () => {
  let root;

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'recollector2-brief-test-'));
    runCli(root, ['init', '--no-billing-guard']);
    writeFileSync(join(root, 'records', 'config.json'), JSON.stringify({
      timezone: 'UTC',
      tzLabel: 'UTC',
      mainBranches: ['main'],
    }, null, 2));
  });

  afterEach(() => {
    rmSync(root, {recursive: true, force: true});
  });

  it('1. prints a matched item whole on three lines (40-word next, newest note, age, and STALE when >6h or past due)', () => {
    const cfg = loadConfig(root);
    const fortyWordNext = [
      'After', 'verifying', 'every', 'store', 'package', 'checksum', 'and', 'confirming', 'the', 'localized',
      'listing', 'metadata', 'across', 'all', 'supported', 'desktop', 'platforms', 'assemble', 'the', 'final',
      'signed', 'archive', 'verify', 'its', 'manifest', 'against', 'the', 'frozen', 'schema', 'record',
      'the', 'exact', 'artifact', 'digest', 'and', 'stage', 'it', 'for', 'final', 'publication-sentinel-word',
    ].join(' ');
    assert.equal(fortyWordNext.split(/\s+/).length, 40);

    const longNote = 'Store product identifiers are still unknown until the partner portal refreshes the new listing record end-of-note-sentinel';

    runCli(root, [
      'item', 'open', 'Prepare store listing archive',
      '--status', 'open', '--holder', 'sync-lead',
      '--next', fortyWordNext,
      '--note', 'Initial item opened',
    ]);
    runCli(root, [
      'item', 'update', 'prepare-store-listing-archive',
      '--note', longNote,
    ]);
    setItemTimes(root, cfg, 'prepare-store-listing-archive', {updatedHoursAgo: 8});

    // Also add a fresh matching item (not stale) and an overdue item (updated 1h ago, due 2h ago)
    runCli(root, [
      'item', 'open', 'Store listing fresh copy check',
      '--status', 'running', '--holder', 'editor',
      '--next', 'Verify store screenshots',
      '--note', 'Fresh note just added',
    ]);
    runCli(root, [
      'item', 'open', 'Store listing overdue upload',
      '--status', 'running', '--holder', 'packager',
      '--next', 'Upload archive to staging',
      '--note', 'Waiting on checksum check',
    ]);
    setItemTimes(root, cfg, 'store-listing-overdue-upload', {updatedHoursAgo: 1, dueHoursAgo: 2});

    const out = runCli(root, ['brief', 'store', 'listing']).stdout;
    const lines = out.split('\n');

    // Find the 3 lines for prepare-store-listing-archive
    const idx = lines.findIndex(l => l.startsWith('[WORK open]') && l.includes('prepare-store-listing-archive'));
    assert.ok(idx >= 0, `expected [WORK open] line:\n${out}`);
    const block = lines.slice(idx, idx + 3);
    assert.equal(block.length, 3);
    assert.match(block[0], /Prepare store listing archive/);
    assert.match(block[1], /^\s+next:/);
    assert.ok(block[1].includes(fortyWordNext), `expected full 40-word next unclipped:\n${block[1]}`);
    assert.match(block[2], /^\s+note:/);
    assert.ok(block[2].includes(longNote), `expected newest note unclipped:\n${block[2]}`);
    assert.match(block.join('\n'), /\b8h\b/);
    assert.match(block.join('\n'), /\bSTALE\b/);

    // Fresh item is NOT STALE
    const freshIdx = lines.findIndex(l => l.startsWith('[WORK running]') && l.includes('store-listing-fresh-copy-check'));
    assert.ok(freshIdx >= 0, `expected fresh item in output:\n${out}`);
    const freshBlock = lines.slice(freshIdx, freshIdx + 3).join('\n');
    assert.doesNotMatch(freshBlock, /\bSTALE\b/, `fresh item should not be STALE:\n${freshBlock}`);

    // Overdue item (1h old but due 2h ago) IS STALE
    const overIdx = lines.findIndex(l => l.startsWith('[WORK running]') && l.includes('store-listing-overdue-upload'));
    assert.ok(overIdx >= 0, `expected overdue item in output:\n${out}`);
    const overBlock = lines.slice(overIdx, overIdx + 3).join('\n');
    assert.match(overBlock, /\bSTALE\b/, `past-due item should be STALE:\n${overBlock}`);

    // Project-agnostic / gender-neutral output check
    assert.doesNotMatch(out, /\brapier|\bjxl\b|\bCarbon\b|\b(?:his|him|he)\b/i);
  });

  it('2. flags inline when next names a branch, code, or 12-hex commit that LANDED or ACTIVITY shows happened since', () => {
    const cfg = loadConfig(root);

    // Item A: next names a branch that later landed in LANDED log
    runCli(root, [
      'item', 'open', 'Package chat extension zip',
      '--status', 'open', '--holder', 'sync-lead',
      '--next', 'After feat/dsvg-trace lands, build the extension zip',
    ]);
    setItemTimes(root, cfg, 'package-chat-extension-zip', {updatedHoursAgo: 4});

    // Item B: next names an uppercase code (DSVG) that landed in LANDED log
    runCli(root, [
      'item', 'open', 'Publish chat extension docs',
      '--status', 'open', '--holder', 'sync-lead',
      '--next', 'After DSVG lands, update extension docs',
    ]);
    setItemTimes(root, cfg, 'publish-chat-extension-docs', {updatedHoursAgo: 4});

    // Item C: next names a 12-hex commit in ACTIVITY (journal.tsv)
    runCli(root, [
      'item', 'open', 'Tag chat extension release',
      '--status', 'open', '--holder', 'sync-lead',
      '--next', 'Once a1b2c3d4e5f6 finishes smoke check, tag extension',
    ]);
    setItemTimes(root, cfg, 'tag-chat-extension-release', {updatedHoursAgo: 4});

    // Item D: next names an OLD landing from 8h ago (before item update 2h ago) -> must NOT flag
    runCli(root, [
      'item', 'open', 'Audit chat extension icons',
      '--status', 'open', '--holder', 'sync-lead',
      '--next', 'After OLD-BR lands, audit extension icons',
    ]);
    setItemTimes(root, cfg, 'audit-chat-extension-icons', {updatedHoursAgo: 2});

    // Item E: next names destination branch `main` and an unlanded feature -> must NOT falsely flag on main
    runCli(root, [
      'item', 'open', 'Port chat extension patch',
      '--status', 'open', '--holder', 'sync-lead',
      '--next', 'Port feat/still-open to main',
    ]);
    setItemTimes(root, cfg, 'port-chat-extension-patch', {updatedHoursAgo: 4});

    // Item F: next names a passing Item 5 run in ACTIVITY
    runCli(root, [
      'item', 'open', 'Ship chat extension tarball',
      '--status', 'open', '--holder', 'sync-lead',
      '--next', 'After extension-smoke finishes, ship tarball',
    ]);
    setItemTimes(root, cfg, 'ship-chat-extension-tarball', {updatedHoursAgo: 4});

    // Item G: next names a FAILED Item 5 run in ACTIVITY -> must NOT flag done
    runCli(root, [
      'item', 'open', 'Sign chat extension installer',
      '--status', 'open', '--holder', 'sync-lead',
      '--next', 'After extension-fail finishes, sign installer',
    ]);
    setItemTimes(root, cfg, 'sign-chat-extension-installer', {updatedHoursAgo: 4});

    // Item H: next names only a status word (LANE FINISHED) and a bare version (9.0) -> must NOT flag on a row that mentions them
    runCli(root, [
      'item', 'open', 'Land chat extension lane',
      '--status', 'open', '--holder', 'sync-lead',
      '--next', 'LANE FINISHED; lands after 9.0 with CI',
    ]);
    setItemTimes(root, cfg, 'land-chat-extension-lane', {updatedHoursAgo: 4});

    // Write LANDED log
    const landedPath = join(root, 'records', 'lanes', 'landed.tsv');
    mkdirSync(dirname(landedPath), {recursive: true});
    const oldStamp = nowInZone(cfg, new Date(Date.now() - 8 * 3600000)).stamp;
    const recentStamp = nowInZone(cfg, new Date(Date.now() - 1 * 3600000)).stamp;
    writeFileSync(landedPath, [
      `${oldStamp}\tsync\tOld branch OLD-BR\tmerged early\tcommit:999999999999@main`,
      `${recentStamp}\tsync\tDSVG tracing engine\tmerged feat/dsvg-trace into main\tcommit:deadbeef1234@main`,
      `${recentStamp}\tsync\tCarbon packet FOLD-CC-9 (lane for 9.0)\tfolded\tcommit:abcdef123456@main`,
    ].join('\n') + '\n');

    // Write ACTIVITY journal.tsv
    const journalPath = join(root, 'records', 'lanes', 'journal.tsv');
    writeFileSync(journalPath, `${recentStamp}\tsync\tsmoke check passed for a1b2c3d4e5f6\n`);

    // Run a passing Item 5 run (`extension-smoke`) and a failing run (`extension-fail`)
    runCli(root, ['run', 'extension-smoke', '--', process.execPath, '-e', 'console.log("PASS smoke");']);
    runCli(root, ['run', 'extension-fail', '--', process.execPath, '-e', 'console.log("FAULT broken"); process.exit(1);'], {expectFail: true});

    const out = runCli(root, ['brief', 'chat', 'extension']).stdout;
    const lines = out.split('\n');
    const blockFor = id => {
      const i = lines.findIndex(l => l.startsWith('[WORK ') && l.includes(id));
      assert.ok(i >= 0, `expected ${id} in brief output:\n${out}`);
      return lines.slice(i, i + 3).join('\n');
    };

    const blockA = blockFor('package-chat-extension-zip');
    assert.match(blockA, /next names feat\/dsvg-trace, which landed .* \(LANDED log\): this item's next is done/);

    const blockB = blockFor('publish-chat-extension-docs');
    assert.match(blockB, /next names DSVG, which landed .* \(LANDED log\): this item's next is done/);

    const blockC = blockFor('tag-chat-extension-release');
    assert.match(blockC, /next names a1b2c3d4e5f6, which .* \(ACTIVITY log\): this item's next is done/);

    const blockF = blockFor('ship-chat-extension-tarball');
    assert.match(blockF, /next names extension-smoke, which .* \(ACTIVITY log\): this item's next is done/);

    const blockG = blockFor('sign-chat-extension-installer');
    assert.doesNotMatch(blockG, /this item's next is done/, `failed run must not flag next as done:\n${blockG}`);

    const blockD = blockFor('audit-chat-extension-icons');
    assert.doesNotMatch(blockD, /this item's next is done/, `older landing should not flag:\n${blockD}`);

    const blockH = blockFor('land-chat-extension-lane');
    assert.doesNotMatch(blockH, /this item's next is done/, `a status word or a bare version must not flag:\n${blockH}`);

    const blockE = blockFor('port-chat-extension-patch');
    assert.doesNotMatch(blockE, /this item's next is done/, `destination main branch should not falsely flag:\n${blockE}`);
  });

  it('3. prints open questions (question:) and waits under WAITING ON THE PERSON before any decision', () => {
    const wordOut = runCli(root, ['word', 'Keep widget sidebar narrow on phones']).stdout;
    const cite = wordOut.match(/recorded (\S+)/)[1];
    runCli(root, ['decide', 'Widget sidebar stays narrow on phones', '--topics', 'widget,sidebar', '--words', cite]);

    runCli(root, [
      'item', 'open', 'Widget sidebar default collapse',
      '--status', 'running', '--holder', 'ui-lead',
      '--next', 'Wait for answer on default state',
    ]);
    runCli(root, [
      'item', 'update', 'widget-sidebar-default-collapse',
      '--ask', 'Should widget sidebar start collapsed on narrow screens?',
      '--options', 'collapsed|expanded',
    ]);

    runCli(root, [
      'item', 'open', 'Widget sidebar deploy approval',
      '--status', 'waiting on the owner', '--holder', 'ui-lead',
      '--next', 'Approve widget sidebar live deploy',
    ]);

    const out = runCli(root, ['brief', 'widget', 'sidebar']).stdout;
    const waitIdx = out.indexOf('WAITING ON THE PERSON');
    const decidedIdx = out.indexOf('DECIDED (');
    assert.ok(waitIdx >= 0, `expected WAITING ON THE PERSON in output:\n${out}`);
    assert.ok(decidedIdx > waitIdx, `expected WAITING ON THE PERSON before DECIDED:\n${out}`);
    assert.match(out.slice(waitIdx, decidedIdx), /Should widget sidebar start collapsed on narrow screens\?/);
    assert.match(out.slice(waitIdx, decidedIdx), /asked /);
    assert.match(out.slice(waitIdx, decidedIdx), /Widget sidebar deploy approval/);
  });

  it('4. ends with one DO NEXT line naming the oldest unblocked matched item, and nothing when every match waits on the person', () => {
    const cfg = loadConfig(root);

    // Oldest item (10h ago) waits on the person -> must be skipped by DO NEXT
    runCli(root, [
      'item', 'open', 'Bundle release store approval',
      '--status', 'running', '--holder', 'lead',
      '--next', 'Wait on store sign-off',
    ]);
    runCli(root, [
      'item', 'update', 'bundle-release-store-approval',
      '--ask', 'Approve bundle release for store upload?',
    ]);
    setItemTimes(root, cfg, 'bundle-release-store-approval', {updatedHoursAgo: 10});

    // Second oldest (8h ago) is blocked -> must be skipped by DO NEXT
    runCli(root, [
      'item', 'open', 'Bundle release installer script',
      '--status', 'blocked', '--holder', 'lead',
      '--next', 'Waiting on upstream signing tool',
    ]);
    setItemTimes(root, cfg, 'bundle-release-installer-script', {updatedHoursAgo: 8});

    // Third oldest (6h ago) is unblocked -> MUST be chosen by DO NEXT
    runCli(root, [
      'item', 'open', 'Bundle release checksum manifest',
      '--status', 'open', '--holder', 'lead',
      '--next', 'Generate SHA-256 manifest for bundle release',
    ]);
    setItemTimes(root, cfg, 'bundle-release-checksum-manifest', {updatedHoursAgo: 6});

    // Newest (2h ago) is unblocked -> newer than checksum manifest
    runCli(root, [
      'item', 'open', 'Bundle release notes draft',
      '--status', 'running', '--holder', 'lead',
      '--next', 'Draft bundle release notes',
    ]);
    setItemTimes(root, cfg, 'bundle-release-notes-draft', {updatedHoursAgo: 2});

    const out = runCli(root, ['brief', 'bundle', 'release']).stdout;
    const nonEmpty = out.trim().split('\n');
    const lastLine = nonEmpty.at(-1);
    assert.match(lastLine, /^DO NEXT:/, `expected brief to end with DO NEXT line:\n${out}`);
    assert.match(lastLine, /bundle-release-checksum-manifest/, `expected oldest unblocked item in DO NEXT:\n${lastLine}`);
    assert.equal(nonEmpty.filter(l => l.startsWith('DO NEXT:')).length, 1, 'exactly one DO NEXT line');

    // When EVERY matched item waits on the person, print NO DO NEXT line
    const onlyWaiting = runCli(root, ['brief', 'store', 'approval']).stdout;
    assert.match(onlyWaiting, /WAITING ON THE PERSON/);
    assert.doesNotMatch(onlyWaiting, /^DO NEXT:/m, `expected no DO NEXT when every match waits on the person:\n${onlyWaiting}`);
  });

  it('5. shadow regressions: skips generic tokens, host tags, base/same-minute commits, and unshown partial matches for DO NEXT', () => {
    const cfg = loadConfig(root);

    // Generic words/acronyms/series slugs/host tags/base commits must not falsely flag next as done
    runCli(root, [
      'item', 'open', 'Widget gallery polish',
      '--status', 'open', '--holder', 'lead',
      '--next', 'Built after their 10:00 note; nothing downloads after install; before and after pictures and JPEG export FINISHED (HX5 and HX6), Return-1 filed on app/next aabbcc112233',
    ]);
    setItemTimes(root, cfg, 'widget-gallery-polish', {updatedHoursAgo: 4});

    // Same-minute landing that the item itself already records must not flag next as done
    runCli(root, [
      'item', 'open', 'Widget gallery same minute',
      '--status', 'open', '--holder', 'lead',
      '--next', 'Built on 112233445566; next run smoke',
    ]);
    setItemTimes(root, cfg, 'widget-gallery-same-minute', {updatedHoursAgo: 2});
    const sameStamp = parseFrontMatter(readFileSync(join(root, 'records', 'work', 'widget-gallery-same-minute.md'), 'utf8')).meta.updated;

    // Unshown older partial match beyond --limit 2 must NOT become DO NEXT
    runCli(root, [
      'item', 'open', 'Old unrelated gallery note',
      '--status', 'open', '--holder', 'lead',
      '--next', 'Check old archive',
    ]);
    setItemTimes(root, cfg, 'old-unrelated-gallery-note', {updatedHoursAgo: 24});

    const landedPath = join(root, 'records', 'lanes', 'landed.tsv');
    mkdirSync(dirname(landedPath), {recursive: true});
    const recentStamp = nowInZone(cfg, new Date(Date.now() - 1 * 3600000)).stamp;
    writeFileSync(landedPath, [
      `${sameStamp}\tcore\tWidget build\t112233445566 landed\tcommit:112233445566@main`,
      `${recentStamp}\tcore\tOther HX6 JPEG job (base aabbcc112233)\tFINISHED Return-1 with their pictures\tcommit:deadbeef9999@main`,
    ].join('\n') + '\n');

    const out = runCli(root, ['brief', '--limit', '2', 'widget', 'gallery']).stdout;
    assert.doesNotMatch(out, /this item's next is done/, `generic/base/same-minute tokens must not falsely flag done:\n${out}`);
    assert.match(out, /^DO NEXT: widget-gallery-polish/m, `DO NEXT must pick from shown matches, not unshown older item:\n${out}`);
    assert.doesNotMatch(out, /^DO NEXT: old-unrelated-gallery-note/m);
  });

  it('6. bare lowercase slugs in next match LANDED title/proof only, never incidental outcome prose', () => {
    const cfg = loadConfig(root);

    // Item A mentions a subpath slug (capture-complete) in next; a later README landing only mentions it in outcome prose -> must NOT flag done
    runCli(root, [
      'item', 'open', 'Plugin peer range update',
      '--status', 'open', '--holder', 'lead',
      '--next', 'Every subpath the plugin imports (capture-complete, page-rects) is in the package. Run tests once 9.0.0 lands',
    ]);
    setItemTimes(root, cfg, 'plugin-peer-range-update', {updatedHoursAgo: 4});

    // Item B mentions a lane slug (site-merge) that DOES appear in a later LANDED title -> MUST still flag done
    runCli(root, [
      'item', 'open', 'Plugin release readiness',
      '--status', 'open', '--holder', 'lead',
      '--next', 'Push of fc84da8ed38 (site-merge, docs) running',
    ]);
    setItemTimes(root, cfg, 'plugin-release-readiness', {updatedHoursAgo: 4});

    const landedPath = join(root, 'records', 'lanes', 'landed.tsv');
    mkdirSync(dirname(landedPath), {recursive: true});
    const recentStamp = nowInZone(cfg, new Date(Date.now() - 1 * 3600000)).stamp;
    writeFileSync(landedPath, [
      `${recentStamp}\tcore\tREADME line 1 update\tREADME updated, capture-complete about 350 KB\tcommit:aaaaaaaaaaaa@main`,
      `${recentStamp}\tcore\tLane site-merge-1207 finished\tsearch pages on main\tcommit:bbbbbbbbbbbb@main`,
    ].join('\n') + '\n');

    const out = runCli(root, ['brief', 'plugin']).stdout;
    const lines = out.split('\n');
    const blockA = lines.slice(lines.findIndex(l => l.includes('plugin-peer-range-update')), lines.findIndex(l => l.includes('plugin-peer-range-update')) + 3).join('\n');
    const blockB = lines.slice(lines.findIndex(l => l.includes('plugin-release-readiness')), lines.findIndex(l => l.includes('plugin-release-readiness')) + 3).join('\n');
    assert.doesNotMatch(blockA, /this item's next is done/, `incidental slug mention in outcome must not flag done:\n${blockA}`);
    assert.match(blockB, /next names site-merge, which landed .* \(LANDED log\): this item's next is done/, `slug in LANDED title must still flag done:\n${blockB}`);
  });
});
