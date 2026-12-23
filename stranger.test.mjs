import {before, after, test} from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync, spawnSync} from 'node:child_process';
import {existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname, join, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const RULE = 'Bash(npx recollector:*)';
const ENV = {...process.env, CLAUDE_CODE_REMOTE_SESSION_ID: '', RECOLLECTOR_LANE: '', RECOLLECTOR_NO_CAPTURE: ''};
let base, BIN, n = 0;

before(() => {
  base = mkdtempSync(join(tmpdir(), 'recollector-stranger-'));
  execFileSync('npm', ['pack', '--pack-destination', base], {cwd: HERE, stdio: 'ignore'});
  const tgz = join(base, readdirSync(base).find(f => f.endsWith('.tgz')));
  execFileSync('npm', ['install', '--offline', '--no-audit', '--no-fund', '--prefix', join(base, 'app'), tgz], {stdio: 'ignore'});
  BIN = join(base, 'app', 'node_modules', 'recollector', 'recollector.mjs');
});
after(() => rmSync(base, {recursive: true, force: true}));

function folder({git = true} = {}) {
  const root = join(base, `p${++n}`);
  mkdirSync(root);
  if (git) execFileSync('git', ['init', '-q'], {cwd: root});
  const run = (args, input = '') => spawnSync(process.execPath, [BIN, ...args], {cwd: root, env: ENV, encoding: 'utf8', input});
  const ok = (args, input) => { const r = run(args, input); assert.equal(r.status, 0, r.stderr + r.stdout); return r.stdout; };
  return {root, run, ok};
}
const read = (...p) => readFileSync(join(...p), 'utf8');
const words = root => readdirSync(join(root, 'records', 'words')).map(f => read(root, 'records', 'words', f)).join('');
const transcript = (root, rows, name = 't') => {
  const path = join(root, `${name}.jsonl`);
  writeFileSync(path, rows.map((r, i) => JSON.stringify({uuid: `u${i}`, timestamp: new Date().toISOString(), ...r})).join('\n') + '\n');
  return path;
};

test('a first reply with a question or an idea in it is not blocked: a new project has no such rule', () => {
  const {root, ok} = folder();
  ok(['init', '--claude-code']);
  const reply = 'One question before I start: should the site be public, or private for family only? Search is not built yet, worth doing later.';
  assert.match(ok(['check', reply]), /PASS/);
  const out = ok(['hook', 'stop'], JSON.stringify({transcript_path: transcript(root, [{type: 'assistant', message: {content: [{type: 'text', text: reply}]}}])}));
  assert.doesNotMatch(out, /RULE|"block"/);
  assert.doesNotMatch(read(root, '.claude', 'settings.json'), /billing-guard/);
});

test('with nobody there to answer, init writes no permission and prints the line', () => {
  const {root, ok} = folder();
  const out = ok(['init', '--claude-code']);
  assert.match(out, /Let Claude run recollector without asking\?/);
  assert.ok(out.includes(`"${RULE}" to permissions.allow in ${join(root, '.claude', 'settings.json')}`), out);
  assert.match(out, /Not added: there was nobody to answer/);
  assert.doesNotMatch(read(root, '.claude', 'settings.json'), /permissions/);
});

const tty = process.platform === 'linux' && !spawnSync('script', ['--version']).error;
for (const [answer, added] of [['yes', true], ['no', false], ['', false]]) {
  test(`asked on a terminal and answered "${answer}": the line is ${added ? '' : 'not '}added`, {skip: !tty}, () => {
    const {root} = folder();
    const res = spawnSync('script', ['-qec', `${process.execPath} ${BIN} init --claude-code`, '/dev/null'], {cwd: root, env: ENV, input: `${answer}\n`, encoding: 'utf8', timeout: 30000});
    assert.match(res.stdout, /yes or no \[no\]:/);
    assert.equal(JSON.parse(read(root, '.claude', 'settings.json')).permissions?.allow?.includes(RULE) || false, added, res.stdout);
  });
}

test('the guide runs the tool one way and does not ask the agent to save what the hooks save', () => {
  const {root, ok} = folder();
  ok(['init', '--claude-code']);
  const guide = read(root, 'AGENTS.md');
  assert.match(guide, /never run `save` on them there/);
  assert.doesNotMatch(guide, /`recollector /);
});

test('init says what to do next, the first session shows one line, and the handoff has nothing to fill in', () => {
  const {root, ok} = folder();
  const said = ok(['init', '--claude-code']).trim().split('\n');
  assert.equal(said.at(-1), 'Next: start Claude Code here. Your messages are saved in records/words.');
  const settings = JSON.parse(read(root, '.claude', 'settings.json'));
  assert.ok(JSON.stringify(settings.hooks.SessionStart).includes('recollector hook hello'));
  assert.deepEqual(JSON.parse(ok(['hook', 'hello'], '{}')), {systemMessage: 'Recollector is on: your messages are saved in records/words.'});
  assert.equal(ok(['hook', 'hello'], '{}'), '', 'only the first session says it');
  assert.doesNotMatch(read(root, 'HANDOFF.md'), /<[a-z]/);
});

test('a folder that is not a Git repository is named once, at init', () => {
  assert.match(folder({git: false}).ok(['init']), /not a Git repository\. Run git init/);
  assert.doesNotMatch(folder().ok(['init']), /not a Git repository/);
});

test('a plug-in that is off says the one command that turns it on, and that command does', () => {
  const {ok, run} = folder();
  ok(['init']);
  for (const [args, name] of [[['mail', 'list', 'me'], 'mail'], [['return', 'x'], 'deliver'], [['reconcile'], 'reconcile']]) {
    assert.match(run(args).stderr, new RegExp(`${name} is off\\. Turn it on: npx recollector init --with ${name}`));
  }
  ok(['init', '--with', 'mail,deliver,reconcile']);
  assert.match(ok(['reconcile']), /no main branch to compare with yet/);
  assert.match(ok(['mail', 'list', 'me']), /no mail/);
});

test('the prompt hook of a project with no lanes does not speak of lanes', () => {
  const {ok} = folder();
  ok(['init']);
  ok(['item', 'open', 'Print view']);
  const out = ok(['hook', 'prompt'], JSON.stringify({prompt: 'what is next'}));
  assert.match(out, /UNMOVED \(each leaves only when landed/);
  assert.doesNotMatch(out, /lane/i);
});

test('a scripted prompt is saved and tagged, a brief from an agent is not, and one holding a key is said', () => {
  const {root, ok} = folder();
  ok(['init']);
  const path = transcript(root, [
    {type: 'user', promptSource: 'sdk', turnOrigin: 'sdk', entrypoint: 'sdk-cli', message: {content: 'The site must work offline'}},
    {type: 'user', origin: {kind: 'task-notification'}, promptSource: 'system', message: {content: 'You are a job under the lead'}},
  ]);
  ok(['hook', 'save'], JSON.stringify({transcript_path: path}));
  assert.match(words(root), /tags: scripted[\s\S]*> The site must work offline/);
  assert.doesNotMatch(words(root), /job under the lead/);
  const out = ok(['hook', 'prompt'], JSON.stringify({prompt: `my key is ${'sk-' + 'ant-api03-ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789'}`, transcript_path: path}));
  assert.match(out, /WORDS NOT SAVED: this message holds a key or password/);
});

test('a hook or a command run after a cd saves to the project, not to the folder it is in', () => {
  const {root, ok} = folder();
  ok(['init']);
  mkdirSync(join(root, 'site', 'deep'), {recursive: true});
  const path = transcript(root, [{type: 'user', promptSource: 'typed', message: {content: 'Keep it simple'}}]);
  const out = spawnSync(process.execPath, [BIN, 'hook', 'stop'], {cwd: join(root, 'site', 'deep'), env: ENV, encoding: 'utf8', input: JSON.stringify({transcript_path: path})});
  assert.equal(out.status, 0, out.stderr);
  assert.match(words(root), /> Keep it simple/);
  assert.ok(!existsSync(join(root, 'site', 'deep', 'records')));
  const outside = mkdtempSync(join(base, 'away-'));
  const said = spawnSync(process.execPath, [BIN, 'hook', 'prompt'], {cwd: outside, env: {...ENV, CLAUDE_PROJECT_DIR: root}, encoding: 'utf8', input: JSON.stringify({prompt: 'Said from elsewhere'})});
  assert.equal(said.status, 0, said.stderr);
  assert.match(words(root), /> Said from elsewhere/);
});

function unsure(how) {
  const p = folder();
  p.ok(['init']);
  const quote = 'Put the whole site behind a password';
  if (how === 'scripted') p.ok(['hook', 'save'], JSON.stringify({transcript_path: transcript(p.root, [{type: 'user', promptSource: 'sdk', message: {content: quote}}])}));
  else p.ok(['hook', 'prompt'], JSON.stringify({prompt: quote}));
  const cite = /^## (w-\S+)$/m.exec(words(p.root))[1];
  const day = readdirSync(join(p.root, 'records', 'words')).find(f => f.endsWith('.md')).slice(0, -3);
  return {...p, quote, cite: `${day}#${cite}`};
}

for (const how of ['scripted', 'unmarked']) {
  const refusal = how === 'scripted' ? /is a scripted prompt, not the person's word/ : /is a message with no mark of who sent it, not the person's word/;
  test(`decide, item and check refuse the cite of ${how === 'scripted' ? 'a scripted prompt' : 'an unmarked message'}`, () => {
    const {ok, run, cite, root} = unsure(how);
    ok(['item', 'open', 'Password']);
    for (const args of [['decide', 'The site has a password', '--words', cite], ['item', 'open', 'Other', '--words', cite], ['item', 'update', 'password', '--words', cite]]) {
      const res = run(args);
      assert.notEqual(res.status, 0, args.join(' '));
      assert.match(res.stderr, refusal);
    }
    const checked = run(['check', `The person asked for a password (${cite}).`]);
    assert.equal(checked.status, 3, checked.stdout + checked.stderr);
    assert.match(checked.stdout, refusal);
    assert.doesNotMatch(ok(['board']), /behind a password/);
    assert.ok(!existsSync(join(root, 'records', 'decisions', 'the-site-has-a-password.md')));
  });

  test(`${how}: it counts once the person types the same words, or its cite`, () => {
    for (const say of [p => p.quote, p => `yes, I confirm ${p.cite}`]) {
      const p = unsure(how);
      p.ok(['hook', 'save'], JSON.stringify({transcript_path: transcript(p.root, [{uuid: 'typed-1', type: 'user', promptSource: 'typed', message: {content: say(p)}}], 'typed')}));
      p.ok(['decide', 'The site has a password', '--words', p.cite]);
    }
  });
}
