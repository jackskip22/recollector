import {test} from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync, spawnSync} from 'node:child_process';
import {mkdtempSync, readFileSync, readdirSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname, join, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';

const RECOLLECTOR = resolve(dirname(fileURLToPath(import.meta.url)), 'recollector.mjs');
const ENV = {...process.env, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null'};
const run = (root, args) => spawnSync(process.execPath, [RECOLLECTOR, '--root', root, ...args], {encoding: 'utf8', env: ENV});
const ok = (root, ...args) => { const r = run(root, args); assert.equal(r.status, 0, `${args.join(' ')}\n${r.stderr}${r.stdout}`); return r.stdout; };
const no = (root, ...args) => { const r = run(root, args); assert.notEqual(r.status, 0, r.stdout); return r.stderr + r.stdout; };
const opened = out => /opened (?:work )?item ([a-z0-9-]+)/.exec(out)?.[1];
const page = (root, id) => readFileSync(join(root, 'records/work', `${id}.md`), 'utf8');
function records() {
  const root = mkdtempSync(join(tmpdir(), 'projects-'));
  execFileSync('git', ['init', '-q'], {cwd: root, env: ENV});
  ok(root, 'init');
  writeFileSync(join(root, 'records/config.json'), JSON.stringify({timezone: 'UTC'}, null, 2));
  return root;
}

test('work goes to the project its words name, and says so when they name none or several', () => {
  const root = records();
  assert.doesNotMatch(ok(root, 'item', 'open', 'Fix the save button'), /PROJECT/);
  assert.equal(opened(ok(root, 'project', 'start', 'Bird Atlas', '--names', 'the guide, field guide')), 'bird-atlas');
  assert.match(page(root, 'bird-atlas'), /^names: the guide, field guide$/m);
  assert.match(ok(root, 'item', 'open', 'Pay the electricity bill'), /IN NO PROJECT: recollector item update pay-the-electricity-bill --project <id>/, 'one project is no reason to put everything in it');
  ok(root, 'project', 'start', 'Watercolor on phones and tablets of every kind', '--name', 'watercolor'); ok(root, 'project', 'start', 'Atlas'); ok(root, 'project', 'start', 'UI');
  assert.match(ok(root, 'item', 'open', 'The field guide has no owls'), /It is in the project bird-atlas/);
  assert.match(ok(root, 'item', 'open', 'Fix the Bird Atlas index'), /It is in the project bird-atlas/, 'the longer name is meant');
  assert.match(ok(root, 'item', 'open', 'Water the plants'), /IN NO PROJECT: /, 'a name of two letters is a name too');
  assert.match(ok(root, 'item', 'open', 'The UI flickers'), /It is in the project ui/);
  assert.match(ok(root, 'item', 'open', 'Watercolor with Bird Atlas letters'), /IN NO PROJECT, its words name bird-atlas and watercolor/);
  assert.match(no(root, 'item', 'open', 'Anything', '--project', 'nowhere'), /no open project nowhere/);
  assert.match(no(root, 'project', 'start', 'A very long name that nobody will ever type'), /--name <id>/);
  assert.match(no(root, 'project', 'start', 'Start'), /none can have that name/);
  assert.match(no(root, 'item', 'update', 'atlas', '--project', 'ui'), /atlas is a project itself/);
  assert.match(no(root, 'item', 'jobs'), /recollector projects/);
  ok(root, 'item', 'update', 'watercolor', '--names', 'the paint app');
  assert.match(ok(root, 'item', 'open', 'The paint app opens slowly'), /It is in the project watercolor/);
  ok(root, 'project', 'start', '鳥図鑑', '--name', 'tori'); ok(root, 'project', 'start', "Ada's Garden", '--name', 'garden');
  assert.match(ok(root, 'item', 'open', '鳥図鑑のフクロウ', '--name', 'owl'), /It is in the project tori/);
  assert.match(ok(root, 'item', 'open', 'Ada’s Garden needs a gate'), /It is in the project garden/);
});

test('later keeps its order, is named when somebody begins it, and an item moved twice at once is in the newer one', () => {
  const root = records();
  ok(root, 'project', 'start', 'Paint'); ok(root, 'project', 'start', 'Editor');
  for (const t of ['Zebra stripes', 'A mirror brush', 'Metal leaf']) ok(root, 'item', 'idea', t, '--project', 'paint');
  assert.match(ok(root, 'project', 'paint'), /1\. Zebra stripes .*\n2\. A mirror brush .*\n3\. Metal leaf /);
  assert.match(ok(root, 'item', 'open', 'Draw the mirror brush'), /THIS IS KEPT FOR LATER: A mirror brush/);
  ok(root, 'item', 'open', 'The canvas jumps', '--name', 'jumps', '--project', 'paint');
  const file = join(root, 'records/work/jumps.md');
  writeFileSync(file, `${readFileSync(file, 'utf8').replace(/^tags: .*$/m, 'tags: project:paint, project:editor')}- 2030-01-01 10:00 UTC: tags -> project:editor\n- 2029-01-01 10:00 UTC: tags -> project:paint\n`);
  assert.match(ok(root, 'project', 'editor'), /The canvas jumps/);
  assert.doesNotMatch(ok(root, 'project', 'paint'), /The canvas jumps/);
});

test('one page holds it all: open, later in order, what they said of it, and what went out', () => {
  const root = records();
  const cite = q => /recorded (\S+)/.exec(ok(root, 'save', q))[1];
  const first = cite('make bird atlas its own project'), wish = cite('some day a winter edition, not yet');
  cite('the field guide looks great'); cite('dinner was good');
  ok(root, 'project', 'start', 'Bird Atlas', '--names', 'field guide', '--words', first, '--holder', 'Ada', '--body', 'Every bird of the coast, with its call.');
  ok(root, 'item', 'open', 'Owls', '--project', 'bird-atlas', '--holder', 'Bo', '--next', 'draw the feathers');
  ok(root, 'item', 'idea', 'A winter edition', '--project', 'bird-atlas', '--words', wish);
  const out = ok(root, 'project', 'bird-atlas');
  assert.match(out, /^Bird Atlas \[bird-atlas\] \| Ada\nEvery bird of the coast, with its call\.\nOPEN \(1\):\n- Owls \| Bo \| next: draw the feathers \[owls\]\nLATER \(1\), in this order\. Nobody begins one before the person says so:\n1\. A winter edition \| "some day a winter edition, not yet" \[a-winter-edition\]\nWHAT THEY SAID ABOUT IT \(3, newest first\):/);
  assert.match(out, /the field guide looks great/);
  assert.doesNotMatch(out, /dinner/);
  assert.equal(ok(root, 'project', 'Field Guide'), out, 'by any of its names');
  assert.match(ok(root, 'projects'), /^- Bird Atlas \[bird-atlas\] \| Ada: 1 open, 1 later$/m);
  ok(root, 'item', 'done', 'owls', '--outcome', 'Bird Atlas has owls');
  ok(root, 'ship', 'Bird Atlas 1.0', '--to-person');
  assert.match(ok(root, 'project', 'bird-atlas'), /OUT:\n- .*(?:Bird Atlas 1\.0|Owls)/);
});

test('an item is in one project: it moves and leaves the old one', () => {
  const root = records();
  ok(root, 'project', 'start', 'Paint'); ok(root, 'project', 'start', 'Editor');
  ok(root, 'item', 'open', 'The brush lags', '--project', 'paint', '--tags', 'phone');
  ok(root, 'item', 'update', 'the-brush-lags', '--project', 'editor');
  assert.match(page(root, 'the-brush-lags'), /^tags: phone, project:editor$/m);
  assert.match(ok(root, 'project', 'paint'), /^Paint \[paint\]\nWHAT|^Paint \[paint\]\n\(/);
});

test('the board shows each project with its work, and an older `job` tag still counts', () => {
  const root = records();
  ok(root, 'item', 'open', 'Job: iOS apps in the App Store', '--name', 'job-ios', '--tags', 'job', '--holder', 'lead');
  ok(root, 'item', 'open', 'Fix the iPad split', '--tags', 'job:job-ios', '--holder', 'Carbon');
  ok(root, 'item', 'open', 'Real-device runs', '--project', 'ios', '--holder', 'lead');
  const board = ok(root, 'board');
  assert.match(board, /^PROJECT iOS apps in the App Store \[lead\]: 2 open/m);
  assert.match(board, /^ {2}- Fix the iPad split \| Carbon/m);
  assert.doesNotMatch(board, /^IN FLIGHT/m);
  assert.match(ok(root, 'project', 'job-ios'), /Fix the iPad split \| Carbon[\s\S]*Real-device runs \| lead/);
});

test('a project stays open while a piece of it is, and a landing closes its piece', () => {
  const root = records();
  ok(root, 'project', 'start', 'Watercolor', '--holder', 'lead');
  ok(root, 'item', 'open', 'Only its own code on iOS', '--name', 'own-code', '--project', 'watercolor', '--next', 'switch iOS to the strict page and run the journey');
  assert.match(ok(root, 'item', 'done', 'watercolor', '--outcome', 'shipped'), /kept open watercolor as closing[\s\S]*piece own-code/);
  assert.match(ok(root, 'item', 'done', 'own-code', '--outcome', 'Landed on main: what only a real iPhone shows'), /closed work item/);
  assert.match(readFileSync(join(root, 'records/lanes/landed.tsv'), 'utf8'), /what only a real iPhone shows/);
  assert.match(ok(root, 'item', 'done', 'watercolor', '--outcome', 'shipped'), /closed work item/);
});

test('a message that names a project brings up where it stands', () => {
  const root = records();
  ok(root, 'project', 'start', 'Bird Atlas'); ok(root, 'item', 'open', 'Owls', '--project', 'bird-atlas'); ok(root, 'item', 'idea', 'A winter edition', '--project', 'bird-atlas');
  const ask = prompt => spawnSync(process.execPath, [RECOLLECTOR, '--root', root, 'hook', 'prompt'], {encoding: 'utf8', env: ENV, input: JSON.stringify({prompt})}).stdout;
  assert.match(ask('how is bird-atlas going?'), /PROJECT bird-atlas: 1 open, 1 for later\. All of it: recollector project bird-atlas/);
  assert.doesNotMatch(ask('how is the weather?'), /PROJECT bird-atlas/);
});

test('a new project takes in what was written before it and names it, and says how words are saved', () => {
  const root = records();
  ok(root, 'item', 'idea', 'A winter edition of the Bird Atlas'); ok(root, 'item', 'open', 'Bird Atlas: owls'); ok(root, 'item', 'open', 'Pay the bill'); ok(root, 'item', 'open', 'The river book quotes the Bird Atlas');
  ok(root, 'project', 'start', 'River Book', '--name', 'river-book');
  const out = ok(root, 'project', 'start', 'Bird Atlas');
  assert.match(out, /TAKEN IN, since they name it \(2\):\n- Bird Atlas: owls .*\n- A winter edition|TAKEN IN, since they name it \(2\):\n- A winter edition.*\n- Bird Atlas: owls/);
  assert.match(ok(root, 'project', 'bird-atlas'), /OPEN \(1\):\n- Bird Atlas: owls[\s\S]*LATER \(1\)[^\n]*\n1\. A winter edition/);
  assert.match(ok(root, 'project', 'river-book'), /OPEN \(1\):\n- The river book quotes/);
  assert.doesNotMatch(ok(root, 'about', 'bird atlas owls'), /\(none\)|Opened \(|tags ->/, 'only what says something');
  assert.match(no(root, 'project', 'start', 'Sea', '--words', 'make a sea book'), /Save them first, it prints the cite: recollector save/);
});

test('options behind words that were given as one text are options, and words given one by one stay whole', () => {
  const root = records();
  ok(root, 'save', 'Make it blue', '--tags', 'color,ui', '--context', 'the button'); ok(root, 'save', 'use', 'the', '--tags', 'option', 'there');
  const day = readdirSync(join(root, 'records/words')).find(f => /^\d{4}-/.test(f)), text = readFileSync(join(root, 'records/words', day), 'utf8');
  assert.match(text, /tags: color, ?ui/); assert.match(text, /^> Make it blue$/m); assert.match(text, /^> use the --tags option there$/m);
});
