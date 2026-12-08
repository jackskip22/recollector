import {describe, it, beforeEach, afterEach} from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync, spawnSync} from 'node:child_process';
import {existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname, join, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {crc32, deflateRawSync} from 'node:zlib';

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
    cwd: root, timeout: 15000, encoding: 'utf8', env: TEST_ENV, input,
  });
  if (res.error) throw res.error;
  if (expectFail !== null) {
    assert.equal(res.status !== 0, expectFail, `${args.join(' ')}\nstdout:\n${res.stdout}\nstderr:\n${res.stderr}`);
  }
  return res;
}

function git(cwd, args) {
  return execFileSync('git', args, {cwd, env: TEST_ENV, timeout: 10000, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe']});
}

function makeZip(entries) {
  const locals = [];
  const centrals = [];
  let offset = 0;
  for (const [name, content] of Object.entries(entries)) {
    const nameBuf = Buffer.from(name, 'utf8');
    const raw = Buffer.isBuffer(content) ? content : Buffer.from(content, 'utf8');
    const comp = deflateRawSync(raw);
    const sum = crc32(raw) >>> 0;

    const lh = Buffer.alloc(30);
    lh.writeUInt32LE(0x04034b50, 0);
    lh.writeUInt16LE(20, 4);
    lh.writeUInt16LE(0, 6);
    lh.writeUInt16LE(8, 8);
    lh.writeUInt16LE(0, 10);
    lh.writeUInt16LE(0, 12);
    lh.writeUInt32LE(sum, 14);
    lh.writeUInt32LE(comp.length, 18);
    lh.writeUInt32LE(raw.length, 22);
    lh.writeUInt16LE(nameBuf.length, 26);
    lh.writeUInt16LE(0, 28);
    locals.push(lh, nameBuf, comp);

    const ch = Buffer.alloc(46);
    ch.writeUInt32LE(0x02014b50, 0);
    ch.writeUInt16LE(20, 4);
    ch.writeUInt16LE(20, 6);
    ch.writeUInt16LE(0, 8);
    ch.writeUInt16LE(8, 10);
    ch.writeUInt16LE(0, 12);
    ch.writeUInt16LE(0, 14);
    ch.writeUInt32LE(sum, 16);
    ch.writeUInt32LE(comp.length, 20);
    ch.writeUInt32LE(raw.length, 24);
    ch.writeUInt16LE(nameBuf.length, 28);
    ch.writeUInt16LE(0, 30);
    ch.writeUInt16LE(0, 32);
    ch.writeUInt16LE(0, 34);
    ch.writeUInt16LE(0, 36);
    ch.writeUInt32LE(0, 38);
    ch.writeUInt32LE(offset, 42);
    centrals.push(ch, nameBuf);

    offset += lh.length + nameBuf.length + comp.length;
  }
  const cdBuf = Buffer.concat(centrals);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(Object.keys(entries).length, 8);
  eocd.writeUInt16LE(Object.keys(entries).length, 10);
  eocd.writeUInt32LE(cdBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);
  return Buffer.concat([...locals, cdBuf, eocd]);
}

function makePatchFromCommits(repoRoot, baseRef, commitSpecs) {
  const scratch = mkdtempSync(join(tmpdir(), 'recollector2-mkpatch-'));
  try {
    git(repoRoot, ['worktree', 'add', '-q', '--detach', scratch, baseRef]);
    for (const spec of commitSpecs) {
      for (const [rel, body] of Object.entries(spec.files)) {
        const abs = join(scratch, rel);
        mkdirSync(dirname(abs), {recursive: true});
        writeFileSync(abs, body);
      }
      git(scratch, ['add', '-A']);
      git(scratch, ['-c', 'user.name=worker', '-c', 'user.email=w@example.test', 'commit', '-q', '-m', spec.message]);
    }
    const patchDir = join(scratch, '.patches');
    mkdirSync(patchDir, {recursive: true});
    git(scratch, ['format-patch', '-q', '-o', patchDir, `${baseRef}..HEAD`]);
    const files = {};
    for (let i = 1; i <= commitSpecs.length; i++) {
      const prefix = String(i).padStart(4, '0');
      const name = execFileSync('sh', ['-c', `ls "${patchDir}"/${prefix}-*.patch`], {encoding: 'utf8'}).trim().split('/').pop();
      files[name] = readFileSync(join(patchDir, name), 'utf8');
    }
    return files;
  } finally {
    try { git(repoRoot, ['worktree', 'remove', '--force', scratch]); } catch {}
    rmSync(scratch, {recursive: true, force: true});
  }
}

describe('Recollector 2.0 item 6a: recollector return', () => {
  let root, bare, workDir;

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'recollector2-return-test-'));
    bare = mkdtempSync(join(tmpdir(), 'recollector2-return-bare-'));
    workDir = mkdtempSync(join(tmpdir(), 'recollector2-return-zips-'));
    runCli(root, ['init', '--no-billing-guard']);
    writeFileSync(join(root, 'records', 'config.json'), JSON.stringify({
      timezone: 'UTC',
      tzLabel: 'UTC',
      mainBranches: ['main'],
    }, null, 2));
    mkdirSync(join(root, 'src'), {recursive: true});
    writeFileSync(join(root, 'src', 'app.js'), 'export const version = 1;\nexport function greet() { return "hi"; }\n');
    writeFileSync(join(root, 'README.md'), '# Widget Studio\n\nWidget Studio edits local files.\n');
    git(root, ['init', '-q', '-b', 'main']);
    git(root, ['add', '-A']);
    git(root, ['-c', 'user.name=lead', '-c', 'user.email=lead@example.test', 'commit', '-q', '-m', 'base commit']);
    git(bare, ['init', '-q', '--bare']);
    git(root, ['remote', 'add', 'origin', bare]);
    git(root, ['push', '-q', 'origin', 'HEAD:refs/heads/main']);
  });

  afterEach(() => {
    rmSync(root, {recursive: true, force: true});
    rmSync(bare, {recursive: true, force: true});
    rmSync(workDir, {recursive: true, force: true});
  });

  it('1. applies a return zip at the packet recorded base (ignoring a wrong base in REPORT.md), pushes branch, updates item, and prints unrun checks', () => {
    const packetBase = git(root, ['rev-parse', 'HEAD']).trim();

    // Advance main with an incompatible edit to src/app.js -> wrongSha
    writeFileSync(join(root, 'src', 'app.js'), 'export const version = 999;\nexport function hello() { return "conflict"; }\n');
    git(root, ['add', 'src/app.js']);
    git(root, ['-c', 'user.name=lead', '-c', 'user.email=lead@example.test', 'commit', '-q', '-m', 'later main commit']);
    const wrongBase = git(root, ['rev-parse', 'HEAD']).trim();

    // Open packet work item recording packetBase (just as `packets build --base` does)
    runCli(root, ['packets', 'build', 'PKT-BASE', '--base', packetBase, '--holder', 'worker-alpha']);

    // Build 2 patches against packetBase, but REPORT.md falsely names wrongBase
    const patches = makePatchFromCommits(root, packetBase, [
      {message: 'Update version to 2', files: {'src/app.js': 'export const version = 2;\nexport function greet() { return "hi"; }\n'}},
      {message: 'Add helper module', files: {'src/helper.js': 'export const ok = true;\n'}},
    ]);
    const report = [
      '# Return report',
      `Base: ${wrongBase}`,
      '',
      '## What was not checked',
      '- browser smoke test (no browser in sandbox)',
      '- installer checksum verify',
      '',
      '## Worth sharing',
      '- helper keeps bundle 200 B smaller',
    ].join('\n');

    const zipPath = join(workDir, 'PKT-BASE-return-1.zip');
    writeFileSync(zipPath, makeZip({...patches, 'REPORT.md': report}));

    const out = runCli(root, ['return', zipPath, 'PKT-BASE']).stdout;
    const todayCompact = new Date().toISOString().slice(0, 10).replaceAll('-', '');
    const expectedBranch = `carbon/pkt-base-return-${todayCompact}`;

    assert.match(out, new RegExp(expectedBranch));
    assert.match(out, /browser smoke test/);
    assert.match(out, /installer checksum verify/);

    // Verify pushed branch exists on origin and is rooted at packetBase (NOT wrongBase!)
    const remoteTip = git(bare, ['rev-parse', `refs/heads/${expectedBranch}`]).trim();
    assert.ok(/^[0-9a-f]{40}$/.test(remoteTip));
    const parents = git(bare, ['rev-list', '--reverse', `${packetBase}..${remoteTip}`]).trim().split('\n').filter(Boolean);
    assert.equal(parents.length, 2);
    assert.equal(git(bare, ['rev-parse', `${parents[0]}^`]).trim(), packetBase);

    // Commits credit the worker in a Return: trailer
    const commitMsg = git(bare, ['log', '-1', '--format=%B', remoteTip]);
    assert.match(commitMsg, /Return:.*PKT-BASE.*worker-alpha/i);

    // Packet item is updated with the return branch
    const itemText = readFileSync(join(root, 'records', 'work', 'packet-pkt-base.md'), 'utf8');
    assert.match(itemText, new RegExp(expectedBranch));
  });

  it('2. runs config.returns.checks (including perPackage), records check failure on the item, and still completes filing', () => {
    const packetBase = git(root, ['rev-parse', 'HEAD']).trim();
    mkdirSync(join(root, 'packages', 'widget'), {recursive: true});
    writeFileSync(join(root, 'packages', 'widget', 'package.json'), JSON.stringify({name: 'widget-pkg', version: '1.0.0'}));
    writeFileSync(join(root, 'packages', 'widget', 'index.js'), 'export const x = 1;\n');
    git(root, ['add', 'packages']);
    git(root, ['-c', 'user.name=lead', '-c', 'user.email=lead@example.test', 'commit', '-q', '-m', 'add widget package']);
    const pkgBase = git(root, ['rev-parse', 'HEAD']).trim();

    writeFileSync(join(root, 'records', 'config.json'), JSON.stringify({
      timezone: 'UTC',
      tzLabel: 'UTC',
      mainBranches: ['main'],
      returns: {
        checks: [
          {name: 'eslint', cmd: `${JSON.stringify(process.execPath)} -e "console.error('3 eslint errors in packages/widget/index.js'); process.exit(1)"`},
          {name: 'pkg-smoke', perPackage: true, cmd: `${JSON.stringify(process.execPath)} -e "const p=require('./package.json'); console.log('PASS pkg ' + p.name)"`},
        ],
      },
    }, null, 2));

    runCli(root, ['packets', 'build', 'PKT-LINT', '--base', pkgBase, '--holder', 'worker-beta']);

    const patches = makePatchFromCommits(root, pkgBase, [
      {message: 'Edit widget index', files: {'packages/widget/index.js': 'export const x = 2;\n'}},
    ]);
    const zipPath = join(workDir, 'PKT-LINT-return-1.zip');
    writeFileSync(zipPath, makeZip({...patches, 'REPORT.md': '# Report\nAll unit tests ran.\n'}));

    // Filing MUST complete with exit 0 even though eslint check failed
    const out = runCli(root, ['return', zipPath, 'PKT-LINT']).stdout;
    assert.match(out, /CHECK FAIL eslint/i);
    assert.match(out, /CHECK PASS pkg-smoke/i);

    const todayCompact = new Date().toISOString().slice(0, 10).replaceAll('-', '');
    const expectedBranch = `carbon/pkt-lint-return-${todayCompact}`;
    assert.ok(git(bare, ['rev-parse', '--verify', `refs/heads/${expectedBranch}`]).trim());

    // Failure result is recorded on the packet work item
    const itemText = readFileSync(join(root, 'records', 'work', 'packet-pkt-lint.md'), 'utf8');
    assert.match(itemText, /eslint/i);
    assert.match(itemText, /fail/i);
    assert.match(itemText, new RegExp(expectedBranch));
    assert.notEqual(packetBase, pkgBase);
  });

  it('3. checks changed public files for decided exact wording and prints DECIDED LINE NOT USED when missing', () => {
    const base = git(root, ['rev-parse', 'HEAD']).trim();
    const cite = runCli(root, ['word', 'For Widget Studio write Edit offline in one tiny file and Nothing ever leaves your device.']).stdout.match(/recorded (\S+)/)[1];

    // Decision A: title holds quoted exact line
    runCli(root, ['decide', 'Widget Studio tagline: "Edit offline in one tiny file"', '--topics', 'widget-studio', '--words', cite]);
    // Decision B: --spec line marked exact
    runCli(root, ['decide', 'Widget Studio exact privacy line', '--spec', 'widget-studio', '--topics', 'exact', '--words', cite, '--body', 'exact: "Nothing ever leaves your device."']);
    // Decision C: No: choice decision (must NOT trigger DECIDED LINE NOT USED)
    runCli(root, ['decide', '--chose', 'Widget Studio', '--not', 'Widget Cloud', '--words', cite]);
    // Decision D: unrelated product (must NOT trigger)
    runCli(root, ['decide', 'Other Product tagline: "Completely unrelated slogan"', '--topics', 'other-product', '--words', cite]);

    runCli(root, ['packets', 'build', 'PKT-README', '--base', base, '--holder', 'worker-gamma']);
    const badPatches = makePatchFromCommits(root, base, [
      {message: 'Rewrite README with old wording', files: {'README.md': '# Widget Studio\n\nWidget Studio edits documents in your browser.\n'}},
    ]);
    const badZip = join(workDir, 'PKT-README-return-1.zip');
    writeFileSync(badZip, makeZip(badPatches));

    const badOut = runCli(root, ['return', badZip, 'PKT-README']).stdout;
    assert.match(badOut, /DECIDED LINE NOT USED: Edit offline in one tiny file \(widget-studio-tagline-edit-offline-in-one-tiny-file\)/);
    assert.match(badOut, /DECIDED LINE NOT USED: Nothing ever leaves your device\. \(widget-studio-exact-privacy-line\)/);
    assert.doesNotMatch(badOut, /Completely unrelated slogan/);
    assert.doesNotMatch(badOut, /Widget Cloud/);

    // When the changed README includes both decided exact lines, DECIDED LINE NOT USED is NOT printed
    runCli(root, ['packets', 'build', 'PKT-README-OK', '--base', base, '--holder', 'worker-gamma']);
    const goodPatches = makePatchFromCommits(root, base, [
      {message: 'Update README with decided lines', files: {'README.md': '# Widget Studio\n\nEdit offline in one tiny file. Nothing ever leaves your device.\n'}},
    ]);
    const goodZip = join(workDir, 'PKT-README-OK-return-1.zip');
    writeFileSync(goodZip, makeZip(goodPatches));

    const goodOut = runCli(root, ['return', goodZip, 'PKT-README-OK']).stdout;
    assert.doesNotMatch(goodOut, /DECIDED LINE NOT USED/);
  });

  it('4. supports text returns, increments branch suffix on second filing, and enforces allowedPaths', () => {
    const base = git(root, ['rev-parse', 'HEAD']).trim();
    runCli(root, ['packets', 'build', 'PKT-TEXT', '--base', base, '--holder', 'worker-delta']);

    const patches1 = makePatchFromCommits(root, base, [
      {message: 'Text return commit 1', files: {'src/app.js': 'export const version = 10;\nexport function greet() { return "hi"; }\n'}},
    ]);
    const text1 = join(workDir, 'reply1.md');
    writeFileSync(text1, [
      '# Reply',
      '',
      '```patch',
      Object.values(patches1)[0].trim(),
      '```',
      '',
      '## Not run',
      '- integration tests skipped',
    ].join('\n'));

    const out1 = runCli(root, ['return', text1, 'PKT-TEXT']).stdout;
    const todayCompact = new Date().toISOString().slice(0, 10).replaceAll('-', '');
    const br1 = `carbon/pkt-text-return-${todayCompact}`;
    assert.match(out1, new RegExp(br1));
    assert.match(out1, /integration tests skipped/);

    // Second different return on same day increments branch to -2
    const patches2 = makePatchFromCommits(root, base, [
      {message: 'Text return commit 2', files: {'src/app.js': 'export const version = 20;\nexport function greet() { return "hi"; }\n'}},
    ]);
    const text2 = join(workDir, 'reply2.md');
    writeFileSync(text2, '```patch\n' + Object.values(patches2)[0].trim() + '\n```\n');
    const out2 = runCli(root, ['return', text2, 'PKT-TEXT']).stdout;
    assert.match(out2, new RegExp(`${br1}-2`));
    assert.ok(git(bare, ['rev-parse', '--verify', `refs/heads/${br1}-2`]).trim());

    // Path outside configured allowedPaths is refused
    writeFileSync(join(root, 'records', 'config.json'), JSON.stringify({
      timezone: 'UTC',
      tzLabel: 'UTC',
      mainBranches: ['main'],
      returns: {allowedPaths: ['src/']},
    }, null, 2));
    const badPathPatches = makePatchFromCommits(root, base, [
      {message: 'Disallowed file', files: {'outside/secret.txt': 'nope\n'}},
    ]);
    const badPathZip = join(workDir, 'bad-path.zip');
    writeFileSync(badPathZip, makeZip(badPathPatches));
    const failRes = runCli(root, ['return', badPathZip, 'PKT-BADPATH', '--base', base], {expectFail: true});
    assert.match(failRes.stderr, /outside/i);
    assert.ok(!existsSync(join(root, 'outside', 'secret.txt')));

    // Patch that does not apply on base stops filing cleanly without pushing
    const brokenPatch = join(workDir, 'broken.patch');
    writeFileSync(brokenPatch, [
      'diff --git a/src/app.js b/src/app.js',
      '--- a/src/app.js',
      '+++ b/src/app.js',
      '@@ -1,2 +1,2 @@',
      '-export const version = 9999;',
      '+export const version = 10000;',
      ' export function nonexistent() {}',
      '',
    ].join('\n'));
    const badApply = runCli(root, ['return', brokenPatch, 'PKT-BROKEN', '--base', base], {expectFail: true});
    assert.match(badApply.stderr, /does not apply/i);
  });
});
