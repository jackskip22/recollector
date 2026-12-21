import {strict as assert} from 'node:assert';
import {execFileSync} from 'node:child_process';
import {mkdirSync, mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {describe, it} from 'node:test';
import {nowInZone} from './core.mjs';
import {heldBranches, leadStillLines, progressMs, recallLines, unpushedLines} from './brief.mjs';

const cfg = {timezone: 'UTC', tzLabel: 'UTC', raw: {}};
const now = nowInZone(cfg, new Date('2026-12-18T12:00:00Z'));
const item = (id, o) => ({id, title: id, status: 'open', holder: '', updated: '2026-12-18 11:00 UTC', tags: [], order: 999999, body: '', ...o});
const word = t => s => s.includes(t);

describe('recall: no work is lost', () => {
  it('reads only branches whose newest disposition is held, and skips rows that are not branch names', () => {
    const root = mkdtempSync(join(tmpdir(), 'recall-'));
    try {
      mkdirSync(join(root, 'handover'));
      writeFileSync(join(root, 'handover', 'dispositions.tsv'), [
        'a/one\t2026-12-09\theld\tneeds a runner', 'a/two\t2026-12-09\theld\tx', 'a/two\t2026-12-10\tfolded\tdone',
        '2026-12-07 12:42 UTC\tReturn-1\theld\tmalformed row',
      ].join('\n'));
      assert.deepEqual(heldBranches(root, cfg).map(d => d.branch), ['a/one']);
    } finally { rmSync(root, {recursive: true, force: true}); }
  });

  it('names the lead\'s items unmoved 6 hours, oldest first, and leaves jobs, parked work and other holders out', () => {
    const work = [
      item('job-a', {holder: 'lead', updated: '2026-12-10 00:00 UTC', tags: ['job']}),
      item('old', {holder: 'the lead', updated: '2026-12-15 00:00 UTC'}),
      item('newer', {holder: 'lead', updated: '2026-12-18 01:00 UTC'}),
      item('fresh', {holder: 'lead', updated: '2026-12-18 11:00 UTC'}),
      item('parked', {holder: 'lead', status: 'parked', updated: '2026-12-01 00:00 UTC'}),
      item('helper', {holder: 'H1', updated: '2026-12-01 00:00 UTC'}),
    ];
    const [line, ...rest] = leadStillLines(work, cfg, now);
    assert.equal(rest.length, 0);
    assert.match(line, /THE LEAD HOLDS 2 ITEMS/);
    assert.ok(line.indexOf('old') < line.indexOf('newer'));
    assert.doesNotMatch(line, /job-a|fresh|parked|helper/);
  });

  it('brings back the matched job\'s unfinished pieces and warns when a higher-ranked job\'s work sits', () => {
    const root = mkdtempSync(join(tmpdir(), 'recall-'));
    try {
      const work = [
        item('job-top', {title: 'Job: top', tags: ['job'], order: 1, holder: 'H1'}),
        item('job-low', {title: 'Job: low thing', tags: ['job'], order: 5, holder: 'H2'}),
        item('top-piece', {tags: ['job:job-top'], holder: 'lead', updated: '2026-12-17 00:00 UTC'}),
        item('low-piece', {title: 'low thing piece', tags: ['job:job-low'], holder: '', updated: '2026-12-16 00:00 UTC'}),
      ];
      const matches = [{candidate: {...work[1], kind: 'work'}, matched: 2}, {candidate: {...work[3], kind: 'work'}, matched: 2}];
      const match = c => ({matched: [/low/, /thing/].filter(r => r.test(`${c.title} ${c.body}`)).length});
      const out = recallLines(root, cfg, {matches, items: work, terms: [word('low'), word('thing')], now, match});
      assert.match(out[0], /^HIGHER-RANKED WORK WAITS: job-top \(1 /);
      assert.ok(out.some(l => /^UNFINISHED ON low thing/.test(l)));
      assert.ok(out.some(l => /low thing piece \[NO OWNER\]/.test(l)));
    } finally { rmSync(root, {recursive: true, force: true}); }
  });

  it('counts a hand-on as no progress, and names finished work that has not landed for a day', () => {
    const log = '## Log\n\n- 2026-12-16 01:00 UTC: status -> returned and filed\n- 2026-12-18 10:00 UTC: holder H2 -> H3 (session_x): H2 is out\n';
    const w = item('rewrite', {status: 'returned and filed', holder: 'H3', updated: '2026-12-18 10:00 UTC', body: log});
    assert.equal(progressMs(w, cfg, now), Date.parse('2026-12-16T01:00:00Z'));
    const [line] = leadStillLines([w, item('fresh-return', {status: 'returned', updated: '2026-12-18 11:00 UTC'})], cfg, now);
    assert.match(line, /^READY BUT NOT LANDED 1 .*rewrite \[H3\]/);
    assert.doesNotMatch(line, /fresh-return/);
    assert.deepEqual(leadStillLines([w], cfg, now, null, new Set(['rewrite'])), [], 'reconcile found it home');
  });

  it('names finished work from every lane, a PR waiting on a holder who left included, this lane first', () => {
    const other = item('speed-pr', {status: 'returned: PR 895', holder: 'LH7 (session_gone)', updated: '2026-12-16 10:00 UTC', meta: {lane: 'app'}});
    const mine = item('mine', {status: 'open', next: 'PR 12 green, to land', updated: '2026-12-17 10:00 UTC', meta: {lane: 'jxl'}});
    const parked = item('parked-pr', {status: 'parked', next: 'PR 3', updated: '2026-12-10 10:00 UTC', meta: {lane: 'app'}});
    const [line] = leadStillLines([other, mine, parked], cfg, now, null, new Set(), {lane: {id: 'jxl'}});
    assert.match(line, /^READY BUT NOT LANDED 2 .*mine .*speed-pr \[LH7/);
    assert.doesNotMatch(line, /parked-pr/);
  });
});

it('records committed here and never pushed are named once they are half an hour old', () => {
  const base = mkdtempSync(join(tmpdir(), 'unpushed-')), bare = join(base, 'bare'), clone = join(base, 'clone');
  const g = (cwd, ...a) => execFileSync('git', a, {cwd, encoding: 'utf8', env: {...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t'}});
  g(base, 'init', '-q', '--bare', bare); g(base, 'clone', '-q', bare, clone);
  writeFileSync(join(clone, 'a'), '1'); g(clone, 'add', 'a'); g(clone, 'commit', '-q', '-m', 'a'); g(clone, 'push', '-q', 'origin', 'HEAD');
  g(clone, 'branch', '-q', '--set-upstream-to', `origin/${g(clone, 'rev-parse', '--abbrev-ref', 'HEAD').trim()}`);
  const cfg = {raw: {recordsPush: 'records-push.sh'}};
  assert.deepEqual(unpushedLines(clone, cfg), []);
  writeFileSync(join(clone, 'b'), '2'); g(clone, 'add', 'b'); g(clone, 'commit', '-q', '-m', 'b');
  assert.deepEqual(unpushedLines(clone, cfg), [], 'a fresh commit is not yet a loss');
  const [line] = unpushedLines(clone, cfg, Date.now() + 45 * 60000);
  assert.match(line, /RECORDS NOT PUSHED: 1 commit here that origin\/\S+ lacks, the oldest 4\d minutes old\. .*: records-push\.sh$/);
});
