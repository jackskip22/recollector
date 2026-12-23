import {test} from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync, spawnSync} from 'node:child_process';
import {existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname, join, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';

const RECOLLECTOR = resolve(dirname(fileURLToPath(import.meta.url)), 'recollector.mjs');
const ENV = {...process.env, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null', GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t'};
const git = (cwd, ...args) => execFileSync('git', args, {cwd, encoding: 'utf8', env: ENV, stdio: ['ignore', 'pipe', 'ignore']});
const run = (root, args, input = '') => spawnSync(process.execPath, [RECOLLECTOR, '--root', root, ...args], {encoding: 'utf8', env: ENV, input});
const stamp = hoursAgo => new Date(Date.now() - hoursAgo * 3600e3).toISOString().slice(0, 16).replace('T', ' ') + ' UTC';
let n = 0;

function project() {
  const root = mkdtempSync(join(tmpdir(), 'unfinished-'));
  git(root, 'init', '-q', '-b', 'main');
  run(root, ['init']);
  writeFileSync(join(root, 'records/config.json'), '{"timezone": "UTC"}\n');
  git(root, 'add', '-A'); git(root, 'commit', '-qm', 'start');
  return root;
}
function said(root, quote, hoursAgo) {
  const time = stamp(hoursAgo), day = time.slice(0, 10), id = `w-${day.replaceAll('-', '')}-${String(++n).padStart(8, '0')}`, file = join(root, 'records/words', `${day}.md`);
  writeFileSync(file, `${existsSync(file) ? readFileSync(file, 'utf8') : `---\ndate: ${day}\n---\n\n# Owner words, ${day}\n`}\n## ${id}\ntime: ${time}\nsource: prompt\n\n> ${quote}\n`);
  return `${day}#${id}`;
}
function item(root, id, {title, words = '', holder = 'the lead', next = '', status = 'running', moved = 0, log = 'next -> go on'}) {
  writeFileSync(join(root, 'records/work', `${id}.md`), `---\nid: ${id}\ntitle: ${title}\nstatus: ${status}\nholder: ${holder}\nnext: ${next}\nupdated: ${stamp(moved)}\n${words ? `words: ${words}\n` : ''}---\n## Log\n\n- ${stamp(moved)}: ${log}\n`);
}
const board = root => { const r = run(root, ['board']); assert.equal(r.status, 0, r.stderr); return r.stdout; };

test('a new project with nothing open says none of it', () => {
  assert.doesNotMatch(board(project()), /THEY ASKED|THEY SENT|ONLY ON THIS|WITH THE PERSON/);
});

test('an order that was built and then left is the first thing on the board, with where it is and how long it has waited', () => {
  const root = project();
  const cite = said(root, 'make the search twice as fast and publish it', 20);
  item(root, 'faster-search', {title: 'A faster search', words: cite, next: 'land task/fast-search', moved: 17});
  item(root, 'moving', {title: 'A moving thing', words: said(root, 'build the moving thing', 20), moved: 1});
  item(root, 'ours', {title: 'Something of our own', moved: 60});
  item(root, 'later', {title: 'A parked thing', words: said(root, 'build the parked thing', 20), status: 'parked', moved: 19});
  git(root, 'checkout', '-q', '-b', 'task/fast-search'); writeFileSync(join(root, 'search.js'), '1'); git(root, 'add', '-A'); git(root, 'commit', '-qm', 'fast'); git(root, 'checkout', '-q', 'main');
  git(root, 'checkout', '-q', 'task/fast-search', '--', 'records');
  const lines = board(root).split('\n');
  assert.match(lines[1], /^THEY ASKED, STILL OPEN \(1\)/);
  assert.match(lines[2], /^- BUILT, NOT OUT, 17h.* still: A faster search \| asked .* \| on task\/fast-search \| the lead \[faster-search\]$/);
});

test('changing who holds an item, or adding a cite, moves nothing', () => {
  const root = project();
  item(root, 'x', {title: 'The export', words: said(root, 'fix the export', 30), moved: 20});
  const f = join(root, 'records/work/x.md');
  writeFileSync(f, readFileSync(f, 'utf8').replace(/updated: .*/, `updated: ${stamp(0)}`) + `- ${stamp(1)}: holder -> somebody else\n- ${stamp(0)}: words -> a, b — newer words on this job added\n`);
  assert.match(board(root), /^- 20h.* still: The export /m);
});

test('an order no record holds is named until one does, and an item opened on it takes hold by itself', () => {
  const root = project();
  said(root, "you can make your simpler better editor 4.0 and publish when you're confident", 5);
  assert.match(board(root), /^- NOBODY HOLDS IT, 5h.*: "you can make your simpler better editor 4\.0/m);
  const opened = run(root, ['item', 'open', 'Editor 4.0: a smaller core, published when proven', '--holder', 'me']).stdout;
  assert.match(opened, /^opened work item /);
  assert.match(opened, /^It holds what they asked .*"you can make your simpler better editor 4\.0/m);
  assert.doesNotMatch(board(root), /NOBODY HOLDS IT/);
  const [f] = readdirSync(join(root, 'records/work')).filter(x => x.startsWith('editor'));
  assert.match(readFileSync(join(root, 'records/work', f), 'utf8'), /^words: \d{4}-\d\d-\d\d#w-/m);
});

test('a file they sent stays named until an item names it, and a picture is not work', () => {
  const root = project();
  said(root, '@"/home/x/uploads/abc/1c1ffd15-CODE-READ-return-1.zip" here is the return', 3);
  said(root, 'look at this @"/home/x/uploads/abc/5b5b5b5b-screen.png"', 3);
  const out = board(root);
  assert.match(out, /^THEY SENT A FILE NO RECORD NAMES \(1\)/m);
  assert.match(out, /^- 1c1ffd15-CODE-READ-return-1\.zip, 3h/m);
  assert.doesNotMatch(out, /screen\.png,/);
  item(root, 'code-read', {title: 'Read the CODE-READ return'});
  assert.doesNotMatch(board(root), /THEY SENT A FILE/);
});

test('commits no server has are named, on any branch, and gone from the board once they are pushed', () => {
  const root = project(), remote = mkdtempSync(join(tmpdir(), 'remote-'));
  git(remote, 'init', '-q', '--bare', '-b', 'main');
  assert.doesNotMatch(board(root), /ONLY ON THIS MACHINE/, 'a project with no server has nowhere to push');
  git(root, 'remote', 'add', 'origin', remote); git(root, 'push', '-q', 'origin', 'main'); git(root, 'fetch', '-q');
  git(root, 'branch', 'task/kept-here');
  const old = {...ENV, GIT_COMMITTER_DATE: `${Math.floor(Date.now() / 1000) - 7200} +0000`};
  git(root, 'checkout', '-q', 'task/kept-here'); writeFileSync(join(root, 'w.txt'), 'w'); git(root, 'add', '-A');
  execFileSync('git', ['commit', '-qm', 'work'], {cwd: root, env: old}); git(root, 'checkout', '-q', 'main');
  assert.match(board(root), /^ONLY ON THIS MACHINE \(1\).*\n- task\/kept-here: 1 commit, the oldest 2h/m);
  git(root, 'push', '-q', 'origin', 'task/kept-here'); git(root, 'fetch', '-q');
  assert.doesNotMatch(board(root), /ONLY ON THIS MACHINE/);
});

test('what they were handed is with them, and a question whether they did it is stopped', () => {
  const root = project();
  assert.match(run(root, ['ship', 'The sign-in form for the app store, text to paste', '--to-person']).stdout, /^recorded: /);
  assert.match(board(root), /^WITH THE PERSON \(1 in 7 days\).*\n- .*The sign-in form for the app store/m);
  const ask = text => run(root, ['check', '-', '--kind', 'message'], text).stdout;
  assert.match(ask('All done. Have you sent the sign-in form yet?'), /ALREADY WITH THEM since .*The sign-in form for the app store/);
  assert.doesNotMatch(ask('All done. Which color do you want for the sign-in form?'), /ALREADY WITH THEM/);
  assert.doesNotMatch(ask('The sign-in form went to you this afternoon.'), /ALREADY WITH THEM/);
});

test('a file sent with the send tool is written down by itself, once', () => {
  const root = project(), send = JSON.stringify({tool_name: 'SendUserFile', tool_input: {files: ['/tmp/x/app-1.2.aab'], caption: 'For the store'}});
  run(root, ['hook', 'send'], send); run(root, ['hook', 'send'], send);
  assert.match(board(root), /^WITH THE PERSON \(1 in 7 days\).*\n- .*app-1\.2\.aab: For the store$/m);
});

test('while someone works, the first unfinished order is said again, once in three hours', () => {
  const root = project();
  item(root, 'x', {title: 'The export', words: said(root, 'fix the export', 30), moved: 20});
  const pre = () => run(root, ['hook', 'pre'], JSON.stringify({tool_name: 'Bash', tool_input: {command: 'ls'}})).stdout;
  assert.match(pre(), /THEY ASKED FOR THIS AND IT IS STILL OPEN:\\n- 20h.* still: The export/);
  assert.doesNotMatch(pre(), /THEY ASKED/);
});

test('words saved by hand count, an order shows at once, and a new item takes the one it plainly belongs to', () => {
  const root = project(), say = words => run(root, ['save', words]);
  say('Make the icon a bit darker'); say('also the search should find ingredients, not only titles'); say('Looks good to me');
  const out = board(root);
  assert.match(out, /^- NOBODY HOLDS IT, 0m: "Make the icon a bit darker"/m);
  assert.match(out, /^- NOBODY HOLDS IT, 0m: "also the search should find ingredients/m);
  assert.doesNotMatch(out, /NOBODY HOLDS IT.*Looks good/);
  assert.match(run(root, ['item', 'open', 'Darker icon', '--holder', 'Ada']).stdout, /^It holds what they asked .*"Make the icon a bit darker"/m);
  assert.match(run(root, ['item', 'open', 'Search by ingredient', '--holder', 'Ada']).stdout, /ingredients, not only titles/);
  say('Make the icon a bit darker');
  assert.doesNotMatch(board(root), /NOBODY HOLDS IT.*icon/, 'the same words again are the same order');
});

test('a question about what they were handed is stopped without naming the kind of draft', () => {
  const root = project();
  run(root, ['ship', 'recipes-1.1.zip', '--to-person']);
  const res = run(root, ['check', 'Did you install recipes-1.1.zip yet?']);
  assert.equal(res.status, 3);
  assert.match(res.stdout, /^STOP: /);
  assert.match(res.stdout, /ALREADY WITH THEM since/);
  assert.doesNotMatch(run(root, ['check', 'Did you install recipes-1.1.zip yet?', '--kind', 'owner']).stdout, /ASK: record it/);
});


test('a lane\'s board names what they asked on other lanes, and board all shows every lane from any of them', () => {
  const root = project();
  writeFileSync(join(root, 'records/config.json'), '{"timezone": "UTC", "lanes": {"web": {"name": "the website"}, "app": {"name": "the app"}}}\n');
  const cite = said(root, 'build the export button in the app', 9), file = join(root, 'records/words', `${cite.slice(0, 10)}.md`);
  writeFileSync(file, readFileSync(file, 'utf8').replace('source: prompt\n', 'source: prompt\nlane: app\n'));
  const web = run(root, ['board', 'web']).stdout, all = run(root, ['board', 'all', '--full']);
  assert.doesNotMatch(web, /export button/);
  assert.match(web, /THEY ASKED ON OTHER LANES, STILL OPEN: 1 on app\. All of them: recollector board all/);
  assert.equal(all.status, 0, all.stderr);
  assert.match(all.stdout, /export button/);
  assert.match(run(root, ['board', 'app']).stdout, /export button/);
});

test('a branch an open item names that only origin has is said, and once it is fetched the work on it is shown', () => {
  const root = project(), bare = mkdtempSync(join(tmpdir(), 'unfinished-origin-'));
  git(bare, 'init', '-q', '--bare', '-b', 'main');
  git(root, 'remote', 'add', 'origin', bare); git(root, 'push', '-q', '-u', 'origin', 'main');
  git(root, 'checkout', '-q', '-b', 'task/fast-search'); writeFileSync(join(root, 'search.txt'), 'fast\n');
  git(root, 'add', '-A'); git(root, 'commit', '-qm', 'fast search'); git(root, 'push', '-q', 'origin', 'task/fast-search');
  git(root, 'checkout', '-q', 'main');
  git(root, 'branch', '-q', '-D', 'task/fast-search'); git(root, 'update-ref', '-d', 'refs/remotes/origin/task/fast-search');
  item(root, 'faster-search', {title: 'A faster search', words: said(root, 'make the search twice as fast', 20), next: 'land task/fast-search, then docs/search and tool/nothing-there', moved: 17});
  const before = board(root);
  assert.match(before, /NOT ON THIS MACHINE \(1\), so the board cannot tell what is built there: git fetch origin task\/fast-search\n/);
  assert.doesNotMatch(before, /BUILT, NOT OUT/);
  git(root, 'fetch', '-q', 'origin', 'task/fast-search:refs/remotes/origin/task/fast-search');
  const after = board(root);
  assert.doesNotMatch(after, /NOT ON THIS MACHINE/);
  assert.match(after, /BUILT, NOT OUT, 17h .*on task\/fast-search/);
});
