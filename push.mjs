import {spawnSync} from 'node:child_process';
import {existsSync} from 'node:fs';
import {join} from 'node:path';
import {ensureMergeDriver} from './merge-item.mjs';

const git = (root, args) => spawnSync('git', ['-C', root, ...args], {encoding: 'utf8'});
const sleep = ms => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

export function pushRecords(root, cfg, {message = 'Records: kept as written', tries = 3, pauseMs = 3000, remote = 'origin'} = {}) {
  ensureMergeDriver(root);
  const conflicted = () => git(root, ['diff', '--name-only', '--diff-filter=U']).stdout.trim();
  if (conflicted()) return {ok: false, why: `a merge is unfinished in ${conflicted().split('\n').join(', ')}: resolve it, then push again`};
  const branch = git(root, ['symbolic-ref', '-q', '--short', 'HEAD']).stdout.trim();
  if (!branch) return {ok: false, why: 'not on a branch'};
  const paths = [cfg.recordsDir, 'HANDOFF.md', ...cfg.views.map(v => v.path)].filter(p => existsSync(join(root, p)));
  const marked = git(root, ['grep', '--untracked', '-l', '-E', '^(<<<<<<<|>>>>>>>)( |$)', '--', ...paths]).stdout.trim();
  if (marked) return {ok: false, why: `conflict markers in ${marked.split('\n').join(', ')}: resolve them, then push again`};
  git(root, ['add', '-A', '--', ...paths, `:(exclude)${cfg.recordsDir}/.recollector-lock`]);
  const staged = git(root, ['diff', '--cached', '--quiet']).status !== 0;
  if (staged && git(root, ['commit', '-q', '-m', message]).status !== 0) return {ok: false, why: 'the commit failed'};
  for (let i = 1; i <= tries; i++) {
    const ref = `refs/remotes/${remote}/${branch}`, fetched = git(root, ['fetch', '-q', remote, `+${branch}:${ref}`]);
    if (fetched.status === 0) {
      const merged = git(root, ['merge', '-q', '--no-edit', ref]);
      if (merged.status !== 0) {
        const files = conflicted();
        if (files) return {ok: false, why: `the merge stopped on ${files.split('\n').join(', ')}: resolve, commit, then push again`};
        return {ok: false, why: `the merge failed: ${(merged.stderr || merged.stdout).trim().split('\n')[0]}`};
      }
    }
    if (git(root, ['push', '-q', remote, `HEAD:${branch}`]).status === 0) return {ok: true, committed: staged, branch};
    if (i < tries) sleep(pauseMs * i);
  }
  return {ok: false, why: `the push to ${remote}/${branch} was refused ${tries} times: run push again`};
}

export function cmdPush(root, cfg, flags) {
  const res = pushRecords(root, cfg, {message: typeof flags.m === 'string' ? flags.m : typeof flags.message === 'string' ? flags.message : undefined});
  if (!res.ok) { console.error(`push: ${res.why}`); process.exitCode = 1; return; }
  console.log(`pushed the records to ${res.branch}${res.committed ? '' : ' (nothing new to commit)'}`);
}
