import {test} from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync, spawnSync} from 'node:child_process';
import {mkdirSync, mkdtempSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname, join, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';

const RECOLLECTOR = resolve(dirname(fileURLToPath(import.meta.url)), 'recollector.mjs');
const ENV = {...process.env, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null'};
const run = (root, args, input = '', env = {}) => spawnSync(process.execPath, [RECOLLECTOR, '--root', root, ...args], {encoding: 'utf8', input, env: {...ENV, ...env}});

const SAVE_ITEM = `---
id: rapier-for-android-save-after-the-first-save-or-an-open-save-say
title: Rapier for Android Save: after the first save or an open, Save says Already saved and writes nothing; a read-only file shows no line and Save stays on
status: P0 live: Save and Save As do nothing for anyone on Play 1.3.0, no message
holder: W13
lane: sync
updated: 2026-12-11 10:38 UTC
---
## Log

- 2026-12-11 00:43 UTC: words -> 2026-12-11#w-1 — his 00:43: TXT, DOCX, HTML and PDF export do nothing too.
- 2026-12-11 00:44 UTC: words -> 2026-12-11#w-1, 2026-12-11#w-2 — his 00:43: not a Pro issue; a free user's 1-star review last night.
- 2026-12-11 02:56 UTC: words -> 2026-12-11#w-1, 2026-12-11#w-2, 2026-12-11#w-3
- 2026-12-11 03:29 UTC: Updating users: f821c8a29d6 releases save results no intent names (Android refused every save while they waited; an update keeps them, a reinstall wipes them).
- 2026-12-11 03:34 UTC: next -> 1.3.2 candidate c02fda9afba: the page releases unclaimed save results.
- 2026-12-11 04:33 UTC: next -> 1.3.2 = c02fda9afba proven: upgrade walk red on 3a71a3999c1, green on c02fda9afba.
- 2026-12-11 04:57 UTC: next -> his Play submission of 1.3.1 (1003003) — Signed 1.3.1 versionCode 1003003 from c02fda9afba.
- 2026-12-11 05:24 UTC: -upf2 on c02fda9afba: upgrade-save and save-opened red, Save says Already saved.
- 2026-12-11 05:50 UTC: question set
- 2026-12-11 05:50 UTC: -upf2 reds were the walk (W13): the typed mark is in upgrade-file.md; walk fix 73685c6a54a.
- 2026-12-11 10:38 UTC: 2026-12-11#w-9: the one-star review was on Play 1.2.82; cause already on record (03:29).
`;
const OTHER = (id, title, status = 'running') => `---\nid: ${id}\ntitle: ${title}\nstatus: ${status}\nlane: sync\nupdated: 2026-12-11 01:00 UTC\n---\n## Log\n\n- 2026-12-11 01:00 UTC: Opened\n`;
const HIS_1036 = "You are wrong again. You're also saying the cause of a problem is something that you totally don't understand and you haven't looked into. You don't even know what versions have problems. In rapier, you idiot, stop. We received the one star review on version 1.2.82. Someone had updated to that version and save wasn't working for them. For me and that person who got a one star review, that version save and save as didn't work at all with no feedback.";

function project() {
  const root = mkdtempSync(join(tmpdir(), 'known-'));
  execFileSync('git', ['init', '-q'], {cwd: root, env: ENV});
  run(root, ['init']);
  writeFileSync(join(root, 'records/config.json'), JSON.stringify({timezone: 'UTC', lanes: {sync: {name: 'Sync'}}}, null, 2));
  mkdirSync(join(root, 'records/work'), {recursive: true});
  writeFileSync(join(root, 'records/work/rapier-for-android-save-after-the-first-save-or-an-open-save-say.md'), SAVE_ITEM);
  writeFileSync(join(root, 'records/work/jxl-converter-msix.md'), OTHER('jxl-converter-msix', 'JPEG XL Converter for Windows 1.3.0 MSIX'));
  writeFileSync(join(root, 'records/work/watercolor-play-kit.md'), OTHER('watercolor-play-kit', 'Watercolor for Android Play release kit'));
  writeFileSync(join(root, 'records/work/old-save-done.md'), OTHER('old-save-done', 'Rapier Save as on the web writes nothing (fixed in October)', 'done').replace('2026-12-11 01:00 UTC', '2026-10-01 01:00 UTC'));
  run(root, ['board', 'sync', '--mine']);
  return root;
}

test('the prompt hook shows, above the board, the items his message is about: title, status and their last log lines before he wrote', () => {
  const root = project();
  const out = run(root, ['hook', 'prompt'], JSON.stringify({prompt: HIS_1036}), {RECOLLECTOR_NOW: '2026-12-11T10:36:30Z'}).stdout;
  const at = out.indexOf('KNOWN ON THIS');
  assert.ok(at >= 0, out);
  const known = out.slice(at).split('\n').filter(l => l.startsWith('KNOWN') || l.startsWith('- ') || l.startsWith('    '));
  assert.match(known[1], /^- Rapier for Android Save: after the first save or an open/, known.join('\n'));
  assert.match(known[1], /\[P0 live: Save and Save As do nothing for anyone on Play 1\.3\.0/);
  assert.match(known[1], /\(rapier-for-android-save-after-the-first-save-or-an-open-save-say\)$/);
  const lines = known.slice(2, 8).join('\n');
  assert.match(lines, /^ {4}03:29: Updating users: f821c8a29d6 releases save results/m, 'the cause, on record at 03:29');
  assert.match(lines, /^ {4}05:50: -upf2 reds were the walk/m);
  assert.doesNotMatch(lines, /10:38|question set|^ {4}02:56/m, 'a line after his message and bare bookkeeping are left out');
  const block = out.slice(at, out.indexOf('\nBOARD', at) > 0 ? out.indexOf('\nBOARD', at) : undefined);
  assert.doesNotMatch(block, /jxl-converter-msix|watercolor-play-kit|old-save-done/, 'items his words are not about, and work done long ago, stay out');
  const board = out.indexOf('BOARD');
  assert.ok(board < 0 || board > at, 'above the board');
});

test('a relayed message from another session and a message about nothing on record print no KNOWN block', () => {
  const root = project(), at = {RECOLLECTOR_NOW: '2026-12-11T10:36:30Z'};
  assert.doesNotMatch(run(root, ['hook', 'prompt'], JSON.stringify({prompt: '<cross-session-message from-session="s1">CV3 to lead: save fixed in 1.3.2.</cross-session-message>'}), at).stdout, /KNOWN ON THIS/);
  assert.doesNotMatch(run(root, ['hook', 'prompt'], JSON.stringify({prompt: 'what time is it in Perth'}), at).stdout, /KNOWN ON THIS/);
});
