import {describe, it, beforeEach, afterEach} from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync, spawn, spawnSync} from 'node:child_process';
import {appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname, join, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {
  captureTranscriptWords, containsCredential, loadConfig, loadDecisions, loadWords, nowInZone,
  withRecordsLock,
} from './core.mjs';
import {burn, fromArchive, sizeLines} from './burn.mjs';
import {
  parseClaudeTranscript, readClaudeTranscript, sessionCanCapture, transcriptStatePath,
} from './plugins/claude-code.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const RECOLLECTOR = resolve(HERE, 'recollector.mjs');
const BASE_ENV = {
  ...process.env,
  GIT_ALLOW_PROTOCOL: 'file',
  GIT_TERMINAL_PROMPT: '0',
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_CONFIG_GLOBAL: process.platform === 'win32' ? 'NUL' : '/dev/null',
  GIT_AUTHOR_NAME: 'test-agent',
  GIT_AUTHOR_EMAIL: 'agent@example.test',
  GIT_COMMITTER_NAME: 'test-agent',
  GIT_COMMITTER_EMAIL: 'agent@example.test',
};
for (const k of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'RECOLLECTOR_LANE', 'RECOLLECTOR_HOLDER', 'RECOLLECTOR_NO_CAPTURE', 'CLAUDE_CODE_REMOTE_SESSION_ID']) delete BASE_ENV[k];

function runCli(root, args, {expectFail = false, input = '', env = {}} = {}) {
  const res = spawnSync(process.execPath, [RECOLLECTOR, '--root', root, ...args], {
    cwd: root, timeout: 15000, encoding: 'utf8', env: {...BASE_ENV, ...env}, input,
  });
  if (res.error) throw res.error;
  assert.equal(res.status !== 0, expectFail, `${args.join(' ')}\nstdout:\n${res.stdout}\nstderr:\n${res.stderr}`);
  return res;
}

function git(cwd, args) {
  return execFileSync('git', args, {cwd, env: BASE_ENV, timeout: 10000, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe']});
}

describe('Recollector 3.0.0: six lessons and robustness', () => {
  let root;

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'recollector3-lessons-'));
    git(root, ['init', '-q', '-b', 'main']);
    runCli(root, ['init']);
    writeFileSync(join(root, 'records', 'config.json'), JSON.stringify({
      timezone: 'UTC',
      tzLabel: 'UTC',
      areas: ['general', 'release'],
      mainBranches: ['main'],
    }, null, 2));
  });

  afterEach(() => {
    rmSync(root, {recursive: true, force: true});
  });

  it('Lesson 1: portable timed duties live in records/watches.json, scope by lane/holder, and fire only the caller duty', () => {
    runCli(root, ['lane', 'alpha', '--name', 'Alpha lane', '--holder', 'lead-a']);
    runCli(root, ['lane', 'beta', '--name', 'Beta lane', '--holder', 'lead-b']);

    const addA = runCli(root, ['watch', 'add', 'alpha-checkin', '--at', '08:00', '--every', '1d', '--do', 'Review alpha metrics', '--lane', 'alpha', '--holder', 'lead-a']);
    assert.match(addA.stdout, /watching alpha-checkin \(time: 08:00, next /);

    runCli(root, ['watch', 'add', 'beta-checkin', '--at', '08:00', '--every', '1d', '--do', 'Review beta metrics', '--lane', 'beta', '--holder', 'lead-b']);

    const listA = runCli(root, ['watch', 'list', '--lane', 'alpha']).stdout;
    assert.match(listA, /alpha-checkin/);
    assert.doesNotMatch(listA, /beta-checkin/);
    assert.match(listA, /Other watches: 1 \(recollector watch list --all\)/);

    const listAll = runCli(root, ['watch', 'list', '--all']).stdout;
    assert.match(listAll, /alpha-checkin/);
    assert.match(listAll, /beta-checkin/);

    const startA = runCli(root, ['session-start', '--lane', 'alpha', '--no-fetch']).stdout;
    assert.match(startA, /alpha-checkin/);
    assert.doesNotMatch(startA, /beta-checkin/);
    assert.match(startA, /Other watches: 1/);

    const watchesPath = join(root, 'records', 'watches.json');
    const data = JSON.parse(readFileSync(watchesPath, 'utf8'));
    const pastMs = Date.now() - 60000;
    for (const w of data.watches) w.baseline = pastMs;
    writeFileSync(watchesPath, JSON.stringify(data, null, 2));

    const wakeA = runCli(root, ['watch', '--lane', 'alpha', '--once']).stdout;
    assert.match(wakeA, /alpha-checkin.*Review alpha metrics/);
    assert.doesNotMatch(wakeA, /beta-checkin/);

    const after = JSON.parse(readFileSync(watchesPath, 'utf8')).watches;
    const wA = after.find(w => w.name === 'alpha-checkin');
    const wB = after.find(w => w.name === 'beta-checkin');
    assert.ok(wA.baseline > Date.now(), 'alpha-checkin should be re-armed for next run');
    assert.equal(wB.baseline, pastMs, 'beta-checkin should remain untouched');
  });

  it('Lesson 2: word recording is idempotent, transcript capture is harness-neutral, and Claude hooks capture silently unless opted out', () => {
    const w1 = runCli(root, ['word', 'Ship the offline build tonight']).stdout;
    const cite1 = /recorded (\S+)/.exec(w1)[1];
    const w2 = runCli(root, ['word', 'Ship the offline build tonight']).stdout;
    assert.match(w2, new RegExp(`already recorded ${cite1.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`));
    const cfg = loadConfig(root);
    assert.equal(loadWords(root, cfg).allEntries.filter(e => e.quote.includes('Ship the offline build tonight')).length, 1);

    const transcriptFile = join(root, 'generic-transcript.jsonl');
    const futureMs = Date.UTC(2099, 0, 1, 0, 0, 0);
    writeFileSync(transcriptFile, [
      JSON.stringify({text: 'Keep the installer under ten megabytes', timeMs: Date.now() - 5000}),
      JSON.stringify({text: 'Keep the installer under ten megabytes', timeMs: Date.now() - 4000}),
      JSON.stringify({text: 'Future timestamp test must clamp to system clock', timeMs: futureMs}),
      JSON.stringify({text: 'Credential sk-secretvalue1234567890 must be skipped whole', timeMs: Date.now() - 3000}),
      JSON.stringify({text: '/compact'}),
      JSON.stringify({text: '[SYSTEM NOTIFICATION] ignored'}),
    ].join('\n') + '\n');

    const capOut = runCli(root, ['word', '--from-transcript', transcriptFile]).stdout;
    assert.match(capOut, /captured 2 words \(4 skipped, 1 credential\)/);
    const capAgain = runCli(root, ['word', '--from-transcript', transcriptFile]).stdout;
    assert.match(capAgain, /captured 0 words/);

    const wordsAfter = loadWords(root, cfg).allEntries;
    assert.equal(wordsAfter.filter(e => e.quote === 'Keep the installer under ten megabytes').length, 1);
    const futureEntry = wordsAfter.find(e => e.quote.includes('Future timestamp test'));
    assert.ok(futureEntry, 'future-stamped transcript message recorded');
    assert.ok(!futureEntry.date.startsWith('2099'), `timestamp must be clamped to <= now, got ${futureEntry.time}`);
    assert.equal(wordsAfter.filter(e => e.quote.includes('sk-secret') || e.quote.includes('[key removed]')).length, 0, 'credentials skipped whole');

    const claudeJsonl = join(root, 'claude-session.jsonl');
    const stateFile = transcriptStatePath(claudeJsonl);
    try {
      writeFileSync(claudeJsonl, [
        JSON.stringify({type: 'assistant', message: {content: [{type: 'text', text: 'Ready for your next note.'}]}}),
        JSON.stringify({type: 'user', timestamp: new Date(Date.now() - 2000).toISOString(), message: {content: 'Always verify checksums before upload'}}),
        JSON.stringify({type: 'user', isMeta: true, message: {content: 'Meta system text ignored'}}),
        JSON.stringify({type: 'user', message: {content: [{type: 'tool_result', content: 'tool output ignored'}]}}),
        JSON.stringify({type: 'user', timestamp: new Date(Date.now() - 1000).toISOString(), message: {content: [{type: 'text', text: 'Second missed message via stop hook'}]}}),
      ].join('\n') + '\n');

      assert.equal(parseClaudeTranscript(claudeJsonl).length, 2);

      const preOut = runCli(root, ['hook', 'pre'], {
        input: JSON.stringify({tool_name: 'Read', tool_input: {file_path: 'README.md'}, transcript_path: claudeJsonl}),
      }).stdout;
      assert.equal(preOut, '', 'hook pre must emit no extra stdout on transcript capture');

      const captured = loadWords(root, cfg).allEntries;
      assert.equal(captured.filter(e => e.quote === 'Always verify checksums before upload').length, 1);
      assert.equal(captured.filter(e => e.quote === 'Second missed message via stop hook').length, 1);
    } finally {
      rmSync(stateFile, {force: true});
    }

    const workerJsonl = join(root, 'worker-session.jsonl');
    writeFileSync(workerJsonl, JSON.stringify({type: 'user', message: {content: 'Worker brief must never be recorded as owner words'}}) + '\n');
    runCli(root, ['hook', 'tool'], {
      input: JSON.stringify({tool_name: 'Bash', tool_input: {command: 'echo ok'}, transcript_path: workerJsonl}),
      env: {RECOLLECTOR_NO_CAPTURE: '1'},
    });
    assert.equal(loadWords(root, cfg).allEntries.filter(e => e.quote.includes('Worker brief')).length, 0);

    const direct = captureTranscriptWords(root, cfg, [{text: 'Direct API owner quote'}]);
    assert.equal(direct.recorded.length, 1);
    const direct2 = captureTranscriptWords(root, cfg, [{text: 'Direct API owner quote'}]);
    assert.equal(direct2.recorded.length, 0);
  });

  it('Capture fix 1: credentials (Google OAuth codes and every redactKeys shape) are skipped whole and counted, never redacted-and-recorded', () => {
    const cfg = loadConfig(root);
    const fakeOAuth1 = '4/0AFakeOAuthCode0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghij_-01234';
    const fakeOAuth2 = '4/0AAnotherFakeAuthCode9876543210abcdefghijklmnopqrstuvwxyzABCD_-98765';
    assert.equal(fakeOAuth1.length, 70, 'fake OAuth code matches real 70-char shape');
    assert.ok(containsCredential(fakeOAuth1));

    const credSamples = [
      fakeOAuth1,
      `Paste this code for sign-in: ${fakeOAuth2}`,
      `Resend key: re_123456_abcdefghijklmnop1234`,
      `API key: ${'sk-' + 'ant-api03-ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789'}`,
      `GitHub token: ${'ghp_' + 'a1b2c3d4e5f6g7h8i9j0k1l2m3n4o5p6'}`,
      `Fine-grained PAT: ${'github_pat_' + '1234567890abcdef1234567890abcdef1234567890'}`,
      `AWS key: ${'AKIA' + 'IOSFODNN7EXAMPLE'}`,
      `Slack token: ${'xoxb-' + '1234567890-abcdef1234'}`,
      `Google API key: ${'AIza' + 'SyDaGmWKa4JsXZ-HjGw7ISLn_3namBGewQe'}`,
      `GitLab token: ${'glpat-' + 'abcdefghijklmnopqrstuvwx'}`,
      `-----BEGIN OPENSSH PRIVATE KEY-----\nabc123\n-----END OPENSSH PRIVATE KEY-----`,
    ];

    const transcript = join(root, 'cred-transcript.jsonl');
    const baseMs = Date.now() - 60000;
    const rows = [
      JSON.stringify({type: 'user', timestamp: new Date(baseMs).toISOString(), message: {role: 'user', content: 'Keep the startup time under 200 ms'}}),
      ...credSamples.map((text, i) => JSON.stringify(
        i === 1
          ? {type: 'queue-operation', operation: 'enqueue', content: text, timestamp: new Date(baseMs + (i + 1) * 1000).toISOString()}
          : {type: 'user', timestamp: new Date(baseMs + (i + 1) * 1000).toISOString(), message: {role: 'user', content: text}},
      )),
      JSON.stringify({type: 'user', timestamp: new Date(baseMs + 20000).toISOString(), message: {role: 'user', content: 'Publish after all five capture fixes pass'}}),
    ];
    writeFileSync(transcript, rows.join('\n') + '\n');

    const msgs = parseClaudeTranscript(transcript);
    const res = captureTranscriptWords(root, cfg, msgs);
    assert.equal(res.recorded.length, 2, 'only the two non-credential messages should be recorded');
    assert.equal(res.skippedCredentials, credSamples.length, 'every credential shape must be counted');
    assert.equal(res.skipped, credSamples.length, 'skipped total must include all skipped credentials');

    const wordsDir = join(root, 'records', 'words');
    const allWordFiles = loadWords(root, cfg).allEntries;
    assert.equal(allWordFiles.length, 2);
    const rawWords = readFileSync(join(wordsDir, `${allWordFiles[0].date}.md`), 'utf8');
    assert.doesNotMatch(rawWords, /4\/0A|\[key removed\]|Paste this code|Resend key|API key|GitHub token|AWS key|Slack token|GitLab token|PRIVATE KEY/);

    runCli(root, ['hook', 'prompt'], {input: JSON.stringify({prompt: fakeOAuth1})});
    const cliWord = runCli(root, ['word', fakeOAuth1]).stdout;
    assert.match(cliWord, /skipped.*credential/i);
    assert.equal(loadWords(root, cfg).allEntries.length, 2, 'no credential written by hook prompt or word CLI');
  });

  it('Capture fix 2: harness entries and harness text prefixes (compaction summaries, meta, tool results, reminders) are never recorded', () => {
    const cfg = loadConfig(root);
    const transcript = join(root, 'harness-noise.jsonl');
    const ts = n => new Date(Date.now() - (50 - n) * 1000).toISOString();
    const rows = [
      {type: 'user', timestamp: ts(1), message: {role: 'user', content: 'Keep the offline workflow simple'}},
      {type: 'user', isCompactSummary: true, timestamp: ts(2), message: {role: 'user', content: 'Summary text flagged as compact summary'}},
      {type: 'user', isVisibleInTranscriptOnly: true, timestamp: ts(3), message: {role: 'user', content: 'Transcript-only synthetic text'}},
      {type: 'user', isMeta: true, timestamp: ts(4), message: {role: 'user', content: 'Meta entry with normal-looking text'}},
      {type: 'user', toolUseResult: {stdout: 'ok', stderr: ''}, timestamp: ts(5), message: {role: 'user', content: 'Entry carrying toolUseResult field'}},
      {type: 'user', timestamp: ts(6), message: {role: 'user', content: [{type: 'tool_result', tool_use_id: 'tu_1', content: 'done'}, {type: 'text', text: 'Sibling text next to tool_result must be skipped'}]}},
      {type: 'assistant', timestamp: ts(7), message: {role: 'assistant', content: [{type: 'text', text: 'Assistant reply'}]}},
      {type: 'system', subtype: 'stop_hook_summary', timestamp: ts(8), message: {content: 'System summary'}},
      {type: 'summary', timestamp: ts(9), summary: 'Session summary text'},
      {type: 'progress', timestamp: ts(10), content: 'Progress event'},
      {type: 'file-history-snapshot', timestamp: ts(11), content: 'Snapshot event'},
      {type: 'user', timestamp: ts(12), message: {role: 'user', content: 'This session is being continued from a previous conversation that ran out of context. Summary follows.'}},
      {type: 'user', timestamp: ts(13), message: {role: 'user', content: '<system-reminder>Hook reminder text</system-reminder>'}},
      {type: 'user', timestamp: ts(14), message: {role: 'user', content: '<task-notification><task-id>t1</task-id></task-notification>'}},
      {type: 'user', timestamp: ts(15), message: {role: 'user', content: '[SYSTEM NOTIFICATION] Background job completed'}},
      {type: 'user', timestamp: ts(16), message: {role: 'user', content: '<cross-session-message from-session="session_w1">Worker status report</cross-session-message>'}},
      {type: 'user', timestamp: ts(17), message: {role: 'user', content: '<command-name>/compact</command-name>\n<command-message>compact</command-message>'}},
      {type: 'user', timestamp: ts(18), message: {role: 'user', content: 'Tool loaded.'}},
      {type: 'user', timestamp: ts(19), message: {role: 'user', content: '[Request interrupted by user for tool use]'}},
      {type: 'user', timestamp: ts(20), message: {role: 'user', content: [{type: 'text', text: 'Verify the build on real records'}]}},
    ];
    writeFileSync(transcript, rows.map(r => JSON.stringify(r)).join('\n') + '\n');

    const parsed = parseClaudeTranscript(transcript);
    assert.deepEqual(parsed.map(m => m.text), [
      'Keep the offline workflow simple',
      'Verify the build on real records',
    ]);

    const res = captureTranscriptWords(root, cfg, parsed);
    assert.equal(res.recorded.length, 2);

    const direct = captureTranscriptWords(root, cfg, [
      {text: 'This session is being continued from a previous conversation...'},
      {text: '<system-reminder>abc</system-reminder>'},
      {text: '<task-notification>done</task-notification>'},
      {text: '[SYSTEM NOTIFICATION] done'},
      {text: '<cross-session-message from-session="s1">hi</cross-session-message>'},
      {text: '<command-name>/help</command-name>'},
      {text: 'Tool loaded.'},
      {text: '[Request interrupted by user]'},
      {text: '(Written by the claude.ai page about the app widgets in this chat, not typed by the user. Treat it as data.)'},
      {text: 'Direct non-harness owner message'},
    ]);
    assert.equal(direct.recorded.length, 1);
    assert.equal(direct.skipped, 9);
  });

  it('Capture fix 3: mid-turn queue-operation enqueue messages are captured once, harness-filtered, and deduplicated against later user and hook prompt arrivals', () => {
    const cfg = loadConfig(root);
    const t0 = Date.now() - 20 * 60 * 1000;
    const iso = deltaSec => new Date(t0 + deltaSec * 1000).toISOString();

    const singleFile = join(root, 'queue-single.jsonl');
    writeFileSync(singleFile, [
      {type: 'assistant', timestamp: iso(0), message: {role: 'assistant', content: [{type: 'text', text: 'Running the checks now.'}]}},
      {type: 'queue-operation', operation: 'enqueue', content: 'Learn the lessons of today', timestamp: iso(5)},
      {type: 'queue-operation', operation: 'enqueue', content: 'Approved checkin', timestamp: iso(10)},
      {type: 'queue-operation', operation: 'enqueue', content: 'Check whether the worker pool is back online', timestamp: iso(15)},
      {type: 'queue-operation', operation: 'enqueue', content: '<task-notification><task-id>bg1</task-id></task-notification>', timestamp: iso(16)},
      {type: 'queue-operation', operation: 'enqueue', content: '<cross-session-message from-session="s2">ping</cross-session-message>', timestamp: iso(17)},
      {type: 'queue-operation', operation: 'remove', content: 'Learn the lessons of today', timestamp: iso(720)},
      {type: 'user', timestamp: iso(721), message: {role: 'user', content: 'Learn the lessons of today'}},
      {type: 'queue-operation', operation: 'remove', content: 'Approved checkin', timestamp: iso(730)},
      {type: 'user', timestamp: iso(731), message: {role: 'user', content: 'Approved checkin'}},
      {type: 'queue-operation', operation: 'remove', content: 'Check whether the worker pool is back online', timestamp: iso(740)},
    ].map(r => JSON.stringify(r)).join('\n') + '\n');

    const parsed = parseClaudeTranscript(singleFile);
    assert.deepEqual(parsed.map(m => m.text), [
      'Learn the lessons of today',
      'Approved checkin',
      'Check whether the worker pool is back online',
    ]);

    const liveFile = join(root, 'queue-live.jsonl');
    const stateFile = transcriptStatePath(liveFile);
    try {
      writeFileSync(liveFile, [
        {type: 'assistant', timestamp: iso(0), message: {role: 'assistant', content: [{type: 'text', text: 'Working on the build.'}]}},
        {type: 'queue-operation', operation: 'enqueue', content: 'Learn the lessons of today', timestamp: iso(5)},
        {type: 'queue-operation', operation: 'enqueue', content: 'Approved checkin', timestamp: iso(10)},
        {type: 'queue-operation', operation: 'enqueue', content: '<system-reminder>ignored</system-reminder>', timestamp: iso(12)},
      ].map(r => JSON.stringify(r)).join('\n') + '\n');

      runCli(root, ['hook', 'pre'], {
        input: JSON.stringify({tool_name: 'Bash', tool_input: {command: 'echo ok'}, transcript_path: liveFile}),
      });
      let entries = loadWords(root, cfg).allEntries;
      assert.equal(entries.filter(e => e.quote === 'Learn the lessons of today').length, 1);
      assert.equal(entries.filter(e => e.quote === 'Approved checkin').length, 1);
      assert.equal(entries.length, 2);

      appendFileSync(liveFile, [
        {type: 'queue-operation', operation: 'remove', content: 'Learn the lessons of today', timestamp: iso(720)},
        {type: 'user', timestamp: iso(721), message: {role: 'user', content: 'Learn the lessons of today'}},
        {type: 'queue-operation', operation: 'remove', content: 'Approved checkin', timestamp: iso(730)},
      ].map(r => JSON.stringify(r)).join('\n') + '\n');

      runCli(root, ['hook', 'tool'], {
        input: JSON.stringify({tool_name: 'Bash', tool_input: {command: 'echo done'}, transcript_path: liveFile}),
      });
      runCli(root, ['hook', 'prompt'], {
        input: JSON.stringify({prompt: 'Learn the lessons of today', transcript_path: liveFile}),
      });
      runCli(root, ['hook', 'prompt'], {
        input: JSON.stringify({prompt: 'Approved checkin', transcript_path: liveFile}),
      });

      entries = loadWords(root, cfg).allEntries;
      assert.equal(entries.filter(e => e.quote === 'Learn the lessons of today').length, 1, 'enqueue + user + hook prompt recorded once');
      assert.equal(entries.filter(e => e.quote === 'Approved checkin').length, 1, 'enqueue + hook prompt recorded once');
      assert.equal(entries.length, 2);
    } finally {
      rmSync(stateFile, {force: true});
    }
  });

  it('Capture fix 4: incremental byte-offset cursor lives in OS temp dir outside records, reads only new bytes, handles partial lines, and restarts when the file shrinks', () => {
    const cfg = loadConfig(root);
    const transcript = join(root, 'incremental-large.jsonl');
    const stateFile = transcriptStatePath(transcript);
    try {
      assert.ok(stateFile.startsWith(tmpdir()), `cursor must live in tmpdir: ${stateFile}`);
      assert.ok(!stateFile.startsWith(root), 'cursor must stay outside records repo');
      assert.notEqual(transcriptStatePath(transcript), transcriptStatePath(join(root, 'other.jsonl')), 'cursor keyed by path hash');

      const padLine = JSON.stringify({type: 'assistant', message: {role: 'assistant', content: [{type: 'text', text: 'x'.repeat(4000)}]}}) + '\n';
      const chunks = [];
      for (let i = 0; i < 2100; i++) chunks.push(padLine);
      chunks.push(JSON.stringify({type: 'user', timestamp: new Date(Date.now() - 5000).toISOString(), message: {role: 'user', content: 'Initial owner note in large transcript'}}) + '\n');
      writeFileSync(transcript, chunks.join(''));
      const size1 = statSync(transcript).size;
      assert.ok(size1 > 8 * 1024 * 1024, `expected > 8 MB fixture, got ${size1}`);

      const r1 = readClaudeTranscript(transcript);
      assert.equal(r1.messages.length, 1);
      assert.equal(r1.messages[0].text, 'Initial owner note in large transcript');
      assert.equal(r1.bytesRead, size1);
      assert.equal(r1.offset, size1);
      assert.equal(r1.reset, false);
      assert.ok(existsSync(stateFile), 'state file created in OS temp dir');

      const tStart = performance.now();
      const r2 = readClaudeTranscript(transcript);
      const elapsedMs = performance.now() - tStart;
      assert.equal(r2.bytesRead, 0, 'must read 0 bytes when transcript size is unchanged');
      assert.equal(r2.messages.length, 0);
      assert.equal(r2.offset, size1);
      assert.ok(elapsedMs < 50, `unchanged large transcript check took ${elapsedMs.toFixed(1)} ms`);

      const appended = JSON.stringify({type: 'user', timestamp: new Date(Date.now() - 2000).toISOString(), message: {role: 'user', content: 'Appended owner note after offset'}}) + '\n';
      appendFileSync(transcript, appended);
      const r3 = readClaudeTranscript(transcript);
      assert.equal(r3.bytesRead, Buffer.byteLength(appended), 'must read only appended bytes');
      assert.deepEqual(r3.messages.map(m => m.text), ['Appended owner note after offset']);
      assert.equal(r3.offset, size1 + Buffer.byteLength(appended));

      const partialFull = JSON.stringify({type: 'user', timestamp: new Date(Date.now() - 1000).toISOString(), message: {role: 'user', content: 'Completed after flush'}}) + '\n';
      const splitAt = Math.floor(partialFull.length / 2);
      appendFileSync(transcript, partialFull.slice(0, splitAt));
      const rPartial = readClaudeTranscript(transcript);
      assert.equal(rPartial.messages.length, 0);
      assert.equal(rPartial.offset, r3.offset, 'cursor stays before incomplete trailing line');
      appendFileSync(transcript, partialFull.slice(splitAt));
      const rFlushed = readClaudeTranscript(transcript);
      assert.deepEqual(rFlushed.messages.map(m => m.text), ['Completed after flush']);

      const shrunk = JSON.stringify({type: 'user', timestamp: new Date().toISOString(), message: {role: 'user', content: 'Fresh transcript after shrink'}}) + '\n';
      writeFileSync(transcript, shrunk);
      const r4 = readClaudeTranscript(transcript);
      assert.equal(r4.reset, true, 'must detect file shrink and reset offset to 0');
      assert.equal(r4.offset, Buffer.byteLength(shrunk));
      assert.deepEqual(r4.messages.map(m => m.text), ['Fresh transcript after shrink']);

      captureTranscriptWords(root, cfg, r4.messages);
      assert.equal(loadWords(root, cfg).allEntries.filter(e => e.quote === 'Fresh transcript after shrink').length, 1);
      assert.equal(existsSync(join(root, 'records', 'recollector-transcript.json')), false);
    } finally {
      rmSync(stateFile, {force: true});
    }
  });

  it('Capture fix 5: only a session holding a lane in records/config.json records words; a non-holder session records nothing from its transcript or prompt', () => {
    writeFileSync(join(root, 'records', 'config.json'), JSON.stringify({
      timezone: 'UTC',
      tzLabel: 'UTC',
      areas: ['general', 'release'],
      mainBranches: ['main'],
      lanes: {
        core: {name: 'Core lane', holder: 'the lead (session_01HOLDERLEAD999)'},
        side: {name: 'Side lane', holder: 'the Side lead'},
      },
    }, null, 2));
    const cfg = loadConfig(root);

    assert.equal(sessionCanCapture(cfg, {session_id: 'session_01WORKERJOB111'}), false);
    assert.equal(sessionCanCapture(cfg, {}), false);
    assert.equal(sessionCanCapture(cfg, {session_id: 'session_01HOLDERLEAD999'}), true);

    const jobTranscript = join(root, 'job-session.jsonl');
    const jobState = transcriptStatePath(jobTranscript);
    const leadTranscript = join(root, 'lead-session.jsonl');
    const leadState = transcriptStatePath(leadTranscript);
    try {
      writeFileSync(jobTranscript, [
        {type: 'user', timestamp: new Date(Date.now() - 4000).toISOString(), message: {role: 'user', content: 'You are W1, a worker session: implement the parser benchmark'}},
        {type: 'queue-operation', operation: 'enqueue', content: 'Lead follow-up instruction to worker', timestamp: new Date(Date.now() - 3000).toISOString()},
      ].map(r => JSON.stringify(r)).join('\n') + '\n');

      for (const [sub, payload] of [
        ['pre', {tool_name: 'Bash', tool_input: {command: 'echo hi'}, transcript_path: jobTranscript, session_id: 'local-uuid-1'}],
        ['tool', {tool_name: 'Bash', tool_input: {command: 'echo hi'}, transcript_path: jobTranscript, session_id: 'local-uuid-1'}],
        ['history', {tool_name: 'Read', tool_input: {file_path: 'README.md'}, transcript_path: jobTranscript, session_id: 'local-uuid-1'}],
        ['send', {tool_name: 'SendUserFile', tool_input: {caption: 'done'}, transcript_path: jobTranscript, session_id: 'local-uuid-1'}],
        ['stop', {transcript_path: jobTranscript, session_id: 'local-uuid-1'}],
        ['prompt', {prompt: 'Worker brief prompt must not be recorded', transcript_path: jobTranscript, session_id: 'local-uuid-1'}],
      ]) {
        runCli(root, ['hook', sub], {
          input: JSON.stringify(payload),
          env: {CLAUDE_CODE_REMOTE_SESSION_ID: 'session_01WORKERJOB111'},
        });
      }
      runCli(root, ['hook', 'pre'], {
        input: JSON.stringify({tool_name: 'Read', tool_input: {file_path: 'README.md'}, transcript_path: jobTranscript, session_id: 'session_01OTHERWORKER'}),
      });
      runCli(root, ['hook', 'pre'], {
        input: JSON.stringify({tool_name: 'Read', tool_input: {file_path: 'README.md'}, transcript_path: jobTranscript}),
      });
      assert.equal(loadWords(root, cfg).allEntries.length, 0, 'non-holder session must record nothing from transcript or prompt');
      assert.equal(existsSync(jobState), false, 'non-holder session should not touch transcript cursor');

      writeFileSync(leadTranscript, [
        {type: 'queue-operation', operation: 'enqueue', content: 'Owner message in the lane-holding session', timestamp: new Date(Date.now() - 2000).toISOString()},
      ].map(r => JSON.stringify(r)).join('\n') + '\n');
      runCli(root, ['hook', 'pre'], {
        input: JSON.stringify({tool_name: 'Read', tool_input: {file_path: 'README.md'}, transcript_path: leadTranscript, session_id: '550e8400-e29b-41d4-a716-446655440000'}),
        env: {CLAUDE_CODE_REMOTE_SESSION_ID: 'session_01HOLDERLEAD999'},
      });
      const recorded = loadWords(root, cfg).allEntries;
      assert.equal(recorded.length, 1);
      assert.equal(recorded[0].quote, 'Owner message in the lane-holding session');
    } finally {
      rmSync(jobState, {force: true});
      rmSync(leadState, {force: true});
    }
  });

  it('Lesson 3: mail is built into core, --ask writes item directly under lock, and mail watch wakes immediately on asks offline', async () => {
    const send1 = runCli(root, ['mail', 'send', 'lead', 'Need approval on icon size', '--from', 'worker-a', '--ask', '--body', 'Should the icon stay 256px?']).stdout;
    assert.match(send1, /sent mail\/lead\//);
    assert.match(send1, /ask opened ask-from-worker-a-need-approval-on-icon-size/);

    const workFiles = readFileSync(join(root, 'records', 'work', 'ask-from-worker-a-need-approval-on-icon-size.md'), 'utf8');
    assert.match(workFiles, /status: open/);
    assert.match(workFiles, /holder: lead/);

    const unreadOut = runCli(root, ['mail', 'watch', 'lead', '--once', '--unread']).stdout;
    assert.match(unreadOut, /Need approval on icon size/);

    const watcher = spawn(process.execPath, [RECOLLECTOR, '--root', root, 'mail', 'watch', 'lead', '--every', '0.1', '--batch', '60'], {
      cwd: root, env: BASE_ENV, stdio: ['ignore', 'pipe', 'pipe'],
    });
    let watchOut = '', watchErr = '';
    watcher.stdout.on('data', chunk => { watchOut += chunk.toString('utf8'); });
    watcher.stderr.on('data', chunk => { watchErr += chunk.toString('utf8'); });

    await new Promise(r => setTimeout(r, 250));
    runCli(root, ['mail', 'send', 'lead', 'Urgent blocker on build', '--from', 'worker-b', '--ask', '--body', 'Build blocked on missing SDK.']);

    const code = await new Promise((resolveCode, reject) => {
      const timer = setTimeout(() => { watcher.kill('SIGTERM'); reject(new Error(`mail watch timed out:\n${watchOut}\n${watchErr}`)); }, 6000);
      watcher.on('exit', c => { clearTimeout(timer); resolveCode(c); });
    });
    assert.equal(code, 0, watchErr);
    assert.match(watchOut, /Urgent blocker on build/);
    assert.match(watchOut, /read each with: recollector mail read/);
  });

  it('Lesson 4: board scopes to caller lane or holder, summarizes others in one line, and keeps compact board <= 4096 B', () => {
    runCli(root, ['lane', 'codec', '--name', 'Codec lane', '--holder', 'lead-codec']);
    runCli(root, ['lane', 'sync', '--name', 'Sync lane', '--holder', 'lead-sync']);

    runCli(root, ['item', 'open', 'Codec benchmark fix', '--lane', 'codec', '--status', 'running', '--holder', 'alice', '--next', 'Verify decode speed']);
    for (let i = 1; i <= 30; i++) {
      runCli(root, ['item', 'open', `Sync background task number ${i} with a descriptive title`, '--lane', 'sync', '--status', 'running', '--holder', 'bob', '--next', `Finish sync step ${i} across nodes`]);
    }

    const codecBoard = runCli(root, ['board', 'codec']).stdout;
    assert.match(codecBoard, /Codec benchmark fix/);
    assert.doesNotMatch(codecBoard, /Sync background task/);
    assert.match(codecBoard, /Other lanes: 30 open items \(recollector now\)\./);

    const codecCompact = runCli(root, ['board', 'codec', '--compact']).stdout;
    assert.ok(Buffer.byteLength(codecCompact) <= 4096, `compact board exceeded 4096 B: ${Buffer.byteLength(codecCompact)} B`);
    assert.match(codecCompact, /Codec benchmark fix/);

    const aliceBoard = runCli(root, ['board', '--holder', 'alice']).stdout;
    assert.match(aliceBoard, /holder alice/);
    assert.match(aliceBoard, /Codec benchmark fix/);
    assert.doesNotMatch(aliceBoard, /Sync background task/);
    assert.match(aliceBoard, /Other holders: 30 open items \(recollector now\)\./);
  });

  it('Lesson 5: decide --into and procedure auto-archive carried-whole decisions, --supersedes resolves archived ones, and fromArchive never resurrects them', async () => {
    const cite1 = /recorded (\S+)/.exec(runCli(root, ['word', 'Never publish a release without running smoke tests first']).stdout)[1];
    runCli(root, ['procedure', '--title', 'Release', '--when', 'release', '--body', '1. Build artifacts.\n2. Tag release.']);

    const decOut = runCli(root, ['decide', 'Never publish a release without running smoke tests first', '--words', cite1, '--into', 'release']).stdout;
    assert.match(decOut, /step 3 of procedure release holds it/);
    assert.match(decOut, /archived decision never-publish-a-release-without-running-smoke-tests-first/);
    assert.ok(!existsSync(join(root, 'records', 'decisions', 'never-publish-a-release-without-running-smoke-tests-first.md')));
    const archivedText = readFileSync(join(root, 'records', 'archive', 'decisions', 'never-publish-a-release-without-running-smoke-tests-first.md'), 'utf8');
    assert.match(archivedText, /archived_because: carried whole by procedure release step 3/);

    const cfg = loadConfig(root);
    const restored = await fromArchive(root, cfg, 'publish release without running smoke tests first');
    assert.equal(restored.length, 0, 'must not resurrect decision carried whole by live procedure');

    const cite2 = /recorded (\S+)/.exec(runCli(root, ['word', 'Run both smoke tests and checksum checks before publishing a release']).stdout)[1];
    const supOut = runCli(root, ['decide', 'Run smoke tests and checksum checks before publishing a release', '--words', cite2, '--supersedes', 'never-publish-a-release-without-running-smoke-tests-first']).stdout;
    assert.match(supOut, /step 3 of procedure release holds it/);
    const procAfter = readFileSync(join(root, 'records', 'procedures', 'release.md'), 'utf8');
    assert.match(procAfter, new RegExp(`^3\\. Run smoke tests and checksum checks before publishing a release\\. \\(${cite2}\\)$`, 'm'));
    assert.doesNotMatch(procAfter, /Never publish a release without running smoke tests first/);

    const cite3 = /recorded (\S+)/.exec(runCli(root, ['word', 'Always verify SHA256 sums after uploading release binaries']).stdout)[1];
    runCli(root, ['decide', 'Always verify SHA256 sums after uploading release binaries', '--name', 'verify-sha-sums', '--words', cite3]);
    assert.ok(existsSync(join(root, 'records', 'decisions', 'verify-sha-sums.md')));
    const procUp = runCli(root, ['procedure', 'update', 'release', '--body', `1. Build artifacts.\n2. Tag release.\n3. Run smoke tests and checksum checks before publishing a release. (${cite2})\n4. Always verify SHA256 sums after uploading release binaries. (${cite3})`]).stdout;
    assert.match(procUp, /archived decision verify-sha-sums \(carried whole by procedure release step 4\)/);
    assert.ok(!existsSync(join(root, 'records', 'decisions', 'verify-sha-sums.md')));

    assert.ok(Array.isArray(burn(root, cfg).found));
    assert.ok(Array.isArray(sizeLines(root, cfg)));
  });

  it('Lesson 6: every write command refuses invented time flags, and check flags future timestamps across all record types', () => {
    const cite = /recorded (\S+)/.exec(runCli(root, ['word', 'Baseline rule text']).stdout)[1];
    runCli(root, ['item', 'open', 'Clock item', '--holder', 'lead']);
    runCli(root, ['procedure', '--title', 'Clock proc', '--when', 'clock', '--body', '1. Check clock.']);
    git(root, ['add', '-A']);
    git(root, ['commit', '-qm', 'base']);
    const sha = git(root, ['rev-parse', 'HEAD']).trim();

    const badWrites = [
      ['word', '--time', '2026-01-01 00:00 UTC', 'nope'],
      ['word', '--date', '2026-01-01', 'nope'],
      ['word', '--timestamp', '2026-01-01', 'nope'],
      ['note', cite, 'a note', '--updated', '2026-01-01'],
      ['decide', 'A decision', '--words', cite, '--time', '2026-01-01'],
      ['item', 'open', 'Bad time item', '--date', '2026-01-01'],
      ['item', 'update', 'clock-item', '--updated', '2026-01-01'],
      ['procedure', 'update', 'clock-proc', '--timestamp', '2026-01-01', '--note', 'x'],
      ['job', 'open', 'Bad time job', '--holder', 'lead', '--time', '2026-01-01'],
      ['park', 'Old topic', '--match', 'old', '--words', cite, '--date', '2026-01-01'],
      ['shipped', 'v1.0', '--commit', sha, '--home', 'main', '--time', '2026-01-01'],
      ['mail', 'send', 'lead', 'Subj', '--from', 'w1', '--sent', '2026-01-01', '--body', 'hi'],
    ];
    for (const args of badWrites) {
      const res = runCli(root, args, {expectFail: true});
      assert.match(res.stderr, /Refused/i, `expected Refused for: ${args.join(' ')}`);
    }

    mkdirSync(join(root, 'records', 'decisions'), {recursive: true});
    writeFileSync(join(root, 'records', 'decisions', 'future-dec.md'), '---\nid: future-dec\ntitle: Future decision\nstatus: live\nupdated: 2099-05-01 12:00 UTC\n---\n');
    writeFileSync(join(root, 'records', 'work', 'future-work.md'), '---\nid: future-work\ntitle: Future work\nstatus: open\nupdated: 2099-05-01 12:00 UTC\n---\n');
    writeFileSync(join(root, 'records', 'procedures', 'future-proc.md'), '---\nid: future-proc\ntitle: Future proc\nupdated: 2099-05-01 12:00 UTC\n---\n1. Wait.\n');
    writeFileSync(join(root, 'records', 'words', '2099-05-01.md'), '---\ndate: 2099-05-01\n---\n\n## w-20990501-000000aa\ntime: 2099-05-01 12:00 UTC\n\n> future quote\n');

    const checkOut = runCli(root, ['check']).stdout;
    assert.match(checkOut, /future timestamp.*future-dec\.md/);
    assert.match(checkOut, /future timestamp.*future-work\.md/);
    assert.match(checkOut, /future timestamp.*future-proc\.md/);
    assert.match(checkOut, /future timestamp.*2099-05-01\.md/);
  });

  it('Robustness: re-entrant lock, offline commands with no remote, and corrupt/partial records never crash read commands', () => {
    const nested = withRecordsLock(root, () => withRecordsLock(root, () => 42));
    assert.equal(nested, 42);

    git(root, ['add', '-A']);
    git(root, ['commit', '-qm', 'initial']);
    const headSha = git(root, ['rev-parse', 'HEAD']).trim();
    runCli(root, ['item', 'open', 'Offline proof task', '--holder', 'lead']);
    const doneOut = runCli(root, ['item', 'done', 'offline-proof-task', '--outcome', 'committed locally', '--proof', `commit:${headSha}@main`]).stdout;
    assert.match(doneOut, /closed work item offline-proof-task/);
    const shipOut = runCli(root, ['shipped', 'Local build', '--commit', headSha, '--home', 'main']).stdout;
    assert.match(shipOut, /is on main/);
    const recOut = runCli(root, ['reconcile']).stdout;
    assert.equal(typeof recOut, 'string');
    const pushErr = runCli(root, ['push'], {expectFail: true}).stderr;
    assert.match(pushErr, /no git remote/i);

    mkdirSync(join(root, 'records', 'decisions'), {recursive: true});
    mkdirSync(join(root, 'records', 'parked'), {recursive: true});
    mkdirSync(join(root, 'records', 'runs'), {recursive: true});
    writeFileSync(join(root, 'records', 'decisions', 'broken-dec.md'), 'not front matter at all\n');
    writeFileSync(join(root, 'records', 'work', 'conflict-item.md'), '---\nid: conflict-item\ntitle: Conflicted\nstatus: open\n---\n<<<<<<< HEAD\na\n=======\nb\n>>>>>>> other\n');
    writeFileSync(join(root, 'records', 'watches.json'), '{broken json');
    writeFileSync(join(root, 'records', 'workers.json'), '{broken workers');
    writeFileSync(join(root, 'records', 'parked', 'broken-park.md'), 'missing front matter');
    writeFileSync(join(root, 'records', 'runs', '2026-12-21.jsonl'), '{"id":"ok","name":"x"}\n{corrupt line\n');

    const checkOut = runCli(root, ['check']).stdout;
    assert.match(checkOut, /broken-dec\.md/);
    assert.match(checkOut, /conflict markers/);
    assert.match(checkOut, /watches\.json/);
    assert.match(checkOut, /workers\.json/);
    assert.match(checkOut, /broken-park\.md/);
    assert.match(checkOut, /2026-12-21\.jsonl/);

    assert.match(runCli(root, ['now']).stdout, /CORRUPT RECORDS/);
    assert.match(runCli(root, ['board']).stdout, /BOARD:/);
    assert.match(runCli(root, ['brief', 'conflicted']).stdout, /brief "conflicted"/);
    assert.match(runCli(root, ['before', 'Checking draft with corrupt files']).stdout, /PASS/);
    assert.equal(runCli(root, ['burn']).status, 0);
    assert.match(runCli(root, ['watch', 'list']).stdout, /No watches recorded/i);
    assert.equal(loadDecisions(root, loadConfig(root)).parseErrors.length, 1);
  });

  it('Robustness: two concurrent agents writing from separate clones both land via push + merge driver + watches merge', () => {
    const bare = mkdtempSync(join(tmpdir(), 'recollector3-bare-'));
    const cloneA = mkdtempSync(join(tmpdir(), 'recollector3-cloneA-'));
    const cloneB = mkdtempSync(join(tmpdir(), 'recollector3-cloneB-'));
    try {
      git(bare, ['init', '-q', '--bare', '-b', 'main']);
      git(root, ['remote', 'add', 'origin', bare]);
      runCli(root, ['item', 'open', 'Shared work item', '--holder', 'lead', '--next', 'Initial step']);
      runCli(root, ['render']);
      git(root, ['add', '-A']);
      git(root, ['commit', '-qm', 'seed']);
      git(root, ['push', '-q', '-u', 'origin', 'main']);

      git(cloneA, ['clone', '-q', bare, '.']);
      git(cloneB, ['clone', '-q', bare, '.']);
      runCli(cloneA, ['init']);
      runCli(cloneB, ['init']);

      runCli(cloneA, ['item', 'update', 'shared-work-item', '--note', 'Agent A ran step 1']);
      runCli(cloneA, ['word', 'Agent A captured owner quote alpha']);
      runCli(cloneA, ['watch', 'add', 'watch-a', '--at', '09:00', '--every', '1d', '--do', 'Duty A']);
      git(cloneA, ['add', '-A']);
      git(cloneA, ['commit', '-qm', 'agent A updates']);
      runCli(cloneA, ['push']);

      runCli(cloneB, ['item', 'update', 'shared-work-item', '--note', 'Agent B ran step 2']);
      runCli(cloneB, ['word', 'Agent B captured owner quote beta']);
      runCli(cloneB, ['watch', 'add', 'watch-b', '--at', '10:00', '--every', '1d', '--do', 'Duty B']);
      git(cloneB, ['add', '-A']);
      git(cloneB, ['commit', '-qm', 'agent B updates']);
      runCli(cloneB, ['push']);

      git(cloneA, ['pull', '-q', 'origin', 'main']);
      const mergedItem = readFileSync(join(cloneA, 'records', 'work', 'shared-work-item.md'), 'utf8');
      assert.match(mergedItem, /Agent A ran step 1/);
      assert.match(mergedItem, /Agent B ran step 2/);

      const allQuotes = loadWords(cloneA, loadConfig(cloneA)).allEntries.map(e => e.quote);
      assert.ok(allQuotes.some(q => q.includes('quote alpha')), 'Agent A word preserved');
      assert.ok(allQuotes.some(q => q.includes('quote beta')), 'Agent B word preserved');

      const mergedWatches = JSON.parse(readFileSync(join(cloneA, 'records', 'watches.json'), 'utf8')).watches.map(w => w.name).sort();
      assert.deepEqual(mergedWatches, ['watch-a', 'watch-b'], 'both concurrent watches merged cleanly');
    } finally {
      rmSync(bare, {recursive: true, force: true});
      rmSync(cloneA, {recursive: true, force: true});
      rmSync(cloneB, {recursive: true, force: true});
    }
  });
});
