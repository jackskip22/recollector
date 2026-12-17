import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdirSync, mkdtempSync, readFileSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {execFileSync} from 'node:child_process';
import {lostCites, procedureFaultLines, procedureFaults, procedureMatches, putStep, saysTerm} from './procedures.mjs';

const cfg = {recordsDir: 'records', timezone: 'UTC', views: [], areas: ['team'], raw: {}};
function repo() {
  const r = mkdtempSync(join(tmpdir(), 'procedures-'));
  mkdirSync(join(r, 'records/procedures'), {recursive: true});
  execFileSync('git', ['init', '-q'], {cwd: r});
  return r;
}
const commit = r => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qam', 'x'], {cwd: r});

const p = (id, extra = {}) => ({id, title: id, owner: 'the lead', when: '', on: '', spec: '', tags: [], ...extra});

test('a when term is said with its plural, a hyphen for a space, and never inside another word', () => {
  assert.ok(saysTerm('start two Neon lanes', 'lane'));
  assert.ok(saysTerm('the anti-gravity balance', 'anti gravity'));
  assert.ok(saysTerm('two neon lanes', 'neon lane'));
  assert.equal(saysTerm('airplanes and planes', 'lane'), false);
  assert.equal(saysTerm('anything', ''), false);
});

test('the procedure whose tool a command runs ranks first, then the one whose terms are said most', () => {
  const procs = [p('mail', {when: 'mail, lane'}), p('antigravity', {when: 'neon, lane, quota', on: 'lane-brief.sh, /\\bagy\\b/'}), p('release', {when: 'release'})];
  assert.deepEqual(procedureMatches(procs, {text: 'the neon lane quota'}).map(x => x.p.id), ['antigravity', 'mail']);
  assert.deepEqual(procedureMatches(procs, {command: 'bash lane-brief.sh x'}).map(x => [x.p.id, x.on]), [['antigravity', true]]);
  assert.deepEqual(procedureMatches(procs, {command: 'agy -p /usage'}).map(x => x.p.id), ['antigravity']);
  assert.deepEqual(procedureMatches(procs, {text: 'nothing here'}), []);
});

test('one procedure per job, one owner: pairs that own one tool or share most terms, and those with no owner', () => {
  const procs = [p('a', {on: 'land.sh', when: 'land, fold'}), p('b', {on: 'land.sh, other.sh'}), p('c', {when: 'sync, providers, plain files, notes sync'}),
    p('d', {when: 'sync, providers, plain files'}), p('e', {owner: ''}), p('spec', {spec: 'x', on: 'land.sh'})];
  const {overlaps, noOwner} = procedureFaults(procs);
  assert.deepEqual(overlaps.map(o => [o.a.id, o.b.id]), [['a', 'b'], ['c', 'd']]);
  assert.deepEqual(noOwner.map(x => x.id), ['e']);
  const lines = procedureFaultLines(procs).join('\n');
  assert.match(lines, /PROCEDURES WRITTEN TWICE \(2; one per job/);
  assert.match(lines, /- a and b: both own land\.sh/);
  assert.match(lines, /PROCEDURES WITH NO OWNER \(1; one owner each: set owner: in its file\): e/);
  assert.deepEqual(procedureFaultLines([p('x')]), []);
});

test('a rule is a step ending with its cites, a rule said again rewrites its own step, and a replaced step keeps its words in replaced:', () => {
  const r = repo(), file = join(r, 'records/procedures/neon.md');
  writeFileSync(file, '---\nid: neon\ntitle: Neon\nowner: the lead\nwhen: neon\n---\n1. Brief the lane.\n');
  assert.deepEqual(putStep(r, cfg, 'neon', 'Use the quota from 100% to 0%', ['2026-12-17#w-a']), {id: 'neon', step: 2, replaced: []});
  assert.match(readFileSync(file, 'utf8'), /^2\. Use the quota from 100% to 0%\. \(2026-12-17#w-a\)$/m);
  putStep(r, cfg, 'neon', 'Use the quota from 100% to 0%, never paced', ['2026-12-17#w-a', '2026-12-17#w-b']);
  assert.equal(readFileSync(file, 'utf8').match(/^\d+\. /gm).length, 2, 'said again, the same step');
  putStep(r, cfg, 'neon', 'Brief each lane on its own branch', ['2026-12-17#w-a', '2026-12-17#w-b']);
  putStep(r, cfg, 'neon', 'Opus checks each lane before it lands', ['2026-12-17#w-a', '2026-12-17#w-b']);
  assert.equal(readFileSync(file, 'utf8').match(/^\d+\. /gm).length, 4, 'two rules from the same words are two steps');
  writeFileSync(file, readFileSync(file, 'utf8').replace(/^[34]\. .*\n?/gm, ''));
  const res = putStep(r, cfg, 'neon', 'Pace lanes to the quota', ['2026-12-18#w-c'], {at: 2});
  assert.deepEqual(res.replaced, ['2026-12-17#w-a', '2026-12-17#w-b']);
  const text = readFileSync(file, 'utf8');
  assert.match(text, /^words: 2026-12-18#w-c$/m);
  assert.match(text, /^replaced: 2026-12-17#w-a, 2026-12-17#w-b$/m);
});

test('words a procedure carried and none carries now are lost, unless replaced or moved to another procedure; product pages are left out', () => {
  const r = repo(), at = name => join(r, 'records/procedures', name);
  writeFileSync(at('neon.md'), '---\nid: neon\ntitle: Neon\nwords: 2026-12-14#w-a, 2026-12-15#w-b, 2026-12-16#w-c\n---\n1. Use it up (2026-12-14#w-a).\n');
  writeFileSync(at('product-x.md'), '---\nid: product-x\ntitle: X\nspec: x\nwords: 2026-12-14#w-p\n---\n1. X.\n');
  execFileSync('git', ['add', '-A'], {cwd: r}); commit(r);
  writeFileSync(at('neon.md'), '---\nid: neon\ntitle: Neon\nwords: 2026-12-15#w-b\nreplaced: 2026-12-16#w-c\n---\n1. Brief it.\n');
  writeFileSync(at('product-x.md'), '---\nid: product-x\ntitle: X\nspec: x\n---\n1. X.\n');
  writeFileSync(at('carbon.md'), '---\nid: carbon\ntitle: Carbon\nwords: 2026-12-15#w-b\n---\n1. Packets.\n');
  execFileSync('git', ['add', '-A'], {cwd: r}); commit(r);
  const procs = ['neon', 'product-x', 'carbon'].map(id => { const t = readFileSync(at(`${id}.md`), 'utf8'); const meta = Object.fromEntries([...t.matchAll(/^(\w+): (.*)$/gm)].map(m => [m[1], m[2]])); return {id, meta, spec: meta.spec || '', body: t.split('---\n')[2]}; });
  assert.deepEqual(lostCites(r, cfg, procs), [{cite: '2026-12-14#w-a', id: 'neon'}]);
  assert.match(procedureFaultLines(procs.map(p => ({...p, title: p.id, owner: 'x', when: '', on: '', tags: []})), {root: r, cfg}).join('\n'), /RULES LOST FROM PROCEDURES \(1;[^\n]*\n- 2026-12-14#w-a \(was in neon\)/);
});

test('a procedure longer than a page is named', () => {
  const long = Array.from({length: 41}, (_, i) => `${i + 1}. Step.`).join('\n');
  assert.match(procedureFaultLines([{id: 'big', title: 'big', owner: 'x', when: '', on: '', spec: '', tags: [], body: long}]).join('\n'), /PROCEDURES LONGER THAN A PAGE \(1;[^)]*\): big/);
});
