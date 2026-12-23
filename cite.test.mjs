import {describe, it, beforeEach, afterEach} from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname, join, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {loadConfig, loadWords} from './core.mjs';
import {beforeReport} from './before.mjs';
import {attributions, checkCites, quoteFound} from './cite.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const RECOLLECTOR = resolve(HERE, 'recollector.mjs');
const LIVE_RECORDS_ROOT = process.env.RECOLLECTOR_LIVE_RECORDS || '/nonexistent/records';
const TEST_ENV = {...process.env, GIT_ALLOW_PROTOCOL: 'file', GIT_TERMINAL_PROMPT: '0',
  GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: process.platform === 'win32' ? 'NUL' : '/dev/null'};
for (const k of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_AUTHOR_NAME', 'GIT_AUTHOR_EMAIL', 'GIT_COMMITTER_NAME', 'GIT_COMMITTER_EMAIL']) delete TEST_ENV[k];

function runCli(root, args, expectStatus = 0, input = '') {
  const res = spawnSync(process.execPath, [RECOLLECTOR, '--root', root, ...args], {
    cwd: root, timeout: 15000, encoding: 'utf8', env: TEST_ENV, input,
  });
  if (res.error) throw res.error;
  if (expectStatus === 'fail') assert.notEqual(res.status, 0, `${args.join(' ')}\n${res.stdout}${res.stderr}`);
  else if (expectStatus !== null) assert.equal(res.status, expectStatus, `${args.join(' ')}\n${res.stdout}${res.stderr}`);
  return res;
}

function writeWordsFile(root, day, entries) {
  const dir = join(root, 'records', 'words');
  mkdirSync(dir, {recursive: true});
  const blocks = entries.map(e => [
    `## ${e.id}`,
    `time: ${e.time}`,
    ...(e.source ? [`source: ${e.source}`] : []),
    ...(e.tags ? [`tags: ${e.tags}`] : []),
    '',
    ...String(e.quote).split('\n').map(l => `> ${l}`),
    '',
  ].join('\n'));
  writeFileSync(join(dir, `${day}.md`), `---\ndate: ${day}\n---\n\n# Owner words, ${day}\n\n${blocks.join('\n')}`);
}

describe('Recollector 2.0 item 1: person words checked, not trusted (tool/cite.mjs)', () => {
  let root;

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'recollector2-cite-test-'));
    runCli(root, ['init']);
    writeFileSync(join(root, 'records', 'config.json'), JSON.stringify({
      timezone: 'Australia/Perth',
      tzLabel: 'AWST',
      person: {name: 'Sam', pronouns: ['he', 'his', 'him']},
      lanes: {lead: {name: 'Lead', holder: 'lead'}},
    }, null, 2) + '\n');
    writeWordsFile(root, '2026-03-05', [
      {
        id: 'w-20260305-185512aa',
        time: '2026-03-05 18:55 AWST',
        quote: 'maybe we could look at making tag finder plugins only if nobody else already covers it',
      },
      {
        id: 'w-20260305-190322bb',
        time: '2026-03-05 19:03 AWST',
        quote: 'build Note Sorter for Acme only because the market already has plenty of tag finders',
      },
    ]);
    writeWordsFile(root, '2026-03-07', [
      {
        id: 'w-20260307-1545287e',
        time: '2026-03-07 15:45 AWST',
        quote: "I never asked for a tag finder for acme? I said sorter only because we found there's already plenty",
      },
      {
        id: 'w-20260307-15505445',
        time: '2026-03-07 15:50 AWST',
        quote: 'work with the lead on a second draft of the handbook so it is shorter and clearer for everyone',
      },
      {
        id: 'w-20260307-155210cc',
        time: '2026-03-07 15:52 AWST',
        source: 'relay',
        quote: '@"/tmp/return.zip" worker report says ship the experimental flux capacitor immediately',
      },
    ]);
  });

  afterEach(() => {
    rmSync(root, {recursive: true, force: true});
  });

  it('1. a full cite that exists passes; one digit off fails and names the cite of that minute as near', () => {
    const cfg = loadConfig(root);
    const ok = checkCites(root, cfg, 'See 2026-03-07#w-20260307-15505445 for the goal.');
    assert.deepEqual(ok, []);

    const misses = checkCites(root, cfg, 'See 2026-03-07#w-20260307-15501640 for the goal.');
    assert.equal(misses.length, 1);
    assert.equal(misses[0].cite, '2026-03-07#w-20260307-15501640');
    assert.ok(misses[0].near.some(e => e.cite === '2026-03-07#w-20260307-15505445'));
    assert.match(misses[0].message, /no recorded words have the cite 2026-03-07#w-20260307-15501640/);
    assert.match(misses[0].message, /2026-03-07#w-20260307-15505445/);
    assert.match(misses[0].message, /work with the lead on a second draft/);

    const stopRes = runCli(root, ['check', 'See 2026-03-07#w-20260307-15501640 for the goal.'], 3);
    assert.match(stopRes.stdout, /no recorded words have the cite 2026-03-07#w-20260307-15501640/);
    assert.match(stopRes.stdout, /2026-03-07#w-20260307-15505445/);
  });

  it('2. item update --note, item open --next, lane --goal, decide, word --context, and note refuse an unknown cite and write nothing', () => {
    const badCite = '2026-03-07#w-20260307-15501640';
    runCli(root, ['item', 'open', 'Existing task', '--name', 'existing-task', '--next', 'Do work']);
    const itemPath = join(root, 'records', 'work', 'existing-task.md');
    const beforeItem = readFileSync(itemPath, 'utf8');

    const upd = runCli(root, ['item', 'update', 'existing-task', '--note', `his ${badCite}`], 'fail');
    assert.match(upd.stderr, /no recorded words have the cite 2026-03-07#w-20260307-15501640/);
    assert.match(upd.stderr, /2026-03-07#w-20260307-15505445/);
    assert.equal(readFileSync(itemPath, 'utf8'), beforeItem, 'item update must write nothing on bad cite');

    const doneBad = runCli(root, ['item', 'done', 'existing-task', '--outcome', `landed per ${badCite}`], 'fail');
    assert.match(doneBad.stderr, /no recorded words have the cite/);
    assert.ok(existsSync(itemPath), 'item done must not unlink item on bad cite');

    const openBad = runCli(root, ['item', 'open', 'New task', '--name', 'new-task', '--next', `follow ${badCite}`], 'fail');
    assert.match(openBad.stderr, /no recorded words have the cite/);
    assert.ok(!existsSync(join(root, 'records', 'work', 'new-task.md')), 'item open must write nothing on bad cite');

    const cfgPath = join(root, 'records', 'config.json');
    const beforeCfg = readFileSync(cfgPath, 'utf8');
    const laneBad = runCli(root, ['board', 'lead', '--goal', badCite], 'fail');
    assert.match(laneBad.stderr, /no recorded words have the cite/);
    assert.match(laneBad.stderr, /2026-03-07#w-20260307-15505445/);
    assert.equal(readFileSync(cfgPath, 'utf8'), beforeCfg, 'lane --goal must write nothing on bad cite');

    const decBad = runCli(root, ['decide', `Follow ${badCite}`, '--name', 'bad-dec', '--words', '2026-03-07#w-20260307-15505445'], 'fail');
    assert.match(decBad.stderr, /no recorded words have the cite/);
    assert.ok(!existsSync(join(root, 'records', 'decisions', 'bad-dec.md')));

    const decBodyBad = runCli(root, ['decide', 'Valid title', '--name', 'bad-dec-body', '--words', '2026-03-07#w-20260307-15505445', '--body', `Refers to ${badCite}`], 'fail');
    assert.match(decBodyBad.stderr, /no recorded words have the cite/);
    assert.ok(!existsSync(join(root, 'records', 'decisions', 'bad-dec-body.md')));

    const wordsPath = join(root, 'records', 'words', '2026-03-07.md');
    const beforeWords = readFileSync(wordsPath, 'utf8');
    const noteBad = runCli(root, ['save', '--note', '2026-03-07#w-20260307-15505445', `see ${badCite}`], 'fail');
    assert.match(noteBad.stderr, /no recorded words have the cite/);
    assert.equal(readFileSync(wordsPath, 'utf8'), beforeWords);

    const wordCtxBad = runCli(root, ['save', '--context', `replying to ${badCite}`, 'Keep the build green.'], 'fail');
    assert.match(wordCtxBad.stderr, /no recorded words have the cite/);
  });

  it('3. his words with the right cite passes; with a cite of another minute it stops and names the right cite', () => {
    const right = '2026-03-07#w-20260307-15505445';
    const wrong = '2026-03-07#w-20260307-1545287e';

    const okRes = runCli(root, ['check', `His words (${right}): "work with the lead on a second draft of the handbook".`], 0);
    assert.match(okRes.stdout, /PASS/);

    const badRes = runCli(root, ['check', `His words (${wrong}): "work with the lead on a second draft of the handbook".`], 3);
    assert.match(badRes.stdout, /STOP: "work with the lead on a second draft of the handbook" is in 2026-03-07#w-20260307-15505445/);
    assert.match(badRes.stdout, new RegExp(`not ${wrong}`));
  });

  it('4. a quote with ... passes when each fragment is in the entry in order; out of order stops', () => {
    const cfg = loadConfig(root);
    const words = loadWords(root, cfg);
    const cite = '2026-03-05#w-20260305-185512aa';

    const inOrder = quoteFound('maybe we could look at ... tag finder plugins ... if nobody else already covers it', words, [cite]);
    assert.equal(inOrder.found, true);

    const outOrder = quoteFound('if nobody else already covers it ... maybe we could look at', words, [cite]);
    assert.equal(outOrder.found, false);

    const okDraft = `His words (${cite}): "maybe we could look at ... tag finder plugins ... if nobody else already covers it".`;
    assert.match(runCli(root, ['check', okDraft], 0).stdout, /PASS/);

    const badDraft = `His words (${cite}): "if nobody else already covers it ... maybe we could look at".`;
    const stopRes = runCli(root, ['check', badDraft], 3);
    assert.match(stopRes.stdout, /STOP:.*not in the person's recorded words/);
  });

  it('5. curly quotes, a trailing period, case and doubled spaces in the draft still match', () => {
    const draft = 'His words (2026-03-07#w-20260307-15505445): \u201cWORK  with   the lead on a second draft of the handbook.\u201d';
    const res = runCli(root, ['check', draft], 0);
    assert.match(res.stdout, /PASS/);

    const apostropheDraft = 'He said (2026-03-07#w-20260307-1545287e): \u201cI said sorter only because we found there\u2019s already plenty.\u201d';
    assert.match(runCli(root, ['check', apostropheDraft], 0).stdout, /PASS/);
  });

  it('6. a quote whose only match is a source: relay entry stops with the relay line', () => {
    const draft = 'He said "ship the experimental flux capacitor immediately".';
    const res = runCli(root, ['check', draft], 3);
    assert.match(res.stdout, /STOP: "ship the experimental flux capacitor immediately" is a relay \(2026-03-07#w-20260307-155210cc: an upload or a worker's report\), not the person's words/);
  });

  it('7. paraphrase with no quote prints reminder cleared by --ok; made-up quote stops and --ok does not clear it', () => {
    const paraphraseDraft = 'His word asked for Tag Finder for Acme (5 Mar 18:55).';
    const remRes = runCli(root, ['check', paraphraseDraft], 0);
    assert.match(remRes.stdout, /PARAPHRASE:.*puts words in the person's mouth\. Quote them, or write it as the lead's aim/);
    assert.match(remRes.stdout, /PASS/);

    const clearedRes = runCli(root, ['check', paraphraseDraft, '--ok', 'summarizing the 5 Mar discussion'], 0);
    assert.doesNotMatch(clearedRes.stdout, /PARAPHRASE:/);
    assert.match(clearedRes.stdout, /PASS/);

    const fakeQuoteDraft = 'His word asked for "build Tag Finder for Acme right now" (5 Mar 18:55).';
    const stopRes = runCli(root, ['check', fakeQuoteDraft], 3);
    assert.match(stopRes.stdout, /STOP: "build Tag Finder for Acme right now" is not in the person's recorded words/);
    assert.match(stopRes.stdout, /grep -n "/);

    const stillStopped = runCli(root, ['check', fakeQuoteDraft, '--ok', 'trying to waive a fake quote'], 3);
    assert.match(stillStopped.stdout, /STOP: "build Tag Finder for Acme right now" is not in the person's recorded words/);
    assert.doesNotMatch(stillStopped.stdout, /PASS/);
  });

  it('8. you said checks only in --kind owner drafts; he said checks in every kind', () => {
    const youFake = 'You said "build the warp drive by friday".';
    const heFake = 'He said "build the warp drive by friday".';

    for (const kind of ['general', 'mail', 'packet', 'brief', 'message']) {
      assert.match(runCli(root, ['check', '--kind', kind, youFake], 0).stdout, /PASS/, `you said should pass in --kind ${kind}`);
      const heRes = runCli(root, ['check', '--kind', kind, heFake], 3);
      assert.match(heRes.stdout, /STOP: "build the warp drive by friday" is not in the person's recorded words/, `he said must stop in --kind ${kind}`);
    }

    const ownerBad = runCli(root, ['check', '--kind', 'owner', youFake], 3);
    assert.match(ownerBad.stdout, /STOP: "build the warp drive by friday" is not in the person's recorded words/);

    const ownerGood = runCli(root, ['check', '--kind', 'owner', 'You said "work with the lead on a second draft of the handbook".'], 0);
    assert.match(ownerGood.stdout, /PASS/);
  });

  it('9. not his words, the lead\'s aim and our call print nothing', () => {
    const cfg = loadConfig(root);
    const lines = [
      'Not his words: target 500,000 B for the release.',
      'No word of his requested the extra toolbar.',
      "The lead's aim: 500,000 B.",
      'Dropping the old shim is our call.',
    ];
    for (const line of lines) {
      assert.equal(attributions(line, cfg).length, 0, `expected no attribution for: ${line}`);
      const res = runCli(root, ['check', line], 0);
      assert.doesNotMatch(res.stdout, /STOP:|PARAPHRASE:/, line);
      assert.match(res.stdout, /PASS/, line);
    }
  });

  it('10. short cite resolves on draft date or named day, and a minute with no entry stops with nearest entries', () => {
    const onDraftDate = 'Date: 2026-03-07\n\nHis 15:50 words "work with the lead on a second draft of the handbook" set the plan.';
    assert.match(runCli(root, ['check', onDraftDate], 0).stdout, /PASS/);

    const onNamedDay = 'His 5 Mar 18:55 words "maybe we could look at" were conditional.';
    assert.match(runCli(root, ['check', onNamedDay], 0).stdout, /PASS/);

    const wrongMinute = 'Date: 2026-03-07\n\nHis 15:45 words "work with the lead on a second draft of the handbook" set the plan.';
    const wrongRes = runCli(root, ['check', wrongMinute], 3);
    assert.match(wrongRes.stdout, /STOP: "work with the lead on a second draft of the handbook" is in 2026-03-07#w-20260307-15505445/);

    const emptyMinute = 'Date: 2026-03-07\n\nHis 15:49 words "work with the lead on a second draft of the handbook" set the plan.';
    const emptyRes = runCli(root, ['check', emptyMinute], 3);
    assert.match(emptyRes.stdout, /STOP: the person wrote nothing at 7 Mar 15:49\. The nearest:/);
    assert.match(emptyRes.stdout, /2026-03-07#w-20260307-15505445/);
  });

  it('11. project config naming another person and pronouns checks she said and Ana\'s words and ignores he said', () => {
    writeFileSync(join(root, 'records', 'config.json'), JSON.stringify({
      timezone: 'UTC',
      tzLabel: 'UTC',
      person: {name: 'Ana', pronouns: ['she', 'her']},
    }, null, 2) + '\n');
    const cfg = loadConfig(root);

    assert.equal(attributions('He said "something completely invented".', cfg).length, 0);
    assert.match(runCli(root, ['check', 'He said "something completely invented".'], 0).stdout, /PASS/);

    assert.equal(attributions('She said "something completely invented".', cfg).length, 1);
    assert.match(runCli(root, ['check', 'She said "something completely invented".'], 3).stdout, /STOP: "something completely invented" is not in the person's recorded words/);

    assert.equal(attributions('Ana\'s words "something completely invented" are clear.', cfg).length, 1);
    assert.match(runCli(root, ['check', 'Ana\'s words "something completely invented" are clear.'], 3).stdout, /STOP: "something completely invented" is not in the person's recorded words/);

    assert.match(runCli(root, ['check', 'She said "work with the lead on a second draft of the handbook".'], 0).stdout, /PASS/);
  });

  it('12. draft with no attribution and no cite costs under 5 ms extra on ~3,900 word entries, and trigram index makes lookups fast', () => {
    const benchRoot = existsSync(join(LIVE_RECORDS_ROOT, 'records', 'words')) ? LIVE_RECORDS_ROOT : (() => {
      const synth = mkdtempSync(join(tmpdir(), 'recollector2-cite-bench-'));
      runCli(synth, ['init']);
      const entries = [];
      for (let i = 0; i < 3870; i++) {
        const hh = String(Math.floor(i / 200) % 24).padStart(2, '0');
        const mm = String(i % 60).padStart(2, '0');
        entries.push({
          id: `w-20260307-${hh}${mm}${String(i % 97).padStart(2, '0')}`,
          time: `2026-03-07 ${hh}:${mm} UTC`,
          quote: `synthetic owner message number ${i} discussing release pipeline builds and verification checks for module alpha${i}\nline two detail ${i}\nline three context ${i}`,
        });
      }
      writeWordsFile(synth, '2026-03-07', entries);
      return synth;
    })();
    try {
      const cfg = loadConfig(benchRoot);
      const plainDraft = 'We finished porting the build script and verified the unit suite on the integration branch. All checks are green.';
      checkCites(benchRoot, cfg, plainDraft);
      attributions(plainDraft, cfg);

      const t0 = performance.now();
      for (let i = 0; i < 10; i++) {
        assert.deepEqual(checkCites(benchRoot, cfg, plainDraft), []);
        assert.deepEqual(attributions(plainDraft, cfg), []);
      }
      const perRunMs = (performance.now() - t0) / 10;
      assert.ok(perRunMs < 5, `expected cite check overhead on plain draft < 5 ms, got ${perRunMs.toFixed(2)} ms`);

      const words = loadWords(benchRoot, cfg);
      const sample = words.allEntries.find(e => e.source !== 'relay' && e.quote.split(/\s+/).length >= 8);
      assert.ok(sample, 'expected at least one non-relay word entry');
      const snippet = sample.quote.replace(/\s+/g, ' ').trim().split(' ').slice(0, 6).join(' ');

      const first = quoteFound(snippet, words);
      assert.equal(first.found, true);
      const tLookup = performance.now();
      for (let i = 0; i < 50; i++) {
        assert.equal(quoteFound(snippet, words).found, true);
      }
      const lookupMs = (performance.now() - tLookup) / 50;
      assert.ok(lookupMs < 2, `expected indexed quoteFound lookup < 2 ms, got ${lookupMs.toFixed(2)} ms`);
    } finally {
      if (benchRoot !== LIVE_RECORDS_ROOT) rmSync(benchRoot, {recursive: true, force: true});
    }
  });

  it('13. shadow regressions: ignores negated verbs, tool meta references, self-owned mail times, agent quotes, and reads Sent: header date', () => {
    const negVerb = 'Date: 2026-03-07\n\nHe wrote nothing between 00:52 and 08:23, so every packet waited.';
    const negRes = runCli(root, ['check', negVerb], 0);
    assert.doesNotMatch(negRes.stdout, /STOP:|PARAPHRASE:/);

    const selfTime = 'Date: 2026-03-07\n\nRelease name: 9.0.0 (his 15:50 word, my 15:57 mail): "work with the lead on a second draft of the handbook".';
    const selfRes = runCli(root, ['check', selfTime], 0);
    assert.doesNotMatch(selfRes.stdout, /STOP:/);

    const metaDraft = [
      'decide --chose A --not "B|C" writes a "No: B" decision (--open needs the person\'s words).',
      'Parking needs the person\'s words too: an agent\'s "waits after X" prints as the agent\'s note.',
    ].join('\n');
    const metaRes = runCli(root, ['check', metaDraft], 0);
    assert.doesNotMatch(metaRes.stdout, /STOP:|PARAPHRASE:/);

    const mailDraft = [
      '---',
      'from: lead',
      'to: peer',
      'sent: 2026-03-05 19:10 UTC',
      'subject: Plugin note',
      '---',
      '',
      'Per his 18:55 words "maybe we could look at", this stays optional.',
    ].join('\n');
    const mailRes = runCli(root, ['check', mailDraft], 0);
    assert.match(mailRes.stdout, /PASS/);
    assert.doesNotMatch(mailRes.stdout, /STOP:/);
  });

  it('14. a quoted label written by a worker is not attributed to the person even when the sentence mentions their words', () => {
    const labelDraft = 'If a rule from his words is about process rather than the product, list it as "not a product rule" so the lead moves it.';
    const labelRes = runCli(root, ['check', labelDraft], 0);
    assert.match(labelRes.stdout, /PASS/);
    assert.doesNotMatch(labelRes.stdout, /STOP:|not a product rule/);

    const againstDraft = 'Check every rule against his words and mark any non-product rule as "not a product rule" in the report.';
    const againstRes = runCli(root, ['check', againstDraft], 0);
    assert.match(againstRes.stdout, /PASS/);
    assert.doesNotMatch(againstRes.stdout, /STOP:|PARAPHRASE:/);

    const mixedOk = 'He said "work with the lead on a second draft of the handbook", so list any process rule as "not a product rule" so the lead moves it.';
    const mixedOkRes = runCli(root, ['check', mixedOk], 0);
    assert.match(mixedOkRes.stdout, /PASS/);
    assert.doesNotMatch(mixedOkRes.stdout, /STOP:/);

    const mixedBad = 'He said "invented promise never spoken", so list any process rule as "not a product rule" so the lead moves it.';
    const mixedBadRes = runCli(root, ['check', mixedBad], 3);
    assert.match(mixedBadRes.stdout, /STOP: "invented promise never spoken" is not in the person's recorded words/);
    assert.doesNotMatch(mixedBadRes.stdout, /not a product rule/);

    const afterBad = '"invented promise never spoken", he said.';
    const afterBadRes = runCli(root, ['check', afterBad], 3);
    assert.match(afterBadRes.stdout, /STOP: "invented promise never spoken" is not in the person's recorded words/);
  });

  it('15. decide --words warns when title adds an unquoted numeric figure, and --supersedes rewrites the step it held', () => {
    const cite = /recorded (\S+)/.exec(runCli(root, ['save', 'focus on visual quality rather than gaming one metric']).stdout)[1];
    const warnRes = runCli(root, ['decide', 'Metric gap must stay within +0.25% of reference', '--name', 'metric-gap', '--words', cite], 0);
    assert.match(warnRes.stderr, /Warning: title includes figure\(s\) not in the cited words \(\+0\.25%\)/);

    const citeWithFig = /recorded (\S+)/.exec(runCli(root, ['save', 'spend the quota from 100% down to 0%']).stdout)[1];
    const cleanRes = runCli(root, ['decide', 'Quota runs from 100% to 0%', '--name', 'quota-zero', '--words', citeWithFig], 0);
    assert.doesNotMatch(cleanRes.stderr, /title includes figure/);

    runCli(root, ['decide', '--procedure', '--title', 'Runners', '--when', 'runner, quota', '--owner', 'the lead', '--body', '1. Check runner status.\n']);
    runCli(root, ['decide', 'Hold a 10% runner reserve before reset', '--name', 'old-reserve', '--into', 'runners'], 0);
    assert.match(readFileSync(join(root, 'records', 'procedures', 'runners.md'), 'utf8'), /^2\. Hold a 10% runner reserve before reset\.$/m);
    runCli(root, ['decide', 'Quota runs from 100% to 0% with no reserve', '--name', 'new-zero', '--words', citeWithFig, '--supersedes', 'old-reserve'], 0);
    const runners = readFileSync(join(root, 'records', 'procedures', 'runners.md'), 'utf8');
    assert.equal(runners.includes('10% runner reserve'), false);
    assert.match(runners, new RegExp(`^2\\. Quota runs from 100% to 0% with no reserve\\. \\(${citeWithFig}\\)$`, 'm'));
    assert.match(runners, new RegExp(`^words: ${citeWithFig}$`, 'm'));

    runCli(root, ['decide', '--procedure', '--title', 'Records', '--when', 'quality record', '--owner', 'the lead', '--body', `1. A quality record names its picture and its date. (${citeWithFig})\n2. Quality choices are low, high and lossless. (${citeWithFig})\n`]);
    runCli(root, ['decide', 'Quality choices are low, high and lossless', '--name', 'choices-old', '--words', citeWithFig, '--pin'], 0);
    runCli(root, ['decide', 'Quality choices are small, sharp and exact', '--name', 'choices-new', '--words', citeWithFig, '--supersedes', 'choices-old'], 0);
    const records = readFileSync(join(root, 'records', 'procedures', 'records.md'), 'utf8');
    assert.match(records, /^1\. A quality record names its picture and its date\./m);
    assert.match(records, /^2\. Quality choices are small, sharp and exact\./m);
    runCli(root, ['decide', 'The gallery opens on Mondays', '--name', 'gallery-old', '--words', citeWithFig, '--pin'], 0);
    runCli(root, ['decide', 'The gallery opens on Tuesdays', '--name', 'gallery-new', '--words', citeWithFig, '--supersedes', 'gallery-old'], 0);
    assert.equal(readFileSync(join(root, 'records', 'procedures', 'records.md'), 'utf8'), records, 'a decision no step says changes no step');
  });
  it('16. a quoted commit subject the records hook writes (config hookSubjects) is not a quote of the person', () => {
    const cfgPath = join(root, 'records', 'config.json');
    const raw = JSON.parse(readFileSync(cfgPath, 'utf8'));
    const draft = 'Have the hook commit and push that line the way it commits his words ("Records: kept as written"), one commit.';
    let res = runCli(root, ['check', draft], null);
    assert.match(res.stdout, /Records: kept as written. is not in the person/, 'without hookSubjects the subject reads as his words');
    writeFileSync(cfgPath, JSON.stringify({...raw, hookSubjects: ['Records: kept as written', 'Words: his message']}, null, 2) + '\n');
    const cfg = loadConfig(root);
    assert.deepEqual(attributions(draft, cfg), []);
    res = runCli(root, ['check', draft], null);
    assert.doesNotMatch(res.stdout, /kept as written. is not in the person|PARAPHRASE/, res.stdout);
    const mixed = 'He said "ship the flux capacitor tonight" and the hook wrote "Records: kept as written".';
    assert.deepEqual(attributions(mixed, cfg).flatMap(a => a.quotes), ['ship the flux capacitor tonight']);
  });
});
