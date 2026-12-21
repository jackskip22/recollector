import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdirSync, mkdtempSync, readFileSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {burn} from './burn.mjs';

function root(decision) {
  const r = mkdtempSync(join(tmpdir(), 'burn-'));
  mkdirSync(join(r, 'records/procedures'), {recursive: true}); mkdirSync(join(r, 'records/decisions'), {recursive: true});
  writeFileSync(join(r, 'records/procedures/pictures.md'), '---\nid: pictures\ntitle: Pictures\n---\n1. Never send pictures of a hand-made page from the packet chat.\n2. Run the build with the tool.\n3. On 9 Dec 18:31 the lead sent mock pictures.\n');
  if (decision) writeFileSync(join(r, 'records/decisions/pictures-real.md'), '---\nid: pictures-real\ntitle: Pictures sent from the packet chat are never of a hand-made page\nstatus: live\nwords: 2026-12-09#w-1\n---\nbody\n');
  return r;
}
const cfg = {recordsDir: 'records', timezone: 'UTC', raw: {}};

test('a restriction with nothing of his behind it is listed, and one his words cover is not', () => {
  const bare = burn(root(false), cfg).found.map(f => f.where);
  assert.ok(bare.includes('records/procedures/pictures.md step 1'), 'the bare never is listed');
  assert.ok(!bare.includes('records/procedures/pictures.md step 2'), 'a plain step is not');
  const held = burn(root(true), cfg).found.map(f => f.where);
  assert.ok(!held.includes('records/procedures/pictures.md step 1'), 'his words cover it');
});

test('a step that tells a story instead of the job is listed', () => {
  const f = burn(root(true), cfg).found.find(x => x.where === 'records/procedures/pictures.md step 3');
  assert.ok(f && /story/.test(f.why.join(' ')));
});

test('a command quoted in backticks is neither a story nor a rule', () => {
  const r = root(true);
  writeFileSync(join(r, 'records/procedures/cmd.md'), '---\nid: cmd\ntitle: Cmd\n---\n1. Run `brief "ios pricing platforms"` and `if: always()` before the build.\n');
  assert.ok(!burn(r, cfg).found.some(f => f.where.startsWith('records/procedures/cmd.md')));
});

test('a product contract held by its test or by the rulings log is not a lead\'s call to burn', () => {
  const r = root(false), dec = (id, extra) => writeFileSync(join(r, `records/decisions/${id}.md`), `---\nid: ${id}\ntitle: The reader never invents pixels\nstatus: live\n${extra}---\nbody\n`);
  dec('tested', 'test: tests/reader.test.mjs\n');
  dec('ruled', 'source: docs/rulings.md#L37, docs/rulings.md#L38\n');
  dec('bare', 'source: notes/intent.md\n');
  const withLog = {...cfg, raw: {logs: [{path: 'docs/rulings.md', format: 'numbered'}]}};
  const flagged = burn(r, withLog).found.map(f => f.where);
  assert.ok(!flagged.includes('records/decisions/tested.md'), 'a decision its test proves is a contract');
  assert.ok(!flagged.includes('records/decisions/ruled.md'), 'a ruling from the numbered log is a contract');
  assert.ok(flagged.includes('records/decisions/bare.md'), 'a lead\'s call with neither is still listed');
  assert.ok(burn(r, cfg).found.some(f => f.where === 'records/decisions/ruled.md'), 'a source counts as a ruling only when the config names its log');
});

test('a rule kept with one line why (config burn.kept) is no longer listed, and a kept line with no reason keeps nothing', () => {
  const r = root(false), where = 'records/procedures/pictures.md step 1';
  assert.ok(burn(r, cfg).found.some(f => f.where === where));
  assert.ok(!burn(r, {...cfg, raw: {burn: {kept: {[where]: 'the packet chat cannot see the app, so its pictures are of nothing real'}}}}).found.some(f => f.where === where));
  assert.ok(burn(r, {...cfg, raw: {burn: {kept: {[where]: ''}}}}).found.some(f => f.where === where), 'a keep says why');
});

test("every agent's rule with none of his checkable words is listed, and a past one-off decision of his too", () => {
  const r = root(false), dec = (id, title, extra = '') => writeFileSync(join(r, `records/decisions/${id}.md`), `---\nid: ${id}\ntitle: ${title}\nstatus: live\n${extra}---\nbody\n`);
  dec('plain-call', 'Release notes link the diff');
  dec('relayed-call', 'Keys are never printed', 'words: 2026-12-01#w-3\n');
  mkdirSync(join(r, 'records/words'), {recursive: true});
  writeFileSync(join(r, 'records/words/2026-12-01.md'), '---\ndate: 2026-12-01\n---\n## w-1\nsource: prompt\n\n> go live tonight\n\n## w-2\nsource: prompt\n\n> popups have a solid box\n\n## w-3\nsource: docs/RELEASING.md\n\n> never print keys\n');
  dec('his-tonight', 'Rapier 1.3 goes live tonight on his advance word', 'words: 2026-12-01#w-1\nupdated: 2026-12-01 10:00 UTC\n');
  dec('his-rule', 'Popups have a solid box', 'words: 2026-12-01#w-2\nupdated: 2026-12-01 10:00 UTC\n');
  const ids = burn(r, cfg).found.filter(f => f.decision).map(f => f.id);
  assert.ok(ids.includes('plain-call'), "an agent's rule is listed even when it restricts nothing");
  assert.ok(ids.includes('relayed-call'), 'a cite to an agent doc is not his words');
  assert.ok(ids.includes('his-tonight'), 'a decision about a past evening is listed');
  assert.ok(!ids.includes('his-rule'), 'his standing rule is not');
});

test('burn --archive moves a decision out of the live records', async () => {
  const {archiveDecisions} = await import('./burn.mjs');
  const {existsSync} = await import('node:fs');
  const r = root(true);
  assert.deepEqual(archiveDecisions(r, cfg, ['pictures-real', 'missing'], 'his 16 Dec 20:37 (2026-12-16#w-x) says otherwise'), ['pictures-real']);
  assert.ok(!existsSync(join(r, 'records/decisions/pictures-real.md')) && existsSync(join(r, 'records/archive/decisions/pictures-real.md')));
  assert.match(readFileSync(join(r, 'records/archive/decisions/pictures-real.md'), 'utf8'), /^---\narchived: .*\narchived_because: his 16 Dec 20:37 \(2026-12-16#w-x\) says otherwise\n/);
});

test('burn --archive archives nothing without a named contradiction, or for several decisions at once', async () => {
  const {cmdBurn} = await import('./burn.mjs');
  const {existsSync} = await import('node:fs');
  const r = root(true), log = console.log, said = [];
  console.log = l => said.push(l);
  try {
    assert.equal(cmdBurn(r, cfg, {archive: 'pictures-real'}), 1);
    assert.equal(cmdBurn(r, cfg, {archive: 'pictures-real,other', because: 'his newer word'}), 1);
  } finally { console.log = log; }
  assert.ok(existsSync(join(r, 'records/decisions/pictures-real.md')), 'still live');
  assert.match(said.join('\n'), /No cite of their words found is not a contradiction/);
});

test('a decision whose cited words have no source, or whose subject his words carry, is not called wordless', () => {
  const r = root(false);
  mkdirSync(join(r, 'records/words'), {recursive: true});
  writeFileSync(join(r, 'records/words/2026-12-16.md'), '---\ndate: 2026-12-16\n---\n## w-a\ntime: 2026-12-16 15:37 AWST\n\n> yes rapier should require 10\n\n## w-b\nsource: prompt\n\n> the tracer keeps every curve smooth and closed\n');
  const dec = (id, title, words) => writeFileSync(join(r, `records/decisions/${id}.md`), `---\nid: ${id}\ntitle: ${title}\nstatus: live\n${words ? `words: ${words}\n` : ''}---\nbody\n`);
  dec('android-ten', 'Rapier for Android requires Android 10', '2026-12-16#w-a');
  dec('tracer-curves', 'The tracer keeps curves smooth and closed', '');
  dec('lonely', 'Popups use a dotted outline', '');
  const why = id => burn(r, cfg).found.find(f => f.id === id)?.why.join(' ') || '';
  assert.match(why('android-ten'), /may rest on their words: read 2026-12-16#w-a/);
  assert.match(why('tracer-curves'), /may rest on their words/);
  assert.match(why('lonely'), /no cite of their words found: find their words for it and add the cite; it stands unless/);
});

test('a step that cites his own words stands on them once the decision it carried is archived', () => {
  const r = root(false);
  mkdirSync(join(r, 'records/words'), {recursive: true});
  writeFileSync(join(r, 'records/words/2026-12-09.md'), '---\ndate: 2026-12-09\n---\n## w-1\nsource: prompt\n\n> never send pictures of a page you made by hand\n');
  writeFileSync(join(r, 'records/procedures/pictures.md'), '---\nid: pictures\ntitle: Pictures\n---\n1. Never send pictures of a hand-made page from the packet chat. (2026-12-09#w-1)\n');
  assert.ok(!burn(r, cfg).found.some(f => f.where === 'records/procedures/pictures.md step 1'));
});

test('a step that cites his words for a rule they do not say is flagged', () => {
  const r = root(false);
  mkdirSync(join(r, 'records/words'), {recursive: true});
  writeFileSync(join(r, 'records/words/2026-12-09.md'), '---\ndate: 2026-12-09\n---\n## w-1\nsource: prompt\n\n> never send pictures of a page you made by hand\n');
  writeFileSync(join(r, 'records/procedures/send.md'), '---\nid: send\ntitle: Send\n---\n1. Packets reach him only from the release lead, never from another chat. (2026-12-09#w-1)\n2. Never send pictures of a hand-made page. (2026-12-09#w-1)\n');
  const at = n => burn(r, cfg).found.find(f => f.where === `records/procedures/send.md step ${n}`)?.why.join(' ') || '';
  assert.match(at(1), /its cited words do not say this: "Packets reach him only/);
  assert.equal(at(2), '');
});

test('a decision whose words a procedure step carries is listed with that procedure', () => {
  const r = root(true);
  writeFileSync(join(r, 'records/procedures/send.md'), '---\nid: send\ntitle: Send\n---\n1. Pictures sent from the packet chat are never of a hand-made page. (2026-12-09#w-1)\n');
  const f = burn(r, cfg).found.find(x => x.id === 'pictures-real');
  assert.deepEqual(f?.carried, ['send']);
  assert.match(f.why.join(' '), /carried by send/);
  writeFileSync(join(r, 'records/procedures/send.md'), '---\nid: send\ntitle: Send\n---\nwords: 2026-12-09#w-1\n\n1. Send the packet.\n');
  assert.equal(burn(r, cfg).found.find(x => x.id === 'pictures-real')?.carried, undefined, 'a cite outside the steps carries nothing');
});

test('a rule that follows from the project fundamentals stands', () => {
  const r = root(false);
  writeFileSync(join(r, 'records/fundamentals.md'), '1. Real visual quality, judged at a matched look. No meter number, effort name or size figure is a goal.\n');
  writeFileSync(join(r, 'records/procedures/measure.md'), '---\nid: measure\ntitle: Measure\n---\n1. Compare at a matched look, never by an effort name or a size figure.\n');
  assert.ok(!burn(r, cfg).found.some(f => f.where === 'records/procedures/measure.md step 1'));
});
