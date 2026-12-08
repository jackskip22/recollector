import {describe, it, beforeEach, afterEach} from 'node:test';
import assert from 'node:assert/strict';
import {execFile, execFileSync, spawnSync} from 'node:child_process';
import {existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname, join, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {promisify} from 'node:util';
import {parseFrontMatter, parseTimestamp, wordsBehind} from './recollector.mjs';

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

// A sent mail starts with the header the mail tool writes. These tests read the body after it.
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

  it('health says when the guard against what bills the owner is missing from settings', () => {
    runCmd(root, ['init']);
    const cfgPath = join(root, 'records', 'config.json');
    mkdirSync(join(root, 'records'), {recursive: true});
    writeFileSync(cfgPath, JSON.stringify({...(existsSync(cfgPath) ? JSON.parse(readFileSync(cfgPath, 'utf8')) : {}), guard: 'create_session'}, null, 2));
    assert.match(runCmd(root, ['health', '--quick'], false, {HOME: root}).stdout, /ok\s+the guard against what bills the owner, missing from settings: 0/);
    rmSync(join(root, '.claude', 'settings.json'), {force: true});
    assert.match(runCmd(root, ['health', '--quick'], false, {HOME: root}).stdout, /OVER\s+the guard against what bills the owner, missing from settings: 1/);
    mkdirSync(join(root, '.claude'), {recursive: true});
    writeFileSync(join(root, '.claude', 'settings.json'), JSON.stringify({hooks: {PreToolUse: [{matcher: 'mcp__remote__create_session|Agent', hooks: [{type: 'command', command: 'true'}]}]}}));
    assert.match(runCmd(root, ['health', '--quick'], false, {HOME: root}).stdout, /ok\s+the guard against what bills the owner, missing from settings: 0/);
  });

  it('word prints the procedure its quote names, so the recorded way is in front of the agent', () => {
    runCmd(root, ['init']);
    runCmd(root, ['procedure', '--title', 'Paid workers', '--when', 'neon, api key', '--body', '1. Run each worker on --model neon-high.\n2. Commit after every step.']);
    const hit = runCmd(root, ['word', 'start some neon workers on the new key']).stdout;
    assert.match(hit, /KNOWN/);
    assert.match(hit, /paid-workers/);
    assert.match(hit, /--model neon-high/);
    const miss = runCmd(root, ['word', 'the colors look great']).stdout;
    assert.doesNotMatch(miss, /KNOWN/);
  });

  it('a procedure prints its steps before a command it names runs, and before checks a draft that names one', () => {
    runCmd(root, ['init']);
    runCmd(root, ['procedure', '--title', 'Calls on the API key', '--on', 'model-call.mjs, /api\\.anthropic\\.com/', '--body', '1. Give whole files and the import closure.']);
    const pre = runCmd(root, ['hook', 'pre'], false, {}, JSON.stringify({tool_name: 'Bash', tool_input: {command: 'node tools/model-call.mjs p.md --dry-run'}})).stdout;
    const ctx = JSON.parse(pre).hookSpecificOutput;
    assert.equal(ctx.hookEventName, 'PreToolUse');
    assert.equal(ctx.permissionDecision, undefined);
    assert.match(ctx.additionalContext, /PROCEDURE calls-on-the-api-key[^\n]*\n1\. Give whole files/);
    assert.equal(runCmd(root, ['hook', 'pre'], false, {}, JSON.stringify({tool_name: 'Bash', tool_input: {command: 'node tools/model-call.mjs p.md'}})).stdout.trim(), '');
    assert.equal(runCmd(root, ['hook', 'pre'], false, {}, JSON.stringify({tool_name: 'Bash', tool_input: {command: 'ls'}})).stdout.trim(), '');
    const before = runCmd(root, ['before', '--kind', 'packet', 'Packet: POST to https://api.anthropic.com/v1/messages with three files.']).stdout;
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
    assert.match(runCmd(root, ['shipped', 'App upload 1', '--commit', sha, '--home', 'main']).stdout, /NOT SAVED/);
    assert.match(runCmd(root, ['now']).stdout, /NOT SAVED \(1\)[\s\S]*App upload 1/);
    git(root, ['update-ref', 'refs/remotes/origin/main', sha]);
    assert.doesNotMatch(runCmd(root, ['now']).stdout, /NOT SAVED/);
  });

  it('the third run in a day of a script no playbook names says to make it the job tool (a Recollector rule)', () => {
    git(root, ['init', '-q']);
    runCmd(root, ['init']);
    const pre = cmd => runCmd(root, ['hook', 'pre'], false, {}, JSON.stringify({tool_name: 'Bash', tool_input: {command: cmd}})).stdout;
    assert.equal(pre('bash /tmp/scratch/combo-next.sh a').trim(), '');
    assert.equal(pre('cat /tmp/scratch/combo-next.sh').trim(), '');
    assert.equal(pre('TMPDIR=/x bash /tmp/scratch/combo-next.sh b').trim(), '');
    assert.match(JSON.parse(pre('bash /tmp/scratch/combo-next.sh c')).hookSpecificOutput.additionalContext, /REPEATED WORK: \/tmp\/scratch\/combo-next\.sh ran 3 times/);
    assert.match(runCmd(root, ['health', '--quick']).stdout, /OVER\s+work run three times in a day that no playbook's tool covers[^\n]*: 1/);
    runCmd(root, ['procedure', '--title', 'Land on next', '--tool', 'bash tools/combo-next.sh', '--body', '1. Land it.']);
    assert.match(runCmd(root, ['health', '--quick']).stdout, /ok\s+work run three times in a day that no playbook's tool covers[^\n]*: 0/);
  });

  it('the third run in a day of the same long hand-made command says to make it a tool, whatever its hashes', () => {
    git(root, ['init', '-q']);
    runCmd(root, ['init']);
    const pre = cmd => runCmd(root, ['hook', 'pre'], false, {}, JSON.stringify({tool_name: 'Bash', tool_input: {command: cmd}})).stdout;
    const labor = sha => `git -C /home/user/claude fetch -q origin ${sha} && git -C /home/user/claude log --oneline -5 ${sha} | head -3 && git -C /home/user/claude diff --stat ${sha}~1 ${sha} | tail -1`;
    assert.equal(pre(labor('1926121d2522')).trim(), '');
    assert.equal(pre('git status && git log -1 && git diff').trim(), '');
    assert.equal(pre(labor('a3444d615c6d')).trim(), '');
    assert.match(JSON.parse(pre(labor('6ee26155c86f'))).hookSpecificOutput.additionalContext, /REPEATED WORK: the command `git -C \/home\/user\/claude fetch -q origin H/);
    assert.match(runCmd(root, ['health', '--quick']).stdout, /OVER\s+work run three times in a day that no playbook's tool covers[^\n]*: 1/);
  });

  it('now prints Recollector\'s own rules, the same in every project, before the project\'s fundamentals', () => {
    git(root, ['init', '-q']);
    runCmd(root, ['init']);
    writeFileSync(join(root, 'records', 'fundamentals.md'), '- A project fact.\n');
    const out = runCmd(root, ['now']).stdout;
    assert.match(out, /RECOLLECTOR \(the same in every project\):\n1\. Only the owner's recorded words approve anything[\s\S]*Work done three times becomes its tool[\s\S]*FUNDAMENTALS \(this project\):\n1\. A project fact\./);
  });

  it('logs only the commands the project names in its config journal, never a pattern built into the package', () => {
    git(root, ['init', '-q']);
    runCmd(root, ['init']);
    runCmd(root, ['lane', 'web', '--name', 'The web app', '--match', 'web', '--mine']);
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
    runCmd(root, ['lane', 'web', '--name', 'The web app', '--match', 'web', '--mine']);
    const out = ['now', 'health', 'board web'].map(c => runCmd(root, c.split(' '), false).stdout).join('\n');
    assert.doesNotMatch(out, /\brapier|\bjxl\b|\bCarbon\b|\bAWST\b|\bapp\/next\b|\b(?:his|him|he)\b/i);
  });

  it('spec prints a product generated from its rules, rulings with their tests and the person\'s tagged words, at most 4 KB', () => {
    runCmd(root, ['init']);
    assert.match(runCmd(root, ['spec']).stdout, /No specs yet/);
    const cite = /recorded (\S+)/.exec(runCmd(root, ['word', 'the editor opens offline from one file']).stdout)[1];
    runCmd(root, ['decide', 'The editor opens offline from one file', '--words', cite, '--spec', 'Editor']);
    // A lead's ruling with no words of the person names the test that proves it
    assert.match(runCmd(root, ['decide', 'Paste keeps tables', '--spec', 'editor'], true).stderr, /names the test that proves it/);
    runCmd(root, ['decide', 'Paste keeps tables', '--spec', 'editor', '--test', 'tests/paste.test.mjs']);
    runCmd(root, ['word', '--tags', 'editor', 'tables should paste as tables']);
    runCmd(root, ['word', '--tags', 'other', 'unrelated words']);
    const out = runCmd(root, ['spec', 'editor']).stdout;
    assert.match(out, /^SPEC editor/);
    assert.match(out, /- OWED The editor opens offline from one file \[the-editor-opens-offline-from-one-file, words [\d-]+ [\d:]+[^\]]*, no test checks it yet\]\n    "the editor opens offline from one file"/);
    assert.match(out, /- Paste keeps tables \[paste-keeps-tables, lead's call, test: tests\/paste.test.mjs\]/);
    assert.match(out, /THE PERSON'S WORDS ON IT:\n- [^\n]*"tables should paste as tables"/);
    assert.doesNotMatch(out, /unrelated words/);
    assert.match(runCmd(root, ['spec']).stdout, /- editor: 2 rules and rulings, 1 OWED \(recollector owed editor\)/);
    // A rule can belong to two products: a second --spec adds, never replaces
    runCmd(root, ['decide', '--name', 'paste-keeps-tables', '--spec', 'reader']);
    assert.match(readFileSync(join(root, 'records', 'decisions', 'paste-keeps-tables.md'), 'utf8'), /^spec: editor, reader$/m);
    assert.match(runCmd(root, ['spec', 'reader']).stdout, /Paste keeps tables/);
    assert.match(runCmd(root, ['spec', 'editor']).stdout, /Paste keeps tables/);
    assert.match(runCmd(root, ['spec', 'nothing'], true).stderr, /no spec for "nothing"/);
    // A long (300+ char) decision quote clips the quote text while keeping its cite intact so `before` passes on the spec
    const longQuote = 'every offline document must open cleanly from a single file with zero network calls and preserve every embedded image drawing table heading code block footnote and metadata entry across desktop mobile and browser environments without asking the user to install anything extra or upload their private notes anywhere else on the web';
    assert.ok(longQuote.length >= 300);
    const longCite = /recorded (\S+)/.exec(runCmd(root, ['word', longQuote]).stdout)[1];
    runCmd(root, ['decide', 'Long quote stays whole with its cite', '--name', 'long-quote-rule', '--words', longCite, '--spec', 'editor']);
    const longSpec = runCmd(root, ['spec', 'editor']).stdout;
    assert.ok(longSpec.includes(`(${longCite}`), `expected intact cite ${longCite} in spec:\n${longSpec}`);
    assert.match(runCmd(root, ['before', '--kind', 'packet', longSpec]).stdout, /PASS/);
    // A product page's names gather every word of the person's that says one, untagged, from the sentence that names it
    writeFileSync(join(root, 'records', 'procedures', 'product-shrink.md'),
      '---\nid: product-shrink\ntitle: What Shrink is\nwhen: shrink\nnames: Shrink App, shrink.site\nspec: shrink\n---\nGenerated: recollector spec shrink\n');
    runCmd(root, ['word', 'Something else first. the shrink app credits one library only']);
    runCmd(root, ['word', 'shrink.site has no price on it']);
    runCmd(root, ['word', '@"/uploads/x.zip" the Shrink App return is ready']);
    runCmd(root, ['word', 'shrinking pictures is another thing']);
    const named = runCmd(root, ['spec', 'shrink']).stdout;
    assert.match(named, /"\.\.\.the shrink app credits one library only"/);
    assert.match(named, /"shrink\.site has no price on it"/);
    assert.doesNotMatch(named, /return is ready|shrinking pictures|Something else first/);
    for (let i = 0; i < 30; i++) runCmd(root, ['word', '--tags', 'editor', `a long note about the editor number ${i} `.repeat(4)]);
    const capped = runCmd(root, ['spec', 'editor']).stdout;
    assert.ok(Buffer.byteLength(capped) < 4300, `spec is ${Buffer.byteLength(capped)} bytes`);
    assert.match(capped, /more lines: recollector spec editor --full/);
    assert.doesNotMatch(runCmd(root, ['spec', 'editor', '--full']).stdout, /more lines/);
    // A product page converted to its spec points at it: brief and now print the spec, never a stale page body
    writeFileSync(join(root, 'records', 'procedures', 'product-editor.md'),
      '---\nid: product-editor\ntitle: What the editor is\nwhen: editor, paste tables\nspec: editor\n---\nGenerated: recollector spec editor\n');
    const briefed = runCmd(root, ['brief', 'editor', 'paste', 'tables']).stdout;
    assert.match(briefed, /\[PROCEDURE\] product-editor[\s\S]*- Paste keeps tables \[paste-keeps-tables, lead's call, test: tests\/paste.test.mjs\]/);
    assert.match(briefed, /\(all of it: recollector spec editor\)/);
    assert.match(runCmd(root, ['now']).stdout, /- product-editor: What the editor is — generated: recollector spec editor/);
  });

  it('decide --into writes the rule into the playbook step it governs, with the time and cite of the words', () => {
    git(root, ['init', '-q']);
    runCmd(root, ['init']);
    const cite = /recorded (\S+)/.exec(runCmd(root, ['word', 'never deploy on a Friday']).stdout)[1];
    runCmd(root, ['procedure', '--title', 'Deploy', '--body', '1. Build it.\n2. Ship it.']);
    const out = runCmd(root, ['decide', 'Never deploy on a Friday', '--words', cite, '--into', 'deploy:2']).stdout;
    assert.match(out, /HOME: written into deploy:2/);
    const page = readFileSync(join(root, 'records', 'procedures', 'deploy.md'), 'utf8');
    assert.match(page, new RegExp(`2\\. Ship it\\. Never deploy on a Friday \\(\\d+ [A-Z][a-z]{2} \\d{2}:\\d{2}, ${cite}\\)\\.`));
    assert.match(page, new RegExp(`^words: .*${cite}`, 'm'));
    assert.match(readFileSync(join(root, 'records', 'decisions', 'never-deploy-on-a-friday.md'), 'utf8'), /^home: deploy:2$/m);
    runCmd(root, ['decide', '--name', 'never-deploy-on-a-friday', '--into', 'deploy:2']);
    assert.equal(readFileSync(join(root, 'records', 'procedures', 'deploy.md'), 'utf8').split('Never deploy on a Friday').length, 2);
    assert.match(runCmd(root, ['health', '--quick']).stdout, /ok\s+live rules with no home[^\n]*: 0/);
    assert.match(runCmd(root, ['decide', '--name', 'never-deploy-on-a-friday', 'Never deploy on a Friday or a holiday']).stdout, /HOME: rewritten in deploy:2/);
    assert.match(readFileSync(join(root, 'records', 'procedures', 'deploy.md'), 'utf8'), /Ship it\. Never deploy on a Friday or a holiday \(/);
    runCmd(root, ['decide', 'Roll back first', '--words', cite, '--into', 'deploy']);
    assert.match(readFileSync(join(root, 'records', 'procedures', 'deploy.md'), 'utf8'), /\n3\. Roll back first \(/);
    runCmd(root, ['decide', 'The site serves one page', '--words', cite, '--into', 'charter']);
    assert.match(readFileSync(join(root, 'records', 'fundamentals.md'), 'utf8'), /^- The site serves one page\.$/m);
    runCmd(root, ['procedure', '--title', 'Long', '--body', Array.from({length: 12}, (_, i) => `${i + 1}. Step.`).join('\n')]);
    assert.match(runCmd(root, ['decide', 'A thirteenth', '--words', cite, '--into', 'long'], true).stderr, /name the step this rule changes/);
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
    runCmd(root, ['item', 'done', 'ship-the-fix', '--outcome', 'on main', '--proof', `commit:${sha.slice(0, 12)}@main`]);
    writeFileSync(join(root, 'red.log'), 'ok 1\nnot ok 2 - broken\n# fail 1\n');
    writeFileSync(join(root, 'green.log'), 'ok 1\n# pass 1\n# fail 0\n');
    assert.match(runCmd(root, ['item', 'done', 'run-the-suite', '--proof', `run:${join(root, 'red.log')}`], true).stderr, /the log says "not ok/);
    runCmd(root, ['item', 'done', 'run-the-suite', '--proof', `run:${join(root, 'green.log')}`]);
    const landed = readFileSync(join(root, 'records', 'lanes', 'landed.tsv'), 'utf8');
    assert.match(landed, new RegExp(`Ship the fix\\ton main\\tcommit:${sha.slice(0, 12)}@main`));
    assert.match(runCmd(root, ['health', '--quick']).stdout, /ok\s+work done in a day with no proof the tool checked[^\n]*: 0/);
    runCmd(root, ['item', 'open', '--title', 'Said done']);
    runCmd(root, ['item', 'done', 'said-done', '--outcome', 'trust me']);
    assert.match(runCmd(root, ['health', '--quick']).stdout, /OVER\s+work done in a day with no proof the tool checked[^\n]*: 1/);
  });

  it('reads a plain no, a restated meaning and a never-again ask as corrections, and not a plain status ask', async () => {
    const {isCorrection} = await import('./recollector.mjs');
    for (const t of ['no but you have to think of how this can be universal', 'I mean this for the whole system, now and always',
      'we need a new procedure to avoid this happening ever', 'I said one tool per job']) assert.equal(isCorrection(t), true, t);
    for (const t of ['how are we going on our goals?', 'no rush, finish the tests first', 'cool, collaborate with the other lead']) assert.equal(isCorrection(t), false, t);
  });

  it('health says when no hook has run on this clone in a day, and is quiet once the start hook runs', () => {
    git(root, ['init', '-q']);
    runCmd(root, ['init']);
    assert.match(runCmd(root, ['health', '--quick']).stdout, /OVER\s+hooks that have not run on this machine in a day[^\n]*: 1/);
    runCmd(root, ['hook', 'start'], false, {}, JSON.stringify({source: 'startup'}));
    assert.match(runCmd(root, ['health', '--quick']).stdout, /ok\s+hooks that have not run on this machine in a day[^\n]*: 0/);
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

  it('health names each measure past its limit with the command that clears it', () => {
    runCmd(root, ['init']);
    runCmd(root, ['procedure', '--title', 'Long job', '--body', Array.from({length: 13}, (_, i) => `${i + 1}. Step ${i + 1}.`).join('\n')]);
    const out = runCmd(root, ['health', '--quick']).stdout;
    assert.match(out, /OVER\s+playbooks over twelve steps: 1 \(limit 0\)\n\s+-> move mechanical steps into the tool: long-job/);
    assert.match(out, /health: \d+ of \d+ over their limit/);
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
    const said = runCmd(root, ['word', 'ship the encoder with efforts seven to nine at full quality, nothing pushed out']).stdout;
    const cite = /recorded (\S+)/.exec(said)[1];
    runCmd(root, ['lane', 'enc', '--name', 'The encoder', '--match', 'encoder|effort', '--mine']);
    runCmd(root, ['lane', 'enc', '--goal', cite, '--excerpt', 'efforts seven to nine at full quality']);
    runCmd(root, ['lane', 'enc', '--goal', cite, '--excerpt', 'words they never said'], true);
    runCmd(root, ['item', 'open', '--title', 'Gate the effort 8 fold', '--lane', 'enc', '--holder', 'IG2', '--next', 'bank it']);
    runCmd(root, ['item', 'open', '--title', 'Audit against the reference', '--lane', 'enc', '--status', 'queued', '--order', '1']);
    runCmd(root, ['item', 'open', '--title', 'Another lane entirely']);
    const cfgPath = join(root, 'records', 'config.json');
    writeFileSync(cfgPath, JSON.stringify({...JSON.parse(readFileSync(cfgPath, 'utf8')), journal: [{match: String.raw`\S*mail-send[\w-]*\.sh\s+"([^"]+)"\s+mail/([\w-]+)/`, say: 'mail to $2: $1'}]}));
    runCmd(root, ['hook', 'tool'], false, {}, JSON.stringify({tool_input: {command: './mail-send.sh "wave 2 tip" mail/ig5/x.md=/dev/null'}}));
    let board = runCmd(root, ['board']).stdout;
    assert.match(board, /THE OWNER'S GOAL WORDS/);
    assert.match(board, /"\.\.\.efforts seven to nine at full quality\.\.\."/);
    assert.match(board, /IN FLIGHT \(1\):\n- Gate the effort 8 fold \| IG2 \| next: bank it/);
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
    runCmd(root, ['lane', 'enc', '--name', 'The encoder', '--match', 'encoder', '--mine']);
    runCmd(root, ['hook', 'prompt'], false, {}, JSON.stringify({prompt: 'the encoder must keep effort nine'}));
    runCmd(root, ['word', '--lane', 'web', 'check the encoder reports in the database']);
    const words = readFileSync(join(root, 'records', 'words', readdirSync(join(root, 'records', 'words')).find(f => f.endsWith('.md'))), 'utf8');
    assert.match(words, /lane: enc\n[\s\S]*the encoder must keep effort nine/);
    const board = runCmd(root, ['board']).stdout;
    assert.match(board, /NEWEST WORDS ON THIS LANE[\s\S]*the encoder must keep effort nine/);
    assert.doesNotMatch(board, /check the encoder reports/);
  });

  it('item answers with the person words on that item', () => {
    runCmd(root, ['init']);
    runCmd(root, ['word', 'the importer must never drop a file, ship it tonight']);
    const out = runCmd(root, ['item', 'open', 'Speed up the importer']).stdout;
    assert.match(out, /SAID/);
    assert.match(out, /never drop a file/);
  });

  it('word looks up every name the records already use, with no keyword list', () => {
    runCmd(root, ['init']);
    writeFileSync(join(root, 'HANDOFF.md'), '# Handoff\n\n- Workers run on Quartz through the Quartz CLI, model quartz-high. Quartz commits after each step.\n');
    runCmd(root, ['item', 'open', 'Speed up the importer', '--holder', 'Quartz']);
    const out = runCmd(root, ['word', 'start two quartz workers on the new key']).stdout;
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
    assert.match(runCmd(root, ['brief', 'send a packet']).stdout, /\[PROCEDURE\] send-a-packet/);
    assert.match(runCmd(root, ['brief', 'file a return']).stdout, /\[PROCEDURE\] file-a-return/);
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
    assert.match(agents1, /after any reset of your context, run `recollector now` and read it whole/i);
    assert.equal(readFileSync(join(root, 'CLAUDE.md'), 'utf8'), '@AGENTS.md\n', 'init writes a CLAUDE.md that imports AGENTS.md');
    assert.match(agents1, /recollector brief <the task>/);
    assert.match(agents1, /recollector brief <your question>/);
    for (const cmd of ['`word`', '`note`', '`item`', '`procedure`']) assert.ok(agents1.includes(cmd), `agent guide names ${cmd}`);
    assert.match(agents1, /Only the user's own recorded words count as their approval/);
    assert.match(agents1, /loose ends/);

    // Editing HANDOFF.md is preserved on re-init, and the tool never parses or ranks HANDOFF.md
    writeFileSync(join(root, 'HANDOFF.md'), handoff1 + '\nUnique token: xyzzy-handoff-only\n');

    runCmd(root, ['init']);
    assert.equal(readFileSync(join(root, 'AGENTS.md'), 'utf8'), agents1);
    assert.match(readFileSync(join(root, 'HANDOFF.md'), 'utf8'), /xyzzy-handoff-only/);
    assert.match(runCmd(root, ['brief', 'xyzzy-handoff-only']).stdout, /0 live matches/);

    // Mail refuses until enabled
    assert.match(runCmd(root, ['mail', 'list', 'lead'], true).stderr, /Enable mail/);

    // Enabling --mail updates config, writes mail guard workflow, and updates AGENTS.md without disturbing other text
    runCmd(root, ['init', '--mail']);
    const cfgMail = JSON.parse(readFileSync(join(root, 'records', 'config.json'), 'utf8'));
    assert.equal(cfgMail.mail.enabled, true);
    const wfPath = join(root, '.github', 'workflows', 'recollector-mail-guard.yml');
    assert.ok(existsSync(wfPath));
    assert.match(readFileSync(wfPath, 'utf8'), /mail check --write-alerts/);
    const agentsMail = readFileSync(join(root, 'AGENTS.md'), 'utf8');
    assert.ok(agentsMail.startsWith('# Workspace rules\n\nKeep notes clear.\n'));
    assert.match(agentsMail, /recollector mail/);
  });

  it('records verbatim owner words using the clock and refuses invented times', () => {
    runCmd(root, ['init']);
    const res = runCmd(root, ['word', '--tags', 'pricing, billing', 'keep free tier unlimited']);
    const citeMatch = /recorded (\d{4}-\d{2}-\d{2}#w-\d{8}-[a-z0-9]+)/.exec(res.stdout);
    assert.ok(citeMatch, `expected citation in stdout: ${res.stdout}`);
    const date = citeMatch[1].split('#')[0];
    const wordsFile = readFileSync(join(root, 'records', 'words', `${date}.md`), 'utf8');
    assert.match(wordsFile, /^---\ndate: \d{4}-\d{2}-\d{2}\n---/);
    assert.match(wordsFile, /> keep free tier unlimited/);
    assert.match(wordsFile, /tags: pricing, billing/);

    const res2 = runCmd(root, ['word', 'charge for sync only']);
    const cite2 = /recorded (\S+)/.exec(res2.stdout)[1];
    assert.notEqual(cite2, citeMatch[1], 'each quote receives a distinct citation');
    assert.ok(cite2.startsWith(`${date}#w-`));
    const updated = readFileSync(join(root, 'records', 'words', `${date}.md`), 'utf8');
    assert.match(updated, /> keep free tier unlimited/);
    assert.match(updated, /> charge for sync only/);

    for (const bad of [['--time', '2026-11-28 12:00 UTC'], ['--date', '2026-01-01'], ['--updated', '2026-01-01']]) {
      assert.match(runCmd(root, ['word', ...bad, 'nope'], true).stderr, /Refused/);
    }
  });

  it('keeps abridged quotes and flag text verbatim and warns about an identical quote', () => {
    assert.match(runCmd(root, ['word', '--help']).stdout, /use \.\.\. where you cut/);
    const quoted = ['word', '--context', 'editorial guide', 'keep', '--verbose', 'out', '... end with --quiet'];
    const first = runCmd(root, quoted).stdout.match(/recorded (\S+)/)[1];
    assert.match(runCmd(root, quoted).stderr, /quote already recorded/);
    runCmd(root, ['word', '--', '--date is an example']);
    const [day] = first.split('#');
    const words = readFileSync(join(root, 'records', 'words', `${day}.md`), 'utf8');
    assert.equal(words.match(/> keep --verbose out \.\.\. end with --quiet/g).length, 2);
    assert.match(words, /> --date is an example/);
    assert.match(runCmd(root, ['check']).stdout, /duplicate quote/);
  });

  it('creates and supersedes quoted decisions and refuses invented timestamps', () => {
    mkdirSync(join(root, 'records'), {recursive: true});
    writeFileSync(join(root, 'records', 'config.json'), JSON.stringify({areas: ['general', 'policy'], timezone: 'UTC'}));
    const cite1 = runCmd(root, ['word', 'publish weekly on Fridays']).stdout.match(/recorded (\S+)/)[1];
    const cite2 = runCmd(root, ['word', 'publish twice weekly on Tuesdays and Fridays']).stdout.match(/recorded (\S+)/)[1];

    const invented = runCmd(root, ['decide', 'New rule', '--area', 'policy', '--words', '2026-01-01#w-20260101-99'], true);
    assert.match(invented.stderr, /no recorded words have the cite 2026-01-01#w-20260101-99/);
    const missing = runCmd(root, ['decide', 'New rule', '--area', 'policy', '--words', cite1, '--supersedes', 'missing']);
    assert.match(missing.stderr, /no decision missing to supersede/);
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
    const brief = runCmd(root, ['brief', 'schedule']).stdout;
    assert.match(brief, /Twice weekly schedule \[cadence-v2/);
    assert.doesNotMatch(brief, /Weekly Friday schedule \[cadence-v1/);
    assert.match(runCmd(root, ['brief', '--all', 'schedule']).stdout, /Weekly Friday schedule \[cadence-v1, superseded/);
  });

  it('opens, moves, and closes work items with holder, status, and log checks', () => {
    runCmd(root, ['init']);
    runCmd(root, ['item', 'open', 'Prepare budget']);
    assert.match(readFileSync(join(root, 'records', 'work', 'prepare-budget.md'), 'utf8'), /status: open/);
    runCmd(root, ['item', 'update', 'prepare-budget', '--status', 'In copyedit']);
    assert.match(runCmd(root, ['now', '--full']).stdout, /In copyedit[\s\S]*Prepare budget/);
    // Closing removes the item: Git keeps its history, the records keep what is live.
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
    const cite = runCmd(root, ['word', '--tags', 'widgets', 'widgets must stay lightweight']).stdout.match(/recorded (\S+)/)[1];
    runCmd(root, ['decide', 'General defaults', '--area', 'ops', '--name', 'old-body', '--words', cite, '--body', 'General notes mentioning widgets in passing.']);
    runCmd(root, ['decide', 'Widgets layout legacy', '--area', 'product', '--name', 'older-live-widgets', '--words', cite, '--topics', 'widgets']);
    runCmd(root, ['decide', 'Widgets layout v1', '--area', 'product', '--name', 'old-title', '--words', cite, '--topics', 'widgets']);
    // Imported Markdown may carry historical dates. CLI timestamps always come from its clock.
    for (const id of ['old-body', 'older-live-widgets', 'old-title']) {
      const file = join(root, 'records', 'decisions', `${id}.md`);
      writeFileSync(file, readFileSync(file, 'utf8').replace(/^updated: .*$/m, 'updated: 2020-01-01 12:00 UTC'));
    }
    runCmd(root, ['decide', 'Widgets layout v2', '--area', 'product', '--name', 'new-title', '--words', cite, '--topics', 'widgets', '--supersedes', 'old-title']);
    runCmd(root, ['decide', 'Widgets popups declined', '--area', 'product', '--name', 'no-widget-popups', '--words', cite, '--topics', 'widgets', '--body', 'Popups distract readers.']);

    const out = runCmd(root, ['brief', 'widgets']).stdout;
    const lines = out.trim().split('\n');
    const newIdx = lines.findIndex(l => l.includes('[new-title,'));
    const olderIdx = lines.findIndex(l => l.includes('[older-live-widgets,'));
    const bodyIdx = lines.findIndex(l => l.includes('[old-body,'));
    assert.ok(newIdx > 0 && newIdx < olderIdx, `recent decision should lead:\n${out}`);
    assert.ok(olderIdx < bodyIdx, `title/topics should outrank body:\n${out}`);
    assert.match(out, /Widgets popups declined \[no-widget-popups,/);
    assert.match(out, /\[LOG vendor\] vendor-alpha/);
    assert.doesNotMatch(out, /\[old-title,/, 'superseded decisions need --all');
    assert.match(runCmd(root, ['brief', '--all', 'widgets']).stdout, /\[old-title, superseded,/);

    for (let i = 0; i < 30; i++) {
      writeFileSync(join(root, 'records', 'work', `flood-${i}.md`), `---\ntitle: Flood item ${i}\nholder: bot\ntags: flood\n---\n`);
    }
    const flood = runCmd(root, ['brief', 'flood']).stdout;
    assert.match(flood, /30 live matches; showing 24/);
    assert.equal(flood.split('\n').filter(l => l.startsWith('[WORK ')).length, 24);
  });

  it('lists loose ends in now: untouched running work, unmerged branches and uncited words', () => {
    runCmd(root, ['init', '--config']);
    git(root, ['init', '-q', '-b', 'main']);
    git(root, ['-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-q', '--allow-empty', '-m', 'base']);
    git(root, ['branch', 'side']);
    git(root, ['checkout', '-q', 'side']);
    git(root, ['-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-q', '--allow-empty', '-m', 'side work']);
    git(root, ['checkout', '-q', 'main']);
    const cfgPath = join(root, 'records', 'config.json');
    const cfg = JSON.parse(readFileSync(cfgPath, 'utf8'));
    writeFileSync(cfgPath, JSON.stringify({...cfg, mainBranches: ['main'], looseAfterHours: 12}, null, 2));
    const cited = /recorded (\S+)/.exec(runCmd(root, ['word', 'ship the small page']).stdout)[1];
    runCmd(root, ['word', 'an idea nobody wrote down']);
    runCmd(root, ['item', 'open', '--name', 'page', '--title', 'Small page', '--status', 'running', '--holder', 'ann', '--branch', 'side', '--note', `from ${cited}`]);
    runCmd(root, ['item', 'open', '--name', 'old', '--title', 'Old lane', '--status', 'running', '--holder', 'bo']);
    const oldPath = join(root, 'records', 'work', 'old.md');
    writeFileSync(oldPath, readFileSync(oldPath, 'utf8').replace(/^updated: .*$/m, 'updated: 2020-01-01 09:00 UTC'));
    const out = runCmd(root, ['now', '--full']).stdout;
    assert.match(out, /LOOSE ENDS/);
    assert.match(out, /unmerged: side \(page, running\)/);
    assert.match(out, /untouched \d+h: old \[bo\]/);
    assert.match(out, /uncited word .*an idea nobody wrote down/);
    assert.doesNotMatch(out, /uncited word .*ship the small page/);
    git(root, ['merge', '-q', '--ff-only', 'side']);
    assert.doesNotMatch(runCmd(root, ['now', '--full']).stdout, /unmerged: side/);
    runCmd(root, ['item', 'update', 'page', '--branch', 'not-here']);
    assert.match(runCmd(root, ['now', '--full']).stdout, /not checked: 1 named branch not fetched here/);
  });

  it("brief prints the user's past words on a topic before anyone asks again", () => {
    runCmd(root, ['init']);
    runCmd(root, ['word', 'the store name is Acme Audio Converter']);
    runCmd(root, ['word', 'ship the small page']);
    const out = runCmd(root, ['brief', 'acme', 'name']).stdout;
    assert.match(out, /Acme Audio Converter/);
    assert.doesNotMatch(out, /small page/);
    assert.match(runCmd(root, ['brief', 'quest']).stdout, /\(0 live matches/);
  });

  it('lists inputs nobody assessed and work parked without the user\'s word', () => {
    runCmd(root, ['init', '--config']);
    const cfgPath = join(root, 'records', 'config.json');
    const cfg = JSON.parse(readFileSync(cfgPath, 'utf8'));
    writeFileSync(cfgPath, JSON.stringify({...cfg, inputs: [{dir: 'returns', label: 'return'}], inputsWithinDays: 3}, null, 2));
    const today = new Date().toISOString().slice(0, 10).replace(/-/g, '');
    for (const name of [`research-${today}`, `labs-${today}`, 'old-report-20200101']) mkdirSync(join(root, 'returns', name), {recursive: true});
    runCmd(root, ['item', 'open', '--name', 'labs', '--title', 'Lab ideas', '--status', 'running', '--holder', 'ann', '--note', `from returns/labs-${today}`]);
    const word = /recorded (\S+)/.exec(runCmd(root, ['word', 'park the headset app']).stdout)[1];
    runCmd(root, ['item', 'open', '--name', 'headset', '--title', 'Headset app', '--status', 'parked', '--holder', 'ann', '--note', `parked by ${word}`]);
    runCmd(root, ['item', 'open', '--name', 'quiet', '--title', 'Quietly parked', '--status', 'parked', '--holder', 'bo']);
    const out = runCmd(root, ['now', '--full']).stdout;
    assert.match(out, new RegExp(`unassessed return: returns/research-${today}`));
    assert.doesNotMatch(out, /unassessed return: returns\/labs-/);
    assert.doesNotMatch(out, /old-report-20200101/);
    assert.match(out, /parked without the user's word: 1 item .*e\.g\. quiet/);
  });

  it('prints the restart sections, checks faults, and renders live work and procedures', () => {
    runCmd(root, ['init']);
    writeFileSync(join(root, 'HANDOFF.md'), '# Handoff\n\nThe newsletter is ready for review.\n');
    const cite = runCmd(root, ['word', '--tags', 'launch', 'publish only after final review']).stdout.match(/recorded (\S+)/)[1];
    runCmd(root, ['decide', 'Publish only after review', '--name', 'review-first', '--words', cite, '--pin']);
    runCmd(root, ['decide', 'Old schedule rule', '--name', 'old-rule', '--words', cite]);
    runCmd(root, ['decide', 'Use the reviewed schedule', '--name', 'new-rule', '--words', cite, '--supersedes', 'old-rule']);
    runCmd(root, ['procedure', '--name', 'send-newsletter', '--title', 'Send newsletter', '--when', 'sending the weekly issue', '--body', '1. Proofread.\n2. Publish.']);
    runCmd(root, ['item', 'open', '--name', 'w1', '--title', 'Approve announcement', '--status', 'waiting on the owner', '--holder', 'owner', '--next', 'approve draft']);
    runCmd(root, ['item', 'open', '--name', 'b1', '--title', 'Calendar sync outage', '--status', 'blocked', '--holder', 'ops', '--next', 'switch feed']);
    runCmd(root, ['item', 'open', '--name', 'r1', '--title', 'Draft Q4 roadmap', '--status', 'running', '--holder', 'alice', '--next', 'gather notes']);
    runCmd(root, ['item', 'open', '--name', 'd1', '--title', 'Old task', '--status', 'running', '--holder', 'bob']);
    runCmd(root, ['item', 'done', 'd1', '--outcome', 'completed']);

    const out = runCmd(root, ['now', '--full']).stdout;
    const headers = ['QUEUE (', 'HANDOFF (HANDOFF.md, read whole):', 'STANDING (', 'DECIDED (2 live:', 'WAITING ON THE OWNER', 'BLOCKED', 'RUNNING BY HOLDER', 'OWNER WORDS ('];
    let last = -1;
    for (const header of headers) {
      const at = out.indexOf(header);
      assert.ok(at > last, `${header} should follow the previous section:\n${out}`);
      last = at;
    }
    assert.match(out, /The newsletter is ready for review/);
    assert.match(out, /publish only after final review/);
    assert.match(out, /Publish only after review/);
    assert.match(runCmd(root, ['check']).stdout, /0 warning\(s\)/);

    runCmd(root, ['render']);
    const workView = readFileSync(join(root, 'docs', 'open-work.md'), 'utf8');
    const procView = readFileSync(join(root, 'docs', 'procedures.md'), 'utf8');
    assert.ok(workView.startsWith('<!-- Generated by recollector render'));
    assert.ok(procView.startsWith('<!-- Generated by recollector render'));
    assert.match(workView, /Draft Q4 roadmap/);
    assert.doesNotMatch(workView, /Old task/);
    assert.match(procView, /Send newsletter/);
    assert.match(procView, /sending the weekly issue/);
    assert.ok(!existsSync(join(root, 'docs', 'intent.md')), 'decisions are read directly, not rendered as intent');
    runCmd(root, ['render', '--check']);
    writeFileSync(join(root, 'docs', 'open-work.md'), workView + '\nhand edit\n');
    runCmd(root, ['render', '--check'], true);
    writeFileSync(join(root, 'records', 'work', 'broken.md'), '---\nid: broken\ntitle missing a colon\n---\nbody\n');
    assert.match(runCmd(root, ['check', '--strict']).stdout, /WARN:.*malformed front matter/);
  });

  it('prints decisions before task procedures, skips path warnings, and shows pinned decisions in now', () => {
    runCmd(root, ['init']);
    mkdirSync(join(root, 'scripts'), {recursive: true});
    writeFileSync(join(root, 'scripts', 'publish.sh'), '#!/bin/sh\necho ok\n');

    const w = runCmd(root, ['word', '--tags', 'release', 'always run the publish script before shipping']);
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
      'procedure', '--name', 'publish-package',
      '--title', 'Publish a package',
      '--when', 'publishing a package, cutting a release, shipping a new version',
      '--words', cite, '--tags', 'publish, package, release',
      '--body', '1. Run `bash scripts/publish.sh`.\n2. Run `node scripts/missing-helper.mjs`.',
    ]);

    assert.match(runCmd(root, ['procedure', '--title', 'Bad', '--when', 'testing', '--updated', '2026-01-01'], true).stderr, /Refused/);
    assert.match(runCmd(root, ['procedure', '--title', 'Check a draft', '--body', '1. Read the draft.', '--words', '2026-01-01#w-20260101-99'], true).stderr, /no recorded words have the cite/);
    assert.match(runCmd(root, ['procedure', '--title', 'Missing steps'], true).stderr, /--body is required/);

    // Relevant decisions precede the ranked task results. The first procedure prints in full.
    const actionBrief = runCmd(root, ['brief', 'publish', 'package']);
    const aLines = actionBrief.stdout.trim().split('\n');
    const iProc = aLines.findIndex(l => l.startsWith('[PROCEDURE]') && l.includes('publish-package'));
    const iDecision = aLines.findIndex(l => l.includes('[publish-policy,'));
    const iWork = aLines.findIndex(l => l.startsWith('[WORK running]') && l.includes('publish-v1'));
    assert.ok(iDecision > 0 && iProc > iDecision && iWork > iProc, `expected decisions, procedure, then work:\n${actionBrief.stdout}`);
    assert.ok(aLines.filter(l => l.startsWith('['))[0].startsWith('[PROCEDURE]'));
    assert.match(actionBrief.stdout, /1\. Run .*publish\.sh[^\n]*\n  2\. Run .*missing-helper\.mjs/);

    const howBrief = runCmd(root, ['brief', 'how', 'to', 'publish', 'a', 'package']);
    assert.ok(howBrief.stdout.split('\n').filter(l => l.startsWith('['))[0].startsWith('[PROCEDURE]'));

    // Pinned decisions are standing facts, before the waiting-work summary.
    const nowRes = runCmd(root, ['now', '--full']);
    const iPrin = nowRes.stdout.indexOf('STANDING (');
    const iWait = nowRes.stdout.indexOf('WAITING ON THE OWNER');
    assert.ok(iPrin > 0 && iPrin < iWait, `expected standing decisions before waiting work:\n${nowRes.stdout}`);
    assert.ok(nowRes.stdout.includes('Keep the system minimal'));

    assert.doesNotMatch(runCmd(root, ['check', '--strict']).stdout, /missing-helper\.mjs|scripts\/publish\.sh/);
    runCmd(root, ['procedure', 'update', 'publish-package', '--body', '1. Run `bash scripts/publish.sh`.']);
    assert.doesNotMatch(runCmd(root, ['brief', 'publish', 'package']).stdout, /missing-helper/);

    runCmd(root, ['procedure', '--title', 'Start a job', '--when', 'start a job', '--body', '1. Send the job brief.']);
    runCmd(root, ['procedure', '--title', 'Start of a session', '--when', 'start, session start', '--body', '1. Read the handoff.']);
    const start = runCmd(root, ['brief', 'start']).stdout;
    assert.match(start.split('\n')[1], /\[PROCEDURE\] start-of-a-session/);
    assert.match(start, /1\. Read the handoff/);
    assert.doesNotMatch(start, /1\. Send the job brief/);
  });

  it('preserves decision and procedure fields, quotes and body across updates', () => {
    runCmd(root, ['init']);
    const cite = runCmd(root, ['word', 'Keep the original draft.']).stdout.match(/recorded (\S+)/)[1];
    runCmd(root, ['decide', 'Draft rules', '--words', cite, '--topics', 'drafting', '--body', '- Original draft.']);
    runCmd(root, ['procedure', '--title', 'Read a draft', '--when', 'read draft', '--body', '-', '--words', cite], false, {}, '1. Read.\n2. Reply.\n');
    for (const [command, id, folder, flags] of [
      ['decide', 'draft-rules', 'decisions', ['--topics', 'editorial']],
      ['procedure', 'read-a-draft', 'procedures', ['--update', '--when', 'review draft']],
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
    assert.equal(parseFrontMatter(readFileSync(file, 'utf8')).body.trim(), '- Replaced draft.');
  });

  it('notes words without changing quotes, and settled prints the pinned decisions until a newer one supersedes them', () => {
    runCmd(root, ['init']);
    const first = runCmd(root, ['word', 'Publish the digest every Friday.']).stdout.match(/recorded (\S+)/)[1];
    runCmd(root, ['note', first, 'Friday is the digest day']);
    runCmd(root, ['decide', 'Friday is the digest day', '--words', first, '--pin', '--name', 'digest-day']);
    assert.match(runCmd(root, ['settled']).stdout, /Friday is the digest day/);
    assert.doesNotMatch(runCmd(root, ['now', '--full']).stdout, /uncited word .*Publish the digest every Friday/);
    const second = runCmd(root, ['word', 'Publish the digest every Tuesday.']).stdout.match(/recorded (\S+)/)[1];
    runCmd(root, ['decide', 'Tuesday is the digest day', '--words', second, '--pin', '--supersedes', 'digest-day']);
    const settled = runCmd(root, ['settled']).stdout;
    assert.match(settled, /Tuesday is the digest day/);
    assert.doesNotMatch(settled, /Friday is the digest day/);
    const words = readFileSync(join(root, 'records', 'words', `${first.split('#')[0]}.md`), 'utf8');
    assert.match(words, /> Publish the digest every Friday\./);
    assert.match(words, /> Publish the digest every Tuesday\./);
    assert.match(runCmd(root, ['note', '2020-01-01#missing', 'Missing word'], true).stderr, /word not found/);
  });

  it('reads BOM, empty headers, and CRLF and renders around a source that cannot be read', () => {
    assert.equal(parseFrontMatter('---\n---\nBody\n').body, 'Body\n');
    assert.equal(parseFrontMatter('\uFEFF---\r\ntitle: Draft\r\n---  \r\n').meta.title, 'Draft');
    writeFileSync(join(root, 'AGENTS.md'), '# Workspace\r\n\r\nKeep these words.\r\n');
    runCmd(root, ['init']);
    assert.match(readFileSync(join(root, 'AGENTS.md'), 'utf8'), /Keep these words\.\r\n\r\n<!-- recollector:start -->\r\n/);
    runCmd(root, ['item', 'open', 'Review draft']);
    runCmd(root, ['render']);
    const viewPath = join(root, 'docs', 'open-work.md');
    const previous = readFileSync(viewPath, 'utf8').replace(/\n/g, '\r\n');
    writeFileSync(viewPath, previous);
    runCmd(root, ['render', '--check']);
    writeFileSync(join(root, 'records', 'work', 'broken.md'), '---\nnot a field\n---\nKeep this.\n');
    // A record that does not parse is named and left out, and the views keep every other record.
    const skip = runCmd(root, ['render']);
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
    runCmd(root, ['word', 'Use punctuation in the title.']);
    assert.match(runCmd(root, ['brief', '送信']).stdout, /記事を送信/);
    assert.match(runCmd(root, ['brief', 'документ']).stdout, /Отправить документ/);
    assert.match(runCmd(root, ['brief', 'E\u0301diter']).stdout, /Éditer le fichier/);
    assert.match(runCmd(root, ['brief', 'the', 'punctuation.']).stdout, /\[WORDS\]/);
    assert.doesNotMatch(runCmd(root, ['brief', 'it']).stdout, /Éditer/);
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
    runCmd(root, ['render']);
    assert.match(readFileSync(join(root, 'notes', 'open-work.md'), 'utf8'), /Rebuild the index/);
    const brief = runCmd(root, ['brief', '--full', 'Rebuilt the news index']).stdout;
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
      agent(root, ['word', `Quote ${id}`]),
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

    // Write config + all four record types as plain files with NO CLI calls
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

    // Commit a plain mail file onto the orphan mail branch with plain Git commands (NO recollector mail send)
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

    // CLI reads, checks, renders, and acts on all plain-file records and mail seamlessly
    assert.match(runCmd(workspace, ['check']).stdout, /running item\(s\) silent.*draft-friday-brief/);
    const briefAction = runCmd(workspace, ['brief', 'compile', 'weekly', 'brief']).stdout;
    assert.match(briefAction.split('\n').filter(l => l.startsWith('['))[0], /\[PROCEDURE\].*compile-weekly-brief/);
    const briefTopic = runCmd(workspace, ['brief', 'weekly', 'brief']).stdout;
    assert.match(briefTopic, /Weekly brief stays under one page \[one-page-brief/);
    assert.match(briefTopic, /\[WORDS\].*2026-11-28#w-20261128-01/);
    assert.match(runCmd(workspace, ['now', '--full']).stdout, /Draft Friday editorial brief.*editor-bot/);
    runCmd(workspace, ['render']);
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

    // Send 8 messages across two inboxes using CLI plumbing (zero worktree changes)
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

    // Mail branch is an orphan apart from main
    let unrelated = false;
    try { git(bare, ['merge-base', 'main', 'mail']); } catch { unrelated = true; }
    assert.equal(unrelated, true, 'mail branch must be an orphan branch');

    // List, --since, read, and done
    assert.ok(runCmd(agentB, ['mail', 'list', 'agent-b']).stdout.includes(sentPaths[0]));
    assert.match(runCmd(agentB, ['mail', 'list', 'agent-b', '--since', '20990101T000000Z']).stdout, /\(no mail\)/);
    assert.equal(mailBody(runCmd(agentB, ['mail', 'read', sentPaths[0]]).stdout), '# Note 1\n\nBody of message 1.\n');

    // Move 2 messages to done/ (renames must NEVER trigger wipe alarm)
    runCmd(agentB, ['mail', 'done', sentPaths[0]]);
    runCmd(agentB, ['mail', 'done', sentPaths[1]]);
    assert.match(runCmd(agentB, ['mail', 'check']).stdout, /0 alerts/);

    // 1. Intentional cleanup removes done messages and logs mail/CLEANUPS.md -> 0 alerts
    const cleanRes = runCmd(agentB, ['mail', 'clean', '--done', '--who', 'agent-b', '--why', 'weekly tidy']);
    assert.match(cleanRes.stdout, /cleaned 2 mail file\(s\) and logged to mail\/CLEANUPS\.md/);
    assert.match(runCmd(agentB, ['mail', 'read', 'mail/CLEANUPS.md']).stdout, /who: agent-b \| removed: 2 \| .*why: weekly tidy/);
    assert.match(runCmd(agentB, ['mail', 'check']).stdout, /0 alerts/);

    // Now 6 mail files remain (threshold = min(20, floor(6 * 0.25)) = 1; deleting 1 does NOT alert, deleting 4 DOES alert)
    const rogue = join(root, 'rogue');
    git(root, ['clone', '-b', 'mail', bare, rogue]);
    git(rogue, ['config', 'user.email', 'rogue@example.test']);
    git(rogue, ['config', 'user.name', 'rogue-bot']);

    // 2. Small unrecorded deletion under/at threshold (1 of 6) -> NO alert
    git(rogue, ['rm', sentPaths[2]]);
    git(rogue, ['commit', '-m', 'remove one stale note']);
    git(rogue, ['push', 'origin', 'mail']);
    assert.match(runCmd(agentB, ['mail', 'check']).stdout, /0 alerts/);

    // 3. Large unrecorded wipe (3 of 5 remaining = 60% > 25%, no CLEANUPS.md line) -> ALERT (exit code 2)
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

    // Alert is also printed FIRST by mail list and by recollector now
    const listAlert = runCmd(agentB, ['mail', 'list', 'agent-b']);
    assert.ok(listAlert.stdout.startsWith('ALERT: unrecorded mail wipe'), `expected ALERT first in mail list:\n${listAlert.stdout}`);
    const nowAlert = runCmd(agentB, ['now', '--full']);
    assert.ok(nowAlert.stdout.startsWith('ALERT: unrecorded mail wipe'), `expected ALERT first in now:\n${nowAlert.stdout}`);

    // --write-alerts writes ALERT.md into every inbox and exits 2
    const writeAlertFail = runCmd(agentB, ['mail', 'check', '--write-alerts'], true);
    assert.equal(writeAlertFail.status, 2);
    assert.match(writeAlertFail.stdout, /wrote ALERT\.md to 2 inbox\(es\): agent-b, agent-c/);
    assert.match(runCmd(agentB, ['mail', 'read', 'mail/agent-b/ALERT.md']).stdout, new RegExp(`recollector mail restore ${wipeSha}`));
    assert.match(runCmd(agentB, ['mail', 'read', 'mail/agent-c/ALERT.md']).stdout, new RegExp(`recollector mail restore ${wipeSha}`));

    // 4. Restore brings back the exact deleted files, clears ALERT.md, logs CLEANUPS.md, and clears the alarm
    const restoreRes = runCmd(agentB, ['mail', 'restore', wipeSha, '--who', 'agent-b']);
    assert.match(restoreRes.stdout, new RegExp(`restored 3 file\\(s\\) from ${wipeSha.slice(0, 10)}`));
    assert.equal(mailBody(runCmd(agentB, ['mail', 'read', sentPaths[3]]).stdout), '# Note 4\n\nBody of message 4.\n');
    assert.equal(mailBody(runCmd(agentB, ['mail', 'read', sentPaths[4]]).stdout), '# Note 5\n\nBody of message 5.\n');
    assert.equal(mailBody(runCmd(agentB, ['mail', 'read', sentPaths[5]]).stdout), '# Note 6\n\nBody of message 6.\n');
    runCmd(agentB, ['mail', 'read', 'mail/agent-b/ALERT.md'], true);
    assert.match(runCmd(agentB, ['mail', 'read', 'mail/CLEANUPS.md']).stdout, new RegExp(`restored: ${wipeSha}`));
    assert.match(runCmd(agentB, ['mail', 'check']).stdout, /0 alerts/);
    assert.ok(!runCmd(agentB, ['now', '--full']).stdout.startsWith('ALERT:'));
    assert.equal(git(agentB, ['status', '--porcelain']).trim(), '');
  });

  it('tracks live holders across item updates, mail, and mapped branches, and shows silent holders once in now', () => {
    git(root, ['init', '-q', '--initial-branch=main']);
    git(root, ['config', 'user.email', 'lead@example.test']);
    git(root, ['config', 'user.name', 'lead']);
    runCmd(root, ['init', '--mail']);
    const cfgPath = join(root, 'records', 'config.json');
    const cfg = JSON.parse(readFileSync(cfgPath, 'utf8'));
    writeFileSync(cfgPath, JSON.stringify({
      ...cfg,
      timezone: 'UTC',
      holders: {
        cadence: '2h',
        peopleCadence: '1d',
        people: ['the owner'],
        branches: ['task/{id}-*'],
        patterns: {'slow-*': '6h'},
      },
    }, null, 2));
    git(root, ['add', '.']);
    git(root, ['commit', '-q', '-m', 'base']);

    const stampHoursAgo = (h) => new Date(Date.now() - h * 3600000).toISOString().slice(0, 16).replace('T', ' ') + ' UTC';
    const setUpdated = (id, stamp) => {
      const p = join(root, 'records', 'work', `${id}.md`);
      writeFileSync(p, readFileSync(p, 'utf8').replace(/^updated: .*$/m, `updated: ${stamp}`));
    };

    // w409 holds 2 open items, last item update 3h ago (> 2h cadence -> silent)
    runCmd(root, ['item', 'open', '--name', 'job-a', '--title', 'Job A', '--status', 'running', '--holder', 'W409']);
    runCmd(root, ['item', 'open', '--name', 'job-b', '--title', 'Job B', '--status', 'queued', '--holder', 'W409']);
    setUpdated('job-a', stampHoursAgo(3));
    setUpdated('job-b', stampHoursAgo(4));

    // w410 item is 5h old, but sent mail just now -> live via mail signal
    runCmd(root, ['item', 'open', '--name', 'job-c', '--title', 'Job C', '--status', 'running', '--holder', 'W410']);
    setUpdated('job-c', stampHoursAgo(5));
    runCmd(root, ['mail', 'send', 'lead', 'checkpoint', '--from', 'w410', '--body', 'Still working.']);

    // w411 item is 5h old, but pushed to mapped branch task/w411-work just now -> live via branch signal
    runCmd(root, ['item', 'open', '--name', 'job-d', '--title', 'Job D', '--status', 'running', '--holder', 'W411']);
    setUpdated('job-d', stampHoursAgo(5));
    git(root, ['checkout', '-q', '-b', 'task/w411-work']);
    git(root, ['commit', '-q', '--allow-empty', '-m', 'push work']);
    git(root, ['checkout', '-q', 'main']);

    // Person ('the owner') updated 10h ago (< 1d peopleCadence) and pattern override ('slow-bot', 6h) updated 4h ago -> both live
    runCmd(root, ['item', 'open', '--name', 'owner-review', '--title', 'Owner review', '--status', 'running', '--holder', 'the owner']);
    setUpdated('owner-review', stampHoursAgo(10));
    runCmd(root, ['item', 'open', '--name', 'slow-job', '--title', 'Slow job', '--status', 'running', '--holder', 'slow-bot']);
    setUpdated('slow-job', stampHoursAgo(4));

    const nowOut = runCmd(root, ['now', '--full']).stdout;
    const silentLines = nowOut.split('\n').filter(l => l.includes('W409 silent'));
    assert.equal(silentLines.length, 1, `expected W409 silent once in now:\n${nowOut}`);
    assert.match(silentLines[0], /W409 silent 3h.*, holds 2: reassign its items with recollector item update <id> --holder <to>/);
    assert.doesNotMatch(nowOut, /W410 silent|W411 silent|the owner silent|slow-bot silent/);

  });

  it('unifies arrivals across words, configured mail inbox, and return Findings checklists, and tracks non-expiring ideas', () => {
    git(root, ['init', '-q', '--initial-branch=main']);
    git(root, ['config', 'user.email', 'lead@example.test']);
    git(root, ['config', 'user.name', 'lead']);
    runCmd(root, ['init', '--mail']);
    const cfgPath = join(root, 'records', 'config.json');
    const cfg = JSON.parse(readFileSync(cfgPath, 'utf8'));
    writeFileSync(cfgPath, JSON.stringify({
      ...cfg,
      timezone: 'UTC',
      looseAfterHours: 1,
      mail: {...cfg.mail, enabled: true, inbox: 'lead'},
      inputs: [{dir: 'returns', label: 'return'}],
      inputsWithinDays: 3,
    }, null, 2));

    // 1. Word cited via item --words clears uncited word
    const wCite = /recorded (\S+)/.exec(runCmd(root, ['word', 'keep every finding tracked']).stdout)[1];
    assert.match(runCmd(root, ['now', '--full']).stdout, /uncited word .*keep every finding tracked/);
    runCmd(root, ['item', 'open', '--name', 'track-findings', '--title', 'Track findings', '--words', wCite]);
    assert.doesNotMatch(runCmd(root, ['now', '--full']).stdout, /uncited word .*keep every finding tracked/);

    // 2. Mail to configured inbox stays open until cited (or moved to done)
    const sent = runCmd(root, ['mail', 'send', 'lead', 'Audit ready', '--from', 'worker1', '--body', 'Two items inside.']).stdout;
    const mailPath = /sent (mail\/[^\s]+)/.exec(sent)[1];
    runCmd(root, ['mail', 'send', 'other-box', 'Side note', '--from', 'worker1', '--body', 'Not configured inbox.']);
    let nowOut = runCmd(root, ['now', '--full']).stdout;
    assert.match(nowOut, new RegExp(`unassessed mail: ${mailPath}`));
    assert.doesNotMatch(nowOut, /other-box/);
    runCmd(root, ['item', 'update', 'track-findings', '--note', `triaged ${mailPath}`]);
    assert.doesNotMatch(runCmd(root, ['now', '--full']).stdout, new RegExp(`unassessed mail: ${mailPath}`));

    // 3. Return with Findings checklist stays open until every line is ticked by built, item id, or declined: reason
    const today = new Date().toISOString().slice(0, 10).replace(/-/g, '');
    const retName = `audit-pack-${today}`;
    mkdirSync(join(root, 'returns', retName), {recursive: true});
    runCmd(root, ['item', 'open', '--name', 'child-fix', '--title', 'Child fix item', '--status', 'queued', '--holder', 'ann']);
    runCmd(root, [
      'item', 'open', '--name', 'triage-audit', '--title', 'Triage audit return', '--status', 'running', '--holder', 'lead',
      '--note', `from returns/${retName}`,
      '--body', [
        '## Findings',
        '- [x] Fast path — built src/fast.mjs',
        '- [x] Follow-up task — child-fix',
        '- [ ] Third proposal',
      ].join('\n'),
    ]);
    nowOut = runCmd(root, ['now', '--full']).stdout;
    assert.match(nowOut, new RegExp(`open return: returns/${retName} \\(1/3 finding\\(s\\) unticked in triage-audit\\)`));

    // Ticking [x] WITHOUT built, item id, or declined: reason still keeps it open and warns in check
    const triageFile = join(root, 'records', 'work', 'triage-audit.md');
    writeFileSync(triageFile, readFileSync(triageFile, 'utf8').replace('- [ ] Third proposal', '- [x] Third proposal without resolution'));
    assert.match(runCmd(root, ['now', '--full']).stdout, new RegExp(`open return: returns/${retName}`));
    assert.match(runCmd(root, ['check']).stdout, /ticked finding needs built/);

    // Ticking [x] with declined: <reason> closes the return
    writeFileSync(triageFile, readFileSync(triageFile, 'utf8').replace('- [x] Third proposal without resolution', '- [x] Third proposal — declined: adds 8 KB'));
    assert.doesNotMatch(runCmd(root, ['now', '--full']).stdout, new RegExp(retName));

    // 4. Status idea never expires on its own, and now shows count and oldest age
    runCmd(root, ['item', 'idea', '--name', 'idea-old', '--title', 'Future spatial index']);
    runCmd(root, ['item', 'idea', '--name', 'idea-new', '--title', 'Compact header cache']);
    const oldIdeaPath = join(root, 'records', 'work', 'idea-old.md');
    const fiveDaysAgo = new Date(Date.now() - 5 * 86400000).toISOString().slice(0, 16).replace('T', ' ') + ' UTC';
    writeFileSync(oldIdeaPath, readFileSync(oldIdeaPath, 'utf8').replace(/^updated: .*$/m, `updated: ${fiveDaysAgo}`));

    nowOut = runCmd(root, ['now', '--full']).stdout;
    assert.match(nowOut, /IDEAS \(oldest 5d\) \(2\)/);
    assert.doesNotMatch(nowOut, /untouched .*idea-old/);
    assert.doesNotMatch(nowOut, /parked .*idea-old/);
  });

  it('supports --due clock times, offsets, and dates, applies holder cadence when due is absent, and keeps untouched only as fallback', () => {
    runCmd(root, ['init', '--config']);
    const cfgPath = join(root, 'records', 'config.json');
    writeFileSync(cfgPath, JSON.stringify({
      timezone: 'Australia/Perth',
      tzLabel: 'AWST',
      looseAfterHours: 12,
      holders: {
        cadence: '2h',
        peopleCadence: '1d',
        people: ['the owner'],
      },
    }, null, 2));

    // 1. +2h offset is future -> not overdue, check passes without future-timestamp warning
    runCmd(root, ['item', 'open', '--name', 'offset-item', '--title', 'Offset item', '--status', 'running', '--holder', 'ann']);
    runCmd(root, ['item', 'update', 'offset-item', '--next', 'finish benchmark', '--due', '+2h']);
    assert.match(readFileSync(join(root, 'records', 'work', 'offset-item.md'), 'utf8'), /^due: \d{4}-\d{2}-\d{2} \d{2}:\d{2} AWST$/m);
    assert.doesNotMatch(runCmd(root, ['check']).stdout, /future timestamp/);
    assert.doesNotMatch(runCmd(root, ['now', '--full']).stdout, /overdue .*offset-item/);

    // 2. Clock time in configured zone (00:00 today, unless exact midnight) and past date become overdue with age
    runCmd(root, ['item', 'open', '--name', 'clock-item', '--title', 'Clock item', '--status', 'running', '--holder', 'ann']);
    runCmd(root, ['item', 'update', 'clock-item', '--next', 'send draft', '--due', '00:00']);
    assert.match(readFileSync(join(root, 'records', 'work', 'clock-item.md'), 'utf8'), /^due: \d{4}-\d{2}-\d{2} 00:00 AWST$/m);

    runCmd(root, ['item', 'open', '--name', 'date-item', '--title', 'Date item', '--status', 'running', '--holder', 'ann']);
    runCmd(root, ['item', 'update', 'date-item', '--next', 'cut tag', '--due', '2020-01-01']);
    assert.match(readFileSync(join(root, 'records', 'work', 'date-item.md'), 'utf8'), /^due: 2020-01-01$/m);

    // 3. Running item without due gets holder's 2h cadence -> 3h old becomes overdue 1h (NOT untouched)
    const threeHoursAgo = new Date(Date.now() - 3 * 3600000);
    const awstParts = new Intl.DateTimeFormat('en-GB', {
      timeZone: 'Australia/Perth', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
    }).formatToParts(threeHoursAgo);
    const pm = Object.fromEntries(awstParts.map(p => [p.type, p.value]));
    const stamp3h = `${pm.year}-${pm.month}-${pm.day} ${pm.hour}:${pm.minute} AWST`;

    runCmd(root, ['item', 'open', '--name', 'cadence-item', '--title', 'Cadence item', '--status', 'running', '--holder', 'ann']);
    const cadFile = join(root, 'records', 'work', 'cadence-item.md');
    writeFileSync(cadFile, readFileSync(cadFile, 'utf8').replace(/^updated: .*$/m, `updated: ${stamp3h}`));

    // 4. Item with NEITHER due NOR holder (unassigned, 20h old >= 12h looseAfterHours) falls back to untouched
    const twentyHoursAgo = new Date(Date.now() - 20 * 3600000);
    const pm20 = Object.fromEntries(new Intl.DateTimeFormat('en-GB', {
      timeZone: 'Australia/Perth', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
    }).formatToParts(twentyHoursAgo).map(p => [p.type, p.value]));
    const stamp20h = `${pm20.year}-${pm20.month}-${pm20.day} ${pm20.hour}:${pm20.minute} AWST`;

    runCmd(root, ['item', 'open', '--name', 'orphan-item', '--title', 'Orphan item', '--status', 'running']);
    const orpFile = join(root, 'records', 'work', 'orphan-item.md');
    writeFileSync(orpFile, readFileSync(orpFile, 'utf8').replace(/^updated: .*$/m, `updated: ${stamp20h}`));

    const nowFull = runCmd(root, ['now', '--full']).stdout;
    assert.match(nowFull, /overdue \d+d.*: date-item \[ann\]/);
    assert.match(nowFull, /overdue 1h.*: cadence-item \[ann\]/);
    assert.doesNotMatch(nowFull, /untouched .*cadence-item/);
    assert.match(nowFull, /untouched 20h: orphan-item \[unassigned\]/);
  });

  it('triages now into at most six ordered loose ends under 6 KB, shows a count for the rest, and skips evidence branches', () => {
    git(root, ['init', '-q', '--initial-branch=main']);
    git(root, ['config', 'user.email', 'lead@example.test']);
    git(root, ['config', 'user.name', 'lead']);
    runCmd(root, ['init', '--config']);
    git(root, ['add', '.']);
    git(root, ['commit', '-q', '-m', 'base']);

    for (const br of ['task/ev-1', 'feat/evidence-item', 'feat/must-merge']) {
      git(root, ['checkout', '-q', '-b', br, 'main']);
      git(root, ['commit', '-q', '--allow-empty', '-m', br]);
    }
    git(root, ['checkout', '-q', 'main']);

    writeFileSync(join(root, 'records', 'config.json'), JSON.stringify({
      timezone: 'UTC',
      mainBranches: ['main'],
      evidenceBranches: ['task/ev-*'],
      holders: {cadence: '2h'},
      inputs: [{dir: 'returns', label: 'return'}],
      inputsWithinDays: 5,
    }, null, 2));

    // Evidence branches via config glob and via --evidence leave the unmerged list, while feat/must-merge stays
    runCmd(root, ['item', 'open', '--name', 'ev-glob', '--title', 'Evidence by glob', '--status', 'running', '--holder', 'live1', '--branch', 'task/ev-1']);
    runCmd(root, ['item', 'open', '--name', 'ev-flag', '--title', 'Evidence by flag', '--status', 'running', '--holder', 'live1', '--branch', 'feat/evidence-item', '--evidence']);
    runCmd(root, ['item', 'open', '--name', 'real-merge', '--title', 'Needs merge', '--status', 'running', '--holder', 'live1', '--branch', 'feat/must-merge']);

    const fullCheck = runCmd(root, ['now', '--full']).stdout;
    assert.doesNotMatch(fullCheck, /unmerged: task\/ev-1/);
    assert.doesNotMatch(fullCheck, /unmerged: feat\/evidence-item/);
    assert.match(fullCheck, /unmerged: feat\/must-merge.*: git merge feat\/must-merge/);

    // Populate all 4 triage groups with > 12 total items: 2 uncited words, 2 silent holders, 2 arrivals, 10 overdue items
    runCmd(root, ['word', 'first uncited instruction']);
    runCmd(root, ['word', 'second uncited instruction']);

    const stampHoursAgo = (h) => new Date(Date.now() - h * 3600000).toISOString().slice(0, 16).replace('T', ' ') + ' UTC';
    const setUpdated = (id, stamp) => {
      const p = join(root, 'records', 'work', `${id}.md`);
      writeFileSync(p, readFileSync(p, 'utf8').replace(/^updated: .*$/m, `updated: ${stamp}`));
    };

    runCmd(root, ['item', 'open', '--name', 'sil-older', '--title', 'Silent older', '--status', 'running', '--holder', 'S1']);
    setUpdated('sil-older', stampHoursAgo(8));
    runCmd(root, ['item', 'open', '--name', 'sil-newer', '--title', 'Silent newer', '--status', 'running', '--holder', 'S2']);
    setUpdated('sil-newer', stampHoursAgo(4));

    const d2 = new Date(Date.now() - 2 * 86400000).toISOString().slice(0, 10).replace(/-/g, '');
    const d1 = new Date(Date.now() - 1 * 86400000).toISOString().slice(0, 10).replace(/-/g, '');
    mkdirSync(join(root, 'returns', `ret-older-${d2}`), {recursive: true});
    mkdirSync(join(root, 'returns', `ret-newer-${d1}`), {recursive: true});

    for (let i = 1; i <= 10; i++) {
      runCmd(root, ['item', 'open', '--name', `ov-${i}`, '--title', `Overdue ${i}`, '--status', 'running', '--holder', 'live1', '--due', '2020-01-01']);
    }

    // The default now shows six loose ends: the newest two uncited words first, then the first others, and a count for the rest.
    const nowOut = runCmd(root, ['now']).stdout;
    const lines = nowOut.trim().split('\n');
    const looseStart = lines.findIndex(l => l.startsWith('LOOSE ENDS ('));
    const openStart = lines.findIndex((l, i) => i > looseStart && l.startsWith('OPEN ('));
    assert.ok(looseStart >= 0 && openStart > looseStart, 'loose ends are a separate section from the open work');
    const actionLines = lines.slice(looseStart + 1, openStart).filter(l => l.startsWith('- '));
    assert.equal(actionLines.length, 5, `expected the two uncited words and the first three others:\n${nowOut}`);
    assert.match(actionLines[0], /uncited word .*first uncited instruction/);
    assert.match(actionLines[1], /uncited word .*second uncited instruction/);
    assert.match(lines.slice(looseStart + 1, openStart).join('\n'), /\+ \d+ more: recollector now --full/);
    assert.ok(nowOut.length < 6144, `now stays under 6 KB: ${nowOut.length}`);
    // --full prints every loose end, each with its clearing command, in group order.
    const full = runCmd(root, ['now', '--full']).stdout.trim().split('\n');
    const fullStart = full.findIndex(l => l.startsWith('LOOSE ENDS ('));
    const fullLines = [];
    for (const l of full.slice(fullStart + 1)) { if (!l.startsWith('- ')) break; fullLines.push(l); }
    for (const l of fullLines) assert.match(l, /: (?:recollector |git |reassign )/, `expected clearing command at end of line: ${l}`);
    assert.match(fullLines[2], /S1 silent 8h.*: reassign its items with recollector item update <id> --holder <to>/);
    assert.match(fullLines[3], /S2 silent 4h.*: reassign its items/);
    assert.match(fullLines[4], new RegExp(`unassessed return: returns/ret-older-${d2}`));
    assert.match(fullLines[5], new RegExp(`unassessed return: returns/ret-newer-${d1}`));
  });

  it('batches Git ref and merge checks so now finishes under 2 seconds across 400 branches', () => {
    git(root, ['init', '-q', '--initial-branch=main']);
    git(root, ['config', 'user.email', 'lead@example.test']);
    git(root, ['config', 'user.name', 'lead']);
    runCmd(root, ['init', '--config']);
    git(root, ['add', '.']);
    git(root, ['commit', '-q', '-m', 'base']);
    const mainSha = git(root, ['rev-parse', 'HEAD']).trim();

    git(root, ['checkout', '-q', '-b', 'unmerged-work']);
    git(root, ['commit', '-q', '--allow-empty', '-m', 'unmerged tip']);
    const unmergedSha = git(root, ['rev-parse', 'HEAD']).trim();
    git(root, ['checkout', '-q', 'main']);

    // Create 400 remote-tracking branches in one git update-ref --stdin batch (200 merged, 200 unmerged)
    const refLines = [`update refs/remotes/origin/main ${mainSha}`];
    for (let i = 1; i <= 400; i++) {
      const sha = i <= 200 ? mainSha : unmergedSha;
      const prefix = i % 2 === 0 ? `task/w${i}-run` : `feat/branch-${i}`;
      refLines.push(`update refs/remotes/origin/${prefix} ${sha}`);
    }
    git(root, ['update-ref', '--stdin'], {input: refLines.join('\n') + '\n'});

    writeFileSync(join(root, 'records', 'config.json'), JSON.stringify({
      timezone: 'UTC',
      mainBranches: ['main'],
      evidenceBranches: ['task/w*'],
      holders: {
        cadence: '2h',
        branches: ['task/{id}-*'],
      },
    }, null, 2));

    for (let i = 1; i <= 120; i++) {
      const b1 = `feat/branch-${i * 2 - 1}`;
      const b2 = `task/w${i * 2}-run`;
      writeFileSync(join(root, 'records', 'work', `item-${i}.md`), [
        '---',
        `id: item-${i}`,
        `title: Work item ${i}`,
        'area: general',
        'status: running',
        `holder: W${i * 2}`,
        `branches: ${b1}, ${b2}`,
        'updated: 2026-11-30 00:00 UTC',
        '---',
        '',
        '## Log',
        '',
        '- 2026-11-30 00:00 UTC: Opened',
        '',
      ].join('\n'));
    }

    const t0 = Date.now();
    const out = runCmd(root, ['now', '--full']).stdout;
    const elapsedMs = Date.now() - t0;
    assert.ok(elapsedMs < 2000, `expected recollector now < 2000 ms across 400 branches, took ${elapsedMs} ms`);
    assert.match(out, /unmerged/);
    assert.doesNotMatch(out, /unmerged: task\/w/);
  });

  it('reads legacy records, cited returns without Findings, and configs without holders identically as before', () => {
    runCmd(root, ['init', '--config']);
    // Write a legacy config without holders, evidenceBranches, or mail.inbox
    writeFileSync(join(root, 'records', 'config.json'), JSON.stringify({
      timezone: 'UTC',
      looseAfterHours: 12,
      inputs: [{dir: 'returns', label: 'return'}],
      inputsWithinDays: 7,
    }, null, 2));

    const nowIso = new Date().toISOString();
    const compactDate = nowIso.slice(0, 10).replaceAll('-', '');
    const oldIso = new Date(Date.now() - 18 * 3600000).toISOString();
    const oldStamp = oldIso.slice(0, 10) + ' ' + oldIso.slice(11, 16) + ' UTC';

    // Legacy work item: no due, no evidence, running past looseAfterHours -> falls back to untouched
    mkdirSync(join(root, 'records', 'work'), {recursive: true});
    writeFileSync(join(root, 'records', 'work', 'legacy-task.md'), [
      '---',
      'id: legacy-task',
      'title: Legacy migration check',
      'area: general',
      'status: running',
      'holder: alice',
      'next: verify output',
      `updated: ${oldStamp}`,
      '---',
      '',
      `Cited return: returns/audit-${compactDate}.`,
      '',
      '## Log',
      '',
      '- 2026-11-28: Imported from archive',
      '',
    ].join('\n').replace('${compactDate}', compactDate));

    // Legacy return directory cited without a Findings heading -> treated as assessed, not open
    mkdirSync(join(root, 'returns', `audit-${compactDate}`), {recursive: true});
    writeFileSync(join(root, 'returns', `audit-${compactDate}`, 'REPORT.md'), '# Legacy report\n');

    const checkOut = runCmd(root, ['check']).stdout;
    assert.match(checkOut, /— 0 warning\(s\)/);

    const nowOut = runCmd(root, ['now', '--full']).stdout;
    assert.match(nowOut, /untouched 18h: legacy-task \[alice\]/);
    assert.doesNotMatch(nowOut, /overdue /);
    assert.doesNotMatch(nowOut, /silent /);
    assert.doesNotMatch(nowOut, new RegExp(`audit-${compactDate}`));

    runCmd(root, ['render']);
    const renderCheck = runCmd(root, ['render', '--check']).stdout;
    assert.match(renderCheck, /ok: docs\/open-work\.md/);
  });

  it('before reminds first of a prose rule a draft may break (never, only, nothing), stops on none, and passes drafts that obey', () => {
    const t0 = Date.now();
    runCmd(root, ['init']);
    runCmd(root, ['procedure', '--title', 'Remote workers', '--when', 'worker, session, relaunch', '--body', [
      '1. A worker silent for over an hour has stopped: never ask them to resume or relaunch it. Move its work to a live worker.',
      '2. Push every check branch to the public mirror, never to origin.',
    ].join('\n')]);
    runCmd(root, ['procedure', '--title', 'Quality search and signing', '--when', 'search, score, bundle, sign, icon, package, release', '--body', [
      '1. Our search alone steers and sets every floor: reference reading steers nothing, and a gap is reported, never steered on.',
      '2. Reviewer-bot signs every release bundle. The lead never signs or installs the Android toolchain.',
      '3. Package tiles use the approved logo, never one an agent drew. Built is never ready: pass the runner check first.',
      '4. Publish a release only after the dry-run passes. Deploy to production only from main. Nothing moves to a later version.',
    ].join('\n')]);

    const checkBefore = (draft, name = 'draft.md', extra = []) => {
      const f = join(root, name);
      writeFileSync(f, draft);
      return spawnSync(process.execPath, [RECOLLECTOR, '--root', root, 'before', f, ...extra], {encoding: 'utf8'});
    };

    // A prose match is never exact (Recollector 1.2): it passes and prints MAY BREAK first among the reminders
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
    // A question to the person about what is not theirs alone is an exact stop
    const asked = checkBefore('Can you relaunch worker-4? It stopped overnight.', 'ask.md');
    assert.equal(asked.status, 3, asked.stdout);
    assert.match(asked.stdout, /^  RULE \[theirs-alone\]/m);

    // Restating, obeying, or merely touching procedure lines exits 0, keeps info lines, and stamps the draft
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
      const stamped = spawnSync(process.execPath, [RECOLLECTOR, '--root', root, 'before', '--stamped', join(root, 'ok.md')], {encoding: 'utf8'});
      assert.equal(stamped.status, 0);
    }

    // --ok overrides a stop and stamps the draft
    const overridden = checkBefore('Can you relaunch worker-4?', 'override.md', ['--ok', 'explicitly requested']);
    assert.equal(overridden.status, 0);
    assert.match(overridden.stdout, /^PASS \(stamped /m);

    // About twenty CLI starts: the cap catches a runaway check, not a busy machine.
    assert.ok(Date.now() - t0 < 10000, `expected test under 10s, took ${Date.now() - t0} ms`);
  });

  it('hook stop blocks unchecked replies that break a rule and stays silent when compliant or already checked', () => {
    const t0 = Date.now();
    runCmd(root, ['init']);
    runCmd(root, ['procedure', '--title', 'Signing and workers', '--when', 'sign, toolchain, bundle, relaunch', '--body', [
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

    // 1. Unchecked statement that breaks an exact rule (a forbidden literal) -> blocked once, then silent if repeated unchanged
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

    // 2. Unchecked compliant reply that mentions the rule without breaking it -> silent
    const compliant = runStopHook([
      {type: 'user', message: {content: 'who signs?'}},
      {type: 'assistant', message: {content: [{type: 'text', text: 'Reviewer-bot signs the bundle; the lead never runs sdkmanager --install, and we never ask you to relaunch stopped workers.'}]}},
    ]);
    assert.equal(compliant.status, 0);
    assert.equal(compliant.stdout.trim(), '');

    // 3. Turn that already ran `recollector before` via tool_use -> silent without re-checking
    const checkedTurn = runStopHook([
      {type: 'user', message: {content: 'check first'}},
      {type: 'assistant', message: {content: [
        {type: 'tool_use', name: 'Bash', input: {command: 'node recollector.mjs before reply.md --ok "approved"'}},
        {type: 'text', text: 'Can you relaunch worker-9?'},
      ]}},
    ]);
    assert.equal(checkedTurn.status, 0);
    assert.equal(checkedTurn.stdout.trim(), '');

    // 4. stop_hook_active short-circuits immediately
    const active = runStopHook([
      {type: 'user', message: {content: 'hi'}},
      {type: 'assistant', message: {content: [{type: 'text', text: 'Can you relaunch worker-9?'}]}},
    ], {stop_hook_active: true});
    assert.equal(active.stdout.trim(), '');

    // About twenty CLI starts: the cap catches a runaway check, not a busy machine.
    assert.ok(Date.now() - t0 < 10000, `expected test under 10s, took ${Date.now() - t0} ms`);
  });
});

describe('recollector draft checks and optional hooks', () => {
  let root;

  // Both the working directory and --root point at a disposable project. In particular,
  // stamp lookup must never discover the repository that contains this test file.
  function check(args, status = 0, input = '') {
    const result = spawnSync(process.execPath, [RECOLLECTOR, '--root', root, ...args], {
      cwd: root, env: TEST_ENV, encoding: 'utf8', input, timeout: 2000,
    });
    if (result.error) throw result.error;
    assert.equal(result.status, status, `${args.join(' ')}\n${result.stdout}${result.stderr}`);
    return result.stdout;
  }

  function rule(body = 'Never use `relaunch dormant workers`, ask the person nothing about them.') {
    check(['procedure', '--title', 'Worker restart', '--when', 'relaunch, dormant workers', '--body', body]);
  }

  function send(toolInput, cwd = root) {
    return check(['hook', 'send'], 0, JSON.stringify({cwd, tool_input: toolInput}));
  }

  function denied(output) {
    const result = JSON.parse(output).hookSpecificOutput;
    assert.equal(result.hookEventName, 'PreToolUse');
    assert.equal(result.permissionDecision, 'deny');
    assert.match(result.permissionDecisionReason, /RULE.*\[worker-restart\]/s);
    return result;
  }

  const user = content => ({type: 'user', message: {content}});
  const assistant = text => ({type: 'assistant', message: {content: [{type: 'text', text}]}});
  const beforeCall = {type: 'assistant', message: {content: [{
    type: 'tool_use', id: 'before-check', name: 'Bash',
    input: {command: 'recollector before draft.md'},
  }]}};

  function stop(entries, extra = {}) {
    const path = join(root, 'transcript.jsonl');
    writeFileSync(path, entries.map(entry => JSON.stringify(entry)).join('\n') + '\n');
    return check(['hook', 'stop'], 0, JSON.stringify({transcript_path: path, ...extra}));
  }

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'recollector-draft-test-'));
    check(['init']);
  });

  afterEach(() => {
    rmSync(root, {recursive: true, force: true});
  });

  it('before blocks an unstamped draft that uses a forbidden literal with exit 3', () => {
    rule();
    const file = join(root, 'draft.md');
    writeFileSync(file, 'Please relaunch dormant workers.');
    const output = check(['before', file], 3);
    assert.match(output, /RULE \[worker-restart\]/);
    assert.match(output, /STOP:/);
    assert.doesNotMatch(output, /PASS/);
    assert.match(check(['before', '--stamped', file], 4), /not checked:/);
  });

  for (const [kind, line, draft] of [
    ['never', 'Never ask the person to relaunch dormant workers.', 'Please relaunch dormant workers.'],
    ['only', 'Only the maintainer may relaunch dormant workers.', 'Ask the visitor to relaunch dormant workers.'],
  ]) {
    it(`before passes a draft that may break the prose ${kind} rule and names it first among the reminders`, () => {
      rule(line);
      const file = join(root, 'draft.md');
      writeFileSync(file, draft);
      const output = check(['before', file], 0);
      assert.match(output, /MAY BREAK \[worker-restart\]/);
      assert.ok(output.includes(line));
      assert.doesNotMatch(output, /STOP:/);
      assert.match(check(['before', '--stamped', file], 0), /checked/);
    });
  }

  it('before --ok records the explanation and stamps reviewed text, but edits need a new check', () => {
    rule();
    const file = join(root, 'draft.md');
    writeFileSync(file, 'Please relaunch dormant workers.');
    check(['before', '--stamped', file], 4);
    check(['before', file], 3);
    const why = 'A quoted example in a guide, not a request to the person.';
    assert.match(check(['before', file, '--ok', why]), /PASS \(stamped [a-f0-9]{10}\)/);
    assert.equal(check(['before', '--stamped', file]), 'checked\n');
    assert.ok(readFileSync(join(root, '.recollector-before.tsv'), 'utf8').includes(`ok: ${why}`));
    writeFileSync(file, 'Please relaunch the dormant workers today.');
    assert.match(check(['before', '--stamped', file], 4), /not checked:/);
  });

  it('before accepts text and stdin, and stamps expire after 24 hours', () => {
    const text = 'The summary is ready.';
    assert.match(check(['before', text]), /PASS/);
    assert.equal(check(['before', '--stamped', '-'], 0, text), 'checked\n');
    assert.match(check(['before', '-'], 0, 'The second summary is ready.'), /PASS/);
    const stampFile = join(root, '.recollector-before.tsv');
    const expired = new Date(Date.now() - 25 * 60 * 60 * 1000).toISOString();
    writeFileSync(stampFile, readFileSync(stampFile, 'utf8').replace(/\t[^\t\n]+\t/g, `\t${expired}\t`));
    assert.match(check(['before', '--stamped', '-'], 4, text), /not checked:/);
  });

  it('before keeps stamps in the Git directory when the temporary project is a repository', () => {
    git(root, ['init', '-q']);
    assert.match(check(['before', 'The summary is ready.']), /PASS/);
    assert.ok(existsSync(join(root, '.git', 'recollector-before.tsv')));
    assert.ok(!existsSync(join(root, '.recollector-before.tsv')));
    assert.equal(check(['before', '--stamped', 'The summary is ready.']), 'checked\n');
  });

  it('before excludes settled fact lines from rule matching while checking the rest of the draft', () => {
    const fact = 'Never ask the person to relaunch dormant workers.';
    rule(fact);
    const draft = `SETTLED\n- ${fact}\n\nThe summary is ready.`;
    check(['before', '-'], 0, draft); // restating the rule obeys it
    const cite = /recorded (\S+)/.exec(check(['word', fact]))[1];
    check(['decide', fact, '--words', cite, '--pin']);
    const output = check(['before', '--show', '-'], 0, draft);
    assert.match(output, /HOW WE DO IT: no procedure line/);
    assert.match(output, /SETTLED \(state as fact, never doubt\):/);
    assert.doesNotMatch(output, /RULE \[|STOP:/);
    assert.match(output, /PASS/);
    assert.match(check(['before', '-'], 0, draft + '\n\nPlease relaunch dormant workers.'), /MAY BREAK \[worker-restart\]/);
  });

  it('before excludes settled directives from the ask-specific rule check', () => {
    rule('Never ask the person to relaunch dormant workers.');
    const fact = 'Relaunch dormant workers only through the maintainer automation.';
    const draft = `SETTLED\n- ${fact}\n\nThe summary is ready.`;
    assert.match(check(['before', '-'], 0, draft), /MAY BREAK \[worker-restart\]/);
    const cite = /recorded (\S+)/.exec(check(['word', fact]))[1];
    check(['decide', fact, '--words', cite, '--pin']);
    const output = check(['before', '--show', '-'], 0, draft);
    assert.match(output, /HOW WE DO IT: no procedure line/);
    assert.match(output, /SETTLED \(state as fact, never doubt\):/);
    assert.doesNotMatch(output, /RULE \[|STOP:/);
    assert.match(output, /PASS/);
    assert.doesNotMatch(check(['before', '-'], 0, draft), /HOW WE DO IT|DECIDED|SETTLED/, 'without --show a pass prints no report');
    assert.equal(check(['before', '--stamped', '-'], 0, draft), 'checked\n');
    assert.match(check(['before', '-'], 0, draft + '\n\nPlease relaunch dormant workers.'), /MAY BREAK \[worker-restart\]/);
  });

  it('hook send denies an unchecked rule-breaking message and does not stamp the denial', () => {
    rule();
    const draft = 'Please relaunch dormant workers.';
    denied(send({message: draft}));
    check(['before', '--stamped', '-'], 4, draft);
    denied(send({message: draft}));
  });

  it('before stops a question to the person that names none of their four things, and only that', () => {
    for (const q of [
      'Should 1.3.0 ship with Sync on?',
      'Which comes first, the page cuts or Sync?',
      'May the icon change to the new mark? Pictures attached.',
      'This plan costs about 30 dollars a month. Shall I?',
    ]) assert.match(check(['before', q]), /PASS/, q);
    for (const q of ['Want me to rerun the tests?', 'The build failed twice.\n\nShould I look into it?']) {
      const out = check(['before', q], 3);
      assert.match(out, /RULE \[theirs-alone\]/);
      assert.ok(out.includes('what a release contains'));
    }
    // Mail between agents, quoted words, code and links are not questions to the person
    assert.match(check(['before', 'From: lead\nTo: worker\nSubject: Tests\n\nCan you rerun the tests?\n']), /PASS/);
    assert.match(check(['before', '> why is it slow?\n\nIt is fast again: the cache was cold.']), /PASS/);
    assert.match(check(['before', 'They asked "why is it slow?" and the cache was cold. See `grep -c ?` and https://x.test/?a=1.']), /PASS/);
    // A project names its own words for the four things
    writeFileSync(join(root, 'records', 'config.json'), JSON.stringify({timezone: 'UTC', before: {theirs: {order: ['tests']}}}, null, 2));
    assert.match(check(['before', 'Want me to rerun the tests?']), /PASS/);
    assert.match(check(['before', 'Should 1.3.0 ship with Sync on?'], 3), /RULE \[theirs-alone\]/);
  });

  it('before reads a comma list in a never-ask rule as separate items, each one a reminder', () => {
    check(['procedure', '--title', 'Phone tests', '--when', 'phone test, results', '--body', 'Never ask them to copy results, paste results or send results.']);
    assert.match(check(['before', 'Please copy the results and paste them here.']), /MAY BREAK \[phone-tests\]/);
    assert.match(check(['before', 'The page saves your results by itself.']), /PASS/);
  });

  it('hook prompt prints the procedure a message touches and a correction reminder, and the stop hook never holds for it', () => {
    check(['procedure', '--title', 'Phone tests', '--when', 'phone test, phone page', '--body', 'Run only the cells the question needs.']);
    const out = check(['hook', 'prompt'], 0, JSON.stringify({prompt: 'why is the phone test so long, you made it tie up my phone'}));
    assert.match(out, /HOW WE DO IT \(records\/procedures\/phone-tests\.md/);
    assert.match(out, /CORRECTION/);
    assert.equal(stop([user('why is the phone test so long'), assistant('Fixed.')]), '');
  });

  it('a recorded decision prints a procedure reminder and never holds the turn', () => {
    const cite = check(['word', 'Every model call goes through the half-price batch.']).match(/\d{4}-\d{2}-\d{2}#w-[\w-]+/)[0];
    assert.match(check(['decide', 'Model calls go only through the half-price batch', '--words', cite]), /PROCEDURE: put this rule where it is read/);
    assert.equal(stop([user('use the batch'), assistant('Done.')]), '');
  });

  it('before names parked work beside a draft that touches it, without refusing it', () => {
    check(['item', 'open', 'Sync release with folder and Git', '--status', 'parked']);
    const out = check(['before', 'Launch the Sync release work now with folder and Git.']);
    assert.match(out, /PARKED: Sync release with folder and Git waits/);
    assert.match(out, /PASS/);
  });

  it('an owed lesson shows in now and before until a procedure changes, and the stop tally counts stops', () => {
    check(['procedure', '--title', 'Worker restart', '--when', 'relaunch, dormant workers', '--body', 'Never use `relaunch dormant workers`.']);
    check(['hook', 'prompt'], 0, JSON.stringify({prompt: 'why did you ask me to relaunch them again, that is wrong'}));
    assert.match(check(['before', 'The summary is ready.']), /LESSON OWED \(correction/);
    assert.match(check(['now', '--full']), /LESSON OWED/);
    check(['before', 'Please relaunch dormant workers.'], 3);
    assert.match(check(['now', '--full']), /BEFORE \(24h\): \d+ passed, 1 stopped/);
    check(['procedure', 'update', 'worker-restart', '--body', 'Never use `relaunch dormant workers`. Move their work instead.']);
    assert.doesNotMatch(check(['now', '--full']), /LESSON OWED/);
  });

  it('hook prompt treats a pasted return as a report, not a correction', () => {
    const out = check(['hook', 'prompt'], 0, JSON.stringify({prompt: '@"/uploads/X-return.zip" the final step failed before the zip was written'}));
    assert.doesNotMatch(out, /CORRECTION/);
  });

  it('hook send lets an unchecked send through at once when it only touches procedure lines and breaks no rule', () => {
    check(['procedure', '--title', 'Packets', '--when', 'packet, zip', '--body', 'Never trim a packet for size: send it as two zips.']);
    assert.equal(send({caption: 'Two packets, two zips each: unzip both into one folder.'}), '');
  });

  it('hook send passes a stamped message unchanged and checks an edited message again', () => {
    rule();
    const draft = 'I will relaunch dormant workers myself.';
    check(['before', draft, '--ok', 'The maintainer performs the restart.']);
    assert.equal(send({message: draft}), '');
    denied(send({message: 'Please relaunch dormant workers.'}));
  });

  it('hook send reads draft files relative to the supplied cwd and preserves individually stamped pieces', () => {
    rule();
    const drafts = join(root, 'drafts');
    mkdirSync(drafts);
    const file = join(drafts, 'draft.md');
    writeFileSync(file, 'Please relaunch dormant workers.');
    denied(send({files: ['draft.md'], caption: 'The summary is ready.'}, drafts));
    writeFileSync(file, 'I will relaunch dormant workers myself.');
    check(['before', file, '--ok', 'The maintainer performs the restart.']);
    assert.equal(send({files: ['draft.md'], caption: 'The summary is ready.'}, drafts), '');
    assert.equal(send({file_path: 'draft.md'}, drafts), '');
  });

  it('hook send checks new-session prompts and system prompts as outgoing text', () => {
    rule();
    for (const field of ['prompt', 'append_system_prompt']) {
      denied(send({[field]: 'Please relaunch dormant workers.'}));
    }
  });

  it('hook stop stays silent after before in the current turn, across tool results and metadata', () => {
    rule();
    check(['before', 'The summary is ready.']);
    const draft = 'Please relaunch dormant workers.';
    check(['before', '--stamped', '-'], 4, draft);
    assert.equal(stop([
      user('Check the workers.'), beforeCall,
      user([{type: 'tool_result', tool_use_id: 'before-check', content: 'PASS'}]),
      {type: 'user', isMeta: true, message: {content: 'Context metadata.'}},
      assistant(draft),
    ]), '');
  });

  it('hook stop does not carry a before check across a new user turn', () => {
    rule();
    check(['before', 'The summary is ready.']);
    for (const [index, content] of ['Check again.', [{type: 'text', text: 'Check again.'}]].entries()) {
      const output = stop([
        user('Check the workers.'), beforeCall, assistant('The summary is ready.'),
        user(content), assistant(`Please relaunch dormant workers for task ${index}.`),
      ]);
      const result = JSON.parse(output);
      assert.equal(result.decision, 'block');
      assert.match(result.reason, /did not go through `recollector before` this turn/);
      assert.match(result.reason, /RULE \[worker-restart\]/);
    }
  });

  it('hook stop stays silent when an unchecked reply asks nothing, even if it mentions a rule', () => {
    rule();
    const draft = 'The relaunch procedure for dormant workers remains unchanged.';
    assert.equal(stop([user('Report the status.'), assistant(draft)]), '');
    check(['before', '--stamped', '-'], 4, draft);
  });

  it('hook stop shows an unchecked rule-breaking ask once and remains silent for its retry', () => {
    rule();
    const entries = [user('Report the status.'), assistant('Please relaunch dormant workers.')];
    const result = JSON.parse(stop(entries));
    assert.equal(result.decision, 'block');
    assert.match(result.reason, /RULE \[worker-restart\]/);
    assert.equal(stop(entries), '');
  });

  it('hook stop accepts an already stamped reply even without a before tool call in the transcript', () => {
    rule();
    const draft = 'Please relaunch dormant workers in the fictional example.';
    check(['before', draft, '--ok', 'This is a quoted example, not a request to the person.']);
    assert.equal(stop([user('Provide an example.'), assistant(draft)]), '');
  });

  it('init --claude-code installs all four hooks and preserves unrelated settings on repeated init', () => {
    mkdirSync(join(root, '.claude'), {recursive: true});
    const settingsFile = join(root, '.claude', 'settings.json');
    const existingStart = {hooks: [{type: 'command', command: 'echo workspace-start'}]};
    writeFileSync(settingsFile, JSON.stringify({permissions: {allow: ['Read']}, hooks: {SessionStart: [existingStart]}}));
    assert.match(check(['init', '--claude-code']), /4 hook\(s\) written/);
    const settings = JSON.parse(readFileSync(settingsFile, 'utf8'));
    assert.deepEqual(settings.permissions, {allow: ['Read']});
    assert.deepEqual(settings.hooks.SessionStart[0], existingStart);
    for (const [event, sub] of [['SessionStart', 'start'], ['UserPromptSubmit', 'prompt'], ['PreToolUse', 'send'], ['Stop', 'stop']]) {
      const entries = settings.hooks[event].filter(entry => entry.hooks.some(hook => hook.command === `npx recollector hook ${sub}`));
      assert.equal(entries.length, 1, `one installed ${event} hook`);
      assert.equal(entries[0].hooks[0].type, 'command');
      if (event === 'PreToolUse') {
        assert.match(entries[0].matcher, /SendUserFile/);
        assert.match(entries[0].matcher, /send_message/);
        assert.match(entries[0].matcher, /create_session/);
      }
    }
    check(['init', '--claude-code']);
    assert.deepEqual(JSON.parse(readFileSync(settingsFile, 'utf8')), settings);
  });

  it('before stops leaked API keys and private keys without printing the secret', () => {
    const key = 'sk-' + 'ant-' + 'api03-' + 'aBcDeFgHiJkLmNoPqRsTuVwXyZ0123456789abcd';
    const out = check(['before', `Here is the key: ${key}`], 3);
    assert.match(out, /RULE \[secrets\]/);
    assert.match(out, /^STOP:/m);
    assert.equal(out.includes(key), false, 'output must never echo the leaked key');
    const pem = '-----BEGIN OPENSSH PRIVATE KEY-----\nabc123\n-----END OPENSSH PRIVATE KEY-----';
    assert.match(check(['before', pem], 3), /RULE \[secrets\][\s\S]*private-key/);
  });

  it('before stops literal forbidden commands and paths in positive instructions and passes negations and rule discussions', () => {
    check(['procedure', '--title', 'Host safety', '--when', 'stash, pkill, fetch, queue', '--body', [
      '1. Stop tasks by exact PID, never `git stash`, `pkill -f` or `pgrep -f`.',
      '2. Put heavy jobs in `gpu/requests/`. Never use `cpu/requests/`.',
      '3. Fetch named branches only, never a bare `git fetch origin`.',
    ].join('\n')]);

    assert.match(check(['before', 'Before switching branches run git stash, then git stash pop.'], 3), /RULE \[host-safety\]/);
    assert.match(check(['before', 'Clear the process with pkill -9 -f worker.'], 3), /RULE \[host-safety\]/);
    assert.match(check(['before', 'Write the job file under cpu/requests/job1.json.'], 3), /RULE \[host-safety\]/);
    assert.match(check(['before', 'Run git fetch origin to refresh everything.'], 3), /RULE \[host-safety\]/);

    assert.match(check(['before', 'Never run `git stash` in any form, not even `git stash list`. Never run `pkill -f` or `pgrep -f`.']), /PASS/);
    assert.match(check(['before', 'No request on the CPU queue is waiting on a host.']), /PASS/);
    assert.match(check(['before', 'Run git fetch origin main to update the branch.']), /PASS/);
    assert.match(check(['before', 'The check adds hard checks for the real breaks (keys, git stash, pkill -f).']), /PASS/);
  });

  it('before enforces public-text semicolon and phrase rules only on public drafts and skips code blocks and entities', () => {
    check(['procedure', '--title', 'Public words', '--when', 'public words, readme, release notes', '--body', [
      '1. Never write byte words: no "byte for byte", "same bytes".',
      '2. Public text uses American spelling and no semicolons.',
    ].join('\n')]);

    const readme = join(root, 'README.md');
    writeFileSync(readme, 'The fast mode covers tiers 6 to 9; max covers tier 10.\n');
    assert.match(check(['before', readme], 3), /RULE \[public-words\]/);

    writeFileSync(readme, 'The fast mode covers tiers 6 to 9, and max covers tier 10 &amp; lossless.\n\n```js\nconst a = 1; const b = 2;\n```\n');
    assert.match(check(['before', readme]), /PASS/);

    assert.match(check(['before', 'README for tool: the file is byte for byte identical.'], 3), /RULE \[public-words\]/);
    assert.match(check(['before', 'From: lead\nTo: worker\nSubject: Status\n\nTier 6 is fast; tier 10 is thorough.\n']), /PASS/);
    assert.match(check(['before', '--kind', 'public', 'Fast mode; slow mode.'], 3), /RULE \[public-words\]/);
  });

  it('before reminds when a live decision may answer a question and passes new questions and non-question drafts', () => {
    writeFileSync(join(root, 'records', 'config.json'), JSON.stringify({
      timezone: 'UTC',
      synonyms: {price: ['pricing', 'paid', 'free', 'cost', 'purchase', '$']},
    }, null, 2));
    const cite = /recorded (\S+)/.exec(check(['word', 'Every mobile app is free with no paid tier.']))[1];
    check(['decide', 'Mobile apps are free: no paid tier, no price, no purchase', '--words', cite, '--pin']);
    check(['procedure', '--title', 'A message to the person', '--when', 'message to the person, reply to the person', '--body',
      '1. Never ask what DECIDED or their words already answer.']);

    const reminded = check(['before', 'Quick question for you: should every mobile app be free, or do you want a price on Audio Tool?']);
    assert.match(reminded, /MAY BREAK \[a-message-to-the-person\][^\n]*It may be answered by: Mobile apps are free/);
    assert.match(reminded, /PASS/);

    assert.match(check(['before', 'Should we ship 1.0 tonight or wait until morning?']), /PASS/);
    assert.match(check(['before', 'Open https://example.test/auth?response_type=code&scope=read and paste the code.']), /PASS/);
    assert.match(check(['before', 'From: lead\nTo: worker\nSubject: Note\n\nThe module already handles free tiers.\n']), /PASS/);
  });

  it('before reminds of active tool-call and coordinated-or violations first, never of restatements, guards, and past-actor reports', () => {
    check(['procedure', '--title', 'Start a job', '--when', 'start a job, create_session', '--body',
      '1. Never start a Premium session, or any session at xhigh or max effort, with create_session or any other tool: the owner starts those directly.']);
    check(['procedure', '--title', 'Page scope', '--when', 'page scope, html', '--body',
      '1. Never put code in index.html that only Sync, Draw or Plugins use.']);

    assert.match(check(['before', 'Starting now: create_session with model acme-premium-2 and effort xhigh.']), /MAY BREAK \[start-a-job\]/);
    assert.match(check(['before', 'Start a session at max effort right now.']), /MAY BREAK \[start-a-job\]/);
    assert.match(check(['before', 'I will put Sync code in index.html today.']), /MAY BREAK \[page-scope\]/);

    for (const ok of [
      'Only the owner starts Premium or xhigh sessions.',
      'The guard refuses any Premium, xhigh or max session. The old lead started three Premium sessions instead of using the API key.',
      'Our max score gap at effort 7 is small.',
      'About 0.2 MB of Sync and Plugins code leaves index.html today.',
    ]) {
      const out = check(['before', ok]);
      assert.match(out, /PASS/);
      assert.doesNotMatch(out, /MAY BREAK/, ok);
    }
  });

  it('before supports procedure scope, config before.forbid, non-blocking reminders, and --ok rule logging', () => {
    writeFileSync(join(root, 'records', 'config.json'), JSON.stringify({
      timezone: 'UTC',
      before: {forbid: [{id: 'no-force', pattern: '\\bgit\\s+push\\s+--force\\b', rule: 'Never force-push shared branches.'}]},
    }, null, 2));
    check(['procedure', '--title', 'Release checks', '--when', 'release, bundle', '--body', [
      '1. Never publish a release without a green dry-run.',
      '2. Only signed bundles ship to users.',
    ].join('\n')]);
    writeFileSync(join(root, 'records', 'procedures', 'mail-only.md'), [
      '---',
      'id: mail-only',
      'title: Mail routing',
      'when: mail, routing',
      'scope: mail',
      '---',
      '1. Never send internal routing tokens outside the team.',
    ].join('\n') + '\n');

    assert.match(check(['before', 'Run git push --force origin main.'], 3), /RULE \[no-force\]/);
    assert.match(check(['before', 'Never run git push --force origin main.']), /PASS/);
    assert.match(check(['before', 'From: lead\nTo: ops\nSubject: Tokens\n\nSend internal routing tokens outside the team.\n']), /MAY BREAK \[mail-only\]/);
    assert.doesNotMatch(check(['before', '--kind', 'packet', 'Send internal routing tokens outside the team.']), /mail-only/);

    const reminded = check(['before', 'We are preparing the signed release bundle with a green dry-run.']);
    assert.match(reminded, /PASS \(stamped /);
    assert.match(reminded, /REMINDERS \(non-blocking\):/);

    const okOut = check(['before', 'Run git push --force origin main.', '--ok', 'disposable test branch']);
    assert.match(okOut, /PASS \(stamped /);
    assert.match(readFileSync(join(root, '.recollector-before.tsv'), 'utf8'), /ok: disposable test branch \[rules: no-force\]/);
    assert.match(check(['now', '--full']), /Waved with --ok: no-force 1/);
  });

  it('before reads a short follow-up question with what it refers to, and stops quoted such-as filler phrases', () => {
    const cite = /recorded (\S+)/.exec(check(['word', 'The quality gap closes inside the unified meter: no outside meter inside the encoder.']))[1];
    check(['decide', 'The quality gap closes inside the unified meter: no outside meter inside the encoder', '--name', 'quality-gap-unified-meter', '--words', cite, '--pin']);
    check(['procedure', '--title', 'Status messages', '--when', 'message, reply, status, wake', '--body', [
      '1. Never ask what DECIDED or their words already answer.',
      '2. A background wake sends nothing unless there is a new result, and it never ends on a filler line such as "the status above is current". When a visible line is required, write real news, never a filler.',
    ].join('\n')]);

    const bare = check(['before', 'A worker asked whether to put an outside meter inside the encoder at tier 8 to close the quality gap. Do you want that?'], 3);
    assert.match(bare, /RULE \[theirs-alone\]/);
    const anaphoric = check(['before', 'A worker asked whether to put an outside meter inside the encoder at tier 8 to close the quality gap in the release. Do you want that?']);
    assert.match(anaphoric, /MAY BREAK \[status-messages\][^\n]*quality-gap-unified-meter/);

    assert.match(check(['before', 'The status above is current.'], 3), /RULE \[status-messages\]/);
    assert.match(check(['before', 'Fixed. Those repeated lines came from background updates waking me, and each one ended with a filler line to you. Now they end silently unless there is a result.']), /PASS/);
  });

  it('before warns PARKED only when a draft starts that parked work, not on unrelated shared words', () => {
    const cite = /recorded (\S+)/.exec(check(['word', 'Park the Sync and Live bundle, the 2.4.0 forum post, and packet WIDGET-BEFORE-3 for later.']))[1];
    check(['item', 'open', '--name', 'sync-live-part', '--title', 'Sync and Live as one fetched part', '--status', 'parked', '--tags', 'sync', '--words', cite]);
    check(['item', 'open', '--name', 'forum-240', '--title', '2.4.0 announcement to forum', '--status', 'parked', '--tags', '2.4.0', '--words', cite]);
    check(['item', 'open', '--name', 'packet-wb3', '--title', 'Batch packet WIDGET-BEFORE-3: old audit', '--status', 'parked', '--words', cite]);
    // Other live items share common words like sync, part, and 2.4.0.
    check(['item', 'open', '--name', 'sync-mail-1', '--title', 'Sync mail check for 2.4.0 part', '--status', 'running', '--tags', 'sync, 2.4.0']);
    check(['item', 'open', '--name', 'sync-mail-2', '--title', 'Sync crash fix for 2.4.0 part', '--status', 'running', '--tags', 'sync, 2.4.0']);

    const syncMail = check(['before', 'From: lead\nTo: ops\nSubject: Sync status\n\nSending the Sync status mail after merging the login fix today.\n']);
    assert.match(syncMail, /PASS/);
    assert.doesNotMatch(syncMail, /^PARKED /m);

    const crashPacket = check(['before', 'Sending the 2.4.0 crash-fix packet to the test queue now.']);
    assert.match(crashPacket, /PASS/);
    assert.doesNotMatch(crashPacket, /^PARKED /m);

    const unrelatedCodeParts = check(['before', 'The send hook runs widget before every draft leaves.']);
    assert.match(unrelatedCodeParts, /PASS/);
    assert.doesNotMatch(unrelatedCodeParts, /^PARKED /m);

    const startParked = check(['before', 'Starting work to build Sync and Live as one fetched part today.']);
    assert.match(startParked, /PASS/);
    assert.match(startParked, /PARKED: Sync and Live as one fetched part/);

    const postParked = check(['before', 'Publishing the 2.4.0 announcement to forum now.']);
    assert.match(postParked, /PASS/);
    assert.match(postParked, /PARKED: 2\.4\.0 announcement to forum/);

    const sendCodeParked = check(['before', 'Sending packet WIDGET-BEFORE-3 now.']);
    assert.match(sendCodeParked, /PASS/);
    assert.match(sendCodeParked, /PARKED: Batch packet WIDGET-BEFORE-3/);
  });

  it('item update prints one confirmation line with id and changes instead of unrelated SAID records', () => {
    check(['word', 'Keep the importer simple and fast.']);
    check(['word', 'Importer benchmarks run on Friday.']);
    const opened = check(['item', 'open', '--name', 'importer-speed', '--title', 'Speed up the importer', '--status', 'running', '--holder', 'alex']);
    assert.match(opened, /SAID/, 'item open still shows matching owner words');

    const updated = check(['item', 'update', 'importer-speed', '--holder', 'sam', '--next', 'run batch 2']).trim();
    const lines = updated.split('\n').filter(Boolean);
    assert.equal(lines.length, 1, `item update should print one confirmation line:\n${updated}`);
    assert.match(lines[0], /^updated work item importer-speed:/);
    assert.match(lines[0], /holder -> sam/);
    assert.match(lines[0], /next -> run batch 2/);
    assert.doesNotMatch(updated, /SAID|Keep the importer simple|Friday/);
  });

  it('decide prints its own new id as the very last line even when related live decisions exist', () => {
    const c1 = /recorded (\S+)/.exec(check(['word', 'Release builds run tests first.']))[1];
    const c2 = /recorded (\S+)/.exec(check(['word', 'Release checklists run dry-run first.']))[1];
    check(['decide', 'Release builds run tests first', '--name', 'release-tests-first', '--topics', 'release', '--words', c1]);
    check(['decide', 'Release artifacts are zipped', '--name', 'release-zips', '--topics', 'packaging', '--words', c1]);

    const out = check(['decide', 'Release checklists run dry-run first', '--name', 'release-dry-run-first', '--topics', 'release', '--words', c2]).trim();
    const lines = out.split('\n').filter(Boolean);
    assert.match(out, /SAME TOPIC[\s\S]*release-tests-first/);
    assert.match(lines[lines.length - 1], /^decided release-dry-run-first\b/, `new id must be the last line:\n${out}`);
  });

  it('brief narrows noisy matches and prints a more-decisions line only when actionable matches remain', () => {
    const cite = /recorded (\S+)/.exec(check(['word', 'Widget export rules']))[1];
    check(['decide', 'Widget export uses clean JSON', '--name', 'widget-export-json', '--topics', 'widget, export', '--words', cite]);
    check(['decide', 'Widget export strips temp fields', '--name', 'widget-export-clean', '--topics', 'widget, export', '--words', cite]);
    for (let i = 1; i <= 15; i++) {
      check(['decide', `Unrelated billing policy ${i}`, '--name', `billing-${i}`, '--topics', 'billing', '--words', cite,
        '--body', `Background note mentioning export and format in passing for case ${i}.`]);
    }

    const narrowed = check(['brief', 'widget export format']);
    assert.match(narrowed, /widget-export-json/);
    assert.match(narrowed, /widget-export-clean/);
    assert.doesNotMatch(narrowed, /billing-1\b/, 'body-only passing mentions must not crowd out title matches');
    assert.doesNotMatch(narrowed, /\+ \d+ more/, 'no + N more line when no actionable decisions remain');

    for (let i = 1; i <= 8; i++) {
      check(['decide', `Widget export rule ${i}`, '--name', `widget-rule-${i}`, '--topics', 'widget, export', '--words', cite]);
    }
    const overflow = check(['brief', 'widget export']);
    assert.match(overflow, /\+ 2 more matching decisions: narrow with a rarer word \(or --full\)/);
    const fullOut = check(['brief', '--full', 'widget export']);
    assert.doesNotMatch(fullOut, /\+ \d+ more matching decisions/);
  });
});

describe('recollector team-on-track core acceptance tests', () => {
  let root;

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'recollector-track-test-'));
    runCmd(root, ['init', '--config']);
    writeFileSync(join(root, 'records', 'config.json'), JSON.stringify({timezone: 'UTC'}, null, 2));
  });

  afterEach(() => {
    rmSync(root, {recursive: true, force: true});
  });

  it('1. flags two live decisions on the same topic in decide and now LOOSE ENDS until settled with --supersedes or --beside', () => {
    const c1 = runCmd(root, ['word', 'Hold mobile submission until desktop ships']).stdout.match(/recorded (\S+)/)[1];
    const c2 = runCmd(root, ['word', 'Submit Android bundle today']).stdout.match(/recorded (\S+)/)[1];

    runCmd(root, ['decide', 'Hold mobile submission until desktop ships', '--name', 'play-parked', '--topics', 'play', '--words', c1]);
    const oldFile = join(root, 'records', 'decisions', 'play-parked.md');
    writeFileSync(oldFile, readFileSync(oldFile, 'utf8').replace(/^updated: .*$/m, 'updated: 2026-12-01 09:00 UTC'));

    const secondOut = runCmd(root, ['decide', 'Submit Android bundle today', '--name', 'play-unparked', '--topics', 'play', '--words', c2]).stdout;
    assert.match(secondOut, /play-parked/, 'decide names the existing live decision id on the same topic');
    assert.match(secondOut, /2026-12-01/, 'decide names the existing live decision date');

    const briefBefore = runCmd(root, ['brief', 'play']).stdout;
    const lines = briefBefore.split('\n');
    const newerIdx = lines.findIndex(l => l.includes('play-unparked'));
    const olderIdx = lines.findIndex(l => l.includes('play-parked'));
    assert.ok(newerIdx >= 0 && olderIdx > newerIdx, `brief play should print newer first:\n${briefBefore}`);
    assert.match(lines[newerIdx], /\d{4}-\d{2}-\d{2}/, 'newer decision includes date');
    assert.match(lines[olderIdx], /2026-12-01/, 'older decision includes date');

    const nowBefore = runCmd(root, ['now', '--full']).stdout;
    assert.match(nowBefore, /LOOSE ENDS/, 'unsettled pair appears under LOOSE ENDS');
    const looseSection = nowBefore.slice(nowBefore.indexOf('LOOSE ENDS'));
    assert.match(looseSection, /play-parked/, 'LOOSE ENDS names first decision id');
    assert.match(looseSection, /play-unparked/, 'LOOSE ENDS names second decision id');

    runCmd(root, ['decide', '--name', 'play-unparked', '--supersedes', 'play-parked']);
    const briefAfter = runCmd(root, ['brief', 'play']).stdout;
    assert.match(briefAfter, /play-unparked/);
    assert.doesNotMatch(briefAfter, /play-parked/);
    assert.doesNotMatch(runCmd(root, ['now', '--full']).stdout, /LOOSE ENDS/, 'LOOSE ENDS is empty after --supersedes');

    const c3 = runCmd(root, ['word', 'Keep store screenshots current']).stdout.match(/recorded (\S+)/)[1];
    runCmd(root, ['decide', 'Store screenshots stay current', '--name', 'play-shots', '--topics', 'play', '--words', c3, '--beside', 'play-unparked']);
    assert.doesNotMatch(runCmd(root, ['now', '--full']).stdout, /LOOSE ENDS/, '--beside settles a second live decision on the same topic');
  });

  it('2. prints exactly one pinned MISSION in now and ORDER, the newest, with the time of its cited words', () => {
    writeFileSync(join(root, 'records', 'words', '2026-12-01.md'), [
      '---',
      'date: 2026-12-01',
      '---',
      '',
      '## w-20261201-090000aa',
      'time: 2026-12-01 09:00 UTC',
      '',
      '> Finish Android and iOS apps first.',
      '',
      '## w-20261201-143000bb',
      'time: 2026-12-01 14:30 UTC',
      '',
      '> Ship desktop 2.4.0 first and park mobile.',
      '',
    ].join('\n'));

    runCmd(root, ['decide', 'MISSION: Finish Android and iOS apps', '--name', 'old-mission', '--topics', 'mission', '--pin', '--words', '2026-12-01#w-20261201-090000aa']);
    const oldFile = join(root, 'records', 'decisions', 'old-mission.md');
    writeFileSync(oldFile, readFileSync(oldFile, 'utf8').replace(/^updated: .*$/m, 'updated: 2026-12-01 09:05 UTC'));

    runCmd(root, ['decide', 'MISSION: Ship desktop 2.4.0 first', '--name', 'new-mission', '--topics', 'mission', '--pin', '--words', '2026-12-01#w-20261201-143000bb']);

    const nowOut = runCmd(root, ['now']).stdout;
    assert.match(nowOut, /MISSION/);
    assert.match(nowOut, /Ship desktop 2\.4\.0 first/);
    assert.match(nowOut, /2026-12-01 14:30 UTC/, 'now prints the time of the cited words');
    assert.doesNotMatch(nowOut, /Finish Android and iOS apps/, 'older pinned mission must not print in now');

    const promptOut = runCmd(root, ['hook', 'prompt'], false, {}, JSON.stringify({prompt: 'status update?'})).stdout;
    assert.match(promptOut, /^MISSION: Ship desktop 2\.4\.0 first/m);
    assert.doesNotMatch(promptOut, /Finish Android and iOS apps/, 'older pinned mission must not print in the hook');
  });

  it("3. ranks a cited decision above an uncited one and marks the uncited one lead's call in brief", () => {
    const cite = runCmd(root, ['word', 'Search switched on is in 2.4.0']).stdout.match(/recorded (\S+)/)[1];
    runCmd(root, ['decide', 'Search switched on is in 2.4.0', '--name', 'search-cited', '--topics', 'search', '--words', cite]);
    const citedFile = join(root, 'records', 'decisions', 'search-cited.md');
    writeFileSync(citedFile, readFileSync(citedFile, 'utf8').replace(/^updated: .*$/m, 'updated: 2026-12-01 08:00 UTC'));

    // Newer and even pinned, but with no owner cite: must NEVER outrank the cited decision
    runCmd(root, ['decide', 'Search stays off for now', '--name', 'search-uncited', '--topics', 'search', '--pin']);

    const out = runCmd(root, ['brief', 'search']).stdout;
    const lines = out.split('\n');
    const citedIdx = lines.findIndex(l => l.includes('search-cited'));
    const uncitedIdx = lines.findIndex(l => l.includes('search-uncited'));
    assert.ok(citedIdx >= 0 && uncitedIdx > citedIdx, `cited decision must print before uncited:\n${out}`);
    assert.match(lines[uncitedIdx], /lead's call/i, "uncited decision must be marked lead's call");
    assert.doesNotMatch(lines[citedIdx], /lead's call/i);
  });

  it('4. prints WAITS, changed/retired decisions since last now, held-tag decisions, and a count of the rest', () => {
    const cite = runCmd(root, ['word', 'Keep records short']).stdout.match(/recorded (\S+)/)[1];
    const decDir = join(root, 'records', 'decisions');
    mkdirSync(decDir, {recursive: true});

    const oldStamp = new Date(Date.now() - 5 * 86400000).toISOString().slice(0, 16).replace('T', ' ') + ' UTC';
    for (let i = 1; i <= 235; i++) {
      writeFileSync(join(decDir, `old-${i}.md`), [
        '---',
        `id: old-${i}`,
        `title: Historical decision ${i}`,
        'area: general',
        'status: live',
        `topics: archive-${i}`,
        `words: ${cite}`,
        `updated: ${oldStamp}`,
        '---',
        '',
      ].join('\n'));
    }

    // 2 older decisions sharing a tag with a held item
    for (let i = 1; i <= 2; i++) {
      writeFileSync(join(decDir, `held-dec-${i}.md`), [
        '---',
        `id: held-dec-${i}`,
        `title: Held topic decision ${i}`,
        'area: general',
        'status: live',
        'topics: encoder',
        `words: ${cite}`,
        `updated: ${oldStamp}`,
        '---',
        '',
      ].join('\n'));
    }

    // 3 decisions changed in the last day
    for (let i = 1; i <= 3; i++) {
      const recentStamp = new Date(Date.now() - (4 - i) * 3600000).toISOString().slice(0, 16).replace('T', ' ') + ' UTC';
      writeFileSync(join(decDir, `recent-dec-${i}.md`), [
        '---',
        `id: recent-dec-${i}`,
        `title: Recent decision ${i}`,
        'area: general',
        'status: live',
        `topics: recent-${i}`,
        `words: ${cite}`,
        `updated: ${recentStamp}`,
        '---',
        '',
      ].join('\n'));
    }

    runCmd(root, ['item', 'open', '--name', 'enc-task', '--title', 'Tune encoder speed', '--status', 'running', '--holder', 'alice', '--tags', 'encoder']);
    runCmd(root, ['item', 'open', '--name', 'wait-task', '--title', 'Mobile port', '--status', 'parked', '--next', 'after desktop 2.4.0', '--words', cite]);

    const out = runCmd(root, ['now', '--full', '--holder', 'alice']).stdout;
    assert.match(out, /WAITS[\s\S]*Mobile port/, 'now prints WAITS from parked items');
    assert.match(out, /235 more/, `expected "235 more" in now:\n${out}`);
    assert.match(out, /brief/, 'count points to brief');

    const decidedStart = out.indexOf('DECIDED (');
    const decidedEnd = out.indexOf('WAITING ON THE OWNER');
    const decidedBlock = out.slice(decidedStart, decidedEnd);
    const titleLines = decidedBlock.split('\n').filter(l => l.startsWith('- '));
    assert.equal(titleLines.length, 5, `expected exactly 5 decision titles:\n${decidedBlock}`);
    for (const l of titleLines) assert.match(l, /\d{4}-\d{2}-\d{2}/, `each line is dated: ${l}`);
    assert.ok(titleLines[0].includes('Recent decision 3'), `newest first:\n${decidedBlock}`);
    assert.ok(titleLines[1].includes('Recent decision 2'), `newest first:\n${decidedBlock}`);
    assert.ok(titleLines[2].includes('Recent decision 1'), `newest first:\n${decidedBlock}`);
    assert.match(decidedBlock, /Held topic decision 1/);
    assert.match(decidedBlock, /Held topic decision 2/);
    assert.doesNotMatch(decidedBlock, /Historical decision 1\b/);

    // Subsequent now for alice shows only decisions made or retired since their last now (+ their held-tag decisions)
    runCmd(root, ['decide', 'Replaced recent 1', '--name', 'recent-dec-1-v2', '--topics', 'recent-1', '--words', cite, '--supersedes', 'recent-dec-1']);
    const out2 = runCmd(root, ['now', '--full', '--holder', 'alice']).stdout;
    const block2 = out2.slice(out2.indexOf('DECIDED ('), out2.indexOf('WAITING ON THE OWNER'));
    assert.match(block2, /Replaced recent 1/, 'newly made decision shows after last now');
    assert.match(block2, /Recent decision 1/, 'newly retired decision shows after last now');
    assert.doesNotMatch(block2, /Recent decision 2/, 'unchanged decision since last now is counted, not repeated');
    assert.match(block2, /Held topic decision 1/, 'held-tag decisions still print');

    // Another holder who holds nothing on encoder does not see alice's held-tag decisions
    const bobOut = runCmd(root, ['now', '--full', '--holder', 'bob']).stdout;
    const bobBlock = bobOut.slice(bobOut.indexOf('DECIDED ('), bobOut.indexOf('WAITING ON THE OWNER'));
    assert.doesNotMatch(bobBlock, /Held topic decision 1/, 'other caller does not see another holder\'s tag decisions');
  });

  it('5. prints the release scope decision and cited words or "no words cited" when parking, declining, or untagging a release item', () => {
    const scopeCite = runCmd(root, ['word', '2.4.0 ships with the search switched on']).stdout.match(/recorded (\S+)/)[1];
    const parkCite = runCmd(root, ['word', 'Okay, defer the search to 8.7.0']).stdout.match(/recorded (\S+)/)[1];
    runCmd(root, ['decide', '2.4.0 scope: search switched on', '--name', 'scope-2-4-0', '--topics', '2.4.0, scope', '--words', scopeCite]);
    runCmd(root, ['item', 'open', '--name', 'search-item', '--title', 'Switch search on', '--status', 'running', '--holder', 'lead', '--tags', '2.4.0, search']);
    runCmd(root, ['item', 'open', '--name', 'docs-item', '--title', 'Release notes', '--status', 'running', '--holder', 'lead', '--tags', '2.4.0']);

    assert.match(runCmd(root, ['brief', '2.4.0']).stdout, /2\.4\.0 scope: search switched on/);
    const nowOut = runCmd(root, ['now', '--full']).stdout;
    assert.match(nowOut, /2\.4\.0: 2 in scope, 2 not done/, `now should print release scope summary:\n${nowOut}`);

    // Parking without words prints scope decision title, scope words verbatim, and "no words cited"
    const parkOut = runCmd(root, ['item', 'update', 'search-item', '--status', 'parked']).stdout;
    assert.match(parkOut, /2\.4\.0 scope: search switched on/);
    assert.match(parkOut, /2\.4\.0 ships with the search switched on/);
    assert.match(parkOut, /no words cited/i);

    // Parking WITH words prints the cited words verbatim instead of "no words cited"
    runCmd(root, ['item', 'update', 'search-item', '--status', 'running']);
    const parkCitedOut = runCmd(root, ['item', 'update', 'search-item', '--status', 'parked', '--words', parkCite]).stdout;
    assert.match(parkCitedOut, /2\.4\.0 scope: search switched on/);
    assert.match(parkCitedOut, /Okay, defer the search to 8\.7\.0/);
    assert.doesNotMatch(parkCitedOut, /no words cited/i);

    // Untagging 2.4.0 prints scope decision and "no words cited"
    const untagOut = runCmd(root, ['item', 'update', 'docs-item', '--untag', '2.4.0']).stdout;
    assert.match(untagOut, /2\.4\.0 scope: search switched on/);
    assert.match(untagOut, /no words cited/i);

    // Declining an item tagged 2.4.0 prints scope decision and "no words cited"
    runCmd(root, ['item', 'update', 'docs-item', '--tags', '2.4.0']);
    const declineOut = runCmd(root, ['item', 'decline', 'docs-item']).stdout;
    assert.match(declineOut, /2\.4\.0 scope: search switched on/);
    assert.match(declineOut, /no words cited/i);
  });

  it('6. stores prompts starting with @"..." as source: relay and never quotes them as the person\'s words', () => {
    const relayText = '@"/uploads/agent-return.zip" benchmark xyzzy-relay-marker passed on all cells';
    runCmd(root, ['hook', 'prompt'], false, {}, JSON.stringify({prompt: relayText}));

    const wordsDir = join(root, 'records', 'words');
    const [dayFile] = readdirSync(wordsDir).filter(f => f.endsWith('.md'));
    const rawWords = readFileSync(join(wordsDir, dayFile), 'utf8');
    assert.match(rawWords, /^source: relay$/m, `relay prompt must be stored with source: relay:\n${rawWords}`);
    const idMatch = /^## (w-\S+)$/m.exec(rawWords);
    assert.ok(idMatch);
    const relayCite = `${dayFile.replace(/\.md$/, '')}#${idMatch[1]}`;

    // Never quoted as the person's words in brief, now, now --full, brief, item SAID, or decide
    const askOut = runCmd(root, ['brief', 'xyzzy-relay-marker']).stdout;
    assert.match(askOut, /\(0 live matches/);
    assert.doesNotMatch(askOut, /agent-return\.zip|passed on all cells/);
    assert.doesNotMatch(runCmd(root, ['now', '--full']).stdout, /xyzzy-relay-marker/);
    assert.doesNotMatch(runCmd(root, ['now', '--full']).stdout, /xyzzy-relay-marker/);
    assert.doesNotMatch(runCmd(root, ['brief', 'xyzzy-relay-marker']).stdout, /\[WORDS\][^\n]*xyzzy-relay-marker/);
    assert.doesNotMatch(runCmd(root, ['item', 'open', 'Review benchmark results']).stdout, /xyzzy-relay-marker|passed on all cells/);

    const decRes = runCmd(root, ['decide', 'Relay benchmark rule', '--name', 'relay-dec', '--topics', 'benchmark', '--words', relayCite]);
    assert.match(decRes.stderr, /relay/i, 'decide warns when citing a relay entry');
    const decBody = readFileSync(join(root, 'records', 'decisions', 'relay-dec.md'), 'utf8');
    assert.doesNotMatch(decBody, /xyzzy-relay-marker/, 'decide must never quote relay text as owner words');
    assert.match(runCmd(root, ['brief', 'benchmark']).stdout, /lead's call/i, 'decision citing only a relay is still marked lead\'s call');
  });

  it('7. the prompt hook prints the fundamentals, the mission, at most three matching decisions, due promises, and procedures only on a correction', () => {
    mkdirSync(join(root, 'records'), {recursive: true});
    writeFileSync(join(root, 'records', 'fundamentals.md'), '# Fundamentals\n\n- Thin blade: least code that does the job.\n- Nothing bills their card.\n');
    runCmd(root, ['word', 'Marmalade exports use the zebra codec']);
    const cite = runCmd(root, ['word', 'Marmalade exports use the zebra codec']).stdout.match(/recorded (\S+)|(\d{4}-\d\d-\d\d#\S+)/)?.[0] || '';
    runCmd(root, ['decide', 'MISSION: ship the marmalade exports', '--name', 'm1', '--topics', 'mission', '--pin', '--words', cite.replace('recorded ', '')]);
    for (const n of [1, 2, 3, 4]) runCmd(root, ['decide', `Marmalade zebra codec rule ${n}`, '--name', `mz-${n}`, '--words', cite.replace('recorded ', '')]);
    runCmd(root, ['decide', 'Unrelated pineapple decision', '--name', 'pine']);
    // A word in more than one decision in five is filler, so the project needs enough other decisions for these words to be rare.
    for (let n = 1; n <= 25; n++) runCmd(root, ['decide', `Unrelated plum rule number ${n} about quince`, '--name', `plum-${n}`]);
    runCmd(root, ['procedure', '--title', 'Marmalade', '--when', 'marmalade export, zebra codec', '--body', '1. Check the zebra codec first.']);
    runCmd(root, ['item', 'open', '--name', 'soon', '--title', 'Owed soon', '--tags', 'promise', '--due', '+1h']);
    runCmd(root, ['item', 'open', '--name', 'later', '--title', 'Owed later', '--tags', 'promise', '--due', '2999-01-01']);
    const out = runCmd(root, ['hook', 'prompt'], false, {}, JSON.stringify({prompt: 'status of the marmalade zebra codec exports?'})).stdout;
    assert.match(out, /Thin blade/);
    assert.match(out, /^MISSION: ship the marmalade exports/m);
    assert.equal(out.split('\n').filter(l => /^- Marmalade zebra codec rule/.test(l)).length, 3, 'three decisions at most');
    assert.doesNotMatch(out, /pineapple/, 'a decision that does not match is not printed');
    assert.match(out, /Owed soon/);
    assert.doesNotMatch(out, /Owed later/, 'a promise due far off is not printed');
    assert.doesNotMatch(out, /HOW WE DO IT/, 'procedures print only on a correction');
    assert.ok(out.length < 1700, `the prompt hook stays small: ${out.length}`);
    const corrected = runCmd(root, ['hook', 'prompt'], false, {}, JSON.stringify({prompt: 'no, that is wrong: the marmalade export zebra codec step is skipped'})).stdout;
    assert.match(corrected, /HOW WE DO IT/);
    assert.match(corrected, /Check the zebra codec first/);
  });

  it('8. settled prints the fundamentals and the pinned decisions only, and tidy archives retired and finished one-off decisions', () => {
    mkdirSync(join(root, 'records'), {recursive: true});
    writeFileSync(join(root, 'records', 'fundamentals.md'), '# Fundamentals\n\n- Nothing bills their card.\n');
    const cite = runCmd(root, ['word', 'Keep the fruit rule']).stdout.match(/(\d{4}-\d\d-\d\d#\S+)/)[1];
    runCmd(root, ['decide', 'Pinned fruit rule', '--name', 'pinned', '--pin', '--words', cite]);
    runCmd(root, ['decide', 'Loose fruit opinion', '--name', 'loose', '--words', cite]);
    const settled = runCmd(root, ['settled']).stdout;
    assert.match(settled, /Nothing bills their card/);
    assert.match(settled, /Pinned fruit rule/);
    assert.doesNotMatch(settled, /Loose fruit opinion/);
    runCmd(root, ['decide', 'Old fruit rule', '--name', 'old', '--words', cite]);
    runCmd(root, ['decide', 'New fruit rule', '--name', 'new', '--supersedes', 'old', '--words', cite]);
    runCmd(root, ['item', 'open', '--name', 'fruit-job', '--title', 'Fruit job', '--status', 'running', '--holder', 'bob']);
    runCmd(root, ['decide', 'Fruit job uses the red crate', '--name', 'once-fruit', '--once', 'fruit-job', '--words', cite]);
    assert.match(runCmd(root, ['tidy']).stdout, /archived 1 decisions/, 'the superseded one moves; the one-off stays while its work is live');
    assert.ok(existsSync(join(root, 'records', 'archive', 'decisions', 'old.md')));
    assert.ok(!existsSync(join(root, 'records', 'decisions', 'old.md')));
    assert.ok(existsSync(join(root, 'records', 'decisions', 'once-fruit.md')));
    runCmd(root, ['item', 'done', 'fruit-job', '--outcome', 'completed']);
    assert.match(runCmd(root, ['tidy']).stdout, /archived 1 decisions/, 'the one-off moves once its work has no live item');
    assert.ok(existsSync(join(root, 'records', 'archive', 'decisions', 'once-fruit.md')));
    assert.doesNotMatch(runCmd(root, ['brief', 'fruit', 'rule', '--all']).stdout, /Old fruit rule/, 'an archived decision is out of the matching set');
  });

  it('9. tidy moves every idea to the backlog as one line, its cites kept and still counted', () => {
    const cite = runCmd(root, ['word', 'Maybe a plum press one day']).stdout.match(/(\d{4}-\d\d-\d\d#\S+)/)[1];
    runCmd(root, ['item', 'open', '--name', 'plum-press', '--title', 'A plum press', '--status', 'idea', '--holder', 'bob', '--words', cite]);
    runCmd(root, ['item', 'open', '--name', 'plum-job', '--title', 'Plum job', '--status', 'running', '--holder', 'bob', '--words', cite]);
    runCmd(root, ['tidy']);
    assert.ok(!existsSync(join(root, 'records', 'work', 'plum-press.md')), 'the idea left the work items');
    assert.ok(existsSync(join(root, 'records', 'work', 'plum-job.md')), 'running work stays');
    const backlog = readFileSync(join(root, 'records', 'backlog.md'), 'utf8');
    assert.ok(backlog.includes(`- plum-press: A plum press {words ${cite}} [bob]`), backlog);
    assert.match(runCmd(root, ['health']).stdout, /ok +idea items among the work: 0/);
  });
});

describe('a page behind newer words', () => {
  const word = (cite, time, tags, quote, extra = {}) => ({cite, time, date: cite.slice(0, 10), tags, quote, source: '', ...extra});
  const book = list => ({byCite: new Map(list.map(w => [w.cite, w])), allEntries: list});
  it('names newer words on the same topic that the page does not quote, and retired quotes', () => {
    const filler = Array.from({length: 200}, (_, i) => word(`2026-01-01#w-f${i}`, '2026-01-01 00:00', ['app', 'windows'], 'x'));
    const old = word('2026-11-28#w-1', '2026-11-28 20:50', ['app', 'watercolor', 'free', 'brushes', 'windows'], '5 colours and 2 or 3 brushes');
    const newer = word('2026-11-28#w-2', '2026-11-28 21:38', ['app', 'watercolor', 'free', 'brushes', 'order'], 'all free offerings these 5 colours with these 5 brushes');
    const unrelated = word('2026-11-29#w-3', '2026-11-29 10:00', ['app', 'windows', 'store'], 'store listing');
    const retired = word('2026-11-20#w-4', '2026-11-20 10:00', ['logo'], 'old logo', {supersededBy: '2026-12-01#w-5'});
    const words = book([...filler, old, newer, unrelated, retired]);
    const b = wordsBehind('Free: "5 colours and 2 or 3 brushes" (2026-11-28#w-1). Logo (2026-11-20#w-4).', words);
    assert.deepEqual(b.newer.map(x => x.word.cite), ['2026-11-28#w-2']);
    assert.deepEqual(b.retired, [{cite: '2026-11-20#w-4', by: '2026-12-01#w-5'}]);
    assert.equal(wordsBehind('quotes both 2026-11-28#w-1 and 2026-11-28#w-2', words).newer.length, 0);
  });
  it('never searches from the words a page lists as read and left out', () => {
    const filler = Array.from({length: 200}, (_, i) => word(`2026-01-01#w-f${i}`, '2026-01-01 00:00', ['app', 'windows'], 'x'));
    const quoted = word('2026-11-02#w-1', '2026-11-02 10:00', ['quill', 'editor', 'markdown'], 'a small, fast Markdown editor');
    const offTopic = word('2026-11-28#w-7', '2026-11-28 16:13', ['quest', 'watercolor', 'objects', 'room'], 'fluid lands on real objects');
    const laterOffTopic = word('2026-11-28#w-8', '2026-11-28 16:20', ['quest', 'watercolor', 'objects', 'room', 'canvas'], 'move your canvas around the room');
    const words = book([...filler, quoted, offTopic, laterOffTopic]);
    const page = '1. What it is: "a small, fast Markdown editor" (2026-11-02#w-1).\n2. Read for this page and left out: 2026-11-28#w-7.';
    assert.equal(wordsBehind(page, words).newer.length, 0);
    assert.equal(wordsBehind('Quest: (2026-11-28#w-7).', words).newer[0].word.cite, '2026-11-28#w-8');
  });
});

describe('a merge left conflict markers in a record', () => {
  let root;
  beforeEach(() => { root = mkdtempSync(join(tmpdir(), 'recollector-markers-')); runCmd(root, ['init']); });
  afterEach(() => rmSync(root, {recursive: true, force: true}));

  it('check names the file and line first, and render skips only that record', () => {
    runCmd(root, ['item', 'open', 'Ship blue', '--holder', 'me']);
    runCmd(root, ['item', 'open', 'Ship red', '--holder', 'me']);
    const file = join(root, 'records', 'work', 'ship-blue.md');
    writeFileSync(file, readFileSync(file, 'utf8').replace('status: open\n', '<<<<<<< HEAD\nstatus: open\n=======\nstatus: running\n>>>>>>> other\n'));
    const check = runCmd(root, ['check']).stdout;
    const warns = check.split('\n').filter(l => l.includes('WARN:'));
    assert.match(warns[0], /records\/work\/ship-blue\.md: conflict markers at line \d+/);
    const render = runCmd(root, ['render']);
    assert.match(render.stdout + render.stderr, /skipped records\/work\/ship-blue\.md: conflict markers/);
    assert.match(readFileSync(join(root, 'docs', 'open-work.md'), 'utf8'), /Ship red/);
  });
  it('check says when .gitattributes lacks the union lines for the views, and init adds them', () => {
    writeFileSync(join(root, '.gitattributes'), '');
    assert.match(runCmd(root, ['check']).stdout, /\.gitattributes lacks merge=union for .*docs\/open-work\.md.*: recollector init adds the lines/);
    runCmd(root, ['init']);
    assert.doesNotMatch(runCmd(root, ['check']).stdout, /lacks merge=union/);
  });
});

describe('uncited words a day old fold into one line', () => {
  let root;
  beforeEach(() => { root = mkdtempSync(join(tmpdir(), 'recollector-fold-')); runCmd(root, ['init']); });
  afterEach(() => rmSync(root, {recursive: true, force: true}));
  it('now shows the fresh ones and one count with the command that lists the rest', () => {
    const day = new Date(Date.now() - 3 * 86400000).toISOString().slice(0, 10);
    const id = day.replace(/-/g, '');
    const old = Array.from({length: 40}, (_, i) => `## w-${id}-0000${String(i).padStart(4, '0')}\ntime: ${day} 01:${String(i).padStart(2, '0')} UTC\n\n> old order number ${i}\n`).join('\n');
    writeFileSync(join(root, 'records', 'words', `${day}.md`), `---\ndate: ${day}\n---\n\n# Owner words, ${day}\n\n${old}`);
    runCmd(root, ['word', 'a fresh order']);
    const out = runCmd(root, ['now']).stdout;
    assert.match(out, /uncited word .*a fresh order/);
    assert.doesNotMatch(out, /old order number/);
    assert.match(out, /40 uncited words over a day old: recollector now --full lists them/);
    assert.match(runCmd(root, ['now', '--full']).stdout, /old order number 39/);
  });
});
