import {spawnSync} from 'node:child_process';
import {existsSync, readdirSync, readFileSync, statSync} from 'node:fs';
import {join, resolve} from 'node:path';
import {
  CLOSED_STATUSES, clip, escRegex, fail, formatAge, latestItemTimestamp, nowInZone, optionText,
  parseList, parseTimestamp, posix, shortStamp, slugify, stampMs, withRecordsLock, writeFileAtomic,
} from './core.mjs';
import {findRun, interruptedRuns, isPidAlive, loadRuns, resumeCommand} from './run.mjs';

const DEFAULT_SILENT_HOURS = 6;
const DEFAULT_BRANCH_SILENT_MINUTES = 60;
const MAX_GIT_SUBJECT_READS = 25;
const GENERIC_HOLDERS = new Set(['lead', 'the lead', 'owner', 'the owner', 'outside-worker', 'unassigned', 'worker', 'agent', 'nobody', 'none', 'person', 'the person']);
const GENERIC_TAGS = new Set([
  'packet', 'owner', 'promise', 'parked', 'idea', 'running', 'queued', 'blocked', 'waiting', 'done', 'declined', 'superseded',
  'size', 'meter', 'release', 'docs', 'test', 'tests', 'perf', 'speed', 'audit', 'plugin', 'plugins', 'web', 'mobile',
]);
const GENERIC_LANE_WORDS = new Set([
  'board', 'item', 'items', 'work', 'next', 'sync', 'lead', 'host', 'hosts', 'slot', 'slots', 'tip', 'tips',
  'for', 'with', 'from', 'into', 'that', 'this', 'the', 'and', 'all', 'its', 'his', 'her', 'their', 'our',
]);
const VERSION_TAG_RE = /^v?\d+(?:\.\d+)+$/i;

export const watchesFile = (root, cfg) => join(root, cfg.recordsDir, 'watches.json');

export function loadWatches(root, cfg) {
  const p = watchesFile(root, cfg);
  if (!existsSync(p)) return [];
  try {
    const raw = JSON.parse(readFileSync(p, 'utf8'));
    return Array.isArray(raw?.watches) ? raw.watches : (Array.isArray(raw) ? raw : []);
  } catch {
    return [];
  }
}

export function saveWatches(root, cfg, watches) {
  writeFileAtomic(watchesFile(root, cfg), JSON.stringify({watches}, null, 2) + '\n');
}

export function gitTry(root, args, timeout = 15000) {
  if (!existsSync(join(root, '.git'))) return {ok: false, stdout: '', stderr: 'not a git repository'};
  const r = spawnSync('git', ['-c', 'core.quotepath=false', '-C', root, ...args], {
    encoding: 'utf8', maxBuffer: 32 << 20, timeout,
  });
  return {ok: r.status === 0 && !r.error, status: r.status, stdout: r.stdout || '', stderr: r.stderr || ''};
}

export function hasGitRemote(root, remote = 'origin') {
  const r = gitTry(root, ['remote', 'get-url', remote], 5000);
  return r.ok && Boolean(r.stdout.trim());
}

export function cleanBranchRef(branch) {
  return String(branch || '').trim().replace(/^refs\/(?:remotes\/[^/]+\/|heads\/)/, '').replace(/^origin\//, '');
}

export function resolveBranchTip(root, branch, {remote = 'origin', fetch = false} = {}) {
  const clean = cleanBranchRef(branch);
  if (!clean) return {clean: '', sha: '', ref: '', subject: '', localSha: '', remoteSha: ''};
  if (fetch && hasGitRemote(root, remote)) {
    gitTry(root, ['fetch', '-q', remote, `+refs/heads/${clean}:refs/remotes/${remote}/${clean}`], 20000);
  }
  const readRef = ref => {
    const r = gitTry(root, ['rev-parse', '--verify', '-q', ref], 5000);
    return r.ok ? r.stdout.trim() : '';
  };
  const remoteRef = `refs/remotes/${remote}/${clean}`;
  const localRef = `refs/heads/${clean}`;
  const remoteSha = readRef(remoteRef);
  const localSha = readRef(localRef);
  const ref = remoteSha ? remoteRef : (localSha ? localRef : '');
  const sha = remoteSha || localSha || '';
  return {clean, sha, ref, localSha, remoteSha};
}

export function commitOnBranch(root, commit, branch, {remote = 'origin', fetch = false} = {}) {
  const cleanCommit = String(commit || '').trim().toLowerCase();
  const clean = cleanBranchRef(branch);
  if (!cleanCommit || !clean) return {onBranch: false, tipSha: '', ref: ''};
  const checkRefs = (tip) => {
    const refs = [tip.remoteSha ? `refs/remotes/${remote}/${clean}` : '', tip.localSha ? `refs/heads/${clean}` : ''].filter(Boolean);
    for (const ref of refs) {
      const refSha = ref.startsWith('refs/remotes/') ? tip.remoteSha : tip.localSha;
      if (refSha.toLowerCase().startsWith(cleanCommit)) return {onBranch: true, tipSha: refSha, ref};
      if (gitTry(root, ['merge-base', '--is-ancestor', `${cleanCommit}^{commit}`, ref], 10000).ok) {
        return {onBranch: true, tipSha: refSha, ref};
      }
    }
    return {onBranch: false, tipSha: tip.sha, ref: tip.ref};
  };
  const first = checkRefs(resolveBranchTip(root, clean, {remote, fetch: false}));
  if (first.onBranch || !fetch || !hasGitRemote(root, remote)) return first;
  return checkRefs(resolveBranchTip(root, clean, {remote, fetch: true}));
}

export function scanGitRefs(root) {
  const r = gitTry(root, ['for-each-ref', '--format=%(refname)\t%(objectname)\t%(committerdate:unix)\t%(subject)', 'refs/heads', 'refs/remotes']);
  if (!r.ok) return [];
  const out = [];
  for (const line of r.stdout.split('\n')) {
    if (!line.trim()) continue;
    const [refName, sha = '', unixStr = '0', subject = ''] = line.split('\t');
    if (!refName || refName.endsWith('/HEAD')) continue;
    const sec = Number(unixStr);
    const shortBranch = refName.replace(/^refs\/(?:remotes\/[^/]+\/|heads\/)/, '');
    out.push({refName, shortBranch, sha, epochMs: Number.isFinite(sec) && sec > 0 ? sec * 1000 : 0, subject});
  }
  return out;
}

const MAIL_SKIP_EXT_RE = /\.(?:png|jpe?g|webp|gif|svg|ico|avif|zip|tar|gz|pdf|mp4|mov|webm|ogg|flac|mp3|wav|aab|apk|msix|wasm|bin|exe|dmg|pkg)$/i;

export function parseMailTimestampMs(filename) {
  const s = String(filename || '');
  const m = /(?:^|\/)(\d{4})-?(\d{2})-?(\d{2})[T_-](\d{2})(\d{2})(\d{2})?Z?(?:[^0-9]|$)/i.exec(s);
  if (!m) return 0;
  const mo = Number(m[2]), d = Number(m[3]), hh = Number(m[4]), mm = Number(m[5]), ss = Number(m[6] || 0);
  if (mo < 1 || mo > 12 || d < 1 || d > 31 || hh > 23 || mm > 59 || ss > 59) return 0;
  return Date.UTC(Number(m[1]), mo - 1, d, hh, mm, ss);
}

function batchGitMailTimes(root, mRef, folder, limit = 10) {
  const times = new Map();
  const prefix = `${folder}/`;
  const r = gitTry(root, ['log', '-n', String(limit), '--format=__T__%ct', '--name-only', mRef, '--', prefix], 10000);
  if (!r.ok) return times;
  let curMs = 0;
  for (const raw of r.stdout.split('\n')) {
    const line = raw.trim();
    if (!line) continue;
    if (line.startsWith('__T__')) {
      const sec = Number(line.slice(5));
      curMs = Number.isFinite(sec) && sec > 0 ? sec * 1000 : 0;
      continue;
    }
    if (!curMs || !line.startsWith(prefix)) continue;
    if (!times.has(line)) times.set(line, curMs);
  }
  return times;
}

function readSubjectFromText(text) {
  const m = /^Subject:\s*(.+)$/im.exec(String(text || '').slice(0, 2048));
  return m ? m[1].trim() : '';
}

function mailBranchRef(root, cfg, {fetch = false, gitRefs = null} = {}) {
  const remote = cfg.raw?.mail?.remote || cfg.mail?.remote || 'origin';
  const branch = cfg.raw?.mail?.branch || cfg.mail?.branch || 'mail';
  if (fetch && hasGitRemote(root, remote)) {
    gitTry(root, ['fetch', '-q', remote, `+refs/heads/${branch}:refs/remotes/${remote}/${branch}`], 15000);
  }
  const candidates = [`refs/remotes/${remote}/${branch}`, `refs/heads/${branch}`, 'refs/remotes/origin/mail', 'refs/heads/mail'];
  if (!fetch && Array.isArray(gitRefs)) {
    const refNames = new Set(gitRefs.map(r => r.refName));
    return candidates.find(c => refNames.has(c)) || '';
  }
  for (const candidate of candidates) {
    if (gitTry(root, ['rev-parse', '--verify', '-q', candidate], 5000).ok) return candidate;
  }
  return '';
}

export function listMailEntries(root, cfg, {dir = '', fetch = false, includeDone = false, gitRefs = null} = {}) {
  const folder = posix(dir || cfg.raw?.mail?.folder || cfg.mail?.folder || 'mail').replace(/^\/+|\/+$/g, '');
  const byPath = new Map();

  const walkDisk = (absDir, relDir) => {
    if (!existsSync(absDir)) return;
    for (const d of readdirSync(absDir, {withFileTypes: true})) {
      if (d.isDirectory()) {
        if (!includeDone && d.name === 'done') continue;
        walkDisk(join(absDir, d.name), `${relDir}/${d.name}`);
      } else if (d.isFile()) {
        if (d.name === 'ALERT.md' || d.name === 'CLEANUPS.md') continue;
        const abs = join(absDir, d.name), p = `${relDir}/${d.name}`;
        let epochMs = parseMailTimestampMs(d.name);
        if (!epochMs) { try { epochMs = statSync(abs).mtimeMs; } catch {} }
        byPath.set(p, {
          path: p, base: d.name, epochMs, source: 'disk',
          readSubject: () => { try { return readSubjectFromText(readFileSync(abs, 'utf8')); } catch { return ''; } },
        });
      }
    }
  };
  walkDisk(resolve(root, folder), folder);

  const mRef = mailBranchRef(root, cfg, {fetch, gitRefs});
  if (mRef) {
    const listed = gitTry(root, ['ls-tree', '-r', '--name-only', mRef, '--', `${folder}/`], 10000);
    if (listed.ok) {
      let gitTimes = null;
      for (const raw of listed.stdout.split('\n')) {
        const p = raw.trim();
        if (!p || byPath.has(p)) continue;
        if (!includeDone && /\/done\//.test(p)) continue;
        const base = p.split('/').pop() || '';
        if (!base || base === 'ALERT.md' || base === 'CLEANUPS.md' || MAIL_SKIP_EXT_RE.test(base)) continue;
        let epochMs = parseMailTimestampMs(base) || parseMailTimestampMs(p) || parseNameDateMs(p);
        if (!epochMs) {
          if (!gitTimes) gitTimes = batchGitMailTimes(root, mRef, folder, 5);
          epochMs = gitTimes.get(p) || 0;
        }
        byPath.set(p, {
          path: p, base, epochMs, source: 'git',
          readSubject: () => {
            const shown = gitTry(root, ['show', `${mRef}:${p}`], 5000);
            return shown.ok ? readSubjectFromText(shown.stdout) : '';
          },
        });
      }
    }
  }
  return [...byPath.values()].sort((a, b) => a.path.localeCompare(b.path));
}

function parseNameDateMs(name) {
  const m = /(?:^|[^0-9])(20\d{2})-?(\d{2})-?(\d{2})(?:[^0-9]|$)/.exec(String(name || ''));
  if (!m) return 0;
  const y = Number(m[1]), mo = Number(m[2]), d = Number(m[3]);
  if (mo < 1 || mo > 12 || d < 1 || d > 31) return 0;
  return Date.UTC(y, mo - 1, d, 12, 0, 0);
}

function batchGitDirTimes(root, dirs) {
  const times = new Map();
  const prefixes = dirs.map(d => `${d}/`);
  const r = gitTry(root, ['log', '-n', '200', '--format=__T__%ct', '--name-only', 'HEAD'], 10000);
  if (!r.ok) return times;
  let curMs = 0;
  for (const raw of r.stdout.split('\n')) {
    const line = raw.trim();
    if (!line) continue;
    if (line.startsWith('__T__')) {
      const sec = Number(line.slice(5));
      curMs = Number.isFinite(sec) && sec > 0 ? sec * 1000 : 0;
      continue;
    }
    if (!curMs) continue;
    for (let i = 0; i < prefixes.length; i++) {
      if (!line.startsWith(prefixes[i])) continue;
      const child = line.slice(prefixes[i].length).split('/')[0];
      if (!child) continue;
      const key = `${dirs[i]}/${child}`;
      if (!times.has(key)) times.set(key, curMs);
      break;
    }
  }
  return times;
}

export function listReturnEntries(root, cfg, gitRefs = null) {
  const out = [], seen = new Set();
  const nowZ = nowInZone(cfg);
  const inputs = Array.isArray(cfg.raw?.inputs) ? cfg.raw.inputs.filter(i => i && (typeof i === 'string' || i.dir)) : [];
  const dirs = inputs.map(input => posix(String(input.dir || input)).replace(/\/+$/, ''));
  const trackedByDir = new Map();
  let anyTracked = false;
  for (const dir of dirs) {
    const tracked = new Set();
    const listed = gitTry(root, ['ls-tree', '--name-only', 'HEAD', '--', `${dir}/`], 10000);
    if (listed.ok) for (const raw of listed.stdout.split('\n')) { const p = raw.trim(); if (p) tracked.add(p); }
    trackedByDir.set(dir, tracked);
    if (tracked.size) anyTracked = true;
  }
  const gitTimes = anyTracked ? batchGitDirTimes(root, dirs) : new Map();

  for (const dir of dirs) {
    const absDir = join(root, dir);
    const tracked = trackedByDir.get(dir) || new Set();

    if (existsSync(absDir)) {
      for (const d of readdirSync(absDir, {withFileTypes: true})) {
        if (d.name.startsWith('.')) continue;
        const p = `${dir}/${d.name}`;
        // Tracked paths on a fresh clone inherit the clone time as filesystem mtime; use git commit time or embedded date.
        let epochMs = 0;
        if (tracked.has(p)) {
          epochMs = gitTimes.get(p) || parseNameDateMs(d.name);
        } else {
          try { epochMs = statSync(join(absDir, d.name)).mtimeMs; } catch {}
        }
        if (!seen.has(p)) {
          seen.add(p);
          out.push({name: d.name, path: p, epochMs, stamp: '', source: tracked.has(p) ? 'git-input' : 'input', summary: `return ${d.name} (${p})`});
        }
      }
    }
    for (const p of tracked) {
      if (seen.has(p)) continue;
      const name = p.split('/').pop() || p;
      const epochMs = gitTimes.get(p) || parseNameDateMs(name);
      seen.add(p);
      out.push({name, path: p, epochMs, stamp: '', source: 'git-input', summary: `return ${name} (${p})`});
    }
  }

  for (const ref of gitRefs || scanGitRefs(root)) {
    if (!/(?:^|[/-])return(?:[/-]|$)/i.test(ref.shortBranch)) continue;
    const key = `branch:${ref.shortBranch}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({
      name: ref.shortBranch, path: ref.shortBranch, epochMs: ref.epochMs,
      stamp: '',
      source: 'branch', sha: ref.sha, summary: `return branch ${ref.shortBranch} (${ref.sha.slice(0, 7)})`,
    });
  }

  const journalPath = join(root, cfg.recordsDir, 'lanes', 'journal.tsv');
  if (existsSync(journalPath)) {
    for (const line of readFileSync(journalPath, 'utf8').split('\n')) {
      if (!line.trim()) continue;
      const [st = '', , what = ''] = line.split('\t');
      if (!/\breturn\b/i.test(what)) continue;
      const epochMs = stampMs(st, cfg, nowZ);
      const key = `journal:${st}:${what}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const cleanName = what.replace(/^return(?:\s+filed)?\s*[:\-]?\s*/i, '').trim() || what;
      out.push({name: cleanName, path: what, epochMs, stamp: st, source: 'journal', summary: what});
    }
  }
  return out;
}

export function packetCodeOf(w) {
  const fromTitle = /(?:^|\b)packet\s+([A-Z0-9][A-Z0-9_-]{2,})\b/i.exec(w.title || '')?.[1];
  if (fromTitle) return fromTitle;
  const fromHolder = /(?:^|\b)packet\s+([A-Z0-9][A-Z0-9_-]{2,})\b/i.exec(w.holder || '')?.[1];
  if (fromHolder) return fromHolder;
  if ((w.tags || []).some(t => t.toLowerCase() === 'packet')) {
    return (w.tags || []).find(t => t.toLowerCase() !== 'packet' && t.length >= 3) || '';
  }
  return '';
}

export function buildTagCounts(work) {
  const counts = new Map();
  for (const w of work || []) {
    for (const t of w.tags || []) {
      const low = String(t || '').toLowerCase();
      if (low) counts.set(low, (counts.get(low) || 0) + 1);
    }
  }
  return counts;
}

export function itemMatchTokens(w, cfg = null, {includeHolder = false, tagCounts = null} = {}) {
  const tokens = new Set();
  const add = raw => {
    const t = String(raw || '').trim();
    if (t.length >= 3) tokens.add(t);
  };
  const pkt = packetCodeOf(w);
  if (pkt) add(pkt);
  const laneM = /\blane\s+([a-z0-9][a-z0-9_-]{2,})\b/i.exec(w.title || '');
  if (laneM && !GENERIC_LANE_WORDS.has(laneM[1].toLowerCase())) add(laneM[1]);
  for (const src of [w.title, w.holder, w.next]) {
    for (const m of String(src || '').matchAll(/\b[A-Z]{2,}(?:-[A-Z0-9]+)+\b/g)) add(m[0]);
  }
  if (w.id && w.id.length >= 4) add(w.id);
  for (const br of parseList(w.meta?.branches)) add(br);
  const areas = new Set((cfg?.areas || []).map(a => a.toLowerCase()));
  for (const tag of w.tags || []) {
    const low = String(tag || '').toLowerCase();
    if (!low || GENERIC_TAGS.has(low) || areas.has(low) || VERSION_TAG_RE.test(low)) continue;
    const isCompound = /[-_/]/.test(tag);
    if (!isCompound && !/\d/.test(tag) && !/^[A-Z]{2,}/.test(tag)) continue;
    if (!isCompound && tagCounts && (tagCounts.get(low) || 0) >= 2) continue;
    if (low.length >= 3) add(tag);
  }
  if (includeHolder && w.holder) {
    const primary = String(w.holder).trim().split(/[;,(]/)[0].trim();
    const low = primary.toLowerCase();
    if (primary && !GENERIC_HOLDERS.has(low)) {
      add(primary);
      const sl = slugify(primary, 48);
      if (sl.length >= 3 && !GENERIC_HOLDERS.has(sl)) add(sl);
    }
  }
  return [...tokens];
}

export function compileTokenMatcher(tokens) {
  const list = (tokens || []).filter(Boolean);
  if (!list.length) return () => false;
  const re = new RegExp(`(?:^|[^A-Za-z0-9])(?:${list.map(escRegex).join('|')})(?=$|[^A-Za-z0-9])`, 'i');
  return text => Boolean(text) && re.test(String(text));
}

export function textMatchesTokens(text, tokens) {
  return compileTokenMatcher(tokens)(text);
}

function parsePollMs(raw, fallbackMs) {
  if (raw === undefined || raw === null || raw === '' || raw === true) return fallbackMs;
  const s = String(raw).trim().toLowerCase();
  const msM = /^(\d+(?:\.\d+)?)\s*ms$/.exec(s);
  if (msM) return Math.max(10, Math.round(Number(msM[1])));
  const sM = /^(\d+(?:\.\d+)?)\s*s(?:ec(?:ond)?s?)?$/.exec(s);
  if (sM) return Math.max(10, Math.round(Number(sM[1]) * 1000));
  const mM = /^(\d+(?:\.\d+)?)\s*m(?:in(?:ute)?s?)?$/.exec(s);
  if (mM) return Math.max(10, Math.round(Number(mM[1]) * 60000));
  const n = Number(s);
  if (Number.isFinite(n) && n > 0) return Math.max(10, Math.round(n < 20 ? n * 1000 : n));
  fail(`invalid duration "${raw}" (expected e.g. 50ms, 2s, 1m)`);
}

function checkSingleWatch(root, cfg, w, {fetch = false} = {}) {
  if (w.kind === 'branch') {
    const tip = resolveBranchTip(root, w.target, {remote: w.remote || 'origin', fetch});
    const baseSet = new Set([w.baseline, w.localBaseline, w.remoteBaseline].filter(Boolean));
    const movedSha = [tip.remoteSha, tip.localSha].find(s => s && !baseSet.has(s)) || '';
    if (!movedSha) return null;
    const prevShort = w.baseline ? w.baseline.slice(0, 11) : 'none';
    const nextShort = movedSha.slice(0, 11);
    const subject = gitTry(root, ['log', '-1', '--format=%s', movedSha], 5000).stdout.trim();
    const subj = subject ? ` (${clip(subject, 70)})` : '';
    return {
      watch: w,
      detail: `${prevShort} -> ${nextShort}${subj}`,
      updatedWatch: {...w, baseline: movedSha, localBaseline: tip.localSha || '', remoteBaseline: tip.remoteSha || ''},
    };
  }
  if (w.kind === 'mail') {
    const entries = listMailEntries(root, cfg, {dir: w.target, fetch});
    const prev = new Set(Array.isArray(w.baseline) ? w.baseline : []);
    const added = entries.filter(e => !prev.has(e.path));
    if (!added.length) return null;
    return {
      watch: w,
      detail: added.map(e => e.base).slice(0, 5).join(', ') + (added.length > 5 ? ` (+${added.length - 5} more)` : ''),
      updatedWatch: {...w, baseline: entries.map(e => e.path)},
    };
  }
  if (w.kind === 'run') {
    const run = findRun(root, cfg, w.target);
    if (run && run.end && run.status !== 'started' && w.baseline === 'started') {
      return {
        watch: w,
        detail: `finished exit ${run.exit}${run.verdicts?.length ? ` (${run.verdicts.length} verdict line(s))` : ''}`,
        updatedWatch: {...w, baseline: run.status},
      };
    }
    const branch = w.branch || run?.branch || run?.branches?.at(-1) || '';
    const commit = w.commit || run?.commit || run?.commits?.at(-1) || '';
    if (branch && commit && w.baseline === 'started') {
      const res = commitOnBranch(root, commit, branch, {remote: w.remote || 'origin', fetch});
      if (res.onBranch) {
        return {
          watch: w,
          detail: `${branch} is ${res.tipSha.slice(0, 11)}, it landed`,
          updatedWatch: {...w, baseline: 'landed'},
        };
      }
    }
    const file = w.file || run?.file || '';
    if (file && w.baseline === 'started') {
      const abs = resolve(root, file);
      if (existsSync(abs) && statSync(abs).size > 0) {
        return {watch: w, detail: `${file} exists, it landed`, updatedWatch: {...w, baseline: 'landed'}};
      }
    }
    if (run && run.status === 'started' && !run.end && run.pid && !isPidAlive(run.pid) && w.baseline === 'started') {
      return {watch: w, detail: 'interrupted (process exited without finishing)', updatedWatch: {...w, baseline: 'interrupted'}};
    }
    return null;
  }
  return null;
}

export function checkWatches(root, cfg, {fetch = false} = {}) {
  const watches = loadWatches(root, cfg);
  const moved = [];
  const nextWatches = watches.map(w => {
    const hit = checkSingleWatch(root, cfg, w, {fetch});
    if (hit) { moved.push(hit); return hit.updatedWatch; }
    return w;
  });
  return {watches, moved, nextWatches};
}

function describeRunRecovery(root, run, {watch = null, fetch = false} = {}) {
  const name = watch ? watch.name : run.name;
  const id = run?.id || watch?.target || name;
  const branch = watch?.branch || run?.branch || run?.branches?.at(-1) || '';
  const commit = watch?.commit || run?.commit || run?.commits?.at(-1) || '';
  const file = watch?.file || run?.file || '';
  const resCmd = run ? resumeCommand(run) : '';

  if (run && run.end && run.status !== 'started') {
    return `WATCH ${name} (run ${id}): finished (exit ${run.exit})`;
  }
  if (branch && commit) {
    const res = commitOnBranch(root, commit, branch, {remote: watch?.remote || 'origin', fetch});
    const shortC = commit.slice(0, 11);
    const shortTip = res.tipSha ? res.tipSha.slice(0, 11) : 'missing';
    if (res.onBranch) {
      return `push of ${shortC}: ${branch} is ${shortTip}, it landed${watch ? ` (watch ${name})` : ''}`;
    }
    return `push of ${shortC}: ${branch} is ${shortTip}, not landed, run it again${resCmd ? ` (${resCmd})` : ''}`;
  }
  if (file) {
    const abs = resolve(root, file);
    if (existsSync(abs) && statSync(abs).size > 0) {
      return `RUN ${run?.name || name}: ${file} exists, it landed`;
    }
    return `RUN ${run?.name || name}: ${file} missing, not landed, run it again${resCmd ? ` (${resCmd})` : ''}`;
  }
  if (run && run.pid && isPidAlive(run.pid)) {
    return `RUN ${run.name} (${id}): still running (pid ${run.pid})`;
  }
  return `INTERRUPTED ${run?.name || name} (${id}): started ${shortStamp(run?.start || watch?.added || '')}, interrupted${resCmd ? ` — resume: ${resCmd}` : ''}`;
}

export function sessionStartLines(root, cfg, {fetch = false} = {}) {
  const lines = [];
  const watches = loadWatches(root, cfg);
  const handledRunIds = new Set();
  let rearmed = 0;

  for (const w of watches) {
    if (w.kind === 'run') {
      const run = findRun(root, cfg, w.target);
      handledRunIds.add(w.target);
      if (run) { handledRunIds.add(run.id); handledRunIds.add(run.name); }
      lines.push(describeRunRecovery(root, run, {watch: w, fetch}));
    }
  }

  for (const r of interruptedRuns(root, cfg)) {
    if (handledRunIds.has(r.id) || handledRunIds.has(r.name)) continue;
    lines.push(describeRunRecovery(root, r, {fetch}));
  }

  for (const w of watches) {
    if (w.kind === 'run') continue;
    const hit = checkSingleWatch(root, cfg, w, {fetch});
    if (hit) lines.push(`WATCH ${w.name} (${w.kind} ${w.target}): MOVED — ${hit.detail}`);
    else { rearmed++; lines.push(`WATCH ${w.name}: re-armed (${w.kind} ${w.target})`); }
  }

  if (rearmed > 0) lines.push('Watches re-armed: run `recollector watch` to wait for changes.');
  return lines;
}

export function cmdSessionStart(root, cfg, flags = {}) {
  const lines = sessionStartLines(root, cfg, {fetch: !flags['no-fetch']});
  if (!lines.length) {
    console.log('Session start: no interrupted runs and no active watches.');
    return;
  }
  for (const l of lines) console.log(l);
}

function matchGlobSimple(pattern, text) {
  const re = new RegExp('^' + String(pattern || '').replace(/[.+^$${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.') + '$', 'i');
  return re.test(String(text || ''));
}

function isBranchWorkItem(w) {
  if (parseList(w.meta?.branches).length > 0) return true;
  return /\([a-z0-9_-]+\/[a-z0-9._-]+\)/i.test(String(w.title || ''));
}

function itemSilentThresholdMs(w, holder, cfg, defaultSilentMs, branchSilentMs) {
  if (isBranchWorkItem(w)) return branchSilentMs;
  if (cfg.holders) {
    for (const p of cfg.holders.patterns || []) {
      if (matchGlobSimple(p.match, holder) || matchGlobSimple(p.match, slugify(holder, 48))) return p.cadenceMs;
    }
    if (Number.isFinite(cfg.holders.agentCadenceMs) && cfg.holders.agentCadenceMs > 0) return cfg.holders.agentCadenceMs;
  }
  return defaultSilentMs;
}

export function silentBoardLines(root, cfg, {compact = false, level = 0, lane = null, nowZ = null, work = null, cache = null} = {}) {
  const laneKey = lane ? lane.id : '*';
  let silent = cache?.silentByLane?.get(laneKey);
  if (!silent) {
    const now = nowZ || nowInZone(cfg);
    const silentHours = Number(cfg.raw?.watch?.silentHours);
    const defaultSilentMs = (Number.isFinite(silentHours) && silentHours > 0 ? silentHours : DEFAULT_SILENT_HOURS) * 3600000;
    const branchMins = Number(cfg.raw?.watch?.branchSilentMinutes);
    const branchSilentMs = (Number.isFinite(branchMins) && branchMins > 0 ? branchMins : DEFAULT_BRANCH_SILENT_MINUTES) * 60000;
    const people = new Set([...(cfg.raw?.holders?.people || []), 'the owner', 'owner'].map(s => String(s).toLowerCase()));

    const candidates = (work || []).filter(w => {
      if (lane && (w.meta?.lane || '') !== lane.id) return false;
      const st = (w.status || '').toLowerCase();
      if (CLOSED_STATUSES.has(w.status) || ['parked', 'idea', 'queued', 'waiting on the owner'].includes(st)) return false;
      if ((w.tags || []).some(t => t.toLowerCase() === 'owner')) return false;
      const holder = String(w.holder || '').trim() || packetCodeOf(w);
      if (!holder || people.has(holder.toLowerCase())) return false;
      // An item whose own update time is already within its silence threshold (and not past due) cannot be silent.
      const ts = latestItemTimestamp(w, now, cfg);
      const dueTs = w.due ? parseTimestamp(w.due, now.offsetMs, cfg.timezone) : null;
      const lastMs = ts?.epochMs || 0;
      const ageMs = lastMs ? Math.max(0, now.epochMs - lastMs) : Infinity;
      const threshMs = itemSilentThresholdMs(w, holder, cfg, defaultSilentMs, branchSilentMs);
      const maybeSilent = dueTs
        ? ((now.epochMs > dueTs.epochMs && lastMs < dueTs.epochMs) || ageMs > threshMs)
        : ageMs > threshMs;
      return maybeSilent;
    });
    silent = [];
    if (candidates.length) {
      const gitRefs = cache?.gitRefs ?? scanGitRefs(root);
      const mailEntries = cache?.mailEntries ?? listMailEntries(root, cfg, {gitRefs}).sort((a, b) => (b.epochMs || 0) - (a.epochMs || 0));
      const returnEntries = cache?.returnEntries ?? listReturnEntries(root, cfg, gitRefs);
      const runs = cache?.runs ?? loadRuns(root, cfg, {days: 7});
      const tagCounts = cache?.tagCounts ?? buildTagCounts(work);
      if (cache) { cache.gitRefs = gitRefs; cache.mailEntries = mailEntries; cache.returnEntries = returnEntries; cache.runs = runs; cache.tagCounts = tagCounts; }
      let gitSubjectReads = 0;

      for (const w of candidates) {
        const holder = String(w.holder || '').trim() || packetCodeOf(w);
        const ts = latestItemTimestamp(w, now, cfg);
        let last = ts ? {epochMs: ts.epochMs, stamp: ts.stamp, what: 'item updated'} : null;
        const consider = (epochMs, stamp, what) => {
          if (Number.isFinite(epochMs) && epochMs > 0 && (!last || epochMs > last.epochMs)) {
            last = {epochMs, stamp: stamp || nowInZone(cfg, new Date(epochMs)).stamp, what};
          }
        };

        const tokens = itemMatchTokens(w, cfg, {includeHolder: true, tagCounts});
        const matches = compileTokenMatcher(tokens);
        const explicitBranches = new Set(parseList(w.meta?.branches).map(b => cleanBranchRef(b).toLowerCase()));
        const titleBranch = /\(([a-z0-9_-]+\/[a-z0-9._-]+)\)/i.exec(String(w.title || ''));
        if (titleBranch) explicitBranches.add(cleanBranchRef(titleBranch[1]).toLowerCase());

        for (const ref of gitRefs) {
          if (!ref.epochMs || (last && ref.epochMs <= last.epochMs)) continue;
          if (explicitBranches.has(ref.shortBranch.toLowerCase()) || matches(ref.shortBranch)) {
            consider(ref.epochMs, '', `commit ${ref.sha.slice(0, 7)} on ${ref.shortBranch}`);
          }
        }
        for (const ret of returnEntries) {
          if (!ret.epochMs || (last && ret.epochMs <= last.epochMs)) continue;
          if (matches(`${ret.name} ${ret.path}`)) consider(ret.epochMs, ret.stamp, `return ${ret.name}`);
        }
        for (const m of mailEntries) {
          if (!m.epochMs || (last && m.epochMs <= last.epochMs)) break;
          if (matches(`${m.base} ${m.path}`)) {
            consider(m.epochMs, '', `mail ${m.base}`);
            continue;
          }
          if (m._subject === undefined) {
            if (m.source === 'git') {
              if (gitSubjectReads >= MAX_GIT_SUBJECT_READS || now.epochMs - m.epochMs > 72 * 3600000) continue;
              gitSubjectReads++;
            }
            m._subject = m.readSubject();
          }
          if (m._subject && matches(m._subject)) {
            consider(m.epochMs, '', `mail "${clip(m._subject, 40)}"`);
          }
        }
        for (const r of runs) {
          const rMs = r.endMs || r.startMs || 0;
          if (!rMs || (last && rMs <= last.epochMs)) continue;
          if (matches(`${r.name} ${r.id} ${r.command || ''} ${(r.branches || []).join(' ')}`)) {
            consider(rMs, r.end || r.start, `run ${r.name}`);
          }
        }

        const dueTs = w.due ? parseTimestamp(w.due, now.offsetMs, cfg.timezone) : null;
        const lastMs = last?.epochMs || 0;
        const ageMs = lastMs ? Math.max(0, now.epochMs - lastMs) : Infinity;
        const threshMs = itemSilentThresholdMs(w, holder, cfg, defaultSilentMs, branchSilentMs);
        const isSilent = dueTs
          ? ((now.epochMs > dueTs.epochMs && lastMs < dueTs.epochMs) || ageMs > threshMs)
          : ageMs > threshMs;
        if (isSilent) silent.push({item: w, holder, last, ageMs});
      }
      silent.sort((a, b) => b.ageMs - a.ageMs || a.item.id.localeCompare(b.item.id));
    }
    if (cache) (cache.silentByLane ??= new Map()).set(laneKey, silent);
  }
  if (!silent.length) return [];
  const max = compact ? (level >= 2 ? 2 : 3) : Infinity;
  const out = [];
  for (const s of silent.slice(0, max)) {
    const lastStr = s.last
      ? `${s.last.what} ${shortStamp(s.last.stamp)} (${formatAge(s.ageMs)} ago)`
      : 'never heard';
    out.push(`SILENT ${clip(s.holder, compact ? 24 : 36)}: ${clip(s.item.title, compact ? 44 : 70)} — last: ${lastStr}${compact ? '' : ` [${s.item.id.slice(0, 40)}]`}`);
  }
  if (silent.length > max) out.push(`  + ${silent.length - max} more silent: recollector board${lane ? ` ${lane.id}` : ''}`);
  return out;
}

export async function cmdWatch(root, cfg, flags, pos) {
  const sub = pos[0] || '';
  if (sub === 'add') {
    const name = pos[1] || '';
    if (!name) fail('usage: recollector watch add <name> --branch <b> | --mail <dir> | --run <id>');
    const hasBranch = flags.branch !== undefined && flags.branch !== true;
    const hasMail = flags.mail !== undefined && flags.mail !== true;
    const hasRun = flags.run !== undefined && flags.run !== true;
    const kind = hasRun ? 'run' : hasBranch ? 'branch' : hasMail ? 'mail' : '';
    if (!kind) fail('usage: recollector watch add <name> --branch <b> | --mail <dir> | --run <id>');
    if (!hasRun && hasBranch && hasMail) fail('choose one of --branch, --mail, or --run');

    const now = nowInZone(cfg);
    const remote = optionText(flags.remote) || 'origin';
    let entry;
    if (kind === 'branch') {
      const target = cleanBranchRef(optionText(flags.branch));
      if (!target) fail('--branch requires a branch name');
      const tip = resolveBranchTip(root, target, {remote, fetch: false});
      entry = {
        name, kind: 'branch', target, remote,
        baseline: tip.sha, localBaseline: tip.localSha, remoteBaseline: tip.remoteSha,
        added: now.stamp, addedMs: now.epochMs,
      };
    } else if (kind === 'mail') {
      const target = posix(optionText(flags.mail)).replace(/^\/+|\/+$/g, '');
      if (!target) fail('--mail requires a directory');
      const cur = listMailEntries(root, cfg, {dir: target, fetch: false}).map(e => e.path);
      entry = {name, kind: 'mail', target, baseline: cur, added: now.stamp, addedMs: now.epochMs};
    } else {
      const target = optionText(flags.run);
      const run = findRun(root, cfg, target);
      const branch = cleanBranchRef(optionText(flags.branch)) || run?.branch || run?.branches?.at(-1) || '';
      const commit = optionText(flags.commit).toLowerCase() || run?.commit || run?.commits?.at(-1) || '';
      const file = optionText(flags.file) || run?.file || '';
      entry = {
        name, kind: 'run', target: run?.id || target, remote,
        ...(branch ? {branch} : {}), ...(commit ? {commit} : {}), ...(file ? {file} : {}),
        baseline: run?.status || 'started', added: now.stamp, addedMs: now.epochMs,
      };
    }

    withRecordsLock(root, () => {
      const next = loadWatches(root, cfg).filter(w => w.name !== name);
      next.push(entry);
      saveWatches(root, cfg, next);
    });
    const baseNote = kind === 'branch'
      ? (entry.baseline ? `tip ${entry.baseline.slice(0, 11)}` : 'no tip yet')
      : kind === 'mail' ? `${entry.baseline.length} file(s)` : entry.baseline;
    console.log(`watching ${name} (${kind}: ${entry.target}, ${baseNote})`);
    return;
  }

  if (sub === 'list' || sub === 'ls') {
    const watches = loadWatches(root, cfg);
    if (!watches.length) { console.log('No watches recorded.'); return; }
    console.log(`WATCHES (${watches.length}):`);
    for (const w of watches) {
      const extra = w.kind === 'branch' && w.baseline ? ` (tip ${w.baseline.slice(0, 11)})`
        : w.kind === 'run' ? ` (${w.baseline}${w.branch ? `, ${w.branch}` : ''}${w.file ? `, ${w.file}` : ''})`
        : '';
      console.log(`- ${w.name}: ${w.kind} ${w.target}${extra}`);
    }
    return;
  }

  if (sub === 'remove' || sub === 'rm' || sub === 'delete') {
    const name = pos[1] || '';
    if (!name) fail('usage: recollector watch remove <name>');
    const removed = withRecordsLock(root, () => {
      const cur = loadWatches(root, cfg);
      const next = cur.filter(w => w.name !== name);
      if (next.length === cur.length) return false;
      saveWatches(root, cfg, next);
      return true;
    });
    if (!removed) fail(`watch not found: ${name}`);
    console.log(`removed watch ${name}`);
    return;
  }

  if (sub) fail(`unknown watch subcommand "${sub}" (expected add, list, remove, or none to wait)`);

  const watches = loadWatches(root, cfg);
  if (!watches.length) {
    console.log('No watches recorded. Add one with: recollector watch add <name> --branch <b> | --mail <dir> | --run <id>');
    return;
  }

  const intervalMs = parsePollMs(flags.interval, 1000);
  const timeoutMs = flags.timeout !== undefined ? parsePollMs(flags.timeout, 0) : 0;
  const deadline = timeoutMs > 0 ? Date.now() + timeoutMs : Infinity;
  const fetch = !flags['no-fetch'];

  let stopped = false;
  const onStop = () => { stopped = true; };
  process.on('SIGINT', onStop);
  process.on('SIGTERM', onStop);

  try {
    while (!stopped) {
      const {moved, nextWatches} = checkWatches(root, cfg, {fetch});
      if (moved.length) {
        withRecordsLock(root, () => saveWatches(root, cfg, nextWatches));
        for (const m of moved) console.log(`MOVED ${m.watch.name} (${m.watch.kind} ${m.watch.target}): ${m.detail}`);
        return;
      }
      if (flags.once) {
        console.log('No watch moved.');
        return;
      }
      if (Date.now() >= deadline) {
        console.error('recollector watch: timed out with no changes');
        process.exitCode = 124;
        return;
      }
      const waitMs = Math.min(intervalMs, Math.max(10, deadline - Date.now()));
      await new Promise(res => setTimeout(res, waitMs));
    }
  } finally {
    process.off('SIGINT', onStop);
    process.off('SIGTERM', onStop);
  }
}
