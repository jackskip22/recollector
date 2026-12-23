import {test} from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync, spawnSync} from 'node:child_process';
import {mkdirSync, mkdtempSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname, join, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {answeredReply} from './plugins/claude-code.mjs';

const line = o => JSON.stringify(o);
const said = text => line({type: 'assistant', message: {content: [{type: 'text', text}]}});

test('words he types carry the last message that ended a turn, not the narration of a running one', () => {
  const path = join(mkdtempSync(join(tmpdir(), 'answered-')), 't.jsonl');
  writeFileSync(path, [said('working'), said('Want the Apple link to check sign-in? 2026-12-14#w-20261214-1200aa'), line({type: 'system', subtype: 'stop_hook_summary'}), line({type: 'user', message: {content: 'yes'}}), said('Making the link now')].join('\n'));
  assert.equal(answeredReply(path), 'answering: Want the Apple link to check sign-in?');
});

test('a long message keeps its end, where the questions are', () => {
  const path = join(mkdtempSync(join(tmpdir(), 'answered-')), 't.jsonl');
  writeFileSync(path, said(`${'x'.repeat(900)} 1. Which store?`));
  assert.ok(answeredReply(path, 100).endsWith('1. Which store?'));
  assert.equal(answeredReply(join(tmpdir(), 'missing.jsonl')), '');
});

test('a question in a box under the message is kept with it', () => {
  const path = join(mkdtempSync(join(tmpdir(), 'answered-')), 't.jsonl');
  const box = line({type: 'assistant', message: {content: [{type: 'tool_use', name: 'WrapUp', input: {recap: 'Done.', ask: 'Have you sent the signing form?'}}]}});
  writeFileSync(path, [box, said('The page is ready.'), line({type: 'system', subtype: 'stop_hook_summary'}), line({type: 'user', message: {content: 'yes'}})].join('\n'));
  assert.equal(answeredReply(path), 'answering: The page is ready. Have you sent the signing form?');
});

const TOOL = resolve(dirname(fileURLToPath(import.meta.url)), 'recollector.mjs');
const today = new Date().toISOString().slice(0, 10);
function project() {
  const root = mkdtempSync(join(tmpdir(), 'answered-'));
  execFileSync('git', ['init', '-q', root]);
  mkdirSync(join(root, 'records', 'words'), {recursive: true});
  writeFileSync(join(root, 'records', 'config.json'), '{}');
  writeFileSync(join(root, 'records', 'words', `${today}.md`), `---\ndate: ${today}\n---\n\n## w-1\ntime: ${today} 19:47 UTC\ncontext: answering: The page is ready. Have you sent the store's signing form?\n\n> I've submitted it already\n`);
  return root;
}
const hook = (root, sub, input) => spawnSync(process.execPath, [TOOL, '--root', root, 'hook', sub], {encoding: 'utf8', input: JSON.stringify(input)}).stdout;

test('a question answered in another chat is refused before it is shown', () => {
  const root = project();
  const asked = JSON.parse(hook(root, 'ask', {tool_input: {recap: 'x', ask: 'Did you send the signing form to the store yet?'}})).hookSpecificOutput;
  assert.equal(asked.permissionDecision, 'deny');
  assert.match(asked.permissionDecisionReason, /I've submitted it already/);
  assert.equal(hook(root, 'ask', {tool_input: {ask: 'Which color should the signing button have?'}}), '');
});

test('a message that ends with an answered question is sent back once', () => {
  const root = project(), path = join(root, 't.jsonl');
  writeFileSync(path, [said('Old. Have you sent the signing form to the store?'), line({type: 'system', subtype: 'stop_hook_summary'}), said('All green. One thing: have you sent the store "the signing form" yet?')].join('\n'));
  const out = JSON.parse(hook(root, 'stop', {transcript_path: path}));
  assert.equal(out.decision, 'block');
  assert.match(out.reason, /I've submitted it already/);
  assert.equal(hook(root, 'stop', {transcript_path: path, stop_hook_active: true}), '');
  writeFileSync(path, [said('Have you sent the signing form to the store?'), line({type: 'system', subtype: 'stop_hook_summary'}), said('All green, nothing to ask.')].join('\n'));
  assert.equal(hook(root, 'stop', {transcript_path: path}), '');
});
