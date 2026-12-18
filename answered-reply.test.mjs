import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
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
