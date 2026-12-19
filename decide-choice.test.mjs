import {describe, it, beforeEach, afterEach} from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname, join, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {loadConfig, loadDecisions, loadWork, parseFrontMatter, serializeFrontMatter} from './core.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const RECOLLECTOR = resolve(HERE, 'recollector.mjs');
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

describe('Recollector 2.0 item 2: a choice closes the question', () => {
  let root;

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'recollector2-choice-test-'));
    runCli(root, ['init', '--no-billing-guard']);
    writeFileSync(join(root, 'records', 'config.json'), JSON.stringify({
      timezone: 'UTC',
      tzLabel: 'UTC',
    }, null, 2) + '\n');
  });

  afterEach(() => {
    rmSync(root, {recursive: true, force: true});
  });

  it('1. --ask writes question, options and stamped asked; board lists under WAITING ON THE PERSON; before --kind owner reminds ASK when unrecorded', () => {
    runCli(root, ['item', 'open', 'Plugin release scope', '--name', 'plugin-scope', '--status', 'running']);

    const beforeAsk = runCli(root, ['before', '--kind', 'owner', 'Should the release ship Alpha, Beta or Gamma?'], 0);
    assert.match(beforeAsk.stdout, /ASK: record it with item update <id> --ask/);
    assert.match(beforeAsk.stdout, /PASS/);

    runCli(root, ['item', 'update', 'plugin-scope', '--ask', 'Should the release ship Alpha, Beta or Gamma?', '--options', 'Alpha|Beta|Gamma']);

    const itemFile = join(root, 'records', 'work', 'plugin-scope.md');
    const parsed = parseFrontMatter(readFileSync(itemFile, 'utf8'));
    assert.equal(parsed.meta.question, 'Should the release ship Alpha, Beta or Gamma?');
    assert.equal(parsed.meta.options, 'Alpha|Beta|Gamma');
    assert.ok(parsed.meta.asked && /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}/.test(parsed.meta.asked), `expected stamped asked, got: ${parsed.meta.asked}`);

    const boardOut = runCli(root, ['board']).stdout;
    assert.match(boardOut, /WAITING ON THE PERSON \(1\):/);
    assert.match(boardOut, /Plugin release scope[^\n]*Should the release ship Alpha, Beta or Gamma\?/);
    assert.match(boardOut, /ago\) \[plugin-scope\]/);
    assert.doesNotMatch(boardOut, /\b(?:his|him|he)\b/i);

    const afterAsk = runCli(root, ['before', '--kind', 'owner', 'Should the release ship Alpha, Beta or Gamma?'], 0);
    assert.doesNotMatch(afterAsk.stdout, /ASK: record it with item update/);
  });

  it('2. decide --chose A --not "B|C" --words <cite> --question <id> writes three decisions, clears question, writes answered, and removes from WAITING ON THE PERSON', () => {
    const cite = /recorded (\S+)/.exec(runCli(root, ['word', 'Go with A, not B or C.']).stdout)[1];
    runCli(root, ['item', 'open', 'Pick route', '--name', 'pick-route', '--status', 'running']);
    runCli(root, ['item', 'update', 'pick-route', '--ask', 'Pick route A, B or C?', '--options', 'A|B|C']);

    runCli(root, ['decide', '--chose', 'A', '--not', 'B|C', '--words', cite, '--question', 'pick-route', '--topics', 'routing']);

    const cfg = loadConfig(root);
    const decs = loadDecisions(root, cfg).items;
    assert.equal(decs.length, 3, `expected 3 decisions, got ${decs.map(d => d.title).join('; ')}`);
    const dA = decs.find(d => d.title === 'A');
    const dB = decs.find(d => d.title === 'No: B (the person chose A instead)');
    const dC = decs.find(d => d.title === 'No: C (the person chose A instead)');
    assert.ok(dA && dB && dC, `missing expected decision titles: ${decs.map(d => d.title).join('; ')}`);
    assert.deepEqual(dA.words, [cite]);
    assert.deepEqual(dB.words, [cite]);
    assert.deepEqual(dC.words, [cite]);
    assert.ok(dB.beside.includes(dA.id), 'No: B should sit beside A');
    assert.ok(dC.beside.includes(dA.id), 'No: C should sit beside A');
    assert.deepEqual(dB.topics, ['routing']);
    assert.deepEqual(dC.topics, ['routing']);

    const itemParsed = parseFrontMatter(readFileSync(join(root, 'records', 'work', 'pick-route.md'), 'utf8'));
    assert.equal(itemParsed.meta.question, undefined);
    assert.equal(itemParsed.meta.options, undefined);
    assert.equal(itemParsed.meta.answered, cite);
    assert.equal(itemParsed.meta.next, 'A');

    const boardOut = runCli(root, ['board']).stdout;
    assert.doesNotMatch(boardOut, /WAITING ON THE PERSON/);

    const declineCite = /recorded (\S+)/.exec(runCli(root, ['word', 'Skip both X and Y.']).stdout)[1];
    runCli(root, ['item', 'open', 'Decline check', '--name', 'decline-check', '--status', 'running']);
    runCli(root, ['item', 'update', 'decline-check', '--ask', 'Want X or Y?', '--options', 'X|Y']);
    runCli(root, ['decide', '--not', 'X|Y', '--words', declineCite, '--question', 'decline-check', '--done']);
    assert.ok(!existsSync(join(root, 'records', 'work', 'decline-check.md')), '--done should close the item');
    const afterDecline = loadDecisions(root, cfg).items;
    assert.ok(afterDecline.some(d => d.title.startsWith('No: X')));
    assert.ok(afterDecline.some(d => d.title.startsWith('No: Y')));
  });

  it('3. options A|B|C|D with no D refuses naming D; adding --open D with their words succeeds', () => {
    const cite = /recorded (\S+)/.exec(runCli(root, ['word', 'Choose A, skip B and C, leave D open for now.']).stdout)[1];
    runCli(root, ['item', 'open', 'Four choices', '--name', 'four-choices', '--status', 'running']);
    runCli(root, ['item', 'update', 'four-choices', '--ask', 'Choose between A, B, C, or D?', '--options', 'A|B|C|D']);

    const bad = runCli(root, ['decide', '--chose', 'A', '--not', 'B|C', '--words', cite, '--question', 'four-choices'], 'fail');
    assert.match(bad.stderr, /options left open: D \(--not D, or --open D with their words\)/);
    assert.equal(loadDecisions(root, loadConfig(root)).items.length, 0, 'refusal must write no decisions');

    const noWords = runCli(root, ['decide', '--chose', 'A', '--not', 'B|C', '--open', 'D', '--question', 'four-choices'], 'fail');
    assert.match(noWords.stderr, /--words/);

    runCli(root, ['decide', '--chose', 'A', '--not', 'B|C', '--open', 'D', '--words', cite, '--question', 'four-choices'], 0);
    const parsed = parseFrontMatter(readFileSync(join(root, 'records', 'work', 'four-choices.md'), 'utf8'));
    assert.equal(parsed.meta.answered, cite);
    assert.equal(parsed.meta.question, undefined);
  });

  it('4. a later before draft that proposes B prints No: B (the person chose A instead) among its decided lines', () => {
    const cite = /recorded (\S+)/.exec(runCli(root, ['word', 'Go with A, not B or C.']).stdout)[1];
    runCli(root, ['item', 'open', 'Pick route', '--name', 'pick-route', '--status', 'running']);
    runCli(root, ['item', 'update', 'pick-route', '--ask', 'Pick route A, B or C?', '--options', 'A|B|C']);
    runCli(root, ['decide', '--chose', 'A', '--not', 'B|C', '--words', cite, '--question', 'pick-route']);

    const beforeOut = runCli(root, ['before', 'We are building B next for the release.'], 0).stdout;
    assert.match(beforeOut, /DECIDED/);
    assert.match(beforeOut, /No: B \(the person chose A instead\)/);

    const showOut = runCli(root, ['before', '--show', 'We are building B next for the release.'], 0).stdout;
    assert.match(showOut, /No: B \(the person chose A instead\)/);
  });

  it('5. without --question, one matching asked item is found and named; two matching asked items refuse and list both', () => {
    const cite = /recorded (\S+)/.exec(runCli(root, ['word', 'Ship the acme converter plugin first, skip the audio plugin.']).stdout)[1];
    runCli(root, ['item', 'open', 'Acme plugin choice', '--name', 'acme-choice', '--status', 'running']);
    runCli(root, ['item', 'update', 'acme-choice', '--ask', 'Which acme plugin should we build?', '--options', 'Converter|Audio']);

    const oneOut = runCli(root, ['decide', '--chose', 'Converter', '--not', 'Audio', '--words', cite], 0).stdout;
    assert.match(oneOut, /acme-choice/);
    const p1 = parseFrontMatter(readFileSync(join(root, 'records', 'work', 'acme-choice.md'), 'utf8'));
    assert.equal(p1.meta.answered, cite);

    const cite2 = /recorded (\S+)/.exec(runCli(root, ['word', 'Use desktop sync for markdown vaults.']).stdout)[1];
    runCli(root, ['item', 'open', 'Markdown vault sync mode', '--name', 'vault-sync-mode', '--status', 'running']);
    runCli(root, ['item', 'update', 'vault-sync-mode', '--ask', 'Which markdown vault sync mode?']);
    runCli(root, ['item', 'open', 'Markdown vault storage', '--name', 'vault-storage', '--status', 'running']);
    runCli(root, ['item', 'update', 'vault-storage', '--ask', 'Where should markdown vault sync store backups?']);

    const twoBad = runCli(root, ['decide', '--chose', 'Desktop sync', '--words', cite2], 'fail');
    assert.match(twoBad.stderr, /vault-sync-mode/);
    assert.match(twoBad.stderr, /vault-storage/);

    const cite3 = /recorded (\S+)/.exec(runCli(root, ['word', 'Paint the spacecraft chartreuse.']).stdout)[1];
    const zeroOut = runCli(root, ['decide', '--chose', 'Chartreuse spacecraft', '--words', cite3], 0).stdout;
    assert.match(zeroOut, /no item was closed/i);

    runCli(root, ['item', 'open', 'Arrow rule', '--name', 'arrow-rule', '--status', 'running']);
    runCli(root, ['item', 'update', 'arrow-rule', '--ask', 'Should touch screens show the scroll arrows?', '--options', 'Yes|No']);
    const cite4 = /recorded (\S+)/.exec(runCli(root, ['word', 'Signing notices should never touch email.']).stdout)[1];
    const looseOut = runCli(root, ['decide', '--chose', 'Notices through the apps', '--words', cite4], 0).stdout;
    assert.match(looseOut, /no item was closed/i);

    writeWordsFile(root, '2026-01-01', [{id: 'w-20260101-0900', time: '2026-01-01 09:00 UTC', quote: 'Show the scroll arrows on touch screens.'}]);
    const earlyOut = runCli(root, ['decide', '--chose', 'Arrows shown', '--words', '2026-01-01#w-20260101-0900'], 0).stdout;
    assert.match(earlyOut, /no item was closed/i);

    const cite5 = /recorded (\S+)/.exec(runCli(root, ['word', 'The scroll arrows on touch screens must not jump.']).stdout)[1];
    const noneOut = runCli(root, ['decide', '--chose', 'Arrows never jump', '--words', cite5, '--question', 'none'], 0).stdout;
    assert.match(noneOut, /no item was closed/i);
  });

  it('6. item update --status parked without wait-words keeps status and prints agent note; with wait-words ("after") it parks', () => {
    runCli(root, ['item', 'open', 'Cloud backup', '--name', 'cloud-backup', '--status', 'running', '--next', 'Build prototype']);

    const rejOut = runCli(root, ['item', 'update', 'cloud-backup', '--status', 'parked', '--next', 'waits after 9.0.0'], 0).stdout;
    assert.match(rejOut, /NOTE \(the agent's, not the person's\): waits after 9\.0\.0/);
    const afterRej = parseFrontMatter(readFileSync(join(root, 'records', 'work', 'cloud-backup.md'), 'utf8'));
    assert.equal(afterRej.meta.status, 'running', 'status must stay running without person wait-words');
    assert.equal(afterRej.meta.agent_note, 'waits after 9.0.0');

    const boardRej = runCli(root, ['board']).stdout;
    assert.match(boardRej, /Cloud backup[^\n]*NOTE \(the agent's, not the person's\): waits after 9\.0\.0/);

    const nonWaitCite = /recorded (\S+)/.exec(runCli(root, ['word', 'Cloud backup looks interesting.']).stdout)[1];
    runCli(root, ['item', 'update', 'cloud-backup', '--status', 'parked', '--words', nonWaitCite, '--next', 'waits after 9.0.0'], 0);
    assert.equal(parseFrontMatter(readFileSync(join(root, 'records', 'work', 'cloud-backup.md'), 'utf8')).meta.status, 'running');

    const waitCite = /recorded (\S+)/.exec(runCli(root, ['word', 'Leave cloud backup until after 9.0.0 ships.']).stdout)[1];
    runCli(root, ['item', 'update', 'cloud-backup', '--status', 'parked', '--words', waitCite, '--next', 'after 9.0.0'], 0);
    const afterPark = parseFrontMatter(readFileSync(join(root, 'records', 'work', 'cloud-backup.md'), 'utf8'));
    assert.equal(afterPark.meta.status, 'parked');
    assert.equal(afterPark.meta.agent_note, undefined);
  });

  it('7. ANSWERED? prints when later person words share three topic stems and not for relay entries; OPTION LEFT OPEN prints once', () => {
    writeWordsFile(root, '2026-03-07', [
      {
        id: 'w-20260307-0900aa',
        time: '2026-03-07 09:00 UTC',
        quote: 'Earlier mention of acme shrinker converter plugins before asking.',
      },
      {
        id: 'w-20260307-1010bb',
        time: '2026-03-07 10:10 UTC',
        source: 'relay',
        quote: '@"/tmp/ret.zip" acme shrinker converter plugin build status.',
      },
    ]);

    runCli(root, ['item', 'open', 'Acme plugin pick', '--name', 'acme-pick', '--status', 'running']);
    runCli(root, ['item', 'update', 'acme-pick', '--ask', 'Should we build the acme shrinker converter plugin?', '--options', 'Shrinker|Converter']);
    const itemPath = join(root, 'records', 'work', 'acme-pick.md');
    const p = parseFrontMatter(readFileSync(itemPath, 'utf8'));
    p.meta.asked = '2026-03-07 10:00 UTC';
    writeFileSync(itemPath, serializeFrontMatter(p.meta, p.body));

    const boardRelayOnly = runCli(root, ['board']).stdout;
    assert.doesNotMatch(boardRelayOnly, /ANSWERED\?/);

    writeWordsFile(root, '2026-03-07', [
      {
        id: 'w-20260307-0900aa',
        time: '2026-03-07 09:00 UTC',
        quote: 'Earlier mention of acme shrinker converter plugins before asking.',
      },
      {
        id: 'w-20260307-1010bb',
        time: '2026-03-07 10:10 UTC',
        source: 'relay',
        quote: '@"/tmp/ret.zip" acme shrinker converter plugin build status.',
      },
      {
        id: 'w-20260307-1020cc',
        time: '2026-03-07 10:20 UTC',
        quote: 'Build the acme shrinker plugin only, skip the converter.',
      },
    ]);

    const boardAnswered = runCli(root, ['board']).stdout;
    assert.match(boardAnswered, /ANSWERED\? acme-pick: 2026-03-07#w-20260307-1020cc "Build the acme shrinker plugin only, skip the converter\." may answer "Should we build the acme shrinker converter plugin\?": decide --chose \.\.\. --question acme-pick/);

    runCli(root, ['item', 'open', 'Desktop Shrinker or Desktop Converter', '--name', 'legacy-choice', '--status', 'running']);
    runCli(root, ['item', 'update', 'legacy-choice', '--ask', 'Build Desktop Shrinker or Desktop Converter?']);
    runCli(root, ['decide', '--chose', 'Desktop Shrinker', '--words', '2026-03-07#w-20260307-1020cc', '--question', 'legacy-choice']);

    const boardOnce = runCli(root, ['board']).stdout;
    assert.match(boardOnce, /OPTION LEFT OPEN: legacy-choice[^\n]*Desktop Converter/);
    const boardTwice = runCli(root, ['board']).stdout;
    assert.doesNotMatch(boardTwice, /OPTION LEFT OPEN: legacy-choice/);
  });

  it('8. replays the 7 Mar Acme case: --chose Note Sorter --not Tag Finder leaves no Tag work and flags Tag in before', () => {
    writeWordsFile(root, '2026-03-05', [
      {
        id: 'w-20260305-185512aa',
        time: '2026-03-05 18:55 UTC',
        quote: 'maybe we could look at note sorter or tag finder plugins for acme if nobody else already covers it',
      },
      {
        id: 'w-20260305-190322bb',
        time: '2026-03-05 19:03 UTC',
        quote: 'build Note Sorter for Acme only because we found the market already has plenty of tag finders',
      },
    ]);

    runCli(root, ['item', 'open', 'Acme plugin: Note Sorter or Tag Finder', '--name', 'acme-plugins', '--status', 'running', '--next', 'waits after 1.2.0: Tag Finder for Acme']);
    runCli(root, ['item', 'update', 'acme-plugins', '--ask', 'Build Note Sorter for Acme or Tag Finder for Acme?', '--options', 'Note Sorter for Acme|Tag Finder for Acme']);

    runCli(root, [
      'decide',
      '--chose', 'Note Sorter for Acme',
      '--not', 'Tag Finder for Acme',
      '--words', '2026-03-05#w-20260305-190322bb',
      '--question', 'acme-plugins',
      '--topics', 'acme, plugins',
    ]);

    const work = loadWork(root, loadConfig(root)).items;
    const item = work.find(w => w.id === 'acme-plugins');
    assert.ok(item);
    assert.equal(item.question, '');
    assert.equal(item.answered, '2026-03-05#w-20260305-190322bb');
    assert.equal(item.next, 'Note Sorter for Acme');
    assert.doesNotMatch(item.next, /Tag Finder/i);
    assert.equal(item.agent_note, '');

    const boardOut = runCli(root, ['board']).stdout;
    assert.doesNotMatch(boardOut, /WAITING ON THE PERSON/);
    assert.doesNotMatch(boardOut, /OPTION LEFT OPEN/);

    const packetDraft = [
      '# Packet ACME-TAG-1',
      '',
      '## Do',
      '1. Build Tag Finder for Acme with FFmpeg conversion.',
      '',
      '## Bar',
      '- Plugin loads in Acme.',
    ].join('\n');
    const beforeOut = runCli(root, ['before', '--kind', 'packet', packetDraft], 0).stdout;
    assert.match(beforeOut, /No: Tag Finder for Acme \(the person chose Note Sorter for Acme instead\)/);
  });

  it('9. board keeps normal next lines for items waiting on the person and flags only agent deferrals (waits after/until)', () => {
    runCli(root, ['item', 'open', 'Mobile builds green', '--name', 'mobile-green', '--status', 'running', '--next', 'Builds green on both simulators. Looks wait for their time']);
    runCli(root, ['item', 'open', 'Wording review', '--name', 'wording-review', '--status', 'waiting on the owner', '--next', 'Waits on their yes to the wording list']);
    runCli(root, ['item', 'open', 'Deferred feature', '--name', 'deferred-feat', '--status', 'running', '--next', 'waits after 9.0.0']);

    const boardOut = runCli(root, ['board']).stdout;
    assert.match(boardOut, /Mobile builds green[^\n]*\| next: Builds green/);
    assert.doesNotMatch(boardOut, /Mobile builds green[^\n]*NOTE \(the agent's/);
    assert.match(boardOut, /Wording review[^\n]*\| next: Waits on their yes/);
    assert.doesNotMatch(boardOut, /Wording review[^\n]*NOTE \(the agent's/);
    assert.match(boardOut, /Deferred feature[^\n]*NOTE \(the agent's, not the person's\): waits after 9\.0\.0/);
  });
});
