import {spawn} from 'node:child_process';
import {constants as osConstants} from 'node:os';
import {appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync} from 'node:fs';
import {dirname, join, relative, resolve} from 'node:path';
import {
  CLOSED_STATUSES, cleanBranchRef, clip, escRegex, fail, formatAge, gitTry, hasGitRemote,
  latestItemTimestamp, matchesHolder, nowInZone, optionText, parseList, parseTimestamp, posix,
  readMyLane, redactKeys, rejectInventedTimeFlags, shortStamp, slugify, stampMs, statusKind,
  withRecordsLock, writeFileAtomic,
} from './core.mjs';
import {ensureMergeDriver} from './merge-item.mjs';

export {cleanBranchRef, gitTry, hasGitRemote};

const ANSI_RE = /\x1b\[[0-9;?]*[A-Za-z]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g;
const VERDICT_RE = /^(?:PASS|FAIL|FAULT|ok|not ok)(?:\b|[:\s-]|$)/;
const URL_RE = /https?:\/\/[^\s"'<>)\]]+/g;
const HEX_ONLY_RE = /^[0-9a-f]{7,40}$/;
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
  'for', 'with', 'from', 'into', 'that', 'this', 'the', 'and', 'all', 'its', 'our',
]);
const VERSION_TAG_RE = /^v?\d+(?:\.\d+)+$/i;
const MAIL_SKIP_EXT_RE = /\.(?:png|jpe?g|webp|gif|svg|ico|avif|zip|tar|gz|pdf|mp4|mov|webm|ogg|flac|mp3|wav|aab|apk|msix|wasm|bin|exe|dmg|pkg)$/i;


export const stripAnsi = text => String(text || '').replace(ANSI_RE, '');
export const runsDir = (root, cfg) => join(root, cfg.recordsDir, 'runs');
export const runsJsonlPath = (root, cfg, dateStr) => join(runsDir(root, cfg), `${dateStr}.jsonl`);

export function isPidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try { process.kill(pid, 0); return true; }
  catch (err) { return err.code === 'EPERM'; }
}

export function safeRunName(name) {
  const clean = String(name || '').trim().replace(/[^A-Za-z0-9._-]+/g, '-').replace(/^[.-]+|[.-]+$/g, '');
  if (!clean) fail('run name must contain letters or digits');
  return clean.slice(0, 80);
}

export function formatShellCmd(args) {
  return (args || []).map(a => {
    const s = String(a);
    return !s ? '""' : /^[A-Za-z0-9_./:@%+=,-]+$/.test(s) ? s : JSON.stringify(s);
  }).join(' ');
}

function cleanBranch(raw) {
  const b = String(raw || '').trim().replace(/^['"`]|['"`]$/g, '').replace(/[.,;:!?)'"]+$/, '').replace(/^refs\/heads\//, '');
  if (!b || b === 'HEAD' || b.startsWith('-') || /^\d+$/.test(b) || /^https?:\/\//i.test(b) || /\s/.test(b) || !/[A-Za-z]/.test(b)) return '';
  return b;
}

const pushUnique = (arr, val) => { if (val && !arr.includes(val)) arr.push(val); };

export function extractCommandTargets(cmdArgs) {
  const args = (cmdArgs || []).map(String);
  let branch = '', commit = '';
  for (const a of args) {
    const pm = /\bcommit:([0-9a-f]{7,40})@([^\s,)]+)/i.exec(a);
    if (pm) { commit ||= pm[1].toLowerCase(); branch ||= cleanBranch(pm[2]); }
  }
  const gitIdx = args.findIndex((a, i) => a === 'push' && i > 0 && /(?:^|\/)git$/.test(args[i - 1] === '-C' ? '' : args[0]));
  if (gitIdx >= 0) {
    const rest = [];
    for (let i = gitIdx + 1; i < args.length; i++) {
      const a = args[i];
      if (a === '--') { rest.push(...args.slice(i + 1)); break; }
      if (/^-(?:o|u|-push-option|-receive-pack|-exec|-repo)$/.test(a)) { i++; continue; }
      if (a.startsWith('-')) continue;
      rest.push(a);
    }
    for (const spec of rest.slice(1)) {
      const cleanSpec = spec.replace(/^\+/, '');
      if (cleanSpec.includes(':')) {
        const [src, dst] = cleanSpec.split(':');
        if (HEX_ONLY_RE.test(src)) commit ||= src;
        if (dst) branch ||= cleanBranch(dst);
      } else branch ||= cleanBranch(cleanSpec);
    }
  }
  return {branch, commit};
}

export function parseRunOutput(rawText) {
  const clean = stripAnsi(String(rawText || '')), verdicts = [], urls = [], commits = [], branches = [];
  let lastLine = '';
  for (const rawLine of clean.split(/\r?\n/)) {
    const trimmed = rawLine.trim();
    if (!trimmed) continue;
    lastLine = redactKeys(trimmed);
    if (VERDICT_RE.test(trimmed)) verdicts.push(redactKeys(trimmed));
  }
  for (const m of clean.matchAll(URL_RE)) {
    const u = m[0].replace(/[.,;:!?]+$/, '');
    pushUnique(urls, u);
    const cm = /\/commit\/([0-9a-f]{7,40})\b/i.exec(u);
    if (cm) pushUnique(commits, cm[1].toLowerCase());
  }
  for (const m of clean.matchAll(/\bcommit:([0-9a-f]{7,40})@([^\s,)]+)/gi)) { pushUnique(commits, m[1].toLowerCase()); pushUnique(branches, cleanBranch(m[2])); }
  for (const m of clean.matchAll(/^\s*(?:[+*!-]\s+)?(?:([0-9a-f]{7,40})\.\.\.?([0-9a-f]{7,40})|\[new branch\])\s+\S+\s+->\s+([^\s(]+)/gm)) {
    if (m[1]) pushUnique(commits, m[1].toLowerCase());
    if (m[2]) pushUnique(commits, m[2].toLowerCase());
    pushUnique(branches, cleanBranch(m[3]));
  }
  for (const m of clean.matchAll(/^\s*\[([A-Za-z0-9._/-]+)(?:\s+\([^)]+\))?\s+([0-9a-f]{7,40})\]/gm)) { pushUnique(branches, cleanBranch(m[1])); pushUnique(commits, m[2].toLowerCase()); }
  for (const m of clean.matchAll(/\b(?:commit|sha|rev|HEAD(?:\s+is(?:\s+now)?\s+at)?|pushed|merged|checked)[:=\s]+([0-9a-f]{7,40})\b/gi)) pushUnique(commits, m[1].toLowerCase());
  for (const m of clean.matchAll(/\b([0-9a-f]{7,40})\.\.\.?([0-9a-f]{7,40})\b/g)) { pushUnique(commits, m[1].toLowerCase()); pushUnique(commits, m[2].toLowerCase()); }
  const withoutUrls = clean.replace(URL_RE, ' ');
  for (const m of withoutUrls.matchAll(/(?<![#A-Za-z0-9_-])([0-9a-f]{7,40})(?![A-Za-z0-9_-])/g)) {
    if (m[1].length === 40 || (/[0-9]/.test(m[1]) && /[a-f]/.test(m[1]))) pushUnique(commits, m[1]);
  }
  for (const re of [/\b(?:On|Switched to(?: a new)?|on|to|into|from)\s+branch\s+['"`]?([A-Za-z0-9._/-]+)['"`]?/g, /\bbranch[:=]\s*['"`]?([A-Za-z0-9._/-]+)['"`]?/gi, /\brefs\/heads\/([A-Za-z0-9._/-]+)/g, /\borigin\/([A-Za-z0-9._/-]+)/g]) {
    for (const m of withoutUrls.matchAll(re)) pushUnique(branches, cleanBranch(m[1]));
  }
  return {verdicts, lastLine, commits, branches, urls};
}

function allocateRunLog(root, cfg, dateStr, safeName) {
  const dayDir = join(runsDir(root, cfg), dateStr);
  mkdirSync(dayDir, {recursive: true});
  for (let seq = 1; ; seq++) {
    const stem = seq === 1 ? safeName : `${safeName}-${seq}`, logAbs = join(dayDir, `${stem}.log`);
    if (existsSync(logAbs)) continue;
    writeFileSync(logAbs, '', {flag: 'wx'});
    return {id: `${dateStr}/${stem}`, logAbs, logRel: posix(relative(root, logAbs))};
  }
}

export function upsertRunRecord(root, cfg, dateStr, record) {
  const file = runsJsonlPath(root, cfg, dateStr), line = JSON.stringify(record);
  mkdirSync(dirname(file), {recursive: true});
  const existing = existsSync(file) ? readFileSync(file, 'utf8').split('\n').filter(Boolean) : [];
  let replaced = false;
  const next = existing.map(raw => {
    try { if (JSON.parse(raw).id === record.id) { replaced = true; return line; } } catch {}
    return raw;
  });
  if (!replaced) next.push(line);
  writeFileAtomic(file, next.join('\n') + '\n');
}

export function loadRuns(root, cfg, {date = '', days = 0, parseErrors = null} = {}) {
  const dir = runsDir(root, cfg);
  if (!existsSync(dir)) return [];
  let files = readdirSync(dir).filter(f => /^\d{4}-\d{2}-\d{2}\.jsonl$/.test(f)).sort().reverse();
  if (date) files = files.filter(f => f === `${date}.jsonl`);
  else if (days > 0) files = files.slice(0, days);
  const byId = new Map();
  let seq = 0;
  for (const f of files.slice().reverse()) {
    const fileDate = f.slice(0, 10), abs = join(dir, f), rel = posix(relative(root, abs));
    let rawLines;
    try { rawLines = readFileSync(abs, 'utf8').split('\n'); } catch { continue; }
    rawLines.forEach((raw, idx) => {
      if (!raw.trim()) return;
      let rec;
      try { rec = JSON.parse(raw); } catch (e) { parseErrors?.push({file: rel, error: `line ${idx + 1}: ${e.message}`}); return; }
      const id = rec.id || `${fileDate}/${rec.name || `run-${++seq}`}`, prev = byId.get(id);
      byId.set(id, prev ? {...prev, ...rec, id, date: rec.date || prev.date || fileDate} : {...rec, id, date: rec.date || fileDate});
    });
  }
  return [...byId.values()].sort((a, b) => ((b.endMs || b.startMs || 0) - (a.endMs || a.startMs || 0)) || b.id.localeCompare(a.id));
}

export function findRun(root, cfg, nameOrId, date = '') {
  const needle = String(nameOrId || '').trim();
  if (!needle) return null;
  const all = loadRuns(root, cfg, date ? {date} : {});
  return all.find(r => r.id === needle) || all.find(r => r.name === needle) || all.find(r => r.id.endsWith(`/${needle}`)) || null;
}

export function interruptedRuns(root, cfg, {days = 7, includeResumed = false} = {}) {
  const runs = loadRuns(root, cfg, {days}), finishedByName = new Map();
  for (const r of runs) if (r.end || r.status !== 'started') finishedByName.set(r.name, Math.max(finishedByName.get(r.name) || 0, r.startMs || 0));
  return runs.filter(r => r.status === 'started' && !r.end && !(r.pid && isPidAlive(r.pid)) && (includeResumed || (finishedByName.get(r.name) || 0) <= (r.startMs || 0)));
}

export const resumeCommand = run => { const cmd = run.command || formatShellCmd(run.cmd || []); return cmd ? `recollector run ${run.name} -- ${cmd}` : ''; };

export function formatRunOneLine(r) {
  const state = r.status === 'started' && !r.end ? (r.pid && isPidAlive(r.pid) ? 'running' : 'interrupted') : `exit ${r.exit ?? '?'}`;
  const counts = {};
  for (const v of r.verdicts || []) { const tag = /^(not ok|ok|PASS|FAIL|FAULT)\b/.exec(v)?.[1]; if (tag) counts[tag] = (counts[tag] || 0) + 1; }
  const verdictPart = Object.entries(counts).map(([k, n]) => `${n} ${k}`).join(', ');
  const refPart = r.commits?.length ? `${r.commits.at(-1).slice(0, 12)}${r.branches?.length ? ` on ${r.branches.at(-1)}` : ''}` : (r.branches?.length ? r.branches.at(-1) : '');
  const parts = [state, ...(verdictPart ? [verdictPart] : []), ...(refPart ? [refPart] : [])];
  return `run ${r.name} [${parts.join(' | ')}]${!verdictPart && r.lastLine ? ` — ${clip(r.lastLine, 60)}` : ''}`;
}

export function runActivity(root, cfg, lane = null, hours = 12, limit = 10) {
  const cutoff = nowInZone(cfg).epochMs - hours * 3600000;
  return loadRuns(root, cfg, {days: 2})
    .filter(r => (!lane || !r.lane || r.lane === lane.id) && (r.endMs || r.startMs || 0) >= cutoff)
    .slice(0, limit)
    .map(r => [r.end || r.start || nowInZone(cfg).stamp, r.lane || '', formatRunOneLine(r)]);
}

export async function cmdRun(root, cfg, flags, pos) {
  const rawName = pos[0] || '', cmdArgs = pos.slice(1);
  if (!rawName || !cmdArgs.length) fail('usage: recollector run <name> [--lane LANE] [--branch BRANCH] [--commit SHA] [--file PATH] -- <command...>');
  const name = safeRunName(rawName), startNow = nowInZone(cfg);
  const lane = optionText(flags.lane) || process.env.RECOLLECTOR_LANE || readMyLane(root) || '';
  const inferred = extractCommandTargets(cmdArgs);
  const explicitBranch = cleanBranch(optionText(flags.branch)) || inferred.branch;
  const explicitCommit = optionText(flags.commit).toLowerCase() || inferred.commit;
  const targetFile = optionText(flags.file), command = formatShellCmd(cmdArgs);
  const baseRec = (id, logRel, extra) => ({
    id, name, date: startNow.dateStr, pid: process.pid, cmd: cmdArgs, command,
    start: startNow.stamp, startMs: startNow.epochMs, log: logRel,
    ...(lane ? {lane} : {}), ...(explicitBranch ? {branch: explicitBranch} : {}),
    ...(explicitCommit ? {commit: explicitCommit} : {}), ...(targetFile ? {file: targetFile} : {}), ...extra,
  });
  const {id, logAbs, logRel} = withRecordsLock(root, () => {
    const dir = runsDir(root, cfg);
    mkdirSync(dir, {recursive: true});
    const gi = join(dir, '.gitignore');
    if (!existsSync(gi)) writeFileAtomic(gi, '*.log\n');
    const alloc = allocateRunLog(root, cfg, startNow.dateStr, name);
    upsertRunRecord(root, cfg, startNow.dateStr, baseRec(alloc.id, alloc.logRel, {
      status: 'started', end: null, endMs: null, exit: null, verdicts: [], lastLine: '',
      commits: explicitCommit ? [explicitCommit] : [], branches: explicitBranch ? [explicitBranch] : [], urls: [],
    }));
    return alloc;
  });
  const chunks = [];
  let child;
  try { child = spawn(cmdArgs[0], cmdArgs.slice(1), {cwd: process.cwd(), stdio: ['inherit', 'pipe', 'pipe']}); }
  catch (err) {
    const endNow = nowInZone(cfg), msg = `failed to spawn ${cmdArgs[0]}: ${err.message}`;
    appendFileSync(logAbs, msg + '\n');
    console.error(`recollector run: ${msg}`);
    withRecordsLock(root, () => upsertRunRecord(root, cfg, startNow.dateStr, baseRec(id, logRel, {
      status: 'failed', end: endNow.stamp, endMs: endNow.epochMs, exit: 127, verdicts: [], lastLine: msg,
      commits: explicitCommit ? [explicitCommit] : [], branches: explicitBranch ? [explicitBranch] : [], urls: [],
    })));
    process.exitCode = 127;
    return;
  }
  const onChunk = (stream, chunk) => { chunks.push(chunk); try { appendFileSync(logAbs, chunk); } catch {} stream.write(chunk); };
  child.stdout?.on('data', c => onChunk(process.stdout, c));
  child.stderr?.on('data', c => onChunk(process.stderr, c));
  let interruptedBy = '';
  const forwardSignal = sig => { interruptedBy = sig; try { child.kill(sig); } catch {} };
  process.on('SIGINT', forwardSignal);
  process.on('SIGTERM', forwardSignal);
  const outcome = await new Promise(res => {
    child.once('error', error => res({error, code: 127, signal: null}));
    child.once('close', (code, signal) => res({error: null, code, signal}));
  });
  process.off('SIGINT', forwardSignal);
  process.off('SIGTERM', forwardSignal);
  if (outcome.error) {
    const msg = `failed to run ${cmdArgs[0]}: ${outcome.error.message}`;
    chunks.push(Buffer.from(msg + '\n'));
    try { appendFileSync(logAbs, msg + '\n'); } catch {}
    console.error(`recollector run: ${msg}`);
  }
  const parsed = parseRunOutput(Buffer.concat(chunks).toString('utf8')), commits = [...parsed.commits], branches = [...parsed.branches];
  if (explicitCommit) pushUnique(commits, explicitCommit);
  if (explicitBranch) pushUnique(branches, explicitBranch);
  const killed = !outcome.error && (Boolean(interruptedBy) || (outcome.code === null && Boolean(outcome.signal))), endNow = nowInZone(cfg);
  withRecordsLock(root, () => upsertRunRecord(root, cfg, startNow.dateStr, baseRec(id, logRel, {
    status: killed ? 'started' : (outcome.code === 0 ? 'passed' : 'failed'),
    end: killed ? null : endNow.stamp, endMs: killed ? null : endNow.epochMs, exit: killed ? null : outcome.code,
    ...(killed ? {signal: interruptedBy || outcome.signal} : {}),
    verdicts: parsed.verdicts, lastLine: parsed.lastLine, commits, branches, urls: parsed.urls,
  })));
  process.exitCode = killed ? 128 + (osConstants.signals[interruptedBy || outcome.signal] || 15) : (outcome.code ?? 1);
}

export function cmdRuns(root, cfg, flags, pos) {
  const date = optionText(flags.date), target = pos[0] || '';
  if (target) {
    const r = findRun(root, cfg, target, date);
    if (!r) fail(`no run found matching "${target}"`);
    const state = r.status === 'started' && !r.end ? (r.pid && isPidAlive(r.pid) ? 'running' : 'interrupted') : `exit ${r.exit ?? '?'}`;
    console.log(`RUN ${r.name} (${r.id}): ${state}, start ${r.start}${r.end ? `, end ${r.end}` : ''}`);
    if (r.log) console.log(`  log: ${r.log}`);
    if (r.commits?.length) console.log(`  commits: ${r.commits.join(', ')}`);
    if (r.branches?.length) console.log(`  branches: ${r.branches.join(', ')}`);
    if (r.urls?.length) console.log(`  urls: ${r.urls.join(', ')}`);
    if (r.status === 'started' && !r.end && (!r.pid || !isPidAlive(r.pid))) { const res = resumeCommand(r); if (res) console.log(`  resume: ${res}`); }
    if (r.verdicts?.length) { console.log('VERDICTS:'); for (const v of r.verdicts) console.log(v); }
    if (r.lastLine && !r.verdicts?.includes(r.lastLine)) console.log(`last: ${r.lastLine}`);
    return;
  }
  const queryDate = flags.all ? '' : (date || nowInZone(cfg).dateStr);
  const runs = loadRuns(root, cfg, queryDate ? {date: queryDate} : {});
  if (!runs.length) { console.log(queryDate ? `No runs recorded for ${queryDate}.` : 'No runs recorded.'); return; }
  console.log(`RUNS (${queryDate || 'all'}, ${runs.length}):`);
  for (const r of runs) console.log(`- ${shortStamp(r.end || r.start)}: ${formatRunOneLine(r)}${r.log ? ` (${r.log})` : ''}`);
}


export const watchesFile = (root, cfg) => join(root, cfg.recordsDir, 'watches.json');

export function loadWatchesDetailed(root, cfg) {
  const p = watchesFile(root, cfg);
  if (!existsSync(p)) return {watches: [], error: null};
  try {
    const raw = JSON.parse(readFileSync(p, 'utf8'));
    const list = Array.isArray(raw?.watches) ? raw.watches : (Array.isArray(raw) ? raw : null);
    if (!list) return {watches: [], error: 'watches.json must contain a watches array'};
    return {watches: list.filter(w => w && typeof w === 'object' && typeof w.name === 'string'), error: null};
  } catch (err) {
    return {watches: [], error: `invalid JSON in watches.json: ${err.message}`};
  }
}

export function loadWatches(root, cfg, parseErrors = null) {
  const res = loadWatchesDetailed(root, cfg);
  if (res.error) parseErrors?.push({file: posix(relative(root, watchesFile(root, cfg))), error: res.error});
  return res.watches;
}

export function saveWatches(root, cfg, watches) {
  writeFileAtomic(watchesFile(root, cfg), JSON.stringify({watches}, null, 2) + '\n');
}

export function watchBelongsTo(w, {laneId = '', holder = ''} = {}) {
  if (!laneId && !holder) return true;
  if (holder) {
    const h = holder.trim().toLowerCase();
    if (String(w.holder || '').trim().toLowerCase() === h) return true;
    if (!w.holder && String(w.name || '').toLowerCase().startsWith(`${h}-`)) return true;
    return false;
  }
  const lid = laneId.trim().toLowerCase();
  if (String(w.lane || '').trim().toLowerCase() === lid) return true;
  if (!w.lane) {
    const nm = String(w.name || '').toLowerCase();
    if (nm === lid || nm.startsWith(`${lid}-`)) return true;
  }
  return false;
}

export function resolveBranchTip(root, branch, {remote = 'origin', fetch = false} = {}) {
  const clean = cleanBranchRef(branch);
  if (!clean) return {clean: '', sha: '', ref: '', localSha: '', remoteSha: ''};
  if (fetch && hasGitRemote(root, remote)) gitTry(root, ['fetch', '-q', remote, `+refs/heads/${clean}:refs/remotes/${remote}/${clean}`], 20000);
  const readRef = ref => { const r = gitTry(root, ['rev-parse', '--verify', '-q', ref], 5000); return r.ok ? r.stdout.trim() : ''; };
  const remoteRef = `refs/remotes/${remote}/${clean}`, localRef = `refs/heads/${clean}`;
  const remoteSha = readRef(remoteRef), localSha = readRef(localRef);
  return {clean, sha: remoteSha || localSha || '', ref: remoteSha ? remoteRef : (localSha ? localRef : ''), localSha, remoteSha};
}

export function commitOnBranch(root, commit, branch, {remote = 'origin', fetch = false} = {}) {
  const cleanCommit = String(commit || '').trim().toLowerCase(), clean = cleanBranchRef(branch);
  if (!cleanCommit || !clean) return {onBranch: false, tipSha: '', ref: ''};
  const checkRefs = tip => {
    for (const ref of [tip.remoteSha ? `refs/remotes/${remote}/${clean}` : '', tip.localSha ? `refs/heads/${clean}` : ''].filter(Boolean)) {
      const refSha = ref.startsWith('refs/remotes/') ? tip.remoteSha : tip.localSha;
      if (refSha.toLowerCase().startsWith(cleanCommit) || gitTry(root, ['merge-base', '--is-ancestor', `${cleanCommit}^{commit}`, ref], 10000).ok) {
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
    out.push({refName, shortBranch: refName.replace(/^refs\/(?:remotes\/[^/]+\/|heads\/)/, ''), sha, epochMs: Number.isFinite(sec) && sec > 0 ? sec * 1000 : 0, subject});
  }
  return out;
}

export function parseMailTimestampMs(filename) {
  const m = /(?:^|\/)(\d{4})-?(\d{2})-?(\d{2})[T_-](\d{2})(\d{2})(\d{2})?Z?(?:[^0-9]|$)/i.exec(String(filename || ''));
  if (!m) return 0;
  const mo = Number(m[2]), d = Number(m[3]), hh = Number(m[4]), mm = Number(m[5]), ss = Number(m[6] || 0);
  return mo >= 1 && mo <= 12 && d >= 1 && d <= 31 && hh <= 23 && mm <= 59 && ss <= 59 ? Date.UTC(Number(m[1]), mo - 1, d, hh, mm, ss) : 0;
}

function parseNameDateMs(name) {
  const m = /(?:^|[^0-9])(20\d{2})-?(\d{2})-?(\d{2})(?:[^0-9]|$)/.exec(String(name || ''));
  if (!m) return 0;
  const mo = Number(m[2]), d = Number(m[3]);
  return mo >= 1 && mo <= 12 && d >= 1 && d <= 31 ? Date.UTC(Number(m[1]), mo - 1, d, 12, 0, 0) : 0;
}

function batchGitMailTimes(root, mRef, folder, limit = 10) {
  const times = new Map(), prefix = `${folder}/`;
  const r = gitTry(root, ['log', '-n', String(limit), '--format=__T__%ct', '--name-only', mRef, '--', prefix], 10000);
  if (!r.ok) return times;
  let curMs = 0;
  for (const raw of r.stdout.split('\n')) {
    const line = raw.trim();
    if (!line) continue;
    if (line.startsWith('__T__')) { const sec = Number(line.slice(5)); curMs = Number.isFinite(sec) && sec > 0 ? sec * 1000 : 0; continue; }
    if (curMs && line.startsWith(prefix) && !times.has(line)) times.set(line, curMs);
  }
  return times;
}

const readSubjectFromText = text => /^Subject:\s*(.+)$/im.exec(String(text || '').slice(0, 2048))?.[1]?.trim() || '';

function mailBranchRef(root, cfg, {fetch = false, gitRefs = null} = {}) {
  const remote = cfg.raw?.mail?.remote || cfg.mail?.remote || 'origin', branch = cfg.raw?.mail?.branch || cfg.mail?.branch || 'mail';
  if (fetch && hasGitRemote(root, remote)) gitTry(root, ['fetch', '-q', remote, `+refs/heads/${branch}:refs/remotes/${remote}/${branch}`], 15000);
  const candidates = [`refs/remotes/${remote}/${branch}`, `refs/heads/${branch}`, 'refs/remotes/origin/mail', 'refs/heads/mail'];
  if (!fetch && Array.isArray(gitRefs)) {
    const refNames = new Set(gitRefs.map(r => r.refName));
    return candidates.find(c => refNames.has(c)) || '';
  }
  return candidates.find(c => gitTry(root, ['rev-parse', '--verify', '-q', c], 5000).ok) || '';
}

export function listMailEntries(root, cfg, {dir = '', fetch = false, includeDone = false, gitRefs = null} = {}) {
  const folder = posix(dir || cfg.raw?.mail?.folder || cfg.mail?.folder || 'mail').replace(/^\/+|\/+$/g, ''), byPath = new Map();
  const walkDisk = (absDir, relDir) => {
    if (!existsSync(absDir)) return;
    for (const d of readdirSync(absDir, {withFileTypes: true})) {
      if (d.isDirectory()) { if (includeDone || d.name !== 'done') walkDisk(join(absDir, d.name), `${relDir}/${d.name}`); }
      else if (d.isFile() && d.name !== 'ALERT.md' && d.name !== 'CLEANUPS.md') {
        const abs = join(absDir, d.name), p = `${relDir}/${d.name}`;
        let epochMs = parseMailTimestampMs(d.name);
        if (!epochMs) { try { epochMs = statSync(abs).mtimeMs; } catch {} }
        byPath.set(p, {path: p, base: d.name, epochMs, source: 'disk', readSubject: () => { try { return readSubjectFromText(readFileSync(abs, 'utf8')); } catch { return ''; } }});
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
        if (!p || byPath.has(p) || (!includeDone && /\/done\//.test(p))) continue;
        const base = p.split('/').pop() || '';
        if (!base || base === 'ALERT.md' || base === 'CLEANUPS.md' || MAIL_SKIP_EXT_RE.test(base)) continue;
        let epochMs = parseMailTimestampMs(base) || parseMailTimestampMs(p) || parseNameDateMs(p);
        if (!epochMs) { gitTimes ||= batchGitMailTimes(root, mRef, folder, 5); epochMs = gitTimes.get(p) || 0; }
        byPath.set(p, {path: p, base, epochMs, source: 'git', readSubject: () => { const s = gitTry(root, ['show', `${mRef}:${p}`], 5000); return s.ok ? readSubjectFromText(s.stdout) : ''; }});
      }
    }
  }
  return [...byPath.values()].sort((a, b) => a.path.localeCompare(b.path));
}

function batchGitDirTimes(root, dirs) {
  const times = new Map(), prefixes = dirs.map(d => `${d}/`);
  const r = gitTry(root, ['log', '-n', '200', '--format=__T__%ct', '--name-only', 'HEAD'], 10000);
  if (!r.ok) return times;
  let curMs = 0;
  for (const raw of r.stdout.split('\n')) {
    const line = raw.trim();
    if (!line) continue;
    if (line.startsWith('__T__')) { const sec = Number(line.slice(5)); curMs = Number.isFinite(sec) && sec > 0 ? sec * 1000 : 0; continue; }
    if (!curMs) continue;
    for (let i = 0; i < prefixes.length; i++) {
      if (!line.startsWith(prefixes[i])) continue;
      const child = line.slice(prefixes[i].length).split('/')[0];
      if (child && !times.has(`${dirs[i]}/${child}`)) times.set(`${dirs[i]}/${child}`, curMs);
      break;
    }
  }
  return times;
}

export function listReturnEntries(root, cfg, gitRefs = null) {
  const out = [], seen = new Set(), nowZ = nowInZone(cfg);
  const dirs = (Array.isArray(cfg.raw?.inputs) ? cfg.raw.inputs.filter(i => i && (typeof i === 'string' || i.dir)) : []).map(i => posix(String(i.dir || i)).replace(/\/+$/, ''));
  const trackedByDir = new Map();
  let anyTracked = false;
  for (const dir of dirs) {
    const tracked = new Set(), listed = gitTry(root, ['ls-tree', '--name-only', 'HEAD', '--', `${dir}/`], 10000);
    if (listed.ok) for (const raw of listed.stdout.split('\n')) { const p = raw.trim(); if (p) tracked.add(p); }
    trackedByDir.set(dir, tracked);
    if (tracked.size) anyTracked = true;
  }
  const gitTimes = anyTracked ? batchGitDirTimes(root, dirs) : new Map();
  for (const dir of dirs) {
    const absDir = join(root, dir), tracked = trackedByDir.get(dir) || new Set();
    if (existsSync(absDir)) {
      for (const d of readdirSync(absDir, {withFileTypes: true})) {
        if (d.name.startsWith('.')) continue;
        const p = `${dir}/${d.name}`;
        let epochMs = 0;
        if (tracked.has(p)) epochMs = gitTimes.get(p) || parseNameDateMs(d.name);
        else { try { epochMs = statSync(join(absDir, d.name)).mtimeMs; } catch {} }
        if (!seen.has(p)) { seen.add(p); out.push({name: d.name, path: p, epochMs, stamp: '', source: tracked.has(p) ? 'git-input' : 'input', summary: `return ${d.name} (${p})`}); }
      }
    }
    for (const p of tracked) {
      if (seen.has(p)) continue;
      const name = p.split('/').pop() || p;
      seen.add(p);
      out.push({name, path: p, epochMs: gitTimes.get(p) || parseNameDateMs(name), stamp: '', source: 'git-input', summary: `return ${name} (${p})`});
    }
  }
  for (const ref of gitRefs || scanGitRefs(root)) {
    if (!/(?:^|[/-])return(?:[/-]|$)/i.test(ref.shortBranch)) continue;
    const key = `branch:${ref.shortBranch}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({name: ref.shortBranch, path: ref.shortBranch, epochMs: ref.epochMs, stamp: '', source: 'branch', sha: ref.sha, summary: `return branch ${ref.shortBranch} (${ref.sha.slice(0, 7)})`});
  }
  const journalPath = join(root, cfg.recordsDir, 'lanes', 'journal.tsv');
  if (existsSync(journalPath)) {
    for (const line of readFileSync(journalPath, 'utf8').split('\n')) {
      if (!line.trim()) continue;
      const [st = '', , what = ''] = line.split('\t');
      if (!/\breturn\b/i.test(what)) continue;
      const key = `journal:${st}:${what}`;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push({name: what.replace(/^return(?:\s+filed)?\s*[:\-]?\s*/i, '').trim() || what, path: what, epochMs: stampMs(st, cfg, nowZ), stamp: st, source: 'journal', summary: what});
    }
  }
  return out;
}

export function packetCodeOf(w) {
  return /(?:^|\b)packet\s+([A-Z0-9][A-Z0-9_-]{2,})\b/i.exec(w.title || '')?.[1]
    || /(?:^|\b)packet\s+([A-Z0-9][A-Z0-9_-]{2,})\b/i.exec(w.holder || '')?.[1]
    || ((w.tags || []).some(t => t.toLowerCase() === 'packet') ? (w.tags || []).find(t => t.toLowerCase() !== 'packet' && t.length >= 3) || '' : '');
}

export function buildTagCounts(work) {
  const counts = new Map();
  for (const w of work || []) for (const t of w.tags || []) { const low = String(t || '').toLowerCase(); if (low) counts.set(low, (counts.get(low) || 0) + 1); }
  return counts;
}

export function itemMatchTokens(w, cfg = null, {includeHolder = false, tagCounts = null} = {}) {
  const tokens = new Set(), add = raw => { const t = String(raw || '').trim(); if (t.length >= 3) tokens.add(t); };
  add(packetCodeOf(w));
  const laneM = /\blane\s+([a-z0-9][a-z0-9_-]{2,})\b/i.exec(w.title || '');
  if (laneM && !GENERIC_LANE_WORDS.has(laneM[1].toLowerCase())) add(laneM[1]);
  for (const src of [w.title, w.holder, w.next]) for (const m of String(src || '').matchAll(/\b[A-Z]{2,}(?:-[A-Z0-9]+)+\b/g)) add(m[0]);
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
    const primary = String(w.holder).trim().split(/[;,(]/)[0].trim(), low = primary.toLowerCase();
    if (primary && !GENERIC_HOLDERS.has(low)) { add(primary); const sl = slugify(primary, 48); if (sl.length >= 3 && !GENERIC_HOLDERS.has(sl)) add(sl); }
  }
  return [...tokens];
}

export function compileTokenMatcher(tokens) {
  const list = (tokens || []).filter(Boolean);
  if (!list.length) return () => false;
  const re = new RegExp(`(?:^|[^A-Za-z0-9])(?:${list.map(escRegex).join('|')})(?=$|[^A-Za-z0-9])`, 'i');
  return text => Boolean(text) && re.test(String(text));
}

export const textMatchesTokens = (text, tokens) => compileTokenMatcher(tokens)(text);

function parsePollMs(raw, fallbackMs) {
  if (raw === undefined || raw === null || raw === '' || raw === true) return fallbackMs;
  const s = String(raw).trim().toLowerCase();
  const msM = /^(\d+(?:\.\d+)?)\s*ms$/.exec(s); if (msM) return Math.max(10, Math.round(Number(msM[1])));
  const sM = /^(\d+(?:\.\d+)?)\s*s(?:ec(?:ond)?s?)?$/.exec(s); if (sM) return Math.max(10, Math.round(Number(sM[1]) * 1000));
  const mM = /^(\d+(?:\.\d+)?)\s*m(?:in(?:ute)?s?)?$/.exec(s); if (mM) return Math.max(10, Math.round(Number(mM[1]) * 60000));
  const hM = /^(\d+(?:\.\d+)?)\s*h(?:ours?)?$/.exec(s); if (hM) return Math.round(Number(hM[1]) * 3600000);
  const dM = /^(\d+(?:\.\d+)?)\s*d(?:ays?)?$/.exec(s); if (dM) return Math.round(Number(dM[1]) * 86400000);
  const n = Number(s);
  if (Number.isFinite(n) && n > 0) return Math.max(10, Math.round(n < 20 ? n * 1000 : n));
  fail(`invalid duration "${raw}" (expected e.g. 50ms, 2s, 1m, 1h, 1d)`);
}

export function nextDueMs(cfg, at, everyMs, afterMs = Date.now()) {
  const [hh, mm] = at.split(':').map(Number), day = nowInZone(cfg, new Date(afterMs));
  let due = Date.UTC(day.year, day.month - 1, day.day, hh, mm) - day.offsetMs;
  while (due > afterMs) due -= everyMs;
  while (due <= afterMs) due += everyMs;
  return due;
}

function checkSingleWatch(root, cfg, w, {fetch = false} = {}) {
  if (w.kind === 'branch') {
    const tip = resolveBranchTip(root, w.target, {remote: w.remote || 'origin', fetch});
    const baseSet = new Set([w.baseline, w.localBaseline, w.remoteBaseline].filter(Boolean));
    const movedSha = [tip.remoteSha, tip.localSha].find(s => s && !baseSet.has(s)) || '';
    if (!movedSha) return null;
    const subject = gitTry(root, ['log', '-1', '--format=%s', movedSha], 5000).stdout.trim();
    return {
      watch: w,
      detail: `${w.baseline ? w.baseline.slice(0, 11) : 'none'} -> ${movedSha.slice(0, 11)}${subject ? ` (${clip(subject, 70)})` : ''}`,
      updatedWatch: {...w, baseline: movedSha, localBaseline: tip.localSha || '', remoteBaseline: tip.remoteSha || ''},
    };
  }
  if (w.kind === 'time') {
    const now = Date.now();
    if (now < w.baseline) return null;
    return {watch: w, detail: `due ${nowInZone(cfg, new Date(w.baseline)).stamp}: ${w.do}`, updatedWatch: {...w, baseline: nextDueMs(cfg, w.target, w.every, now)}};
  }
  if (w.kind === 'mail') {
    const entries = listMailEntries(root, cfg, {dir: w.target, fetch}), prev = new Set(Array.isArray(w.baseline) ? w.baseline : []);
    const added = entries.filter(e => !prev.has(e.path));
    if (!added.length) return null;
    return {watch: w, detail: added.map(e => e.base).slice(0, 5).join(', ') + (added.length > 5 ? ` (+${added.length - 5} more)` : ''), updatedWatch: {...w, baseline: entries.map(e => e.path)}};
  }
  if (w.kind === 'run') {
    const run = findRun(root, cfg, w.target);
    if (run && run.end && run.status !== 'started' && w.baseline === 'started') {
      return {watch: w, detail: `finished exit ${run.exit}${run.verdicts?.length ? ` (${run.verdicts.length} verdict line(s))` : ''}`, updatedWatch: {...w, baseline: run.status}};
    }
    const branch = w.branch || run?.branch || run?.branches?.at(-1) || '', commit = w.commit || run?.commit || run?.commits?.at(-1) || '';
    if (branch && commit && w.baseline === 'started') {
      const res = commitOnBranch(root, commit, branch, {remote: w.remote || 'origin', fetch});
      if (res.onBranch) return {watch: w, detail: `${branch} is ${res.tipSha.slice(0, 11)}, it landed`, updatedWatch: {...w, baseline: 'landed'}};
    }
    const file = w.file || run?.file || '';
    if (file && w.baseline === 'started') {
      const abs = resolve(root, file);
      if (existsSync(abs) && statSync(abs).size > 0) return {watch: w, detail: `${file} exists, it landed`, updatedWatch: {...w, baseline: 'landed'}};
    }
    if (run && run.status === 'started' && !run.end && run.pid && !isPidAlive(run.pid) && w.baseline === 'started') {
      return {watch: w, detail: 'interrupted (process exited without finishing)', updatedWatch: {...w, baseline: 'interrupted'}};
    }
  }
  return null;
}

export function checkWatches(root, cfg, {fetch = false, only = () => true} = {}) {
  const watches = loadWatches(root, cfg), moved = [];
  const nextWatches = watches.map(w => {
    const hit = only(w) && checkSingleWatch(root, cfg, w, {fetch});
    if (hit) { moved.push(hit); return hit.updatedWatch; }
    return w;
  });
  return {watches, moved, nextWatches};
}

function describeRunRecovery(root, run, {watch = null, fetch = false} = {}) {
  const name = watch ? watch.name : run.name, id = run?.id || watch?.target || name;
  const branch = watch?.branch || run?.branch || run?.branches?.at(-1) || '';
  const commit = watch?.commit || run?.commit || run?.commits?.at(-1) || '';
  const file = watch?.file || run?.file || '', resCmd = run ? resumeCommand(run) : '';
  if (run && run.end && run.status !== 'started') return `WATCH ${name} (run ${id}): finished (exit ${run.exit})`;
  if (branch && commit) {
    const res = commitOnBranch(root, commit, branch, {remote: watch?.remote || 'origin', fetch});
    const shortC = commit.slice(0, 11), shortTip = res.tipSha ? res.tipSha.slice(0, 11) : 'missing';
    return res.onBranch ? `push of ${shortC}: ${branch} is ${shortTip}, it landed${watch ? ` (watch ${name})` : ''}`
      : `push of ${shortC}: ${branch} is ${shortTip}, not landed, run it again${resCmd ? ` (${resCmd})` : ''}`;
  }
  if (file) {
    const abs = resolve(root, file);
    return existsSync(abs) && statSync(abs).size > 0 ? `RUN ${run?.name || name}: ${file} exists, it landed`
      : `RUN ${run?.name || name}: ${file} missing, not landed, run it again${resCmd ? ` (${resCmd})` : ''}`;
  }
  if (run && run.pid && isPidAlive(run.pid)) return `RUN ${run.name} (${id}): still running (pid ${run.pid})`;
  return `INTERRUPTED ${run?.name || name} (${id}): started ${shortStamp(run?.start || watch?.added || '')}, interrupted${resCmd ? ` — resume: ${resCmd}` : ''}`;
}

export function sessionStartLines(root, cfg, {fetch = false, laneId = '', holder = '', all = false} = {}) {
  const lines = [];
  try { ensureMergeDriver(root); } catch {}
  const {watches: allWatches, error} = loadWatchesDetailed(root, cfg);
  if (error) lines.push(`WATCHES FILE ERROR: ${error}`);
  const scope = !all && (laneId || holder) ? {laneId, holder} : null;
  const watches = scope ? allWatches.filter(w => watchBelongsTo(w, scope)) : allWatches;
  const otherWatches = scope ? allWatches.length - watches.length : 0;
  const handledRunIds = new Set();
  let rearmed = 0;
  for (const w of watches) {
    if (w.kind !== 'run') continue;
    const run = findRun(root, cfg, w.target);
    handledRunIds.add(w.target);
    if (run) { handledRunIds.add(run.id); handledRunIds.add(run.name); }
    lines.push(describeRunRecovery(root, run, {watch: w, fetch}));
  }
  for (const r of interruptedRuns(root, cfg)) {
    if (handledRunIds.has(r.id) || handledRunIds.has(r.name)) continue;
    if (scope?.laneId && r.lane && r.lane !== scope.laneId) continue;
    lines.push(describeRunRecovery(root, r, {fetch}));
  }
  for (const w of watches) {
    if (w.kind === 'run') continue;
    const hit = checkSingleWatch(root, cfg, w, {fetch});
    if (hit) lines.push(w.kind === 'time' ? `DUE ${w.name}: ${hit.detail}` : `WATCH ${w.name} (${w.kind} ${w.target}): MOVED — ${hit.detail}`);
    else { rearmed++; lines.push(`WATCH ${w.name}: re-armed (${w.kind} ${w.target})`); }
  }
  if (otherWatches > 0) lines.push(`Other watches: ${otherWatches} (recollector watch list --all)`);
  if (rearmed > 0) lines.push('Watches re-armed: run `recollector watch` to wait for changes.');
  return lines;
}

export function cmdSessionStart(root, cfg, flags = {}) {
  const laneId = flags.all ? '' : (optionText(flags.lane) || process.env.RECOLLECTOR_LANE || readMyLane(root) || '');
  const holder = flags.all ? '' : optionText(flags.holder);
  const lines = sessionStartLines(root, cfg, {fetch: !flags['no-fetch'], laneId, holder, all: Boolean(flags.all)});
  if (!lines.length) { console.log('Session start: no interrupted runs and no active watches.'); return; }
  for (const l of lines) console.log(l);
}

const matchGlobSimple = (pattern, text) => new RegExp('^' + String(pattern || '').replace(/[.+^$${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.') + '$', 'i').test(String(text || ''));
const isBranchWorkItem = w => parseList(w.meta?.branches).length > 0 || /\([a-z0-9_-]+\/[a-z0-9._-]+\)/i.test(String(w.title || ''));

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

export function silentBoardLines(root, cfg, {compact = false, level = 0, lane = null, holder = '', nowZ = null, work = null, cache = null} = {}) {
  const scopeKey = `${lane ? lane.id : '*'}:${holder || '*'}`;
  let data = cache?.silentByScope?.get(scopeKey);
  if (!data) {
    const now = nowZ || nowInZone(cfg);
    const silentHours = Number(cfg.raw?.watch?.silentHours), defaultSilentMs = (Number.isFinite(silentHours) && silentHours > 0 ? silentHours : DEFAULT_SILENT_HOURS) * 3600000;
    const branchMins = Number(cfg.raw?.watch?.branchSilentMinutes), branchSilentMs = (Number.isFinite(branchMins) && branchMins > 0 ? branchMins : DEFAULT_BRANCH_SILENT_MINUTES) * 60000;
    const people = new Set([...(cfg.raw?.holders?.people || []), 'the owner', 'owner'].map(s => String(s).toLowerCase()));
    const candidates = (work || []).filter(w => {
      if (lane && (w.meta?.lane || '') !== lane.id) return false;
      const st = (w.status || '').toLowerCase();
      if (CLOSED_STATUSES.has(w.status) || ['parked', 'idea', 'queued', 'waiting on the owner'].includes(st) || ['parked', 'idea'].includes(statusKind(w))) return false;
      if ((w.tags || []).some(t => t.toLowerCase() === 'owner')) return false;
      const h = String(w.holder || '').trim() || packetCodeOf(w);
      if (!h || people.has(h.toLowerCase())) return false;
      const ts = latestItemTimestamp(w, now, cfg), dueTs = w.due ? parseTimestamp(w.due, now.offsetMs, cfg.timezone) : null;
      const lastMs = ts?.epochMs || 0, ageMs = lastMs ? Math.max(0, now.epochMs - lastMs) : Infinity;
      const threshMs = itemSilentThresholdMs(w, h, cfg, defaultSilentMs, branchSilentMs);
      return dueTs ? ((now.epochMs > dueTs.epochMs && lastMs < dueTs.epochMs) || ageMs > threshMs) : ageMs > threshMs;
    });
    const allSilent = [];
    if (candidates.length) {
      const gitRefs = cache?.gitRefs ?? scanGitRefs(root);
      const mailEntries = cache?.mailEntries ?? listMailEntries(root, cfg, {gitRefs}).sort((a, b) => (b.epochMs || 0) - (a.epochMs || 0));
      const returnEntries = cache?.returnEntries ?? listReturnEntries(root, cfg, gitRefs);
      const runs = cache?.runs ?? loadRuns(root, cfg, {days: 7});
      const tagCounts = cache?.tagCounts ?? buildTagCounts(work);
      if (cache) Object.assign(cache, {gitRefs, mailEntries, returnEntries, runs, tagCounts});
      let gitSubjectReads = 0;
      for (const w of candidates) {
        const h = String(w.holder || '').trim() || packetCodeOf(w);
        const ts = latestItemTimestamp(w, now, cfg);
        let last = ts ? {epochMs: ts.epochMs, stamp: ts.stamp, what: 'item updated'} : null;
        const consider = (epochMs, stamp, what) => { if (Number.isFinite(epochMs) && epochMs > 0 && (!last || epochMs > last.epochMs)) last = {epochMs, stamp: stamp || nowInZone(cfg, new Date(epochMs)).stamp, what}; };
        const matches = compileTokenMatcher(itemMatchTokens(w, cfg, {includeHolder: true, tagCounts}));
        const explicitBranches = new Set(parseList(w.meta?.branches).map(b => cleanBranchRef(b).toLowerCase()));
        const titleBranch = /\(([a-z0-9_-]+\/[a-z0-9._-]+)\)/i.exec(String(w.title || ''));
        if (titleBranch) explicitBranches.add(cleanBranchRef(titleBranch[1]).toLowerCase());
        for (const ref of gitRefs) if (ref.epochMs && (!last || ref.epochMs > last.epochMs) && (explicitBranches.has(ref.shortBranch.toLowerCase()) || matches(ref.shortBranch))) consider(ref.epochMs, '', `commit ${ref.sha.slice(0, 7)} on ${ref.shortBranch}`);
        for (const ret of returnEntries) if (ret.epochMs && (!last || ret.epochMs > last.epochMs) && matches(`${ret.name} ${ret.path}`)) consider(ret.epochMs, ret.stamp, `return ${ret.name}`);
        for (const m of mailEntries) {
          if (!m.epochMs || (last && m.epochMs <= last.epochMs)) break;
          if (matches(`${m.base} ${m.path}`)) { consider(m.epochMs, '', `mail ${m.base}`); continue; }
          if (m._subject === undefined) {
            if (m.source === 'git') { if (gitSubjectReads >= MAX_GIT_SUBJECT_READS || now.epochMs - m.epochMs > 72 * 3600000) continue; gitSubjectReads++; }
            m._subject = m.readSubject();
          }
          if (m._subject && matches(m._subject)) consider(m.epochMs, '', `mail "${clip(m._subject, 40)}"`);
        }
        for (const r of runs) {
          const rMs = r.endMs || r.startMs || 0;
          if (rMs && (!last || rMs > last.epochMs) && matches(`${r.name} ${r.id} ${r.command || ''} ${(r.branches || []).join(' ')}`)) consider(rMs, r.end || r.start, `run ${r.name}`);
        }
        const dueTs = w.due ? parseTimestamp(w.due, now.offsetMs, cfg.timezone) : null;
        const lastMs = last?.epochMs || 0, ageMs = lastMs ? Math.max(0, now.epochMs - lastMs) : Infinity;
        const threshMs = itemSilentThresholdMs(w, h, cfg, defaultSilentMs, branchSilentMs);
        if (dueTs ? ((now.epochMs > dueTs.epochMs && lastMs < dueTs.epochMs) || ageMs > threshMs) : ageMs > threshMs) allSilent.push({item: w, holder: h, last, ageMs});
      }
      allSilent.sort((a, b) => b.ageMs - a.ageMs || a.item.id.localeCompare(b.item.id));
    }
    const mine = holder ? allSilent.filter(s => matchesHolder(s.item, holder)) : allSilent;
    data = {mine, otherCount: allSilent.length - mine.length};
    if (cache) (cache.silentByScope ??= new Map()).set(scopeKey, data);
  }
  const {mine, otherCount} = data;
  if (!mine.length && !otherCount) return [];
  const max = compact ? (level >= 2 ? 2 : 3) : Infinity, out = [];
  for (const s of mine.slice(0, max)) {
    const lastStr = s.last ? `${s.last.what} ${shortStamp(s.last.stamp)} (${formatAge(s.ageMs)} ago)` : 'never heard';
    out.push(`SILENT ${clip(s.holder, compact ? 24 : 36)}: ${clip(s.item.title, compact ? 44 : 70)} — last: ${lastStr}${compact ? '' : ` [${s.item.id.slice(0, 40)}]`}`);
  }
  if (mine.length > max) out.push(`  + ${mine.length - max} more silent: recollector board${lane ? ` ${lane.id}` : ''}`);
  if (otherCount > 0) out.push(`Other holders silent: ${otherCount} (recollector board${lane ? ` ${lane.id}` : ''})`);
  return out;
}

export async function cmdWatch(root, cfg, flags, pos) {
  const sub = pos[0] || '';
  if (sub === 'add') {
    rejectInventedTimeFlags(flags, new Set(['at']));
    const name = pos[1] || '';
    if (!name) fail('usage: recollector watch add <name> --branch <b> | --mail <dir> | --run <id> | --at HH:MM [--every 1d] --do "<duty>"');
    const hasBranch = flags.branch !== undefined && flags.branch !== true;
    const hasMail = flags.mail !== undefined && flags.mail !== true;
    const hasRun = flags.run !== undefined && flags.run !== true;
    const hasAt = flags.at !== undefined && flags.at !== true;
    const kind = hasRun ? 'run' : hasBranch ? 'branch' : hasMail ? 'mail' : hasAt ? 'time' : '';
    if (!kind) fail('usage: recollector watch add <name> --branch <b> | --mail <dir> | --run <id> | --at HH:MM [--every 1d] --do "<duty>"');
    if (!hasRun && hasBranch && hasMail) fail('choose one of --branch, --mail, or --run');
    const now = nowInZone(cfg), remote = optionText(flags.remote) || 'origin';
    const lane = optionText(flags.lane), holder = optionText(flags.holder);
    const owner = {...(lane ? {lane} : {}), ...(holder ? {holder} : {})};
    let entry;
    if (kind === 'branch') {
      const target = cleanBranchRef(optionText(flags.branch));
      if (!target) fail('--branch requires a branch name');
      const tip = resolveBranchTip(root, target, {remote, fetch: false});
      entry = {name, kind: 'branch', target, remote, ...owner, baseline: tip.sha, localBaseline: tip.localSha, remoteBaseline: tip.remoteSha, added: now.stamp, addedMs: now.epochMs};
    } else if (kind === 'time') {
      const target = optionText(flags.at), duty = optionText(flags.do);
      if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(target)) fail('--at takes a time HH:MM in the records\' zone');
      if (!duty) fail('--do takes the duty: what the agent does when it falls due');
      const every = parsePollMs(flags.every || '1d', 86400000);
      if (every < 60000) fail('--every is at least 1m');
      entry = {name, kind: 'time', target, every, do: duty, ...owner, baseline: nextDueMs(cfg, target, every, now.epochMs), added: now.stamp, addedMs: now.epochMs};
    } else if (kind === 'mail') {
      const target = posix(optionText(flags.mail)).replace(/^\/+|\/+$/g, '');
      if (!target) fail('--mail requires a directory');
      entry = {name, kind: 'mail', target, ...owner, baseline: listMailEntries(root, cfg, {dir: target, fetch: false}).map(e => e.path), added: now.stamp, addedMs: now.epochMs};
    } else {
      const target = optionText(flags.run), run = findRun(root, cfg, target);
      const branch = cleanBranchRef(optionText(flags.branch)) || run?.branch || run?.branches?.at(-1) || '';
      const commit = optionText(flags.commit).toLowerCase() || run?.commit || run?.commits?.at(-1) || '';
      const file = optionText(flags.file) || run?.file || '';
      entry = {name, kind: 'run', target: run?.id || target, remote, ...owner, ...(branch ? {branch} : {}), ...(commit ? {commit} : {}), ...(file ? {file} : {}), baseline: run?.status || 'started', added: now.stamp, addedMs: now.epochMs};
    }
    withRecordsLock(root, () => {
      const next = loadWatches(root, cfg).filter(w => w.name !== name);
      next.push(entry);
      saveWatches(root, cfg, next);
    });
    const baseNote = kind === 'branch' ? (entry.baseline ? `tip ${entry.baseline.slice(0, 11)}` : 'no tip yet')
      : kind === 'mail' ? `${entry.baseline.length} file(s)`
      : kind === 'time' ? `next ${nowInZone(cfg, new Date(entry.baseline)).stamp}` : entry.baseline;
    console.log(`watching ${name} (${kind}: ${entry.target}, ${baseNote})`);
    return;
  }

  if (sub === 'list' || sub === 'ls') {
    const {watches, error} = loadWatchesDetailed(root, cfg);
    if (error) console.error(`Warning: ${error}`);
    if (!watches.length) { console.log('No watches recorded.'); return; }
    const laneId = flags.all ? '' : (optionText(flags.lane) || process.env.RECOLLECTOR_LANE || readMyLane(root) || '');
    const holder = flags.all ? '' : optionText(flags.holder);
    const scope = laneId || holder ? {laneId, holder} : null;
    const shown = scope ? watches.filter(w => watchBelongsTo(w, scope)) : watches;
    const hidden = watches.length - shown.length;
    const label = holder ? ` for ${holder}` : laneId ? ` for lane ${laneId}` : '';
    console.log(`WATCHES (${shown.length}${label}):`);
    for (const w of shown) {
      const extra = w.kind === 'branch' && w.baseline ? ` (tip ${w.baseline.slice(0, 11)})`
        : w.kind === 'run' ? ` (${w.baseline}${w.branch ? `, ${w.branch}` : ''}${w.file ? `, ${w.file}` : ''})`
        : w.kind === 'time' ? ` every ${w.every / 3600000} h, next ${nowInZone(cfg, new Date(w.baseline)).stamp}: ${w.do}` : '';
      const own = [w.lane ? `lane:${w.lane}` : '', w.holder ? `holder:${w.holder}` : ''].filter(Boolean).join(', ');
      console.log(`- ${w.name}: ${w.kind} ${w.target}${extra}${own ? ` [${own}]` : ''}`);
    }
    if (hidden > 0) console.log(`Other watches: ${hidden} (recollector watch list --all)`);
    return;
  }

  if (sub === 'remove' || sub === 'rm' || sub === 'delete') {
    const name = pos[1] || '';
    if (!name) fail('usage: recollector watch remove <name>');
    const removed = withRecordsLock(root, () => {
      const cur = loadWatches(root, cfg), next = cur.filter(w => w.name !== name);
      if (next.length === cur.length) return false;
      saveWatches(root, cfg, next);
      return true;
    });
    if (!removed) fail(`watch not found: ${name}`);
    console.log(`removed watch ${name}`);
    return;
  }

  const names = new Set(pos), all = loadWatches(root, cfg);
  const unknown = [...names].filter(n => !all.some(w => w.name === n));
  if (unknown.length) fail(`no watch named ${unknown.join(', ')} (recollector watch list)`);
  const scopeLane = !names.size && !flags.all ? optionText(flags.lane) : '';
  const scopeHolder = !names.size && !flags.all ? optionText(flags.holder) : '';
  const mine = w => (names.size ? names.has(w.name) : (scopeLane || scopeHolder ? watchBelongsTo(w, {laneId: scopeLane, holder: scopeHolder}) : true));
  if (!all.filter(mine).length) {
    console.log('No watches recorded. Add one with: recollector watch add <name> --branch <b> | --mail <dir> | --run <id> | --at HH:MM --do "<duty>"');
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
      const {moved} = checkWatches(root, cfg, {fetch, only: mine});
      if (moved.length) {
        withRecordsLock(root, () => {
          const byName = new Map(moved.map(m => [m.watch.name, m.updatedWatch]));
          saveWatches(root, cfg, loadWatches(root, cfg).map(w => byName.get(w.name) || w));
        });
        for (const m of moved) console.log(m.watch.kind === 'time' ? `DUE ${m.watch.name}: ${m.detail}` : `MOVED ${m.watch.name} (${m.watch.kind} ${m.watch.target}): ${m.detail}`);
        return;
      }
      if (flags.once) { console.log('No watch moved.'); return; }
      if (Date.now() >= deadline) { console.error('recollector watch: timed out with no changes'); process.exitCode = 124; return; }
      await new Promise(res => setTimeout(res, Math.min(intervalMs, Math.max(10, deadline - Date.now()))));
    }
  } finally {
    process.off('SIGINT', onStop);
    process.off('SIGTERM', onStop);
  }
}
