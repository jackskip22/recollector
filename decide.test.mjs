import {test} from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {mkdtempSync, readdirSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname, join, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';

const TOOL = resolve(dirname(fileURLToPath(import.meta.url)), 'recollector.mjs');
function project(t) {
  const root = mkdtempSync(join(tmpdir(), 'recollector-decide-'));
  t.after(() => rmSync(root, {recursive: true, force: true}));
  const run = (args, input = '') => {
    const res = spawnSync(process.execPath, [TOOL, '--root', root, ...args], {cwd: root, encoding: 'utf8', input});
    assert.equal(res.status, 0, res.stderr);
    return res.stdout;
  };
  spawnSync('git', ['init', '-q'], {cwd: root});
  run(['init']);
  const word = q => /recorded (\S+)/.exec(run(['save', '--source=prompt', q]))[1];
  return {root, run, word};
}

test('decide shows their words newest first, flags what does not cite the newest, and shows a clash together', t => {
  const {run, word} = project(t);
  const older = word('make GitHub sync and the other sync options free on Android, same as on the website');
  run(['decide', 'Sync options are all free on Android, as on the website', '--name', 'sync-free', '--words', older]);
  run(['decide', 'Google Drive sync on Android is a paid option, bought in the Pro tier', '--name', 'drive-paid']);
  const newer = word('You are telling me every sync option is free on Android and you are wrong. Google Drive sync will be paid.');
  const out = run(['decide', 'Every sync option is free on Android', '--name', 'every-sync-free']);
  const words = out.slice(out.indexOf('THEIR WORDS ON THIS'));
  assert.ok(words.indexOf(newer) >= 0 && words.indexOf(newer) < words.indexOf(older), out);
  assert.match(out, new RegExp(`This decision does not cite the newest word on it: ${newer}`));
  assert.match(out, /- Sync options are all free[^\n]*\[sync-free\]\n {4}does not cite the newest word on this/);
  assert.match(out, /MAY NOT BOTH HOLD:\n- Every sync option is free[^\n]*\n- Google Drive sync on Android is a paid option/);
  assert.ok(out.indexOf('THEIR WORDS ON THIS') < out.indexOf('decided every-sync-free'));
});

test('a reminder comes once a session, one line, and only when most of a title sits together', t => {
  const {run} = project(t);
  run(['decide', 'The website page for photo conversion has no theme switch and no info button', '--name', 'no-theme-switch']);
  const send = (message, session_id) => run(['hook', 'history'], JSON.stringify({tool_name: 'mcp__claude-code-remote__send_message', tool_input: {message}, session_id}));
  assert.equal(send('The website build is green.\nLater, check the photo tests.\n\nSeparately: switch the theme of your report.', 's1'), '');
  const hit = 'Add a theme switch and an info button to the website page for photo conversion.';
  assert.match(send(hit, 's1'), /DECIDED BEFORE: [^\n]*\[no-theme-switch\]/);
  assert.equal(send(hit, 's1'), '');
  assert.match(send(hit, 's2'), /DECIDED BEFORE/);
});

test('sync --local writes the views and nothing else: a records push never deletes or archives a record', t => {
  const {root, run} = project(t);
  run(['item', 'open', 'A finished job', '--holder', 'sam', '--tags', 'group']);
  run(['item', 'done', 'a-finished-job', '--outcome', 'landed']);
  run(['decide', 'The first rule', '--name', 'first-rule']);
  run(['decide', 'The second rule', '--name', 'second-rule', '--supersedes', 'first-rule']);
  const records = () => readdirSync(join(root, 'records'), {recursive: true}).filter(f => /\.(?:md|tsv)$/.test(f)).sort();
  const before = records();
  run(['sync', '--local']);
  assert.deepEqual(records(), before);
  run(['sync', '--tidy']);
  assert.ok(!records().includes(join('work', 'a-finished-job.md')), 'tidy is what removes a closed item');
});
