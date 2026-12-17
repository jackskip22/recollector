import {test} from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdirSync, mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {healthLines, integratorBrief, newestWordDate, recordHealth, vanishedWork} from './record-health.mjs';
import {nowInZone} from './core.mjs';

const cfg = {recordsDir: 'records', timezone: 'UTC', tzLabel: 'UTC', views: [], areas: ['team'], raw: {}};
const now = nowInZone(cfg, new Date('2026-12-16T12:00:00Z'));

function fixture({backlog = 0, noHolder = false} = {}) {
  const root = mkdtempSync(join(tmpdir(), 'health-'));
  mkdirSync(join(root, 'records/work'), {recursive: true});
  const item = (id, lines) => writeFileSync(join(root, 'records/work', `${id}.md`), ['---', `id: ${id}`, `title: ${id}`, ...lines, '---', ''].join('\n'));
  item('johans-key', ['status: open', 'holder: lead', 'next: sign Johan\'s license and send it to him to forward', 'words: 2026-12-02#w-20261202-21333094']);
  item('fresh', ['status: open', 'holder: lead', 'next: ship it', 'words: 2026-12-15#w-1, 2026-11-01#w-2']);
  item('closed-old', ['status: done', 'holder: lead', 'words: 2026-11-01#w-3']);
  if (noHolder) item('nobody', ['status: open', 'next: something']);
  if (backlog) writeFileSync(join(root, 'records/backlog.md'), ['# Backlog', '', ...Array.from({length: backlog}, (_, i) => `- b${i}: item ${i}`)].join('\n'));
  return root;
}

test('an item\'s newest cited word decides its age', () => {
  assert.equal(newestWordDate({words: ['2026-11-01#w-2', '2026-12-15#w-1']}), '2026-12-15');
  assert.equal(newestWordDate({words: []}), '');
});

test('a healthy record says so in one line, and an overtaken record is named with the rule that the newer word wins', () => {
  const root = fixture();
  const lines = healthLines(root, cfg, {now, rec: null, loose: 0});
  assert.match(lines[0], /^RECORD HEALTHY: 2 open, 0 with no holder, 0 loose branches, 0 in the backlog/);
  const stale = lines.join('\n');
  assert.match(stale, /HIS WORDS OLDER THAN 7 DAYS \(1\)/);
  assert.match(stale, /the newer one wins: rewrite it citing them/);
  assert.match(stale, /Finding no newer words is not a contradiction: it stands/);
  assert.match(stale, /Never put an overtaken record to him as a question/);
  assert.match(stale, /- johans-key: his last word 2026-12-02 \(14d ago\), and it waits on him/);
  assert.doesNotMatch(stale, /- fresh:|closed-old/);
});

test('past a limit the top line says the record is out of hand and names the integrator to send', () => {
  const root = fixture({backlog: 3, noHolder: true});
  const [first, fix] = healthLines(root, cfg, {now, rec: null, loose: 25});
  assert.equal(first, 'RECORD OUT OF HAND: 1 open with no holder, 25 branches no record holds, 3 in the backlog (3 open).');
  assert.match(fix, /send an integrator now \(Opus medium; Sonnet medium if it is not urgent\).*recollector integrator/);
  assert.deepEqual(recordHealth(root, {...cfg, raw: {health: {loose: 30, backlog: 5}}}, {now, rec: null, loose: 25}).over, ['noHolder']);
});

test('the integrator brief carries the counts, the newer-word rule and the overtaken records, his first', () => {
  const brief = integratorBrief(fixture({backlog: 2}), cfg, {now, rec: null, loose: 4}).join('\n');
  assert.match(brief, /3 open items|2 open items/);
  assert.match(brief, /4 branches no record holds, 2 in the backlog/);
  assert.match(brief, /the newer one wins/);
  assert.match(brief, /Not finding his words is never a reason to archive, close or rewrite anything/);
  assert.match(brief, /Never delete a record file by hand/);
  assert.match(brief, /- johans-key \(his last word 2026-12-02, waits on him\)/);
});

test('a work item deleted by hand with no line anywhere is named as vanished; one closed or merged is not', () => {
  const root = mkdtempSync(join(tmpdir(), 'vanish-'));
  const ENV = {...process.env, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null', GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t'};
  const g = (...a) => execFileSync('git', a, {cwd: root, env: ENV});
  g('init', '-q');
  mkdirSync(join(root, 'records/work'), {recursive: true}); mkdirSync(join(root, 'records/lanes'), {recursive: true});
  const item = (id, title) => writeFileSync(join(root, 'records/work', `${id}.md`), `---\nid: ${id}\ntitle: ${title}\nstatus: open\n---\n`);
  item('watercolor-on-play', 'Watercolor on Play'); item('closed-one', 'Closed properly'); item('merged-one', 'Merged into another');
  item('holder', 'Holds merged-one');
  g('add', '-A'); g('commit', '-qm', 'open');
  rmSync(join(root, 'records/work/watercolor-on-play.md')); rmSync(join(root, 'records/work/closed-one.md')); rmSync(join(root, 'records/work/merged-one.md'));
  writeFileSync(join(root, 'records/lanes/landed.tsv'), '2026-12-16 20:55 AWST\tlead\tClosed properly\tdone, seen in the app\n');
  writeFileSync(join(root, 'records/work/holder.md'), '---\nid: holder\ntitle: Holds merged-one\nstatus: open\n---\n- merged in merged-one\n');
  g('add', '-A'); g('commit', '-qm', 'tidy');
  const gone = vanishedWork(root, cfg, {nowMs: Date.now()});
  assert.deepEqual(gone.map(x => x.id), ['watercolor-on-play']);
  const lines = healthLines(root, cfg, {now: nowInZone(cfg, new Date()), rec: null, loose: 0}).join('\n');
  assert.match(lines, /WORK THAT VANISHED \(1\)/);
  assert.match(lines, /- watercolor-on-play \(deleted in [0-9a-f]{12}\): Watercolor on Play/);
});
