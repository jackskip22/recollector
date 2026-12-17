import {test} from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync, spawnSync} from 'node:child_process';
import {mkdtempSync, readFileSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname, join, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';

const RECOLLECTOR = resolve(dirname(fileURLToPath(import.meta.url)), 'recollector.mjs');
const ENV = {...process.env, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null'};
const run = (root, args) => spawnSync(process.execPath, [RECOLLECTOR, '--root', root, ...args], {encoding: 'utf8', env: ENV});
function project() {
  const root = mkdtempSync(join(tmpdir(), 'jobs-'));
  execFileSync('git', ['init', '-q'], {cwd: root, env: ENV});
  run(root, ['init']);
  writeFileSync(join(root, 'records/config.json'), JSON.stringify({timezone: 'UTC'}, null, 2));
  return root;
}
const opened = out => /opened (?:work )?item ([a-z0-9-]+)/.exec(out)?.[1];

test('a project with no job opens work freely until its first job', () => {
  const root = project();
  const r = run(root, ['item', 'open', 'Fix the save button']);
  assert.equal(r.status, 0, r.stderr);
});

test('once a job is open, new work opens under a job or as a job, and the refusal lists the jobs', () => {
  const root = project();
  const j = run(root, ['job', 'open', 'iOS apps in the App Store', '--holder', 'lead']);
  assert.equal(j.status, 0, j.stderr);
  const job = opened(j.stdout);
  assert.match(readFileSync(join(root, 'records/work', `${job}.md`), 'utf8'), /^title: Job: iOS apps in the App Store$/m);
  const loose = run(root, ['item', 'open', 'Fix the iPad split']);
  assert.notEqual(loose.status, 0);
  assert.match(loose.stderr + loose.stdout, new RegExp(`new work opens under a job[\\s\\S]*${job}`));
  const wrong = run(root, ['item', 'open', 'Fix the iPad split', '--job', 'no-such-job']);
  assert.notEqual(wrong.status, 0);
  assert.match(wrong.stderr + wrong.stdout, /no open job no-such-job/);
  const piece = run(root, ['item', 'open', 'Fix the iPad split', '--job', job, '--holder', 'Carbon']);
  assert.equal(piece.status, 0, piece.stderr);
  const idea = run(root, ['item', 'idea', 'A widget']);
  assert.notEqual(idea.status, 0, 'an idea is work too: it opens under a job');
  assert.equal(run(root, ['item', 'open', 'Windows apps in the Store', '--tags', 'job']).status, 0, 'a new job needs no job above it');
});

test('the board shows each job with the work under it, and jobs <id> shows one job whole', () => {
  const root = project();
  const job = opened(run(root, ['job', 'open', 'iOS apps in the App Store', '--holder', 'lead']).stdout);
  run(root, ['item', 'open', 'Fix the iPad split', '--job', job, '--holder', 'Carbon']);
  run(root, ['item', 'open', 'Real-device runs', '--job', job, '--holder', 'lead']);
  const board = run(root, ['board']).stdout;
  assert.match(board, /^JOB iOS apps in the App Store \[lead\]: 2 open/m);
  assert.match(board, /^ {2}- Fix the iPad split \| Carbon/m);
  assert.doesNotMatch(board, /^IN FLIGHT/m);
  const one = run(root, ['jobs', job]).stdout;
  assert.match(one, /Fix the iPad split \| Carbon/);
  assert.match(one, /Real-device runs \| lead/);
});

test('a job stays open while a piece under it is open', () => {
  const root = project();
  const job = opened(run(root, ['job', 'open', 'iOS apps in the App Store', '--holder', 'lead']).stdout);
  const piece = opened(run(root, ['item', 'open', 'Fix the iPad split', '--job', job]).stdout);
  const early = run(root, ['item', 'done', job, '--outcome', 'shipped']);
  assert.match(early.stdout, new RegExp(`kept open ${job} as closing[\\s\\S]*piece ${piece}`));
  assert.equal(run(root, ['item', 'done', piece, '--outcome', 'landed']).status, 0);
  const late = run(root, ['item', 'done', job, '--outcome', 'shipped']);
  assert.match(late.stdout, /closed work item/);
});

test('landed is not done: a close on a landing alone keeps the item open with its next, and --seen closes it', () => {
  const root = project();
  const job = opened(run(root, ['job', 'open', 'Watercolor on every platform', '--holder', 'lead']).stdout);
  const piece = opened(run(root, ['item', 'open', 'Watercolor for iOS takes only its own code', '--job', job, '--next', 'switch iOS to the strict page and run the journey']).stdout);
  const early = run(root, ['item', 'done', piece, '--outcome', 'Landed on app/next: docs: what only a real iPhone shows', '--proof', 'commit:abc123@app/next']);
  assert.match(early.stdout, new RegExp(`kept open ${piece}: landed is not done[\\s\\S]*still to do: switch iOS to the strict page`));
  assert.match(readFileSync(join(root, 'records/work', `${piece}.md`), 'utf8'), /^status: landed, not done$/m);
  assert.match(run(root, ['item', 'done', job, '--outcome', 'shipped']).stdout, new RegExp(`kept open ${job} as closing[\\s\\S]*piece ${piece}`), 'the job stays open while the piece is');
  const late = run(root, ['item', 'done', piece, '--outcome', 'iOS ships the strict page', '--seen', 'Watercolor for iOS on TestFlight, no editor code']);
  assert.match(late.stdout, /closed work item/);
  assert.match(readFileSync(join(root, 'records/lanes/landed.tsv'), 'utf8'), /iOS ships the strict page; seen: Watercolor for iOS on TestFlight/);
  assert.equal(run(root, ['item', 'decline', job, '--note', 'dropped by name']).status, 0, 'dropping by name still ends work');
});
