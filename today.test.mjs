import {test} from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync, spawnSync} from 'node:child_process';
import {mkdirSync, mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname, join, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {loadLines, todayLines, unmovedLines} from './board.mjs';
import {cachePath} from './reconcile.mjs';
import {gitStateFile} from './core.mjs';

const RECOLLECTOR = resolve(dirname(fileURLToPath(import.meta.url)), 'recollector.mjs');
const ENV = {...process.env, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null'};
const run = (root, args, input = '', env = {}) => spawnSync(process.execPath, [RECOLLECTOR, '--root', root, ...args], {encoding: 'utf8', input, env: {...ENV, ...env}});
const NOW_ISO = '2026-12-14T13:00:00Z';

function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'today-'));
  execFileSync('git', ['init', '-q'], {cwd: root, env: ENV});
  const cfg = {recordsDir: 'records', timezone: 'UTC', tzLabel: 'UTC', views: [], areas: ['team'], raw: {lanes: {jxl: {name: 'JXL'}, sync: {name: 'Sync'}}}};
  for (const d of ['words', 'work', 'decisions', 'procedures', 'lanes']) mkdirSync(join(root, 'records', d), {recursive: true});
  writeFileSync(join(root, 'records/config.json'), JSON.stringify({timezone: 'UTC', tzLabel: 'UTC', lanes: {jxl: {name: 'JXL'}, sync: {name: 'Sync'}}}, null, 2));
  writeFileSync(join(root, 'records/words/2026-12-14.md'), [
    '---', 'date: 2026-12-14', '---',
    '## w-status', 'time: 2026-12-14 09:00 UTC', 'source: prompt', 'lane: jxl', '', '> The build is now live on the store.', '',
    '## w-ask', 'time: 2026-12-14 12:30 UTC', 'source: prompt', 'lane: jxl', '', '> Did HEIC decode land yet?', '',
  ].join('\n'));
  writeFileSync(join(root, 'records/lanes/landed.tsv'), '2026-12-14 11:00 UTC\tjxl\tTrimmed build\tmerged\n');
  const rec = {
    at: '2026-12-14 12:55 UTC', atMs: Date.parse('2026-12-14T12:55:00Z'), homes: ['main'],
    done: [], ideas: [], replaced: [], links: [],
    unfolded: [
      {branch: 'carbon/aaa-old-20261209', commits: 4, last: '2026-12-09 10:00Z', subject: 'old work', holders: [], stuck: []},
      {branch: 'carbon/zzz-newest-20261213', commits: 2, last: '2026-12-13 18:00Z', subject: 'newest unlanded fix', holders: [], stuck: []},
      {branch: 'carbon/heic-decode-return-20261213', commits: 1, last: '2026-12-13 12:00Z', subject: 'decode HEIC on demand', holders: ['heic-decode'], stuck: ['heic-decode']},
    ],
  };
  writeFileSync(cachePath(root), JSON.stringify(rec));
  const item = (id, title, status, updated, {lane = '', holder = '', next = ''} = {}) => writeFileSync(
    join(root, 'records/work', `${id}.md`),
    ['---', `id: ${id}`, `title: ${title}`, `status: ${status}`, ...(holder ? [`holder: ${holder}`] : []), ...(lane ? [`lane: ${lane}`] : []), ...(next ? [`next: ${next}`] : []), `updated: ${updated}`, '---', ''].join('\n'),
  );
  item('oldest-parked', 'Old parked work', 'parked', '2026-11-01 09:00 UTC', {holder: 'lead', next: 'wait'});
  item('oldest-idea', 'Old idea work', 'idea', '2026-11-02 09:00 UTC', {holder: 'lead', next: 'think'});
  item('oldest-queued', 'Old queued work', 'queued', '2026-11-03 09:00 UTC', {holder: 'lead', next: 'start later'});
  item('unlaned-oldest', 'Unlaned oldest task', 'open', '2026-12-01 09:00 UTC', {holder: 'alice', next: 'ship unlaned fix'});
  item('sync-second', 'Sync lane waiting task', 'waiting', '2026-12-05 09:00 UTC', {lane: 'sync', holder: 'bob', next: 'check sync lock'});
  item('heic-decode', 'HEIC decode third oldest', 'running', '2026-12-10 09:00 UTC', {lane: 'jxl', holder: 'lead', next: 'bundle libheif'});
  item('fresh-fourth', 'Fresh jxl task', 'running', '2026-12-14 12:00 UTC', {lane: 'jxl', holder: 'carol', next: 'verify tests'});
  writeFileSync(gitStateFile(root, 'recollector-lane'), 'jxl\n');
  return {root, cfg};
}

test('today places a 5-line UNMOVED block right under HE ASKED across all lanes and unlaned', () => {
  const {root, cfg} = fixture();
  const prevNow = process.env.RECOLLECTOR_NOW;
  process.env.RECOLLECTOR_NOW = NOW_ISO;
  try {
    const lines = todayLines(root, cfg);
    const iAsked = lines.findIndex(l => l.startsWith('OWNER ASKED'));
    const iUnmoved = lines.findIndex(l => l.startsWith('UNMOVED'));
    const iStatus = lines.findIndex(l => l.startsWith('OWNER STATUS WORDS'));
    assert.ok(iAsked >= 0 && iUnmoved > iAsked && iStatus > iUnmoved, lines.join('\n'));
    const block = lines.slice(iUnmoved, iStatus);
    assert.equal(block.length, 6, `header + 5 concrete lines:\n${block.join('\n')}`);
    assert.match(block[1], /^- carbon\/zzz-newest-20261213 \(19h ago, nobody\) \| next: fold or record why not \("newest unlanded fix"\)$/);
    assert.match(block[2], /^- carbon\/heic-decode-return-20261213 \(25h ago, lead \(heic-decode\)\) \| next: bundle libheif$/);
    assert.match(block[3], /^- unlaned-oldest \(13d 4h ago, alice\) \| next: ship unlaned fix$/);
    assert.match(block[4], /^- sync-second \(9d 4h ago, bob\) \| next: check sync lock$/);
    assert.match(block[5], /^- heic-decode \(4d 4h ago, lead\) \| next: bundle libheif$/);
    const text = block.join('\n');
    assert.doesNotMatch(text, /aaa-old|oldest-parked|oldest-idea|oldest-queued|fresh-fourth/);
  } finally {
    if (prevNow === undefined) delete process.env.RECOLLECTOR_NOW; else process.env.RECOLLECTOR_NOW = prevNow;
    rmSync(root, {recursive: true, force: true});
  }
});

test('hook prompt prints UNMOVED in place of the BOARD and RECONCILE count lines', () => {
  const {root} = fixture();
  try {
    writeFileSync(gitStateFile(root, 'recollector-board.json'), JSON.stringify({at: Date.now()}));
    const recPath = cachePath(root);
    const rec = JSON.parse(execFileSync('cat', [recPath], {encoding: 'utf8'}));
    rec.atMs = Date.now();
    writeFileSync(recPath, JSON.stringify(rec));

    const res = run(root, ['hook', 'prompt'], JSON.stringify({prompt: 'sounds good, carry on'}), {RECOLLECTOR_NOW: NOW_ISO});
    assert.equal(res.status, 0, res.stderr);
    const out = res.stdout;
    assert.match(out, /UNMOVED \(every lane and unlaned/);
    assert.match(out, /carbon\/zzz-newest-20261213/);
    assert.match(out, /carbon\/heic-decode-return-20261213/);
    assert.match(out, /unlaned-oldest/);
    assert.doesNotMatch(out, /^BOARD jxl: \d+ in flight/m, 'must not print BOARD count line');
    assert.doesNotMatch(out, /^RECONCILE \(/m, 'must not print RECONCILE count line');

    const relay = run(root, ['hook', 'prompt'], JSON.stringify({prompt: '<cross-session-message from-session="s1">done</cross-session-message>'}), {RECOLLECTOR_NOW: NOW_ISO});
    assert.doesNotMatch(relay.stdout, /UNMOVED/);
  } finally {
    rmSync(root, {recursive: true, force: true});
  }
});

test('unmovedLines returns empty when there are no unfolded branches or active items', () => {
  const root = mkdtempSync(join(tmpdir(), 'today-empty-'));
  try {
    execFileSync('git', ['init', '-q'], {cwd: root, env: ENV});
    mkdirSync(join(root, 'records/work'), {recursive: true});
    const cfg = {recordsDir: 'records', timezone: 'UTC', tzLabel: 'UTC', views: [], areas: ['team'], raw: {}};
    assert.deepEqual(unmovedLines(root, cfg, {rec: null}), []);
  } finally {
    rmSync(root, {recursive: true, force: true});
  }
});

test('more work opened than landed is PILING UP, with who holds the most, so the owner hears it (17 Dec 21:30)', () => {
  const {root, cfg} = fixture();
  const nowZ = {epochMs: Date.parse(NOW_ISO), dateStr: '2026-12-14'};
  for (let i = 0; i < 20; i++) writeFileSync(join(root, `records/work/w${i}.md`), `---\nid: w${i}\ntitle: Return ${i}\nstatus: open\nholder: ZLH1 (session_x)\n---\n## Log\n\n- 2026-12-14 10:00 UTC: Opened (open, holder: ZLH1)\n`);
  const [line] = loadLines(root, cfg, {now: nowZ});
  assert.match(line, /^PILING UP: 20 opened and \d+ landed in 24h, 20 and \d+ in 3 days, \d+ active \(most held: ZLH1 20/);
  assert.match(line, /tell the owner this turn/);
});
