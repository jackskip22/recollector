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

describe('recollector draft checks and optional hooks', () => {
  let root;

  function check(args, status = 0, input = '') {
    const result = spawnSync(process.execPath, [RECOLLECTOR, '--root', root, ...args], {
      cwd: root, env: TEST_ENV, encoding: 'utf8', input, timeout: 2000,
    });
    if (result.error) throw result.error;
    assert.equal(result.status, status, `${args.join(' ')}\n${result.stdout}${result.stderr}`);
    return result.stdout;
  }

  function rule(body = 'Never use `relaunch dormant workers`, ask the person nothing about them.') {
    check(['decide', '--procedure', '--title', 'Worker restart', '--when', 'relaunch, dormant workers', '--body', body]);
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
    input: {command: 'recollector check draft.md'},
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
    const output = check(['check', file], 3);
    assert.match(output, /RULE \[worker-restart\]/);
    assert.match(output, /STOP:/);
    assert.doesNotMatch(output, /PASS/);
    assert.match(check(['check', '--stamped', file], 4), /not checked:/);
  });

  for (const [kind, line, draft] of [
    ['never', 'Never ask the person to relaunch dormant workers.', 'Please relaunch dormant workers.'],
    ['only', 'Only the maintainer may relaunch dormant workers.', 'Ask the visitor to relaunch dormant workers.'],
  ]) {
    it(`before passes a draft that may break the prose ${kind} rule and names it first among the reminders`, () => {
      rule(line);
      const file = join(root, 'draft.md');
      writeFileSync(file, draft);
      const output = check(['check', file], 0);
      assert.match(output, /MAY BREAK \[worker-restart\]/);
      assert.ok(output.includes(line));
      assert.doesNotMatch(output, /STOP:/);
      assert.match(check(['check', '--stamped', file], 0), /checked/);
    });
  }

  it('before --ok records the explanation and stamps reviewed text, but edits need a new check', () => {
    rule();
    const file = join(root, 'draft.md');
    writeFileSync(file, 'Please relaunch dormant workers.');
    check(['check', '--stamped', file], 4);
    check(['check', file], 3);
    const why = 'A quoted example in a guide, not a request to the person.';
    assert.match(check(['check', file, '--ok', why]), /PASS \(stamped [a-f0-9]{10}\)/);
    assert.equal(check(['check', '--stamped', file]), 'checked\n');
    assert.ok(readFileSync(join(root, '.recollector-before.tsv'), 'utf8').includes(`ok: ${why}`));
    writeFileSync(file, 'Please relaunch the dormant workers today.');
    assert.match(check(['check', '--stamped', file], 4), /not checked:/);
  });

  it('before accepts text and stdin, and stamps expire after 24 hours', () => {
    const text = 'The summary is ready.';
    assert.match(check(['check', text]), /PASS/);
    assert.equal(check(['check', '--stamped', '-'], 0, text), 'checked\n');
    assert.match(check(['check', '-'], 0, 'The second summary is ready.'), /PASS/);
    const stampFile = join(root, '.recollector-before.tsv');
    const expired = new Date(Date.now() - 25 * 60 * 60 * 1000).toISOString();
    writeFileSync(stampFile, readFileSync(stampFile, 'utf8').replace(/\t[^\t\n]+\t/g, `\t${expired}\t`));
    assert.match(check(['check', '--stamped', '-'], 4, text), /not checked:/);
  });

  it('before keeps stamps in the Git directory when the temporary project is a repository', () => {
    git(root, ['init', '-q']);
    assert.match(check(['check', 'The summary is ready.']), /PASS/);
    assert.ok(existsSync(join(root, '.git', 'recollector-before.tsv')));
    assert.ok(!existsSync(join(root, '.recollector-before.tsv')));
    assert.equal(check(['check', '--stamped', 'The summary is ready.']), 'checked\n');
  });

  it('before excludes settled fact lines from rule matching while checking the rest of the draft', () => {
    const fact = 'Never ask the person to relaunch dormant workers.';
    rule(fact);
    const draft = `SETTLED\n- ${fact}\n\nThe summary is ready.`;
    check(['check', '-'], 0, draft);
    const cite = /recorded (\S+)/.exec(check(['save', fact]))[1];
    check(['decide', fact, '--words', cite, '--pin']);
    const output = check(['check', '--show', '-'], 0, draft);
    assert.match(output, /HOW WE DO IT: no procedure line/);
    assert.match(output, /SETTLED \(state as fact, never doubt\):/);
    assert.doesNotMatch(output, /RULE \[|STOP:/);
    assert.match(output, /PASS/);
    assert.match(check(['check', '-'], 0, draft + '\n\nPlease relaunch dormant workers.'), /MAY BREAK \[worker-restart\]/);
  });

  it('before excludes settled directives from the ask-specific rule check', () => {
    rule('Never ask the person to relaunch dormant workers.');
    const fact = 'Relaunch dormant workers only through the maintainer automation.';
    const draft = `SETTLED\n- ${fact}\n\nThe summary is ready.`;
    assert.match(check(['check', '-'], 0, draft), /MAY BREAK \[worker-restart\]/);
    const cite = /recorded (\S+)/.exec(check(['save', fact]))[1];
    check(['decide', fact, '--words', cite, '--pin']);
    const output = check(['check', '--show', '-'], 0, draft);
    assert.match(output, /HOW WE DO IT: no procedure line/);
    assert.match(output, /SETTLED \(state as fact, never doubt\):/);
    assert.doesNotMatch(output, /RULE \[|STOP:/);
    assert.match(output, /PASS/);
    assert.doesNotMatch(check(['check', '-'], 0, draft), /HOW WE DO IT|DECIDED|SETTLED/, 'without --show a pass prints no report');
    assert.equal(check(['check', '--stamped', '-'], 0, draft), 'checked\n');
    assert.match(check(['check', '-'], 0, draft + '\n\nPlease relaunch dormant workers.'), /MAY BREAK \[worker-restart\]/);
  });

  it('hook send denies an unchecked rule-breaking message and does not stamp the denial', () => {
    rule();
    const draft = 'Please relaunch dormant workers.';
    denied(send({message: draft}));
    check(['check', '--stamped', '-'], 4, draft);
    denied(send({message: draft}));
  });

  it('before stops a question to the person that names none of their four things, and only that', () => {
    ownRules(root);
    for (const q of [
      'Should 1.3.0 ship with Sync on?',
      'Which comes first, the page cuts or Sync?',
      'May the icon change to the new mark? Pictures attached.',
      'This plan costs about 30 dollars a month. Shall I?',
    ]) assert.match(check(['check', q]), /PASS/, q);
    for (const q of ['Want me to rerun the tests?', 'The build failed twice.\n\nShould I look into it?']) {
      const out = check(['check', q], 3);
      assert.match(out, /RULE \[theirs-alone\]/);
      assert.ok(out.includes('what a release contains'));
    }
    assert.match(check(['check', 'From: lead\nTo: worker\nSubject: Tests\n\nCan you rerun the tests?\n']), /PASS/);
    assert.match(check(['check', '> why is it slow?\n\nIt is fast again: the cache was cold.']), /PASS/);
    assert.match(check(['check', 'They asked "why is it slow?" and the cache was cold. See `grep -c ?` and https://x.test/?a=1.']), /PASS/);
    writeFileSync(join(root, 'records', 'config.json'), JSON.stringify({timezone: 'UTC', before: {theirs: {line: 'what a release contains', about: {order: ['tests']}}}}, null, 2));
    assert.match(check(['check', 'Want me to rerun the tests?']), /PASS/);
    assert.match(check(['check', 'Should 1.3.0 ship with Sync on?'], 3), /RULE \[theirs-alone\]/);
  });

  it('before reads a comma list in a never-ask rule as separate items, each one a reminder', () => {
    check(['decide', '--procedure', '--title', 'Phone tests', '--when', 'phone test, results', '--body', 'Never ask them to copy results, paste results or send results.']);
    assert.match(check(['check', 'Please copy the results and paste them here.']), /MAY BREAK \[phone-tests\]/);
    assert.match(check(['check', 'The page saves your results by itself.']), /PASS/);
  });

  it('hook prompt prints the procedure a message touches and a correction reminder, and the stop hook never holds for it', () => {
    check(['decide', '--procedure', '--title', 'Phone tests', '--when', 'phone test, phone page', '--body', 'Run only the cells the question needs.']);
    const out = check(['hook', 'prompt'], 0, JSON.stringify({prompt: 'why is the phone test so long, you made it tie up my phone'}));
    assert.match(out, /HOW WE DO IT \(records\/procedures\/phone-tests\.md/);
    assert.match(out, /CORRECTION/);
    assert.equal(stop([user('why is the phone test so long'), assistant('Fixed.')]), '');
  });

  it('a recorded decision asks for no procedure copy and never holds the turn', () => {
    const cite = check(['save', 'Every model call goes through the half-price batch.']).match(/\d{4}-\d{2}-\d{2}#w-[\w-]+/)[0];
    assert.doesNotMatch(check(['decide', 'Model calls go only through the half-price batch', '--words', cite]), /PROCEDURE: put this rule where it is read/);
    assert.equal(stop([user('use the batch'), assistant('Done.')]), '');
  });

  it('before names parked work beside a draft that touches it, without refusing it', () => {
    check(['item', 'open', 'Sync release with folder and Git', '--status', 'parked']);
    const out = check(['check', 'Launch the Sync release work now with folder and Git.']);
    assert.match(out, /PARKED: Sync release with folder and Git waits/);
    assert.match(out, /PASS/);
  });


  it('hook prompt treats a pasted return as a report, not a correction', () => {
    const out = check(['hook', 'prompt'], 0, JSON.stringify({prompt: '@"/uploads/X-return.zip" the final step failed before the zip was written'}));
    assert.doesNotMatch(out, /CORRECTION/);
  });

  it('hook send lets an unchecked send through at once when it only touches procedure lines and breaks no rule', () => {
    check(['decide', '--procedure', '--title', 'Packets', '--when', 'packet, zip', '--body', 'Never trim a packet for size: send it as two zips.']);
    assert.equal(send({caption: 'Two packets, two zips each: unzip both into one folder.'}), '');
  });

  it('hook send passes a stamped message unchanged and checks an edited message again', () => {
    rule();
    const draft = 'I will relaunch dormant workers myself.';
    check(['check', draft, '--ok', 'The maintainer performs the restart.']);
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
    check(['check', file, '--ok', 'The maintainer performs the restart.']);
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
    check(['check', 'The summary is ready.']);
    const draft = 'Please relaunch dormant workers.';
    check(['check', '--stamped', '-'], 4, draft);
    assert.equal(stop([
      user('Check the workers.'), beforeCall,
      user([{type: 'tool_result', tool_use_id: 'before-check', content: 'PASS'}]),
      {type: 'user', isMeta: true, message: {content: 'Context metadata.'}},
      assistant(draft),
    ]), '');
  });

  it('hook stop does not carry a before check across a new user turn', () => {
    rule();
    check(['check', 'The summary is ready.']);
    for (const [index, content] of ['Check again.', [{type: 'text', text: 'Check again.'}]].entries()) {
      const output = stop([
        user('Check the workers.'), beforeCall, assistant('The summary is ready.'),
        user(content), assistant(`Please relaunch dormant workers for task ${index}.`),
      ]);
      const result = JSON.parse(output);
      assert.equal(result.decision, 'block');
      assert.match(result.reason, /did not go through `recollector check` this turn/);
      assert.match(result.reason, /RULE \[worker-restart\]/);
    }
  });

  it('hook stop stays silent when an unchecked reply asks nothing, even if it mentions a rule', () => {
    rule();
    const draft = 'The relaunch procedure for dormant workers remains unchanged.';
    assert.equal(stop([user('Report the status.'), assistant(draft)]), '');
    check(['check', '--stamped', '-'], 4, draft);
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
    check(['check', draft, '--ok', 'This is a quoted example, not a request to the person.']);
    assert.equal(stop([user('Provide an example.'), assistant(draft)]), '');
  });

  it('init --claude-code installs every hook and preserves unrelated settings on repeated init', () => {
    mkdirSync(join(root, '.claude'), {recursive: true});
    const settingsFile = join(root, '.claude', 'settings.json');
    const existingStart = {hooks: [{type: 'command', command: 'echo workspace-start'}]};
    writeFileSync(settingsFile, JSON.stringify({permissions: {allow: ['Read']}, hooks: {SessionStart: [existingStart]}}));
    assert.match(check(['init', '--claude-code']), /7 hook\(s\) written/);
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
    const out = check(['check', `Here is the key: ${key}`], 3);
    assert.match(out, /RULE \[secrets\]/);
    assert.match(out, /^STOP:/m);
    assert.equal(out.includes(key), false, 'output must never echo the leaked key');
    const pem = '-----BEGIN OPENSSH PRIVATE KEY-----\nabc123\n-----END OPENSSH PRIVATE KEY-----';
    assert.match(check(['check', pem], 3), /RULE \[secrets\][\s\S]*private-key/);
  });

  it('before stops literal forbidden commands and paths in positive instructions and passes negations and rule discussions', () => {
    check(['decide', '--procedure', '--title', 'Host safety', '--when', 'stash, pkill, fetch, queue', '--body', [
      '1. Stop tasks by exact PID, never `git stash`, `pkill -f` or `pgrep -f`.',
      '2. Put heavy jobs in `gpu/requests/`. Never use `cpu/requests/`.',
      '3. Fetch named branches only, never a bare `git fetch origin`.',
    ].join('\n')]);

    assert.match(check(['check', 'Before switching branches run git stash, then git stash pop.'], 3), /RULE \[host-safety\]/);
    assert.match(check(['check', 'Clear the process with pkill -9 -f worker.'], 3), /RULE \[host-safety\]/);
    assert.match(check(['check', 'Write the job file under cpu/requests/job1.json.'], 3), /RULE \[host-safety\]/);
    assert.match(check(['check', 'Run git fetch origin to refresh everything.'], 3), /RULE \[host-safety\]/);

    assert.match(check(['check', 'Never run `git stash` in any form, not even `git stash list`. Never run `pkill -f` or `pgrep -f`.']), /PASS/);
    assert.match(check(['check', 'No request on the CPU queue is waiting on a host.']), /PASS/);
    assert.match(check(['check', 'Run git fetch origin main to update the branch.']), /PASS/);
    assert.match(check(['check', 'The check adds hard checks for the real breaks (keys, git stash, pkill -f).']), /PASS/);

    check(['decide', '--procedure', '--title', 'Browser witnesses', '--when', 'witness, browser check', '--body',
      '1. Run a browser witness in `tools/witnesses/` only through `node tools/witness.mjs <name>`, never `node --test`.']);
    assert.match(check(['check', 'Run tools/witnesses/sync-sheet.mjs with node --test sync-sheet.'], 3), /RULE \[browser-witnesses\]/);
    assert.match(check(['check', 'Run the Node 22 tests with node --test tools/jxl-suite.mjs.']), /PASS/);
  });

  it('before enforces public-text semicolon and phrase rules only on public drafts and skips code blocks and entities', () => {
    check(['decide', '--procedure', '--title', 'Public words', '--when', 'public words, readme, release notes', '--body', [
      '1. Never write byte words: no "byte for byte", "same bytes".',
      '2. Public text uses American spelling and no semicolons.',
    ].join('\n')]);

    const readme = join(root, 'README.md');
    writeFileSync(readme, 'The fast mode covers tiers 6 to 9; max covers tier 10.\n');
    assert.match(check(['check', readme], 3), /RULE \[public-words\]/);

    writeFileSync(readme, 'The fast mode covers tiers 6 to 9, and max covers tier 10 &amp; lossless.\n\n```js\nconst a = 1; const b = 2;\n```\n');
    assert.match(check(['check', readme]), /PASS/);

    assert.match(check(['check', 'README for tool: the file is byte for byte identical.'], 3), /RULE \[public-words\]/);
    assert.match(check(['check', 'From: lead\nTo: worker\nSubject: Status\n\nTier 6 is fast; tier 10 is thorough.\n']), /PASS/);
    assert.match(check(['check', '--kind', 'public', 'Fast mode; slow mode.'], 3), /RULE \[public-words\]/);
  });

  it('before reminds when a live decision may answer a question and passes new questions and non-question drafts', () => {
    writeFileSync(join(root, 'records', 'config.json'), JSON.stringify({
      timezone: 'UTC',
      synonyms: {price: ['pricing', 'paid', 'free', 'cost', 'purchase', '$']},
    }, null, 2));
    const cite = /recorded (\S+)/.exec(check(['save', 'Every mobile app is free with no paid tier.']))[1];
    check(['decide', 'Mobile apps are free: no paid tier, no price, no purchase', '--words', cite, '--pin']);
    check(['decide', '--procedure', '--title', 'A message to the person', '--when', 'message to the person, reply to the person', '--body',
      '1. Never ask what DECIDED or their words already answer.']);

    const reminded = check(['check', 'Quick question for you: should every mobile app be free, or do you want a price on Audio Tool?']);
    assert.match(reminded, /MAY BREAK \[a-message-to-the-person\][^\n]*It may be answered by: Mobile apps are free/);
    assert.match(reminded, /PASS/);

    assert.match(check(['check', 'Should we ship 1.0 tonight or wait until morning?']), /PASS/);
    assert.match(check(['check', 'Open https://example.test/auth?response_type=code&scope=read and paste the code.']), /PASS/);
    assert.match(check(['check', 'From: lead\nTo: worker\nSubject: Note\n\nThe module already handles free tiers.\n']), /PASS/);
  });

  it('before reminds of active tool-call and coordinated-or violations first, never of restatements, guards, and past-actor reports', () => {
    check(['decide', '--procedure', '--title', 'Start a job', '--when', 'start a job, create_session', '--body',
      '1. Never start a Premium session, or any session at xhigh or max effort, with create_session or any other tool: the owner starts those directly.']);
    check(['decide', '--procedure', '--title', 'Page scope', '--when', 'page scope, html', '--body',
      '1. Never put code in index.html that only Sync, Draw or Plugins use.']);

    assert.match(check(['check', 'Starting now: create_session with model acme-premium-2 and effort xhigh.']), /MAY BREAK \[start-a-job\]/);
    assert.match(check(['check', 'Start a session at max effort right now.']), /MAY BREAK \[start-a-job\]/);
    assert.match(check(['check', 'I will put Sync code in index.html today.']), /MAY BREAK \[page-scope\]/);

    for (const ok of [
      'Only the owner starts Premium or xhigh sessions.',
      'The guard refuses any Premium, xhigh or max session. The old lead started three Premium sessions instead of using the API key.',
      'Our max score gap at effort 7 is small.',
      'About 0.2 MB of Sync and Plugins code leaves index.html today.',
    ]) {
      const out = check(['check', ok]);
      assert.match(out, /PASS/);
      assert.doesNotMatch(out, /MAY BREAK/, ok);
    }
  });

  it('before supports procedure scope, config before.forbid, non-blocking reminders, and --ok rule logging', () => {
    writeFileSync(join(root, 'records', 'config.json'), JSON.stringify({
      timezone: 'UTC',
      before: {forbid: [{id: 'no-force', pattern: '\\bgit\\s+push\\s+--force\\b', rule: 'Never force-push shared branches.'}]},
    }, null, 2));
    check(['decide', '--procedure', '--title', 'Release checks', '--when', 'release, bundle', '--body', [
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

    assert.match(check(['check', 'Run git push --force origin main.'], 3), /RULE \[no-force\]/);
    assert.match(check(['check', 'Never run git push --force origin main.']), /PASS/);
    assert.match(check(['check', 'From: lead\nTo: ops\nSubject: Tokens\n\nSend internal routing tokens outside the team.\n']), /MAY BREAK \[mail-only\]/);
    assert.doesNotMatch(check(['check', '--kind', 'packet', 'Send internal routing tokens outside the team.']), /mail-only/);

    const reminded = check(['check', 'We are preparing the signed release bundle with a green dry-run.']);
    assert.match(reminded, /PASS \(stamped /);
    assert.match(reminded, /REMINDERS \(non-blocking\):/);

    const okOut = check(['check', 'Run git push --force origin main.', '--ok', 'disposable test branch']);
    assert.match(okOut, /PASS \(stamped /);
    assert.match(readFileSync(join(root, '.recollector-before.tsv'), 'utf8'), /ok: disposable test branch \[rules: no-force\]/);
  });

  it('before reads a short follow-up question with what it refers to, and stops quoted such-as filler phrases', () => {
    ownRules(root);
    const cite = /recorded (\S+)/.exec(check(['save', 'The quality gap closes inside the unified meter: no outside meter inside the encoder.']))[1];
    check(['decide', 'The quality gap closes inside the unified meter: no outside meter inside the encoder', '--name', 'quality-gap-unified-meter', '--words', cite, '--pin']);
    check(['decide', '--procedure', '--title', 'Status messages', '--when', 'message, reply, status, wake', '--body', [
      '1. Never ask what DECIDED or their words already answer.',
      '2. A background wake sends nothing unless there is a new result, and it never ends on a filler line such as "the status above is current". When a visible line is required, write real news, never a filler.',
    ].join('\n')]);

    const bare = check(['check', 'A worker asked whether to put an outside meter inside the encoder at tier 8 to close the quality gap. Do you want that?'], 3);
    assert.match(bare, /RULE \[theirs-alone\]/);
    const anaphoric = check(['check', 'A worker asked whether to put an outside meter inside the encoder at tier 8 to close the quality gap in the release. Do you want that?']);
    assert.match(anaphoric, /MAY BREAK \[status-messages\][^\n]*quality-gap-unified-meter/);

    assert.match(check(['check', 'The status above is current.'], 3), /RULE \[status-messages\]/);
    assert.match(check(['check', 'Fixed. Those repeated lines came from background updates waking me, and each one ended with a filler line to you. Now they end silently unless there is a result.']), /PASS/);
  });

  it('before warns PARKED only when a draft starts that parked work, not on unrelated shared words', () => {
    const cite = /recorded (\S+)/.exec(check(['save', 'Park the Sync and Live bundle, the 2.4.0 forum post, and packet WIDGET-BEFORE-3 for later.']))[1];
    check(['item', 'open', '--name', 'sync-live-part', '--title', 'Sync and Live as one fetched part', '--status', 'parked', '--tags', 'sync', '--words', cite]);
    check(['item', 'open', '--name', 'forum-240', '--title', '2.4.0 announcement to forum', '--status', 'parked', '--tags', '2.4.0', '--words', cite]);
    check(['item', 'open', '--name', 'packet-wb3', '--title', 'Batch packet WIDGET-BEFORE-3: old audit', '--status', 'parked', '--words', cite]);
    check(['item', 'open', '--name', 'sync-mail-1', '--title', 'Sync mail check for 2.4.0 part', '--status', 'running', '--tags', 'sync, 2.4.0']);
    check(['item', 'open', '--name', 'sync-mail-2', '--title', 'Sync crash fix for 2.4.0 part', '--status', 'running', '--tags', 'sync, 2.4.0']);

    const syncMail = check(['check', 'From: lead\nTo: ops\nSubject: Sync status\n\nSending the Sync status mail after merging the login fix today.\n']);
    assert.match(syncMail, /PASS/);
    assert.doesNotMatch(syncMail, /^PARKED /m);

    const crashPacket = check(['check', 'Sending the 2.4.0 crash-fix packet to the test queue now.']);
    assert.match(crashPacket, /PASS/);
    assert.doesNotMatch(crashPacket, /^PARKED /m);

    const unrelatedCodeParts = check(['check', 'The send hook runs widget before every draft leaves.']);
    assert.match(unrelatedCodeParts, /PASS/);
    assert.doesNotMatch(unrelatedCodeParts, /^PARKED /m);

    const startParked = check(['check', 'Starting work to build Sync and Live as one fetched part today.']);
    assert.match(startParked, /PASS/);
    assert.match(startParked, /PARKED: Sync and Live as one fetched part/);

    const postParked = check(['check', 'Publishing the 2.4.0 announcement to forum now.']);
    assert.match(postParked, /PASS/);
    assert.match(postParked, /PARKED: 2\.4\.0 announcement to forum/);

    const sendCodeParked = check(['check', 'Sending packet WIDGET-BEFORE-3 now.']);
    assert.match(sendCodeParked, /PASS/);
    assert.match(sendCodeParked, /PARKED: Batch packet WIDGET-BEFORE-3/);
  });

  it('item update prints one confirmation line with id and changes instead of unrelated SAID records', () => {
    check(['save', 'Keep the importer simple and fast.']);
    check(['save', 'Importer benchmarks run on Friday.']);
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
    const c1 = /recorded (\S+)/.exec(check(['save', 'Release builds run tests first.']))[1];
    const c2 = /recorded (\S+)/.exec(check(['save', 'Release checklists run dry-run first.']))[1];
    check(['decide', 'Release builds run tests first', '--name', 'release-tests-first', '--topics', 'release', '--words', c1]);
    check(['decide', 'Release artifacts are zipped', '--name', 'release-zips', '--topics', 'packaging', '--words', c1]);

    const out = check(['decide', 'Release checklists run dry-run first', '--name', 'release-dry-run-first', '--topics', 'release', '--words', c2]).trim();
    const lines = out.split('\n').filter(Boolean);
    assert.match(out, /SAME TOPIC[\s\S]*release-tests-first/);
    assert.match(lines[lines.length - 1], /^decided release-dry-run-first\b/, `new id must be the last line:\n${out}`);
  });

  it('brief narrows noisy matches and prints a more-decisions line only when actionable matches remain', () => {
    const cite = /recorded (\S+)/.exec(check(['save', 'Widget export rules']))[1];
    check(['decide', 'Widget export uses clean JSON', '--name', 'widget-export-json', '--topics', 'widget, export', '--words', cite]);
    check(['decide', 'Widget export strips temp fields', '--name', 'widget-export-clean', '--topics', 'widget, export', '--words', cite]);
    for (let i = 1; i <= 15; i++) {
      check(['decide', `Unrelated billing policy ${i}`, '--name', `billing-${i}`, '--topics', 'billing', '--words', cite,
        '--body', `Background note mentioning export and format in passing for case ${i}.`]);
    }

    const narrowed = check(['about', 'widget export format']);
    assert.match(narrowed, /widget-export-json/);
    assert.match(narrowed, /widget-export-clean/);
    assert.doesNotMatch(narrowed, /billing-1\b/, 'body-only passing mentions must not crowd out title matches');
    assert.doesNotMatch(narrowed, /\+ \d+ more/, 'no + N more line when no actionable decisions remain');

    for (let i = 1; i <= 8; i++) {
      check(['decide', `Widget export rule ${i}`, '--name', `widget-rule-${i}`, '--topics', 'widget, export', '--words', cite]);
    }
    const overflow = check(['about', 'widget export']);
    assert.match(overflow, /\+ 2 more matching decisions: narrow with a rarer word \(or --full\)/);
    const fullOut = check(['about', '--full', 'widget export']);
    assert.doesNotMatch(fullOut, /\+ \d+ more matching decisions/);
  });
});

describe('recollector team-on-track core acceptance tests', () => {
  let root;

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'recollector-track-test-'));
    runCmd(root, ['init', '--config']);
    writeFileSync(join(root, 'records', 'config.json'), JSON.stringify({timezone: 'UTC', plugins: ['reconcile']}, null, 2));
  });

  afterEach(() => {
    rmSync(root, {recursive: true, force: true});
  });

  it('1. flags two live decisions on a rare shared topic in decide and reconcile MAY BE REPLACED until settled with --supersedes or --beside', () => {
    const c1 = runCmd(root, ['save', 'Hold mobile submission until desktop ships']).stdout.match(/recorded (\S+)/)[1];
    const c2 = runCmd(root, ['save', 'Submit Android bundle today']).stdout.match(/recorded (\S+)/)[1];

    runCmd(root, ['decide', 'Hold mobile submission until desktop ships', '--name', 'play-parked', '--topics', 'play', '--words', c1]);
    const oldFile = join(root, 'records', 'decisions', 'play-parked.md');
    writeFileSync(oldFile, readFileSync(oldFile, 'utf8').replace(/^updated: .*$/m, 'updated: 2026-12-01 09:00 UTC'));

    const secondOut = runCmd(root, ['decide', 'Submit Android bundle today', '--name', 'play-unparked', '--topics', 'play', '--words', c2]).stdout;
    assert.match(secondOut, /play-parked/, 'decide names the existing live decision id on the same topic');
    assert.match(secondOut, /2026-12-01/, 'decide names the existing live decision date');

    const briefBefore = runCmd(root, ['about', 'play']).stdout;
    const lines = briefBefore.split('\n');
    const newerIdx = lines.findIndex(l => l.includes('play-unparked'));
    const olderIdx = lines.findIndex(l => l.includes('play-parked'));
    assert.ok(newerIdx >= 0 && olderIdx > newerIdx, `brief play should print newer first:\n${briefBefore}`);
    assert.match(lines[newerIdx], /\d{4}-\d{2}-\d{2}/, 'newer decision includes date');
    assert.match(lines[olderIdx], /2026-12-01/, 'older decision includes date');

    const recBefore = runCmd(root, ['reconcile', '--full']).stdout;
    assert.match(recBefore, /MAY BE REPLACED \(1\)/, 'the unsettled pair appears under MAY BE REPLACED');
    assert.match(recBefore, /play-unparked vs older play-parked/, 'it names the newer and the older decision');
    assert.doesNotMatch(runCmd(root, ['board', '--full', '--full']).stdout, /two live decisions/, 'now no longer lists every same-topic pair');

    runCmd(root, ['decide', '--name', 'play-unparked', '--supersedes', 'play-parked']);
    const briefAfter = runCmd(root, ['about', 'play']).stdout;
    assert.match(briefAfter, /play-unparked/);
    assert.doesNotMatch(briefAfter, /play-parked/);
    assert.doesNotMatch(runCmd(root, ['reconcile', '--full']).stdout, /MAY BE REPLACED/, 'nothing is listed after --supersedes');

    const c3 = runCmd(root, ['save', 'Keep store screenshots current']).stdout.match(/recorded (\S+)/)[1];
    runCmd(root, ['decide', 'Store screenshots stay current', '--name', 'play-shots', '--topics', 'play', '--words', c3, '--beside', 'play-unparked']);
    assert.doesNotMatch(runCmd(root, ['reconcile', '--full']).stdout, /MAY BE REPLACED/, '--beside settles a second live decision on the same topic');
  });


  it("3. ranks a cited decision above an uncited one and marks the uncited one agent's rule in brief", () => {
    const cite = runCmd(root, ['save', '--source=prompt', 'Search switched on is in 2.4.0']).stdout.match(/recorded (\S+)/)[1];
    runCmd(root, ['decide', 'Search switched on is in 2.4.0', '--name', 'search-cited', '--topics', 'search', '--words', cite]);
    const citedFile = join(root, 'records', 'decisions', 'search-cited.md');
    writeFileSync(citedFile, readFileSync(citedFile, 'utf8').replace(/^updated: .*$/m, 'updated: 2026-12-01 08:00 UTC'));

    runCmd(root, ['decide', 'Search stays off for now', '--name', 'search-uncited', '--topics', 'search', '--pin']);

    const out = runCmd(root, ['about', 'search']).stdout;
    const lines = out.split('\n');
    const citedIdx = lines.findIndex(l => l.includes('search-cited'));
    const uncitedIdx = lines.findIndex(l => l.includes('search-uncited'));
    assert.ok(citedIdx >= 0 && uncitedIdx > citedIdx, `cited decision must print before uncited:\n${out}`);
    assert.match(lines[uncitedIdx], /agent's rule/i, "uncited decision must be marked agent's rule");
    assert.doesNotMatch(lines[citedIdx], /agent's rule/i);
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

    const askOut = runCmd(root, ['about', 'xyzzy-relay-marker']).stdout;
    assert.match(askOut, /\(0 live matches/);
    assert.doesNotMatch(askOut, /agent-return\.zip|passed on all cells/);
    assert.doesNotMatch(runCmd(root, ['board', '--full', '--full']).stdout, /xyzzy-relay-marker/);
    assert.doesNotMatch(runCmd(root, ['board', '--full', '--full']).stdout, /xyzzy-relay-marker/);
    assert.doesNotMatch(runCmd(root, ['about', 'xyzzy-relay-marker']).stdout, /\[WORDS\][^\n]*xyzzy-relay-marker/);
    assert.doesNotMatch(runCmd(root, ['item', 'open', 'Review benchmark results']).stdout, /xyzzy-relay-marker|passed on all cells/);

    const decRes = runCmd(root, ['decide', 'Relay benchmark rule', '--name', 'relay-dec', '--topics', 'benchmark', '--words', relayCite]);
    assert.match(decRes.stderr, /relay/i, 'decide warns when citing a relay entry');
    const decBody = readFileSync(join(root, 'records', 'decisions', 'relay-dec.md'), 'utf8');
    assert.doesNotMatch(decBody, /xyzzy-relay-marker/, 'decide must never quote relay text as owner words');
    assert.match(runCmd(root, ['about', 'benchmark']).stdout, /agent's rule/i, 'decision citing only a relay is still marked an agent\'s rule');
  });

  it('7. the prompt hook prints the fundamentals, the mission, at most three matching decisions, due promises, and procedures only on a correction', () => {
    mkdirSync(join(root, 'records'), {recursive: true});
    writeFileSync(join(root, 'records', 'fundamentals.md'), '# Fundamentals\n\n- Thin blade: least code that does the job.\n- Nothing bills their card.\n');
    runCmd(root, ['save', 'Marmalade exports use the zebra codec']);
    const cite = runCmd(root, ['save', 'Marmalade exports use the zebra codec']).stdout.match(/recorded (\S+)|(\d{4}-\d\d-\d\d#\S+)/)?.[0] || '';
    runCmd(root, ['decide', 'MISSION: ship the marmalade exports', '--name', 'm1', '--topics', 'mission', '--pin', '--words', cite.replace('recorded ', '')]);
    for (const n of [1, 2, 3, 4]) runCmd(root, ['decide', `Marmalade zebra codec rule ${n}`, '--name', `mz-${n}`, '--words', cite.replace('recorded ', '')]);
    runCmd(root, ['decide', 'Unrelated pineapple decision', '--name', 'pine']);
    for (let n = 1; n <= 25; n++) runCmd(root, ['decide', `Unrelated plum rule number ${n} about quince`, '--name', `plum-${n}`]);
    runCmd(root, ['decide', '--procedure', '--title', 'Marmalade', '--when', 'marmalade export, zebra codec', '--body', '1. Check the zebra codec first.']);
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
    const cite = runCmd(root, ['save', 'Keep the fruit rule']).stdout.match(/(\d{4}-\d\d-\d\d#\S+)/)[1];
    runCmd(root, ['decide', 'Pinned fruit rule', '--name', 'pinned', '--pin', '--words', cite]);
    runCmd(root, ['decide', 'Loose fruit opinion', '--name', 'loose', '--words', cite]);
    const settled = runCmd(root, ['about', '--settled']).stdout;
    assert.match(settled, /Nothing bills their card/);
    assert.match(settled, /Pinned fruit rule/);
    assert.doesNotMatch(settled, /Loose fruit opinion/);
    runCmd(root, ['decide', 'Old fruit rule', '--name', 'old', '--words', cite]);
    runCmd(root, ['decide', 'New fruit rule', '--name', 'new', '--supersedes', 'old', '--words', cite]);
    runCmd(root, ['item', 'open', '--name', 'fruit-job', '--title', 'Fruit job', '--status', 'running', '--holder', 'bob']);
    runCmd(root, ['decide', 'Fruit job uses the red crate', '--name', 'once-fruit', '--once', 'fruit-job', '--words', cite]);
    assert.match(runCmd(root, ['sync', '--tidy']).stdout, /archived 1 decisions/, 'the superseded one moves; the one-off stays while its work is live');
    assert.ok(existsSync(join(root, 'records', 'archive', 'decisions', 'old.md')));
    assert.ok(!existsSync(join(root, 'records', 'decisions', 'old.md')));
    assert.ok(existsSync(join(root, 'records', 'decisions', 'once-fruit.md')));
    runCmd(root, ['item', 'done', 'fruit-job', '--outcome', 'completed']);
    assert.match(runCmd(root, ['sync', '--tidy']).stdout, /archived 1 decisions/, 'the one-off moves once its work has no live item');
    assert.ok(existsSync(join(root, 'records', 'archive', 'decisions', 'once-fruit.md')));
    assert.doesNotMatch(runCmd(root, ['about', 'fruit', 'rule', '--all']).stdout, /Old fruit rule/, 'an archived decision is out of the matching set');
  });

  it('9. tidy keeps every idea and every untouched item on the board, and removes only closed ones', () => {
    const cite = runCmd(root, ['save', 'Maybe a plum press one day']).stdout.match(/(\d{4}-\d\d-\d\d#\S+)/)[1];
    runCmd(root, ['item', 'open', '--name', 'plum-press', '--title', 'A plum press', '--status', 'idea', '--holder', 'bob', '--words', cite]);
    runCmd(root, ['item', 'open', '--name', 'plum-job', '--title', 'Plum job', '--status', 'running', '--holder', 'bob', '--words', cite]);
    runCmd(root, ['sync', '--tidy']);
    assert.ok(existsSync(join(root, 'records', 'work', 'plum-press.md')), 'the idea stays a work item with its holder');
    assert.ok(existsSync(join(root, 'records', 'work', 'plum-job.md')), 'running work stays');
    assert.ok(!existsSync(join(root, 'records', 'backlog.md')), 'tidy writes no second list');
  });

  it('10. a job stays open while a piece under it is open, and closes once each piece is done or dropped by name', () => {
    runCmd(root, ['item', 'open', '--name', 'split', '--title', 'Split the paint app out of the editor', '--holder', 'lead', '--tags', 'job']);
    runCmd(root, ['item', 'open', '--name', 'split-ios', '--title', 'iOS piece', '--holder', 'ann', '--job', 'split']);
    runCmd(root, ['item', 'open', '--name', 'split-web', '--title', 'Website piece', '--holder', 'bob', '--job', 'split']);
    assert.match(runCmd(root, ['item', 'jobs']).stdout, /JOBS \(1; .*\n- Split the paint app out of the editor \[lead\]: 2 open: iOS piece \(ann\); Website piece \(bob\)/);
    const kept = runCmd(root, ['item', 'done', 'split', '--outcome', 'all three apps']).stdout;
    assert.match(kept, /kept open split as closing: 2 still open under it\n- piece split-ios \(ann\)\n- piece split-web \(bob\)/);
    assert.match(readFileSync(join(root, 'records', 'work', 'split.md'), 'utf8'), /^status: closing$/m);
    runCmd(root, ['item', 'done', 'split-ios', '--outcome', 'landed']);
    runCmd(root, ['item', 'decline', 'split-web', '--note', 'the website keeps the full editor']);
    assert.match(readFileSync(join(root, 'records', 'archive', 'closed.tsv'), 'utf8'), /\tsplit-web\tWebsite piece\tdeclined\tthe website keeps the full editor/, 'a declined item leaves its fate line');
    assert.match(runCmd(root, ['item', 'done', 'split', '--outcome', 'all three apps']).stdout, /closed work item split/);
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
    const render = runCmd(root, ['sync', '--local']);
    assert.match(render.stdout + render.stderr, /skipped records\/work\/ship-blue\.md: conflict markers/);
    assert.match(readFileSync(join(root, 'docs', 'open-work.md'), 'utf8'), /Ship red/);
  });
  it('check says when .gitattributes lacks the union lines for the views, and init adds them', () => {
    writeFileSync(join(root, '.gitattributes'), '');
    assert.match(runCmd(root, ['check']).stdout, /\.gitattributes lacks merge=union for .*docs\/open-work\.md.*: recollector init adds the lines/);
    runCmd(root, ['init']);
    assert.doesNotMatch(runCmd(root, ['check']).stdout, /lacks merge=union/);
  });
  it('init names the work-item merge driver in .gitattributes and configures it in the clone', () => {
    spawnSync('git', ['init', '-q', root]);
    runCmd(root, ['init']);
    assert.match(readFileSync(join(root, '.gitattributes'), 'utf8'), /^records\/work\/\*\.md merge=recollector-item$/m);
    const driver = spawnSync('git', ['-C', root, 'config', '--get', 'merge.recollector-item.driver'], {encoding: 'utf8'}).stdout;
    assert.match(driver, /merge-item\.mjs" %O %A %B/);
  });
});

describe('uncited words a day old fold into one line', () => {
  let root;
  beforeEach(() => { root = mkdtempSync(join(tmpdir(), 'recollector-fold-')); runCmd(root, ['init']); });
  afterEach(() => rmSync(root, {recursive: true, force: true}));
});
