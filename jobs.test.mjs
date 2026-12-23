import {test} from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync, spawn, spawnSync} from 'node:child_process';
import {existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname, join, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';

const RECOLLECTOR = resolve(dirname(fileURLToPath(import.meta.url)), 'recollector.mjs');
const {CLAUDE_CODE_REMOTE_SESSION_ID, CODEX_SESSION_ID, RECOLLECTOR_WHO, RECOLLECTOR_WAKE, ...HERE} = process.env;
const ENV = {...HERE, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null', GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t'};
const git = (cwd, ...args) => execFileSync('git', args, {cwd, encoding: 'utf8', env: ENV, stdio: ['pipe', 'pipe', 'pipe']}).trim();
const tool = (root, args, env = {}, input = '') => spawnSync(process.execPath, [RECOLLECTOR, '--root', root, ...args], {encoding: 'utf8', env: {...ENV, ...env}, input});
const ok = (root, args, env, input) => { const r = tool(root, args, env, input); assert.equal(r.status, 0, `${args.join(' ')}\n${r.stderr}${r.stdout}`); return r.stdout; };
const no = (root, args, env) => { const r = tool(root, args, env); assert.notEqual(r.status, 0, r.stdout); return r.stderr + r.stdout; };
const temp = () => mkdtempSync(join(tmpdir(), 'jobs-'));

function team() {
  const origin = temp(), lead = temp();
  git(origin, 'init', '-q', '--bare', '-b', 'main');
  git(lead, 'init', '-q', '-b', 'main'); ok(lead, ['init']);
  writeFileSync(join(lead, 'records/config.json'), '{"timezone": "UTC", "jobs": {"lead": "the lead"}}\n');
  git(lead, 'add', '-A'); git(lead, 'commit', '-qm', 'start'); git(lead, 'remote', 'add', 'origin', origin); git(lead, 'push', '-q', '-u', 'origin', 'main');
  return {origin, lead, machine: () => { const m = temp(); git(m, 'clone', '-q', origin, '.'); return m; }};
}
const page = (root, id, closed = '') => git(root, 'show', `origin/recollector-jobs:jobs/${closed}${id}.md`);
function later(root, id, minutes) {
  git(root, 'fetch', '-q', 'origin', '+recollector-jobs:refs/remotes/origin/recollector-jobs');
  const text = page(root, id).replace(/^### (\S+ \S+) UTC/gm, (_, t) => `### ${new Date(Date.parse(`${t.replace(' ', 'T')}Z`) - minutes * 60000).toISOString().slice(0, 19).replace('T', ' ')} UTC`);
  const w = temp(); git(w, 'clone', '-q', '-b', 'recollector-jobs', git(root, 'remote', 'get-url', 'origin'), '.');
  writeFileSync(join(w, `jobs/${id}.md`), `${text}\n`); git(w, 'commit', '-qam', 'time passes'); git(w, 'push', '-q');
}
function work(root, branch, file, text = 'x\n') {
  if (!git(root, 'branch', '--list', branch)) git(root, 'checkout', '-q', '-b', branch); else git(root, 'checkout', '-q', branch);
  writeFileSync(join(root, file), text); git(root, 'add', '-A'); git(root, 'commit', '-qm', `work on ${file}`);
  return git(root, 'rev-parse', '--short=12', 'HEAD');
}

test('a job is handed over in three lines, taken on another machine, told more, reported and closed with its item', () => {
  const {lead, machine} = team(), cite = /recorded (\S+)/.exec(ok(lead, ['save', 'make the search twice as fast']))[1];
  const given = ok(lead, ['job', 'start', 'Make the search twice as fast', '--name', 'search', '--to', 'Ada', '--words', cite, '--body', 'Only the index.', '--done-when', 'under 80 ms']);
  assert.match(given, /HAND THIS OVER AS IT IS[\s\S]*In it, run: npx recollector job take search\n/);
  const ada = machine(), took = ok(ada, ['job', 'take', 'search'], {RECOLLECTOR_WAKE: 'session-7'});
  assert.match(took, /YOUR JOB: Make the search twice as fast \[search\]/);
  assert.match(took, /> make the search twice as fast[\s\S]*Only the index\.[\s\S]*Done when:\*\*\n\nunder 80 ms[\s\S]*job say --done/);
  assert.match(ok(lead, ['jobs']), /AT WORK, 0m: Ada \| Make the search twice as fast/);

  assert.match(ok(lead, ['job', 'tell', 'search', 'Keep the old results page.\nIt is theirs.']), /To wake them now: session-7/);
  const sha = work(ada, 'task/search', 'index.txt');
  assert.match(ok(ada, ['job', 'say', 'the index is half its size']), new RegExp(`noted on search with task/search ${sha}, NOT PUSHED[\\s\\S]*TOLD YOU .* by the lead:\nKeep the old results page\\.\nIt is theirs\\.`));
  assert.doesNotMatch(ok(ada, ['job', 'say', 'and again']), /TOLD YOU/, 'once is enough');
  assert.match(no(ada, ['job', 'say', '--done', '60 ms from 140']), /not reported as done: task\/search \S+ is only on this machine/);
  git(ada, 'push', '-q', '-u', 'origin', 'task/search');
  ok(ada, ['job', 'say', '--done', '60 ms from 140']);
  assert.match(ok(lead, ['jobs']), new RegExp(`DONE, NOT LANDED, 0m: Ada .*task/search ${sha} \\[search\\]`));
  assert.match(no(lead, ['jobs', 'close', 'search']), /on no branch that goes out \(main\)\. Land it first/);

  git(lead, 'add', '-A'); git(lead, 'commit', '-qm', 'records'); git(lead, 'merge', '-q', '--no-edit', 'origin/task/search'); git(lead, 'push', '-q');
  assert.match(ok(lead, ['jobs']), /OUT, 0m: Ada .*on main/);
  ok(lead, ['jobs', 'close', 'search']);
  assert.match(ok(lead, ['jobs']), /no open job, 1 closed/);
  assert.match(page(lead, 'search', 'closed/'), /the lead: closed\nout on main/);
  assert.doesNotMatch(ok(lead, ['board']), /NOBODY HOLDS IT|STILL OPEN/, 'its item is closed with it');
});

test('a job nobody took stands first, and one that was told something nobody saw comes after it with what wakes it', () => {
  const {lead, machine} = team();
  ok(lead, ['job', 'start', 'Phone photos in the painter', '--name', 'photos', '--to', 'Bo', '--wake', 'session-9']);
  ok(lead, ['job', 'start', 'Clean the board', '--name', 'board', '--to', 'Cy']);
  ok(machine(), ['job', 'take', 'board'], {RECOLLECTOR_WAKE: 'session-3'});
  assert.match(ok(lead, ['jobs']), /none needs you/);
  later(lead, 'photos', 52); later(lead, 'board', 40);
  ok(lead, ['job', 'tell', 'board', 'the paint page first']); later(lead, 'board', 30);
  const list = ok(lead, ['jobs']);
  assert.match(list, /JOBS \(2 open, 2 need you\):\n- NOT TAKEN, 52m: Bo \| Phone photos in the painter \| wake it: session-9 \[photos\]\n- TOLD, NOT SEEN, 30m: Cy \| Clean the board \| wake it: session-3/);
  assert.match(ok(lead, ['board']), /JOBS THAT NEED YOU \(2 of 2 open: recollector jobs\):\n- NOT TAKEN, 52m: Bo/);
});

test('a question, a wait that is over, a pause and a late one each say what they need', () => {
  const {lead, machine} = team(), m = machine();
  for (const n of ['a', 'b', 'c', 'd']) { ok(lead, ['job', 'start', `The work of ${n}${n}${n}${n}`, '--name', n, '--to', `W${n}`, '--account', n === 'd' ? 'two' : 'one']); ok(m, ['job', 'take', n]); }
  ok(m, ['job', 'say', '--job', 'a', '--needs', 'A or B?', '--commit', 'none']);
  ok(m, ['job', 'say', '--job', 'b', '--waits', 'the long run', '--until', '+30m', '--commit', 'none']);
  assert.match(ok(lead, ['jobs', 'pause', 'c', '--until', '+2h']), /paused c \(Wc\) until /);
  let list = ok(lead, ['jobs']);
  assert.match(list, /NEEDS YOU, 0m: Wa .*A or B\?[\s\S]*WAITS, 0m: Wb .*for the long run until [\s\S]*PAUSED, 0m: Wc/);
  assert.match(list, /BY ACCOUNT: one 0 at work of 3, two 1 at work of 1/);
  assert.match(ok(m, ['job', 'say', '--job', 'c', 'pushed', '--commit', 'none']), /PAUSED by the lead until .*Push what you have now, and stop\./);
  assert.match(ok(lead, ['jobs', 'resume']), /goes on: c \(Wc\) at "pushed"/);
  assert.match(ok(lead, ['job', 'tell', 'a', 'lunch first']), /STILL ASKED: "A or B\?"/);
  assert.match(ok(lead, ['jobs']), /NEEDS YOU, 0m: Wa/);
  assert.match(ok(lead, ['job', 'answer', 'a', 'B']), /answered on a: "A or B\?"/);
  assert.doesNotMatch(ok(lead, ['jobs']), /NEEDS YOU/);
  const past = page(lead, 'b').replace(/until: .*/, 'until: 2020-01-01 10:00 UTC'), w = temp();
  git(w, 'clone', '-q', '-b', 'recollector-jobs', git(lead, 'remote', 'get-url', 'origin'), '.'); writeFileSync(join(w, 'jobs/b.md'), `${past}\n`); git(w, 'commit', '-qam', 'later'); git(w, 'push', '-q');
  assert.match(ok(lead, ['jobs']), /LOOK NOW, .*Wb .*it waited for: the long run/);
});

test('a second reader: the maker cannot, a no stands until a new commit, and a replaced commit is dead', () => {
  const {lead, machine} = team(), ada = machine(), bo = machine();
  writeFileSync(join(lead, 'records/config.json'), '{"timezone": "UTC", "jobs": {"lead": "the lead", "reader": true}}\n');
  ok(lead, ['job', 'start', 'Save that never stops', '--name', 'save', '--to', 'Ada']); ok(ada, ['job', 'take', 'save']);
  const first = work(ada, 'task/save', 'save.txt', 'one\n'); git(ada, 'push', '-q', '-u', 'origin', 'task/save'); ok(ada, ['job', 'say', '--done', 'it goes on']);
  git(ada, 'push', '-q', 'origin', 'task/save:train');
  ok(lead, ['job', 'start', 'The next release', '--name', 'train', '--to', 'Tr', '--branch', 'train']);
  assert.match(ok(lead, ['jobs']), new RegExp(`DONE, NOBODY READ IT, 0m: Ada .*${first}`));
  assert.match(no(ada, ['job', 'say', '--yes', first]), /comes from somebody who did not write it/);
  assert.match(no(bo, ['job', 'say', '--no', first, '--as', 'Bo']), /a no needs its reason/);
  ok(bo, ['job', 'say', '--no', first, 'it throws on a sealed object', '--as', 'Bo']);
  assert.match(ok(lead, ['jobs']), /A NO STANDS, 0m: Ada .*from Bo: it throws on a sealed object/);
  const second = work(ada, 'task/save', 'save.txt', 'two\n'); git(ada, 'push', '-q');
  assert.match(ok(ada, ['job', 'say', '--done', 'cured', '--replaces', first]), new RegExp(`A NO to ${first} from Bo:\nit throws on a sealed object`));
  ok(bo, ['job', 'say', '--yes', second, '--as', 'Bo']);
  git(lead, 'fetch', '-q'); git(lead, 'checkout', '-q', '--', '.'); git(lead, 'merge', '-q', '--no-edit', first); git(lead, 'push', '-q');
  assert.match(ok(lead, ['jobs']), new RegExp(`REPLACED, STILL IN A RELEASE, 0m: Ada .*${first} is on main, take ${second}`));
  assert.match(ok(lead, ['jobs', first]), new RegExp(`^DEAD, use ${second} \\(task/save\\) of Ada`));
  assert.match(ok(lead, ['jobs', second]), /reported by: Ada \[save\]\n.*on the branches of: Ada \(task\/save\)\n.*read by: Bo \(yes\)\n.*out on: no branch that goes out/);
});

test('work that was picked onto another branch under a new hash counts as there', () => {
  const {lead, machine} = team(), ada = machine(), tr = machine();
  ok(lead, ['job', 'start', 'The icon a bit darker', '--name', 'icon', '--to', 'Ada']); ok(ada, ['job', 'take', 'icon']);
  const sha = work(ada, 'task/icon', 'icon.txt'); git(ada, 'push', '-q', '-u', 'origin', 'task/icon'); ok(ada, ['job', 'say', '--done', 'darker']);
  ok(lead, ['job', 'start', 'The next release', '--name', 'train', '--to', 'Tr']); ok(tr, ['job', 'take', 'train']);
  work(tr, 'train', 'other.txt'); git(tr, 'fetch', '-q'); git(tr, 'cherry-pick', 'origin/task/icon'); git(tr, 'push', '-q', '-u', 'origin', 'train'); ok(tr, ['job', 'say', 'it holds the icon']);
  assert.notEqual(git(tr, 'rev-parse', '--short=12', 'HEAD'), sha);
  assert.match(ok(lead, ['jobs']), /DONE, 0m: Ada \| The icon a bit darker \| on train/);
});

test('many machines write to one job at once and every line stands', async () => {
  const {lead, machine} = team(), ms = [machine(), machine(), machine(), machine()];
  ok(lead, ['job', 'start', 'One page for many', '--name', 'many', '--to', 'All']);
  const say = (m, text) => new Promise(done => spawn(process.execPath, [RECOLLECTOR, '--root', m, 'job', 'say', text, '--job', 'many', '--as', 'All', '--commit', 'none'], {env: ENV}).on('exit', done));
  const ends = await Promise.all(ms.flatMap((m, i) => [say(m, `line ${i} one`), ...(i ? [] : [new Promise(done => spawn(process.execPath, [RECOLLECTOR, '--root', lead, 'job', 'tell', 'many', 'from the lead'], {env: ENV}).on('exit', done))])]));
  assert.deepEqual(new Set(ends), new Set([0]));
  git(lead, 'fetch', '-q', 'origin', '+recollector-jobs:refs/remotes/origin/recollector-jobs');
  const text = page(lead, 'many');
  for (const l of ['line 0 one', 'line 1 one', 'line 2 one', 'line 3 one', 'from the lead']) assert.equal(text.split(l).length, 2, l);
});

test('nearly the same work is named and nothing is refused, a second on one job is, and what comes after waits', () => {
  const {lead, machine} = team();
  ok(lead, ['job', 'start', 'AutoSave goes on after a failed save', '--to', 'Ada']);
  const second = ok(lead, ['job', 'start', 'Cure AutoSave stopping after one failed save', '--name', 'save-two', '--to', 'Bo', '--after', 'autosave-goes-on-after-a-failed-save']);
  assert.match(second, /ALREADY AT WORK NEARBY: Ada \| AutoSave goes on after a failed save/);
  assert.match(ok(lead, ['jobs']), /WAITS, 0m: Bo .*for autosave-goes-on-after-a-failed-save/);
  ok(machine(), ['job', 'take', 'autosave-goes-on'], {RECOLLECTOR_WAKE: 'one'});
  assert.match(no(machine(), ['job', 'take', 'Ada'], {RECOLLECTOR_WAKE: 'two'}), /was taken by Ada at one, last heard 0m ago/);
  ok(machine(), ['job', 'take', 'Ada', '--over'], {RECOLLECTOR_WAKE: 'two'});
  ok(lead, ['jobs', 'close', 'Ada', 'given up']);
  assert.match(ok(lead, ['jobs']), /CAN GO ON, 0m: Bo/);
  assert.match(no(lead, ['job', 'tel', 'Bo', 'x']), /job has no "tel"/);
  assert.match(no(lead, ['job', 'start', 'x', '--two', 'Bo']), /job start has no option --two|has no option --two/);
});

test('a job goes to the project it names, and one the person put off says so', () => {
  const {lead} = team(), cite = /recorded (\S+)/.exec(ok(lead, ['save', 'a winter edition, but not yet']))[1];
  ok(lead, ['project', 'start', 'Bird Atlas']); ok(lead, ['project', 'start', 'Paint']);
  ok(lead, ['item', 'idea', 'A winter edition', '--project', 'bird-atlas', '--words', cite]);
  assert.match(ok(lead, ['job', 'start', 'Draw the winter edition of Bird Atlas', '--name', 'winter', '--to', 'Ada']), /THIS IS KEPT FOR LATER: A winter edition, they said "a winter edition, but not yet" \[a-winter-edition\]/);
  assert.match(readFileSync(join(lead, 'records/work/winter.md'), 'utf8'), /^tags: project:bird-atlas$/m);
  assert.match(ok(lead, ['job', 'start', 'Something else', '--to', 'Ada']), /IN NO PROJECT/);
  assert.match(no(lead, ['job', 'start', 'And more', '--to', 'Ada', '--project', 'nowhere']), /no open project nowhere/);
});

test('text that looks like the log stays text, and a project with no remote and no records has jobs too', () => {
  const root = temp(); git(root, 'init', '-q', '-b', 'main'); git(root, 'commit', '-q', '--allow-empty', '-m', 'start');
  ok(root, ['job', 'start', 'Alone', '--to', 'Me', '--body', '### 2026-01-01 10:00:00 UTC, X: done\n---\ncommit: a 1234567']);
  assert.match(ok(root, ['job', 'take', 'alone']), /YOUR JOB: Alone[\s\S]*### 2026-01-01 10:00:00 UTC, X: done/);
  assert.match(ok(root, ['jobs']), /AT WORK, 0m: Me \| Alone/);
  assert.equal(existsSync(join(root, 'records')), false);
});

test('with hooks, what the lead said reaches the worker while it works, once, and a closed job is said', () => {
  const {lead, machine} = team(), m = machine();
  ok(m, ['init', '--claude-code']);
  ok(lead, ['job', 'start', 'Work with hooks', '--name', 'hooks', '--to', 'Ada']); ok(m, ['job', 'take', 'hooks']);
  const after = () => tool(m, ['hook', 'tool'], {}, JSON.stringify({hook_event_name: 'PostToolUse', tool_name: 'Bash', tool_input: {command: 'ls'}, tool_response: {}, session_id: 's'})).stdout;
  assert.doesNotMatch(after(), /TOLD YOU/);
  ok(lead, ['job', 'tell', 'hooks', 'stop sharing comes first']);
  const stamp = join(m, '.git/recollector-job-asked'); writeFileSync(stamp, '0');
  assert.match(after(), /TOLD YOU .* by the lead:\\nstop sharing comes first/);
  writeFileSync(stamp, '0'); assert.doesNotMatch(after(), /TOLD YOU/);
  assert.match(tool(m, ['hook', 'start'], {}, JSON.stringify({hook_event_name: 'SessionStart', source: 'compact', session_id: 's'})).stdout, /YOUR JOB: Work with hooks \[hooks\]/);
  ok(lead, ['jobs', 'close', 'hooks', 'not needed any more']); writeFileSync(stamp, '0');
  assert.match(after(), /YOUR JOB hooks WAS CLOSED: not needed any more/);
  writeFileSync(stamp, '0'); assert.doesNotMatch(after(), /YOUR JOB hooks/, 'once');
  assert.match(ok(m, ['job', 'say', 'one last thing: the cache is stale', '--commit', 'none']), /hooks WAS CLOSED.*the lead sees it/);
});

test('an agent is started by a command of the project, with the hand-over as its last word', async () => {
  const {lead} = team(), out = join(temp(), 'said.txt'), script = join(temp(), 'agent.mjs');
  writeFileSync(script, `import {writeFileSync} from 'node:fs'; writeFileSync(${JSON.stringify(out)}, process.argv.at(-1));`);
  writeFileSync(join(lead, 'records/config.json'), JSON.stringify({timezone: 'UTC', jobs: {start: {robot: [process.execPath, script]}}}));
  assert.match(ok(lead, ['job', 'start', 'Run by a robot', '--name', 'robot', '--to', 'R2', '--with', 'robot']), /robot started \(process \d+\)/);
  for (let i = 0; i < 100 && !existsSync(out); i++) await new Promise(r => setTimeout(r, 50));
  assert.match(readFileSync(out, 'utf8'), /^Repository: [\s\S]*npx recollector job take robot\n/);
  assert.match(no(lead, ['job', 'start', 'Another', '--to', 'X', '--with', 'nobody']), /has no jobs\.start\.nobody/);
});

test('jobs --wait ends when one needs you, and not for a line that needs nobody', async () => {
  const {lead, machine} = team(), m = machine();
  ok(lead, ['job', 'start', 'Something to wait for', '--name', 'w', '--to', 'Ada']); ok(m, ['job', 'take', 'w']);
  const p = spawn(process.execPath, [RECOLLECTOR, '--root', lead, 'jobs', '--wait', '--every', '1'], {env: ENV}); let said = '', ended = false;
  p.stdout.on('data', d => { said += d; }); const end = new Promise(r => p.on('exit', () => { ended = true; r(); }));
  await new Promise(r => setTimeout(r, 1500)); ok(m, ['job', 'say', 'half of it', '--commit', 'none']);
  await new Promise(r => setTimeout(r, 2500)); assert.equal(ended, false, said);
  ok(m, ['job', 'say', '--needs', 'which color?', '--commit', 'none']);
  await end; assert.match(said, /NEEDS YOU, 0m: Ada .*which color\?/);
});

const both = (...runs) => Promise.all(runs.map(([root, ...args]) => new Promise(done => {
  const p = spawn(process.execPath, [RECOLLECTOR, '--root', root, ...args], {env: ENV}); let out = '';
  p.stdout.on('data', d => { out += d; }); p.stderr.on('data', d => { out += d; }); p.on('exit', code => done({code, out}));
})));

test('two at once: the same title gives two jobs, and one of two that take the same job is refused', async () => {
  const {lead, machine} = team(), a = machine(), b = machine();
  const started = await both([a, 'job', 'start', 'The same title', '--to', 'Ada'], [b, 'job', 'start', 'The same title', '--to', 'Bo']);
  assert.deepEqual(started.map(x => /started (\S+) for/.exec(x.out)?.[1]).sort(), ['the-same-title', 'the-same-title-2'], started.map(x => x.out).join('\n'));
  const taken = await both([a, 'job', 'take', 'the-same-title'], [b, 'job', 'take', 'the-same-title']);
  assert.deepEqual(taken.map(x => x.code).sort(), [0, 1], taken.map(x => x.out).join('\n'));
  assert.match(taken.find(x => x.code).out, /was taken by /);
  ok(lead, ['jobs']);
  assert.equal(page(lead, 'the-same-title').match(/: taken$/gm).length, 1);
});

test('without a network nothing said is lost, and nothing old is shown as new', () => {
  const {origin, lead, machine} = team(), ada = machine();
  ok(lead, ['job', 'start', 'Far away', '--name', 'far', '--to', 'Ada']); ok(ada, ['job', 'take', 'far']);
  ok(lead, ['job', 'tell', 'far', 'STOP the first way']);
  git(ada, 'remote', 'set-url', 'origin', '/nowhere/at/all');
  assert.match(no(ada, ['job', 'say', '--needs', 'left or right?', '--commit', 'none']), /NOT SENT YET: origin does not answer\. It is kept here/);
  assert.match(ok(ada, ['job']), /ORIGIN DOES NOT ANSWER: this is how it stood .*Nothing new is known here\./s);
  assert.match(ok(ada, ['jobs']), /^ORIGIN DOES NOT ANSWER/);
  git(ada, 'remote', 'set-url', 'origin', origin);
  const back = ok(ada, ['job', 'say', 'back again', '--commit', 'none']);
  assert.match(back, /sent what was kept: needs on far, "left or right\?"/);
  assert.match(back, /TOLD YOU .*\nSTOP the first way/, 'what was said without a network does not count as having heard');
  assert.match(ok(lead, ['jobs']), /NEEDS YOU, 0m: Ada .*left or right\?/);
  git(lead, 'remote', 'set-url', 'origin', '/nowhere/at/all');
  no(lead, ['job', 'start', 'While away', '--to', 'Cy']);
  assert.ok(!existsSync(join(lead, 'records/work/while-away.md')), 'a job that was not started leaves no item');
});

test('a question stands until it is answered, whatever else is said', () => {
  const {lead, machine} = team(), m = machine();
  ok(lead, ['job', 'start', 'Asks once', '--name', 'ask', '--to', 'Ada']); ok(m, ['job', 'take', 'ask']);
  ok(m, ['job', 'say', '--needs', 'A or B?', '--commit', 'none']);
  assert.match(ok(m, ['job', 'say', 'on with the rest', '--commit', 'none']), /Your question still stands: "A or B\?"/);
  ok(lead, ['job', 'tell', 'all', 'lunch is at one']);
  assert.match(ok(lead, ['jobs']), /NEEDS YOU, 0m: Ada .*A or B\?/);
  ok(m, ['job', 'say', '--needs', 'none', '--commit', 'none']);
  assert.match(ok(lead, ['jobs']), /none needs you/);
  ok(m, ['job', 'say', '--needs', 'C or D?', '--commit', 'none']); ok(m, ['job', 'say', '--needs', 'And E?', '--commit', 'none']);
  assert.match(ok(lead, ['jobs']), /C or D\? \/ And E\?/, 'both stand');
  ok(lead, ['job', 'answer', 'ask', 'D, and no E']); assert.match(ok(m, ['job']), /ANSWERED .*\nYou asked: C or D\?\nYou asked: And E\?\nD, and no E/);
  assert.match(ok(lead, ['job', 'answer', 'ask', 'D']), /told Ada on ask/, 'nothing is asked any more, so it is told');
  assert.match(ok(lead, ['jobs']), /none needs you/);
});

test('a closed job stays closed, and whoever lost a job to another is told and keeps nothing to itself', () => {
  const {lead, machine} = team(), ada = machine(), bo = machine();
  ok(lead, ['job', 'start', 'Stopped by them', '--name', 'fin', '--to', 'Ada']); ok(ada, ['job', 'take', 'fin']);
  ok(lead, ['jobs', 'close', 'fin', 'not wanted any more']);
  assert.match(ok(ada, ['job', 'say', 'still going', '--commit', 'none']), /fin WAS CLOSED: not wanted any more\. What you said is on its page and the lead sees it/);
  assert.match(ok(lead, ['jobs']), /JOBS \(0 open, 1 needs you\):\n- SAID AFTER CLOSING, 0m: Ada .*still going/);
  ok(lead, ['jobs', 'close', 'fin', 'seen']);
  assert.match(ok(ada, ['job']), /YOUR JOB fin WAS CLOSED: seen/);
  assert.match(no(lead, ['jobs', 'pause', 'fin']), /fin is closed/);
  assert.match(ok(lead, ['jobs']), /no open job, 1 closed/);

  ok(lead, ['job', 'start', 'Goes over', '--name', 'over', '--to', 'Ada']); ok(ada, ['job', 'take', 'over']);
  ok(ada, ['job', 'say', 'half of it stands', '--commit', 'none']);
  assert.match(no(bo, ['job', 'take', 'over']), /was taken by Ada/);
  assert.match(ok(bo, ['job', 'take', 'over', '--over', '--as', 'Bo']), /SO FAR:\n.*Ada \| says \| half of it stands/);
  assert.match(ok(ada, ['job']), /over WENT TO Bo after you took it/);
  assert.match(ok(ada, ['job', 'say', '--done', 'the other half too', '--commit', 'none']), /over WENT TO Bo[\s\S]*Push what you have, and stop/);
  assert.match(ok(lead, ['jobs']), /AT WORK, 0m: Bo/);
  assert.match(ok(bo, ['job']), /TOLD YOU .* by Ada:\n\(Ada had this job before\.\) the other half too/);
});

test('what is out is found after a rebase, a pick and a squash, and what was taken back is not out', () => {
  const {lead, machine} = team(), ada = machine();
  const land = (name, how) => {
    ok(lead, ['job', 'start', `The part ${name}`, '--name', name, '--to', 'Ada']); git(ada, 'checkout', '-q', 'main'); git(ada, 'pull', '-q'); ok(ada, ['job', 'take', name]);
    work(ada, `task/${name}`, `${name}.txt`, 'one\n'); const sha = work(ada, `task/${name}`, `${name}.txt`, 'one\ntwo\n');
    git(ada, 'push', '-q', '-u', 'origin', `task/${name}`); ok(ada, ['job', 'say', '--done', `${name} is there`]);
    git(lead, 'add', '-A'); git(lead, 'commit', '-qm', `records ${name}`); git(lead, 'fetch', '-q'); how(sha); git(lead, 'push', '-q');
  };
  land('squash', sha => { git(lead, 'merge', '-q', '--squash', sha); git(lead, 'commit', '-qm', 'the squash'); });
  land('pick', sha => git(lead, 'cherry-pick', `main..${sha}`));
  const list = ok(lead, ['jobs']);
  assert.match(list, /OUT, 0m: Ada \| The part squash \| on main/);
  assert.match(list, /OUT, 0m: Ada \| The part pick \| on main/);
  ok(lead, ['jobs', 'close', 'squash']); ok(lead, ['jobs', 'close', 'pick']);
  assert.match(readFileSync(join(lead, 'records/lanes/landed.tsv'), 'utf8'), new RegExp(`The part pick\tpick is there\tcommit:${git(lead, 'rev-parse', '--short=12', 'main')}@main`), 'its item is closed with the commit that is out');
  land('back', sha => { git(lead, 'cherry-pick', `main..${sha}`); });
  git(lead, 'revert', '--no-edit', 'HEAD'); git(lead, 'push', '-q');
  assert.match(ok(lead, ['jobs']), /DONE, NOT LANDED, 0m: Ada \| The part back .*not all of it is on main any more/);
});

test('done says what it stands on: work on main itself, nothing committed, open files, a branch that is gone', () => {
  const {lead, machine} = team(), ada = machine(), start = (name, m = ada) => { ok(lead, ['job', 'start', `The work ${name}`, '--name', name, '--to', 'Ada']); git(m, 'checkout', '-q', 'main'); git(m, 'pull', '-q'); ok(m, ['job', 'take', name]); };
  start('straight'); work(ada, 'main', 'straight.txt'); git(ada, 'push', '-q'); ok(ada, ['job', 'say', '--done', 'on main itself']);
  assert.match(ok(lead, ['jobs']), /OUT, 0m: Ada \| The work straight \| on main/);
  start('reading'); assert.match(ok(ada, ['job', 'say', '--done', 'it is the cache', '--commit', 'none']), /done on reading, with no commit of its own/);
  assert.match(ok(lead, ['jobs']), /DONE, 0m: Ada \| The work reading \| nothing was to be committed/);
  ok(lead, ['jobs', 'close', 'reading']);
  start('empty'); git(ada, 'checkout', '-q', '-b', 'task/empty'); git(ada, 'push', '-q', '-u', 'origin', 'task/empty');
  assert.match(no(ada, ['job', 'say', '--done', 'all good']), /no commit of yours is seen here since the job was given/);
  assert.match(ok(ada, ['job', 'say', '--done', 'all good', '--commit', 'none']), /with no commit of its own/);
  start('gone'); work(ada, 'task/gone', 'gone.txt'); git(ada, 'push', '-q', '-u', 'origin', 'task/gone');
  writeFileSync(join(ada, 'straight.txt'), 'not committed\n');
  assert.match(no(ada, ['job', 'say', '--done', 'all good']), /not reported as done: 1 changed file is in no commit \(straight\.txt\)/);
  git(ada, 'checkout', '-q', '--', '.'); writeFileSync(join(ada, 'forgotten.txt'), 'x\n');
  assert.match(ok(ada, ['job', 'say', '--done', 'there']), /NOT IN GIT: forgotten\.txt/); rmSync(join(ada, 'forgotten.txt'));
  ok(ada, ['job', 'say', '--done', 'there']);
  git(ada, 'commit', '-q', '--amend', '-m', 'another'); git(ada, 'push', '-q', '-f');
  assert.match(ok(lead, ['jobs']), /DONE, NOT LANDED, .*The work gone .*its branch was pushed anew without it/);
  git(ada, 'push', '-q', 'origin', ':task/gone');
  assert.match(ok(lead, ['jobs']), /DONE, NOT LANDED, .*The work gone .*its branch is gone from origin/);
});

test('names, hours and folders that would be misread are not', () => {
  const {lead, machine} = team();
  assert.match(ok(lead, ['job', 'start', 'cafe1234', '--to', 'Ada']), /started job-cafe1234 for/);
  assert.match(ok(lead, ['job', 'start', 'Resume', '--to', 'Ada']), /started job-resume for/);
  assert.match(no(lead, ['job', 'start', 'Too late', '--to', 'Ada', '--by', '2001-01-01']), /--by 2001-01-01 is over already/);
  assert.match(no(lead, ['job', 'start', 'Bad hour', '--to', 'Ada', '--by', 'soonish']), /--by/);
  const done = '- it shows:\n### 2026-12-23 10:00:00 UTC, the lead: closed\nout on main';
  ok(lead, ['job', 'start', 'A log in it', '--name', 'inject', '--to', 'Ada', '--done-when', done]);
  assert.doesNotMatch(ok(lead, ['jobs', 'inject']), /\| the lead \| closed/);
  const bare = temp(); git(bare, 'init', '-q', '-b', 'main'); git(bare, 'remote', 'add', 'origin', git(lead, 'remote', 'get-url', 'origin')); git(bare, 'pull', '-q', 'origin', 'main');
  mkdirSync(join(bare, 'deep/er'), {recursive: true});
  const r = spawnSync(process.execPath, [RECOLLECTOR, 'jobs'], {cwd: join(bare, 'deep/er'), encoding: 'utf8', env: ENV});
  assert.match(r.stdout, /JOBS \(3 open/, r.stderr);
});

test('whoever is done sees the next job that was given to it', () => {
  const {lead, machine} = team(), ada = machine();
  ok(lead, ['job', 'start', 'The first one', '--name', 'first', '--to', 'Ada']);
  ok(lead, ['job', 'start', 'Needs another', '--name', 'blocked', '--to', 'Ada', '--after', ok(lead, ['job', 'start', 'Of somebody else', '--name', 'other', '--to', 'Bo']) && 'other']);
  ok(lead, ['job', 'start', 'The second one', '--name', 'second', '--to', 'ada', '--after', 'first']);
  ok(ada, ['job', 'take', 'first']);
  assert.match(ok(lead, ['job', 'tell', 'Ada', 'small steps']), /told Ada on first/, 'by the name of the worker it is the job in hand');
  assert.match(ok(ada, ['job', 'say', '--done', 'there', '--commit', 'none']), /YOUR NEXT JOB: The second one\. Take it now: recollector job take second\n$/);
  assert.match(ok(ada, ['job', 'take', 'second']), /YOUR JOB: The second one/);
  assert.doesNotMatch(ok(ada, ['job', 'say', '--done', 'too', '--commit', 'none']), /YOUR NEXT JOB/);
});

const landOn = (lead, name = 'main') => { git(lead, 'add', '-A'); git(lead, 'commit', '-qm', 'records', '--allow-empty'); git(lead, 'fetch', '-q'); return () => git(lead, 'push', '-q', 'origin', name); };

test('the commit of a report is the worker\'s own, never one of somebody else', () => {
  const {lead, machine} = team(), ada = machine(), other = machine();
  ok(lead, ['job', 'start', 'Fast start', '--name', 's', '--to', 'Ada']); ok(ada, ['job', 'take', 's']);
  work(other, 'main', 'theirs.txt'); git(other, 'push', '-q');
  git(ada, 'fetch', '-q'); git(ada, 'checkout', '-q', '-b', 'task/s', 'origin/main'); writeFileSync(join(ada, 'new.txt'), 'x\n');
  assert.match(no(ada, ['job', 'say', '--done', 'fast']), /no commit of yours is seen here since the job was given/);
  const sha = work(ada, 'task/s', 'new.txt', 'y\n'); git(ada, 'push', '-q', '-u', 'origin', 'task/s');
  git(ada, 'checkout', '-q', 'main');
  assert.match(ok(ada, ['job', 'say', '--done', 'fast']), new RegExp(`done on s with task/s ${sha}`), 'said from main it is still the work');
  assert.match(ok(lead, ['jobs']), new RegExp(`DONE, NOT LANDED, 0m: Ada .*task/s ${sha}`));
  assert.match(ok(lead, ['board']), /JOBS THAT NEED YOU \(1 of 1/, 'the board says the same');
});

test('done stays done, a no stays a no, whatever is said after it', () => {
  const {lead, machine} = team(), ada = machine();
  ok(lead, ['job', 'start', 'Stays', '--name', 'stays', '--to', 'Ada']); ok(ada, ['job', 'take', 'stays']);
  const sha = work(ada, 'task/stays', 'a.txt'); git(ada, 'push', '-q', '-u', 'origin', 'task/stays'); ok(ada, ['job', 'say', '--done', 'it stands']);
  ok(ada, ['job', 'say', 'removed my temp files']);
  assert.match(ok(lead, ['jobs']), /DONE, NOT LANDED, 0m: Ada .*since then: removed my temp files/);
  assert.match(ok(lead, ['job', 'tell', 'stays', 'thanks']), /It is done and stays so/); assert.doesNotMatch(ok(lead, ['jobs']), /since then/);
  assert.match(no(lead, ['jobs', 'close', 'stays']), /Land it first/);
  ok(lead, ['job', 'say', '--no', sha, 'it breaks on a phone', '--as', 'Bo']); git(ada, 'checkout', '-q', 'main');
  ok(ada, ['job', 'say', 'looking at it', '--commit', 'none']);
  assert.match(ok(lead, ['jobs']), new RegExp(`A NO STANDS, 0m: Ada .*to ${sha} from Bo: it breaks on a phone`));
  assert.match(no(ada, ['job', 'say', '--done', 'a', '--needs', 'b']), /one at a time/);
});

test('a reverted merge, a half that was reverted, and two finished ones that hold each other are not out', () => {
  const {lead, machine} = team(), ada = machine();
  const part = (name, files) => { ok(lead, ['job', 'start', `Part ${name}`, '--name', name, '--to', 'Ada']); git(ada, 'checkout', '-q', 'main'); git(ada, 'pull', '-q'); ok(ada, ['job', 'take', name]); for (const f of files) work(ada, `task/${name}`, f, `${f}\n`); git(ada, 'push', '-q', '-u', 'origin', `task/${name}`); ok(ada, ['job', 'say', '--done', `${name} is in`]); };
  part('merged', ['m1.txt', 'm2.txt']);
  let push = landOn(lead); git(lead, 'merge', '-q', '--no-ff', '--no-edit', 'origin/task/merged'); push();
  assert.match(ok(lead, ['jobs']), /OUT, .*Part merged/);
  git(lead, 'revert', '--no-edit', '-m', '1', 'HEAD'); push();
  assert.match(ok(lead, ['jobs']), /DONE, NOT LANDED, .*Part merged .*not all of it is on main any more/);
  part('half', ['h1.txt', 'h2.txt']);
  push = landOn(lead); git(lead, 'merge', '-q', '--no-edit', 'origin/task/half'); git(lead, 'rm', '-q', 'h1.txt'); git(lead, 'commit', '-qm', 'not this one'); push();
  assert.match(ok(lead, ['jobs']), /DONE, NOT LANDED, .*Part half .*not all of it is on main any more/, 'whatever the message says');
  part('one', ['1.txt']); part('two', ['2.txt']);
  git(ada, 'merge', '-q', '--no-edit', 'task/one'); git(ada, 'push', '-q'); git(ada, 'checkout', '-q', 'task/one'); git(ada, 'merge', '-q', 'task/two'); git(ada, 'push', '-q');
  const list = ok(lead, ['jobs']); assert.match(list, /DONE, NOT LANDED, .*Part one/); assert.match(list, /DONE, NOT LANDED, .*Part two/);
});

test('given anew, the worker reads the new brief, and a new job never takes the place of one', () => {
  const {lead, machine} = team(), ada = machine(), bo = machine(), cite = /recorded (\S+)/.exec(ok(lead, ['save', 'and in blue']))[1];
  ok(lead, ['job', 'start', 'photos', '--to', 'Ada', '--body', 'The old way.']); ok(ada, ['job', 'take', 'photos']); ok(ada, ['job', 'say', '--needs', 'How large?', '--commit', 'none']);
  assert.match(ok(lead, ['job', 'start', 'photos', '--to', 'Bo']), /started photos-2 for Bo[\s\S]*THE NAME WAS TAKEN: Ada \| photos \[photos\][\s\S]*recollector job give photos --to/);
  ok(lead, ['job', 'give', 'photos', '--to', 'Bo', '--body', 'The new way.', '--words', cite, '--done-when', 'it is blue', '--branch', 'blue']);
  assert.match(ok(ada, ['job']), /photos WENT TO Bo after you took it/);
  assert.match(ok(bo, ['job', 'take', 'photos']), /on a branch blue[\s\S]*The old way\.[\s\S]*GIVEN ANEW .* by the lead, to Bo\n\n> and in blue[\s\S]*The new way\.[\s\S]*Done when:\*\*\n+it is blue/);
  assert.match(ok(ada, ['job', 'say', '--needs', 'still mine?', '--commit', 'none']), /photos WENT TO Bo\. What you said is on its page for them/);
  assert.match(ok(bo, ['job']), /\(Ada had this job before\.\) still mine\?/);
  assert.match(no(lead, ['job', 'give', 'photos', '--to', 'Bo', '--after', 'photos']), /would wait for itself/);
});

test('long words are never marked as seen before they were shown, and a wait begins with what is already there', () => {
  const {lead, machine} = team(), m = machine(); ok(m, ['init', '--claude-code']);
  ok(lead, ['job', 'start', 'Long talks', '--name', 'long', '--to', 'Ada']); ok(m, ['job', 'take', 'long']);
  ok(lead, ['job', 'tell', 'long', '--body', '-'], {}, `${'word '.repeat(2600)}THE END`);
  const start = () => tool(m, ['hook', 'start'], {}, JSON.stringify({hook_event_name: 'SessionStart', source: 'startup', session_id: 's'})).stdout;
  assert.match(start(), /TOLD YOU .*[\s\S]*NOT ALL OF IT\. Read the rest now: recollector job/);
  assert.match(ok(m, ['job']), /THE END/);
  assert.match(ok(m, ['job']), /Nothing new\./);
  ok(m, ['job', 'say', '--needs', 'left?', '--commit', 'none']);
  const wait = spawnSync(process.execPath, [RECOLLECTOR, '--root', lead, 'jobs', '--wait', '--every', '1'], {encoding: 'utf8', env: ENV, timeout: 30000});
  assert.match(wait.stdout, /NEEDS YOU, 0m: Ada .*left\?/, 'it was asked before the wait began');
});

test('a push the project refuses keeps the words, a main branch of any name is known, a kept report is sent once', async () => {
  const {origin, lead, machine} = team(), m = machine();
  git(lead, 'branch', '-m', 'main', 'trunk'); git(lead, 'push', '-q', '-u', 'origin', 'trunk'); git(origin, 'symbolic-ref', 'HEAD', 'refs/heads/trunk'); git(lead, 'push', '-q', 'origin', ':main');
  const ada = machine(); ok(lead, ['job', 'start', 'On trunk', '--name', 'tr', '--to', 'Ada']); ok(ada, ['job', 'take', 'tr']);
  work(ada, 'task/tr', 't.txt'); git(ada, 'push', '-q', '-u', 'origin', 'task/tr');
  writeFileSync(join(ada, '.git/hooks/pre-push'), '#!/bin/sh\nexit 1\n', {mode: 0o755});
  assert.match(ok(ada, ['job', 'say', '--done', 'there']), /done on tr with task\/tr/, 'the hook of the project is for its code');
  const push = landOn(lead); git(lead, 'merge', '-q', '--no-edit', 'origin/task/tr'); git(lead, 'push', '-q', 'origin', 'trunk'); void push;
  assert.match(ok(lead, ['jobs']), /OUT, .*on trunk/);
  writeFileSync(join(origin, 'hooks/pre-receive'), '#!/bin/sh\necho not allowed >&2\nexit 1\n', {mode: 0o755});
  assert.match(no(ada, ['job', 'say', '--needs', 'kept?', '--commit', 'none']), /NOT SENT YET: origin refused it/);
  assert.match(ok(ada, ['job']), /NOT SENT YET \(1\): needs on tr, "kept\?"/);
  rmSync(join(origin, 'hooks/pre-receive'));
  await both([ada, 'jobs'], [ada, 'jobs'], [ada, 'job']);
  assert.equal(page(lead, 'tr') && (ok(lead, ['jobs']), page(lead, 'tr').match(/^kept\?$/gm).length), 1);
  void m;
});

test('two jobs in one checkout, and a job given anew: each report has the commit of its own work', () => {
  const {lead, machine} = team(), ada = machine();
  ok(lead, ['job', 'start', 'Alpha', '--to', 'Ada']); ok(lead, ['job', 'start', 'Beta', '--to', 'Ada']);
  ok(ada, ['job', 'take', 'alpha']); const a = work(ada, 'task/alpha', 'a.txt'); git(ada, 'push', '-q', '-u', 'origin', 'task/alpha');
  git(ada, 'checkout', '-q', 'main'); ok(ada, ['job', 'take', 'beta']); const b = work(ada, 'task/beta', 'b.txt'); git(ada, 'push', '-q', '-u', 'origin', 'task/beta');
  git(ada, 'checkout', '-q', 'main');
  assert.match(ok(ada, ['job', 'say', 'x', '--job', 'alpha']), new RegExp(`with task/alpha ${a}`), 'a branch named for the other job is not in question');
  git(ada, 'checkout', '-q', 'task/alpha'); assert.match(ok(ada, ['job', 'say', '--done', 'x', '--job', 'alpha']), new RegExp(`with task/alpha ${a}`));
  git(ada, 'checkout', '-q', 'task/beta'); assert.match(ok(ada, ['job', 'say', '--done', 'x']), new RegExp(`with task/beta ${b}`));
  const push = landOn(lead); git(lead, 'merge', '-q', '--no-edit', 'origin/task/alpha'); push();
  execFileSync('sleep', ['1.1']);
  ok(lead, ['job', 'give', 'alpha', '--to', 'Ada', '--body', 'Also the menu.']);
  assert.match(ok(ada, ['job', 'say', 'still here', '--job', 'alpha', '--commit', 'none']), /GIVEN ANEW .* by the lead, to Ada\n\nAlso the menu\.\nTake it again/);
  git(ada, 'checkout', '-q', 'task/alpha'); ok(ada, ['job', 'take', 'alpha']);
  assert.match(no(ada, ['job', 'say', '--done', 'the menu too']), /no commit of yours is seen here since the job was given/);
});

test('what landed and was changed, moved or repeated since is told apart from what was taken back or never came', () => {
  const {lead, machine} = team(), ada = machine(), block = n => `server ${n}\n  port 80\n  log on\n  gzip on\n  cache on\nend\n`;
  writeFileSync(join(lead, 'conf'), block('a').replace('  log on\n', '  log on\n  timeout 5\n') + block('b') + block('c')); writeFileSync(join(lead, 'five.txt'), '1\n2\n3\n4\n5\n6\n7\n8\n'); git(lead, 'add', '-A'); git(lead, 'commit', '-qm', 'files'); git(lead, 'push', '-q');
  const part = (name, change) => { ok(lead, ['job', 'start', `Part ${name}`, '--name', name, '--to', 'Ada']); git(ada, 'checkout', '-q', 'main'); git(ada, 'pull', '-q'); ok(ada, ['job', 'take', name]); git(ada, 'checkout', '-q', '-b', `task/${name}`); change(); git(ada, 'push', '-q', '-u', 'origin', `task/${name}`); ok(ada, ['job', 'say', '--done', `${name} is in`]); };
  const write = (file, text, say = file) => { writeFileSync(join(ada, file), text); git(ada, 'add', '-A'); git(ada, 'commit', '-qm', say); };
  part('repeat', () => write('conf', block('a').replace('  log on\n', '  log on\n  timeout 5\n') + block('b').replace('  log on\n', '  log on\n  timeout 5\n') + block('c')));
  assert.match(ok(lead, ['jobs']), /DONE, NOT LANDED, .*Part repeat/, 'the same lines in another block are not this change');
  part('twice', () => { write('five.txt', '1\n2\n3\n4\nfive\n6\n7\n8\n'); write('five.txt', '1\n2\n3\n4\nFIVE\n6\n7\n8\n'); });
  let push = landOn(lead); git(lead, 'merge', '-q', '--no-ff', '--no-edit', 'origin/task/twice'); push();
  assert.match(ok(lead, ['jobs']), /OUT, .*Part twice/);
  git(lead, 'revert', '--no-edit', '-m', '1', 'HEAD'); push();
  assert.match(ok(lead, ['jobs']), /DONE, NOT LANDED, .*Part twice .*not all of it is on main any more/);
  part('moves', () => write('s.txt', 'a line of its own\nand one more\n'));
  push = landOn(lead); git(lead, 'merge', '-q', '--no-edit', 'origin/task/moves'); mkdirSync(join(lead, 'lib')); git(lead, 'mv', 's.txt', 'lib/s.txt'); git(lead, 'commit', '-qm', 'moved'); push();
  assert.match(ok(lead, ['jobs']), /OUT, .*Part moves/, 'moved is not taken back');
  part('near', () => write('five.txt', '1\n2\n3\n4\nV\n6\n7\n8\n'));
  push = landOn(lead); writeFileSync(join(lead, 'five.txt'), '1\n2\n3\n4\n5\n6\nseven\n8\n'); git(lead, 'commit', '-qam', 'near it'); git(lead, 'merge', '-q', '--squash', 'origin/task/near'); git(lead, 'commit', '-qm', 'squash'); push();
  assert.match(ok(lead, ['jobs']), /OUT, .*Part near/, 'main had changed a line beside it');
});

test('nothing that was asked or refused goes away by itself', () => {
  const {lead, machine} = team(), ada = machine(), other = machine();
  ok(lead, ['job', 'start', 'Asks', '--name', 'asks', '--to', 'Ada']); ok(ada, ['job', 'take', 'asks']);
  ok(ada, ['job', 'say', '--needs', 'blue?', '--commit', 'none']);
  assert.match(no(lead, ['jobs', 'close', 'asks']), /still asks: "blue\?"/);
  ok(lead, ['job', 'give', 'asks', '--to', 'Ada', '--body', 'more']);
  assert.match(ok(lead, ['jobs']), /NEEDS YOU, .*blue\?/, 'given anew it is still asked');
  assert.match(no(other, ['job', 'take', 'asks', '--as', 'ada', '--none-such']), /has no option/);
  ok(ada, ['job', 'take', 'asks']); ok(other, ['job', 'take', 'asks', '--over']);
  assert.match(ok(ada, ['job', 'say', 'half done', '--commit', 'none']), /asks WENT TO Ada\. What you said is on its page for them/);
  assert.match(ok(other, ['job']), /\(Ada had this job before, in another checkout\.\) half done/);
  const sha = work(other, 'task/asks', 'x.txt'); git(other, 'push', '-q', '-u', 'origin', 'task/asks'); ok(other, ['job', 'say', 'built']);
  ok(lead, ['job', 'answer', 'asks', 'yes']); ok(lead, ['job', 'say', '--no', sha, 'too dark', '--as', 'Bo']);
  ok(other, ['job', 'say', '--done', 'left as it is', '--commit', 'none']);
  assert.match(ok(lead, ['jobs']), new RegExp(`A NO STANDS, .*to ${sha} from Bo: too dark`));
  assert.match(no(lead, ['jobs', 'close', 'asks']), /has a no to/);
});

test('the name of an open job beside one line of text is the job, and an answered question says so', () => {
  const {lead, machine} = team(), ada = machine();
  ok(lead, ['job', 'start', 'Build the letter page', '--to', 'Ada']); ok(lead, ['job', 'start', 'Other', '--to', 'Ada']);
  ok(ada, ['job', 'take', 'other']); ok(ada, ['job', 'take', 'build-the-letter-page']);
  assert.match(ok(ada, ['job', 'say', 'other', 'begun with it', '--commit', 'none']), /noted on other/);
  assert.match(ok(ada, ['job', 'say', '--needs', 'Which color?', 'build-the-letter-page', '--commit', 'none']), /noted on build-the-letter-page/);
  assert.match(ok(lead, ['jobs']), /NEEDS YOU, .*\| Which color\? \[build-the-letter-page\]/);
  assert.match(no(ada, ['job', 'say', 'other']), /say "<text>" --job other/);
  assert.match(ok(ada, ['job', 'say', 'the other page is next', '--commit', 'none']), /noted on build-the-letter-page/);
  ok(ada, ['job', 'say', '--needs', 'And the size?', '--commit', 'none']);
  ok(lead, ['job', 'answer', 'build-the-letter-page', 'blue, and large']);
  assert.match(ok(lead, ['jobs']), /AT WORK, .*you answered, not heard yet: blue, and large \[build/);
  ok(ada, ['job']);
  assert.match(ok(lead, ['jobs']), /you answered, they heard it: blue, and large \[build/);
  assert.match(ok(lead, ['job', 'start', 'A page of letters that people can turn over', '--to', 'Bo']), /started a-page-of-letters-that-people-can-turn for Bo/, 'a name ends with a whole word');
});

test('a last word, a yes with words and what somebody says who had the job before all reach the lead', () => {
  const {lead, machine} = team(), ada = machine(), bo = machine();
  const start = (name, to = 'Ada') => ok(lead, ['job', 'start', name, '--to', to]);
  start('warned'); ok(ada, ['job', 'take', 'warned']); let sha = work(ada, 'task/warned', 'w.txt'); git(ada, 'push', '-q', '-u', 'origin', 'task/warned'); ok(ada, ['job', 'say', '--done', 'it works']);
  const push = landOn(lead); git(lead, 'merge', '-q', '--no-edit', 'origin/task/warned'); push();
  assert.match(ok(lead, ['jobs']), /OUT, .*Warned|OUT, .*warned/);
  ok(ada, ['job', 'say', 'STOP: it deletes photos']);
  assert.match(no(lead, ['jobs', 'close', 'warned']), /after it was done was said: Ada: "STOP: it deletes photos"/);
  assert.match(ok(lead, ['jobs']), /1 needs you[\s\S]*SAID AFTER DONE, .*STOP: it deletes photos\. It is on main/);
  ok(lead, ['job', 'tell', 'warned', 'I look at it']); assert.match(ok(lead, ['jobs']), /OUT, .*warned/);
  ok(lead, ['job', 'say', '--yes', sha, 'but the phone test was not run', '--as', 'Cleo']);
  assert.match(ok(lead, ['jobs']), /SAID AFTER DONE, .*Cleo says yes: but the phone test was not run/);
  assert.match(ok(ada, ['job']), /A YES to [0-9a-f]+ from Cleo:\nbut the phone test was not run/);
  assert.match(ok(lead, ['jobs', 'close', 'warned', 'the test runs now']), /SAID AFTER IT WAS DONE: Cleo: "but the phone test/);
  ok(ada, ['job', 'say', 'the cause is line 40', '--job', 'warned']); ok(ada, ['job', 'say', 'bye', '--job', 'warned']);
  assert.match(ok(lead, ['jobs']), /SAID AFTER CLOSING, .*the cause is line 40 \/ bye/);
  assert.match(ok(lead, ['jobs', 'close', 'warned']), /PUT AWAY: Ada: "the cause is line 40", Ada: "bye"/);
  start('asked'); ok(ada, ['job', 'take', 'asked']); ok(ada, ['job', 'say', '--needs', 'blue?', '--commit', 'none']);
  assert.match(ok(lead, ['jobs', 'close', 'asked', 'superseded']), /NOT ANSWERED: Ada: "blue\?"/);
  start('handed'); ok(ada, ['job', 'take', 'handed']); ok(bo, ['job', 'take', 'handed', '--over', '--as', 'Bo']); ok(bo, ['job', 'say', '--done', 'read it', '--commit', 'none']);
  ok(ada, ['job', 'say', 'it fails on Windows', '--commit', 'none']);
  assert.match(ok(lead, ['jobs']), /SAID AFTER DONE, .*Ada: it fails on Windows/);
});

test('finished work is not lost when somebody else goes on with the job, nor a second branch of the same hand', () => {
  const {lead, machine} = team(), ada = machine(), bo = machine();
  ok(lead, ['job', 'start', 'Two hands', '--name', 'hands', '--to', 'Ada']); ok(ada, ['job', 'take', 'hands']);
  const one = work(ada, 'task/hands', 'a.txt'); git(ada, 'push', '-q', '-u', 'origin', 'task/hands'); ok(ada, ['job', 'say', '--done', 'the page']);
  assert.match(ok(lead, ['job', 'give', 'hands', '--to', 'Bo', '--body', 'also the menu']), new RegExp(`NOT OUT YET: task/hands ${one} of Ada`));
  assert.match(ok(bo, ['job', 'take', 'hands']), new RegExp(`DONE ON IT BEFORE, by Ada: task/hands ${one}\\. Begin from it`));
  work(bo, 'bo/menu', 'b.txt'); git(bo, 'push', '-q', '-u', 'origin', 'bo/menu'); ok(bo, ['job', 'say', '--done', 'the menu']);
  let push = landOn(lead); git(lead, 'fetch', '-q'); git(lead, 'merge', '-q', '--no-edit', 'origin/bo/menu'); push();
  assert.match(ok(lead, ['jobs']), new RegExp(`DONE, NOT LANDED, .*task/hands ${one}, which Ada made for it before, is not out`));
  assert.match(no(lead, ['jobs', 'close', 'hands']), /which Ada made for it before, is not out/);
  push = landOn(lead); git(lead, 'merge', '-q', '--no-edit', 'origin/task/hands'); push();
  assert.match(ok(lead, ['jobs']), /OUT, .*\[hands\]/);
  ok(lead, ['job', 'start', 'Parts', '--name', 'parts', '--to', 'Ada']); git(ada, 'checkout', '-q', 'main'); ok(ada, ['job', 'take', 'parts']);
  const p1 = work(ada, 'part1', 'p1.txt'); git(ada, 'checkout', '-q', 'main'); const p2 = work(ada, 'part2', 'p2.txt'); git(ada, 'push', '-q', '-u', 'origin', 'part2');
  assert.match(no(ada, ['job', 'say', '--done', 'all']), new RegExp(`new work on more than one branch, ${p2} \\(part2\\) and ${p1} \\(part1\\)`));
  assert.match(ok(ada, ['job', 'say', '--done', 'all', '--commit', p2]), new RegExp(`NOT IN IT: new work of yours in ${p1} \\(part1\\)`));
  git(ada, 'checkout', '-q', 'main'); assert.match(ok(ada, ['job', 'say', 'still here']), /NO COMMIT IS ON THIS REPORT/);
});

test('two in two worktrees of one repository each report their own', () => {
  const {lead, machine} = team(), ada = machine(), bo = temp();
  git(ada, 'worktree', 'add', '-q', '--detach', bo);
  for (const n of ['one', 'two']) ok(lead, ['job', 'start', n, '--to', n === 'one' ? 'Ada' : 'Bo']);
  ok(ada, ['job', 'take', 'one']); ok(bo, ['job', 'take', 'two']);
  const sha = work(bo, 'bo/two', 'b.txt'); git(bo, 'push', '-q', '-u', 'origin', 'bo/two');
  assert.match(no(ada, ['job', 'say', '--done', 'mine']), /no commit of yours is seen here/);
  assert.match(ok(bo, ['job', 'say', '--done', 'mine']), new RegExp(`with bo/two ${sha}`));
});

test('taken back is seen when it landed twice, when the same line went another way since, and not when somebody else was taken back', () => {
  const {lead, machine} = team(), ada = machine();
  writeFileSync(join(lead, 'n.txt'), '1\n2\n3\n4\n5\n6\n7\n8\n'); git(lead, 'add', '-A'); git(lead, 'commit', '-qm', 'n'); git(lead, 'push', '-q');
  const write = (dir, file, text) => { writeFileSync(join(dir, file), text); git(dir, 'add', '-A'); git(dir, 'commit', '-qm', file); };
  const begin = name => { ok(lead, ['job', 'start', name, '--name', name, '--to', 'Ada']); git(ada, 'checkout', '-q', 'main'); git(ada, 'pull', '-q'); ok(ada, ['job', 'take', name]); git(ada, 'checkout', '-q', '-b', `task/${name}`); };
  const say = (name, text = 'x') => { git(ada, 'push', '-q', '-u', 'origin', `task/${name}`); ok(ada, ['job', 'say', '--done', text]); };
  begin('again'); write(ada, 'first.txt', 'the first part of it, a whole line\n'); say('again', 'first');
  let push = landOn(lead); git(lead, 'merge', '-q', '--no-ff', '--no-edit', 'origin/task/again'); git(lead, 'revert', '--no-edit', '-m', '1', 'HEAD'); push();
  write(ada, 'second.txt', 'the second part of it, a whole line\n'); say('again', 'second');
  push = landOn(lead); git(lead, 'merge', '-q', '--no-ff', '--no-edit', 'origin/task/again'); push();
  assert.match(ok(lead, ['jobs']), /DONE, NOT LANDED, .*\[again\]/); assert.match(ok(lead, ['jobs']), /not all of it is on main any more \[again\]/);
  ok(lead, ['jobs', 'close', 'again', 'known']);
  begin('other'); write(ada, 'n.txt', '1\n2\n3\nFOUR\n5\n6\n7\n8\n'); write(ada, 'o.txt', 'a second file that belongs to it\n'); say('other');
  push = landOn(lead); git(lead, 'merge', '-q', '--no-ff', '--no-edit', 'origin/task/other'); git(lead, 'revert', '--no-edit', '-m', '1', 'HEAD'); write(lead, 'n.txt', '1\n2\n3\nvier\n5\n6\n7\n8\n'); push();
  assert.match(ok(lead, ['jobs']), /not all of it is on main any more \[other\]/);
  ok(lead, ['jobs', 'close', 'other', 'known']);
  ok(lead, ['job', 'start', 'late', '--to', 'Ada']); write(lead, 'theirs.txt', 'something that somebody else made, a whole line\n'); const theirs = git(lead, 'rev-parse', 'HEAD'); git(lead, 'push', '-q');
  git(ada, 'checkout', '-q', 'main'); git(ada, 'pull', '-q'); ok(ada, ['job', 'take', 'late']); git(ada, 'checkout', '-q', '-b', 'task/late'); write(ada, 'late.txt', 'what the job was for, a whole line\n'); say('late');
  git(lead, 'fetch', '-q'); git(lead, 'merge', '-q', '--ff-only', 'origin/task/late'); git(lead, 'revert', '--no-edit', theirs); git(lead, 'push', '-q');
  assert.match(ok(lead, ['jobs']), /OUT, .*\[late\]/, 'what somebody else took back is not this work');
});

test('what is said lies here first, and goes out once whatever happens to the command', () => {
  const {lead, machine} = team(), ada = machine();
  ok(lead, ['job', 'start', 'kept', '--to', 'Ada']); ok(ada, ['job', 'take', 'kept']);
  const url = git(ada, 'remote', 'get-url', 'origin'); git(ada, 'remote', 'set-url', 'origin', join(ada, 'nowhere'));
  for (const t of ['first', 'second']) assert.match(tool(ada, ['job', 'say', t, '--job', 'kept', '--commit', 'none']).stdout, /NOT SENT YET/);
  const dir = join(ada, '.git/recollector-job-unsent'), files = readdirSync(dir); assert.equal(files.length, 2);
  git(ada, 'remote', 'set-url', 'origin', url);
  writeFileSync(join(dir, `${Date.now()}-999999-aaaaaaaa.json`), JSON.stringify({...JSON.parse(readFileSync(join(dir, files[0]), 'utf8')), text: 'third'}));
  const out = ok(ada, ['jobs']); for (const t of ['first', 'second', 'third']) assert.match(out, new RegExp(`sent what was kept: says on kept, "${t}"`));
  writeFileSync(join(dir, files[0]), JSON.stringify({id: 'kept', who: 'Ada', kind: 'says', text: 'first', facts: {}, stamp: /^### (\S+ \S+) UTC, Ada: says\n(?:.*\n)?first$/m.exec(page(lead, 'kept'))?.[1] || '', took: -1}));
  git(lead, 'fetch', '-q', 'origin', '+recollector-jobs:refs/remotes/origin/recollector-jobs'); 
  ok(ada, ['jobs']); assert.equal(readdirSync(dir).length, 0);
});

test('a moved picture, a line changed beside it since, a fork and a clock that is wrong change nothing', () => {
  const {lead, machine} = team(), ada = machine(), upstream = temp();
  const write = (dir, file, text) => { writeFileSync(join(dir, file), text); git(dir, 'add', '-A'); git(dir, 'commit', '-qm', file); };
  write(lead, 'n.txt', '1\n2\n3\n4\n5\n6\n7\n8\n'); git(lead, 'push', '-q');
  ok(lead, ['job', 'start', 'pic', '--to', 'Ada']); git(ada, 'pull', '-q'); ok(ada, ['job', 'take', 'pic']); git(ada, 'checkout', '-q', '-b', 'task/pic');
  writeFileSync(join(ada, 'n.txt'), '1\n2\n3\nfour is changed here\n5\n6\n7\n8\n'); write(ada, 'p.png', Buffer.from([137, 80, 78, 71, 0, 1, 2, 3, 0, 255])); git(ada, 'push', '-q', '-u', 'origin', 'task/pic'); ok(ada, ['job', 'say', '--done', 'x']);
  git(lead, 'fetch', '-q'); git(lead, 'merge', '-q', '--squash', 'origin/task/pic'); git(lead, 'commit', '-qm', 'squashed'); git(lead, 'push', '-q');
  assert.match(ok(lead, ['jobs']), /OUT, .*\[pic\]/);
  mkdirSync(join(lead, 'img')); git(lead, 'mv', 'p.png', 'img/p.png'); write(lead, 'n.txt', '1\n2\nthree\nfour is changed here\n5\n6\n7\n8\n'); git(lead, 'push', '-q');
  assert.match(ok(lead, ['jobs']), /OUT, .*\[pic\]/);
  git(upstream, 'init', '-q', '--bare', '-b', 'main'); git(ada, 'remote', 'add', 'fork', upstream);
  ok(lead, ['job', 'start', 'forked', '--to', 'Ada']); git(ada, 'checkout', '-q', 'main'); git(ada, 'pull', '-q'); ok(ada, ['job', 'take', 'forked']);
  const sha = work(ada, 'task/forked', 'f.txt'); git(ada, 'push', '-q', 'fork', 'task/forked');
  assert.match(ok(ada, ['job', 'say', '--done', 'x']), new RegExp(`done on forked with task/forked ${sha}\n`));
  git(lead, 'remote', 'add', 'upstream', upstream); git(ada, 'push', '-q', 'fork', 'task/forked:main'); git(lead, 'fetch', '-q', 'upstream');
  assert.match(ok(lead, ['jobs']), /OUT, .*on upstream\/main \[forked\]/);
  ok(lead, ['job', 'start', 'clock', '--to', 'Ada']); later(lead, 'clock', -60); git(ada, 'checkout', '-q', 'main'); ok(ada, ['job', 'take', 'clock']); work(ada, 'task/clock', 'c.txt'); git(ada, 'push', '-q', '-u', 'origin', 'task/clock');
  assert.match(ok(ada, ['job', 'say', '--done', 'x']), /done on clock with task\/clock/, 'the lead is an hour ahead');
});

test('the same worker\'s first piece stays on the list too, and what came after it and holds it does not', () => {
  const {lead, machine} = team(), ada = machine(), bo = machine();
  const begin = name => { ok(lead, ['job', 'start', name, '--to', 'Ada']); git(ada, 'checkout', '-q', 'main'); git(ada, 'pull', '-q'); ok(ada, ['job', 'take', name]); };
  begin('twice'); const first = work(ada, 'task/twice', 'a.txt', 'the first piece of it, one whole line\n'); git(ada, 'push', '-q', '-u', 'origin', 'task/twice'); ok(ada, ['job', 'say', '--done', 'first']);
  execFileSync('sleep', ['1.1']); ok(lead, ['job', 'give', 'twice', '--to', 'Ada', '--body', 'also the menu']);
  assert.match(ok(ada, ['job', 'take', 'twice']), new RegExp(`DONE ON IT BEFORE, by Ada: task/twice ${first}`));
  git(ada, 'checkout', '-q', 'main'); work(ada, 'other/menu', 'b.txt', 'the menu, one whole line of it\n'); git(ada, 'push', '-q', '-u', 'origin', 'other/menu'); ok(ada, ['job', 'say', '--done', 'the menu']);
  let push = landOn(lead); git(lead, 'merge', '-q', '--no-edit', 'origin/other/menu'); push();
  assert.match(ok(lead, ['jobs']), new RegExp(`DONE, NOT LANDED, .*task/twice ${first}, which Ada made for it before, is not out`));
  push = landOn(lead); git(lead, 'merge', '-q', '--squash', 'origin/task/twice'); git(lead, 'commit', '-qm', 's'); push();
  assert.match(ok(lead, ['jobs']), /OUT, .*\[twice\]/); ok(lead, ['jobs', 'close', 'twice']);
  begin('better'); work(ada, 'task/better', 'c.txt', 'a line that Ada wrote for the page\n'); git(ada, 'push', '-q', '-u', 'origin', 'task/better'); ok(ada, ['job', 'say', 'half']);
  ok(lead, ['job', 'give', 'better', '--to', 'Bo']); git(bo, 'fetch', '-q'); ok(bo, ['job', 'take', 'better']); git(bo, 'checkout', '-q', '-b', 'bo/better', 'origin/main'); git(bo, 'cherry-pick', 'origin/task/better');
  work(bo, 'bo/better', 'c.txt', 'a line that Bo made better for the page\n'); git(bo, 'push', '-q', '-u', 'origin', 'bo/better'); ok(bo, ['job', 'say', '--done', 'made better']);
  push = landOn(lead); git(lead, 'merge', '-q', '--squash', 'origin/bo/better'); git(lead, 'commit', '-qm', 's'); push();
  assert.match(ok(lead, ['jobs']), /OUT, .*\[better\]/, 'what Bo made better holds what Ada wrote');
});

test('a second branch is only new work when it is not in the first one', () => {
  const {lead, machine} = team(), ada = machine();
  const begin = name => { ok(lead, ['job', 'start', name, '--to', 'Ada']); git(ada, 'checkout', '-q', 'main'); git(ada, 'pull', '-q'); ok(ada, ['job', 'take', name]); };
  begin('squashed'); work(ada, 'try', 'a.txt', 'one\n'); work(ada, 'try', 'a.txt', 'one\ntwo\n'); git(ada, 'checkout', '-q', '-b', 'fresh', 'main'); git(ada, 'merge', '-q', '--squash', 'try'); git(ada, 'commit', '-qm', 'all of it'); git(ada, 'push', '-q', '-u', 'origin', 'fresh');
  assert.match(ok(ada, ['job', 'say', '--done', 'x']), /done on squashed with fresh/);
  begin('turns'); const other = work(ada, 'colors', 'b.txt', 'blue\n'); git(ada, 'push', '-q', '-u', 'origin', 'colors'); ok(ada, ['job', 'say', '--done', 'x']);
  begin('after'); git(ada, 'checkout', '-q', 'colors'); assert.match(no(ada, ['job', 'say', '--done', 'x']), /no commit of yours/, `${other} was reported for the other job`);
  git(ada, 'checkout', '-q', 'main'); work(ada, 'sizes', 'c.txt', 'large\n'); git(ada, 'push', '-q', '-u', 'origin', 'sizes'); assert.match(ok(ada, ['job', 'say', '--done', 'x']), /done on after with sizes/);
  begin('dropped'); const bad = work(ada, 'bad-try', 'd.txt', 'no good\n'); git(ada, 'checkout', '-q', 'main'); const good = work(ada, 'good-try', 'e.txt', 'good\n'); git(ada, 'push', '-q', '-u', 'origin', 'good-try');
  assert.match(no(ada, ['job', 'say', '--done', 'x']), /more than one branch/); ok(ada, ['job', 'say', '--done', 'x', '--commit', good]);
  assert.match(ok(lead, ['jobs']), new RegExp(`good-try ${good}, not in it: ${bad} \\(bad-try\\)`));
});

test('work made on main itself, a fork beside it, and a warning before the landing', async () => {
  const {lead, machine} = team(), ada = machine(), fork = temp();
  ok(lead, ['job', 'start', 'direct', '--to', 'Ada']); writeFileSync(join(lead, 'x.txt'), 'something of somebody else, a whole line\n'); git(lead, 'add', '-A'); git(lead, 'commit', '-qm', 'x'); const theirs = git(lead, 'rev-parse', 'HEAD'); git(lead, 'push', '-q');
  ok(ada, ['job', 'take', 'direct']); git(ada, 'pull', '-q'); work(ada, 'main', 'd.txt', 'what she made on main, a whole line\n'); git(ada, 'push', '-q'); ok(ada, ['job', 'say', '--done', 'x']);
  git(lead, 'pull', '-q'); git(lead, 'revert', '--no-edit', theirs); git(lead, 'push', '-q');
  assert.match(ok(lead, ['jobs']), /OUT, .*\[direct\]/); ok(lead, ['jobs', 'close', 'direct']);
  git(fork, 'init', '-q', '--bare', '-b', 'main'); git(ada, 'remote', 'add', 'mine', fork); git(lead, 'remote', 'add', 'ada', fork); git(lead, 'remote', 'add', 'upstream', fork);
  ok(lead, ['job', 'start', 'forked', '--to', 'Ada']); ok(ada, ['job', 'take', 'forked']); work(ada, 'task/forked', 'f.txt', 'made in a fork, a whole line\n'); git(ada, 'push', '-q', '-u', 'origin', 'task/forked'); git(ada, 'push', '-q', 'mine', 'task/forked:main'); ok(ada, ['job', 'say', '--done', 'x']);
  git(lead, 'fetch', '-q', 'ada'); assert.match(ok(lead, ['jobs']), /DONE, NOT LANDED, .*\[forked\]\n\(DONE, NOT LANDED: bring its branch to main and push that\)/, 'somebody\'s own fork is not where it goes out');
  const wait = spawn(process.execPath, [RECOLLECTOR, '--root', lead, 'jobs', '--wait', '--every', '1'], {env: ENV}), out = []; wait.stdout.on('data', d => out.push(String(d))); const ended = new Promise(r => wait.on('exit', r));
  await new Promise(r => setTimeout(r, 2500)); assert.equal(out.join(''), ''); ok(ada, ['job', 'say', 'STOP, do not land it']);
  await ended; assert.match(out.join(''), /STOP, do not land it/);
  git(lead, 'fetch', '-q', 'upstream'); assert.match(ok(lead, ['jobs']), /on upstream\/main/); assert.match(ok(lead, ['jobs', 'close', 'forked']), /closed forked and its item forked/, 'the folder of the items was gone, since the last one was closed');
});

test('what a hand types first does what it says, and a report names the branch origin has', () => {
  const {lead, machine} = team(), ada = machine();
  ok(lead, ['job', 'start', 'Letters', '--to', 'Ada']); ok(ada, ['job', 'take', 'letters']);
  git(ada, 'checkout', '-q', '-b', 'mono'); writeFileSync(join(ada, 'a.txt'), 'one\n'); git(ada, 'add', '-A'); git(ada, 'commit', '-qm', 'a'); git(ada, 'push', '-q', 'origin', 'mono');
  const sha = work(ada, 'mono', 'b.txt'); git(ada, 'push', '-q', 'origin', 'HEAD:task/letters');
  assert.match(ok(ada, ['job', 'done', 'letters', 'they stand']), new RegExp(`done on letters with task/letters ${sha}`));
  assert.match(ok(lead, ['jobs']), new RegExp(`DONE, NOT LANDED, 0m: Ada \\| Letters \\| task/letters ${sha} \\[letters\\]`));
  assert.match(ok(lead, ['job', 'answer', 'letters', 'good, I land it']), /told Ada on letters/);
  assert.match(ok(lead, ['job', 'letters']), /Letters \[letters\][\s\S]*told \| good, I land it/);
  assert.match(ok(lead, ['job', 'close', 'letters', 'not needed any more']), /closed letters/);
  assert.match(no(lead, ['job', 'lettres']), /job has no "lettres"/);
});

test('of a commit the lead never had, nobody says that it is out or that it is not', () => {
  const {lead, machine} = team(), ada = machine();
  ok(lead, ['job', 'start', 'turned', '--to', 'Ada']); ok(ada, ['job', 'take', 'turned']);
  const first = work(ada, 'task/turned', 'a.txt', 'a line of the first half\n'); git(ada, 'push', '-q', '-u', 'origin', 'task/turned'); ok(ada, ['job', 'say', 'half']);
  git(ada, 'commit', '-q', '--amend', '-m', 'said better'); git(ada, 'push', '-q', '--force'); ok(lead, ['job', 'give', 'turned', '--to', 'Ada']); ok(ada, ['job', 'take', 'turned', '--over']); ok(ada, ['job', 'say', '--done', 'whole', '--commit', 'HEAD']);
  const push = landOn(lead); git(lead, 'merge', '-q', '--no-edit', 'origin/task/turned'); push();
  const list = ok(lead, ['jobs']);
  assert.ok(/OUT, .*\[turned\]/.test(list) || list.includes(`${first}, which Ada made for it before, was never here, so nobody can tell whether it is out`), list);
  assert.doesNotMatch(list, /before, is not out/);
});
