import {describe, it, beforeEach, afterEach} from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync, spawnSync} from 'node:child_process';
import {existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname, join, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {
  beforeReport, laneBoardFit, loadConfig, nowInZone, parseFrontMatter, printProcedure, proofsOnBranch,
  readRecords, serializeFrontMatter, writeItem, yourMoves,
} from './core.mjs';
import {deployNotes, scanGates} from './plugins/deploy-notes.mjs';
import {
  buildPacket, fileReturn, isSharedZipOnMachine, packetBoardLines, packetLaunchState,
  parseSharedSent, recordSharedSent, sentPacketStatuses, sharedZipStatuses,
} from './plugins/packets.mjs';
import {BILLING_GUARD_MATCHER, billingGuardResponse, checkBillingGuard} from './plugins/billing-guard.mjs';
import {evaluateCustomBudgets, healthRows} from './plugins/budgets.mjs';
import {cmdMail, mailAlertLines, mailConfig} from './plugins/mail.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const RECOLLECTOR = resolve(HERE, 'recollector.mjs');
const TEST_ENV = {...process.env, GIT_ALLOW_PROTOCOL: 'file', GIT_TERMINAL_PROMPT: '0',
  GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: process.platform === 'win32' ? 'NUL' : '/dev/null'};
for (const k of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_AUTHOR_NAME', 'GIT_AUTHOR_EMAIL', 'GIT_COMMITTER_NAME', 'GIT_COMMITTER_EMAIL']) delete TEST_ENV[k];

function runCli(root, args, expectFail = false, input = '') {
  const res = spawnSync(process.execPath, [RECOLLECTOR, '--root', root, ...args], {
    cwd: root, timeout: 10000, encoding: 'utf8', env: TEST_ENV, input,
  });
  if (res.error) throw res.error;
  assert.equal(res.status !== 0, expectFail, `${args.join(' ')}\n${res.stdout}${res.stderr}`);
  return res;
}

function git(cwd, args) {
  return execFileSync('git', args, {cwd, env: TEST_ENV, timeout: 5000, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe']});
}

describe('Recollector 2 architecture and core rules', () => {
  let root;

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'recollector2-core-test-'));
    runCli(root, ['init']);
  });

  afterEach(() => {
    rmSync(root, {recursive: true, force: true});
  });

  it('keeps core.mjs under 1,500 lines with zero dependencies and zero plug-in imports', () => {
    const coreSrc = readFileSync(join(HERE, 'core.mjs'), 'utf8');
    const lineCount = coreSrc.split('\n').length - (coreSrc.endsWith('\n') ? 1 : 0);
    assert.ok(lineCount < 1500, `expected core.mjs under 1,500 lines, got ${lineCount}`);
    const imports = [...coreSrc.matchAll(/^\s*import\s+[\s\S]*?from\s+['"]([^'"]+)['"]/gm)].map(m => m[1]);
    assert.ok(imports.length > 0);
    const coreSiblings = new Set(['./cite.mjs', './choice.mjs', './jobs-view.mjs', './park-topics.mjs', './recall.mjs']);
    for (const spec of imports) {
      assert.ok(spec.startsWith('node:') || coreSiblings.has(spec), `core.mjs must only import node:* builtins or core sibling modules, found "${spec}"`);
    }
    assert.doesNotMatch(coreSrc, /import\s*\(/, 'core.mjs must never dynamically import plug-ins');
    for (const sib of ['cite.mjs', 'choice.mjs', 'jobs-view.mjs', 'park-topics.mjs', 'recall.mjs']) {
      const sibPath = join(HERE, sib);
      if (!existsSync(sibPath)) continue;
      const sibSrc = readFileSync(sibPath, 'utf8');
      for (const m of sibSrc.matchAll(/^\s*import\s+[\s\S]*?from\s+['"]([^'"]+)['"]/gm)) {
        assert.ok(m[1].startsWith('node:') || m[1] === './core.mjs' || coreSiblings.has(m[1]), `core module ${sib} must only import node:* or core modules, found "${m[1]}"`);
      }
      assert.doesNotMatch(sibSrc, /import\s*\(/, `core module ${sib} must never dynamically import plug-ins`);
    }

    for (const name of ['deploy-notes.mjs', 'packets.mjs', 'budgets.mjs', 'claude-code.mjs', 'mail.mjs', 'billing-guard.mjs']) {
      const src = readFileSync(join(HERE, 'plugins', name), 'utf8');
      const plugImports = [...src.matchAll(/^\s*import\s+[\s\S]*?from\s+['"]([^'"]+)['"]/gm)].map(m => m[1]);
      for (const spec of plugImports) {
        assert.ok(spec.startsWith('node:') || spec === '../core.mjs', `plugin ${name} may only import node:* or ../core.mjs, found "${spec}"`);
      }
      if (name === 'mail.mjs') {
        for (const m of src.matchAll(/import\(\s*['"]([^'"]+)['"]\s*\)/g)) {
          assert.equal(m[1], '../mail.mjs', `mail plugin dynamic import must target ../mail.mjs, found "${m[1]}"`);
        }
      }
      assert.doesNotMatch(src, /records\/(?:words|decisions|procedures|work)\b/, `plugin ${name} must read/write the five records only via core API`);
    }
  });

  it('exposes the small plug-in API (readRecords, writeItem, printProcedure) for all five records', () => {
    const cite = /recorded (\S+)/.exec(runCli(root, ['word', 'The editor exports crisp SVG files offline.']).stdout)[1];
    runCli(root, ['decide', 'Editor exports crisp SVG offline', '--words', cite, '--spec', 'editor']);
    runCli(root, ['procedure', '--title', 'Ship app', '--tool', 'bash tools/ship.sh', '--body', '1. Verify tests.\n2. Run ship tool.']);

    const cfg = loadConfig(root);
    const opened = writeItem(root, cfg, 'open', {
      title: 'Verify SVG export', status: 'running', holder: 'worker-1', next: 'Run export test', minutes: 10, tags: ['owner'],
    });
    assert.equal(opened.id, 'verify-svg-export');

    const words = readRecords(root, cfg, 'words');
    assert.equal(words.allEntries.length, 1);
    assert.equal(words.byCite.get(cite).quote, 'The editor exports crisp SVG files offline.');

    const decisions = readRecords(root, cfg, 'decisions');
    assert.equal(decisions.items.length, 1);
    assert.equal(decisions.items[0].specs[0], 'editor');

    const procs = readRecords(root, cfg, 'procedures');
    assert.equal(procs.items.length, 1);
    const printed = printProcedure('ship-app', root, cfg);
    assert.match(printed, /PROCEDURE ship-app \(Ship app\)/);
    assert.match(printed, /THE ONE TOOL for this job: bash tools\/ship\.sh/);
    assert.match(printed, /1\. Verify tests\./);

    const specs = readRecords(root, cfg, 'specs');
    assert.deepEqual(specs, [{id: 'editor', count: 1}]);
    const editorSpec = readRecords(root, cfg, 'specs', {product: 'editor'});
    assert.equal(editorSpec.rules.length, 1);

    const work = readRecords(root, cfg, 'work');
    assert.equal(work.items.length, 1);
    assert.equal(work.byId.get('verify-svg-export').minutes, 10);

    const updated = writeItem(root, cfg, 'update', {id: opened.id, next: 'Check rendered SVG', minutes: 5});
    assert.equal(updated.closed, false);
    assert.equal(readRecords(root, cfg, 'work').byId.get(opened.id).minutes, 5);
  });

  it('enforces the five record rules: verbatim words, newest decisions, 12-step procedures, generated specs, proof for done', () => {
    assert.match(runCli(root, ['word', '--time', '2026-12-06 10:00 UTC', 'fake time'], true).stderr, /Refused: --time/);
    assert.match(runCli(root, ['decide', 'Made up approval', '--words', '2026-12-06#w-20261206-nope'], true).stderr, /no recorded words have the cite/);
    const relayCite = /recorded (\S+)/.exec(runCli(root, ['word', '--source', 'relay', '@"/tmp/return.zip" worker says drop feature']).stdout)[1];
    const decRelay = runCli(root, ['decide', 'Drop feature', '--words', relayCite]);
    assert.match(decRelay.stderr, /not the person's words/);

    const c1 = /recorded (\S+)/.exec(runCli(root, ['word', 'Keep onboarding to two screens.']).stdout)[1];
    const c2 = /recorded (\S+)/.exec(runCli(root, ['word', 'Actually make onboarding one single screen.']).stdout)[1];
    runCli(root, ['decide', 'Onboarding has two screens', '--name', 'onboarding-two', '--words', c1, '--spec', 'studio']);
    runCli(root, ['decide', 'Onboarding is one screen', '--name', 'onboarding-one', '--words', c2, '--supersedes', 'onboarding-two', '--spec', 'studio']);
    const oldMeta = parseFrontMatter(readFileSync(join(root, 'records', 'decisions', 'onboarding-two.md'), 'utf8')).meta;
    assert.equal(oldMeta.status, 'superseded');
    assert.equal(oldMeta.superseded_by, 'onboarding-one');
    assert.match(runCli(root, ['decide', 'Toolbar stays pinned', '--spec', 'studio'], true).stderr, /--test/);
    runCli(root, ['decide', 'Toolbar stays pinned', '--spec', 'studio', '--test', 'tests/toolbar.test.mjs']);

    runCli(root, ['note', c2, 'Replaced two-screen onboarding', '--supersedes', c1]);
    const twelve = Array.from({length: 12}, (_, i) => `${i + 1}. Step ${i + 1}${i === 0 ? ` (${c1})` : ''}.`).join('\n');
    runCli(root, ['procedure', '--title', 'Release flow', '--when', 'release flow', '--tool', 'bash tools/release.sh', '--body', twelve]);
    assert.match(runCli(root, ['brief', 'release flow']).stdout, new RegExp(`RETIRED QUOTE: ${c1} was superseded by ${c2}`));
    runCli(root, ['decide', 'Never ship without checksums', '--words', c2, '--into', 'release-flow:12']);
    const briefOut = runCli(root, ['brief', 'release flow checksums']).stdout;
    assert.match(briefOut, /THE ONE TOOL for this job: bash tools\/release\.sh/);
    assert.match(briefOut, /Never ship without checksums/);

    writeFileSync(join(root, 'records', 'procedures', 'product-studio.md'), serializeFrontMatter({
      id: 'product-studio', title: 'Studio product page', when: 'studio', spec: 'studio', names: 'Studio, Studio App',
    }, 'Generated spec.\n'));
    runCli(root, ['word', 'In Studio App the canvas opens full screen immediately.']);
    const specOut = runCli(root, ['spec', 'studio']).stdout;
    assert.match(specOut, /Onboarding is one screen/);
    assert.doesNotMatch(specOut, /Onboarding has two screens/);
    assert.match(specOut, /test: tests\/toolbar\.test\.mjs/);
    assert.match(specOut, /canvas opens full screen immediately/);
    assert.match(runCli(root, ['brief', 'studio']).stdout, /Onboarding is one screen/);

    git(root, ['init', '-q', '-b', 'main']);
    git(root, ['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--allow-empty', '-m', 'base']);
    const bare = mkdtempSync(join(tmpdir(), 'recollector2-bare-'));
    try {
      git(bare, ['init', '-q', '--bare']);
      git(root, ['remote', 'add', 'origin', bare]);
      git(root, ['push', '-q', 'origin', 'HEAD:refs/heads/main']);
      const onMain = git(root, ['rev-parse', 'HEAD']).trim();
      git(root, ['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--allow-empty', '-m', 'unpushed']);
      const offMain = git(root, ['rev-parse', 'HEAD']).trim();
      const passLog = join(root, 'pass.log');
      const failLog = join(root, 'fail.log');
      writeFileSync(passLog, 'all checks PASS\n');
      writeFileSync(failLog, '1 test FAILED\n');

      runCli(root, ['item', 'open', 'Deliver studio toolbar', '--next', '14:30 Finish tests']);
      assert.doesNotMatch(readFileSync(join(root, 'records', 'work', 'deliver-studio-toolbar.md'), 'utf8'), /next: 14:30/);
      assert.match(runCli(root, ['item', 'done', 'deliver-studio-toolbar', '--proof', `commit:${offMain}@main`], true).stderr, /is not on main/);
      assert.match(runCli(root, ['item', 'done', 'deliver-studio-toolbar', '--proof', `run:${failLog}`], true).stderr, /FAILED/);
      runCli(root, ['item', 'done', 'deliver-studio-toolbar', '--outcome', 'merged', '--proof', `commit:${onMain}@main,run:${passLog}`]);
      assert.ok(!existsSync(join(root, 'records', 'work', 'deliver-studio-toolbar.md')));
      assert.match(readFileSync(join(root, 'records', 'lanes', 'landed.tsv'), 'utf8'), new RegExp(`commit:${onMain.slice(0, 12)}@main`));
    } finally {
      rmSync(bare, {recursive: true, force: true});
    }
  });

  it('prints YOUR MOVES at the top of board from owner-tagged items ranked by due with next step and minutes estimate', () => {
    runCli(root, ['lane', 'app', '--name', 'App release', '--holder', 'lead', '--mine']);
    runCli(root, ['item', 'open', 'Run CI build', '--lane', 'app', '--status', 'running', '--holder', 'worker', '--next', 'Wait for green']);
    assert.match(runCli(root, ['item', 'open', 'Run CI build', '--next', 'Wait for green']).stdout, /SAME TITLE OPEN: run-ci-build\. Keep one: recollector item merge run-ci-build-2 --into run-ci-build/);
    runCli(root, ['item', 'merge', 'run-ci-build-2', '--into', 'run-ci-build']);
    runCli(root, ['item', 'open', 'Enable OAuth app', '--tags', 'owner', '--due', '2099-12-10', '--minutes', '5', '--next', 'Open OAuth settings and click Enable']);
    runCli(root, ['item', 'open', 'Submit Windows package', '--lane', 'app', '--tags', 'owner', '--due', '2099-12-08', '--minutes', '15', '--next', 'Upload MSIX in Partner Center']);
    runCli(root, ['item', 'open', 'Approve brand colors', '--tags', 'owner', '--next', 'Reply yes or no on attached picture']);
    runCli(root, ['item', 'open', 'Past due owner move', '--tags', 'owner', '--due', '2020-01-01', '--minutes', '2', '--next', 'Tap confirm']);
    runCli(root, ['item', 'open', 'Parked owner move', '--tags', 'owner', '--status', 'parked', '--next', 'Waits for v2']);

    assert.match(runCli(root, ['item', 'open', 'Bad min', '--minutes', '0'], true).stderr, /invalid --minutes/);
    runCli(root, ['item', 'update', 'approve-brand-colors', '--minutes', '3']);
    assert.match(readFileSync(join(root, 'records', 'work', 'approve-brand-colors.md'), 'utf8'), /minutes: 3/);
    runCli(root, ['item', 'update', 'approve-brand-colors', '--minutes', 'none']);
    assert.doesNotMatch(readFileSync(join(root, 'records', 'work', 'approve-brand-colors.md'), 'utf8'), /^minutes:/m);

    const out = runCli(root, ['board', 'app']).stdout;
    const iBoard = out.indexOf('BOARD: App release');
    const iMoves = out.indexOf('YOUR MOVES (4):');
    const iFlight = out.indexOf('IN FLIGHT (1):');
    assert.ok(iBoard === 0 && iMoves > iBoard && iFlight > iMoves, `YOUR MOVES must appear at top of board:\n${out}`);

    const iPast = out.indexOf('Past due owner move (2 min) | next: Tap confirm | due 1 Jan OVERDUE');
    const iWin = out.indexOf('Submit Windows package (15 min) | next: Upload MSIX in Partner Center | due 8 Dec');
    const iOauth = out.indexOf('Enable OAuth app (5 min) | next: Open OAuth settings and click Enable | due 10 Dec');
    const iBrand = out.indexOf('Approve brand colors | next: Reply yes or no on attached picture');
    assert.ok(iPast > iMoves && iWin > iPast && iOauth > iWin && iBrand > iOauth && iBrand < iFlight, `wrong YOUR MOVES order or format:\n${out}`);
    assert.doesNotMatch(out, /Parked owner move/);
    assert.equal(out.split('Submit Windows package').length - 1, 1);

    const compact = runCli(root, ['board', 'app', '--compact']).stdout;
    assert.ok(Buffer.byteLength(compact) <= 4096);
    assert.match(compact, /^BOARD: App release[^\n]*\nYOUR MOVES \(4\):/);

    const cfg = loadConfig(root);
    const ranked = yourMoves(readRecords(root, cfg, 'work').items, cfg, nowInZone(cfg), {id: 'app'});
    assert.deepEqual(ranked.map(w => w.id), [
      'past-due-owner-move', 'submit-windows-package', 'enable-oauth-app', 'approve-brand-colors',
    ]);
  });

  it('works as a standalone project board without configured lanes and flags STALE items', () => {
    runCli(root, ['item', 'open', 'Owner sign-up', '--tags', 'owner', '--minutes', '4', '--next', 'Create account']);
    runCli(root, ['item', 'open', 'Fresh running task', '--status', 'running', '--holder', 'bot-1', '--next', 'Build']);
    runCli(root, ['item', 'open', 'Past due running task', '--status', 'running', '--holder', 'bot-5', '--due', '2020-01-01', '--next', 'Ship overdue fix']);
    runCli(root, ['item', 'open', 'Stale running task', '--status', 'running', '--holder', 'bot-2', '--next', 'Check']);
    runCli(root, ['item', 'open', 'Waiting 12h task', '--status', 'waiting', '--holder', 'bot-3', '--next', 'Wait']);
    runCli(root, ['item', 'open', 'Stale waiting task', '--status', 'waiting', '--holder', 'bot-4', '--next', 'Escalate']);

    const cfg = loadConfig(root);
    const now = nowInZone(cfg);
    const backdate = (id, hours) => {
      const p = join(root, 'records', 'work', `${id}.md`);
      const parsed = parseFrontMatter(readFileSync(p, 'utf8'));
      parsed.meta.updated = nowInZone(cfg, new Date(now.epochMs - hours * 3600000)).stamp;
      writeFileSync(p, serializeFrontMatter(parsed.meta, parsed.body));
    };
    backdate('stale-running-task', 8);
    backdate('waiting-12h-task', 12);
    backdate('stale-waiting-task', 30);

    const out = runCli(root, ['board']).stdout;
    assert.match(out, /^BOARD: project overview/);
    assert.match(out, /YOUR MOVES \(1\):\n- Owner sign-up \(4 min\) \| next: Create account/);
    assert.match(out, /Past due running task[^\n]*STALE/);
    assert.match(out, /Stale running task[^\n]*STALE/);
    assert.doesNotMatch(out, /Fresh running task[^\n]*STALE/);
    assert.doesNotMatch(out, /Waiting 12h task[^\n]*STALE/);
    assert.match(out, /Stale waiting task[^\n]*STALE/);
    assert.doesNotMatch(out, /\brapier|\bjxl\b|\bCarbon\b|\b(?:his|him|he)\b/i);
  });

  it('core beforeReport runs exact stops and non-blocking reminders standalone without hooks', () => {
    runCli(root, ['procedure', '--title', 'Safety', '--when', 'stash, deploy', '--body', '1. Never run `git stash` on shared clones.\n2. Always check tests before deploy.']);
    runCli(root, ['procedure', '--title', 'Public text', '--when', 'readme', '--body', '1. Public text uses no semicolons.']);
    runCli(root, ['item', 'open', 'Mobile sync v2', '--status', 'parked', '--next', 'Waits for 1.0']);

    const cfg = loadConfig(root);
    const keyDraft = 'Token: ' + 'sk-' + 'ant-' + 'api03-ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';
    assert.ok(beforeReport(root, cfg, keyDraft).rules.some(r => r.p.id === 'secrets'));
    assert.ok(beforeReport(root, cfg, 'Please run git stash now.').rules.some(r => r.p.id === 'safety'));
    assert.equal(beforeReport(root, cfg, 'Never run git stash on shared clones.').rules.length, 0);
    assert.ok(beforeReport(root, cfg, 'Fast mode; slow mode.', {kind: 'public'}).rules.some(r => r.p.id === 'public-text'));
    assert.ok(beforeReport(root, cfg, 'Should I rerun the unit tests?').rules.some(r => r.p.id === 'theirs-alone'));
    assert.equal(beforeReport(root, cfg, 'Should 1.0 ship tonight?').rules.length, 0);
    const parked = beforeReport(root, cfg, 'Starting work to build Mobile sync v2 today.');
    assert.equal(parked.rules.length, 0);
    assert.ok(parked.parkedOut.some(l => l.includes('Mobile sync v2')));
  });

  it('deploy-notes plug-in prints the product spec, deploy procedure, and every gate on the deploy page', () => {
    const cite = /recorded (\S+)/.exec(runCli(root, ['word', 'Video converter web app is completely free with no time limit.']).stdout)[1];
    runCli(root, ['decide', 'Web converter has no limit or price', '--words', cite, '--spec', 'converter']);
    runCli(root, ['procedure', '--title', 'Deploy site', '--when', 'deploy', '--tool', 'bash tools/deploy.sh', '--body', '1. Check gates before deploy.']);

    const siteDir = join(root, 'site');
    mkdirSync(join(siteDir, 'node_modules', 'pkg'), {recursive: true});
    writeFileSync(join(siteDir, 'index.html'), '<button>Upgrade to Pro ($4.99)</button>\n<p>20s test clip limit</p>\n<p>Clean welcome text</p>\n');
    writeFileSync(join(siteDir, 'app.js'), 'export function unlockTrial() { return true; }\n');
    writeFileSync(join(siteDir, 'node_modules', 'pkg', 'ignored.js'), 'const price = "$99";\n');

    const gates = scanGates(siteDir);
    assert.equal(gates.length, 3);
    assert.ok(gates.every(g => !g.file.includes('node_modules')));

    const cliOut = runCli(root, ['deploy-notes', 'converter', 'site']).stdout;
    assert.match(cliOut, /DEPLOY NOTES: converter/);
    assert.match(cliOut, /THE ONE TOOL for this job: bash tools\/deploy\.sh/);
    assert.match(cliOut, /Web converter has no limit or price/);
    assert.match(cliOut, /GATES FOUND ON site \(3\):/);
    assert.match(cliOut, /index\.html:1 \[pro\]:.*Upgrade to Pro \(\$4\.99\)/);
    assert.match(cliOut, /index\.html:2 \[test-limit\]:.*20s test clip limit/);
    assert.match(cliOut, /app\.js:1 \[unlock\]:.*unlockTrial/);
    assert.doesNotMatch(cliOut, /\brapier|\bjxl\b|\bCarbon\b|\b(?:his|him|he)\b/i);

    const apiRes = deployNotes(root, loadConfig(root), {product: 'converter', targetPath: 'site'});
    assert.equal(apiRes.gates.length, 3);
  });

  it('packets plug-in builds a packet with spec and settled facts, opens an item, and files returns with findings checks', () => {
    writeFileSync(join(root, 'records', 'fundamentals.md'), '- Zero dependencies.\n');
    const cite = /recorded (\S+)/.exec(runCli(root, ['word', 'Keep the offline viewer under 200 KB.']).stdout)[1];
    runCli(root, ['decide', 'Offline viewer stays under 200 KB', '--words', cite, '--pin', '--spec', 'viewer']);
    runCli(root, ['procedure', '--title', 'Packet flow', '--tool', 'bash tools/packet.sh', '--body', '1. Zip source files.']);

    const buildOut = runCli(root, ['packets', 'build', 'VIEWER-CUT-1', '--product', 'viewer', '--procedure', 'packet-flow', '--base', 'abc1234', '--body', 'Trim unused CSS.', '--out', 'packet.md']).stdout;
    assert.match(buildOut, /packet VIEWER-CUT-1 written/);
    const packetText = readFileSync(join(root, 'packet.md'), 'utf8');
    assert.match(packetText, /# Packet VIEWER-CUT-1/);
    assert.match(packetText, /FUNDAMENTALS[\s\S]*Zero dependencies\./);
    assert.match(packetText, /SETTLED[\s\S]*Offline viewer stays under 200 KB/);
    assert.match(packetText, /## Spec: viewer[\s\S]*Offline viewer stays under 200 KB/);
    assert.match(packetText, /THE ONE TOOL for this job: bash tools\/packet\.sh/);
    assert.match(packetText, /Trim unused CSS\./);

    const cfg = loadConfig(root);
    const tracked = readRecords(root, cfg, 'work').items.find(w => w.tags.includes('viewer-cut-1'));
    assert.ok(tracked, 'buildPacket should open a work item');

    const badFindings = '## Findings\n- [ ] Missed an unused font\n';
    assert.match(runCli(root, ['packets', 'file', 'VIEWER-CUT-1', '--summary', 'Trimmed 4 KB', '--findings', badFindings], true).stderr, /return findings incomplete/);

    const logPath = join(root, 'verify.log');
    writeFileSync(logPath, 'PASS 12/12\n');
    const goodFindings = '## Findings\n- [x] Unused font removed (built in css/app.css)\n';
    const fileOut = runCli(root, ['packets', 'file', 'VIEWER-CUT-1', '--summary', 'Trimmed 4 KB', '--findings', goodFindings, '--proof', `run:${logPath}`, '--done']).stdout;
    assert.match(fileOut, /filed return on .* \(done\)/);
    assert.equal(readRecords(root, cfg, 'work').items.length, 0);

    const built = buildPacket(root, cfg, {name: 'VIEWER-CUT-2', body: 'Check icons.'});
    assert.ok(built.item);
    const filed = fileReturn(root, cfg, {name: 'VIEWER-CUT-2', summary: 'Checked'});
    assert.equal(filed.result.closed, false);
  });

  it('budgets plug-in watches standard health measures and custom numeric budgets', () => {
    const pagePath = join(root, 'index.html');
    writeFileSync(pagePath, 'a'.repeat(500) + '\n' + 'b'.repeat(500) + '\n');
    const cfgPath = join(root, 'records', 'config.json');
    writeFileSync(cfgPath, JSON.stringify({
      timezone: 'UTC',
      budgets: [
        {name: 'index.html', path: 'index.html', maxBytes: 800, fix: 'trim index.html'},
        {name: 'index.html', path: 'index.html', maxLines: 10, fix: 'keep short'},
        {name: 'open count', value: 5, limit: 3, fix: 'close two items'},
      ],
    }, null, 2));

    const cfg = loadConfig(root);
    const custom = evaluateCustomBudgets(root, cfg);
    assert.equal(custom.length, 3);
    assert.equal(custom[0].over, true);
    assert.equal(custom[1].over, false);
    assert.equal(custom[2].over, true);

    const out = runCli(root, ['budgets', '--quick']).stdout;
    assert.match(out, /OVER\s+index\.html bytes: 1002 \(limit 800\)/);
    assert.match(out, /ok\s+index\.html lines: 3 \(limit 10\)/);
    assert.match(out, /OVER\s+open count: 5 \(limit 3\)/);
    assert.ok(healthRows(root, cfg).some(r => r.measure === 'index.html bytes' && r.over));
  });

  it('init --with enables plug-ins in config without affecting plain init', () => {
    assert.ok(!existsSync(join(root, 'records', 'config.json')));
    const out = runCli(root, ['init', '--with', 'deploy-notes,packets,budgets']).stdout;
    assert.match(out, /plugins enabled: deploy-notes, packets, budgets/);
    const cfg = JSON.parse(readFileSync(join(root, 'records', 'config.json'), 'utf8'));
    assert.deepEqual(cfg.plugins, ['deploy-notes', 'packets', 'budgets']);
  });

  it('claude-code plug-in handles compact, prompt, tool, stop hooks and install-hooks', () => {
    runCli(root, ['lane', 'app', '--name', 'App release', '--holder', 'lead', '--mine']);
    const cfgPath = join(root, 'records', 'config.json');
    const cfg = JSON.parse(readFileSync(cfgPath, 'utf8'));
    writeFileSync(cfgPath, JSON.stringify({
      ...cfg,
      journal: [{match: String.raw`\S*ship\.sh\s+([a-z0-9-]+)`, say: 'shipped $1'}],
    }, null, 2));

    runCli(root, ['hook', 'tool'], false, JSON.stringify({tool_name: 'Bash', tool_input: {command: 'bash tools/ship.sh v2'}}));
    const compactOut = runCli(root, ['hook', 'compact'], false, JSON.stringify({})).stdout;
    assert.match(compactOut, /BOARD: App release/);
    assert.match(compactOut, /shipped v2/);
    assert.match(compactOut, /\(compact: the board above/);

    const promptOut = runCli(root, ['hook', 'prompt'], false, JSON.stringify({prompt: 'how is the app release going?'}));
    assert.match(promptOut.stdout, /BOARD: App release/);

    const settingsOut = join(root, '.claude', 'custom-settings.json');
    const instOut = runCli(root, ['install-hooks', '--settings', settingsOut, '--all']).stdout;
    assert.match(instOut, /6 hook\(s\) written/);
    const settings = JSON.parse(readFileSync(settingsOut, 'utf8'));
    assert.ok(settings.hooks.SessionStart.some(e => JSON.stringify(e).includes('hook start')));
    assert.ok(settings.hooks.UserPromptSubmit.some(e => JSON.stringify(e).includes('hook prompt')));
    assert.ok(settings.hooks.PreToolUse.some(e => JSON.stringify(e).includes('hook send')));
    assert.ok(settings.hooks.PreToolUse.some(e => JSON.stringify(e).includes('hook pre')));
    assert.ok(settings.hooks.PostToolUse.some(e => JSON.stringify(e).includes('hook tool')));
    assert.ok(settings.hooks.Stop.some(e => JSON.stringify(e).includes('hook stop')));
    assert.match(runCli(root, ['install-hooks', '--settings', settingsOut, '--all']).stdout, /kept existing/);
  });

  it('mail plug-in wraps tool/mail.mjs lazily and refuses until enabled', async () => {
    git(root, ['init', '-q', '-b', 'main']);
    assert.equal(mailConfig(loadConfig(root)), null);
    await assert.rejects(() => cmdMail(root, loadConfig(root), ['list', 'lead']), /Enable mail/);
    assert.deepEqual(await mailAlertLines(root, loadConfig(root)), []);

    const initOut = runCli(root, ['init', '--with', 'mail']).stdout;
    assert.match(initOut, /\.github\/workflows\/recollector-mail-guard\.yml: created/);
    assert.ok(mailConfig(loadConfig(root))?.enabled);

    const sendOut = runCli(root, ['mail', 'send', 'sync-lead', 'Status check', '--from', 'lead', '--body', 'All green.']).stdout;
    const dest = /sent (\S+)/.exec(sendOut)[1];
    assert.match(runCli(root, ['mail', 'list', 'sync-lead']).stdout, new RegExp(dest.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
    assert.match(runCli(root, ['mail', 'read', dest]).stdout, /All green\./);
    assert.match(runCli(root, ['mail', 'done', dest]).stdout, /moved/);
    assert.deepEqual(await mailAlertLines(root, loadConfig(root)), []);
  });

  it('billing-guard plug-in is on by default in init, refuses Fable and xhigh/max, and allows Sonnet/Opus medium/high', () => {
    const fresh = mkdtempSync(join(tmpdir(), 'recollector2-bg-'));
    try {
      const initOut = runCli(fresh, ['init']).stdout;
      assert.match(initOut, /billing-guard: on by default/);
      const settingsPath = join(fresh, '.claude', 'settings.json');
      assert.ok(existsSync(settingsPath));
      const settings = JSON.parse(readFileSync(settingsPath, 'utf8'));
      const entry = settings.hooks.PreToolUse.find(e => JSON.stringify(e).includes('billing-guard'));
      assert.ok(entry, 'init installs billing-guard PreToolUse hook');
      assert.equal(entry.matcher, BILLING_GUARD_MATCHER);
      assert.match(runCli(fresh, ['init']).stdout, /billing-guard: on by default[^\n]*kept existing/);
    } finally {
      rmSync(fresh, {recursive: true, force: true});
    }

    const optedOut = mkdtempSync(join(tmpdir(), 'recollector2-bg-off-'));
    try {
      const out = runCli(optedOut, ['init', '--no-billing-guard']).stdout;
      assert.match(out, /billing-guard: off/);
      assert.ok(!existsSync(join(optedOut, '.claude', 'settings.json')));
    } finally {
      rmSync(optedOut, {recursive: true, force: true});
    }

    const deniedCases = [
      {tool_name: 'mcp__claude-code-remote__create_session', tool_input: {model: 'fable', effort: 'medium'}},
      {tool_name: 'mcp__claude-code-remote__create_session', tool_input: {model: 'claude-fable-1', effort: 'high'}},
      {tool_name: 'Agent', tool_input: {model: 'Fable'}},
      {tool_name: 'mcp__claude-code-remote__create_session', tool_input: {model: 'claude-opus-4-6', effort: 'xhigh'}},
      {tool_name: 'mcp__claude-code-remote__create_session', tool_input: {model: 'claude-sonnet-4-6', effort: 'XHIGH'}},
      {tool_name: 'mcp__claude-code-remote__create_trigger', tool_input: {model: 'opus', effort: 'extra-high'}},
      {tool_name: 'mcp__claude-code-remote__update_trigger', tool_input: {model: 'sonnet', effort: 'extra_high'}},
      {tool_name: 'mcp__claude-code-remote__create_session', tool_input: {model: 'opus', effort: 'extra high'}},
      {tool_name: 'mcp__claude-code-remote__create_session', tool_input: {model: 'claude-opus-4-6', effort: 'max'}},
      {tool_name: 'Agent', tool_input: {effort: 'MAX'}},
      {tool_name: 'mcp__claude-code-remote__create_trigger', tool_input: {job_config: {model: 'fable-v1', effort: 'medium'}}},
      {tool_name: 'mcp__claude-code-remote__update_trigger', tool_input: {session: {model: 'opus', effort: 'xhigh'}}},
    ];
    for (const payload of deniedCases) {
      const verdict = checkBillingGuard(payload);
      assert.equal(verdict.allowed, false, `must deny ${JSON.stringify(payload)}`);
      const resp = billingGuardResponse(payload);
      assert.equal(resp.hookSpecificOutput.hookEventName, 'PreToolUse');
      assert.equal(resp.hookSpecificOutput.permissionDecision, 'deny');
      assert.doesNotMatch(resp.hookSpecificOutput.permissionDecisionReason, /\b(?:his|him|he)\b/i);
      const cliOut = runCli(root, ['billing-guard'], false, JSON.stringify(payload)).stdout;
      assert.equal(JSON.parse(cliOut).hookSpecificOutput.permissionDecision, 'deny');
    }

    const allowedCases = [
      {tool_name: 'mcp__claude-code-remote__create_session', tool_input: {model: 'claude-sonnet-4-6', effort: 'medium'}},
      {tool_name: 'mcp__claude-code-remote__create_session', tool_input: {model: 'claude-sonnet-4-6', effort: 'high'}},
      {tool_name: 'mcp__claude-code-remote__create_session', tool_input: {model: 'claude-opus-4-6', effort: 'medium'}},
      {tool_name: 'mcp__claude-code-remote__create_session', tool_input: {model: 'claude-opus-4-6', effort: 'high'}},
      {tool_name: 'Agent', tool_input: {model: 'sonnet', effort: 'medium', prompt: 'Explain why fable and xhigh/max are blocked'}},
      {tool_name: 'Agent', tool_input: {model: 'opus'}},
    ];
    for (const payload of allowedCases) {
      assert.equal(checkBillingGuard(payload).allowed, true, `must allow ${JSON.stringify(payload)}`);
      assert.equal(billingGuardResponse(payload), null);
      assert.equal(runCli(root, ['billing-guard'], false, JSON.stringify(payload)).stdout.trim(), '');
    }
  });

  it('packets plug-in counts launch 5 min after person next writes (never at send) and shows status on board', () => {
    const cfgPath = join(root, 'records', 'config.json');
    writeFileSync(cfgPath, JSON.stringify({timezone: 'UTC', tzLabel: 'UTC'}, null, 2));
    const cfg = loadConfig(root);

    const t = iso => Date.parse(iso);
    const sWait = packetLaunchState(t('2026-12-07T10:00:00Z'), [t('2026-12-07T09:50:00Z'), t('2026-12-07T10:00:00Z')], t('2026-12-07T12:00:00Z'));
    assert.equal(sWait.state, 'waiting');
    assert.equal(sWait.launchMs, null);

    const sPre5 = packetLaunchState(t('2026-12-07T10:00:00Z'), [t('2026-12-07T11:00:00Z')], t('2026-12-07T11:03:00Z'));
    assert.equal(sPre5.state, 'waiting');
    assert.equal(sPre5.launchMs, t('2026-12-07T11:05:00Z'));
    const sLaunched = packetLaunchState(t('2026-12-07T10:00:00Z'), [t('2026-12-07T11:00:00Z'), t('2026-12-07T12:30:00Z')], t('2026-12-07T13:00:00Z'));
    assert.equal(sLaunched.state, 'launched');
    assert.equal(sLaunched.launchMs, t('2026-12-07T11:05:00Z'));
    assert.equal(sLaunched.dueMs, t('2026-12-07T17:05:00Z'));
    const sDue = packetLaunchState(t('2026-12-07T10:00:00Z'), [t('2026-12-07T11:00:00Z')], t('2026-12-07T17:10:00Z'));
    assert.equal(sDue.state, 'due');

    const writeWord = (day, id, time, quote) => {
      const p = join(root, 'records', 'words', `${day}.md`);
      const prev = existsSync(p) ? readFileSync(p, 'utf8') : `---\ndate: ${day}\n---\n`;
      writeFileSync(p, `${prev}\n## ${id}\ntime: ${time}\n\n> ${quote}\n`);
    };
    const setUpdated = (id, stamp) => {
      const p = join(root, 'records', 'work', `${id}.md`);
      const parsed = parseFrontMatter(readFileSync(p, 'utf8'));
      parsed.meta.updated = stamp;
      writeFileSync(p, serializeFrontMatter(parsed.meta, parsed.body));
    };

    const nowMs = Date.now();
    const stampAt = offsetMin => nowInZone(cfg, new Date(nowMs + offsetMin * 60000)).stamp;
    const dayAt = offsetMin => stampAt(offsetMin).slice(0, 10);

    const pDue = buildPacket(root, cfg, {name: 'PKT-DUE', body: 'Do due work.'});
    setUpdated(pDue.item.id, stampAt(-540));
    writeWord(dayAt(-480), 'w-pkt-1', stampAt(-480), 'Starting PKT-DUE now.');

    const pLive = buildPacket(root, cfg, {name: 'PKT-LIVE', body: 'Do live work.'});
    setUpdated(pLive.item.id, stampAt(-120));
    writeWord(dayAt(-60), 'w-pkt-2', stampAt(-60), 'Running PKT-LIVE.');

    const pWait = buildPacket(root, cfg, {name: 'PKT-WAIT', body: 'Do waiting work.'});
    setUpdated(pWait.item.id, stampAt(-20));

    const statuses = sentPacketStatuses(root, cfg);
    assert.deepEqual(statuses.map(s => [s.name, s.state]), [
      ['PKT-DUE', 'due'],
      ['PKT-LIVE', 'launched'],
      ['PKT-WAIT', 'waiting'],
    ]);

    const boardOut = runCli(root, ['board']).stdout;
    assert.match(boardOut, /PACKETS \(3\):/);
    assert.match(boardOut, /PKT-DUE: due back [^\n]+\(launched [^\n]+\)/);
    assert.match(boardOut, /PKT-LIVE: launched [^\n]+, due back [^\n]+/);
    assert.match(boardOut, /PKT-WAIT: waiting for owner \(sent [^\n]+\)/);
    assert.doesNotMatch(boardOut, /\b(?:his|him|he)\b/i);
    assert.equal(packetBoardLines(root, cfg).length, 4);
  });

  it('packets plug-in marks a shared zip on the machine once the person has written after its send', () => {
    const cfgPath = join(root, 'records', 'config.json');
    writeFileSync(cfgPath, JSON.stringify({timezone: 'UTC', tzLabel: 'UTC'}, null, 2));
    const cfg = loadConfig(root);
    const sentFile = join(root, 'shared-sent.txt');

    const sha1 = 'a'.repeat(64), sha2 = 'b'.repeat(64);
    const tSend1 = Date.parse('2026-12-07T08:00:00Z') / 1000;
    const tSend2 = Date.parse('2026-12-07T10:00:00Z') / 1000;

    recordSharedSent(root, cfg, {sha256: sha1, name: 'tools-1.zip', epoch: tSend1, packet: 'PKT-A', filePath: sentFile});
    runCli(root, ['packets', 'shared', 'add', sha2, 'tools-2.zip', 'PKT-B', '--epoch', String(tSend2), '--file', sentFile]);
    const parsed = parseSharedSent(readFileSync(sentFile, 'utf8'));
    assert.equal(parsed.length, 2);
    assert.equal(parsed[0].sha256, sha1);
    assert.equal(parsed[0].name, 'tools-1.zip');
    assert.equal(parsed[0].epoch, tSend1);
    assert.equal(parsed[0].packet, 'PKT-A');

    assert.equal(isSharedZipOnMachine(root, cfg, 'tools-1.zip', {filePath: sentFile}), false);
    assert.equal(isSharedZipOnMachine(root, cfg, sha2, {filePath: sentFile}), false);
    runCli(root, ['packets', 'shared', 'check', 'tools-1.zip', '--file', sentFile], true);

    writeFileSync(join(root, 'records', 'words', '2026-12-07.md'), '---\ndate: 2026-12-07\n---\n\n## w-20261207-0900aa\ntime: 2026-12-07 09:00 UTC\n\n> Got the first batch.\n');
    const st = sharedZipStatuses(root, cfg, {filePath: sentFile});
    assert.deepEqual(st.onMachine.map(e => e.name), ['tools-1.zip']);
    assert.deepEqual(st.pending.map(e => e.name), ['tools-2.zip']);
    assert.equal(isSharedZipOnMachine(root, cfg, 'tools-1.zip', {filePath: sentFile}), true);
    assert.equal(isSharedZipOnMachine(root, cfg, sha1, {filePath: sentFile}), true);
    assert.equal(isSharedZipOnMachine(root, cfg, 'tools-2.zip', {filePath: sentFile}), false);
    assert.match(runCli(root, ['packets', 'shared', 'check', 'tools-1.zip', '--file', sentFile]).stdout, /on machine/);
    runCli(root, ['packets', 'shared', 'check', 'tools-2.zip', '--file', sentFile], true);
    const listOut = runCli(root, ['packets', 'shared', '--file', sentFile]).stdout;
    assert.match(listOut, /tools-1\.zip[^\n]*on machine/);
    assert.match(listOut, /tools-2\.zip[^\n]*pending/);
  });

  it('board shows PROOF ON BRANCH: close it when an item proof commit or packet port commit is already on its home branch', () => {
    git(root, ['init', '-q', '-b', 'main']);
    git(root, ['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--allow-empty', '-m', 'base']);
    git(root, ['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--allow-empty', '-m', 'Ship switch fix']);
    const mergedSha = git(root, ['rev-parse', 'HEAD']).trim();
    git(root, ['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--allow-empty', '-m', 'ios-opus: Convert switch (OPUS-IOS-TOGGLE 009aba63c, ported)']);
    git(root, ['checkout', '-q', '-b', 'side']);
    git(root, ['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--allow-empty', '-m', 'Unmerged side work']);
    const unmergedSha = git(root, ['rev-parse', 'HEAD']).trim();
    git(root, ['checkout', '-q', 'main']);

    writeFileSync(join(root, 'records', 'config.json'), JSON.stringify({timezone: 'UTC', mainBranches: ['main']}, null, 2));

    runCli(root, ['item', 'open', 'Land switch fix', '--status', 'running', '--proof', `commit:${mergedSha}@main`, '--next', 'Close after merge']);
    runCli(root, ['item', 'open', 'Side branch task', '--status', 'running', '--proof', `commit:${unmergedSha}@main`, '--next', 'Merge side']);
    runCli(root, ['item', 'open', 'Packet OPUS-IOS-TOGGLE (main): Convert switch', '--status', 'running', '--tags', 'packet,opus-ios-toggle', '--next', 'Port onto main']);
    runCli(root, ['item', 'open', 'Packet OTHER-TASK-9 (main): Pending work', '--status', 'running', '--tags', 'packet,other-task-9', '--next', 'Wait for return']);

    const pktPath = join(root, 'records', 'work', 'packet-opus-ios-toggle-main-convert-switch.md');
    const pktParsed = parseFrontMatter(readFileSync(pktPath, 'utf8'));
    pktParsed.meta.updated = nowInZone({timezone: 'UTC', tzLabel: 'UTC'}, new Date(Date.now() - 5 * 60000)).stamp;
    writeFileSync(pktPath, serializeFrontMatter(pktParsed.meta, pktParsed.body));

    const cfg = loadConfig(root);
    const hits = proofsOnBranch(root, cfg, readRecords(root, cfg, 'work').items);
    assert.ok(hits.has('land-switch-fix'));
    assert.ok(!hits.has('side-branch-task'));
    assert.ok(hits.has('packet-opus-ios-toggle-main-convert-switch'));
    assert.ok(!hits.has('packet-other-task-9-main-pending-work'));

    const boardOut = runCli(root, ['board']).stdout;
    assert.match(boardOut, /Land switch fix[^\n]*PROOF ON BRANCH: close it/);
    assert.doesNotMatch(boardOut, /Side branch task[^\n]*PROOF ON BRANCH: close it/);
    assert.match(boardOut, /Packet OPUS-IOS-TOGGLE[^\n]*PROOF ON BRANCH: close it/);
    assert.doesNotMatch(boardOut, /Packet OTHER-TASK-9[^\n]*PROOF ON BRANCH: close it/);
  });

  it('laneBoardFit reuses preloaded records and topCache across compaction levels with identical output', () => {
    runCli(root, ['lane', 'alpha', '--name', 'Alpha lane', '--holder', 'lead']);
    for (let i = 0; i < 18; i++) {
      runCli(root, ['item', 'open', `Alpha deliverable ${i} with a long title to trigger compaction`, '--lane', 'alpha', '--status', 'running', '--holder', `worker-${i}`, '--next', `Finish step ${i} across modules and run full checks`]);
    }
    const cfg = loadConfig(root);
    const lane = {id: 'alpha', ...cfg.raw.lanes.alpha};
    let topCalls = 0;
    const hooks = {
      boardTopLines: (_r, _c, ctx) => {
        topCalls++;
        if (ctx.cache && !ctx.cache.tag) ctx.cache.tag = 'cached-top';
        return [`TOP: ${ctx.cache?.tag || 'uncached'} (level ${ctx.level})`];
      },
    };
    const plain = laneBoardFit(root, cfg, lane, 2048, hooks);
    const pre = {
      wordsData: readRecords(root, cfg, 'words'),
      work: readRecords(root, cfg, 'work').items,
      decisions: readRecords(root, cfg, 'decisions').items,
      procs: readRecords(root, cfg, 'procedures').items,
      topCache: {},
    };
    const cached = laneBoardFit(root, cfg, lane, 2048, hooks, pre);
    assert.deepEqual(cached, plain);
    assert.equal(pre.topCache.tag, 'cached-top');
    assert.ok(topCalls >= 2, 'expected multiple compaction levels to run');
  });

  it('sorts IN FLIGHT and WAITING oldest-untouched first, includes unlaned items, and refuses item update --status done*', () => {
    runCli(root, ['lane', 'jxl', '--name', 'JXL lane', '--match', 'heic|encoder', '--holder', 'lead']);
    runCli(root, ['lane', 'other', '--name', 'Other lane', '--holder', 'other-lead']);
    runCli(root, ['item', 'open', 'Newest jxl flight', '--lane', 'jxl', '--status', 'running', '--holder', 'w1', '--next', 'run bench']);
    runCli(root, ['item', 'open', 'Oldest unlaned flight', '--status', 'open', '--holder', 'lead', '--next', 'land heic']);
    runCli(root, ['item', 'open', 'Middle jxl flight', '--lane', 'jxl', '--status', 'running', '--holder', 'w2', '--next', 'check build']);
    runCli(root, ['item', 'open', 'Other lane flight', '--lane', 'other', '--status', 'running', '--holder', 'w3', '--next', 'do other work']);
    runCli(root, ['item', 'open', 'Newer waiting item', '--lane', 'jxl', '--status', 'waiting', '--holder', 'lead', '--next', 'wait new']);
    runCli(root, ['item', 'open', 'Older unlaned waiting', '--status', 'blocked', '--holder', 'lead', '--next', 'wait old']);

    const cfg = loadConfig(root);
    const now = nowInZone(cfg);
    const backdate = (id, hours) => {
      const p = join(root, 'records', 'work', `${id}.md`);
      const parsed = parseFrontMatter(readFileSync(p, 'utf8'));
      parsed.meta.updated = nowInZone(cfg, new Date(now.epochMs - hours * 3600000)).stamp;
      writeFileSync(p, serializeFrontMatter(parsed.meta, parsed.body));
    };
    backdate('oldest-unlaned-flight', 72);
    backdate('middle-jxl-flight', 24);
    backdate('newest-jxl-flight', 1);
    backdate('older-unlaned-waiting', 48);
    backdate('newer-waiting-item', 4);

    const out = runCli(root, ['board', 'jxl']).stdout;
    const iFlightHead = out.indexOf('IN FLIGHT (3):');
    const iWaitHead = out.indexOf('WAITING (2):');
    assert.ok(iFlightHead > 0 && iWaitHead > iFlightHead, out);
    const flight = out.slice(iFlightHead, iWaitHead);
    const iOld = flight.indexOf('Oldest unlaned flight');
    const iMid = flight.indexOf('Middle jxl flight');
    const iNew = flight.indexOf('Newest jxl flight');
    assert.ok(iOld > 0 && iMid > iOld && iNew > iMid, `IN FLIGHT must sort oldest-untouched first:\n${out}`);
    assert.equal(out.split('Oldest unlaned flight').length - 1, 1, 'unlaned item must not duplicate under OTHER LANES');
    assert.doesNotMatch(out, /Other lane flight/, 'another lane item stays off jxl board');

    const waiting = out.slice(iWaitHead);
    const iWaitOld = waiting.indexOf('Older unlaned waiting');
    const iWaitNew = waiting.indexOf('Newer waiting item');
    assert.ok(iWaitOld > 0 && iWaitNew > iWaitOld, `WAITING must sort oldest-untouched first:\n${out}`);

    const itemPath = join(root, 'records', 'work', 'middle-jxl-flight.md');
    const before = readFileSync(itemPath, 'utf8');
    const err1 = runCli(root, ['item', 'update', 'middle-jxl-flight', '--status', 'done'], true);
    assert.match(err1.stderr, /use recollector item done middle-jxl-flight/);
    const err2 = runCli(root, ['item', 'update', 'middle-jxl-flight', '--status', 'done 14 Dec: shipped everywhere'], true);
    assert.match(err2.stderr, /use recollector item done middle-jxl-flight/);
    const err3 = runCli(root, ['item', 'update', 'middle-jxl-flight', '--status', 'Done: finished'], true);
    assert.match(err3.stderr, /use recollector item done middle-jxl-flight/);
    assert.equal(readFileSync(itemPath, 'utf8'), before, 'refused item update must write nothing');
    runCli(root, ['item', 'done', 'middle-jxl-flight', '--outcome', 'shipped']);
    assert.ok(!existsSync(itemPath));
  });
});
