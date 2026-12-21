import {test} from 'node:test';
import assert from 'node:assert/strict';
import {existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {fromArchive, noteShown, readShelf, shelfLines, shelfPlan, tidyShelf} from './burn.mjs';

const cfg = {recordsDir: 'records', timezone: 'UTC', raw: {shelf: {budget: 2, idleDays: 14, warmupDays: 7}}};
const DAY = 864e5, now = Date.parse('2026-12-31T12:00:00Z');

const HIS = 'words: 2026-12-10#w-his\n';
function root(decisions, shelf = '') {
  const r = mkdtempSync(join(tmpdir(), 'shelf-'));
  mkdirSync(join(r, 'records/decisions'), {recursive: true});
  mkdirSync(join(r, 'records/words'), {recursive: true});
  writeFileSync(join(r, 'records/words/2026-12-10.md'), '---\ndate: 2026-12-10\n---\n## w-his\ntime: 2026-12-10 09:00 AWST\nsource: prompt\n\n> keep it\n\n## w-copied\nsource: docs/intent.md#L4\n\n> keep it too\n\n## w-bare\n\n> no source given\n\n## w-doc\nsource: docs/RELEASING.md\n\n> never print keys\n\n## w-paste\nsource: prompt\n\n> @"lead" never print keys\n');
  for (const [id, extra] of decisions) writeFileSync(join(r, `records/decisions/${id}.md`), `---\nid: ${id}\ntitle: ${id.replace(/-/g, ' ')}\nstatus: live\n${extra}---\nbody\n`);
  if (shelf) writeFileSync(join(r, 'records/shelf.tsv'), shelf);
  return r;
}

test('a shown decision is noted once a day, and the file starts its warm-up', () => {
  const r = root([['a', '']]);
  noteShown(r, cfg, ['a']);
  const s = readShelf(r, cfg);
  assert.match(s.since, /^\d{4}-\d\d-\d\d$/);
  assert.equal(s.shown.get('a'), s.since);
});

test('nothing moves during the warm-up week', () => {
  const r = root([['old', 'updated: 2026-11-01\n']], '# since 2026-12-28\n');
  const plan = shelfPlan(r, cfg, {nowMs: now});
  assert.equal(plan.warm, true);
  assert.deepEqual(plan.moves, []);
});

test('after the warm-up, unshown decisions move and only a pin his words back stays', () => {
  const r = root([['old', `updated: 2026-11-01\n${HIS}`], ['pinned', `updated: 2026-11-01\npin: true\n${HIS}`], ['agent-pin', 'updated: 2026-11-01\npin: true\n'], ['fresh', `updated: 2026-11-01\n${HIS}`]], '# since 2026-12-01\nfresh\t2026-12-30\nagent-pin\t2026-12-30\n');
  const {moved} = tidyShelf(r, cfg, {nowMs: now});
  assert.deepEqual(moved.map(m => m.id), ['old']);
  assert.ok(existsSync(join(r, 'records/decisions/agent-pin.md')), 'an agent pin is shown recently, so it waits its 14 days');
  assert.ok(existsSync(join(r, 'records/archive/decisions/old.md')));
  assert.ok(existsSync(join(r, 'records/decisions/pinned.md')));
  assert.ok(existsSync(join(r, 'records/decisions/fresh.md')));
  assert.match(shelfLines({movable: 2, budget: 2, warm: false, waiting: 0}, moved)[0], /^SHELF: moved 1 decisions to the archive \(not shown for 14 days\)/);
});

test('over budget, the longest unshown move first', () => {
  const r = root([['a', HIS], ['b', HIS], ['c', HIS], ['d', HIS]], '# since 2026-12-01\na\t2026-12-30\nb\t2026-12-29\nc\t2026-12-28\nd\t2026-12-27\n');
  const plan = shelfPlan(r, cfg, {nowMs: now});
  assert.deepEqual(plan.moves.map(m => m.id), ['d', 'c']);
  assert.match(plan.moves[0].why, /over the shelf's 2/);
});

test('his words in an archived decision bring it back', async () => {
  const r = root([], '# since 2026-12-01\n');
  mkdirSync(join(r, 'records/archive/decisions'), {recursive: true});
  mkdirSync(join(r, 'records/words'), {recursive: true});
  writeFileSync(join(r, 'records/words/2026-12-10.md'), '---\ndate: 2026-12-10\n---\n## w-20261210-1009\ntime: 2026-12-10 10:09 AWST\nsource: prompt\n\n> if you don\'t have enough memory to release then don\'t release\n');
  writeFileSync(join(r, 'records/archive/decisions/release-room.md'), '---\nid: release-room\ntitle: A release starts only on a machine with memory room\nstatus: live\nwords: 2026-12-10#w-20261210-1009\n---\n> if you don\'t have enough memory to release then don\'t release\n');
  writeFileSync(join(r, 'records/archive/decisions/icons.md'), '---\nid: icons\ntitle: Icons are drawn by hand\nstatus: live\nwords: 2026-12-10#w-20261210-1009\n---\nbody\n');
  const {loadWords} = await import('./core.mjs');
  const back = await fromArchive(r, cfg, 'run the release again, memory is short', {byCite: loadWords(r, cfg).byCite, minScore: 2});
  assert.deepEqual(back.map(d => d.id), ['release-room']);
  assert.ok(existsSync(join(r, 'records/decisions/release-room.md')));
  assert.ok(existsSync(join(r, 'records/archive/decisions/icons.md')));
  assert.match(readFileSync(join(r, 'records/shelf.tsv'), 'utf8'), /release-room\t/);
});

test('his words count only when code can check them: his typing or his copied intent', async () => {
  const r = root([]);
  const {hasPersonCite, isHisWords, loadWords} = await import('./core.mjs');
  const byCite = loadWords(r, cfg).byCite, his = id => isHisWords(byCite.get(`2026-12-10#${id}`));
  assert.deepEqual(['w-his', 'w-copied', 'w-bare', 'w-doc', 'w-paste', 'w-missing'].map(his), [true, true, false, false, false, false]);
  assert.equal(hasPersonCite({words: ['2026-12-10#w-doc', '2026-12-10#w-missing']}, byCite), false);
  assert.equal(hasPersonCite({words: ['2026-12-10#w-doc', '2026-12-10#w-copied']}, byCite), true);
});

test("an agent's rule lapses 14 days after the shelf first saw it, shown or not; his words and product contracts stay", () => {
  const r = root([['agent', ''], ['backed', HIS], ['contract', 'test: tests/x.test.mjs\n']], '# since 2026-12-28\nagent\t2026-12-31\nbacked\t2026-12-31\n');
  const first = tidyShelf(r, cfg, {nowMs: now});
  assert.deepEqual(first.moved, []);
  assert.deepEqual([...readShelf(r, cfg).agent], [['agent', '2026-12-31']]);
  assert.match(shelfLines(first.plan, [])[0], /^SHELF: 1 agent's rules carry no words that code can check are the person's\. Each lapses 14 days after the shelf first saw it \(first on 2027-01-15\)/);
  const later = tidyShelf(r, cfg, {nowMs: now + 15 * DAY});
  assert.deepEqual(later.moved.map(m => [m.id, m.why])[0], ['agent', "an agent's rule, 14 days without the person's words"]);
  assert.ok(!later.moved.some(m => m.id === 'contract') && existsSync(join(r, 'records/decisions/contract.md')));
  assert.ok(!later.moved.some(m => m.id === 'backed' && /agent/.test(m.why)), 'his words make it an ordinary decision: only the idle rule applies');
});

test('the cite review demotes a NOT and labels a PARTLY until the decision changes; a copied quote says so', async () => {
  const r = root([['not', HIS], ['partly', `${HIS}updated: 2026-12-11 13:00 AWST\n`], ['changed', `${HIS}updated: 2026-12-11 14:00 AWST\n`], ['copied', 'words: 2026-12-10#w-copied\n'], ['typed', HIS]]);
  writeFileSync(join(r, 'records/cite-review.tsv'), '# reviewed 2026-12-11 13:25 AWST\nnot\tNOT\tno\npartly\tPARTLY\tmore\nchanged\tNOT\tfixed since\n');
  const {attribution, loadDecisions, loadWords} = await import('./core.mjs');
  const byCite = loadWords(r, cfg).byCite, label = Object.fromEntries(loadDecisions(r, cfg).items.map(d => [d.id, attribution(d, byCite)]));
  assert.deepEqual(label, {changed: '', copied: 'their quote, copied by an agent', not: "agent's rule", partly: 'says more than their words', typed: ''});
});
