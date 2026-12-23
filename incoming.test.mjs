import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdirSync, mkdtempSync, readFileSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {execFileSync} from 'node:child_process';
import {incoming, incomingLines, names, unrecorded} from './plugins/reconcile.mjs';

const NOW = Date.parse('2026-12-14T12:00:00Z');
const cfg = {recordsDir: 'records', timezone: 'UTC', mail: {branch: 'team/mail', folder: 'mail', inbox: 'lead'}, mainBranches: ['home'], raw: {reconcile: {days: 10}}};

function repo(day = '20261213') {
  const r = mkdtempSync(join(tmpdir(), 'incoming-')), g = (...a) => execFileSync('git', ['-C', r, ...a], {encoding: 'utf8'}).trim();
  g('init', '-q'); g('config', 'user.email', 't@t'); g('config', 'user.name', 't');
  mkdirSync(join(r, 'records/work'), {recursive: true});
  writeFileSync(join(r, 'a.txt'), 'a'); g('add', '.'); g('commit', '-qm', 'base');
  const base = g('rev-parse', 'HEAD'), main = g('rev-parse', '--abbrev-ref', 'HEAD');
  g('update-ref', 'refs/remotes/origin/home', base);
  const side = name => { g('checkout', '-q', '-b', name.replace('/', '-'), base); writeFileSync(join(r, `${name.replace('/', '-')}.txt`), name); g('add', '.'); g('commit', '-qm', name); g('update-ref', `refs/remotes/origin/${name}`, 'HEAD'); g('checkout', '-q', '-'); };
  side('duet/fix-a'); side('ig5/fix-b'); side('carbon/fix-c'); side('task/landed-d');
  g('update-ref', 'refs/remotes/origin/home', g('rev-parse', 'refs/remotes/origin/task/landed-d'));
  g('checkout', '-q', '--orphan', 'mail');
  g('rm', '-rqf', '.');
  mkdirSync(join(r, 'mail/lead/done'), {recursive: true});
  writeFileSync(join(r, `mail/lead/${day}T0434Z-recollector-history.md`), 'Land duet/fix-a on your home.\n');
  writeFileSync(join(r, `mail/lead/${day}T0900Z-ig5-done.md`), 'Finished: ig5/fix-b, tip abc. Also see records/work/x.md and task/landed-d.\n');
  writeFileSync(join(r, `mail/lead/done/${day}T0901Z-ig6-old.md`), 'carbon/fix-c\n');
  writeFileSync(join(r, `mail/lead/${day}T0902Z-lead-note.md`), 'carbon/fix-c\n');
  writeFileSync(join(r, 'mail/lead/20261201T0000Z-gemini-old.md'), 'carbon/fix-c\n');
  g('add', '.'); g('commit', '-qm', 'mail'); g('update-ref', 'refs/remotes/origin/team/mail', 'HEAD');
  g('checkout', '-q', '-f', main);
  return r;
}

test('a branch sent to the lead stays open until a home holds it or a record names it, whoever sent it', () => {
  const r = repo();
  const open = incoming(r, cfg, {nowMs: NOW});
  assert.deepEqual(open.map(n => [n.branch, n.from]), [['duet/fix-a', 'recollector'], ['ig5/fix-b', 'ig5']]);
  const text = incomingLines(r, cfg, {nowMs: NOW}).join('\n');
  assert.match(text, /^INCOMING WORK NOT ON THE BOARD \(2: /);
  assert.match(text, /- duet\/fix-a: from recollector, 13 Dec 04:34 \(mail\/lead\/20261213T0434Z-recollector-history\.md\)/);
  writeFileSync(join(r, 'records/work/fix-a.md'), '---\nid: fix-a\ntitle: Land the history fix\nstatus: queued\nbranches: duet/fix-a\n---\n');
  assert.deepEqual(incoming(r, cfg, {nowMs: NOW}).map(n => n.branch), ['ig5/fix-b']);
  mkdirSync(join(r, 'records'), {recursive: true});
  writeFileSync(join(r, 'records/dispositions.tsv'), '2026-12-14\tig5/fix-b\tdeclined: superseded\n');
  assert.deepEqual(incoming(r, cfg, {nowMs: NOW}), []);
  assert.doesNotMatch(incomingLines(r, cfg, {nowMs: NOW}).join('\n'), /INCOMING WORK/);
});

test('started work shows whatever its prefix and whether or not anyone mailed it, until it lands or its fate is recorded', () => {
  const now = Date.now(), r = repo(new Date(now - 86400000).toISOString().slice(0, 10).replaceAll('-', '')), g = (...a) => execFileSync('git', ['-C', r, ...a], {encoding: 'utf8'}).trim();
  for (const b of ['ci/run-1', 'carbon/walk-1-receipts', 'al3/slim-fold']) g('update-ref', `refs/remotes/origin/${b}`, 'refs/remotes/origin/carbon/fix-c');
  assert.deepEqual(unrecorded(r, cfg, {nowMs: now}).map(b => b.branch).sort(), ['al3/slim-fold', 'carbon/fix-c', 'duet/fix-a', 'ig5/fix-b']);
  mkdirSync(join(r, 'records'), {recursive: true});
  writeFileSync(join(r, 'records/backlog.md'), '# Backlog\n\n- slim: A slim watercolor (al3/slim-fold) [the lead] -> decide\n- sync: A sync backend [kept for later, his word]\n');
  writeFileSync(join(r, 'records/dispositions.tsv'), '2026-12-14\tcarbon/fix-c\tsuperseded\n');
  const text = incomingLines(r, cfg, {nowMs: now}).join('\n');
  assert.match(text, /STARTED WORK NO RECORD HOLDS \(1 branch with commits in 30 days, any prefix: al3 1;/);
  assert.match(text, /- al3\/slim-fold: /);
  assert.doesNotMatch(text, /- carbon\/fix-c:|- duet\/fix-a: \d/, 'a recorded fate takes one off; a mailed one shows once, under INCOMING');
  assert.match(text, /OFF THE BOARD: 2 items in records\/backlog\.md, moved there unfinished by tidy \(1 kept for later on the person's words\)/);
});

test('an item whose branch has not landed stays open as closing until the branch lands or is dropped by name', async () => {
  const {keepOpen} = await import('./plugins/reconcile.mjs');
  const r = repo(), c = {...cfg, statuses: [], areas: ['general'], views: [], recordsDir: 'records'};
  writeFileSync(join(r, 'records/work/fix-c.md'), '---\nid: fix-c\ntitle: Fix C\nstatus: running\nholder: ann\nbranches: carbon/fix-c, task/landed-d\nupdated: 2026-12-14 10:00\n---\n## Log\n');
  const kept = keepOpen(r, c, 'fix-c', {outcome: 'done'});
  assert.deepEqual(kept.slice(0, 2), ['kept open fix-c as closing: 1 still open under it', '- branch carbon/fix-c not landed']);
  mkdirSync(join(r, 'records'), {recursive: true});
  writeFileSync(join(r, 'records/dispositions.tsv'), 'carbon/fix-c\tabc\tsuperseded\tby fix-a\n');
  assert.equal(keepOpen(r, c, 'fix-c'), null);
});

test('incoming --sort names a branch folded when its home already holds its changes under other commits', async () => {
  const {sortIncoming, unrecorded} = await import('./plugins/reconcile.mjs');
  const r = repo(), g = (...a) => execFileSync('git', ['-C', r, ...a], {encoding: 'utf8'}).trim(), now = Date.now();
  mkdirSync(join(r, 'records'), {recursive: true});
  g('checkout', '-q', '-b', 'copy', 'refs/remotes/origin/home');
  writeFileSync(join(r, 'carbon-fix-c.txt'), 'carbon/fix-c'); g('add', '.'); g('commit', '-qm', 'Fold the C work');
  g('update-ref', 'refs/remotes/origin/home', 'HEAD');
  const before = unrecorded(r, cfg, {nowMs: now}).map(b => b.branch);
  assert.ok(before.includes('carbon/fix-c'));
  const lines = [], {folded} = sortIncoming(r, cfg, {nowMs: now, log: l => lines.push(l)});
  assert.equal(folded, 1);
  assert.match(readFileSync(join(r, 'records/dispositions.tsv'), 'utf8'), /^carbon\/fix-c\t[0-9a-f]{12}\tfolded\tits changes are already on home/m);
  assert.ok(!unrecorded(r, cfg, {nowMs: now}).map(b => b.branch).includes('carbon/fix-c'));
  assert.ok(unrecorded(r, cfg, {nowMs: now}).map(b => b.branch).includes('ig5/fix-b'), 'work the home lacks stays in front of the lead');
});

test('a dispositions row names its branch even without a slash', () => {
  const set = names('linux-exe\t31af6d85f0ac\tevidence\tthe Linux build branch\ncarbon/x-return\tabc\tfolded\tnote\n');
  assert.ok(set.has('linux-exe'));
  assert.ok(set.has('carbon/x-return'));
  assert.ok(!names('the linux-exe build').has('linux-exe'), 'prose without a slash still names nothing');
});

test('a held branch with its reason is settled, one without a reason or waiting to be folded is not', async () => {
  const {unrecorded} = await import('./plugins/reconcile.mjs');
  const r = repo(), c = {...cfg, raw: {reconcile: {days: 10}}}, now = Date.now();
  const open = () => unrecorded(r, c, {nowMs: now}).map(b => b.branch);
  const write = rows => writeFileSync(join(r, 'records/dispositions.tsv'), rows);
  mkdirSync(join(r, 'records'), {recursive: true});
  assert.ok(open().includes('carbon/fix-c'));
  write('carbon/fix-c\tabc\theld\twaits for Pro to be on sale\n');
  assert.ok(!open().includes('carbon/fix-c'));
  write('carbon/fix-c\tabc\theld\t\n');
  assert.ok(open().includes('carbon/fix-c'));
  write('carbon/fix-c\tabc\theld\twaits\ncarbon/fix-c\tabc\tfold\tgo\n');
  assert.ok(open().includes('carbon/fix-c'));
});
