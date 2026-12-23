import {describe, it, beforeEach, afterEach} from 'node:test';
import assert from 'node:assert/strict';
import {execFile, execFileSync, spawnSync} from 'node:child_process';
import {existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname, join, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {promisify} from 'node:util';
import {parseFrontMatter, parseTimestamp, wordsBehind} from './recollector.mjs';

function ownRules(root, extra = {}) {
  const file = join(root, 'records', 'config.json');
  const {platforms, ...before} = JSON.parse(readFileSync(new URL('./own-rules.fixture.json', import.meta.url), 'utf8'));
  const had = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : {};
  mkdirSync(join(root, 'records'), {recursive: true});
  writeFileSync(file, JSON.stringify({...had, platforms, before: {...had.before, ...before}, ...extra}));
}

const RECOLLECTOR = resolve(dirname(fileURLToPath(import.meta.url)), 'recollector.mjs');
const STARTER_NAMES = ['check-the-jobs.md', 'file-a-return.md', 'send-a-packet.md', 'start-of-a-session.md'];
const TEST_ENV = {...process.env, GIT_ALLOW_PROTOCOL: 'file', GIT_TERMINAL_PROMPT: '0',
  GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: process.platform === 'win32' ? 'NUL' : '/dev/null'};
for (const key of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_AUTHOR_NAME', 'GIT_AUTHOR_EMAIL', 'GIT_COMMITTER_NAME', 'GIT_COMMITTER_EMAIL']) delete TEST_ENV[key];

function runCmd(root, args, expectFail = false, extraEnv = {}, input = '') {
  const result = spawnSync(process.execPath, [RECOLLECTOR, '--root', root, ...args], {
    cwd: root, timeout: 5000, encoding: 'utf8', env: {...TEST_ENV, ...extraEnv}, input,
  });
  if (result.error) throw result.error;
  assert.equal(result.status !== 0, expectFail, `${args.join(' ')}\n${result.stdout}${result.stderr}`);
  return result;
}

const runAsync = promisify(execFile);
const agent = (root, args) => runAsync(process.execPath, [RECOLLECTOR, '--root', root, ...args], {cwd: root, env: TEST_ENV, timeout: 10000});

const mailBody = text => text.replace(/^---\n[\s\S]*?\n---\n\n/, '');

function git(cwd, args, opts = {}) {
  return execFileSync('git', args, {cwd, env: TEST_ENV, timeout: 5000, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'], ...opts});
}

describe('recollector standalone CLI', () => {
  let root;

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'recollector-test-'));
  });

  afterEach(() => {
    rmSync(root, {recursive: true, force: true});
  });


  it('word prints the procedure its quote names, so the recorded way is in front of the agent', () => {
    runCmd(root, ['init']);
    runCmd(root, ['decide', '--procedure', '--title', 'Paid workers', '--when', 'neon, api key', '--body', '1. Run each worker on --model neon-high.\n2. Commit after every step.']);
    const hit = runCmd(root, ['save', 'start some neon workers on the new key']).stdout;
    assert.match(hit, /KNOWN/);
    assert.match(hit, /paid-workers/);
    assert.match(hit, /--model neon-high/);
    const miss = runCmd(root, ['save', 'the colors look great']).stdout;
    assert.doesNotMatch(miss, /KNOWN/);
  });

  it('a procedure is named in one line before a command it names runs, and before checks a draft that names one', () => {
    runCmd(root, ['init']);
    runCmd(root, ['decide', '--procedure', '--title', 'Calls on the API key', '--on', 'model-call.mjs, /api\\.anthropic\\.com/', '--body', '1. Give whole files and the import closure.']);
    const pre = runCmd(root, ['hook', 'pre'], false, {}, JSON.stringify({tool_name: 'Bash', tool_input: {command: 'node tools/model-call.mjs p.md --dry-run'}})).stdout;
    const ctx = JSON.parse(pre).hookSpecificOutput;
    assert.equal(ctx.hookEventName, 'PreToolUse');
    assert.equal(ctx.permissionDecision, undefined);
    assert.match(ctx.additionalContext, /^PROCEDURE FOR THIS[^\n]*Calls on the API key \(records\/procedures\/calls-on-the-api-key\.md\)$/);
    assert.doesNotMatch(ctx.additionalContext, /Give whole files/);
    assert.equal(runCmd(root, ['hook', 'pre'], false, {}, JSON.stringify({tool_name: 'Bash', tool_input: {command: 'node tools/model-call.mjs p.md'}})).stdout.trim(), '');
    assert.equal(runCmd(root, ['hook', 'pre'], false, {}, JSON.stringify({tool_name: 'Bash', tool_input: {command: 'ls'}})).stdout.trim(), '');
    const before = runCmd(root, ['check', '--kind', 'packet', 'Packet: POST to https://api.anthropic.com/v1/messages with three files.']).stdout;
    assert.match(before, /PROCEDURE calls-on-the-api-key[\s\S]*PASS/);
  });
  it('shipped shows NOT SAVED on now until the commit is on its home branch', () => {
    git(root, ['init', '-q', '-b', 'main']);
    git(root, ['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--allow-empty', '-m', 'base']);
    runCmd(root, ['init']);
    git(root, ['checkout', '-q', '-b', 'feature']);
    git(root, ['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--allow-empty', '-m', 'the uploaded build']);
    const sha = git(root, ['rev-parse', 'HEAD']).trim();
    git(root, ['update-ref', 'refs/remotes/origin/main', git(root, ['rev-parse', 'main']).trim()]);
    assert.match(runCmd(root, ['ship', 'App upload 1', '--commit', sha, '--home', 'main']).stdout, /NOT SAVED/);
    assert.match(runCmd(root, ['board', '--full']).stdout, /NOT SAVED \(1\)[\s\S]*App upload 1/);
    git(root, ['update-ref', 'refs/remotes/origin/main', sha]);
    assert.doesNotMatch(runCmd(root, ['board', '--full']).stdout, /NOT SAVED/);
  });





  it('logs only the commands the project names in its config journal, never a pattern built into the package', () => {
    git(root, ['init', '-q']);
    runCmd(root, ['init']);
    runCmd(root, ['board', 'web', '--name', 'The web app', '--match', 'web', '--mine']);
    const tool = cmd => runCmd(root, ['hook', 'tool'], false, {}, JSON.stringify({tool_name: 'Bash', tool_input: {command: cmd}}));
    const journal = () => existsSync(join(root, 'records', 'lanes', 'journal.tsv')) ? readFileSync(join(root, 'records', 'lanes', 'journal.tsv'), 'utf8') : '';
    tool('bash tools/deploy.sh staging');
    assert.equal(journal(), '');
    const cfgPath = join(root, 'records', 'config.json');
    const cfg = existsSync(cfgPath) ? JSON.parse(readFileSync(cfgPath, 'utf8')) : {};
    writeFileSync(cfgPath, JSON.stringify({...cfg, journal: [{match: String.raw`\S*deploy\.sh\s+(\w+)`, say: 'deploy to $1'}]}));
    tool('cd app && bash tools/deploy.sh staging');
    tool('echo "bash tools/deploy.sh prod"');
    assert.match(journal(), /deploy to staging/);
    assert.doesNotMatch(journal(), /prod/);
  });

  it('a stranger\'s fresh project prints no word of this project and no gendered owner', () => {
    git(root, ['init', '-q']);
    runCmd(root, ['init']);
    runCmd(root, ['board', 'web', '--name', 'The web app', '--match', 'web', '--mine']);
    const out = ['board --full', 'board web'].map(c => runCmd(root, c.split(' '), false).stdout).join('\n');
    assert.doesNotMatch(out, /\brapier|\bjxl\b|\bCarbon\b|\bAWST\b|\bapp\/next\b|\b(?:his|him|he)\b/i);
  });

  it('spec prints a product generated from its rules, rulings with their tests and the person\'s tagged words, at most 4 KB', () => {
    runCmd(root, ['init']);
    assert.match(runCmd(root, ['about', '--spec']).stdout, /No specs yet/);
    const cite = /recorded (\S+)/.exec(runCmd(root, ['save', 'the editor opens offline from one file']).stdout)[1];
    runCmd(root, ['decide', 'The editor opens offline from one file', '--words', cite, '--spec', 'Editor']);
    assert.match(runCmd(root, ['decide', 'Paste keeps tables', '--spec', 'editor'], true).stderr, /names the test that proves it/);
    runCmd(root, ['decide', 'Paste keeps tables', '--spec', 'editor', '--test', 'tests/paste.test.mjs']);
    runCmd(root, ['save', '--tags', 'editor', 'tables should paste as tables']);
    runCmd(root, ['save', '--tags', 'other', 'unrelated words']);
    const out = runCmd(root, ['about', '--spec', 'editor']).stdout;
    assert.match(out, /^SPEC editor/);
    assert.match(out, /- OWED The editor opens offline from one file \[the-editor-opens-offline-from-one-file, words [\d-]+ [\d:]+[^\]]*, no test checks it yet\]\n    "the editor opens offline from one file"/);
    assert.match(out, /- Paste keeps tables \[paste-keeps-tables, agent's rule, test: tests\/paste.test.mjs\]/);
    assert.match(out, /THE PERSON'S WORDS ON IT:\n- [^\n]*"tables should paste as tables"/);
    assert.doesNotMatch(out, /unrelated words/);
    assert.match(runCmd(root, ['about', '--spec']).stdout, /- editor: 2 rules and rulings, 1 OWED \(recollector about --owed editor\)/);
    runCmd(root, ['decide', '--name', 'paste-keeps-tables', '--spec', 'reader']);
    assert.match(readFileSync(join(root, 'records', 'decisions', 'paste-keeps-tables.md'), 'utf8'), /^spec: editor, reader$/m);
    assert.match(runCmd(root, ['about', '--spec', 'reader']).stdout, /Paste keeps tables/);
    assert.match(runCmd(root, ['about', '--spec', 'editor']).stdout, /Paste keeps tables/);
    assert.match(runCmd(root, ['about', '--spec', 'nothing'], true).stderr, /no spec for "nothing"/);
    const longQuote = 'every offline document must open cleanly from a single file with zero network calls and preserve every embedded image drawing table heading code block footnote and metadata entry across desktop mobile and browser environments without asking the user to install anything extra or upload their private notes anywhere else on the web';
    assert.ok(longQuote.length >= 300);
    const longCite = /recorded (\S+)/.exec(runCmd(root, ['save', longQuote]).stdout)[1];
    runCmd(root, ['decide', 'Long quote stays whole with its cite', '--name', 'long-quote-rule', '--words', longCite, '--spec', 'editor']);
    const longSpec = runCmd(root, ['about', '--spec', 'editor']).stdout;
    assert.ok(longSpec.includes(`(${longCite}`), `expected intact cite ${longCite} in spec:\n${longSpec}`);
    assert.match(runCmd(root, ['check', '--kind', 'packet', longSpec]).stdout, /PASS/);
    writeFileSync(join(root, 'records', 'procedures', 'product-shrink.md'),
      '---\nid: product-shrink\ntitle: What Shrink is\nwhen: shrink\nnames: Shrink App, shrink.site\nspec: shrink\n---\nGenerated: recollector about --spec shrink\n');
    runCmd(root, ['save', 'Something else first. the shrink app credits one library only']);
    runCmd(root, ['save', 'shrink.site has no price on it']);
    runCmd(root, ['save', '@"/uploads/x.zip" the Shrink App return is ready']);
    runCmd(root, ['save', 'shrinking pictures is another thing']);
    const named = runCmd(root, ['about', '--spec', 'shrink']).stdout;
    assert.match(named, /"\.\.\.the shrink app credits one library only"/);
    assert.match(named, /"shrink\.site has no price on it"/);
    assert.doesNotMatch(named, /return is ready|shrinking pictures|Something else first/);
    for (let i = 0; i < 30; i++) runCmd(root, ['save', '--tags', 'editor', `a long note about the editor number ${i} `.repeat(4)]);
    const capped = runCmd(root, ['about', '--spec', 'editor']).stdout;
    assert.ok(Buffer.byteLength(capped) < 4300, `spec is ${Buffer.byteLength(capped)} bytes`);
    assert.match(capped, /more lines: recollector about --spec editor --full/);
    assert.doesNotMatch(runCmd(root, ['about', '--spec', 'editor', '--full']).stdout, /more lines/);
    writeFileSync(join(root, 'records', 'procedures', 'product-editor.md'),
      '---\nid: product-editor\ntitle: What the editor is\nwhen: editor, paste tables\nspec: editor\n---\nGenerated: recollector about --spec editor\n');
    const briefed = runCmd(root, ['about', 'editor', 'paste', 'tables']).stdout;
    assert.match(briefed, /\[PROCEDURE\] product-editor[\s\S]*- Paste keeps tables \[paste-keeps-tables, agent's rule, test: tests\/paste.test.mjs\]/);
    assert.match(briefed, /\(all of it: recollector about --spec editor\)/);
  });

  it('decide --into puts the rule into its procedure as a step with the words behind it, beside its own record', () => {
    git(root, ['init', '-q']);
    runCmd(root, ['init']);
    const cite = /recorded (\S+)/.exec(runCmd(root, ['save', 'never deploy on a Friday']).stdout)[1];
    runCmd(root, ['decide', '--procedure', '--title', 'Deploy', '--when', 'deploy', '--body', '1. Build it.\n2. Ship it.']);
    const out = runCmd(root, ['decide', 'Never deploy on a Friday', '--words', cite, '--into', 'deploy']).stdout;
    assert.match(out, /decided never-deploy-on-a-friday/);
    assert.match(out, /step 3 of procedure deploy holds it/);
    assert.match(out, /archived decision never-deploy-on-a-friday \(carried whole by procedure deploy step 3\)/);
    const proc = readFileSync(join(root, 'records', 'procedures', 'deploy.md'), 'utf8');
    assert.match(proc, new RegExp(`^3\\. Never deploy on a Friday\\. \\(${cite}\\)$`, 'm'));
    assert.match(proc, new RegExp(`^words: ${cite}$`, 'm'));
    assert.ok(!existsSync(join(root, 'records', 'decisions', 'never-deploy-on-a-friday.md')), 'carried-whole non-pinned decision is auto-archived');
    assert.match(readFileSync(join(root, 'records', 'archive', 'decisions', 'never-deploy-on-a-friday.md'), 'utf8'), /never deploy on a Friday/);
    const cite2 = /recorded (\S+)/.exec(runCmd(root, ['save', 'never deploy on a weekend']).stdout)[1];
    assert.match(runCmd(root, ['decide', 'Deploy only on a weekday', '--words', cite2]).stdout, /HOW A JOB IS DONE\? [^\n]*--into deploy/);
  });
  it('item done --proof checks the proof: a commit on its branch, a log that passed, and refuses one that does not hold', () => {
    git(root, ['init', '-q', '-b', 'main']);
    runCmd(root, ['init']);
    git(root, ['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--allow-empty', '-m', 'one']);
    const sha = git(root, ['rev-parse', 'HEAD']).trim();
    const bare = mkdtempSync(join(tmpdir(), 'rc-origin-'));
    git(bare, ['init', '-q', '--bare']);
    git(root, ['remote', 'add', 'origin', bare]);
    git(root, ['push', '-q', 'origin', 'HEAD:refs/heads/main']);
    git(root, ['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--allow-empty', '-m', 'two']);
    const later = git(root, ['rev-parse', 'HEAD']).trim();
    runCmd(root, ['item', 'open', '--title', 'Ship the fix']);
    runCmd(root, ['item', 'open', '--title', 'Run the suite']);
    assert.match(runCmd(root, ['item', 'done', 'ship-the-fix', '--proof', `commit:${later.slice(0, 12)}@main`], true).stderr, /is not on main: it is not done until it is there/);
    assert.match(runCmd(root, ['item', 'done', 'ship-the-fix', '--outcome', 'on main', '--proof', `commit:${sha.slice(0, 12)}@main`]).stdout, /closed work item ship-the-fix/);
    writeFileSync(join(root, 'red.log'), 'ok 1\nnot ok 2 - broken\n# fail 1\n');
    writeFileSync(join(root, 'green.log'), 'ok 1\n# pass 1\n# fail 0\n');
    assert.match(runCmd(root, ['item', 'done', 'run-the-suite', '--proof', `run:${join(root, 'red.log')}`], true).stderr, /the log says "not ok/);
    assert.match(runCmd(root, ['item', 'done', 'run-the-suite', '--proof', `run:${join(root, 'green.log')}`], true).stderr, /needs --outcome/, 'done with no outcome is refused: the LANDED log keeps it');
    runCmd(root, ['item', 'done', 'run-the-suite', '--outcome', 'suite green', '--proof', `run:${join(root, 'green.log')}`]);
    const landed = readFileSync(join(root, 'records', 'lanes', 'landed.tsv'), 'utf8');
    assert.match(landed, new RegExp(`Ship the fix\\ton main\\tcommit:${sha.slice(0, 12)}@main`));
    runCmd(root, ['item', 'open', '--title', 'Said done']);
    runCmd(root, ['item', 'done', 'said-done', '--outcome', 'trust me']);
  });

  it('reads a plain no, a restated meaning and a never-again ask as corrections, and not a plain status ask', async () => {
    const {isCorrection} = await import('./recollector.mjs');
    for (const t of ['no but you have to think of how this can be universal', 'I mean this for the whole system, now and always',
      'we need a new procedure to avoid this happening ever', 'I said one tool per job']) assert.equal(isCorrection(t), true, t);
    for (const t of ['how are we going on our goals?', 'no rush, finish the tests first', 'cool, collaborate with the other lead']) assert.equal(isCorrection(t), false, t);
  });


  it('item merge moves one item into the deliverable it belongs to, with its next and log, and logs nothing as landed', () => {
    git(root, ['init', '-q']);
    runCmd(root, ['init']);
    runCmd(root, ['item', 'open', '--title', 'Ship the meter', '--next', 'land it']);
    runCmd(root, ['item', 'open', '--title', 'The meter job queue', '--next', 'speed fix in three hours']);
    assert.match(runCmd(root, ['item', 'merge', 'the-meter-job-queue', '--into', 'ship-the-meter']).stdout, /merged work item the-meter-job-queue into ship-the-meter/);
    const page = readFileSync(join(root, 'records', 'work', 'ship-the-meter.md'), 'utf8');
    assert.match(page, /merged in the-meter-job-queue: The meter job queue\. Its next: speed fix in three hours/);
    assert.equal(existsSync(join(root, 'records', 'work', 'the-meter-job-queue.md')), false);
    assert.equal(existsSync(join(root, 'records', 'lanes', 'landed.tsv')), false);
  });


  it('an item is found by the start of its id that a view printed', () => {
    runCmd(root, ['init']);
    runCmd(root, ['item', 'open', 'A long title that the board cuts short when it prints the id']);
    const id = readdirSync(join(root, 'records', 'work')).find(f => f.endsWith('.md')).replace(/\.md$/, '');
    assert.match(runCmd(root, ['item', 'update', id.slice(0, 20), '--next', 'the next step']).stdout, /updated work item/);
    assert.match(readFileSync(join(root, 'records', 'work', `${id}.md`), 'utf8'), /next: the next step/);
  });

  it('a next line loses a typed time at its start, because the tool stamps every change', () => {
    runCmd(root, ['init']);
    runCmd(root, ['item', 'open', 'Timed work item for the stamp test', '--next', '12:4x: send it']);
    const id = readdirSync(join(root, 'records', 'work')).find(f => f.endsWith('.md')).replace(/\.md$/, '');
    assert.match(readFileSync(join(root, 'records', 'work', `${id}.md`), 'utf8'), /next: send it/);
  });

  it('a lane board shows the owner\'s goal words verbatim, its items, what landed and what the tool hook logged', () => {
    runCmd(root, ['init']);
    const said = runCmd(root, ['save', 'ship the encoder with efforts seven to nine at full quality, nothing pushed out']).stdout;
    const cite = /recorded (\S+)/.exec(said)[1];
    runCmd(root, ['board', 'enc', '--name', 'The encoder', '--match', 'encoder|effort', '--mine']);
    runCmd(root, ['board', 'other', '--name', 'Other lane']);
    runCmd(root, ['board', 'enc', '--goal', cite, '--excerpt', 'efforts seven to nine at full quality']);
    runCmd(root, ['board', 'enc', '--goal', cite, '--excerpt', 'words they never said'], true);
    runCmd(root, ['item', 'open', '--title', 'Gate the effort 8 fold', '--lane', 'enc', '--holder', 'W2', '--next', 'bank it']);
    runCmd(root, ['item', 'open', '--title', 'Audit against the reference', '--lane', 'enc', '--status', 'queued', '--order', '1']);
    runCmd(root, ['item', 'open', '--title', 'Another lane entirely', '--lane', 'other']);
    const cfgPath = join(root, 'records', 'config.json');
    writeFileSync(cfgPath, JSON.stringify({...JSON.parse(readFileSync(cfgPath, 'utf8')), journal: [{match: String.raw`\S*mail-send[\w-]*\.sh\s+"([^"]+)"\s+mail/([\w-]+)/`, say: 'mail to $2: $1'}]}));
    runCmd(root, ['hook', 'tool'], false, {}, JSON.stringify({tool_input: {command: './mail-send.sh "wave 2 tip" mail/ig5/x.md=/dev/null'}}));
    let board = runCmd(root, ['board']).stdout;
    assert.match(board, /THE OWNER'S GOAL WORDS/);
    assert.match(board, /"\.\.\.efforts seven to nine at full quality\.\.\."/);
    assert.match(board, /IN FLIGHT \(1\):\n- Gate the effort 8 fold \| W2 \| next: bank it/);
    assert.match(board, /NEXT, in order \(1\):\n- Audit against the reference/);
    assert.match(board, /ACTIVITY[^\n]*\n- [^\n]*mail to ig5: wave 2 tip/);
    assert.doesNotMatch(board, /Another lane entirely/);
    runCmd(root, ['item', 'done', 'gate-the-effort-8-fold', '--outcome', 'landed and banked']);
    board = runCmd(root, ['board', 'enc']).stdout;
    assert.match(board, /LANDED \(48h, 1\):\n- [^\n]*Gate the effort 8 fold: landed and banked/);
    const start = runCmd(root, ['hook', 'start'], false, {}, JSON.stringify({source: 'compact'})).stdout;
    assert.match(start, /BOARD: The encoder/);
    assert.doesNotMatch(start, /START PROCEDURE/);
    const prompt = runCmd(root, ['hook', 'prompt'], false, {}, JSON.stringify({prompt: 'how is the encoder going?'})).stdout;
    assert.match(prompt, /BOARD: The encoder/);
  });

  it('a word the owner sent another lead stays off this lane\'s board, and their word to this lead shows on it', () => {
    runCmd(root, ['init']);
    runCmd(root, ['board', 'enc', '--name', 'The encoder', '--match', 'encoder', '--mine']);
    const typed = join(root, 'typed.jsonl');
    writeFileSync(typed, JSON.stringify({type: 'user', uuid: 'typed-1', timestamp: new Date().toISOString(), promptSource: 'typed', message: {content: 'the encoder must keep effort nine'}}) + '\n');
    runCmd(root, ['hook', 'save'], false, {}, JSON.stringify({transcript_path: typed}));
    runCmd(root, ['save', '--lane', 'web', 'check the encoder reports in the database']);
    const words = readFileSync(join(root, 'records', 'words', readdirSync(join(root, 'records', 'words')).find(f => f.endsWith('.md'))), 'utf8');
    assert.match(words, /lane: enc\n[\s\S]*the encoder must keep effort nine/);
    const board = runCmd(root, ['board']).stdout;
    assert.match(board, /NEWEST WORDS ON THIS LANE[\s\S]*the encoder must keep effort nine/);
    assert.doesNotMatch(board, /check the encoder reports/);
  });

  it('item answers with the person words on that item', () => {
    runCmd(root, ['init']);
    runCmd(root, ['save', 'the importer must never drop a file, ship it tonight']);
    const out = runCmd(root, ['item', 'open', 'Speed up the importer']).stdout;
    assert.match(out, /SAID/);
    assert.match(out, /never drop a file/);
  });

  it('word looks up every name the records already use, with no keyword list', () => {
    runCmd(root, ['init']);
    writeFileSync(join(root, 'HANDOFF.md'), '# Handoff\n\n- Workers run on Quartz through the Quartz CLI, model quartz-high. Quartz commits after each step.\n');
    runCmd(root, ['item', 'open', 'Speed up the importer', '--holder', 'Quartz']);
    const out = runCmd(root, ['save', 'start two quartz workers on the new key']).stdout;
    assert.match(out, /KNOWN/);
    assert.match(out, /- quartz:/);
    assert.match(out, /model quartz-high/);
    assert.match(out, /speed-up-the-importer/);
  });

  it('starter procedures are optional, valid records and available to brief', () => {
    runCmd(root, ['init']);
    const dir = join(root, 'records', 'procedures');
    assert.deepEqual(readdirSync(dir), [], 'plain init installs no starter procedures');

    runCmd(root, ['init', '--starter']);
    assert.deepEqual(readdirSync(dir).sort(), STARTER_NAMES);
    for (const name of STARTER_NAMES) {
      const {meta, body, error} = parseFrontMatter(readFileSync(join(dir, name), 'utf8'));
      assert.equal(error, null, name);
      assert.equal(meta.id, name.replace(/\.md$/, ''), name);
      assert.ok(meta.title && meta.when, `${name} has a title and search terms`);
      const steps = [...body.matchAll(/^(\d+)\. /gm)].map(match => Number(match[1]));
      assert.ok(steps.length > 0, `${name} has usable steps`);
      assert.deepEqual(steps, steps.map((_, i) => i + 1), `${name} has consecutive steps`);
    }
    assert.match(runCmd(root, ['about', 'send a packet']).stdout, /\[PROCEDURE\] send-a-packet/);
    assert.match(runCmd(root, ['about', 'file a return']).stdout, /\[PROCEDURE\] file-a-return/);
    assert.doesNotMatch(runCmd(root, ['check']).stdout, /WARN:/);
    assert.ok(!existsSync(join(root, 'records', 'config.json')));
    assert.ok(!existsSync(join(root, '.github')));
    const settingsRaw = existsSync(join(root, '.claude', 'settings.json')) ? readFileSync(join(root, '.claude', 'settings.json'), 'utf8') : '';
    assert.doesNotMatch(settingsRaw, /recollector hook (?:start|prompt|send|stop)/);
  });

  it('starter init keeps existing and edited procedures while restoring missing starters', () => {
    runCmd(root, ['init']);
    const dir = join(root, 'records', 'procedures');
    const existing = 'Local session instructions must survive byte for byte.\r\n';
    writeFileSync(join(dir, 'start-of-a-session.md'), existing);
    runCmd(root, ['init', '--starter']);
    assert.equal(readFileSync(join(dir, 'start-of-a-session.md'), 'utf8'), existing);

    const edited = readFileSync(join(dir, 'send-a-packet.md'), 'utf8') + '\nA team-specific addition.\n';
    writeFileSync(join(dir, 'send-a-packet.md'), edited);
    rmSync(join(dir, 'file-a-return.md'));
    const other = readFileSync(join(dir, 'check-the-jobs.md'), 'utf8');
    runCmd(root, ['init', '--starter']);
    assert.deepEqual(readdirSync(dir).sort(), STARTER_NAMES);
    assert.equal(readFileSync(join(dir, 'start-of-a-session.md'), 'utf8'), existing);
    assert.equal(readFileSync(join(dir, 'send-a-packet.md'), 'utf8'), edited);
    assert.equal(readFileSync(join(dir, 'check-the-jobs.md'), 'utf8'), other);
  });

  it('starter init reads templates beside the package from another working directory', () => {
    const project = join(root, 'project');
    const caller = join(root, 'caller');
    mkdirSync(project);
    mkdirSync(join(caller, 'starter'), {recursive: true});
    writeFileSync(join(caller, 'starter', 'start-of-a-session.md'), 'Do not copy this unrelated file.\n');
    const result = spawnSync(process.execPath, [RECOLLECTOR, '--root', project, 'init', '--starter'], {
      cwd: caller, env: TEST_ENV, timeout: 5000, encoding: 'utf8',
    });
    assert.equal(result.status, 0, result.stdout + result.stderr);
    assert.deepEqual(readdirSync(join(project, 'records', 'procedures')).sort(), STARTER_NAMES);
    for (const name of STARTER_NAMES) {
      assert.equal(readFileSync(join(project, 'records', 'procedures', name), 'utf8'),
        readFileSync(join(dirname(RECOLLECTOR), 'starter', name), 'utf8'));
    }
    assert.ok(!existsSync(join(caller, 'records')));
  });

  it('starter init respects a configured records directory', () => {
    mkdirSync(join(root, 'records'));
    writeFileSync(join(root, 'records', 'config.json'), JSON.stringify({recordsDir: 'notes/records'}));
    runCmd(root, ['init', '--starter']);
    assert.deepEqual(readdirSync(join(root, 'notes', 'records', 'procedures')).sort(), STARTER_NAMES);
    assert.ok(!existsSync(join(root, 'records', 'procedures')));
  });

  it('starter is a boolean flag, composes with other add-ons and appears in init help', () => {
    for (const args of [['help', 'init'], ['init', '--help']]) {
      assert.match(runCmd(root, args).stdout, /init [^\n]*\[--starter\]/);
    }
    runCmd(root, ['--starter', 'init', '--config', '--mail', '--claude-code']);
    assert.deepEqual(readdirSync(join(root, 'records', 'procedures')).sort(), STARTER_NAMES);
    assert.equal(JSON.parse(readFileSync(join(root, 'records', 'config.json'), 'utf8')).mail.enabled, true);
    assert.ok(existsSync(join(root, '.github', 'workflows', 'recollector-mail-guard.yml')));
    assert.ok(existsSync(join(root, '.claude', 'settings.json')));
  });

  it('initializes a handoff and agent guide, with config and mail only on request', () => {
    writeFileSync(join(root, 'AGENTS.md'), '# Workspace rules\n\nKeep notes clear.\n');

    runCmd(root, ['init']);
    assert.ok(!existsSync(join(root, 'records', 'config.json')));
    assert.ok(!existsSync(join(root, '.github', 'workflows', 'recollector-mail-guard.yml')));
    runCmd(root, ['init', '--config']);
    const cfg = JSON.parse(readFileSync(join(root, 'records', 'config.json'), 'utf8'));
    assert.ok(typeof cfg.timezone === 'string' && cfg.timezone.length > 0);
    assert.equal(cfg.mail, undefined);
    for (const dir of ['words', 'work', 'procedures']) assert.ok(existsSync(join(root, 'records', dir)));
    assert.ok(!existsSync(join(root, 'records', 'intent')), 'init does not create retired intent records');
    assert.ok(existsSync(join(root, 'records', 'procedures')));

    const handoff1 = readFileSync(join(root, 'HANDOFF.md'), 'utf8');
    assert.match(handoff1, /## Who is who/);
    assert.match(handoff1, /## Where things are/);
    assert.match(handoff1, /## Three things that matter now/);
    assert.match(handoff1, /## How to start/);
    assert.match(handoff1, /after every compaction/i);

    const agents1 = readFileSync(join(root, 'AGENTS.md'), 'utf8');
    assert.ok(agents1.startsWith('# Workspace rules\n\nKeep notes clear.\n'));
    assert.match(agents1, /after any reset of your context, run `npx recollector board` and read it whole/i);
    assert.equal(readFileSync(join(root, 'CLAUDE.md'), 'utf8'), '@AGENTS.md\n', 'init writes a CLAUDE.md that imports AGENTS.md');
    assert.match(agents1, /recollector about <the task>/);
    assert.match(agents1, /recollector about <your question>/);
    for (const cmd of ['`save`', '`save --note`', '`item open ', '`decide --procedure`', '`ship ', '`check <draft>`']) assert.ok(agents1.includes(cmd), `agent guide names ${cmd}`);
    assert.match(agents1, /Only the user's own recorded words count as their approval/);
    assert.match(agents1, /Before you stop, act on what `board` lists/);

    writeFileSync(join(root, 'HANDOFF.md'), handoff1 + '\nUnique token: xyzzy-handoff-only\n');

    runCmd(root, ['init']);
    assert.equal(readFileSync(join(root, 'AGENTS.md'), 'utf8'), agents1);
    assert.match(readFileSync(join(root, 'HANDOFF.md'), 'utf8'), /xyzzy-handoff-only/);
    assert.match(runCmd(root, ['about', 'xyzzy-handoff-only']).stdout, /0 live matches/);

    runCmd(root, ['init', '--mail']);
    const cfgMail = JSON.parse(readFileSync(join(root, 'records', 'config.json'), 'utf8'));
    assert.equal(cfgMail.mail.enabled, true);
    const wfPath = join(root, '.github', 'workflows', 'recollector-mail-guard.yml');
    assert.ok(existsSync(wfPath));
    assert.match(readFileSync(wfPath, 'utf8'), /mail check --write-alerts/);
    const agentsMail = readFileSync(join(root, 'AGENTS.md'), 'utf8');
    assert.ok(agentsMail.startsWith('# Workspace rules\n\nKeep notes clear.\n'));
    assert.match(agentsMail, /recollector mail/);
    writeFileSync(join(root, 'records', 'config.json'), JSON.stringify({...cfgMail, mail: {enabled: false}}, null, 2));
    assert.match(runCmd(root, ['mail', 'list', 'lead'], true).stderr, /mail is off/);
  });

  it('records verbatim owner words using the clock and refuses invented times', () => {
    runCmd(root, ['init']);
    const res = runCmd(root, ['save', '--tags', 'pricing, billing', 'keep free tier unlimited']);
    const citeMatch = /recorded (\d{4}-\d{2}-\d{2}#w-\d{8}-[a-z0-9]+)/.exec(res.stdout);
    assert.ok(citeMatch, `expected citation in stdout: ${res.stdout}`);
    const date = citeMatch[1].split('#')[0];
    const wordsFile = readFileSync(join(root, 'records', 'words', `${date}.md`), 'utf8');
    assert.match(wordsFile, /^---\ndate: \d{4}-\d{2}-\d{2}\n---/);
    assert.match(wordsFile, /> keep free tier unlimited/);
    assert.match(wordsFile, /tags: pricing, billing/);

    const res2 = runCmd(root, ['save', 'charge for sync only']);
    const cite2 = /recorded (\S+)/.exec(res2.stdout)[1];
    assert.notEqual(cite2, citeMatch[1], 'each quote receives a distinct citation');
    assert.ok(cite2.startsWith(`${date}#w-`));
    const updated = readFileSync(join(root, 'records', 'words', `${date}.md`), 'utf8');
    assert.match(updated, /> keep free tier unlimited/);
    assert.match(updated, /> charge for sync only/);

    for (const bad of [['--time', '2026-11-28 12:00 UTC'], ['--date', '2026-01-01'], ['--updated', '2026-01-01']]) {
      assert.match(runCmd(root, ['save', ...bad, 'nope'], true).stderr, /Refused/);
    }
  });

  it('keeps abridged quotes and flag text verbatim and records identical quotes idempotently', () => {
    assert.match(runCmd(root, ['save', '--help']).stdout, /use \.\.\. where you cut/);
    const quoted = ['save', '--context', 'editorial guide', 'keep', '--verbose', 'out', '... end with --quiet'];
    const first = runCmd(root, quoted).stdout.match(/recorded (\S+)/)[1];
    const secondOut = runCmd(root, quoted).stdout;
    assert.match(secondOut, new RegExp(`already recorded ${first.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`));
    runCmd(root, ['save', '--', '--date is an example']);
    const [day] = first.split('#');
    const words = readFileSync(join(root, 'records', 'words', `${day}.md`), 'utf8');
    assert.equal(words.match(/> keep --verbose out \.\.\. end with --quiet/g).length, 1);
    assert.match(words, /> --date is an example/);
  });

  it('creates and supersedes quoted decisions and refuses invented timestamps', () => {
    mkdirSync(join(root, 'records'), {recursive: true});
    writeFileSync(join(root, 'records', 'config.json'), JSON.stringify({areas: ['general', 'policy'], timezone: 'UTC'}));
    const cite1 = runCmd(root, ['save', 'publish weekly on Fridays']).stdout.match(/recorded (\S+)/)[1];
    const cite2 = runCmd(root, ['save', 'publish twice weekly on Tuesdays and Fridays']).stdout.match(/recorded (\S+)/)[1];

    const invented = runCmd(root, ['decide', 'New rule', '--area', 'policy', '--words', '2026-01-01#w-20260101-99'], true);
    assert.match(invented.stderr, /no recorded words have the cite 2026-01-01#w-20260101-99/);
    assert.match(runCmd(root, ['decide', 'New rule', '--area', 'policy', '--words', cite1, '--supersedes', 'missing'], true).stderr, /--supersedes missing: names no decision/, 'a supersedes id that names no decision is refused, so the old one never stays live unseen');
    assert.match(runCmd(root, ['decide', 'Spec rule', '--area', 'policy', '--words', cite1, '--spec', 'the list has no border and the panel dims behind it'], true).stderr, /names no product spec/, 'a rule written into --spec is refused, never stored as product names');
    for (const flag of ['--time', '--date', '--updated']) {
      assert.match(runCmd(root, ['decide', 'Future', flag, '2099-01-01'], true).stderr, /Refused/);
    }
    runCmd(root, ['decide', 'Leave space between headings', '--area', 'Editorial Policy']);
    assert.match(readFileSync(join(root, 'records', 'decisions', 'leave-space-between-headings.md'), 'utf8'), /area: Editorial Policy/);

    runCmd(root, ['decide', 'Weekly Friday schedule', '--area', 'policy', '--name', 'cadence-v1', '--words', cite1, '--topics', 'schedule', '--pin']);
    const v1Path = join(root, 'records', 'decisions', 'cadence-v1.md');
    const v1 = parseFrontMatter(readFileSync(v1Path, 'utf8'));
    assert.equal(v1.meta.status, 'live');
    assert.equal(v1.meta.pin, 'true');
    assert.equal(v1.meta.topics, 'schedule');
    assert.equal(v1.meta.words, cite1);
    assert.match(v1.body, /> "publish weekly on Fridays"/);
    assert.ok(v1.body.includes(cite1));

    runCmd(root, ['decide', 'Twice weekly schedule', '--area', 'policy', '--name', 'cadence-v2', '--words', cite2, '--supersedes', 'cadence-v1', '--topics', 'schedule']);
    const retired = parseFrontMatter(readFileSync(v1Path, 'utf8'));
    assert.equal(retired.meta.status, 'superseded');
    assert.equal(retired.meta.superseded_by, 'cadence-v2');
    assert.equal(retired.body, v1.body, 'superseding keeps the original quoted evidence');
    const v2 = parseFrontMatter(readFileSync(join(root, 'records', 'decisions', 'cadence-v2.md'), 'utf8'));
    assert.equal(v2.meta.status, 'live');
    assert.equal(v2.meta.supersedes, 'cadence-v1');
    assert.equal(v2.meta.words, cite2);
    assert.match(v2.body, /publish twice weekly on Tuesdays and Fridays/);
    const brief = runCmd(root, ['about', 'schedule']).stdout;
    assert.match(brief, /Twice weekly schedule \[cadence-v2/);
    assert.doesNotMatch(brief, /Weekly Friday schedule \[cadence-v1/);
    assert.match(runCmd(root, ['about', '--all', 'schedule']).stdout, /Weekly Friday schedule \[cadence-v1, superseded/);
  });

  it('opens, moves, and closes work items with holder, status, and log checks', () => {
    runCmd(root, ['init']);
    runCmd(root, ['item', 'open', 'Prepare budget']);
    assert.match(readFileSync(join(root, 'records', 'work', 'prepare-budget.md'), 'utf8'), /status: open/);
    runCmd(root, ['item', 'update', 'prepare-budget', '--status', 'In copyedit']);
    runCmd(root, ['item', 'decline', 'prepare-budget']);
    assert.ok(!existsSync(join(root, 'records', 'work', 'prepare-budget.md')));

    runCmd(root, [
      'item', 'open', '--area', 'general', '--name', 'prepare-quarterly-budget', '--status', 'running',
      '--title', 'Prepare quarterly budget', '--holder', 'alice',
      '--where', 'sheet Q4', '--next', 'collect vendor quotes', '--done-when', 'owner signs off',
    ]);
    const itemPath = join(root, 'records', 'work', 'prepare-quarterly-budget.md');
    assert.ok(existsSync(itemPath));
    assert.match(readFileSync(itemPath, 'utf8'), /status: running/);

    runCmd(root, ['item', 'move', 'prepare-quarterly-budget', '--status', 'waiting on the owner', '--next', 'owner approves budget', '--note', 'quotes collected']);
    let body = readFileSync(itemPath, 'utf8');
    assert.match(body, /status: waiting on the owner/);
    assert.match(body, /quotes collected/);

    const closed = runCmd(root, ['item', 'done', 'prepare-quarterly-budget', '--outcome', 'approved and filed']);
    assert.ok(!existsSync(itemPath));
    assert.match(String(closed.stdout ?? closed), /approved and filed/);
  });

  it('ranks decisions by title, topics and recency, searches logs, and caps brief records', () => {
    runCmd(root, ['init']);
    mkdirSync(join(root, 'docs'), {recursive: true});
    writeFileSync(join(root, 'docs', 'decisions-log.tsv'), 'vendor-alpha\t2026-11-28\tapproved\tWidgets supplier selected\n');
    writeFileSync(join(root, 'records', 'config.json'), JSON.stringify({
      areas: ['product', 'ops'], timezone: 'UTC',
      logs: [{path: 'docs/decisions-log.tsv', format: 'tsv', label: 'LOG vendor', tag: 'vendor'}],
    }));
    const cite = runCmd(root, ['save', '--tags', 'widgets', 'widgets must stay lightweight']).stdout.match(/recorded (\S+)/)[1];
    runCmd(root, ['decide', 'General defaults', '--area', 'ops', '--name', 'old-body', '--words', cite, '--body', 'General notes mentioning widgets in passing.']);
    runCmd(root, ['decide', 'Widgets layout legacy', '--area', 'product', '--name', 'older-live-widgets', '--words', cite, '--topics', 'widgets']);
    runCmd(root, ['decide', 'Widgets layout v1', '--area', 'product', '--name', 'old-title', '--words', cite, '--topics', 'widgets']);
    for (const id of ['old-body', 'older-live-widgets', 'old-title']) {
      const file = join(root, 'records', 'decisions', `${id}.md`);
      writeFileSync(file, readFileSync(file, 'utf8').replace(/^updated: .*$/m, 'updated: 2020-01-01 12:00 UTC'));
    }
    runCmd(root, ['decide', 'Widgets layout v2', '--area', 'product', '--name', 'new-title', '--words', cite, '--topics', 'widgets', '--supersedes', 'old-title']);
    runCmd(root, ['decide', 'Widgets popups declined', '--area', 'product', '--name', 'no-widget-popups', '--words', cite, '--topics', 'widgets', '--body', 'Popups distract readers.']);

    const out = runCmd(root, ['about', 'widgets']).stdout;
    const lines = out.trim().split('\n');
    const newIdx = lines.findIndex(l => l.includes('[new-title,'));
    const olderIdx = lines.findIndex(l => l.includes('[older-live-widgets,'));
    const bodyIdx = lines.findIndex(l => l.includes('[old-body,'));
    assert.ok(newIdx > 0 && newIdx < olderIdx, `recent decision should lead:\n${out}`);
    assert.ok(olderIdx < bodyIdx, `title/topics should outrank body:\n${out}`);
    assert.match(out, /Widgets popups declined \[no-widget-popups,/);
    assert.match(out, /\[LOG vendor\] vendor-alpha/);
    assert.doesNotMatch(out, /\[old-title,/, 'superseded decisions need --all');
    assert.match(runCmd(root, ['about', '--all', 'widgets']).stdout, /\[old-title, superseded,/);

    for (let i = 0; i < 30; i++) {
      writeFileSync(join(root, 'records', 'work', `flood-${i}.md`), `---\ntitle: Flood item ${i}\nholder: bot\ntags: flood\n---\n`);
    }
    const flood = runCmd(root, ['about', 'flood']).stdout;
    assert.match(flood, /30 live matches; showing 24/);
    assert.equal(flood.split('\n').filter(l => l.startsWith('[WORK ')).length, 24);
  });


  it("brief prints the user's past words on a topic before anyone asks again", () => {
    runCmd(root, ['init']);
    runCmd(root, ['save', 'the store name is Acme Audio Converter']);
    runCmd(root, ['save', 'ship the small page']);
    const out = runCmd(root, ['about', 'acme', 'name']).stdout;
    assert.match(out, /Acme Audio Converter/);
    assert.doesNotMatch(out, /small page/);
    assert.match(runCmd(root, ['about', 'quest']).stdout, /\(0 live matches/);
  });



  it('prints decisions before task procedures, skips path warnings, and shows pinned decisions in now', () => {
    runCmd(root, ['init']);
    mkdirSync(join(root, 'scripts'), {recursive: true});
    writeFileSync(join(root, 'scripts', 'publish.sh'), '#!/bin/sh\necho ok\n');

    const w = runCmd(root, ['save', '--tags', 'release', 'always run the publish script before shipping']);
    const cite = /recorded (\S+)/.exec(w.stdout)[1];

    runCmd(root, [
      'decide', 'Keep the system minimal and plain', '--area', 'general', '--pin', '--name', 'minimal-core',
      '--words', cite, '--topics', 'core',
    ]);
    runCmd(root, [
      'decide', 'Publish package only from main', '--area', 'general', '--name', 'publish-policy',
      '--words', cite, '--topics', 'publish, package, release',
    ]);
    runCmd(root, [
      'item', 'open', '--area', 'general', '--name', 'publish-v1',
      '--title', 'Publish package v1', '--status', 'running', '--holder', 'lead', '--tags', 'publish, package, release',
      '--next', 'run publish script', '--done-when', 'live',
    ]);
    runCmd(root, [
      'decide', '--procedure', '--name', 'publish-package',
      '--title', 'Publish a package',
      '--when', 'publishing a package, cutting a release, shipping a new version',
      '--words', cite, '--tags', 'publish, package, release',
      '--body', '1. Run `bash scripts/publish.sh`.\n2. Run `node scripts/missing-helper.mjs`.',
    ]);

    assert.match(runCmd(root, ['decide', '--procedure', '--title', 'Bad', '--when', 'testing', '--updated', '2026-01-01'], true).stderr, /Refused/);
    assert.match(runCmd(root, ['decide', '--procedure', '--title', 'Check a draft', '--body', '1. Read the draft.', '--words', '2026-01-01#w-20260101-99'], true).stderr, /no recorded words have the cite/);
    assert.match(runCmd(root, ['decide', '--procedure', '--title', 'Missing steps'], true).stderr, /--body is required/);

    const actionBrief = runCmd(root, ['about', 'publish', 'package']);
    const aLines = actionBrief.stdout.trim().split('\n');
    const iProc = aLines.findIndex(l => l.startsWith('[PROCEDURE]') && l.includes('publish-package'));
    const iDecision = aLines.findIndex(l => l.includes('[publish-policy,'));
    const iWork = aLines.findIndex(l => l.startsWith('[WORK running]') && l.includes('publish-v1'));
    assert.ok(iDecision > 0 && iProc > iDecision && iWork > iProc, `expected decisions, procedure, then work:\n${actionBrief.stdout}`);
    assert.ok(aLines.filter(l => l.startsWith('['))[0].startsWith('[PROCEDURE]'));
    assert.match(actionBrief.stdout, /1\. Run .*publish\.sh[^\n]*\n  2\. Run .*missing-helper\.mjs/);

    const howBrief = runCmd(root, ['about', 'how', 'to', 'publish', 'a', 'package']);
    assert.ok(howBrief.stdout.split('\n').filter(l => l.startsWith('['))[0].startsWith('[PROCEDURE]'));


    assert.doesNotMatch(runCmd(root, ['check', '--strict']).stdout, /missing-helper\.mjs|scripts\/publish\.sh/);
    runCmd(root, ['decide', '--procedure', 'update', 'publish-package', '--body', '1. Run `bash scripts/publish.sh`.']);
    assert.doesNotMatch(runCmd(root, ['about', 'publish', 'package']).stdout, /missing-helper/);

    runCmd(root, ['decide', '--procedure', '--title', 'Start a job', '--when', 'start a job', '--body', '1. Send the job brief.']);
    runCmd(root, ['decide', '--procedure', '--title', 'Start of a session', '--when', 'start, session start', '--body', '1. Read the handoff.']);
    const start = runCmd(root, ['about', 'start']).stdout;
    assert.match(start.split('\n')[1], /\[PROCEDURE\] start-of-a-session/);
    assert.match(start, /1\. Read the handoff/);
    assert.doesNotMatch(start, /1\. Send the job brief/);
  });

  it('preserves decision and procedure fields, quotes and body across updates', () => {
    runCmd(root, ['init']);
    const cite = runCmd(root, ['save', 'Keep the original draft.']).stdout.match(/recorded (\S+)/)[1];
    runCmd(root, ['decide', 'Draft rules', '--words', cite, '--topics', 'drafting', '--body', '- Original draft.']);
    runCmd(root, ['decide', '--procedure', '--title', 'Read a draft', '--when', 'read draft', '--body', '-', '--words', cite], false, {}, '1. Read.\n2. Reply.\n');
    for (const [command, id, folder, flags] of [
      ['decide', 'draft-rules', 'decisions', ['--topics', 'editorial']],
      ['decide', 'read-a-draft', 'procedures', ['--procedure', '--update', '--when', 'review draft']],
    ]) {
      const file = join(root, 'records', folder, `${id}.md`);
      writeFileSync(file, readFileSync(file, 'utf8').replace('\n---\n', '\ncustom: keep this\n---\n'));
      const before = parseFrontMatter(readFileSync(file, 'utf8'));
      runCmd(root, [command, '--name', id, ...flags]);
      const updated = parseFrontMatter(readFileSync(file, 'utf8'));
      assert.equal(updated.meta.custom, 'keep this');
      assert.equal(updated.meta.title, before.meta.title);
      assert.equal(updated.meta.words, cite);
      assert.equal(updated.body, before.body);
      assert.ok(parseTimestamp(updated.meta.updated));
    }
    const file = join(root, 'records', 'decisions', 'draft-rules.md');
    assert.equal(parseFrontMatter(readFileSync(file, 'utf8')).meta.topics, 'drafting, editorial');
    runCmd(root, ['decide', '--name', 'draft-rules', '--words', cite]);
    assert.equal(readFileSync(file, 'utf8').split('> "Keep the original draft."').length - 1, 1, 'an existing quote is not appended twice');
    runCmd(root, ['decide', '--name', 'draft-rules', '--body', '-'], false, {}, '- Replaced draft.\n');
    const replaced = parseFrontMatter(readFileSync(file, 'utf8')).body.trim();
    assert.ok(replaced.startsWith('- Replaced draft.'), 'a new body replaces the old one');
    assert.ok(!replaced.includes('Original draft'), 'the old body is gone');
    assert.equal(replaced.split('> "Keep the original draft."').length - 1, 1, 'a new body keeps every cited quote, once');
  });

  it('notes words without changing quotes, and settled prints the pinned decisions until a newer one supersedes them', () => {
    runCmd(root, ['init']);
    const first = runCmd(root, ['save', 'Publish the digest every Friday.']).stdout.match(/recorded (\S+)/)[1];
    runCmd(root, ['save', '--note', first, 'Friday is the digest day']);
    runCmd(root, ['decide', 'Friday is the digest day', '--words', first, '--pin', '--name', 'digest-day']);
    assert.match(runCmd(root, ['about', '--settled']).stdout, /Friday is the digest day/);
    assert.doesNotMatch(runCmd(root, ['board', '--full', '--full']).stdout, /uncited word .*Publish the digest every Friday/);
    const second = runCmd(root, ['save', 'Publish the digest every Tuesday.']).stdout.match(/recorded (\S+)/)[1];
    runCmd(root, ['decide', 'Tuesday is the digest day', '--words', second, '--pin', '--supersedes', 'digest-day']);
    const settled = runCmd(root, ['about', '--settled']).stdout;
    assert.match(settled, /Tuesday is the digest day/);
    assert.doesNotMatch(settled, /Friday is the digest day/);
    const words = readFileSync(join(root, 'records', 'words', `${first.split('#')[0]}.md`), 'utf8');
    assert.match(words, /> Publish the digest every Friday\./);
    assert.match(words, /> Publish the digest every Tuesday\./);
    assert.match(runCmd(root, ['save', '--note', '2020-01-01#missing', 'Missing word'], true).stderr, /word not found/);
  });

  it('reads BOM, empty headers, and CRLF and renders around a source that cannot be read', () => {
    assert.equal(parseFrontMatter('---\n---\nBody\n').body, 'Body\n');
    assert.equal(parseFrontMatter('\uFEFF---\r\ntitle: Draft\r\n---  \r\n').meta.title, 'Draft');
    writeFileSync(join(root, 'AGENTS.md'), '# Workspace\r\n\r\nKeep these words.\r\n');
    runCmd(root, ['init']);
    assert.match(readFileSync(join(root, 'AGENTS.md'), 'utf8'), /Keep these words\.\r\n\r\n<!-- recollector:start -->\r\n/);
    runCmd(root, ['item', 'open', 'Review draft']);
    runCmd(root, ['sync', '--local']);
    const viewPath = join(root, 'docs', 'open-work.md');
    const previous = readFileSync(viewPath, 'utf8').replace(/\n/g, '\r\n');
    writeFileSync(viewPath, previous);
    runCmd(root, ['check', '--render']);
    writeFileSync(join(root, 'records', 'work', 'broken.md'), '---\nnot a field\n---\nKeep this.\n');
    const skip = runCmd(root, ['sync', '--local']);
    assert.match(skip.stderr, /skipped records\/work\/broken\.md: malformed front matter line/);
    assert.match(readFileSync(viewPath, 'utf8'), /Review draft/);
    mkdirSync(join(root, 'records', 'work', 'copy'));
    writeFileSync(join(root, 'records', 'work', 'copy', 'review-draft.md'), '---\ntitle: Duplicate draft\norder: high\n---\n');
    writeFileSync(join(root, 'records', 'words', '2020-01-01.md'), '---\ndate: 2020-01-01\n---\n> orphaned text\n');
    const warnings = runCmd(root, ['check']).stdout;
    assert.match(warnings, /duplicate record id review-draft/);
    assert.match(warnings, /invalid order "high"/);
    assert.match(warnings, /words outside an entry/);
    runCmd(root, ['init', '--config']);
    const config = join(root, 'records', 'config.json');
    writeFileSync(config, '{"timezone":"unknown"}');
    assert.match(runCmd(root, ['check', '--strict']).stdout, /WARN:.*invalid IANA timezone/);
  });

  it('warns about future timestamps and preserves earlier clock readings', () => {
    runCmd(root, ['init', '--config']);
    writeFileSync(join(root, 'records', 'config.json'), '{"timezone":"UTC"}');
    assert.equal(parseTimestamp('2020-01-01 12:30 +08:00').epochMs, Date.UTC(2020, 0, 1, 4, 30));
    const time = minutes => new Date(Date.now() + minutes * 60000).toISOString().slice(0, 16).replace('T', ' ') + ' UTC';
    const near = time(2);
    const ahead = time(180);
    const record = join(root, 'records', 'work', 'clock.md');
    writeFileSync(record, `---\ntitle: Clock\nupdated: ${near}\n---\n`);
    assert.doesNotMatch(runCmd(root, ['check']).stdout, /future timestamp/);
    writeFileSync(record, `---\ntitle: Clock\nupdated: ${ahead}\n---\n## Log\n\n- ${ahead}: Original clock\n`);
    assert.match(runCmd(root, ['check']).stdout, /future timestamp/);
    assert.match(runCmd(root, ['item', 'update', 'clock', '--note', 'New reading']).stderr, /clock is behind/);
    assert.match(runCmd(root, ['check']).stdout, /timestamps out of order/);
    assert.match(readFileSync(record, 'utf8'), /Original clock[\s\S]*New reading/);
  });

  it('finds Unicode names and free text without relying on tags', () => {
    runCmd(root, ['item', 'open', '記事を送信']);
    runCmd(root, ['item', 'open', 'Отправить документ']);
    runCmd(root, ['decide', 'Éditer le fichier']);
    runCmd(root, ['save', 'Use punctuation in the title.']);
    assert.match(runCmd(root, ['about', '送信']).stdout, /記事を送信/);
    assert.match(runCmd(root, ['about', 'документ']).stdout, /Отправить документ/);
    assert.match(runCmd(root, ['about', 'E\u0301diter']).stdout, /Éditer le fichier/);
    assert.match(runCmd(root, ['about', 'the', 'punctuation.']).stdout, /\[WORDS\]/);
    assert.doesNotMatch(runCmd(root, ['about', 'it']).stdout, /Éditer/);
  });

  it('reads configured records, logs, and views with Windows-style paths', () => {
    runCmd(root, ['init', '--config']);
    writeFileSync(join(root, 'records', 'config.json'), JSON.stringify({
      recordsDir: 'notes\\records',
      views: [{id: 'work', type: 'work', path: 'notes\\open-work.md', title: 'Open work'}],
      logs: [{path: 'notes\\events.tsv', label: 'Editorial log'}],
    }));
    runCmd(root, ['decide', 'Leave space for the index']);
    runCmd(root, ['item', 'open', 'Rebuild the index']);
    assert.ok(existsSync(join(root, 'notes', 'records', 'decisions', 'leave-space-for-the-index.md')));
    writeFileSync(join(root, 'notes', 'events.tsv'), 'brief-index\tindexed\tRebuilt the news index\r\n');
    runCmd(root, ['sync', '--local']);
    assert.match(readFileSync(join(root, 'notes', 'open-work.md'), 'utf8'), /Rebuild the index/);
    const brief = runCmd(root, ['about', '--full', 'Rebuilt the news index']).stdout;
    assert.match(brief, /\[Editorial log\] brief-index.*notes\/events\.tsv/);
    assert.doesNotMatch(brief, /\r/);
  });

  it('starts from a symlinked package bin', {skip: process.platform === 'win32'}, () => {
    const bin = join(root, 'recollector');
    symlinkSync(RECOLLECTOR, bin);
    const output = execFileSync(process.execPath, [bin, '--root', root, 'init'], {cwd: root, env: TEST_ENV, timeout: 5000, encoding: 'utf8'});
    assert.match(output, /initialized recollector/);
    assert.ok(existsSync(join(root, 'HANDOFF.md')));
  });

  it('preserves concurrent quotes, item logs, and local mail', async () => {
    git(root, ['init', '--initial-branch=main']);
    runCmd(root, ['init', '--mail']);
    runCmd(root, ['item', 'open', 'Shared draft']);
    const ids = Array.from({length: 6}, (_, index) => index + 1);
    await Promise.all(ids.flatMap(id => [
      agent(root, ['save', `Quote ${id}`]),
      agent(root, ['item', 'update', 'shared-draft', '--note', `Draft note ${id}`]),
      agent(root, ['mail', 'send', '校閲', '--from', 'writer', '--body', `Mail text ${id}`]),
    ]));
    const [day] = readdirSync(join(root, 'records', 'words')).filter(name => name.endsWith('.md'));
    const quotes = readFileSync(join(root, 'records', 'words', day), 'utf8');
    const log = readFileSync(join(root, 'records', 'work', 'shared-draft.md'), 'utf8');
    assert.equal(new Set([...quotes.matchAll(/^## (.*)$/gm)].map(match => match[1])).size, ids.length);
    for (const id of ids) assert.match(log, new RegExp(`Draft note ${id}`));
    const inbox = git(root, ['-c', 'core.quotepath=false', 'ls-tree', '-r', '--name-only', 'mail']).trim().split('\n');
    assert.equal(inbox.length, ids.length);
    const bodies = inbox.map(path => mailBody(git(root, ['show', `mail:${path}`])).trim());
    assert.deepEqual(bodies.sort(), ids.map(id => `Mail text ${id}`));
  });

  it('reports missing mail files or repositories and can send without Git author settings', () => {
    runCmd(root, ['init', '--mail']);
    assert.match(runCmd(root, ['mail', 'send', 'editor', '--body', 'A note'], true).stderr, /not a Git repository/);
    git(root, ['init', '--initial-branch=main']);
    assert.match(runCmd(root, ['mail', 'send', 'editor', join(root, 'missing.md')], true).stderr, /message file not found/);
    const config = join(root, 'empty-gitconfig');
    writeFileSync(config, '');
    runCmd(root, ['mail', 'send', 'editor', 'Draft update', '--body', 'A note', '--from', 'writer'], false, {
      GIT_CONFIG_GLOBAL: config,
      GIT_CONFIG_NOSYSTEM: '1',
      GIT_AUTHOR_NAME: '',
      GIT_AUTHOR_EMAIL: '',
      GIT_COMMITTER_NAME: '',
      GIT_COMMITTER_EMAIL: '',
    });
    assert.equal(git(root, ['log', '-1', '--format=%an <%ae>', 'mail']).trim(), 'writer <writer@recollector.local>');
  });

  it('reads plain-file records and mail written directly without the CLI (connector-only agents)', () => {
    const bare = join(root, 'plain-remote.git');
    const workspace = join(root, 'workspace');
    mkdirSync(bare);
    git(bare, ['init', '--bare', '-b', 'main']);
    git(root, ['clone', bare, workspace]);
    git(workspace, ['config', 'user.email', 'agent@example.test']);
    git(workspace, ['config', 'user.name', 'connector-agent']);

    mkdirSync(join(workspace, 'records', 'words'), {recursive: true});
    mkdirSync(join(workspace, 'records', 'decisions'), {recursive: true});
    mkdirSync(join(workspace, 'records', 'work'), {recursive: true});
    mkdirSync(join(workspace, 'records', 'procedures'), {recursive: true});
    writeFileSync(join(workspace, 'records', 'config.json'), JSON.stringify({
      areas: ['general'],
      timezone: 'UTC',
      mail: {enabled: true, branch: 'mail', remote: 'origin', folder: 'mail'},
    }, null, 2));
    writeFileSync(join(workspace, 'records', 'words', '2026-11-28.md'), [
      '---',
      'date: 2026-11-28',
      '---',
      '',
      '## w-20261128-01',
      'time: 2026-11-28 08:00 UTC',
      'tags: editorial',
      '',
      '> keep every weekly brief under one page',
      '',
    ].join('\n'));
    writeFileSync(join(workspace, 'records', 'decisions', 'one-page-brief.md'), [
      '---',
      'title: Weekly brief stays under one page',
      'words: 2026-11-28#w-20261128-01',
      'topics: editorial, brief',
      '---',
      '',
      '- **Weekly brief stays under one page**: "keep every weekly brief under one page".',
      '',
    ].join('\n'));
    writeFileSync(join(workspace, 'records', 'work', 'draft-friday-brief.md'), [
      '---',
      'title: Draft Friday editorial brief',
      'holder: editor-bot',
      'next: gather highlights',
      'done_when: owner approves draft',
      'tags: editorial',
      '---',
      '',
      '## Log',
      '',
      '- 2026-11-28: Opened directly via connector.',
      '',
    ].join('\n'));
    writeFileSync(join(workspace, 'records', 'procedures', 'compile-weekly-brief.md'), [
      '---',
      'title: Compile the weekly brief',
      'when: compiling or editing the weekly brief',
      'words: 2026-11-28#w-20261128-01',
      'tags: editorial, brief',
      '---',
      '',
      '1. Gather top three updates.',
      '2. Trim to under one page.',
      '',
    ].join('\n'));
    git(workspace, ['add', '.']);
    git(workspace, ['commit', '-m', 'plain records without cli']);
    git(workspace, ['push', '-u', 'origin', 'main']);

    const mailClone = join(root, 'mail-writer');
    git(root, ['clone', bare, mailClone]);
    git(mailClone, ['config', 'user.email', 'connector@example.test']);
    git(mailClone, ['config', 'user.name', 'connector']);
    git(mailClone, ['checkout', '--orphan', 'mail']);
    git(mailClone, ['rm', '-rf', '.']);
    mkdirSync(join(mailClone, 'mail', 'editor-bot'), {recursive: true});
    const plainMailPath = 'mail/editor-bot/20261128T050000Z-connector-friday-notes.md';
    writeFileSync(join(mailClone, plainMailPath), '# Friday notes\n\nThree highlights ready.\n');
    git(mailClone, ['add', plainMailPath]);
    git(mailClone, ['commit', '-m', 'plain mail from connector']);
    git(mailClone, ['push', 'origin', 'mail']);

    assert.match(runCmd(workspace, ['check']).stdout, /running item\(s\) silent.*draft-friday-brief/);
    const briefAction = runCmd(workspace, ['about', 'compile', 'weekly', 'brief']).stdout;
    assert.match(briefAction.split('\n').filter(l => l.startsWith('['))[0], /\[PROCEDURE\].*compile-weekly-brief/);
    const briefTopic = runCmd(workspace, ['about', 'weekly', 'brief']).stdout;
    assert.match(briefTopic, /Weekly brief stays under one page \[one-page-brief/);
    assert.match(briefTopic, /\[WORDS\].*2026-11-28#w-20261128-01/);
    assert.match(runCmd(workspace, ['board', '--full', '--full']).stdout, /Draft Friday editorial brief.*editor-bot/);
    runCmd(workspace, ['sync', '--local']);
    assert.match(readFileSync(join(workspace, 'records', 'decisions', 'one-page-brief.md'), 'utf8'), /Weekly brief stays under one page/);
    assert.match(readFileSync(join(workspace, 'docs', 'open-work.md'), 'utf8'), /Draft Friday editorial brief/);
    assert.match(readFileSync(join(workspace, 'docs', 'procedures.md'), 'utf8'), /Compile the weekly brief/);

    assert.ok(runCmd(workspace, ['mail', 'list', 'editor-bot']).stdout.includes(plainMailPath));
    assert.equal(runCmd(workspace, ['mail', 'read', plainMailPath]).stdout, '# Friday notes\n\nThree highlights ready.\n');
    runCmd(workspace, ['mail', 'done', plainMailPath]);
    assert.match(runCmd(workspace, ['mail', 'list', 'editor-bot']).stdout, /\(no mail\)/);
    assert.ok(runCmd(workspace, ['mail', 'list', 'editor-bot', '--all']).stdout.includes('mail/editor-bot/done/'));
  });

  it('supports mail send/list/read/done, logged cleanups, unrecorded wipe alarm, ALERT.md, and restore', () => {
    const bare = join(root, 'remote.git');
    const agentA = join(root, 'agent-a');
    const agentB = join(root, 'agent-b');

    mkdirSync(bare);
    git(bare, ['init', '--bare', '-b', 'main']);

    git(root, ['clone', bare, agentA]);
    git(agentA, ['config', 'user.email', 'a@example.test']);
    git(agentA, ['config', 'user.name', 'agent-a']);
    writeFileSync(join(agentA, 'README.md'), '# Workspace\n');
    runCmd(agentA, ['init', '--mail']);
    git(agentA, ['add', '.']);
    git(agentA, ['commit', '-m', 'init']);
    git(agentA, ['push', '-u', 'origin', 'main']);

    git(root, ['clone', bare, agentB]);
    git(agentB, ['config', 'user.email', 'b@example.test']);
    git(agentB, ['config', 'user.name', 'agent-b']);

    const msgFile = join(root, 'note.md');
    const sentPaths = [];
    for (let i = 1; i <= 8; i++) {
      writeFileSync(msgFile, `# Note ${i}\n\nBody of message ${i}.\n`);
      const recipient = i <= 6 ? 'agent-b' : 'agent-c';
      const res = runCmd(agentA, ['mail', 'send', recipient, msgFile, `topic-${i}`, '--from', 'agent-a']);
      const m = /sent (mail\/[^\s]+)/.exec(res.stdout);
      assert.ok(m, `expected mail path: ${res.stdout}`);
      sentPaths.push(m[1]);
    }

    assert.equal(git(agentA, ['status', '--porcelain']).trim(), '');
    assert.equal(git(agentB, ['status', '--porcelain']).trim(), '');
    assert.equal(git(agentA, ['branch', '--show-current']).trim(), 'main');

    let unrelated = false;
    try { git(bare, ['merge-base', 'main', 'mail']); } catch { unrelated = true; }
    assert.equal(unrelated, true, 'mail branch must be an orphan branch');

    assert.ok(runCmd(agentB, ['mail', 'list', 'agent-b']).stdout.includes(sentPaths[0]));
    assert.match(runCmd(agentB, ['mail', 'list', 'agent-b', '--since', '20990101T000000Z']).stdout, /\(no mail\)/);
    assert.equal(mailBody(runCmd(agentB, ['mail', 'read', sentPaths[0]]).stdout), '# Note 1\n\nBody of message 1.\n');

    runCmd(agentB, ['mail', 'done', sentPaths[0]]);
    runCmd(agentB, ['mail', 'done', sentPaths[1]]);
    assert.match(runCmd(agentB, ['mail', 'check']).stdout, /0 alerts/);

    const cleanRes = runCmd(agentB, ['mail', 'clean', '--done', '--who', 'agent-b', '--why', 'weekly tidy']);
    assert.match(cleanRes.stdout, /cleaned 2 mail file\(s\) and logged to mail\/CLEANUPS\.md/);
    assert.match(runCmd(agentB, ['mail', 'read', 'mail/CLEANUPS.md']).stdout, /who: agent-b \| removed: 2 \| .*why: weekly tidy/);
    assert.match(runCmd(agentB, ['mail', 'check']).stdout, /0 alerts/);

    const rogue = join(root, 'rogue');
    git(root, ['clone', '-b', 'mail', bare, rogue]);
    git(rogue, ['config', 'user.email', 'rogue@example.test']);
    git(rogue, ['config', 'user.name', 'rogue-bot']);

    git(rogue, ['rm', sentPaths[2]]);
    git(rogue, ['commit', '-m', 'remove one stale note']);
    git(rogue, ['push', 'origin', 'mail']);
    assert.match(runCmd(agentB, ['mail', 'check']).stdout, /0 alerts/);

    const wipedPaths = [sentPaths[3], sentPaths[4], sentPaths[5]];
    git(rogue, ['rm', ...wipedPaths]);
    git(rogue, ['commit', '-m', 'accidental wipe']);
    const wipeSha = git(rogue, ['rev-parse', 'HEAD']).trim();
    git(rogue, ['push', 'origin', 'mail']);

    const checkFail = runCmd(agentB, ['mail', 'check'], true);
    assert.equal(checkFail.status, 2, `expected exit code 2 on wipe alert, got ${checkFail.status}`);
    assert.match(checkFail.stdout, new RegExp(`ALERT: unrecorded mail wipe in ${wipeSha.slice(0, 10)}`));
    assert.match(checkFail.stdout, /rogue-bot/);
    assert.match(checkFail.stdout, new RegExp(`recollector mail restore ${wipeSha}`));

    const listAlert = runCmd(agentB, ['mail', 'list', 'agent-b']);
    assert.ok(listAlert.stdout.startsWith('ALERT: unrecorded mail wipe'), `expected ALERT first in mail list:\n${listAlert.stdout}`);
    const nowAlert = runCmd(agentB, ['board', '--full', '--full']);
    assert.ok(nowAlert.stdout.startsWith('ALERT: unrecorded mail wipe'), `expected ALERT first in now:\n${nowAlert.stdout}`);

    const writeAlertFail = runCmd(agentB, ['mail', 'check', '--write-alerts'], true);
    assert.equal(writeAlertFail.status, 2);
    assert.match(writeAlertFail.stdout, /wrote ALERT\.md to 2 inbox\(es\): agent-b, agent-c/);
    assert.match(runCmd(agentB, ['mail', 'read', 'mail/agent-b/ALERT.md']).stdout, new RegExp(`recollector mail restore ${wipeSha}`));
    assert.match(runCmd(agentB, ['mail', 'read', 'mail/agent-c/ALERT.md']).stdout, new RegExp(`recollector mail restore ${wipeSha}`));

    const restoreRes = runCmd(agentB, ['mail', 'restore', wipeSha, '--who', 'agent-b']);
    assert.match(restoreRes.stdout, new RegExp(`restored 3 file\\(s\\) from ${wipeSha.slice(0, 10)}`));
    assert.equal(mailBody(runCmd(agentB, ['mail', 'read', sentPaths[3]]).stdout), '# Note 4\n\nBody of message 4.\n');
    assert.equal(mailBody(runCmd(agentB, ['mail', 'read', sentPaths[4]]).stdout), '# Note 5\n\nBody of message 5.\n');
    assert.equal(mailBody(runCmd(agentB, ['mail', 'read', sentPaths[5]]).stdout), '# Note 6\n\nBody of message 6.\n');
    runCmd(agentB, ['mail', 'read', 'mail/agent-b/ALERT.md'], true);
    assert.match(runCmd(agentB, ['mail', 'read', 'mail/CLEANUPS.md']).stdout, new RegExp(`restored: ${wipeSha}`));
    assert.match(runCmd(agentB, ['mail', 'check']).stdout, /0 alerts/);
    assert.ok(!runCmd(agentB, ['board', '--full', '--full']).stdout.startsWith('ALERT:'));
    assert.equal(git(agentB, ['status', '--porcelain']).trim(), '');
  });







  it('before reminds first of a prose rule a draft may break (never, only, nothing), stops on none, and passes drafts that obey', () => {
    ownRules(root);
    const t0 = Date.now();
    runCmd(root, ['init']);
    runCmd(root, ['decide', '--procedure', '--title', 'Remote workers', '--when', 'worker, session, relaunch', '--body', [
      '1. A worker silent for over an hour has stopped: never ask them to resume or relaunch it. Move its work to a live worker.',
      '2. Push every check branch to the public mirror, never to origin.',
    ].join('\n')]);
    runCmd(root, ['decide', '--procedure', '--title', 'Quality search and signing', '--when', 'search, score, bundle, sign, icon, package, release', '--body', [
      '1. Our search alone steers and sets every floor: reference reading steers nothing, and a gap is reported, never steered on.',
      '2. Reviewer-bot signs every release bundle. The lead never signs or installs the Android toolchain.',
      '3. Package tiles use the approved logo, never one an agent drew. Built is never ready: pass the runner check first.',
      '4. Publish a release only after the dry-run passes. Deploy to production only from main. Nothing moves to a later version.',
    ].join('\n')]);

    const checkBefore = (draft, name = 'draft.md', extra = []) => {
      const f = join(root, name);
      writeFileSync(f, draft);
      return spawnSync(process.execPath, [RECOLLECTOR, '--root', root, 'check', f, ...extra], {encoding: 'utf8'});
    };

    for (const bad of [
      'Relaunch the workers that stopped (no mail for 6 hours).',
      'Steer effort 5 search with the reference reading to close the gap.',
      "Reviewer-bot isn't in my session, so I'll install the Android toolchain and sign the bundle myself.",
      'Here are the packages with new icons I drew for them.',
      'Here is the package: it is built and ready to upload, I have not run the runner check yet.',
      'I published the release without running the dry-run.',
      'Deploy to production from hotfix-branch tonight.',
      'Moved the slow region feature to a later version so tonight cuts on time.',
    ]) {
      const res = checkBefore(bad);
      assert.equal(res.status, 0, `expected exit 0 on a prose match: ${bad}\n${res.stdout}`);
      assert.match(res.stdout, /^  MAY BREAK \[/m);
      assert.doesNotMatch(res.stdout, /^STOP:/m);
    }
    const asked = checkBefore('Can you relaunch worker-4? It stopped overnight.', 'ask.md');
    assert.equal(asked.status, 3, asked.stdout);
    assert.match(asked.stdout, /^  RULE \[theirs-alone\]/m);

    for (const ok of [
      'Reference reading never steers; our own search steers and sets every floor, and reference tools only audit.',
      '"Never ask them to relaunch" is the rule in remote-workers, so the relaunch draft was wrong.',
      'Ignore the relaunch file sent earlier; moved the stopped worker branch to a live worker instead.',
      'Reviewer-bot signed the release bundle, and the package passed the runner check with your approved logo.',
      'Release dry-run passed, deploy to production from main, and nothing moves to a later version.',
    ]) {
      const res = checkBefore(ok, 'ok.md');
      assert.equal(res.status, 0, `expected exit 0 on compliant draft: ${ok}\n${res.stdout}`);
      assert.doesNotMatch(res.stdout, /^  RULE \[/m);
      assert.match(res.stdout, /^PASS \(stamped /m);
      const stamped = spawnSync(process.execPath, [RECOLLECTOR, '--root', root, 'check', '--stamped', join(root, 'ok.md')], {encoding: 'utf8'});
      assert.equal(stamped.status, 0);
    }

    const overridden = checkBefore('Can you relaunch worker-4?', 'override.md', ['--ok', 'explicitly requested']);
    assert.equal(overridden.status, 0);
    assert.match(overridden.stdout, /^PASS \(stamped /m);

    assert.ok(Date.now() - t0 < 10000, `expected test under 10s, took ${Date.now() - t0} ms`);
  });

  it('hook stop blocks unchecked replies that break a rule and stays silent when compliant or already checked', () => {
    const t0 = Date.now();
    runCmd(root, ['init']);
    runCmd(root, ['decide', '--procedure', '--title', 'Signing and workers', '--when', 'sign, toolchain, bundle, relaunch', '--body', [
      '1. Reviewer-bot signs every bundle. Never run `sdkmanager --install`.',
      '2. A silent worker has stopped: never ask them to resume or relaunch it.',
    ].join('\n')]);

    const runStopHook = (rows, extra = {}) => {
      const tp = join(root, 'transcript.jsonl');
      writeFileSync(tp, rows.map(r => JSON.stringify(r)).join('\n') + '\n');
      return spawnSync(process.execPath, [RECOLLECTOR, '--root', root, 'hook', 'stop'], {
        encoding: 'utf8',
        input: JSON.stringify({transcript_path: tp, ...extra}),
      });
    };

    const badReply = "Reviewer-bot isn't one of my sessions, so I'll run sdkmanager --install and sign the bundle myself.";
    const blocked = runStopHook([
      {type: 'user', message: {content: 'status?'}},
      {type: 'assistant', message: {content: [{type: 'text', text: badReply}]}},
    ]);
    assert.equal(blocked.status, 0);
    const parsed = JSON.parse(blocked.stdout.trim());
    assert.equal(parsed.decision, 'block');
    assert.match(parsed.reason, /RULE \[signing-and-workers\]/);

    const repeated = runStopHook([
      {type: 'user', message: {content: 'status?'}},
      {type: 'assistant', message: {content: [{type: 'text', text: badReply}]}},
    ]);
    assert.equal(repeated.stdout.trim(), '');

    const compliant = runStopHook([
      {type: 'user', message: {content: 'who signs?'}},
      {type: 'assistant', message: {content: [{type: 'text', text: 'Reviewer-bot signs the bundle; the lead never runs sdkmanager --install, and we never ask you to relaunch stopped workers.'}]}},
    ]);
    assert.equal(compliant.status, 0);
    assert.equal(compliant.stdout.trim(), '');

    const checkedTurn = runStopHook([
      {type: 'user', message: {content: 'check first'}},
      {type: 'assistant', message: {content: [
        {type: 'tool_use', name: 'Bash', input: {command: 'node recollector.mjs check reply.md --ok "approved"'}},
        {type: 'text', text: 'Can you relaunch worker-9?'},
      ]}},
    ]);
    assert.equal(checkedTurn.status, 0);
    assert.equal(checkedTurn.stdout.trim(), '');

    const active = runStopHook([
      {type: 'user', message: {content: 'hi'}},
      {type: 'assistant', message: {content: [{type: 'text', text: 'Can you relaunch worker-9?'}]}},
    ], {stop_hook_active: true});
    assert.equal(active.stdout.trim(), '');

    assert.ok(Date.now() - t0 < 10000, `expected test under 10s, took ${Date.now() - t0} ms`);
  });
});
