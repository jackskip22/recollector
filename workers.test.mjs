import {test} from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync, spawnSync} from 'node:child_process';
import {mkdirSync, mkdtempSync, readFileSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname, join, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';

const RECOLLECTOR = resolve(dirname(fileURLToPath(import.meta.url)), 'recollector.mjs');
const ENV = {...process.env, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null'};
const run = (root, args, input = '') => spawnSync(process.execPath, [RECOLLECTOR, '--root', root, ...args], {encoding: 'utf8', input, env: ENV});
const stamp = hoursAgo => new Date(Date.now() - hoursAgo * 3600e3).toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z').slice(0, 13) + 'Z';
function project({lane = 'sync'} = {}) {
  const root = mkdtempSync(join(tmpdir(), 'workers-'));
  execFileSync('git', ['init', '-q'], {cwd: root, env: ENV});
  run(root, ['init']);
  writeFileSync(join(root, 'records/config.json'), JSON.stringify({timezone: 'UTC', lanes: {sync: {name: 'Sync'}}, mail: {folder: 'mail'}}, null, 2));
  writeFileSync(join(root, 'records/workers.json'), JSON.stringify({lane: 'sync', workers: [
    {id: 'CV1', session: 'session_cv1'}, {id: 'CV2', session: 'session_cv2'}, {id: 'ig5', slots: ['IOS1', 'AND1']}]}, null, 2));
  if (lane) run(root, ['lane', lane, '--mine']);
  return root;
}
function mail(root, to, from, hoursAgo) {
  mkdirSync(join(root, 'mail', to), {recursive: true});
  writeFileSync(join(root, 'mail', to, `${stamp(hoursAgo)}-${from}-note.md`), `---\nfrom: ${from}\nto: ${to}\nsubject: note\n---\n\nbody\n`);
}
const idleBlock = out => [...String(out).matchAll(/^- IDLE [^\n]*$/gm)].map(m => m[0]).join('\n');

test('IDLE is the board\'s first line: every worker with no job from the lead for two hours, with how long, and each slot by its own mail', () => {
  const root = project();
  mail(root, 'cv1', 'lead', 3);
  mail(root, 'lead', 'cv1', 0.2);
  mail(root, 'cv2', 'lead', 1);
  mail(root, 'lead', 'ios1', 0.5);
  mail(root, 'and1', 'lead', 5);
  const out = run(root, ['board', 'sync']).stdout, first = out.split('\n').slice(0, 3);
  assert.equal(first[0], 'IDLE (2 with no job from the lead for over 2h: give each a job now, then recollector worker <id> job):', out);
  assert.deepEqual(first.slice(1), ['- IDLE CV1: no job for 3h', '- IDLE AND1 (ig5): no mail for 5h'], out);
  assert.match(out.split('\n')[3], /^BOARD/, 'the board line comes after IDLE');
  assert.doesNotMatch(idleBlock(out), /CV2|IOS1/);
});

test('a job from the lead (send_message to its session) clears a worker, and a slot\'s own mail clears that slot only', () => {
  const root = project();
  mail(root, 'lead', 'ios1', 0.2);
  const before = idleBlock(run(root, ['board', 'sync']).stdout);
  assert.match(before, /CV1/); assert.doesNotMatch(before, /IOS1/, 'IOS1 mailed in the last two hours');
  assert.match(before, /AND1 \(ig5\)/, 'AND1, ig5\'s other slot, has no mail of its own');
  run(root, ['hook', 'pre'], JSON.stringify({tool_name: 'mcp__claude-code-remote__send_message', tool_input: {session_id: 'session_cv1', message: 'Lead to CV1: build the roster.'}}));
  assert.doesNotMatch(idleBlock(run(root, ['board', 'sync']).stdout), /CV1/);
});

test('the lead records a job by hand for a worker or a slot; a reply is recorded but is not a job', () => {
  const root = project();
  run(root, ['worker', 'CV2', 'job', 'still on the walk']);
  run(root, ['worker', 'AND1', 'job', 'the 1.3.0 bundle']);
  run(root, ['worker', 'CV1', 'word', 'replied with its tip']);
  run(root, ['hook', 'prompt'], JSON.stringify({prompt: '<cross-session-message from-session="session_cv1">CV1 to lead: done.</cross-session-message>'}));
  const idle = idleBlock(run(root, ['board', 'sync']).stdout);
  assert.doesNotMatch(idle, /CV2|AND1/);
  assert.match(idle, /CV1/, 'a word from CV1 is not a job from the lead');
  assert.match(idle, /IOS1/);
  assert.notEqual(run(root, ['worker', 'nobody', 'job']).status, 0, 'only a worker or slot on the roster');
});

test('every hook names the idle workers first: start and prompt each time, the pre hook at most every 30 minutes, and nothing refuses', () => {
  const root = project();
  mail(root, 'cv1', 'lead', 1); mail(root, 'and1', 'lead', 1);
  mail(root, 'cv2', 'lead', 3); mail(root, 'lead', 'ios1', 6);
  const want = ['IDLE (2 with no job from the lead for over 2h: give each a job now, then recollector worker <id> job):', '- IDLE CV2: no job for 3h', '- IDLE IOS1 (ig5): no mail for 6h'];
  const start = run(root, ['hook', 'start'], JSON.stringify({source: 'startup'})).stdout.split('\n');
  assert.deepEqual(start.slice(0, 3), want, start.slice(0, 6).join('\n'));
  const prompt = run(root, ['hook', 'prompt'], JSON.stringify({prompt: 'how is the converter going'})).stdout.split('\n');
  assert.deepEqual(prompt.slice(0, 3), want, prompt.slice(0, 6).join('\n'));
  const pre = () => run(root, ['hook', 'pre'], JSON.stringify({tool_name: 'Bash', tool_input: {command: 'git status'}})).stdout.trim();
  const first = JSON.parse(pre()).hookSpecificOutput.additionalContext;
  assert.ok(first.startsWith(want.join('\n')), first);
  assert.equal(pre(), '', 'the pre hook says it once in 30 minutes');
  const stop = run(root, ['hook', 'stop'], JSON.stringify({stop_hook_active: false}));
  assert.equal(stop.status, 0); assert.equal(stop.stdout.trim(), '', 'the Stop hook never refuses for idle workers (no automatic blockers)');
  run(root, ['worker', 'CV2', 'job', 'the converter walk']); run(root, ['worker', 'IOS1', 'job', 'the TestFlight build']);
  assert.doesNotMatch(run(root, ['hook', 'prompt'], JSON.stringify({prompt: 'next'})).stdout, /IDLE/, 'every worker has a job');
  const worker = project({lane: ''});
  mail(worker, 'cv2', 'lead', 3);
  assert.doesNotMatch(run(worker, ['hook', 'prompt'], JSON.stringify({prompt: 'next'})).stdout, /^IDLE/m, 'a worker\'s own machine is not the lane that runs them');
});

test('before prints IDLE first while a worker has had no job for over two hours, and refuses nothing for it, on the lane that runs them', () => {
  const root = project();
  mail(root, 'cv1', 'lead', 1); mail(root, 'cv2', 'lead', 1);
  mail(root, 'and1', 'lead', 1); mail(root, 'lead', 'ios1', 1.5);
  const quiet = run(root, ['before', '--kind', 'message', 'The bundle is on its way.']);
  assert.equal(quiet.status, 0); assert.doesNotMatch(quiet.stdout, /IDLE/, 'every job under two hours old');
  const late = project();
  mail(late, 'cv1', 'lead', 1); mail(late, 'and1', 'lead', 1); mail(late, 'lead', 'ios1', 1);
  mail(late, 'cv2', 'lead', 5); mail(late, 'lead', 'cv2', 0.1);
  const shown = run(late, ['before', '--kind', 'message', 'The bundle is on its way.']);
  assert.equal(shown.status, 0, 'no automatic blockers: an idle worker never refuses the message');
  assert.deepEqual(shown.stdout.split('\n').slice(0, 2), ['IDLE (1 with no job from the lead for over 2h: give it a job now, then recollector worker <id> job):', '- IDLE CV2: no job for 5h'], shown.stdout);
  assert.match(shown.stdout, /^PASS \(stamped/m);
  const worker = project({lane: ''});
  mail(worker, 'cv2', 'lead', 5);
  assert.doesNotMatch(run(worker, ['before', '--kind', 'message', 'CV1 to lead: done.']).stdout, /IDLE/, 'a worker\'s own machine is not the lane that runs them');
});

test('every worker on records/workers.json shows once, with its last job and word, the same in TEAM and on the board', () => {
  const root = mkdtempSync(join(tmpdir(), 'workers-team-'));
  execFileSync('git', ['init', '-q', '--initial-branch=main'], {cwd: root, env: ENV});
  run(root, ['init', '--mail']);
  run(root, ['lane', 'sync', '--mine']);
  for (const [to, from] of [['cv1', 'lead'], ['ios1', 'lead'], ['lead', 'ios1']]) run(root, ['mail', 'send', to, '--from', from, '--body', 'work']);
  writeFileSync(join(root, 'records/workers.json'), JSON.stringify({lane: 'sync', workers: [{id: 'CV1', session: 's1'}, {id: 'CV2', session: 's2'}, {id: 'NX5', session: 's5'}, {id: 'ig5', slots: ['IOS1']}]}));
  mkdirSync(join(root, 'records/lanes'), {recursive: true});
  writeFileSync(join(root, 'records/lanes/workers.tsv'), `x\t${Date.now() - 1.5 * 3600e3}\tNX5\tjob\tnote\n`);
  const block = out => { const m = /^TEAM \(4 on records\/workers\.json[^\n]*\n((?:- [^\n]*\n?)*)/m.exec(out); return m ? m[1].trim().split('\n') : []; };
  const team = block(run(root, ['now']).stdout), board = block(run(root, ['board', 'sync']).stdout);
  assert.deepEqual(board, team, 'the board and now print the same TEAM');
  for (const id of ['CV1', 'CV2', 'NX5', 'ig5 \\(IOS1\\)', 'IOS1 \\(ig5\\)']) assert.equal(team.filter(l => new RegExp(`^- (IDLE )?${id}:`).test(l)).length, 1, `${id} once in\n${team.join('\n')}`);
  assert.ok(team.includes('- NX5: last job 2h ago, no word on record'), team.join('\n'));
  assert.ok(team.includes('- IDLE CV2: no job on record, no word on record'), team.join('\n'));
  assert.ok(team.includes('- IOS1 (ig5): last job 1h ago, last word 1h ago'), team.join('\n'));
  assert.ok(team.includes('- ig5 (IOS1): no job on record, no word on record'), team.join('\n'));
});

test('a worker that mails but is missing from records/workers.json is flagged to be added; the inbox, lanes and others are not', () => {
  const root = mkdtempSync(join(tmpdir(), 'workers-unlisted-'));
  execFileSync('git', ['init', '-q', '--initial-branch=main'], {cwd: root, env: ENV});
  run(root, ['init', '--mail']);
  writeFileSync(join(root, 'records/config.json'), JSON.stringify({...JSON.parse(readFileSync(join(root, 'records/config.json'), 'utf8')), lanes: {sync: {name: 'Sync'}}}));
  run(root, ['lane', 'sync', '--mine']);
  for (const [to, from] of [['lead', 'cv1'], ['lead', 'btl1'], ['all', 'sync'], ['cv1', 'lead'], ['lead', 'bot']]) run(root, ['mail', 'send', to, '--from', from, '--body', 'work']);
  mkdirSync(join(root, 'mail', 'lead'), {recursive: true});
  writeFileSync(join(root, 'mail', 'lead', `${new Date().toISOString().replace(/[-:]/g, '').slice(0, 13)}Z-c02-journey.txt`), 'rows\n');
  writeFileSync(join(root, 'records/workers.json'), JSON.stringify({lane: 'sync', others: ['bot'], workers: [{id: 'CV1', session: 's1'}]}));
  for (const out of [run(root, ['now']).stdout, run(root, ['board', 'sync']).stdout]) {
    const flag = out.split('\n').find(l => l.startsWith('- NOT ON THE ROSTER')) || '';
    assert.match(flag, /^- NOT ON THE ROSTER: btl1 mails the team \(last 48h\)\. Add it to records\/workers\.json, or to its others list$/, out);
  }
});

test('TEAM and IDLE read one source: a worker given a job in the last 2h is idle in neither, one without (a word is not a job) is idle in both', () => {
  const root = mkdtempSync(join(tmpdir(), 'workers-team-idle-'));
  execFileSync('git', ['init', '-q', '--initial-branch=main'], {cwd: root, env: ENV});
  run(root, ['init', '--mail']);
  run(root, ['lane', 'sync', '--mine']);
  writeFileSync(join(root, 'records/workers.json'), JSON.stringify({lane: 'sync', workers: [{id: 'NX5', session: 's5'}, {id: 'NX6', session: 's6'}, {id: 'CV3', session: 's3'}]}));
  run(root, ['mail', 'send', 'nx5', '--from', 'lead', '--body', 'start']);
  const wt = join(root, '.mailwt');
  execFileSync('git', ['worktree', 'add', '-q', wt, 'mail'], {cwd: root, env: ENV});
  execFileSync('git', ['rm', '-q', '-r', 'mail'], {cwd: wt, env: ENV});
  mkdirSync(join(wt, 'mail', 'lead'), {recursive: true});
  for (const w of ['nx5', 'nx6', 'cv3']) {
    mkdirSync(join(wt, 'mail', w), {recursive: true});
    writeFileSync(join(wt, 'mail', w, `${stamp(31)}-lead-job.md`), '---\nfrom: lead\n---\n\njob\n');
    writeFileSync(join(wt, 'mail', 'lead', `${stamp(30)}-${w}-report.md`), `---\nfrom: ${w}\n---\n\nreport\n`);
  }
  execFileSync('git', ['add', '-A'], {cwd: wt, env: ENV});
  execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'old mail'], {cwd: wt, env: ENV});
  const t = h => Date.now() - h * 3600e3;
  mkdirSync(join(root, 'records/lanes'), {recursive: true});
  writeFileSync(join(root, 'records/lanes/workers.tsv'), `x\t${t(1)}\tNX5\tjob\tnote\nx\t${t(3)}\tNX6\tword\tnote\n`);
  const out = run(root, ['now']).stdout;
  const teamIdle = [...out.matchAll(/^- IDLE (\S+?):/gm)].map(m => m[1].toLowerCase()).sort();
  const boardIdle = [...new Set([...idleBlock(run(root, ['board']).stdout).matchAll(/^- IDLE (\S+?):/gm)].map(m => m[1].toLowerCase()))].sort();
  assert.deepEqual(teamIdle, ['cv3', 'nx6'], out);
  assert.deepEqual(boardIdle, teamIdle, 'the board and TEAM agree');
});
