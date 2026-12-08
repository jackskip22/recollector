import {describe, it, beforeEach, afterEach} from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname, join, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {beforeReport, loadConfig, loadWords} from './core.mjs';
import {attributions, checkCites, quoteFound} from './cite.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const RECOLLECTOR = resolve(HERE, 'recollector.mjs');
const LIVE_RECORDS_ROOT = '/home/user/records-wt';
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
    runCli(root, ['init', '--no-billing-guard']);
    writeFileSync(join(root, 'records', 'config.json'), JSON.stringify({
      timezone: 'Australia/Perth',
      tzLabel: 'AWST',
      person: {name: 'Jack', pronouns: ['he', 'his', 'him']},
      lanes: {lead: {name: 'Lead', holder: 'lead'}},
    }, null, 2) + '\n');
    writeWordsFile(root, '2026-12-05', [
      {
        id: 'w-20261205-185512aa',
        time: '2026-12-05 18:55 AWST',
        quote: 'perhaps we should consider making opus converter plugins only if we fill demand not already met',
      },
      {
        id: 'w-20261205-190322bb',
        time: '2026-12-05 19:03 AWST',
        quote: 'build Video Shrinker for Obsidian only because there are already too many opus converters',
      },
    ]);
    writeWordsFile(root, '2026-12-07', [
      {
        id: 'w-20261207-1545287e',
        time: '2026-12-07 15:45 AWST',
        quote: "my words never said to make opus converter for obsidian? I said shrinker only because we identified there's already too many",
      },
      {
        id: 'w-20261207-15505445',
        time: '2026-12-07 15:50 AWST',
        quote: 'collaborate with lead on a new 2.0 revision to make our operations more efficient, effective and professional, and automatic',
      },
      {
        id: 'w-20261207-155210cc',
        time: '2026-12-07 15:52 AWST',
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
    const ok = checkCites(root, cfg, 'See 2026-12-07#w-20261207-15505445 for the goal.');
    assert.deepEqual(ok, []);

    const misses = checkCites(root, cfg, 'See 2026-12-07#w-20261207-15501640 for the goal.');
    assert.equal(misses.length, 1);
    assert.equal(misses[0].cite, '2026-12-07#w-20261207-15501640');
    assert.ok(misses[0].near.some(e => e.cite === '2026-12-07#w-20261207-15505445'));
    assert.match(misses[0].message, /no recorded words have the cite 2026-12-07#w-20261207-15501640/);
    assert.match(misses[0].message, /2026-12-07#w-20261207-15505445/);
    assert.match(misses[0].message, /collaborate with lead on a new 2\.0/);

    const stopRes = runCli(root, ['before', 'See 2026-12-07#w-20261207-15501640 for the goal.'], 3);
    assert.match(stopRes.stdout, /no recorded words have the cite 2026-12-07#w-20261207-15501640/);
    assert.match(stopRes.stdout, /2026-12-07#w-20261207-15505445/);
  });

  it('2. item update --note, item open --next, lane --goal, decide, word --context, and note refuse an unknown cite and write nothing', () => {
    const badCite = '2026-12-07#w-20261207-15501640';
    runCli(root, ['item', 'open', 'Existing task', '--name', 'existing-task', '--next', 'Do work']);
    const itemPath = join(root, 'records', 'work', 'existing-task.md');
    const beforeItem = readFileSync(itemPath, 'utf8');

    const upd = runCli(root, ['item', 'update', 'existing-task', '--note', `his ${badCite}`], 'fail');
    assert.match(upd.stderr, /no recorded words have the cite 2026-12-07#w-20261207-15501640/);
    assert.match(upd.stderr, /2026-12-07#w-20261207-15505445/);
    assert.equal(readFileSync(itemPath, 'utf8'), beforeItem, 'item update must write nothing on bad cite');

    const doneBad = runCli(root, ['item', 'done', 'existing-task', '--outcome', `landed per ${badCite}`], 'fail');
    assert.match(doneBad.stderr, /no recorded words have the cite/);
    assert.ok(existsSync(itemPath), 'item done must not unlink item on bad cite');

    const openBad = runCli(root, ['item', 'open', 'New task', '--name', 'new-task', '--next', `follow ${badCite}`], 'fail');
    assert.match(openBad.stderr, /no recorded words have the cite/);
    assert.ok(!existsSync(join(root, 'records', 'work', 'new-task.md')), 'item open must write nothing on bad cite');

    const cfgPath = join(root, 'records', 'config.json');
    const beforeCfg = readFileSync(cfgPath, 'utf8');
    const laneBad = runCli(root, ['lane', 'lead', '--goal', badCite], 'fail');
    assert.match(laneBad.stderr, /no recorded words have the cite/);
    assert.match(laneBad.stderr, /2026-12-07#w-20261207-15505445/);
    assert.equal(readFileSync(cfgPath, 'utf8'), beforeCfg, 'lane --goal must write nothing on bad cite');

    const decBad = runCli(root, ['decide', `Follow ${badCite}`, '--name', 'bad-dec', '--words', '2026-12-07#w-20261207-15505445'], 'fail');
    assert.match(decBad.stderr, /no recorded words have the cite/);
    assert.ok(!existsSync(join(root, 'records', 'decisions', 'bad-dec.md')));

    const decBodyBad = runCli(root, ['decide', 'Valid title', '--name', 'bad-dec-body', '--words', '2026-12-07#w-20261207-15505445', '--body', `Refers to ${badCite}`], 'fail');
    assert.match(decBodyBad.stderr, /no recorded words have the cite/);
    assert.ok(!existsSync(join(root, 'records', 'decisions', 'bad-dec-body.md')));

    const wordsPath = join(root, 'records', 'words', '2026-12-07.md');
    const beforeWords = readFileSync(wordsPath, 'utf8');
    const noteBad = runCli(root, ['note', '2026-12-07#w-20261207-15505445', `see ${badCite}`], 'fail');
    assert.match(noteBad.stderr, /no recorded words have the cite/);
    assert.equal(readFileSync(wordsPath, 'utf8'), beforeWords);

    const wordCtxBad = runCli(root, ['word', '--context', `replying to ${badCite}`, 'Keep the build green.'], 'fail');
    assert.match(wordCtxBad.stderr, /no recorded words have the cite/);
  });

  it('3. his words with the right cite passes; with a cite of another minute it stops and names the right cite', () => {
    const right = '2026-12-07#w-20261207-15505445';
    const wrong = '2026-12-07#w-20261207-1545287e';

    const okRes = runCli(root, ['before', `His words (${right}): "collaborate with lead on a new 2.0 revision".`], 0);
    assert.match(okRes.stdout, /PASS/);

    const badRes = runCli(root, ['before', `His words (${wrong}): "collaborate with lead on a new 2.0 revision".`], 3);
    assert.match(badRes.stdout, /STOP: "collaborate with lead on a new 2\.0 revision" is in 2026-12-07#w-20261207-15505445/);
    assert.match(badRes.stdout, new RegExp(`not ${wrong}`));
  });

  it('4. a quote with ... passes when each fragment is in the entry in order; out of order stops', () => {
    const cfg = loadConfig(root);
    const words = loadWords(root, cfg);
    const cite = '2026-12-05#w-20261205-185512aa';

    const inOrder = quoteFound('perhaps we should consider ... opus converter plugins ... if we fill demand not already met', words, [cite]);
    assert.equal(inOrder.found, true);

    const outOrder = quoteFound('if we fill demand not already met ... perhaps we should consider', words, [cite]);
    assert.equal(outOrder.found, false);

    const okDraft = `His words (${cite}): "perhaps we should consider ... opus converter plugins ... if we fill demand not already met".`;
    assert.match(runCli(root, ['before', okDraft], 0).stdout, /PASS/);

    const badDraft = `His words (${cite}): "if we fill demand not already met ... perhaps we should consider".`;
    const stopRes = runCli(root, ['before', badDraft], 3);
    assert.match(stopRes.stdout, /STOP:.*not in the person's recorded words/);
  });

  it('5. curly quotes, a trailing period, case and doubled spaces in the draft still match', () => {
    const draft = 'His words (2026-12-07#w-20261207-15505445): \u201cCOLLABORATE  with   lead on a new 2.0 revision.\u201d';
    const res = runCli(root, ['before', draft], 0);
    assert.match(res.stdout, /PASS/);

    const apostropheDraft = 'He said (2026-12-07#w-20261207-1545287e): \u201cI said shrinker only because we identified there\u2019s already too many.\u201d';
    assert.match(runCli(root, ['before', apostropheDraft], 0).stdout, /PASS/);
  });

  it('6. a quote whose only match is a source: relay entry stops with the relay line', () => {
    const draft = 'He said "ship the experimental flux capacitor immediately".';
    const res = runCli(root, ['before', draft], 3);
    assert.match(res.stdout, /STOP: "ship the experimental flux capacitor immediately" is a relay \(2026-12-07#w-20261207-155210cc: an upload or a worker's report\), not the person's words/);
  });

  it('7. paraphrase with no quote prints reminder cleared by --ok; made-up quote stops and --ok does not clear it', () => {
    const paraphraseDraft = 'His word asked for Opus Converter for Obsidian (5 Dec 18:55).';
    const remRes = runCli(root, ['before', paraphraseDraft], 0);
    assert.match(remRes.stdout, /PARAPHRASE:.*puts words in the person's mouth\. Quote them, or write it as the lead's aim/);
    assert.match(remRes.stdout, /PASS/);

    const clearedRes = runCli(root, ['before', paraphraseDraft, '--ok', 'summarizing the 5 Dec discussion'], 0);
    assert.doesNotMatch(clearedRes.stdout, /PARAPHRASE:/);
    assert.match(clearedRes.stdout, /PASS/);

    const fakeQuoteDraft = 'His word asked for "build Opus Converter for Obsidian right now" (5 Dec 18:55).';
    const stopRes = runCli(root, ['before', fakeQuoteDraft], 3);
    assert.match(stopRes.stdout, /STOP: "build Opus Converter for Obsidian right now" is not in the person's recorded words/);
    assert.match(stopRes.stdout, /grep -n "/);

    const stillStopped = runCli(root, ['before', fakeQuoteDraft, '--ok', 'trying to waive a fake quote'], 3);
    assert.match(stillStopped.stdout, /STOP: "build Opus Converter for Obsidian right now" is not in the person's recorded words/);
    assert.doesNotMatch(stillStopped.stdout, /PASS/);
  });

  it('8. you said checks only in --kind owner drafts; he said checks in every kind', () => {
    const youFake = 'You said "build the warp drive by friday".';
    const heFake = 'He said "build the warp drive by friday".';

    // Non-owner kinds ignore "you said"
    for (const kind of ['general', 'mail', 'packet', 'brief', 'message']) {
      assert.match(runCli(root, ['before', '--kind', kind, youFake], 0).stdout, /PASS/, `you said should pass in --kind ${kind}`);
      const heRes = runCli(root, ['before', '--kind', kind, heFake], 3);
      assert.match(heRes.stdout, /STOP: "build the warp drive by friday" is not in the person's recorded words/, `he said must stop in --kind ${kind}`);
    }

    // --kind owner checks "you said"
    const ownerBad = runCli(root, ['before', '--kind', 'owner', youFake], 3);
    assert.match(ownerBad.stdout, /STOP: "build the warp drive by friday" is not in the person's recorded words/);

    const ownerGood = runCli(root, ['before', '--kind', 'owner', 'You said "collaborate with lead on a new 2.0 revision".'], 0);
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
      const res = runCli(root, ['before', line], 0);
      assert.doesNotMatch(res.stdout, /STOP:|PARAPHRASE:/, line);
      assert.match(res.stdout, /PASS/, line);
    }
  });

  it('10. short cite resolves on draft date or named day, and a minute with no entry stops with nearest entries', () => {
    const onDraftDate = 'Date: 2026-12-07\n\nHis 15:50 words "collaborate with lead on a new 2.0 revision" set the plan.';
    assert.match(runCli(root, ['before', onDraftDate], 0).stdout, /PASS/);

    const onNamedDay = 'His 5 Dec 18:55 words "perhaps we should consider" were conditional.';
    assert.match(runCli(root, ['before', onNamedDay], 0).stdout, /PASS/);

    const wrongMinute = 'Date: 2026-12-07\n\nHis 15:45 words "collaborate with lead on a new 2.0 revision" set the plan.';
    const wrongRes = runCli(root, ['before', wrongMinute], 3);
    assert.match(wrongRes.stdout, /STOP: "collaborate with lead on a new 2\.0 revision" is in 2026-12-07#w-20261207-15505445/);

    const emptyMinute = 'Date: 2026-12-07\n\nHis 15:49 words "collaborate with lead on a new 2.0 revision" set the plan.';
    const emptyRes = runCli(root, ['before', emptyMinute], 3);
    assert.match(emptyRes.stdout, /STOP: the person wrote nothing at 7 Dec 15:49\. The nearest:/);
    assert.match(emptyRes.stdout, /2026-12-07#w-20261207-15505445/);
  });

  it('11. project config naming another person and pronouns checks she said and Ana\'s words and ignores he said', () => {
    writeFileSync(join(root, 'records', 'config.json'), JSON.stringify({
      timezone: 'UTC',
      tzLabel: 'UTC',
      person: {name: 'Ana', pronouns: ['she', 'her']},
    }, null, 2) + '\n');
    const cfg = loadConfig(root);

    assert.equal(attributions('He said "something completely invented".', cfg).length, 0);
    assert.match(runCli(root, ['before', 'He said "something completely invented".'], 0).stdout, /PASS/);

    assert.equal(attributions('She said "something completely invented".', cfg).length, 1);
    assert.match(runCli(root, ['before', 'She said "something completely invented".'], 3).stdout, /STOP: "something completely invented" is not in the person's recorded words/);

    assert.equal(attributions('Ana\'s words "something completely invented" are clear.', cfg).length, 1);
    assert.match(runCli(root, ['before', 'Ana\'s words "something completely invented" are clear.'], 3).stdout, /STOP: "something completely invented" is not in the person's recorded words/);

    assert.match(runCli(root, ['before', 'She said "collaborate with lead on a new 2.0 revision".'], 0).stdout, /PASS/);
  });

  it('12. draft with no attribution and no cite costs under 5 ms extra on ~3,900 word entries, and trigram index makes lookups fast', () => {
    const benchRoot = existsSync(join(LIVE_RECORDS_ROOT, 'records', 'words')) ? LIVE_RECORDS_ROOT : (() => {
      const synth = mkdtempSync(join(tmpdir(), 'recollector2-cite-bench-'));
      runCli(synth, ['init', '--no-billing-guard']);
      const entries = [];
      for (let i = 0; i < 3870; i++) {
        const hh = String(Math.floor(i / 200) % 24).padStart(2, '0');
        const mm = String(i % 60).padStart(2, '0');
        entries.push({
          id: `w-20261207-${hh}${mm}${String(i % 97).padStart(2, '0')}`,
          time: `2026-12-07 ${hh}:${mm} UTC`,
          quote: `synthetic owner message number ${i} discussing release pipeline builds and verification checks for module alpha${i}\nline two detail ${i}\nline three context ${i}`,
        });
      }
      writeWordsFile(synth, '2026-12-07', entries);
      return synth;
    })();
    try {
      const cfg = loadConfig(benchRoot);
      const plainDraft = 'We finished porting the build script and verified the unit suite on the integration branch. All checks are green.';
      // Warm up JIT / fs cache
      checkCites(benchRoot, cfg, plainDraft);
      attributions(plainDraft, cfg);

      const t0 = performance.now();
      for (let i = 0; i < 10; i++) {
        assert.deepEqual(checkCites(benchRoot, cfg, plainDraft), []);
        assert.deepEqual(attributions(plainDraft, cfg), []);
      }
      const perRunMs = (performance.now() - t0) / 10;
      assert.ok(perRunMs < 5, `expected cite check overhead on plain draft < 5 ms, got ${perRunMs.toFixed(2)} ms`);

      // Also verify trigram index is built once per words object and reused across lookups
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
    // 1. A negated verb ("wrote nothing between 00:52 and 08:23") is not an attribution or missing short cites
    const negVerb = 'Date: 2026-12-07\n\nHe wrote nothing between 00:52 and 08:23, so every packet waited.';
    const negRes = runCli(root, ['before', negVerb], 0);
    assert.doesNotMatch(negRes.stdout, /STOP:|PARAPHRASE:/);

    // 2. "my 15:57 mail" beside a valid short cite is not treated as a cite to the person's words
    const selfTime = 'Date: 2026-12-07\n\nRelease name: 9.0.0 (his 15:50 word, my 15:57 mail): "collaborate with lead on a new 2.0 revision".';
    const selfRes = runCli(root, ['before', selfTime], 0);
    assert.doesNotMatch(selfRes.stdout, /STOP:/);

    // 3. Tool-requirement prose ("needs the person's words") and agent-owned quotes do not falsely stop
    const metaDraft = [
      'decide --chose A --not "B|C" writes a "No: B" decision (--open needs the person\'s words).',
      'Parking needs the person\'s words too: an agent\'s "waits after X" prints as the agent\'s note.',
    ].join('\n');
    const metaRes = runCli(root, ['before', metaDraft], 0);
    assert.doesNotMatch(metaRes.stdout, /STOP:|PARAPHRASE:/);

    // 4. Mail frontmatter `sent: YYYY-MM-DD HH:MM` supplies the draft date for short cites
    const mailDraft = [
      '---',
      'from: lead',
      'to: peer',
      'sent: 2026-12-05 19:10 UTC',
      'subject: Plugin note',
      '---',
      '',
      'Per his 18:55 words "perhaps we should consider", this stays optional.',
    ].join('\n');
    const mailRes = runCli(root, ['before', mailDraft], 0);
    assert.match(mailRes.stdout, /PASS/);
    assert.doesNotMatch(mailRes.stdout, /STOP:/);
  });

  it('14. a quoted label written by a worker is not attributed to the person even when the sentence mentions their words', () => {
    // 1. Operational sentence citing the person's words in one clause and a worker report label in another
    const labelDraft = 'If a rule from his words is about process rather than the product, list it as "not a product rule" so the lead moves it.';
    const labelRes = runCli(root, ['before', labelDraft], 0);
    assert.match(labelRes.stdout, /PASS/);
    assert.doesNotMatch(labelRes.stdout, /STOP:|not a product rule/);

    // 2. Comparing against the person's words with a report label
    const againstDraft = 'Check every rule against his words and mark any non-product rule as "not a product rule" in the report.';
    const againstRes = runCli(root, ['before', againstDraft], 0);
    assert.match(againstRes.stdout, /PASS/);
    assert.doesNotMatch(againstRes.stdout, /STOP:|PARAPHRASE:/);

    // 3. Mixed sentence with a real attributed quote AND a worker label: passes without stopping on the label
    const mixedOk = 'He said "collaborate with lead on a new 2.0 revision", so list any process rule as "not a product rule" so the lead moves it.';
    const mixedOkRes = runCli(root, ['before', mixedOk], 0);
    assert.match(mixedOkRes.stdout, /PASS/);
    assert.doesNotMatch(mixedOkRes.stdout, /STOP:/);

    // 4. Mixed sentence with an invented attributed quote AND a worker label: stops ONLY on the invented quote
    const mixedBad = 'He said "invented promise never spoken", so list any process rule as "not a product rule" so the lead moves it.';
    const mixedBadRes = runCli(root, ['before', mixedBad], 3);
    assert.match(mixedBadRes.stdout, /STOP: "invented promise never spoken" is not in the person's recorded words/);
    assert.doesNotMatch(mixedBadRes.stdout, /not a product rule/);

    // 5. Quote followed by attribution still stops when invented
    const afterBad = '"invented promise never spoken", he said.';
    const afterBadRes = runCli(root, ['before', afterBad], 3);
    assert.match(afterBadRes.stdout, /STOP: "invented promise never spoken" is not in the person's recorded words/);
  });

  it('15. decide --words warns when title adds an unquoted numeric figure, and --supersedes rewrites the retired rule in its playbook home', () => {
    const cite = /recorded (\S+)/.exec(runCli(root, ['word', 'focus on visual quality rather than gaming one metric']).stdout)[1];
    const warnRes = runCli(root, ['decide', 'Metric gap must stay within +0.25% of reference', '--name', 'metric-gap', '--words', cite], 0);
    assert.match(warnRes.stderr, /Warning: title includes figure\(s\) not in the cited words \(\+0\.25%\)/);

    const citeWithFig = /recorded (\S+)/.exec(runCli(root, ['word', 'spend the quota from 100% down to 0%']).stdout)[1];
    const cleanRes = runCli(root, ['decide', 'Quota runs from 100% to 0%', '--name', 'quota-zero', '--words', citeWithFig], 0);
    assert.doesNotMatch(cleanRes.stderr, /title includes figure/);

    // Superseding a decision with a playbook home rewrites the old rule in that playbook step
    runCli(root, ['procedure', '--title', 'Runners', '--when', 'runner, quota', '--body', '1. Check runner status.\n']);
    runCli(root, ['decide', 'Hold a 10% runner reserve before reset', '--name', 'old-reserve', '--into', 'runners:1'], 0);
    const procBefore = readFileSync(join(root, 'records', 'procedures', 'runners.md'), 'utf8');
    assert.match(procBefore, /Hold a 10% runner reserve before reset/);

    const supRes = runCli(root, ['decide', 'Quota runs from 100% to 0% with no reserve', '--name', 'new-zero', '--words', citeWithFig, '--supersedes', 'old-reserve'], 0);
    assert.match(supRes.stdout, /HOME: rewritten in runners:1/);
    const procAfter = readFileSync(join(root, 'records', 'procedures', 'runners.md'), 'utf8');
    assert.match(procAfter, /Quota runs from 100% to 0% with no reserve/);
    assert.doesNotMatch(procAfter, /Hold a 10% runner reserve before reset/);
  });
});
