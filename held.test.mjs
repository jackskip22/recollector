// held.test.mjs: orders nobody holds and product rules no test checks stay in sight.
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {mkdirSync, mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname, join, resolve} from 'node:path';
import {describe, it} from 'node:test';
import {fileURLToPath} from 'node:url';
import {isOrder, matchingOrders, owedRules} from './held.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const RECOLLECTOR = resolve(HERE, 'recollector.mjs');
const TEST_ENV = {...process.env, GIT_TERMINAL_PROMPT: '0'};

function runCli(root, args, input = '') {
  const res = spawnSync(process.execPath, [RECOLLECTOR, '--root', root, ...args], {
    cwd: root, timeout: 15000, encoding: 'utf8', env: TEST_ENV, input,
  });
  if (res.error) throw res.error;
  assert.equal(res.status, 0, `${args.join(' ')}\nstdout:\n${res.stdout}\nstderr:\n${res.stderr}`);
  return res;
}

describe('held', () => {
  it('reads an order after opening filler, and a need stated about a thing, while rejecting non-orders', () => {
    for (const q of [
      'ok, finalise it and publish', 'boom launch it', 'please make the new bundles', "let's ship it", 'cool ship it',
      'the privacy page needs to have both apps', 'can you send me the icon',
      'pls send me the latest package', 'plz run the nightly check', 'find the exact steps to configure the store',
      'we should upgrade the widget plugin', 'enable the sync switch now',
    ]) assert.ok(isOrder(q), `expected order: ${q}`);
    for (const q of [
      "how's the balance", 'I think it looks good', 'what do you think?', '@"/uploads/x.zip" a report', '',
      'test done', 'build passed.', 'get a grip and see why this failed',
      'they both have the key you must be checking wrong',
      'the plan is only workers for whatever must be checked there',
      'Update your config. settings.json { "vars": { "KEY": "val" } }',
      'His words, dictated on a phone, kept whole as sent. It needs to stay concise.',
      'but how does the system actually work so we do not need to redo everything?',
      'no, what are you talking about? if it needs to be changed why do it now?',
      'you can use the remaining quota on whatever helps',
    ]) assert.ok(!isOrder(q), `expected non-order: ${q}`);
    assert.ok(isOrder('triage the backlog', ['triage']));
  });

  it('owes every live product rule with no test, oldest first', () => {
    const d = (id, specs, test, updated, status = 'live') => ({id, specs, test, updated, status, title: id});
    const owed = owedRules([d('b', ['web'], '', '2026-12-02'), d('a', ['web'], '', '2026-12-01'), d('c', ['web'], 't.mjs', '2026-11-01'),
      d('x', [], '', '2026-11-01'), d('old', ['web'], '', '2026-11-01', 'superseded'), d('e', ['app'], '', '2026-12-03')]);
    assert.deepEqual(owed.map(r => r.id), ['a', 'b', 'e']);
    assert.deepEqual(owedRules(owed, 'app').map(r => r.id), ['e']);
  });

  it('keeps completed item cites held in landed.tsv, ignores archived/backlog/import cites, and surfaces unheld orders + OWED rules in brief and hook prompt', () => {
    const root = mkdtempSync(join(tmpdir(), 'recollector2-held-test-'));
    try {
      runCli(root, ['init', '--no-billing-guard']);
      const today = new Date().toISOString().slice(0, 10);
      const wDir = join(root, 'records', 'words');
      mkdirSync(wDir, {recursive: true});
      writeFileSync(join(wDir, `${today}.md`), [
        `---`, `date: ${today}`, `---`, '', `# Owner words, ${today}`, '',
        `## w-${today.replaceAll('-', '')}-100001aa`, `time: ${today} 10:00 UTC`, `source: docs/legacy-intent.md#L12`, '', '> build the legacy demo', '',
        `## w-${today.replaceAll('-', '')}-100501bb`, `time: ${today} 10:05 UTC`, `source: prompt`, '', '> deploy the widget service', '',
        `## w-${today.replaceAll('-', '')}-101001cc`, `time: ${today} 10:10 UTC`, `source: prompt`, '', '> archive this old draft', '',
        `## w-${today.replaceAll('-', '')}-101501dd`, `time: ${today} 10:15 UTC`, `source: prompt`, '', '> ok, finalise toolkit 2.0 and publish', '',
        `## w-${today.replaceAll('-', '')}-102001ee`, `time: ${today} 10:20 UTC`, `source: prompt`, '', '> privacy page must cover both audio and video apps', '',
      ].join('\n'));
      const citeDone = `${today}#w-${today.replaceAll('-', '')}-100501bb`;
      const citeArch = `${today}#w-${today.replaceAll('-', '')}-101001cc`;
      const citeOrder = `${today}#w-${today.replaceAll('-', '')}-101501dd`;
      const citeSpec = `${today}#w-${today.replaceAll('-', '')}-102001ee`;

      // Closed item keeps its word cite held via landed.tsv
      runCli(root, ['item', 'open', 'Deploy widget service', '--name', 'deploy-widget', '--words', citeDone, '--next', 'Push']);
      runCli(root, ['item', 'done', 'deploy-widget', '--outcome', 'Live']);

      // Archived decision keeps its word cite held
      mkdirSync(join(root, 'records', 'archive', 'decisions'), {recursive: true});
      writeFileSync(join(root, 'records', 'archive', 'decisions', 'old-draft.md'),
        `---\nid: old-draft\ntitle: Archived draft\nstatus: superseded\nwords: ${citeArch}\n---\n`);

      // Untested product rule shows OWED in brief DECIDED (B1 replay)
      runCli(root, ['decide', 'Privacy page covers both audio and video apps', '--name', 'privacy-both-apps', '--words', citeSpec, '--spec', 'media-site']);
      const briefSpec = runCli(root, ['brief', 'privacy', 'audio', 'video']).stdout;
      assert.match(briefSpec, /Privacy page covers both audio and video apps \[privacy-both-apps,[^\]]*OWED: no test checks it yet\]/);

      // `orders` lists ONLY the genuinely unheld order (not archive-path import, not closed item, not archived decision)
      const ordersOut = runCli(root, ['orders']).stdout;
      assert.match(ordersOut, /ORDERS NOBODY HOLDS \(1,/);
      assert.match(ordersOut, new RegExp(citeOrder));
      assert.doesNotMatch(ordersOut, /legacy demo|deploy the widget|old draft/);

      // Unheld 2.0 order + open 2.0 work item surface in `brief` even when older 1.2 records match all query terms (B2 replay)
      runCli(root, ['item', 'open', 'Toolkit 2.0 release build', '--name', 'toolkit-2-0-build', '--status', 'running', '--holder', 'worker-a', '--next', 'Finish 2.0 branch']);
      runCli(root, ['procedure', '--title', 'Publish new toolkit version', '--when', 'new toolkit version publish', '--body', '1. Publish the new toolkit version.\n']);
      const briefB2 = runCli(root, ['brief', 'new', 'toolkit', 'version', 'publish']).stdout;
      assert.match(briefB2, /ORDERS NOBODY HOLDS ON THIS[\s\S]*finalise toolkit 2\.0 and publish/);
      assert.match(briefB2, /\[WORK running\] toolkit-2-0-build/);

      // `hook prompt` surfaces the unheld 2.0 order when asked to work on a new version (B2 replay)
      const hookOut = runCli(root, ['hook', 'prompt'], JSON.stringify({prompt: 'ok well work on a new toolkit version and then publish'})).stdout;
      assert.match(hookOut, /ORDERS NOBODY HOLDS ON THIS[\s\S]*finalise toolkit 2\.0 and publish/);
    } finally {
      rmSync(root, {recursive: true, force: true});
    }
  });
});
