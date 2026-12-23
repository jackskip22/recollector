import {execFileSync} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {hasGitRemote} from './core.mjs';

const sleepSync = ms => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

export function git(root, args, opts = {}) {
  return execFileSync('git', ['-c', 'core.quotepath=false', '-C', root, ...args], {
    encoding: 'utf8', maxBuffer: 1 << 25, stdio: ['pipe', 'pipe', 'pipe'], ...opts,
  });
}

export function tryGit(root, args, opts = {}) {
  try { return {ok: true, out: git(root, args, opts)}; }
  catch (err) { return {ok: false, out: String(err.stdout || ''), err: String(err.stderr || err.message || '')}; }
}

export function localRef(root, remote, branch) {
  for (const ref of [`refs/remotes/${remote}/${branch}`, `refs/heads/${branch}`]) if (tryGit(root, ['rev-parse', '--verify', ref]).ok) return ref;
  return null;
}

let hung = false;
export function askRemote(root, args, timeout = 20000) {
  const began = Date.now(), most = hung ? Math.min(3000, timeout) : timeout, got = tryGit(root, args, {timeout: most});
  if (!got.ok && Date.now() - began >= most) hung = true;
  return got;
}
export function fetchRef(root, remote, branch, timeout = 20000, missed = () => {}) {
  if (!hasGitRemote(root, remote)) return tryGit(root, ['rev-parse', '--verify', `refs/heads/${branch}`]).ok ? `refs/heads/${branch}` : null;
  const got = askRemote(root, ['fetch', '-q', remote, `+${branch}:refs/remotes/${remote}/${branch}`], timeout);
  if (got.ok) return `refs/remotes/${remote}/${branch}`;
  if (!/couldn't find remote ref/i.test(got.err)) missed();
  return localRef(root, remote, branch);
}

function commitEnv(root, baseEnv, authorHint) {
  const env = {...baseEnv}, name = tryGit(root, ['config', 'user.name']), mail = tryGit(root, ['config', 'user.email']);
  const id = String(authorHint || 'agent').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'agent';
  for (const who of ['AUTHOR', 'COMMITTER']) {
    env[`GIT_${who}_NAME`] ||= (name.ok && name.out.trim()) || authorHint || 'recollector';
    env[`GIT_${who}_EMAIL`] ||= (mail.ok && mail.out.trim()) || `${id}@recollector.local`;
  }
  return env;
}

export function commitToBranch(root, remote, branch, message, change, {author = 'agent', fail = m => { throw Object.assign(new Error(m), {unreached: true}); }} = {}) {
  const useRemote = hasGitRemote(root, remote), tries = 12, own = randomUUID();
  for (let attempt = 1; ; attempt++) {
    const parentRef = fetchRef(root, remote, branch), parentSha = parentRef ? git(root, ['rev-parse', parentRef]).trim() : null;
    const scratch = mkdtempSync(join(tmpdir(), 'recollector-branch-')), env = commitEnv(root, {...process.env, GIT_INDEX_FILE: join(scratch, 'index')}, author);
    try {
      if (parentSha) git(root, ['read-tree', parentSha], {env});
      const result = change({env, parentSha});
      if (result && typeof result === 'object' && result.skip) return {commitSha: null, result: result.value};
      const tree = git(root, ['write-tree'], {env}).trim(), commitSha = git(root, ['commit-tree', tree, '-m', message, '-m', own, ...(parentSha ? ['-p', parentSha] : [])], {env}).trim();
      const put = useRemote ? askRemote(root, ['push', '-q', '--no-verify', remote, `${commitSha}:refs/heads/${branch}`]) : tryGit(root, ['update-ref', `refs/heads/${branch}`, commitSha, parentSha || '']);
      if (put.ok) { if (useRemote) tryGit(root, ['update-ref', `refs/remotes/${remote}/${branch}`, commitSha]); return {commitSha, result}; }
      if (hung || attempt >= (useRemote && !/rejected|fetch first|non-fast-forward|lock|stale info|failed to update ref/i.test(put.err) ? 3 : tries)) return fail(`${useRemote ? `push to ${remote}/${branch}` : `write to ${branch}`} failed after ${attempt} attempts: ${put.err.trim()}`);
      sleepSync(attempt * 50 + Math.floor(Math.random() * 40));
    } finally { rmSync(scratch, {recursive: true, force: true}); }
  }
}

export function putFile(root, env, path, content) {
  const blob = git(root, ['hash-object', '-w', '--stdin'], {input: content}).trim();
  git(root, ['update-index', '--add', '--cacheinfo', `100644,${blob},${path}`], {env});
}
