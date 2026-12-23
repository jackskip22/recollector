import {test} from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync, spawn, spawnSync} from 'node:child_process';
import {existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname, join, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const TOOL = resolve(HERE, 'recollector.mjs');
const ENV = {...process.env, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null', GIT_TERMINAL_PROMPT: '0'};
for (const k of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'RECOLLECTOR_LANE', 'RECOLLECTOR_NO_CAPTURE', 'CLAUDE_CODE_REMOTE_SESSION_ID']) delete ENV[k];

function project(t) {
  const root = mkdtempSync(join(tmpdir(), 'recollector-words-'));
  t.after(() => rmSync(root, {recursive: true, force: true}));
  execFileSync('git', ['init', '-q', '-b', 'main'], {cwd: root, env: ENV});
  mkdirSync(join(root, 'records', 'words'), {recursive: true});
  writeFileSync(join(root, 'records', 'config.json'), JSON.stringify({
    timezone: 'UTC', tzLabel: 'UTC', areas: ['general'], mainBranches: ['main'],
    lanes: {core: {name: 'Core', holder: 'the lead (session_01OLDLEAD)'}},
  }));
  return root;
}
const NAMED = {CLAUDE_CODE_REMOTE_SESSION_ID: 'cse_01OLDLEAD'};
const at = () => new Date(Date.now() - 5000).toISOString();
let n = 0;
const typed = (text, extra = {origin: {kind: 'human'}}) => ({type: 'user', uuid: `u-${++n}`, timestamp: at(), message: {role: 'user', content: text}, ...extra});
const transcript = (root, rows, name = 't') => {
  const file = join(root, `${name}.jsonl`);
  writeFileSync(file, rows.map(r => JSON.stringify(r)).join('\n') + '\n');
  return file;
};
const run = (root, args, {input = '', env = {}, timeout = 30000} = {}) =>
  spawnSync(process.execPath, [TOOL, '--root', root, ...args], {cwd: root, env: {...ENV, ...NAMED, ...env}, input, encoding: 'utf8', timeout});
const hook = (root, sub, path, opts) => run(root, ['hook', sub], {input: JSON.stringify({tool_name: 'Bash', tool_input: {command: 'echo ok'}, transcript_path: path}), ...opts});
const saved = root => {
  const dir = join(root, 'records', 'words');
  return execFileSync('cat', [...execFileSync('ls', [dir], {encoding: 'utf8'}).split('\n').filter(f => f.endsWith('.md')).map(f => join(dir, f)), '/dev/null'], {encoding: 'utf8'})
    .split('\n').filter(l => l.startsWith('> ')).map(l => l.slice(2));
};

test('a session nobody named saves what the person typed', t => {
  const root = project(t);
  hook(root, 'tool', transcript(root, [typed('Make the button blue')]), {env: {CLAUDE_CODE_REMOTE_SESSION_ID: 'cse_01NEWNAME'}});
  assert.deepEqual(saved(root), ['Make the button blue']);
});

test('an agent\'s brief, another session\'s message, a task notification and a scheduled prompt are not the person\'s', t => {
  const root = project(t);
  hook(root, 'tool', transcript(root, [
    typed('You are a job under the lead: read your brief', {origin: {kind: 'task-notification'}, promptSource: 'system'}),
    typed('A report from another session', {origin: {kind: 'peer'}}),
    typed('Hourly check-in: look at the board', {origin: {kind: 'task-notification'}, promptSource: 'system', turnOrigin: 'scheduled'}),
    typed('A row that says nothing about who sent it', {}),
    typed('What the person typed'),
  ]));
  assert.deepEqual(saved(root), ['What the person typed']);
});

test('typed in a terminal, sent mid-turn, or with a file or picture attached: all saved, once', t => {
  const root = project(t);
  const file = transcript(root, [
    typed('Typed in the terminal', {promptSource: 'typed', turnOrigin: 'human'}),
    {type: 'attachment', uuid: 'a-1', timestamp: at(), attachment: {type: 'queued_command', commandMode: 'prompt', source_uuid: 's-1', origin: {kind: 'human'}, humanTurn: true, prompt: 'Sent while you were working'}},
    {type: 'attachment', uuid: 'a-2', timestamp: at(), attachment: {type: 'queued_command', commandMode: 'prompt', source_uuid: 's-2', humanTurn: true, prompt: 'Queued in the terminal'}},
    typed([{type: 'text', text: 'Here is the file'}, {type: 'text', text: '[attached: a.zip]'}]),
    typed([{type: 'image', source: {type: 'base64', data: 'AAAA'}}]),
    typed('yes'), typed('yes'), typed(','), typed(' ?! '),
  ]);
  hook(root, 'tool', file);
  hook(root, 'save', file);
  hook(root, 'pre', file);
  assert.deepEqual(saved(root), ['Typed in the terminal', 'Sent while you were working', 'Queued in the terminal', 'Here is the file', '[attached: a.zip]', '(sent a picture or file with no words)', 'yes', 'yes']);
});

test('saves at the same moment all land, each once', async t => {
  const root = project(t);
  const files = [1, 2, 3, 4, 5, 6].map(i => transcript(root, [typed('A message every session saw', {origin: {kind: 'human'}, uuid: 'shared'}), typed(`Only session ${i} saw this`)], `s${i}`));
  await Promise.all(files.map(path => new Promise(done => {
    const c = spawn(process.execPath, [TOOL, '--root', root, 'hook', 'tool'], {cwd: root, env: {...ENV, ...NAMED}, stdio: ['pipe', 'ignore', 'ignore']});
    c.on('close', done);
    c.stdin.end(JSON.stringify({transcript_path: path, tool_name: 'Bash', tool_input: {command: 'ls'}}));
  })));
  assert.deepEqual(saved(root).sort(), ['A message every session saw', ...[1, 2, 3, 4, 5, 6].map(i => `Only session ${i} saw this`)].sort());
});

test('a save does not wait for a command that is talking to a dead server', async t => {
  const root = project(t);
  const git = (...a) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...a], {cwd: root, env: ENV, encoding: 'utf8'}).trim();
  git('commit', '-q', '--allow-empty', '-m', 'start');
  git('remote', 'add', 'origin', 'ssh://nowhere.invalid/x.git');
  const marker = join(root, 'asked');
  writeFileSync(join(root, 'records', 'shipped.tsv'), `2026-01-01 00:00 UTC\tan old one\t${git('rev-parse', 'HEAD')}\tother\t\n`);
  const c = spawn(process.execPath, [TOOL, '--root', root, 'ship', 'the site', '--commit', git('rev-parse', 'HEAD'), '--home', 'other'],
    {cwd: root, env: {...ENV, GIT_SSH_COMMAND: `touch ${marker}; sleep 20 #`}, stdio: 'ignore', detached: true});
  t.after(() => { try { process.kill(-c.pid, 'SIGKILL'); } catch {} });
  for (let i = 0; i < 200 && !existsSync(marker); i++) await new Promise(r => setTimeout(r, 50));
  assert.ok(existsSync(marker), 'shipped is waiting on the server');
  const res = hook(root, 'tool', transcript(root, [typed('Saved while the network hangs')]), {timeout: 8000});
  assert.equal(res.status, 0, res.stderr);
  assert.deepEqual(saved(root), ['Saved while the network hangs']);
  const word = run(root, ['save', 'By hand while the network hangs'], {timeout: 8000});
  assert.equal(word.status, 0, word.stderr);
});

test('a sign-in code, a key and a token are refused', t => {
  const root = project(t);
  const fake = ['4/0AInventedCodeForThisTest0123456789abcdef', `sk-${'ant-'}invented0123456789abcdefghij`, `ghp_${'a1B2'.repeat(9)}`];
  const file = transcript(root, fake.map(c => typed(`here it is ${c}`)));
  const res = hook(root, 'save', file);
  assert.deepEqual(saved(root), []);
  assert.equal(res.stdout, '', 'refused is not counted as missing');
});

test('start and stop say how many are missing and the command puts them back, and say nothing when none is', t => {
  const root = project(t);
  const file = transcript(root, [typed('This one was never saved'), typed('Nor this one')]);
  const state = join(tmpdir(), `recollector-transcript-${execFileSync('sh', ['-c', `printf %s "$(realpath ${file})" | sha256sum | cut -c1-24`], {encoding: 'utf8'}).trim()}.json`);
  writeFileSync(state, JSON.stringify({offset: statSync(file).size}));
  t.after(() => rmSync(state, {force: true}));
  const stop = JSON.parse(hook(root, 'save', file).stdout);
  assert.match(stop.systemMessage, /^WORDS NOT SAVED: 2 /);
  const start = run(root, ['hook', 'start'], {input: JSON.stringify({source: 'compact', transcript_path: file})}).stdout;
  assert.match(start, /WORDS NOT SAVED: 2 .*save --from/);
  assert.match(run(root, ['save', '--from', file]).stdout, /captured 2 words/);
  assert.equal(hook(root, 'save', file).stdout, '');
  assert.doesNotMatch(run(root, ['hook', 'start'], {input: JSON.stringify({source: 'startup', transcript_path: file})}).stdout, /NOT SAVED: \d+ of the person/);
});

test('replay-words counts the typed, the saved and the missing, and shows no more than six words', t => {
  const root = project(t);
  const first = typed('This one is saved');
  hook(root, 'tool', transcript(root, [first]));
  const file = transcript(root, [first, typed('one two three four five six seven eight'), typed('brief', {promptSource: 'sdk'})], 'r');
  const res = spawnSync(process.execPath, [join(HERE, 'replay-words.mjs'), file, join(root, 'records', 'words')], {env: ENV, encoding: 'utf8'});
  assert.match(res.stdout, /^typed by a person: 3, saved: 1, refused for holding a secret: 0, missing: 2$/m);
  assert.match(res.stdout, / {2}one two three four five six$/m);
  assert.doesNotMatch(res.stdout, /seven/);
  assert.equal(res.status, 1);
});

test('a record made before ids, at the time of sending or later, stands for one message and no more', t => {
  const root = project(t);
  run(root, ['save', 'go ahead']);
  hook(root, 'tool', transcript(root, [typed('go ahead'), typed('go ahead')]));
  assert.deepEqual(saved(root), ['go ahead', 'go ahead']);
});

test('a long message and one that arrives late are saved whole', async t => {
  const root = project(t), long = `Long ${'word '.repeat(30000)}end`;
  const typing = (args, ...parts) => new Promise(done => {
    const c = spawn(process.execPath, [TOOL, '--root', root, ...args], {cwd: root, env: {...ENV, ...NAMED}, stdio: ['pipe', 'pipe', 'pipe']});
    let err = '';
    c.stderr.on('data', d => { err += d; });
    c.on('close', status => done({status, err}));
    parts.forEach((part, i) => setTimeout(() => (i === parts.length - 1 ? c.stdin.end(part) : c.stdin.write(part)), i * 700));
  });
  for (const [args, ...parts] of [[['save', '-'], long], [['save', '-'], 'It came ', 'late'], [['hook', 'prompt'], '{"session_id":"slow","prompt":"The hook ', 'was late"}']]) {
    const {status, err} = await typing(args, ...parts);
    assert.equal(status, 0, err);
  }
  const all = saved(root);
  assert.ok(all.some(words => words.replace(/\s+/g, ' ').endsWith('word end') && words.length > 140000), 'the long one');
  for (const words of ['It came late', 'The hook was late']) assert.ok(all.includes(words), words);
});

test('a pipe that stays open with nobody writing does not hold a command up for good', async t => {
  const root = project(t);
  const held = args => new Promise(done => {
    const began = Date.now(), c = spawn(process.execPath, [TOOL, '--root', root, ...args], {cwd: root, env: {...ENV, ...NAMED}, stdio: ['pipe', 'ignore', 'pipe']});
    let err = '';
    c.stderr.on('data', d => { err += d; });
    c.on('close', () => done({err, ms: Date.now() - began}));
  });
  for (const {err, ms} of await Promise.all([held(['hook', 'prompt']), held(['save', '-']), held(['save'])])) {
    assert.match(err, /nothing was handed in for 10 seconds/);
    assert.ok(ms < 25000, `${ms} ms`);
  }
  assert.deepEqual(saved(root), []);
});
