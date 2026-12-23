import {test} from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname, join, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';

const TOOL = resolve(dirname(fileURLToPath(import.meta.url)), 'recollector.mjs');

test('the board names a waiting branch and the check a decision behind their words, and neither when there is nothing', t => {
  const root = mkdtempSync(join(tmpdir(), 'recollector-waiting-'));
  t.after(() => rmSync(root, {recursive: true, force: true}));
  const run = args => {
    const res = spawnSync(process.execPath, [TOOL, '--root', root, ...args], {cwd: root, encoding: 'utf8', input: ''});
    assert.equal(res.status, 0, res.stderr);
    return res.stdout;
  };
  spawnSync('git', ['init', '-q'], {cwd: root});
  run(['init']);
  const word = q => /recorded (\S+)/.exec(run(['save', '--source=prompt', q]))[1];
  run(['decide', 'Google Drive sync on Android is a paid option bought in the Pro tier', '--name', 'drive-paid']);
  const HEADS = /BRANCHES NOBODY|they spoke of it again/;
  assert.doesNotMatch(run(['board']) + run(['check']), HEADS);

  const said = word('Google Drive sync on Android is not a paid option, nothing bought in any Pro tier');
  writeFileSync(join(root, '.git', 'recollector-reconcile.json'), JSON.stringify({done: [], unfolded: [{branch: 'task/returned-fix', commits: 1, holders: []}], ideas: [], replaced: [], links: []}));

  const out = run(['board']);
  assert.match(out, /^BRANCHES NOBODY MERGED OR ANSWERED \(1\): task\/returned-fix\. recollector reconcile$/m);
  assert.match(run(['check']), new RegExp(`decision drive-paid: they spoke of it again and it does not cite it \\(${said}\\)`));
});
