#!/usr/bin/env node
import {existsSync} from 'node:fs';
import {resolve} from 'node:path';
import {loadConfig, nowInZone, unsavedMessages} from './core.mjs';
import {parseClaudeTranscript} from './plugins/claude-code.mjs';

const [transcript, words] = process.argv.slice(2);
if (!transcript || !words || !existsSync(transcript) || !existsSync(words)) {
  console.error('usage: node replay-words.mjs <transcript.jsonl> <records/words>');
  process.exit(2);
}
const root = resolve(words, '..', '..'), cfg = loadConfig(root);
const messages = parseClaudeTranscript(resolve(transcript)), {missing, refused} = unsavedMessages(root, cfg, messages);
console.log(`typed by a person: ${messages.length}, saved: ${messages.length - missing.length - refused.length}, refused for holding a secret: ${refused.length}, missing: ${missing.length}`);
for (const m of missing) console.log(`${m.timeMs ? nowInZone(cfg, new Date(m.timeMs)).stamp : '(no time)'}  ${m.text.split(/\s+/).slice(0, 6).join(' ')}`);
process.exitCode = missing.length ? 1 : 0;
