// before-focus.test.mjs: sentence-focused reminders, IDF decision ranking, public-only reminders, and short-prompt rare-stem hook recall.
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname, join, resolve} from 'node:path';
import {describe, it} from 'node:test';
import {fileURLToPath} from 'node:url';
import {focusStepSnippet} from './before-focus.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const RECOLLECTOR = resolve(HERE, 'recollector.mjs');
const TEST_ENV = {...process.env, GIT_TERMINAL_PROMPT: '0'};

function runCli(root, args, {expectStatus = 0, input = ''} = {}) {
  const res = spawnSync(process.execPath, [RECOLLECTOR, '--root', root, ...args], {
    cwd: root, timeout: 15000, encoding: 'utf8', env: TEST_ENV, input,
  });
  if (res.error) throw res.error;
  if (expectStatus !== null) assert.equal(res.status, expectStatus, `${args.join(' ')}\nstdout:\n${res.stdout}\nstderr:\n${res.stderr}`);
  return res;
}

describe('before-focus: focused step reminders, public-only style reminders, IDF decision ranking, and short-prompt hook recall', () => {
  it('focusStepSnippet selects the matching appended sentence at the end of a long procedure step', () => {
    const longStep = '4. Check the dashboard before starting a run and read only direct measurements, never secondhand forum posts. '
      + 'Keep logs rotated daily so scratch folders stay small and easy to read during handoffs between operators. '
      + 'Always spend the full weekly allowance from 100% down to 0% and never hold back a reserve percentage before reset.';
    const snippet = focusStepSnippet(longStep, ['allowance', 'reserve'], 'Holding an 8% reserve of the allowance before reset.', 200);
    assert.match(snippet, /^4\. \.\.\./);
    assert.match(snippet, /100% down to 0%/);
    assert.match(snippet, /never hold back a reserve/);
  });

  it('surfaces appended step rules, public-only style rules on --kind public only, IDF-ranked DECIDED in before & hook pre, and rare-stem decisions in short hook prompts', () => {
    const root = mkdtempSync(join(tmpdir(), 'recollector2-before-focus-'));
    try {
      runCli(root, ['init', '--no-billing-guard']);
      const word = q => /recorded (\S+)/.exec(runCli(root, ['word', q]).stdout)[1];

      // 1. Public-only procedure with style rules (B3 / F10 / F11 replay)
      writeFileSync(join(root, 'records', 'procedures', 'public-copy.md'), [
        '---',
        'id: public-copy',
        'title: Public copy',
        'when: copy, listing, readme',
        'scope: public',
        '---',
        'Intro paragraph describing public text.',
        '',
        '1. Keep public text to few plain words with no filler.',
        '2. Never write storybook phrases or overexplain offline tools.',
        '3. Never use semicolons in public copy.',
        '',
      ].join('\n'));

      const pubDraft = 'Both tools run locally without accounts.\n\nChildren\nNeither tool collects data from anyone.';
      const pubOut = runCli(root, ['before', '--kind', 'public', pubDraft]).stdout;
      assert.match(pubOut, /REMINDERS \(non-blocking\):/);
      assert.match(pubOut, /\[public-copy\] 2\. Never write storybook phrases/);
      assert.match(pubOut, /PASS/);

      // Private packet draft does NOT get public-only style reminders
      const pktOut = runCli(root, ['before', '--kind', 'packet', 'Internal build notes; check compile flags.']).stdout;
      assert.doesNotMatch(pktOut, /\[public-copy\]/);
      assert.match(pktOut, /PASS/);

      // 2. Long procedure step with appended allowance rule + rare-stem short prompt (B6 / F21 replay)
      const cAllowance = word('always spend the full xenon quota from 100% down to 0% with no reserve');
      runCli(root, ['procedure', '--title', 'Xenon runners', '--when', 'xenon, quota, runner',
        '--body', '1. Check host health before starting work and read metrics directly, never forum posts. Rotate temporary logs cleanly after every completed job so disk usage remains low across the cluster.']);
      runCli(root, ['decide', 'Xenon quota is always used from 100% to 0% with never a reserve percentage', '--name', 'xenon-use-to-zero', '--words', cAllowance, '--into', 'xenon-runners:1']);

      // Add filler decisions so `xenon` and `cobalt` are genuinely rare terms (IDF)
      for (let i = 1; i <= 20; i++) {
        runCli(root, ['decide', `General code free policy number ${i} about caps and limits`, '--name', `filler-${i}`, ...(i === 1 ? ['--pin'] : [])]);
      }

      // `before` on a draft holding a reserve focuses on the appended rule at the end of step 1 (not char 0..160!)
      const reserveOut = runCli(root, ['before', '--kind', 'owner', 'Xenon quota is at 8% so I will keep an 8% reserve until reset.']).stdout;
      assert.match(reserveOut, /\[xenon-runners\] 1\. \.\.\. Xenon quota is always used from 100% to 0%/);
      assert.match(reserveOut, /DECIDED \[xenon-use-to-zero\]/);
      assert.match(reserveOut, /PASS/);

      // Short `hook prompt` with one rare stem (`xenon`) surfaces the live decision + verbatim owner words
      const promptOut = runCli(root, ['hook', 'prompt'], {input: JSON.stringify({prompt: "how's our xenon balance?"})}).stdout;
      assert.match(promptOut, /RECORDED DECISIONS/);
      assert.match(promptOut, /Xenon quota is always used from 100% to 0%/);
      assert.match(promptOut, /always spend the full xenon quota from 100% down to 0%/);

      // 3. IDF ranking in `before` and `hook pre` + OWED badge in DECIDED reminder (F24 / B1 / F35 replay)
      const cCobalt = word('keep the cobalt free-tier toggle switch on by default in storage');
      runCli(root, ['decide', 'Cobalt storage keeps the free-tier guard toggle switch on by default', '--name', 'cobalt-guard-toggle', '--words', cCobalt, '--spec', 'cloud-sync']);

      const msgDraft = 'Drop the cobalt free-tier guard toggle switch and enforce a hard cap in code instead.';
      const beforeMsg = runCli(root, ['before', '--kind', 'owner', msgDraft]).stdout;
      assert.match(beforeMsg, /DECIDED \[cobalt-guard-toggle\][^\n]*\(OWED: no test\)/);

      const preOut = runCli(root, ['hook', 'pre'], {
        input: JSON.stringify({tool_name: 'mcp__remote__send_message', tool_input: {message: msgDraft}}),
      }).stdout;
      const preCtx = JSON.parse(preOut).hookSpecificOutput.additionalContext;
      assert.match(preCtx, /THE PERSON'S DECISIONS THIS MESSAGE TOUCHES/);
      assert.match(preCtx, /Cobalt storage keeps the free-tier guard toggle switch on by default/);

      // 4. Shared-zip batch tracking, rebuild cleanup, and `before` duplicate/already-sent reminders (B5 / F18 replay)
      const shaA = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
      const shaB = 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';
      const oldEp = Math.floor((Date.now() - 3600000) / 1000);
      const newEp = Math.floor((Date.now() + 60000) / 1000);
      // Recorded before a word -> confirmed on machine
      runCli(root, ['packets', 'shared', 'add', shaA, 'shared-base-4.zip', 'PKT-EARLY', '--epoch', String(oldEp)]);
      runCli(root, ['word', 'launched early packet']);
      // Recorded after newest word -> pending for PKT-ONE in current batch
      runCli(root, ['packets', 'shared', 'add', shaB, 'shared-base-15.zip', 'PKT-ONE', '--epoch', String(newEp)]);

      // Second packet in same batch asks whether to attach shared-base-15.zip -> goes-with-other (exit 0)
      const batchCheck = runCli(root, ['packets', 'shared', 'check', 'shared-base-15.zip', '--for', 'PKT-TWO']);
      assert.match(batchCheck.stdout, /goes with PKT-ONE in this batch/);
      // Same packet checking itself during rebuild -> attach (exit 1)
      const selfCheck = runCli(root, ['packets', 'shared', 'check', 'shared-base-15.zip', '--for', 'PKT-ONE'], {expectStatus: 1});
      assert.match(selfCheck.stdout, /attach/);

      // Rebuilding PKT-ONE with a different zip drops its stale unconfirmed row for shared-base-15.zip
      const shaC = 'cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc';
      runCli(root, ['packets', 'shared', 'add', shaC, 'shared-base-16.zip', 'PKT-ONE', '--epoch', String(newEp + 10)]);
      const afterRebuild = runCli(root, ['packets', 'shared', 'check', 'shared-base-15.zip', '--for', 'PKT-TWO'], {expectStatus: 1});
      assert.match(afterRebuild.stdout, /attach/);

      // `before` reminds (non-blocking) when a launch draft asks to attach the same zip twice, or one already on the machine
      const dupDraft = 'Two packets to launch:\n- PKT-ONE: attach pkt-one.zip and shared-base-15.zip\n- PKT-TWO: attach pkt-two.zip and shared-base-15.zip';
      const dupOut = runCli(root, ['before', '--kind', 'owner', dupDraft]).stdout;
      assert.match(dupOut, /SHARED ZIP: shared-base-15\.zip is named on 2 lines/);
      assert.match(dupOut, /PASS/);

      const alreadyDraft = 'Launch PKT-THREE: attach pkt-three.zip and shared-base-4.zip.';
      const alreadyOut = runCli(root, ['before', '--kind', 'owner', alreadyDraft]).stdout;
      assert.match(alreadyOut, /SHARED ZIP: shared-base-4\.zip is already on the machine \(sent with PKT-EARLY\)/);
      assert.match(alreadyOut, /PASS/);
    } finally {
      rmSync(root, {recursive: true, force: true});
    }
  });
});
