import {test} from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {mkdirSync, mkdtempSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname, join, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';

const RECOLLECTOR = resolve(dirname(fileURLToPath(import.meta.url)), 'recollector.mjs');
const ENV = {...process.env, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null'};
const run = (root, args, input = '') => spawnSync(process.execPath, [RECOLLECTOR, '--root', root, ...args], {encoding: 'utf8', env: ENV, input}).stdout;

test('a project with hundreds of items, long rules and a long procedure still starts within nine thousand bytes, the unfinished orders first', () => {
  const root = mkdtempSync(join(tmpdir(), 'start-'));
  spawnSync('git', ['init', '-q', root], {env: ENV});
  run(root, ['init']);
  const at = hours => new Date(Date.now() - hours * 3600e3).toISOString().slice(0, 16).replace('T', ' ') + ' UTC', day = at(20).slice(0, 10), id = `w-${day.replaceAll('-', '')}-0000000a`;
  writeFileSync(join(root, 'records/config.json'), '{"timezone": "UTC"}');
  writeFileSync(join(root, 'records/words', `${day}.md`), `---\ndate: ${day}\n---\n\n## ${id}\ntime: ${at(20)}\nsource: prompt\n\n> fix the export of long tables\n`);
  const item = (name, title, words, hours) => writeFileSync(join(root, 'records/work', `${name}.md`), `---\nid: ${name}\ntitle: ${title}\nstatus: running\nholder: ada\nnext: go on\nupdated: ${at(hours)}\n${words ? `words: ${words}\n` : ''}---\n## Log\n\n- ${at(hours)}: next -> go on\n`);
  item('the-export', 'The export of long tables', `${day}#${id}`, 19);
  for (let i = 0; i < 300; i++) item(`piece-${i}`, `Piece ${i} of a long list of work that goes on and on`, '', 1);
  writeFileSync(join(root, 'records/fundamentals.md'), Array.from({length: 12}, (_, i) => `${i + 1}. A rule of this project, number ${i + 1}, said at some length so that it takes a line of its own.`).join('\n'));
  mkdirSync(join(root, 'records/procedures'), {recursive: true});
  writeFileSync(join(root, 'records/procedures/start.md'), `---\nid: start\ntitle: Start of a session\nwhen: session start\n---\n${Array.from({length: 90}, (_, i) => `${i + 1}. A step with a good many words in it, so that ninety of them fill more than one page of text.`).join('\n')}\n`);
  const out = run(root, ['hook', 'start'], '{}'), lines = out.split('\n');
  assert.ok(Buffer.byteLength(out) <= 9000, `${Buffer.byteLength(out)} bytes`);
  assert.match(lines[0], /^BOARD: /);
  assert.match(lines[1], /^THEY ASKED, STILL OPEN \(1\)/);
  assert.match(lines[2], /The export of long tables/);
  assert.match(out.slice(-600), /A fresh session: run `recollector about start` and do every step/, 'a procedure too long to show is named');
  assert.equal(out.match(/^FUNDAMENTALS/gm).length, 1);
});
