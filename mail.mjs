
import {execFileSync, spawnSync} from 'node:child_process';
import {existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';

function fail(msg, code = 1) {
  console.error(`recollector mail: ${msg}`);
  process.exit(code);
}

function toPosix(p) {
  return String(p || '').replace(/\\/g, '/');
}

function safeSlice(str, maxLen) {
  if (str.length <= maxLen) return str;
  let end = maxLen;
  const code = str.charCodeAt(end - 1);
  if (code >= 0xD800 && code <= 0xDBFF) end--;
  return str.slice(0, end);
}

function slug(s, maxLen = 48) {
  return safeSlice(
    String(s || '')
      .normalize('NFC')
      .toLowerCase()
      .replace(/['"`’‘“”]/g, '')
      .replace(/[^\p{L}\p{M}\p{N}]+/gu, '-')
      .replace(/^-+|-+$/g, ''),
    maxLen,
  ).replace(/-+$/g, '') || 'note';
}

function utcStamp(date = new Date()) {
  const p = n => String(n).padStart(2, '0');
  return `${date.getUTCFullYear()}${p(date.getUTCMonth() + 1)}${p(date.getUTCDate())}T${p(date.getUTCHours())}${p(date.getUTCMinutes())}${p(date.getUTCSeconds())}Z`;
}

function mailSettings(mailCfg = {}) {
  return {
    folder: toPosix(mailCfg.folder || 'mail').replace(/^\/+|\/+$/g, ''),
    remote: mailCfg.remote || 'origin',
    branch: mailCfg.branch || 'mail',
    alarmFraction: typeof mailCfg.alarmFraction === 'number' ? mailCfg.alarmFraction : 0.25,
    alarmMaxFiles: typeof mailCfg.alarmMaxFiles === 'number' ? mailCfg.alarmMaxFiles : 20,
  };
}

function git(root, args, opts = {}) {
  return execFileSync('git', ['-c', 'core.quotepath=false', '-C', root, ...args], {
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

function ensureGitRepo(root) {
  const r = tryGit(root, ['rev-parse', '--git-dir']);
  if (!r.ok) fail(`not a Git repository: ${root} (run "git init" first)`);
}

function hasRemote(root, remote) {
  const r = tryGit(root, ['remote', 'get-url', remote]);
  return r.ok && Boolean(r.out.trim());
}

function localMailRef(root, remote, branch) {
  for (const candidate of [`refs/remotes/${remote}/${branch}`, `refs/heads/${branch}`]) {
    if (tryGit(root, ['rev-parse', '--verify', candidate]).ok) return candidate;
  }
  return null;
}

function fetchMailRef(root, remote, branch) {
  if (hasRemote(root, remote)) {
    const f = tryGit(root, ['fetch', '-q', remote, `+${branch}:refs/remotes/${remote}/${branch}`]);
    if (f.ok) return `refs/remotes/${remote}/${branch}`;
    const f2 = tryGit(root, ['fetch', '-q', remote, branch]);
    if (f2.ok) return 'FETCH_HEAD';
    return localMailRef(root, remote, branch);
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

function buildCommitEnv(root, baseEnv, authorHint = 'agent') {
  const env = {...baseEnv};
  if (!env.GIT_AUTHOR_NAME || !env.GIT_COMMITTER_NAME) {
    const cfgName = tryGit(root, ['config', 'user.name']);
    const name = (cfgName.ok && cfgName.out.trim()) || authorHint || 'recollector';
    if (!env.GIT_AUTHOR_NAME) env.GIT_AUTHOR_NAME = name;
    if (!env.GIT_COMMITTER_NAME) env.GIT_COMMITTER_NAME = name;
  }
  if (!env.GIT_AUTHOR_EMAIL || !env.GIT_COMMITTER_EMAIL) {
    const cfgEmail = tryGit(root, ['config', 'user.email']);
    const asciiId = String(authorHint || 'agent').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'agent';
    const email = (cfgEmail.ok && cfgEmail.out.trim()) || `${asciiId}@recollector.local`;
    if (!env.GIT_AUTHOR_EMAIL) env.GIT_AUTHOR_EMAIL = email;
    if (!env.GIT_COMMITTER_EMAIL) env.GIT_COMMITTER_EMAIL = email;
  }
  return env;
}

function isMailMessagePath(filePath, folder) {
  if (!filePath.startsWith(`${folder}/`)) return false;
  if (filePath === `${folder}/CLEANUPS.md`) return false;
  if (filePath === `${folder}/ALERT.md` || filePath.endsWith('/ALERT.md')) return false;
  return true;
}

function parseMailStampMs(filename) {
  const m = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})?Z/.exec(filename);
  if (!m) return null;
  return Date.UTC(
    Number(m[1]), Number(m[2]) - 1, Number(m[3]),
    Number(m[4]), Number(m[5]), Number(m[6] || '0'),
  );
}

function commitWithPlumbing(root, remote, branch, message, mutateIndex, authorHint = 'agent') {
  const useRemote = hasRemote(root, remote);
  const maxTries = 12;

  for (let attempt = 1; attempt <= maxTries; attempt++) {
    const parentRef = fetchMailRef(root, remote, branch);
    const parentSha = parentRef ? git(root, ['rev-parse', parentRef]).trim() : null;

    const scratch = mkdtempSync(join(tmpdir(), 'recollector-mail-'));
    const indexPath = join(scratch, 'index');
    const env = buildCommitEnv(root, {...process.env, GIT_INDEX_FILE: indexPath}, authorHint);
    let result;
    try {
      if (parentSha) git(root, ['read-tree', parentSha], {env});
      result = mutateIndex({env, parentSha});
      if (result && typeof result === 'object' && result.skip) {
        return {commitSha: null, result: result.value};
      }
      const tree = git(root, ['write-tree'], {env}).trim();
      const commitArgs = ['commit-tree', tree, '-m', message];
      if (parentSha) commitArgs.push('-p', parentSha);
      const commitSha = git(root, commitArgs, {env}).trim();

      if (useRemote) {
        const pushRes = tryGit(root, ['push', '-q', remote, `${commitSha}:refs/heads/${branch}`]);
        if (pushRes.ok) {
          tryGit(root, ['update-ref', `refs/remotes/${remote}/${branch}`, commitSha]);
          return {commitSha, result};
        }
        if (attempt < maxTries) {
          sleepSync(attempt * 50 + Math.floor(Math.random() * 40));
          continue;
        }
        fail(`push to ${remote}/${branch} failed after ${maxTries} attempts: ${pushRes.err.trim()}`);
      } else {
        const expectedOld = parentSha || '';
        const updRes = tryGit(root, ['update-ref', `refs/heads/${branch}`, commitSha, expectedOld]);
        if (updRes.ok) {
          return {commitSha, result};
        }
        if (attempt < maxTries) {
          sleepSync(attempt * 20 + Math.floor(Math.random() * 25));
          continue;
        }
        fail(`concurrent update to ${branch} failed after ${maxTries} attempts: ${updRes.err.trim()}`);
      }
    } finally {
      rmSync(scratch, {recursive: true, force: true});
    }
  }
  fail('mail commit failed');
}

function appendCleanupsLine(root, env, parentSha, folder, line) {
  const cleanupsPath = `${folder}/CLEANUPS.md`;
  let prev = '';
  if (parentSha) {
    const shown = tryGit(root, ['show', `${parentSha}:${cleanupsPath}`]);
    if (shown.ok) prev = shown.out.replace(/\r\n/g, '\n');
  }
  const base = prev
    ? prev.replace(/\n*$/, '\n')
    : '# Mail cleanups\n\nIntentional cleanups and restores logged in the same commit as the change.\n\n';
  const next = base + line + '\n';
  const blob = git(root, ['hash-object', '-w', '--stdin'], {input: next}).trim();
  git(root, ['update-index', '--add', '--cacheinfo', `100644,${blob},${cleanupsPath}`], {env});
  return cleanupsPath;
}

export function checkMailAlerts(root, mailCfg, opts = {}) {
  const {folder, remote, branch, alarmFraction, alarmMaxFiles} = mailSettings(mailCfg);
  const limit = opts.limit || 50;
  const ref = opts.fetch === false
    ? localMailRef(root, remote, branch)
    : fetchMailRef(root, remote, branch);
  if (!ref) return {checked: 0, alerts: [], ref: null};

  const restoredShas = new Set();
  const cleanupsPath = `${folder}/CLEANUPS.md`;
  const cleanupsShow = tryGit(root, ['show', `${ref}:${cleanupsPath}`]);
  if (cleanupsShow.ok) {
    const re = /\brestored:\s*([a-f0-9]{7,40})\b/gi;
    let m;
    while ((m = re.exec(cleanupsShow.out))) restoredShas.add(m[1].toLowerCase());
  }

  const logRes = tryGit(root, [
    'log', '-n', String(limit), '--first-parent', '-m', '-M', '--raw', '--no-abbrev',
    '--format=__COMMIT__\t%H\t%P\t%an\t%aI\t%s', ref, '--', `${folder}/`,
  ]);
  if (!logRes.ok || !logRes.out.trim()) return {checked: 0, alerts: [], ref};

  const commits = [];
  let cur = null;
  for (const rawLine of logRes.out.split('\n')) {
    const line = rawLine.replace(/\r$/, '');
    if (line.startsWith('__COMMIT__\t')) {
      const [, sha, parents, author, date, ...subj] = line.split('\t');
      const parentSha = (parents || '').trim().split(/\s+/).filter(Boolean)[0] || '';
      cur = {sha, parentSha, author, date, subject: subj.join('\t'), touchedCleanups: false, deleted: []};
      commits.push(cur);
      continue;
    }
    if (!cur || !line.startsWith(':')) continue;
    const cols = line.split('\t');
    const metaTokens = (cols[0] || '').trim().split(/\s+/);
    const st = metaTokens[4] || '';
    const p1 = cols[1] || '';
    const p2 = cols[2] || '';
    if (p1 === cleanupsPath || p2 === cleanupsPath) {
      cur.touchedCleanups = true;
      continue;
    }
    if (st === 'D' && isMailMessagePath(p1, folder)) {
      cur.deleted.push(p1);
    }
  }

  const alerts = [];
  for (const c of commits) {
    if (!c.parentSha || c.touchedCleanups || c.deleted.length === 0) continue;
    const shaLow = c.sha.toLowerCase();
    if ([...restoredShas].some(r => shaLow.startsWith(r) || r.startsWith(shaLow))) continue;

    const prevTree = tryGit(root, ['ls-tree', '-r', '--name-only', c.parentSha, '--', `${folder}/`]);
    const prevFiles = prevTree.ok
      ? prevTree.out.split('\n').map(s => s.trim()).filter(p => isMailMessagePath(p, folder))
      : [];
    const prevCount = prevFiles.length;
    if (prevCount === 0) continue;

    const threshold = Math.min(alarmMaxFiles, Math.floor(prevCount * alarmFraction));
    if (c.deleted.length > threshold) {
      alerts.push({
        commit: c.sha,
        parent: c.parentSha,
        author: c.author,
        date: c.date,
        subject: c.subject,
        prevCount,
        deletedCount: c.deleted.length,
        threshold,
        deleted: c.deleted,
      });
    }
  }
  return {checked: commits.length, alerts, ref};
}

export function teamBoxes(root, mailCfg, {nowMs = Date.now(), fetch = false} = {}) {
  const s = mailSettings(mailCfg), inbox = mailCfg.inbox || 'lead', activeHours = mailCfg.activeHours ?? 48;
  const ref = fetch ? fetchMailRef(root, s.remote, s.branch) : localMailRef(root, s.remote, s.branch);
  if (!ref) return [];
  const listed = tryGit(root, ['ls-tree', '-r', '--name-only', ref, '--', `${s.folder}/`]);
  if (!listed.ok) return [];
  const files = [];
  for (const p of listed.out.split('\n')) {
    if (!isMailMessagePath(p, s.folder)) continue;
    const parts = p.slice(s.folder.length + 1).split('/'), ms = parts.length === 2 ? parseMailStampMs(parts[1]) : null;
    if (ms !== null) files.push({box: parts[0], from: parts[1].replace(/^\d{8}T\d{4,6}Z-/, ''), ms});
  }
  const team = Array.isArray(mailCfg.team) ? new Set(mailCfg.team) : null;
  const boxes = [...new Set(files.map(f => f.box))].filter(b => b !== inbox && b !== 'all' && (!team || team.has(b)));
  const rows = [];
  for (const box of boxes) {
    const lastIn = Math.max(-Infinity, ...files.filter(f => f.box === box && !f.from.startsWith(`${box}-`)).map(f => f.ms));
    const lastOut = Math.max(-Infinity, ...files.filter(f => f.box === inbox && f.from.startsWith(`${box}-`)).map(f => f.ms));
    const last = Math.max(lastIn, lastOut);
    if (!Number.isFinite(last) || nowMs - last > activeHours * 3600000) continue;
    rows.push({box, lastIn: Number.isFinite(lastIn) ? lastIn : null, lastOut: Number.isFinite(lastOut) ? lastOut : null,
      waitingHours: lastOut !== -Infinity && lastOut > lastIn ? (nowMs - lastOut) / 3600000 : 0});
  }
  return rows.sort((a, b) => b.waitingHours - a.waitingHours || a.box.localeCompare(b.box));
}

export function formatMailAlerts(alerts) {
  const lines = [];
  for (const a of alerts) {
    lines.push(
      `ALERT: unrecorded mail wipe in ${a.commit.slice(0, 10)} (${a.date} by ${a.author}) — removed ${a.deletedCount}/${a.prevCount} mail files (threshold > ${a.threshold}) without a CLEANUPS.md line`,
    );
    const sample = a.deleted.slice(0, 5).join(', ') + (a.deleted.length > 5 ? ` (+${a.deleted.length - 5} more)` : '');
    lines.push(`  removed: ${sample}`);
    lines.push(`  restore: recollector mail restore ${a.commit}`);
  }
  return lines;
}

function parseMailArgs(argv) {
  const flags = {};
  const pos = [];
  const boolFlags = new Set(['all', 'done', 'write-alerts', 'help', 'ask']);
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--') { pos.push(...argv.slice(i + 1)); break; }
    if (/^--[A-Za-z0-9_-]+(?:=|$)/.test(a)) {
      const eq = a.indexOf('=');
      if (eq > 0) flags[a.slice(2, eq)] = a.slice(eq + 1);
      else {
        const key = a.slice(2);
        if (boolFlags.has(key) || i + 1 >= argv.length || /^--[A-Za-z0-9_-]+(?:=|$)/.test(argv[i + 1])) flags[key] = true;
        else flags[key] = argv[++i];
      }
    } else {
      pos.push(a);
    }
  }
  return {flags, pos};
}

function recordsConfig(root) {
  try { return JSON.parse(readFileSync(join(root, 'records', 'config.json'), 'utf8')); } catch { return {}; }
}
function headerTime(cfg, date) {
  if (!cfg.timezone) return date.toISOString().replace(/\.\d+Z$/, 'Z');
  const parts = new Intl.DateTimeFormat('en-CA', {timeZone: cfg.timezone, year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', hourCycle: 'h23'}).formatToParts(date);
  const get = type => parts.find(part => part.type === type)?.value;
  return `${get('year')}-${get('month')}-${get('day')} ${get('hour')}:${get('minute')} ${cfg.tzLabel || cfg.timezone}`;
}
function openAsk(root, cfg, to, from, subject, destPath) {
  const lane = Object.entries(cfg.lanes || {}).find(([, value]) => value && value.inbox === to);
  const args = ['--root', root, 'item', 'open', `Ask from ${from}: ${subject}`, '--holder', lane ? String(lane[1].holder || to) : to];
  if (lane) args.push('--lane', lane[0]);
  args.push('--tags', 'job');
  const run = cmd => spawnSync(process.execPath, [process.argv[1], ...cmd], {encoding: 'utf8'});
  const opened = run(args);
  const id = /opened (?:work )?item ([a-z0-9-]+)/.exec(opened.stdout || '')?.[1];
  if (opened.status !== 0 || !id) { console.error(`the ask was sent but no item opened: ${(opened.stderr || opened.stdout || '').trim()}`); return; }
  run(['--root', root, 'item', 'update', id, '--next', `answer ${from}'s ask (${destPath}). Only ${from} closes it`]);
  console.log(`ask opened ${id}${lane ? ` on lane ${lane[0]}` : ''}`);
}

function cmdSend(root, mailCfg, flags, pos) {
  const hasInlineBody = flags.body !== undefined && flags.body !== true;
  let toRaw, fileArg, subjectParts;
  if (hasInlineBody) {
    [toRaw, ...subjectParts] = pos;
    fileArg = null;
  } else {
    [toRaw, fileArg, ...subjectParts] = pos;
  }
  if (!toRaw || (!hasInlineBody && !fileArg)) {
    fail('usage: recollector mail send <to> <file|-> [subject] [--from <sender>] (or pass --body "...")');
  }
  const to = slug(toRaw, 48);
  const from = flags.from ? slug(flags.from, 24) : defaultSender(root);
  const cleanFileBase = fileArg && fileArg !== '-'
    ? toPosix(fileArg).split('/').pop().replace(/\.md$/i, '')
    : 'message';
  const subject = subjectParts.join(' ').trim() || cleanFileBase;
  const topic = slug(subject, 48);

  let content;
  if (hasInlineBody) {
    const text = String(flags.body).replace(/\r\n/g, '\n');
    content = Buffer.from(text.endsWith('\n') ? text : `${text}\n`, 'utf8');
  } else if (fileArg === '-') {
    content = readFileSync(0);
  } else {
    if (!existsSync(fileArg)) fail(`message file not found: ${fileArg}`);
    try { content = readFileSync(fileArg); }
    catch (err) { fail(`cannot read message file "${fileArg}": ${err.message}`); }
  }

  const cfg = recordsConfig(root);
  const ask = flags.ask === true;
  const header = ['---', `from: ${from}`, `to: ${to}`, `sent: ${headerTime(cfg, new Date())}`, `subject: ${subject.replace(/\n/g, ' ')}`]
    .concat(ask ? [`ask: open, only ${from} closes it`] : []).concat(['---', '', '']).join('\n');
  content = Buffer.concat([Buffer.from(header, 'utf8'), content]);

  const stamp = utcStamp();
  const {folder, remote, branch} = mailSettings(mailCfg);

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
    from,
  );
  console.log(`sent ${destPath} (${commitSha.slice(0, 10)} on ${branch})`);
  if (ask) openAsk(root, cfg, to, from, subject, destPath);
}

function cmdList(root, mailCfg, flags, pos) {
  const [nameRaw] = pos;
  if (!nameRaw) fail('usage: recollector mail list <name> [--since <stamp>] [--all]');
  const name = slug(nameRaw, 48);
  const {folder, remote, branch} = mailSettings(mailCfg);
  const includeDone = Boolean(flags.all);
  const since = flags.since ? String(flags.since).trim() : '';

  const alertRes = checkMailAlerts(root, mailCfg, {fetch: true});
  if (alertRes.alerts.length) {
    for (const line of formatMailAlerts(alertRes.alerts)) console.log(line);
  }

  const ref = alertRes.ref || fetchMailRef(root, remote, branch);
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
      if (base === 'ALERT.md') return true;
      return base >= since;
    })
    .sort((a, b) => {
      const aAlert = a.endsWith('/ALERT.md') ? 0 : 1;
      const bAlert = b.endsWith('/ALERT.md') ? 0 : 1;
      return aAlert - bAlert || b.split('/').pop().localeCompare(a.split('/').pop());
    });

  if (!files.length) { console.log('(no mail)'); return; }
  for (const f of files) console.log(f);
}

const ASKS = /\b(ask|asks|question|help|block|blocked|stuck|decide|urgent|stop)\b/i;
function cmdWatch(root, mailCfg, flags, pos) {
  const [nameRaw] = pos;
  if (!nameRaw) fail('usage: recollector mail watch <name> [--every <s>] [--batch <s>]');
  const name = slug(nameRaw, 48), {folder, remote, branch} = mailSettings(mailCfg);
  const every = Math.max(5, Number(flags.every) || 60) * 1000, batch = Math.max(0, Number(flags.batch ?? 300)) * 1000;
  const statePath = tryGit(root, ['rev-parse', '--git-path', `recollector-mail-seen-${name}`]).out.trim();
  const statFile = statePath.startsWith('/') ? statePath : join(root, statePath);
  const inbox = ref => {
    const listed = tryGit(root, ['ls-tree', '-r', '--name-only', ref, '--', `${folder}/${name}/`]);
    return listed.ok ? listed.out.split('\n').map(x => x.trim()).filter(x => x && !x.includes('/done/')) : [];
  };
  const subject = (ref, path) => {
    const head = tryGit(root, ['show', `${ref}:${path}`]).out.split('\n').slice(0, 12).join('\n');
    return (/^subject:\s*(.*)$/im.exec(head)?.[1] || path.split('/').pop().replace(/\.md$/, '')).trim();
  };
  let ref = fetchMailRef(root, remote, branch);
  let seen = existsSync(statFile) ? new Set(readFileSync(statFile, 'utf8').split('\n').filter(Boolean)) : new Set(ref ? inbox(ref) : []);
  const save = () => writeFileSync(statFile, [...seen].join('\n') + '\n');
  if (!existsSync(statFile)) { save(); console.log(`watching ${folder}/${name}/ from now`); }
  let firstNew = 0;
  for (;;) {
    const fresh = ref ? inbox(ref).filter(p => !seen.has(p)) : [];
    if (fresh.length) {
      firstNew ||= Date.now();
      const asks = fresh.some(p => ASKS.test(subject(ref, p)));
      if (asks || Date.now() - firstNew >= batch) {
        for (const p of fresh) { console.log(`${p}  ${subject(ref, p)}`); seen.add(p); }
        save(); console.log(`read each with: recollector mail read <path>`); return;
      }
    }
    sleepSync(every);
    ref = fetchMailRef(root, remote, branch);
  }
}

function cmdRead(root, mailCfg, pos) {
  const [rawPath] = pos;
  if (!rawPath) fail('usage: recollector mail read <path>');
  const mailPath = toPosix(rawPath).replace(/^\/+/, '');
  const {remote, branch} = mailSettings(mailCfg);
  const ref = fetchMailRef(root, remote, branch);
  if (!ref) fail(`mail branch "${branch}" does not exist yet`);
  const res = tryGit(root, ['show', `${ref}:${mailPath}`]);
  if (!res.ok) fail(`message not found: ${mailPath}`);
  process.stdout.write(res.out);
}

function cmdDone(root, mailCfg, pos) {
  const [rawPath] = pos;
  if (!rawPath) fail('usage: recollector mail done <path>');
  const mailPath = toPosix(rawPath).replace(/^\/+/, '');
  const {folder, remote, branch} = mailSettings(mailCfg);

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
    parts[1],
  );
  console.log(`moved ${mailPath} -> ${destPath} (${commitSha.slice(0, 10)} on ${branch})`);
}

function cmdClean(root, mailCfg, flags) {
  const {folder, remote, branch} = mailSettings(mailCfg);
  const hasOlderThan = flags['older-than'] !== undefined;
  const onlyDone = Boolean(flags.done) || !hasOlderThan;
  const olderDays = hasOlderThan ? Number(flags['older-than']) : null;
  if (hasOlderThan && (Number.isNaN(olderDays) || olderDays < 0)) {
    fail('invalid --older-than value (expected non-negative number of days)');
  }
  const who = flags.who ? slug(flags.who, 32) : defaultSender(root);
  const why = String(flags.why || 'routine cleanup').replace(/[\r\n]+/g, ' ').trim();
  const cutoffMs = olderDays !== null ? Date.now() - olderDays * 86400 * 1000 : null;
  const scope = [
    onlyDone ? 'done' : 'all',
    olderDays !== null ? `older-than-${olderDays}d` : null,
  ].filter(Boolean).join('+');

  const stamp = utcStamp();
  const {commitSha, result: removedCount} = commitWithPlumbing(
    root, remote, branch, `mail clean: ${scope} (${why})`,
    ({env, parentSha}) => {
      if (!parentSha) fail(`mail branch "${branch}" does not exist yet`);
      const listed = tryGit(root, ['ls-tree', '-r', '--name-only', parentSha, '--', `${folder}/`]);
      const candidates = listed.ok
        ? listed.out.split('\n').map(s => s.trim()).filter(p => isMailMessagePath(p, folder))
        : [];

      const toRemove = [];
      for (const p of candidates) {
        const parts = p.split('/');
        const isDone = parts.length >= 4 && parts[2] === 'done';
        if (onlyDone && !isDone) continue;
        if (cutoffMs !== null) {
          let fileMs = parseMailStampMs(parts[parts.length - 1]);
          if (fileMs === null) {
            const tsRes = tryGit(root, ['log', '-1', '--format=%ct', parentSha, '--', p]);
            fileMs = tsRes.ok && tsRes.out.trim() ? Number(tsRes.out.trim()) * 1000 : Date.now();
          }
          if (fileMs > cutoffMs) continue;
        }
        toRemove.push(p);
      }

      if (toRemove.length === 0) return {skip: true, value: 0};
      for (const p of toRemove) {
        git(root, ['update-index', '--force-remove', '--', p], {env});
      }
      appendCleanupsLine(
        root, env, parentSha, folder,
        `- ${stamp} | who: ${who} | removed: ${toRemove.length} | scope: ${scope} | why: ${why}`,
      );
      return toRemove.length;
    },
    who,
  );
  if (removedCount === 0) {
    console.log(`mail clean: 0 matching files (${scope})`);
    return;
  }
  console.log(`cleaned ${removedCount} mail file(s) and logged to ${folder}/CLEANUPS.md (${commitSha.slice(0, 10)} on ${branch})`);
}

function cmdCheck(root, mailCfg, flags) {
  const {folder, remote, branch} = mailSettings(mailCfg);
  const limit = flags.limit !== undefined ? Math.max(1, Number(flags.limit)) : 50;
  if (Number.isNaN(limit)) fail('invalid --limit value');

  const {checked, alerts, ref} = checkMailAlerts(root, mailCfg, {fetch: true, limit});
  if (alerts.length === 0) {
    console.log(`mail check: ok (${checked} commit(s) checked, 0 alerts)`);
    return;
  }

  const alertLines = formatMailAlerts(alerts);
  for (const line of alertLines) console.log(line);

  if (flags['write-alerts'] && ref) {
    const inboxes = new Set();
    const curTree = tryGit(root, ['ls-tree', '-r', '--name-only', ref, '--', `${folder}/`]);
    if (curTree.ok) {
      for (const p of curTree.out.split('\n').map(s => s.trim()).filter(Boolean)) {
        const parts = p.split('/');
        if (parts.length >= 3 && parts[0] === folder) inboxes.add(parts[1]);
      }
    }
    for (const a of alerts) {
      for (const p of a.deleted) {
        const parts = p.split('/');
        if (parts.length >= 3 && parts[0] === folder) inboxes.add(parts[1]);
      }
    }
    if (inboxes.size > 0) {
      const alertDoc = [
        '# Mail wipe alert',
        '',
        'An unrecorded bulk deletion was detected on the mail branch without a `CLEANUPS.md` line.',
        '',
        ...alertLines.map(l => `- ${l}`),
        '',
      ].join('\n');
      commitWithPlumbing(
        root, remote, branch, `mail alert: unrecorded wipe in ${alerts[0].commit.slice(0, 10)}`,
        ({env}) => {
          const blob = git(root, ['hash-object', '-w', '--stdin'], {input: alertDoc}).trim();
          for (const inbox of [...inboxes].sort()) {
            git(root, ['update-index', '--add', '--cacheinfo', `100644,${blob},${folder}/${inbox}/ALERT.md`], {env});
          }
          return inboxes.size;
        },
        'mail-guard',
      );
      console.log(`wrote ALERT.md to ${inboxes.size} inbox(es): ${[...inboxes].sort().join(', ')}`);
    }
  }
  process.exit(2);
}

function cmdRestore(root, mailCfg, flags, pos) {
  const [targetArg] = pos;
  if (!targetArg) fail('usage: recollector mail restore <commit> [--who <name>]');
  const {folder, remote, branch} = mailSettings(mailCfg);
  const who = flags.who ? slug(flags.who, 32) : defaultSender(root);
  const stamp = utcStamp();

  const ref = fetchMailRef(root, remote, branch);
  if (!ref) fail(`mail branch "${branch}" does not exist yet`);

  const targetRes = tryGit(root, ['rev-parse', '--verify', targetArg]);
  if (!targetRes.ok) fail(`commit not found: ${targetArg}`);
  const targetSha = targetRes.out.trim();
  const parentRes = tryGit(root, ['rev-parse', '--verify', `${targetSha}^`]);
  if (!parentRes.ok) fail(`commit ${targetSha.slice(0, 10)} has no parent to restore from`);
  const parentSha = parentRes.out.trim();

  const diffRes = tryGit(root, ['diff-tree', '-r', '--no-commit-id', '--name-status', '-M', parentSha, targetSha, '--', `${folder}/`]);
  const deleted = [];
  if (diffRes.ok && diffRes.out.trim()) {
    for (const line of diffRes.out.trim().split('\n')) {
      const [st, p] = line.split('\t');
      if (st === 'D' && isMailMessagePath(p || '', folder)) deleted.push(p);
    }
  }
  if (!deleted.length) fail(`no deleted mail files found in commit ${targetSha.slice(0, 10)}`);

  const {commitSha, result: restoredCount} = commitWithPlumbing(
    root, remote, branch, `mail restore: ${targetSha.slice(0, 10)} (${deleted.length} files)`,
    ({env, parentSha: curHead}) => {
      let count = 0;
      for (const p of deleted) {
        const entry = tryGit(root, ['ls-tree', parentSha, '--', p]);
        const m = /^(\d{6}) blob ([a-f0-9]{40})\t/.exec(entry.out.trim());
        if (!m) continue;
        git(root, ['update-index', '--add', '--cacheinfo', `${m[1]},${m[2]},${p}`], {env});
        count++;
      }
      if (curHead) {
        const curFiles = tryGit(root, ['ls-tree', '-r', '--name-only', curHead, '--', `${folder}/`]);
        if (curFiles.ok) {
          for (const p of curFiles.out.split('\n').map(s => s.trim()).filter(Boolean)) {
            if (p === `${folder}/ALERT.md` || p.endsWith('/ALERT.md')) {
              git(root, ['update-index', '--force-remove', '--', p], {env});
            }
          }
        }
      }
      appendCleanupsLine(
        root, env, curHead, folder,
        `- ${stamp} | who: ${who} | restored: ${targetSha} | files: ${count} | why: restored unrecorded mail deletion`,
      );
      return count;
    },
    who,
  );
  console.log(`restored ${restoredCount} file(s) from ${targetSha.slice(0, 10)} (${commitSha.slice(0, 10)} on ${branch})`);
}

export function runMail(root, mailCfg, argv) {
  const {flags, pos} = parseMailArgs(argv);
  const sub = pos[0];
  if (!sub || sub === 'help' || flags.help) {
    fail('usage: recollector mail <send|list|read|watch|done|clean|check|restore> ...');
  }
  ensureGitRepo(root);
  const rest = pos.slice(1);
  switch (sub) {
    case 'send': return cmdSend(root, mailCfg, flags, rest);
    case 'list': return cmdList(root, mailCfg, flags, rest);
    case 'read': return cmdRead(root, mailCfg, rest);
    case 'watch': return cmdWatch(root, mailCfg, flags, rest);
    case 'done': return cmdDone(root, mailCfg, rest);
    case 'clean': return cmdClean(root, mailCfg, flags);
    case 'check': return cmdCheck(root, mailCfg, flags);
    case 'restore': return cmdRestore(root, mailCfg, flags, rest);
    default: fail('usage: recollector mail <send|list|read|watch|done|clean|check|restore> ...');
  }
}
