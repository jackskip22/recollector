import {strict as assert} from 'node:assert';
import {execFileSync} from 'node:child_process';
import {mkdirSync, mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {describe, it} from 'node:test';
import {nowInZone} from './core.mjs';
import {progressMs, unpushedLines} from './brief.mjs';

const cfg = {timezone: 'UTC', tzLabel: 'UTC', raw: {}};
const now = nowInZone(cfg, new Date('2026-12-18T12:00:00Z'));
const item = (id, o) => ({id, title: id, status: 'open', holder: '', updated: '2026-12-18 11:00 UTC', tags: [], order: 999999, body: '', ...o});
const word = t => s => s.includes(t);

describe('recall: no work is lost', () => {
  it('counts a hand-on as no progress', () => {
    const log = '## Log\n\n- 2026-12-16 01:00 UTC: status -> returned and filed\n- 2026-12-18 10:00 UTC: holder H2 -> H3 (session_x): H2 is out\n';
    const w = item('rewrite', {status: 'returned and filed', holder: 'H3', updated: '2026-12-18 10:00 UTC', body: log});
    assert.equal(progressMs(w, cfg, now), Date.parse('2026-12-16T01:00:00Z'));
  });

});

it('records committed here and never pushed are named once they are half an hour old', () => {
  const base = mkdtempSync(join(tmpdir(), 'unpushed-')), bare = join(base, 'bare'), clone = join(base, 'clone');
  const g = (cwd, ...a) => execFileSync('git', a, {cwd, encoding: 'utf8', env: {...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t'}});
  g(base, 'init', '-q', '--bare', bare); g(base, 'clone', '-q', bare, clone);
  writeFileSync(join(clone, 'a'), '1'); g(clone, 'add', 'a'); g(clone, 'commit', '-q', '-m', 'a'); g(clone, 'push', '-q', 'origin', 'HEAD');
  g(clone, 'branch', '-q', '--set-upstream-to', `origin/${g(clone, 'rev-parse', '--abbrev-ref', 'HEAD').trim()}`);
  const cfg = {raw: {recordsPush: 'records-push.sh'}};
  assert.deepEqual(unpushedLines(clone, cfg), []);
  writeFileSync(join(clone, 'b'), '2'); g(clone, 'add', 'b'); g(clone, 'commit', '-q', '-m', 'b');
  assert.deepEqual(unpushedLines(clone, cfg), [], 'a fresh commit is not yet a loss');
  const [line] = unpushedLines(clone, cfg, Date.now() + 45 * 60000);
  assert.match(line, /RECORDS NOT PUSHED: 1 commit here that origin\/\S+ lacks, the oldest 4\d minutes old\. .*: records-push\.sh$/);
  g(clone, 'push', '-q', 'origin', 'HEAD'); mkdirSync(join(clone, 'records/words'), {recursive: true}); writeFileSync(join(clone, 'records/words/today.md'), 'what they said\n');
  const plain = {recordsDir: 'records', raw: {}};
  assert.deepEqual(unpushedLines(clone, plain), []);
  assert.match(unpushedLines(clone, plain, Date.now() + 45 * 60000).join('\n'), /^RECORDS IN NO COMMIT: 1 file, the oldest 4\d minutes old\. They are on this machine alone: recollector sync$/);
});
