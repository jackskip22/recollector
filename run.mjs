import {spawn} from 'node:child_process';
import {constants as osConstants} from 'node:os';
import {appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync} from 'node:fs';
import {dirname, join, relative} from 'node:path';
import {
  clip, fail, nowInZone, optionText, posix, readMyLane, redactKeys, shortStamp, withRecordsLock,
  writeFileAtomic,
} from './core.mjs';

const ANSI_RE = /\x1b\[[0-9;?]*[A-Za-z]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g;
const VERDICT_RE = /^(?:PASS|FAIL|FAULT|ok|not ok)(?:\b|[:\s-]|$)/;
const URL_RE = /https?:\/\/[^\s"'<>)\]]+/g;
const HEX_ONLY_RE = /^[0-9a-f]{7,40}$/;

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
    if (!s) return '""';
    return /^[A-Za-z0-9_./:@%+=,-]+$/.test(s) ? s : JSON.stringify(s);
  }).join(' ');
}

function cleanBranch(raw) {
  const b = String(raw || '').trim().replace(/^['"`]|['"`]$/g, '').replace(/[.,;:!?)'"]+$/, '').replace(/^refs\/heads\//, '');
  if (!b || b === 'HEAD' || b.startsWith('-') || /^\d+$/.test(b) || /^https?:\/\//i.test(b) || /\s/.test(b)) return '';
  if (!/[A-Za-z]/.test(b)) return '';
  return b;
}

function pushUnique(arr, val) {
  if (val && !arr.includes(val)) arr.push(val);
}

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
    const specs = rest.slice(1);
    for (const spec of specs) {
      const cleanSpec = spec.replace(/^\+/, '');
      if (cleanSpec.includes(':')) {
        const [src, dst] = cleanSpec.split(':');
        if (HEX_ONLY_RE.test(src)) commit ||= src;
        if (dst) branch ||= cleanBranch(dst);
      } else {
        branch ||= cleanBranch(cleanSpec);
      }
    }
  }
  return {branch, commit};
}

export function parseRunOutput(rawText) {
  const clean = stripAnsi(String(rawText || ''));
  const lines = clean.split(/\r?\n/);
  const verdicts = [], urls = [], commits = [], branches = [];
  let lastLine = '';

  for (const rawLine of lines) {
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

  for (const m of clean.matchAll(/\bcommit:([0-9a-f]{7,40})@([^\s,)]+)/gi)) {
    pushUnique(commits, m[1].toLowerCase());
    pushUnique(branches, cleanBranch(m[2]));
  }
  for (const m of clean.matchAll(/^\s*(?:[+*!-]\s+)?(?:([0-9a-f]{7,40})\.\.\.?([0-9a-f]{7,40})|\[new branch\])\s+\S+\s+->\s+([^\s(]+)/gm)) {
    if (m[1]) pushUnique(commits, m[1].toLowerCase());
    if (m[2]) pushUnique(commits, m[2].toLowerCase());
    pushUnique(branches, cleanBranch(m[3]));
  }
  for (const m of clean.matchAll(/^\s*\[([A-Za-z0-9._/-]+)(?:\s+\([^)]+\))?\s+([0-9a-f]{7,40})\]/gm)) {
    pushUnique(branches, cleanBranch(m[1]));
    pushUnique(commits, m[2].toLowerCase());
  }
  for (const m of clean.matchAll(/\b(?:commit|sha|rev|HEAD(?:\s+is(?:\s+now)?\s+at)?|pushed|merged|checked)[:=\s]+([0-9a-f]{7,40})\b/gi)) {
    pushUnique(commits, m[1].toLowerCase());
  }
  for (const m of clean.matchAll(/\b([0-9a-f]{7,40})\.\.\.?([0-9a-f]{7,40})\b/g)) {
    pushUnique(commits, m[1].toLowerCase());
    pushUnique(commits, m[2].toLowerCase());
  }
  const withoutUrls = clean.replace(URL_RE, ' ');
  for (const m of withoutUrls.matchAll(/(?<![#A-Za-z0-9_-])([0-9a-f]{7,40})(?![A-Za-z0-9_-])/g)) {
    const tok = m[1];
    if (tok.length === 40 || (/[0-9]/.test(tok) && /[a-f]/.test(tok))) pushUnique(commits, tok);
  }

  for (const re of [
    /\b(?:On|Switched to(?: a new)?|on|to|into|from)\s+branch\s+['"`]?([A-Za-z0-9._/-]+)['"`]?/g,
    /\bbranch[:=]\s*['"`]?([A-Za-z0-9._/-]+)['"`]?/gi,
    /\brefs\/heads\/([A-Za-z0-9._/-]+)/g,
    /\borigin\/([A-Za-z0-9._/-]+)/g,
  ]) {
    for (const m of withoutUrls.matchAll(re)) pushUnique(branches, cleanBranch(m[1]));
  }

  return {verdicts, lastLine, commits, branches, urls};
}

function ensureRunsGitignore(root, cfg) {
  const dir = runsDir(root, cfg);
  mkdirSync(dir, {recursive: true});
  const gi = join(dir, '.gitignore');
  if (!existsSync(gi)) writeFileAtomic(gi, '*.log\n');
}

function allocateRunLog(root, cfg, dateStr, safeName) {
  const dayDir = join(runsDir(root, cfg), dateStr);
  mkdirSync(dayDir, {recursive: true});
  for (let seq = 1; ; seq++) {
    const stem = seq === 1 ? safeName : `${safeName}-${seq}`;
    const logAbs = join(dayDir, `${stem}.log`);
    if (existsSync(logAbs)) continue;
    writeFileSync(logAbs, '', {flag: 'wx'});
    return {id: `${dateStr}/${stem}`, logAbs, logRel: posix(relative(root, logAbs))};
  }
}

export function upsertRunRecord(root, cfg, dateStr, record) {
  const file = runsJsonlPath(root, cfg, dateStr);
  mkdirSync(dirname(file), {recursive: true});
  const line = JSON.stringify(record);
  const existing = existsSync(file) ? readFileSync(file, 'utf8').split('\n').filter(Boolean) : [];
  let replaced = false;
  const next = existing.map(raw => {
    try {
      const parsed = JSON.parse(raw);
      if (parsed.id === record.id) { replaced = true; return line; }
    } catch {}
    return raw;
  });
  if (!replaced) next.push(line);
  writeFileAtomic(file, next.join('\n') + '\n');
}

export function loadRuns(root, cfg, {date = '', days = 0} = {}) {
  const dir = runsDir(root, cfg);
  if (!existsSync(dir)) return [];
  let files = readdirSync(dir).filter(f => /^\d{4}-\d{2}-\d{2}\.jsonl$/.test(f)).sort().reverse();
  if (date) files = files.filter(f => f === `${date}.jsonl`);
  else if (days > 0) files = files.slice(0, days);
  const byId = new Map();
  let seq = 0;
  for (const f of files.slice().reverse()) {
    const fileDate = f.slice(0, 10);
    for (const raw of readFileSync(join(dir, f), 'utf8').split('\n')) {
      if (!raw.trim()) continue;
      let rec;
      try { rec = JSON.parse(raw); } catch { continue; }
      const id = rec.id || `${fileDate}/${rec.name || `run-${++seq}`}`;
      const prev = byId.get(id);
      byId.set(id, prev ? {...prev, ...rec, id, date: rec.date || prev.date || fileDate} : {...rec, id, date: rec.date || fileDate});
    }
  }
  return [...byId.values()].sort((a, b) => ((b.endMs || b.startMs || 0) - (a.endMs || a.startMs || 0)) || b.id.localeCompare(a.id));
}

export function findRun(root, cfg, nameOrId, date = '') {
  const needle = String(nameOrId || '').trim();
  if (!needle) return null;
  const all = loadRuns(root, cfg, date ? {date} : {});
  return all.find(r => r.id === needle)
    || all.find(r => r.name === needle)
    || all.find(r => r.id.endsWith(`/${needle}`))
    || null;
}

export function interruptedRuns(root, cfg, {days = 7, includeResumed = false} = {}) {
  const runs = loadRuns(root, cfg, {days});
  const finishedByName = new Map();
  for (const r of runs) {
    if (r.end || r.status !== 'started') {
      const prev = finishedByName.get(r.name) || 0;
      finishedByName.set(r.name, Math.max(prev, r.startMs || 0));
    }
  }
  return runs.filter(r => {
    if (r.status !== 'started' || r.end) return false;
    if (r.pid && isPidAlive(r.pid)) return false;
    if (!includeResumed && (finishedByName.get(r.name) || 0) > (r.startMs || 0)) return false;
    return true;
  });
}

export function resumeCommand(run) {
  const cmd = run.command || formatShellCmd(run.cmd || []);
  return cmd ? `recollector run ${run.name} -- ${cmd}` : '';
}

export function formatRunOneLine(r) {
  const state = r.status === 'started' && !r.end
    ? (r.pid && isPidAlive(r.pid) ? 'running' : 'interrupted')
    : `exit ${r.exit ?? '?'}`;
  const counts = {};
  for (const v of r.verdicts || []) {
    const tag = /^(not ok|ok|PASS|FAIL|FAULT)\b/.exec(v)?.[1];
    if (tag) counts[tag] = (counts[tag] || 0) + 1;
  }
  const verdictPart = Object.entries(counts).map(([k, n]) => `${n} ${k}`).join(', ');
  const refPart = r.commits?.length
    ? `${r.commits.at(-1).slice(0, 12)}${r.branches?.length ? ` on ${r.branches.at(-1)}` : ''}`
    : (r.branches?.length ? r.branches.at(-1) : '');
  const parts = [state, ...(verdictPart ? [verdictPart] : []), ...(refPart ? [refPart] : [])];
  const tail = !verdictPart && r.lastLine ? ` — ${clip(r.lastLine, 60)}` : '';
  return `run ${r.name} [${parts.join(' | ')}]${tail}`;
}

export function runActivity(root, cfg, lane = null, hours = 12, limit = 10) {
  const nowZ = nowInZone(cfg);
  const cutoff = nowZ.epochMs - hours * 3600000;
  return loadRuns(root, cfg, {days: 2})
    .filter(r => (!lane || !r.lane || r.lane === lane.id) && (r.endMs || r.startMs || 0) >= cutoff)
    .slice(0, limit)
    .map(r => [r.end || r.start || nowZ.stamp, r.lane || '', formatRunOneLine(r)]);
}

export async function cmdRun(root, cfg, flags, pos) {
  const rawName = pos[0] || '';
  const cmdArgs = pos.slice(1);
  if (!rawName || !cmdArgs.length) fail('usage: recollector run <name> [--lane LANE] [--branch BRANCH] [--commit SHA] [--file PATH] -- <command...>');
  const name = safeRunName(rawName);
  const startNow = nowInZone(cfg);
  const lane = optionText(flags.lane) || process.env.RECOLLECTOR_LANE || readMyLane(root) || '';
  const inferred = extractCommandTargets(cmdArgs);
  const explicitBranch = cleanBranch(optionText(flags.branch)) || inferred.branch;
  const explicitCommit = optionText(flags.commit).toLowerCase() || inferred.commit;
  const targetFile = optionText(flags.file);
  const command = formatShellCmd(cmdArgs);

  const {id, logAbs, logRel} = withRecordsLock(root, () => {
    ensureRunsGitignore(root, cfg);
    const alloc = allocateRunLog(root, cfg, startNow.dateStr, name);
    const initial = {
      id: alloc.id,
      name,
      date: startNow.dateStr,
      status: 'started',
      pid: process.pid,
      cmd: cmdArgs,
      command,
      start: startNow.stamp,
      startMs: startNow.epochMs,
      end: null,
      endMs: null,
      exit: null,
      log: alloc.logRel,
      ...(lane ? {lane} : {}),
      ...(explicitBranch ? {branch: explicitBranch} : {}),
      ...(explicitCommit ? {commit: explicitCommit} : {}),
      ...(targetFile ? {file: targetFile} : {}),
      verdicts: [],
      lastLine: '',
      commits: explicitCommit ? [explicitCommit] : [],
      branches: explicitBranch ? [explicitBranch] : [],
      urls: [],
    };
    upsertRunRecord(root, cfg, startNow.dateStr, initial);
    return alloc;
  });

  const chunks = [];
  let child;
  try {
    child = spawn(cmdArgs[0], cmdArgs.slice(1), {cwd: process.cwd(), stdio: ['inherit', 'pipe', 'pipe']});
  } catch (err) {
    const endNow = nowInZone(cfg);
    const msg = `failed to spawn ${cmdArgs[0]}: ${err.message}`;
    appendFileSync(logAbs, msg + '\n');
    console.error(`recollector run: ${msg}`);
    withRecordsLock(root, () => upsertRunRecord(root, cfg, startNow.dateStr, {
      id, name, date: startNow.dateStr, status: 'failed', pid: process.pid, cmd: cmdArgs, command,
      start: startNow.stamp, startMs: startNow.epochMs, end: endNow.stamp, endMs: endNow.epochMs, exit: 127,
      log: logRel, ...(lane ? {lane} : {}), ...(explicitBranch ? {branch: explicitBranch} : {}),
      ...(explicitCommit ? {commit: explicitCommit} : {}), ...(targetFile ? {file: targetFile} : {}),
      verdicts: [], lastLine: msg, commits: explicitCommit ? [explicitCommit] : [], branches: explicitBranch ? [explicitBranch] : [], urls: [],
    }));
    process.exitCode = 127;
    return;
  }

  const onChunk = (stream, chunk) => {
    chunks.push(chunk);
    try { appendFileSync(logAbs, chunk); } catch {}
    stream.write(chunk);
  };
  child.stdout?.on('data', c => onChunk(process.stdout, c));
  child.stderr?.on('data', c => onChunk(process.stderr, c));

  let interruptedBy = '';
  const forwardSignal = sig => {
    interruptedBy = sig;
    try { child.kill(sig); } catch {}
  };
  process.on('SIGINT', forwardSignal);
  process.on('SIGTERM', forwardSignal);

  const outcome = await new Promise(resolve => {
    child.once('error', err => resolve({error: err, code: 127, signal: null}));
    child.once('close', (code, signal) => resolve({error: null, code, signal}));
  });

  process.off('SIGINT', forwardSignal);
  process.off('SIGTERM', forwardSignal);

  if (outcome.error) {
    const msg = `failed to run ${cmdArgs[0]}: ${outcome.error.message}`;
    chunks.push(Buffer.from(msg + '\n'));
    try { appendFileSync(logAbs, msg + '\n'); } catch {}
    console.error(`recollector run: ${msg}`);
  }

  const parsed = parseRunOutput(Buffer.concat(chunks).toString('utf8'));
  const commits = [...parsed.commits];
  const branches = [...parsed.branches];
  if (explicitCommit) pushUnique(commits, explicitCommit);
  if (explicitBranch) pushUnique(branches, explicitBranch);

  const killed = !outcome.error && (Boolean(interruptedBy) || (outcome.code === null && Boolean(outcome.signal)));
  const endNow = nowInZone(cfg);
  const record = {
    id,
    name,
    date: startNow.dateStr,
    status: killed ? 'started' : (outcome.code === 0 ? 'passed' : 'failed'),
    pid: process.pid,
    cmd: cmdArgs,
    command,
    start: startNow.stamp,
    startMs: startNow.epochMs,
    end: killed ? null : endNow.stamp,
    endMs: killed ? null : endNow.epochMs,
    exit: killed ? null : outcome.code,
    ...(killed ? {signal: interruptedBy || outcome.signal} : {}),
    log: logRel,
    ...(lane ? {lane} : {}),
    ...(explicitBranch ? {branch: explicitBranch} : {}),
    ...(explicitCommit ? {commit: explicitCommit} : {}),
    ...(targetFile ? {file: targetFile} : {}),
    verdicts: parsed.verdicts,
    lastLine: parsed.lastLine,
    commits,
    branches,
    urls: parsed.urls,
  };
  withRecordsLock(root, () => upsertRunRecord(root, cfg, startNow.dateStr, record));

  if (killed) {
    const sigNum = osConstants.signals[interruptedBy || outcome.signal] || 15;
    process.exitCode = 128 + sigNum;
  } else {
    process.exitCode = outcome.code ?? 1;
  }
}

export function cmdRuns(root, cfg, flags, pos) {
  const date = optionText(flags.date);
  const target = pos[0] || '';
  if (target) {
    const r = findRun(root, cfg, target, date);
    if (!r) fail(`no run found matching "${target}"`);
    const state = r.status === 'started' && !r.end
      ? (r.pid && isPidAlive(r.pid) ? 'running' : 'interrupted')
      : `exit ${r.exit ?? '?'}`;
    console.log(`RUN ${r.name} (${r.id}): ${state}, start ${r.start}${r.end ? `, end ${r.end}` : ''}`);
    if (r.log) console.log(`  log: ${r.log}`);
    if (r.commits?.length) console.log(`  commits: ${r.commits.join(', ')}`);
    if (r.branches?.length) console.log(`  branches: ${r.branches.join(', ')}`);
    if (r.urls?.length) console.log(`  urls: ${r.urls.join(', ')}`);
    if (r.status === 'started' && !r.end && (!r.pid || !isPidAlive(r.pid))) {
      const res = resumeCommand(r);
      if (res) console.log(`  resume: ${res}`);
    }
    if (r.verdicts?.length) {
      console.log('VERDICTS:');
      for (const v of r.verdicts) console.log(v);
    }
    if (r.lastLine && !r.verdicts?.includes(r.lastLine)) console.log(`last: ${r.lastLine}`);
    return;
  }

  const queryDate = flags.all ? '' : (date || nowInZone(cfg).dateStr);
  const runs = loadRuns(root, cfg, queryDate ? {date: queryDate} : {});
  if (!runs.length) {
    console.log(queryDate ? `No runs recorded for ${queryDate}.` : 'No runs recorded.');
    return;
  }
  console.log(`RUNS (${queryDate || 'all'}, ${runs.length}):`);
  for (const r of runs) {
    console.log(`- ${shortStamp(r.end || r.start)}: ${formatRunOneLine(r)}${r.log ? ` (${r.log})` : ''}`);
  }
}
