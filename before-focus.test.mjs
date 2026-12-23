import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {mkdtempSync, rmSync, writeFileSync, existsSync, mkdirSync, readFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname, join, resolve} from 'node:path';
import {describe, it} from 'node:test';
import {fileURLToPath} from 'node:url';
import {focusStepSnippet} from './before.mjs';

function ownRules(root, extra = {}) {
  const file = join(root, 'records', 'config.json');
  const {platforms, ...before} = JSON.parse(readFileSync(new URL('./own-rules.fixture.json', import.meta.url), 'utf8'));
  const had = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : {};
  mkdirSync(join(root, 'records'), {recursive: true});
  writeFileSync(file, JSON.stringify({...had, platforms, before: {...had.before, ...before}, ...extra}));
}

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

  it('surfaces public-only style rules on --kind public only, IDF-ranked DECIDED in before & hook pre, and rare-stem decisions in short hook prompts', () => {
    const root = mkdtempSync(join(tmpdir(), 'recollector2-before-focus-'));
    try {
      runCli(root, ['init']);
      const word = q => /recorded (\S+)/.exec(runCli(root, ['save', '--source=prompt', q]).stdout)[1];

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
      const pubOut = runCli(root, ['check', '--kind', 'public', pubDraft]).stdout;
      assert.match(pubOut, /REMINDERS \(non-blocking\):/);
      assert.match(pubOut, /\[public-copy\] 2\. Never write storybook phrases/);
      assert.match(pubOut, /PASS/);

      const pktOut = runCli(root, ['check', '--kind', 'packet', 'Internal build notes; check compile flags.']).stdout;
      assert.doesNotMatch(pktOut, /\[public-copy\]/);
      assert.match(pktOut, /PASS/);

      const cAllowance = word('always spend the full xenon quota from 100% down to 0% with no reserve');
      runCli(root, ['decide', '--procedure', '--title', 'Xenon runners', '--when', 'xenon, quota, runner',
        '--body', '1. Check host health before starting work and read metrics directly, never forum posts. Rotate temporary logs cleanly after every completed job so disk usage remains low across the cluster.']);
      runCli(root, ['decide', 'Xenon quota is always used from 100% to 0% with never a reserve percentage', '--name', 'xenon-use-to-zero', '--words', cAllowance, '--pin', '--into', 'xenon-runners:1']);

      for (let i = 1; i <= 20; i++) {
        runCli(root, ['decide', `General code free policy number ${i} about caps and limits`, '--name', `filler-${i}`, ...(i === 1 ? ['--pin'] : [])]);
      }

      const reserveOut = runCli(root, ['check', '--kind', 'owner', 'Xenon quota is at 8% so I will keep an 8% reserve until reset.']).stdout;
      assert.match(reserveOut, /DECIDED \[xenon-use-to-zero\]/);
      assert.match(reserveOut, /PASS/);

      const promptOut = runCli(root, ['hook', 'prompt'], {input: JSON.stringify({prompt: "how's our xenon balance?"})}).stdout;
      assert.match(promptOut, /RECORDED DECISIONS/);
      assert.match(promptOut, /Xenon quota is always used from 100% to 0%/);
      assert.match(promptOut, /always spend the full xenon quota from 100% down to 0%/);

      const cCobalt = word('keep the cobalt free-tier toggle switch on by default in storage');
      runCli(root, ['decide', 'Cobalt storage keeps the free-tier guard toggle switch on by default', '--name', 'cobalt-guard-toggle', '--words', cCobalt, '--spec', 'cloud-sync']);

      const msgDraft = 'Drop the cobalt storage free-tier guard toggle switch and enforce a hard cap in code instead.';
      const beforeMsg = runCli(root, ['check', '--kind', 'owner', msgDraft]).stdout;
      assert.match(beforeMsg, /DECIDED \[cobalt-guard-toggle\][^\n]*\(OWED: no test\)/);

      const preOut = runCli(root, ['hook', 'pre'], {
        input: JSON.stringify({tool_name: 'mcp__remote__send_message', tool_input: {message: msgDraft}}),
      }).stdout;
      const preCtx = JSON.parse(preOut).hookSpecificOutput.additionalContext;
      assert.match(preCtx, /^DECIDED BEFORE: Cobalt storage keeps the free-tier guard toggle switch on by default[^\n]*\[cobalt-guard-toggle\]$/m);
      const badCite = cCobalt.replace(/[0-9a-f]{4}$/, m => (m === '0000' ? '1111' : '0000'));
      const citeCtx = JSON.parse(runCli(root, ['hook', 'pre'], {
        input: JSON.stringify({tool_name: 'mcp__remote__send_message', tool_input: {message: `Use his ${badCite} in the trailer.`}}),
      }).stdout).hookSpecificOutput.additionalContext;
      assert.match(citeCtx, /WRONG CITE IN THIS MESSAGE/);
      assert.ok(citeCtx.includes(badCite));

      const shaA = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
      const shaB = 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';
      const oldEp = Math.floor((Date.now() - 3600000) / 1000);
      const newEp = Math.floor((Date.now() + 60000) / 1000);
      const cfgFile = join(root, 'records', 'config.json');
      writeFileSync(cfgFile, JSON.stringify({plugins: ['deliver']}));
      runCli(root, ['packets', 'shared', 'add', shaA, 'shared-base-4.zip', 'PKT-EARLY', '--epoch', String(oldEp)]);
      runCli(root, ['save', 'launched early packet']);
      runCli(root, ['packets', 'shared', 'add', shaB, 'shared-base-15.zip', 'PKT-ONE', '--epoch', String(newEp)]);

      const batchCheck = runCli(root, ['packets', 'shared', 'check', 'shared-base-15.zip', '--for', 'PKT-TWO']);
      assert.match(batchCheck.stdout, /goes with PKT-ONE in this batch/);
      const selfCheck = runCli(root, ['packets', 'shared', 'check', 'shared-base-15.zip', '--for', 'PKT-ONE'], {expectStatus: 1});
      assert.match(selfCheck.stdout, /attach/);

      const shaC = 'cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc';
      runCli(root, ['packets', 'shared', 'add', shaC, 'shared-base-16.zip', 'PKT-ONE', '--epoch', String(newEp + 10)]);
      const afterRebuild = runCli(root, ['packets', 'shared', 'check', 'shared-base-15.zip', '--for', 'PKT-TWO'], {expectStatus: 1});
      assert.match(afterRebuild.stdout, /attach/);

      const dupDraft = 'Two packets to launch:\n- PKT-ONE: attach pkt-one.zip and shared-base-15.zip\n- PKT-TWO: attach pkt-two.zip and shared-base-15.zip';
      const dupOut = runCli(root, ['check', '--kind', 'owner', dupDraft]).stdout;
      assert.match(dupOut, /SHARED ZIP: shared-base-15\.zip is named on 2 lines/);
      assert.match(dupOut, /PASS/);

      const alreadyDraft = 'Launch PKT-THREE: attach pkt-three.zip and shared-base-4.zip.';
      const alreadyOut = runCli(root, ['check', '--kind', 'owner', alreadyDraft]).stdout;
      assert.match(alreadyOut, /SHARED ZIP: shared-base-4\.zip is already on the machine \(sent with PKT-EARLY\)/);
      assert.match(alreadyOut, /PASS/);
    } finally {
      rmSync(root, {recursive: true, force: true});
    }
  });
  it('stops an owner draft that names an idea as not built or worth doing until it is held', () => {
    const root = mkdtempSync(join(tmpdir(), 'recollector2-unbuilt-'));
    try {
      runCli(root, ['init']);
      ownRules(root);
      const draft = 'The study found five faults and fixed them.\n\nNot built yet, worth doing: the app could keep a bookmark to reopen its file.';
      const stop = runCli(root, ['check', '--kind', 'owner', draft], {expectStatus: 3}).stdout;
      assert.match(stop, /unbuilt-ideas/);
      runCli(root, ['check', '--kind', 'owner', 'The study found five faults and fixed them all.']);
      runCli(root, ['check', '--kind', 'owner', '--ok', 'held: keep-a-bookmark', draft]);
    } finally {
      rmSync(root, {recursive: true, force: true});
    }
  });
  it("stops a draft that breaks one of the project's standing refusals in config before.never", () => {
    const root = mkdtempSync(join(tmpdir(), 'recollector2-never-'));
    try {
      runCli(root, ['init']);
      const cfgPath = join(root, 'records', 'config.json'), cfg = {};
      cfg.before = {never: [{id: 'gpu-stays', match: '\\b(?:remov|retir|drop|cut)\\w*\\b[^.\\n]*\\bGPU\\b', line: 'GPU code is never offered for removal.', except: 'capture-complete'}]};
      writeFileSync(cfgPath, JSON.stringify(cfg, null, 2));
      const draft = 'The module is 419 KB.\n\nIf the new route is as fast, we retire the GPU route.';
      const stop = runCli(root, ['check', '--kind', 'owner', draft], {expectStatus: 3}).stdout;
      assert.match(stop, /gpu-stays/);
      runCli(root, ['check', '--kind', 'owner', 'The module is 419 KB and its GPU route stays.']);
      runCli(root, ['check', '--kind', 'owner', 'We retire the GPU route from capture-complete as asked.']);
    } finally {
      rmSync(root, {recursive: true, force: true});
    }
  });
});
