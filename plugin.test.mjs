import {test} from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {mkdirSync, mkdtempSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname, join, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';

const RECOLLECTOR = resolve(dirname(fileURLToPath(import.meta.url)), 'recollector.mjs');
const ENV = {...process.env, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null'};
const run = (root, args, input = '') => spawnSync(process.execPath, [RECOLLECTOR, '--root', root, ...args], {encoding: 'utf8', env: ENV, input});
function project(plugins, files = {}) {
  const root = mkdtempSync(join(tmpdir(), 'plugin-'));
  spawnSync('git', ['init', '-q', root], {env: ENV});
  run(root, ['init']);
  mkdirSync(join(root, 'tools'));
  for (const [name, text] of Object.entries(files)) writeFileSync(join(root, 'tools', name), text);
  writeFileSync(join(root, 'records/config.json'), JSON.stringify({timezone: 'UTC', plugins}));
  return root;
}

test("a project's own plug-in adds a command and lines at the start, before a tool, after it and on the board", () => {
  const root = project(['./tools/tide.mjs'], {'tide.mjs': `export const plugin = {
    name: 'tide',
    commands: {tide: (root, cfg, flags, words) => console.log('tide at ' + words[0] + ' in ' + cfg.timezone + (flags.high ? ', high' : ''))},
    lines: {start: () => ['TIDE start'], command: (root, cfg, input) => (/boat/.test(input.tool_input.command) ? ['TIDE before a boat'] : []), result: () => 'TIDE after', board: () => ['TIDE on the board']},
  };\n`});
  assert.equal(run(root, ['tide', 'noon', '--high']).stdout, 'tide at noon in UTC, high\n');
  assert.match(run(root, ['board']).stdout.split('\n')[1], /^TIDE on the board$/);
  assert.match(run(root, ['hook', 'start'], '{}').stdout, /^TIDE start$/m);
  const tool = command => JSON.stringify({tool_name: 'Bash', tool_input: {command}, tool_response: {stdout: ''}});
  assert.match(run(root, ['hook', 'pre'], tool('row the boat')).stdout, /TIDE before a boat/);
  assert.doesNotMatch(run(root, ['hook', 'pre'], tool('ls')).stdout, /TIDE/);
  assert.match(run(root, ['hook', 'tool'], tool('ls')).stdout, /TIDE after/);
});

test('a plug-in that is missing, broken or throws is named in one line and stops nothing', () => {
  const root = project(['./tools/gone.mjs', './tools/bad.mjs', './tools/throws.mjs', 'nothing-ships-under-this'], {
    'bad.mjs': 'export const plugin = {;\n', 'throws.mjs': "export const plugin = {name: 'throws', lines: {board: () => { throw new Error('no wind'); }}};\n",
  });
  const board = run(root, ['board']);
  assert.equal(board.status, 0);
  assert.match(board.stdout, /^BOARD: /);
  assert.match(board.stderr, /plug-in \.\/tools\/gone\.mjs: no such file/);
  assert.match(board.stderr, /plug-in \.\/tools\/bad\.mjs: /);
  assert.match(board.stderr, /plug-in \.\/tools\/throws\.mjs: no wind/);
  assert.match(board.stderr, /plug-in nothing-ships-under-this: no such file/);
});

test('an unknown command and an option a command does not have are refused before anything is done', () => {
  const root = project([]), git = (...a) => spawnSync('git', ['-C', root, ...a], {encoding: 'utf8', env: ENV}).stdout.trim();
  assert.match(run(root, ['tide']).stderr, /unknown command "tide"/);
  assert.match(run(root, ['now']).stderr, /since 4\.0 it is board/);
  assert.match(run(root, ['item', 'open', 'Fix the gate', '--holder', 'me', '--colour', 'red']).stderr, /item has no option --colour\. Nothing was done/);
  assert.doesNotMatch(run(root, ['board']).stdout, /Fix the gate/);
  const before = git('rev-list', '--all', '--count');
  assert.match(run(root, ['sync', '--dry-run']).stderr, /sync has no option --dry-run\. Nothing was done/);
  assert.equal(git('rev-list', '--all', '--count'), before);
  assert.match(run(root, ['watch', '--help']).stdout, /watch add <name> --at HH:MM/);
});
