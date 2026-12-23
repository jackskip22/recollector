import {test} from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdtempSync, readFileSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname, join, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {mergeItem} from './merge-item.mjs';

const item = (status, holder, next, updated, log) =>
  `---\nid: x\ntitle: X\nstatus: ${status}\nholder: ${holder}\nnext: ${next}\nupdated: ${updated}\n---\n## Log\n\n${log.join('\n')}\n`;
const opened = '- 2026-12-19 12:00 AWST: Opened (open, holder: lead)';

test('two writers who change different fields both keep theirs, and the log keeps both lines in time order', () => {
  const base = item('open', 'lead', 'n0', '2026-12-19 12:00 AWST', [opened]);
  const ours = item('done soon', 'lead', 'n0', '2026-12-19 13:40 AWST', [opened, '- 2026-12-19 13:40 AWST: status open -> done soon']);
  const theirs = item('open', 'LH9', 'n1', '2026-12-19 13:39 AWST', [opened, '- 2026-12-19 13:39 AWST: holder -> LH9']);
  const merged = mergeItem(base, ours, theirs);
  assert.match(merged, /status: done soon\nholder: LH9\nnext: n1\nupdated: 2026-12-19 13:40 AWST/);
  assert.match(merged, /Opened.*\n- 2026-12-19 13:39 AWST: holder -> LH9\n- 2026-12-19 13:40 AWST: status open -> done soon\n$/);
});

test('when both change one field, the side updated later wins it', () => {
  const base = item('open', 'lead', 'n0', '2026-12-19 12:00 AWST', [opened]);
  const ours = item('open', 'lead', 'ours', '2026-12-19 13:29 AWST', [opened]);
  const theirs = item('open', 'lead', 'theirs', '2026-12-19 13:30 AWST', [opened]);
  assert.match(mergeItem(base, ours, theirs), /next: theirs/);
  assert.match(mergeItem(base, theirs, ours), /next: theirs/);
});

test('git uses it as the driver for work items, and the merge is clean', () => {
  const dir = mkdtempSync(join(tmpdir(), 'merge-item-'));
  const tool = resolve(dirname(fileURLToPath(import.meta.url)), 'merge-item.mjs');
  const git = (...args) => execFileSync('git', args, {cwd: dir, encoding: 'utf8', env: {...process.env, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null',
    GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t'}});
  git('init', '-q', '-b', 'main');
  git('config', 'merge.recollector-item.driver', `node ${tool} %O %A %B`);
  writeFileSync(join(dir, '.gitattributes'), 'records/work/*.md merge=recollector-item\n');
  execFileSync('mkdir', ['-p', join(dir, 'records/work')]);
  const p = join(dir, 'records/work/x.md');
  writeFileSync(p, item('open', 'lead', 'n0', '2026-12-19 12:00 AWST', [opened]));
  git('add', '-A'); git('commit', '-qm', 'base');
  git('checkout', '-qb', 'other');
  writeFileSync(p, item('open', 'LH9', 'n1', '2026-12-19 13:39 AWST', [opened, '- 2026-12-19 13:39 AWST: holder -> LH9']));
  git('commit', '-qam', 'theirs');
  git('checkout', '-q', 'main');
  writeFileSync(p, item('waiting', 'lead', 'n0', '2026-12-19 13:40 AWST', [opened, '- 2026-12-19 13:40 AWST: status open -> waiting']));
  git('commit', '-qam', 'ours');
  git('merge', '-q', '--no-edit', 'other');
  const merged = readFileSync(p, 'utf8');
  assert.match(merged, /status: waiting\nholder: LH9/);
  assert.doesNotMatch(merged, /<<<<<<<|>>>>>>>/);
});

test('the value that loses is said in the log, once, and lists take both', () => {
  const words = (w, s) => s.replace('\nupdated:', `\nwords: ${w}\nupdated:`);
  const base = words('a#1, a#2', item('open', 'lead', 'n0', '2026-12-19 12:00 AWST', [opened]));
  const ours = words('a#1, a#2, a#3', item('open', 'ann', 'A next step', '2026-12-19 13:29 AWST', [opened]));
  const theirs = words('a#2, a#4', item('open', 'bob', 'B next step', '2026-12-19 13:30 AWST', [opened, '- 2026-12-19 13:30 AWST: holder -> bob']));
  for (const merged of [mergeItem(base, ours, theirs), mergeItem(base, theirs, ours)]) {
    assert.match(merged, /holder: bob\nnext: B next step\n/);
    assert.match(merged, /^- 2026-12-19 13:29 AWST: written on another machine at the same time: holder ann; next A next step$/m);
    assert.deepEqual(/^words: (.*)$/m.exec(merged)[1].split(', ').sort(), ['a#2', 'a#3', 'a#4']);
    assert.equal(merged.match(/written on another machine/g).length, 1);
    assert.equal(mergeItem(merged, merged, merged), merged);
  }
});

test('the same new item opened on two machines keeps what both wrote', () => {
  const one = item('open', 'ann', 'A next step', '2026-12-19 13:29 AWST', ['- 2026-12-19 13:29 AWST: Opened (open, holder: ann)']);
  const two = item('open', 'bob', 'B next step', '2026-12-19 13:30 AWST', ['- 2026-12-19 13:30 AWST: Opened (open, holder: bob)']);
  const merged = mergeItem('', one, two);
  for (const said of ['A next step', 'B next step', 'holder: ann', 'holder: bob']) assert.ok(merged.includes(said), said);
});

test('text somebody wrote by hand, before the log or under it, keeps both sides and stays where it was', () => {
  const put = (notes, log, line) => `---\nid: x\ntitle: X\nupdated: 2026-12-19 12:00 AWST\n---\nWhat it is.\n\n${line}\n\n## Log\n\n${[opened, ...log].join('\n')}\n\n## Notes\n\n${notes}\n`;
  const base = put('One.\n\nTwo.\n\nThree.', [], 'Line.'), ours = put('One.\n\nTwo by A.\n\nThree.', ['- 2026-12-19 13:29 AWST: next -> a'], 'Line.'), theirs = put('One.\n\nTwo by B.\n\nThree.\n\nFour.', ['- 2026-12-19 13:30 AWST: next -> b\n  and its second line'], 'Line by B.');
  const merged = mergeItem(base, ours, theirs);
  for (const said of ['Two by A.', 'Two by B.', 'Four.', 'Line by B.', 'What it is.']) assert.ok(merged.includes(said), said);
  assert.match(merged, /## Log\n\n.*Opened.*\n- 2026-12-19 13:29 AWST: next -> a\n- 2026-12-19 13:30 AWST: next -> b\n  and its second line\n\n## Notes\n\nOne\.\n/);
});
