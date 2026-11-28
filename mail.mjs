// mail.mjs: optional Git-plumbing mail add-on for recollector (Node 22, zero dependencies, MIT).
// Never loaded unless records/config.json enables mail ({ "mail": { "enabled": true } }).
//
// Commands:
//   recollector mail send <to> <file> [subject] [--from <sender>]
//   recollector mail list <name> [--since <stamp>] [--all]
//   recollector mail read <path>
//   recollector mail done <path>
//
// Stores messages on an orphan Git branch (default "mail") under <folder>/<agent>/<UTC>-<from>-<topic>.md
// using Git plumbing with a temporary index (no worktree touched, push retried on races).

import {execFileSync} from 'node:child_process';
import {mkdtempSync, readFileSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';

function fail(msg) {
  console.error(`recollector mail: ${msg}`);
  process.exit(1);
}

function slug(s, maxLen = 48) {
  return String(s || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, maxLen)
    .replace(/-+$/g, '') || 'note';
}

function utcStamp(date = new Date()) {
  const p = n => String(n).padStart(2, '0');
  return `${date.getUTCFullYear()}${p(date.getUTCMonth() + 1)}${p(date.getUTCDate())}T${p(date.getUTCHours())}${p(date.getUTCMinutes())}${p(date.getUTCSeconds())}Z`;
}

function git(root, args, opts = {}) {
  return execFileSync('git', ['-C', root, ...args], {
    encoding: 'utf8',
    maxBuffer: 1 << 25,
    stdio: ['pipe', 'pipe', 'pipe'],
    ...opts,
  });
}

function tryGit(root, args, opts = {}) {
  try {
    return {ok: true, out: git(root, args, opts)};
  } catch (err) {
    return {ok: false, out: String(err.stdout || ''), err: String(err.stderr || err.message || '')};
  }
}

function hasRemote(root, remote) {
  const r = tryGit(root, ['remote', 'get-url', remote]);
  return r.ok && Boolean(r.out.trim());
}

function fetchMailRef(root, remote, branch) {
  if (hasRemote(root, remote)) {
    const f = tryGit(root, ['fetch', '-q', remote, branch]);
    if (f.ok) return 'FETCH_HEAD';
    return null;
  }
  const local = tryGit(root, ['rev-parse', '--verify', `refs/heads/${branch}`]);
  return local.ok ? `refs/heads/${branch}` : null;
}

function sleepSync(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

function defaultSender(root) {
  if (process.env.RECOLLECTOR_FROM) return slug(process.env.RECOLLECTOR_FROM, 24);
  const cfg = tryGit(root, ['config', 'user.name']);
  if (cfg.ok && cfg.out.trim()) return slug(cfg.out.trim(), 24);
  return 'agent';
}

function commitWithPlumbing(root, remote, branch, message, mutateIndex) {
  const useRemote = hasRemote(root, remote);
  const maxTries = useRemote ? 8 : 1;

  for (let attempt = 1; attempt <= maxTries; attempt++) {
    const parentRef = fetchMailRef(root, remote, branch);
    const parentSha = parentRef ? git(root, ['rev-parse', parentRef]).trim() : null;

    const scratch = mkdtempSync(join(tmpdir(), 'recollector-mail-'));
    const indexPath = join(scratch, 'index');
    const env = {...process.env, GIT_INDEX_FILE: indexPath};
    let result;
    try {
      if (parentSha) git(root, ['read-tree', parentSha], {env});
      result = mutateIndex({env, parentSha});
      const tree = git(root, ['write-tree'], {env}).trim();
      const commitArgs = ['commit-tree', tree, '-m', message];
      if (parentSha) commitArgs.push('-p', parentSha);
      const commitSha = git(root, commitArgs).trim();

      if (useRemote) {
        const pushRes = tryGit(root, ['push', '-q', remote, `${commitSha}:refs/heads/${branch}`]);
        if (pushRes.ok) return {commitSha, result};
        if (attempt < maxTries) { sleepSync(attempt * 100); continue; }
        fail(`push to ${remote}/${branch} failed after ${maxTries} attempts: ${pushRes.err.trim()}`);
      } else {
        git(root, ['update-ref', `refs/heads/${branch}`, commitSha]);
        return {commitSha, result};
      }
    } finally {
      rmSync(scratch, {recursive: true, force: true});
    }
  }
  fail('mail commit failed');
}

function parseMailArgs(argv) {
  const flags = {};
  const pos = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--')) {
      const eq = a.indexOf('=');
      if (eq > 0) flags[a.slice(2, eq)] = a.slice(eq + 1);
      else if (a === '--all' || i + 1 >= argv.length || argv[i + 1].startsWith('--')) flags[a.slice(2)] = true;
      else flags[a.slice(2)] = argv[++i];
    } else {
      pos.push(a);
    }
  }
  return {flags, pos};
}

function cmdSend(root, mailCfg, flags, pos) {
  const [toRaw, fileArg, ...subjectParts] = pos;
  if (!toRaw || !fileArg) fail('usage: recollector mail send <to> <file> [subject] [--from <sender>]');
  const to = slug(toRaw, 48);
  const from = flags.from ? slug(flags.from, 24) : defaultSender(root);
  const subject = subjectParts.join(' ').trim() || (fileArg === '-' ? 'message' : fileArg.split('/').pop().replace(/\.md$/i, ''));
  const topic = slug(subject, 48);
  const content = fileArg === '-' ? readFileSync(0) : readFileSync(fileArg);

  const stamp = utcStamp();
  const folder = (mailCfg.folder || 'mail').replace(/^\/+|\/+$/g, '');
  const remote = mailCfg.remote || 'origin';
  const branch = mailCfg.branch || 'mail';

  const {commitSha, result: destPath} = commitWithPlumbing(
    root, remote, branch, `mail: ${from} -> ${to} (${topic})`,
    ({env}) => {
      const existing = new Set(
        tryGit(root, ['ls-files'], {env}).out.split('\n').map(s => s.trim()).filter(Boolean),
      );
      let path = `${folder}/${to}/${stamp}-${from}-${topic}.md`;
      let n = 2;
      while (existing.has(path)) path = `${folder}/${to}/${stamp}-${from}-${topic}-${n++}.md`;
      const blob = git(root, ['hash-object', '-w', '--stdin'], {input: content}).trim();
      git(root, ['update-index', '--add', '--cacheinfo', `100644,${blob},${path}`], {env});
      return path;
    },
  );
  console.log(`sent ${destPath} (${commitSha.slice(0, 10)} on ${branch})`);
}

function cmdList(root, mailCfg, flags, pos) {
  const [nameRaw] = pos;
  if (!nameRaw) fail('usage: recollector mail list <name> [--since <stamp>] [--all]');
  const name = slug(nameRaw, 48);
  const folder = (mailCfg.folder || 'mail').replace(/^\/+|\/+$/g, '');
  const remote = mailCfg.remote || 'origin';
  const branch = mailCfg.branch || 'mail';
  const includeDone = Boolean(flags.all);
  const since = flags.since ? String(flags.since).trim() : '';

  const ref = fetchMailRef(root, remote, branch);
  if (!ref) { console.log('(no mail)'); return; }

  const prefix = `${folder}/${name}/`;
  const donePrefix = `${folder}/${name}/done/`;
  const listed = tryGit(root, ['ls-tree', '-r', '--name-only', ref, '--', prefix]);
  if (!listed.ok || !listed.out.trim()) { console.log('(no mail)'); return; }

  const files = listed.out
    .split('\n')
    .map(s => s.trim())
    .filter(Boolean)
    .filter(p => includeDone || !p.startsWith(donePrefix))
    .filter(p => {
      if (!since) return true;
      const base = p.split('/').pop();
      return base >= since;
    })
    .sort((a, b) => b.split('/').pop().localeCompare(a.split('/').pop()));

  if (!files.length) { console.log('(no mail)'); return; }
  for (const f of files) console.log(f);
}

function cmdRead(root, mailCfg, pos) {
  const [mailPath] = pos;
  if (!mailPath) fail('usage: recollector mail read <path>');
  const remote = mailCfg.remote || 'origin';
  const branch = mailCfg.branch || 'mail';
  const ref = fetchMailRef(root, remote, branch);
  if (!ref) fail(`mail branch "${branch}" does not exist yet`);
  const res = tryGit(root, ['show', `${ref}:${mailPath}`]);
  if (!res.ok) fail(`message not found: ${mailPath}`);
  process.stdout.write(res.out);
}

function cmdDone(root, mailCfg, pos) {
  const [mailPath] = pos;
  if (!mailPath) fail('usage: recollector mail done <path>');
  const folder = (mailCfg.folder || 'mail').replace(/^\/+|\/+$/g, '');
  const remote = mailCfg.remote || 'origin';
  const branch = mailCfg.branch || 'mail';

  const parts = mailPath.split('/');
  if (parts.length < 3 || parts[0] !== folder) {
    fail(`expected path under ${folder}/<name>/<file>: ${mailPath}`);
  }
  if (parts[2] === 'done') fail(`message is already in done/: ${mailPath}`);
  const destPath = `${parts[0]}/${parts[1]}/done/${parts.slice(2).join('/')}`;

  const {commitSha} = commitWithPlumbing(
    root, remote, branch, `mail done: ${mailPath}`,
    ({env, parentSha}) => {
      if (!parentSha) fail(`mail branch "${branch}" does not exist yet`);
      const entry = tryGit(root, ['ls-tree', parentSha, '--', mailPath]);
      const m = /^(\d{6}) blob ([a-f0-9]{40})\t/.exec(entry.out.trim());
      if (!m) fail(`message not found: ${mailPath}`);
      git(root, ['update-index', '--force-remove', '--', mailPath], {env});
      git(root, ['update-index', '--add', '--cacheinfo', `${m[1]},${m[2]},${destPath}`], {env});
      return destPath;
    },
  );
  console.log(`moved ${mailPath} -> ${destPath} (${commitSha.slice(0, 10)} on ${branch})`);
}

export function runMail(root, mailCfg, argv) {
  const {flags, pos} = parseMailArgs(argv);
  const sub = pos[0];
  const rest = pos.slice(1);
  switch (sub) {
    case 'send': return cmdSend(root, mailCfg, flags, rest);
    case 'list': return cmdList(root, mailCfg, flags, rest);
    case 'read': return cmdRead(root, mailCfg, rest);
    case 'done': return cmdDone(root, mailCfg, rest);
    default: fail('usage: recollector mail <send|list|read|done> ...');
  }
}
