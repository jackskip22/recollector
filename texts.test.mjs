import {test} from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {mkdtempSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname, join, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';

const RECOLLECTOR = resolve(dirname(fileURLToPath(import.meta.url)), 'recollector.mjs');
const ENV = {...process.env, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null'};
function project(texts, files) {
  const root = mkdtempSync(join(tmpdir(), 'texts-')), run = (...args) => { const r = spawnSync(process.execPath, [RECOLLECTOR, '--root', root, ...args], {encoding: 'utf8', env: ENV}); return r.stdout + r.stderr; };
  const write = (file, value) => writeFileSync(join(root, file), JSON.stringify(value));
  spawnSync('git', ['init', '-q', root], {env: ENV});
  run('init');
  for (const [file, value] of Object.entries(files)) write(file, value);
  write('records/config.json', {timezone: 'UTC', plugins: ['texts'], texts});
  return {run, write};
}
const KEYED = {main: 'en.json', languages: {ko: 'ko.json'}, shorter: true};

test('a changed main text is named until its translation changes too', () => {
  const {run, write} = project(KEYED, {'en.json': {file: {save: 'Save', open: 'Open a file'}}, 'ko.json': {file: {save: '저장', open: '파일 열기'}}});
  assert.match(run('texts'), /^ko: 2 texts, all level with the main version$/m);
  write('en.json', {file: {save: 'Save a copy', open: 'Open a file'}});
  assert.match(run('texts'), /1 changed since they were translated\n  - file › save: "Save" is now "Save a copy", still says "저장"/);
  assert.match(run('board'), /^WORDS ko: 0 missing, 1 changed/m);
  assert.match(run('texts', 'sheet', 'ko'), /\| file › save \| Save a copy \| Save \| 저장 \| \|/);
  write('ko.json', {file: {save: '사본 저장', open: '파일 열기'}});
  assert.match(run('texts'), /all level/);
  assert.doesNotMatch(run('board'), /WORDS/);
});

test('missing, left over, other placeholders and longer ones', () => {
  const {run} = project(KEYED, {'en.json': {a: 'Off', b: '{n} files', c: 'Undo'}, 'ko.json': {a: '사용 안 함', b: '파일', d: '옛말'}}), out = run('texts');
  assert.match(out, /1 missing\n  - c: "Undo"/);
  assert.match(out, /1 no longer in the main version\n  - d: "옛말"/);
  assert.match(out, /1 with other placeholders\n  - b: "\{n\} files" \/ "파일"/);
  assert.match(out, /1 longer than the main text\n  - a: "Off" \(3\) \/ "사용 안 함" \(6\)/);
});

test('the text itself can be the key, and a rewritten one keeps its old translation beside it', () => {
  const {run} = project({list: 'used.json', languages: {ja: 'ja.json'}}, {'used.json': ['Save the file', 'Open', 'Share'],
    'ja.json': {'Save this file': '保存', Open: {'': '開く', 'menu.js': 'ひらく'}, Close: '閉じる'}}), out = run('texts');
  assert.match(out, /1 missing\n  - "Share"/);
  assert.match(out, /1 changed .*\n  - "Save this file" is now "Save the file", still says "保存"/);
  assert.match(out, /1 no longer in the main version\n  - Close: "閉じる"/);
});

test('every text beside its translations, and a missing file is named', () => {
  const {run} = project({main: 'en.json', languages: {ko: 'ko.json', ja: 'ja.json'}}, {'en.json': {a: 'Save | copy'}, 'ko.json': {a: '저장'}, 'ja.json': {}});
  assert.equal(run('texts', 'read'), '| Text | ko | ja |\n| --- | --- | --- |\n| Save \\| copy (11) | 저장 (2) |  |\n');
  assert.match(project({main: 'no.json', languages: {}}, {}).run('texts'), /texts: no such file: no\.json/);
});
