import {test} from 'node:test';
import assert from 'node:assert/strict';
import {procedureFaultLines, procedureFaults, procedureMatches, saysTerm} from './procedures.mjs';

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
