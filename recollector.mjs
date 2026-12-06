#!/usr/bin/env node
// recollector.mjs: minimal zero-dependency record tool for agent leads (Node 22, MIT).
// Three records read in pieces (the person's words, open work, procedures), one short HANDOFF.md
// read whole outside the tool, plus an optional Git-plumbing team mail add-on.
//
import {execFileSync, spawnSync} from 'node:child_process';
import {createHash, randomUUID} from 'node:crypto';
import {appendFileSync, constants, copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, rmdirSync, statSync, unlinkSync, writeFileSync} from 'node:fs';
import {basename, dirname, join, relative, resolve} from 'node:path';
import {homedir} from 'node:os';
import {fileURLToPath} from 'node:url';


// Known API key and token shapes. The words keep the message, with the key itself replaced.
export const redactKeys = text => text.replace(/\b(?:re_[A-Za-z0-9]{6,}_[A-Za-z0-9]{16,}|sk-(?:ant-|proj-)?[A-Za-z0-9_-]{20,}|gh[pousr]_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{40,}|AKIA[0-9A-Z]{16}|xox[abprs]-[A-Za-z0-9-]{10,}|AIza[0-9A-Za-z_-]{35}|glpat-[A-Za-z0-9_-]{20,})\b/g, '[key removed]');

export const DEFAULT_STATUSES = [
  'running',
  'waiting on the owner',
  'blocked',
  'queued',
  'idea',
  'done',
  'declined',
  'parked',
];
const CLOSED_STATUSES = new Set(['done', 'declined', 'superseded']);
const CLOCK_GRACE_MS = 5 * 60 * 1000;

export const WORK_KEY_ORDER = [
  'id', 'title', 'area', 'status', 'priority', 'holder', 'lane', 'where', 'next', 'due', 'done_when',
  'updated', 'status_inferred', 'words', 'tags', 'view', 'section', 'order', 'branches', 'evidence',
];

// Triage, so work never sits for hours unseen.
// P0: the person's goal or a promise to them, due today. P1: needed for the goal or the next release. P2: the rest. An item goes
// STALE when nobody touched it (any update or log line) for longer than its priority allows.
export const TRIAGE_STALE_HOURS = {P0: 2, P1: 8, P2: 72};
function workPriority(value, fallback) {
  const p = String(value === true ? '' : value || '').trim().toUpperCase();
  if (!p) return fallback;
  if (!/^P[012]$/.test(p)) fail('--priority must be P0, P1 or P2');
  return p;
}

export const PROCEDURE_STEPS_MAX = 12;

export const PROCEDURE_KEY_ORDER = [
  'id', 'title', 'when', 'on', 'tool', 'updated', 'words', 'tags', 'section', 'order',
];

function posix(path) {
  return String(path).replace(/\\/g, '/');
}

function repoPath(value) {
  const path = posix(value || '').replace(/^\.\//, '').replace(/\/+$/, '');
  if (!path || path.startsWith('/') || /^[A-Za-z]:/.test(path) || path.split('/').some(part => ['.', '..', '.git'].includes(part.toLowerCase()))) {
    fail(`expected a path inside the project: ${value}`);
  }
  return path;
}

function writeFileAtomic(path, content) {
  mkdirSync(dirname(path), {recursive: true});
  const tmp = `${path}.${randomUUID()}.tmp`;
  try {
    writeFileSync(tmp, content, {flag: 'wx'});
    renameSync(tmp, path);
  } finally {
    rmSync(tmp, {force: true});
  }
}

// Shipped work is saved only when its commit is on its home branch. An app store upload, a package, an APK or a live
// deploy is a row of records/shipped.tsv, written by the tool that ships it (`recollector shipped`), and every board,
// `now` and `check` shows it as NOT SAVED until that commit is on its home, so nothing ships from a branch that is never
// merged home.
const SHIPPED_FILE = 'shipped.tsv';
function shippedFile(root, cfg) { return join(root, cfg.recordsDir, SHIPPED_FILE); }
function shippedRows(root, cfg) {
  const file = shippedFile(root, cfg);
  if (!existsSync(file)) return [];
  return readFileSync(file, 'utf8').split('\n').filter(l => l && !l.startsWith('#'))
    .map(l => { const [stamp, what, commit, home, saved = ''] = l.split('\t'); return {stamp, what, commit, home, saved}; });
}
function shippedState(root, r) {
  const git = (...a) => spawnSync('git', ['-C', root, ...a], {stdio: 'ignore', timeout: 20000}).status;
  if (git('cat-file', '-e', `${r.commit}^{commit}`) !== 0) return `not in this clone, so not on ${r.home}`;
  if (git('rev-parse', '--verify', '-q', `refs/remotes/origin/${r.home}`) !== 0) return `unchecked: no origin/${r.home} here`;
  return git('merge-base', '--is-ancestor', r.commit, `refs/remotes/origin/${r.home}`) === 0 ? 'saved' : `not on ${r.home}`;
}
function shippedUnsaved(root, cfg, {fetch = false} = {}) {
  const open = shippedRows(root, cfg).filter(r => !r.saved);
  if (fetch) for (const h of new Set(open.map(r => r.home))) {
    spawnSync('git', ['-C', root, 'fetch', '-q', 'origin', `+refs/heads/${h}:refs/remotes/origin/${h}`], {stdio: 'ignore', timeout: 90000});
  }
  return open.map(r => ({...r, state: shippedState(root, r)})).filter(r => r.state !== 'saved');
}
function shippedLines(rows, max = 8) {
  if (!rows.length) return [];
  const out = [`NOT SAVED (${rows.length}): shipped from a commit that is not on its home branch. Merge it there today:`];
  for (const r of rows.slice(0, max)) out.push(`- ${r.stamp.slice(5, 16)} ${clip(r.what, 90)}: ${r.commit.slice(0, 12)} ${r.state}`);
  if (rows.length > max) out.push(`  + ${rows.length - max} more: recollector shipped --list`);
  return out;
}
function cmdShipped(root, cfg, flags, pos) {
  if (flags.list) {
    const rows = shippedUnsaved(root, cfg, {fetch: true});
    for (const l of shippedLines(rows, Infinity)) console.log(l);
    if (!rows.length) console.log('Every shipped commit is on its home branch.');
    return;
  }
  const what = pos.join(' ').trim(), home = optionText(flags.home);
  let commit = optionText(flags.commit);
  if (!what || !commit || !home) fail('usage: recollector shipped "<what shipped>" --commit <sha> --home <branch>, or shipped --list');
  const full = spawnSync('git', ['-C', root, 'rev-parse', '--verify', '-q', `${commit}^{commit}`], {encoding: 'utf8'});
  if (full.status === 0) commit = full.stdout.trim();
  const file = shippedFile(root, cfg);
  if (!existsSync(file)) writeFileSync(file, '# stamp\twhat shipped\tcommit\thome branch\tsaved stamp (written when the commit is on its home)\n');
  // Mark rows whose commits reached their homes, so the boards check only what is still open.
  const stamp = nowInZone(cfg).stamp;
  const rows = shippedRows(root, cfg);
  const settled = new Set(shippedUnsaved(root, cfg, {fetch: true}).map(r => `${r.stamp}\t${r.commit}`));
  const head = readFileSync(file, 'utf8').split('\n').filter(l => l.startsWith('#'));
  const body = rows.map(r => [r.stamp, r.what, r.commit, r.home, r.saved || (settled.has(`${r.stamp}\t${r.commit}`) ? '' : stamp)].join('\t'));
  body.push([stamp, what.replace(/\s+/g, ' '), commit, home, ''].join('\t'));
  writeFileSync(file, [...head, ...body].join('\n') + '\n');
  const state = shippedState(root, {commit, home});
  console.log(state === 'saved' ? `recorded: ${what} (${commit.slice(0, 12)}) is on ${home}` : `recorded: ${what} (${commit.slice(0, 12)}) is NOT SAVED (${state}): every board shows it until it is`);
}
// A next line carries no hand-written time at its start: the tool stamps every change with the clock and the board shows
// its age, and a typed time was so often a guess such as 12:4x (records step on times, 4 Dec 11:58 and 12:39).
function nextWithoutTime(text) {
  return String(text).trim().replace(/^(?:\d{1,2} [A-Z][a-z]{2} )?\d{1,2}:\d[\dxX](?: [A-Z]{2,5})?(?: \d{1,2} [A-Z][a-z]{2})?:?\s+/, '');
}
function withRecordsLock(root, fn) {
  const dir = join(root, 'records', '.recollector-lock');
  const owner = join(dir, `${process.pid}-${randomUUID()}`);
  mkdirSync(dirname(dir), {recursive: true});
  const delay = new Int32Array(new SharedArrayBuffer(4));
  const deadline = Date.now() + 30000;
  while (true) {
    try {
      mkdirSync(dir);
      break;
    } catch (err) {
      if (err.code !== 'EEXIST') throw err;
      if (Date.now() >= deadline) fail(`timed out waiting for ${posix(relative(root, dir))}`);
      let lock;
      try { [lock] = readdirSync(dir); }
      catch (err) { if (err.code === 'ENOENT') continue; throw err; }
      if (lock) {
        try { process.kill(Number(lock.split('-')[0]), 0); }
        catch (err) {
          if (err.code === 'ESRCH') {
            try { unlinkSync(join(dir, lock)); rmdirSync(dir); }
            catch (err) { if (err.code !== 'ENOENT') throw err; }
          }
        }
      } else if (Date.now() - (statSync(dir, {throwIfNoEntry: false})?.mtimeMs ?? Date.now()) > 2000) {
        try { rmdirSync(dir); }
        catch (err) { if (!['ENOENT', 'ENOTEMPTY', 'EEXIST'].includes(err.code)) throw err; }
      }
      Atomics.wait(delay, 0, 0, 15);
    }
  }
  try {
    writeFileSync(owner, '', {flag: 'wx'});
    return fn();
  } finally {
    rmSync(owner, {force: true});
    rmdirSync(dir);
  }
}

export function systemTimezone() {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  } catch {
    return 'UTC';
  }
}

function defaultTzLabel(timeZone, date = new Date()) {
  if (timeZone === 'UTC' || timeZone === 'Etc/UTC') return 'UTC';
  try {
    const parts = new Intl.DateTimeFormat('en-US', {timeZone, timeZoneName: 'short'}).formatToParts(date);
    const name = parts.find(p => p.type === 'timeZoneName')?.value;
    if (name && /^[A-Za-z0-9/_+-]+$/.test(name)) return name;
  } catch { /* fallback below */ }
  return timeZone;
}

export function parseDurationMs(value, fallbackHours = null) {
  if (typeof value === 'number' && Number.isFinite(value) && value > 0) return Math.round(value * 3600000);
  if (typeof value === 'string' && value.trim()) {
    const clean = value.trim();
    if (/^\d+(?:\.\d+)?$/.test(clean)) return Math.round(Number(clean) * 3600000);
    const single = /^\+?\s*(\d+(?:\.\d+)?)\s*(m(?:in(?:ute)?s?)?|h(?:(?:ou)?rs?)?|d(?:ays?)?)$/i.exec(clean);
    if (single) {
      const n = Number(single[1]);
      const u = single[2][0].toLowerCase();
      return Math.round(n * (u === 'd' ? 86400000 : u === 'h' ? 3600000 : 60000));
    }
    const multi = /^\+?\s*(?:(\d+(?:\.\d+)?)\s*d)?\s*(?:(\d+(?:\.\d+)?)\s*h)?\s*(?:(\d+(?:\.\d+)?)\s*m)?$/i.exec(clean);
    if (multi && (multi[1] || multi[2] || multi[3])) {
      const d = Number(multi[1] || 0), h = Number(multi[2] || 0), m = Number(multi[3] || 0);
      return Math.round((d * 86400 + h * 3600 + m * 60) * 1000);
    }
  }
  return fallbackHours !== null ? Math.round(fallbackHours * 3600000) : null;
}

export function formatAge(ms) {
  const totalMin = Math.max(0, Math.floor(ms / 60000));
  if (totalMin < 60) return `${totalMin}m`;
  const totalHours = Math.floor(totalMin / 60);
  const remMin = totalMin % 60;
  if (totalHours < 48) return remMin ? `${totalHours}h ${remMin}m` : `${totalHours}h`;
  const days = Math.floor(totalHours / 24);
  const remHours = totalHours % 24;
  return remHours ? `${days}d ${remHours}h` : `${days}d`;
}

const globRegexCache = new Map();

function globToRegExp(pattern, flags = 'i') {
  const key = `${flags}:${pattern}`;
  let re = globRegexCache.get(key);
  if (!re) {
    const escaped = String(pattern || '').replace(/[.+^$${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.');
    re = new RegExp('^' + escaped + '$', flags);
    globRegexCache.set(key, re);
  }
  return re;
}

function matchGlob(pattern, text) {
  return globToRegExp(pattern, 'i').test(String(text || ''));
}

function parseHoldersConfig(rawHolders) {
  if (!rawHolders || typeof rawHolders !== 'object' || Array.isArray(rawHolders)) return null;
  const agentCadenceMs = parseDurationMs(rawHolders.cadence, 2);
  const peopleCadenceMs = parseDurationMs(rawHolders.peopleCadence, 24);
  const people = Array.isArray(rawHolders.people) ? rawHolders.people.map(s => String(s).trim()).filter(Boolean) : [];
  const branches = Array.isArray(rawHolders.branches) ? rawHolders.branches.map(s => String(s).trim()).filter(Boolean) : [];
  const patterns = [];
  const rawPat = rawHolders.patterns;
  if (Array.isArray(rawPat)) {
    for (const entry of rawPat) {
      if (!entry || typeof entry !== 'object') continue;
      const match = String(entry.match || entry.pattern || '').trim();
      const cadenceMs = parseDurationMs(entry.cadence, null);
      if (match && cadenceMs) patterns.push({match, cadenceMs});
    }
  } else if (rawPat && typeof rawPat === 'object') {
    for (const [match, val] of Object.entries(rawPat)) {
      const cadenceMs = parseDurationMs(val, null);
      if (match.trim() && cadenceMs) patterns.push({match: match.trim(), cadenceMs});
    }
  }
  return {agentCadenceMs, peopleCadenceMs, people, branches, patterns};
}

function effectiveHolders(cfg) {
  return cfg?.holders || {
    agentCadenceMs: 2 * 3600000,
    peopleCadenceMs: 24 * 3600000,
    people: [],
    branches: ['task/{id}-*', 'task/{id}'],
    patterns: [],
  };
}

export function loadConfig(root) {
  const configPath = join(root, 'records', 'config.json');
  let raw = {};
  const hasConfig = existsSync(configPath);
  if (hasConfig) {
    try { raw = JSON.parse(readFileSync(configPath, 'utf8').replace(/^\uFEFF/, '')); }
    catch (err) { fail(`invalid JSON in ${configPath}: ${err.message}`); }
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) fail('records/config.json must be a JSON object');
  }
  let timezoneVal = raw.timezone || '';
  if (timezoneVal) {
    try { new Intl.DateTimeFormat('en', {timeZone: timezoneVal}); }
    catch { fail(`invalid IANA timezone: ${timezoneVal}`); }
  }
  let tzLabelVal = raw.tzLabel || '';
  const areas = Array.isArray(raw.areas) && raw.areas.length ? raw.areas : ['general'];
  const statuses = Array.isArray(raw.statuses) && raw.statuses.length ? raw.statuses : DEFAULT_STATUSES;
  const views = Array.isArray(raw.views) ? raw.views : [
    {id: 'open-work', type: 'work', path: 'docs/open-work.md', title: 'Open work', intro: 'Live work items.', sections: []},
    {id: 'procedures', type: 'procedures', path: 'docs/procedures.md', title: 'Procedures', intro: 'Step-by-step recipes followed before an action.', sections: []},
  ];
  const logs = Array.isArray(raw.logs) ? raw.logs : [];
  const journal = Array.isArray(raw.journal) ? raw.journal : [];
  const mail = raw.mail && typeof raw.mail === 'object'
    ? {
        branch: 'mail',
        remote: 'origin',
        folder: 'mail',
        alarmFraction: 0.25,
        alarmMaxFiles: 20,
        ...raw.mail,
        enabled: raw.mail.enabled === true,
      }
    : null;
  return {
    recordsDir: repoPath(raw.recordsDir || 'records'),
    get timezone() { return timezoneVal || (timezoneVal = systemTimezone()); },
    get tzLabel() { return tzLabelVal || (tzLabelVal = defaultTzLabel(this.timezone)); },
    areas,
    statuses,
    views: views.map(view => ({...view, path: repoPath(view.path)})),
    logs: logs.map(log => log?.path ? {...log, path: repoPath(log.path)} : log),
    journal,
    mail,
    handoff: repoPath(raw.handoff || 'HANDOFF.md'),
    // A command whose output is the computed state, printed first by `now` (records/config.json `state`).
    state: typeof raw.state === 'string' ? raw.state : '',
    mainBranches: Array.isArray(raw.mainBranches) ? raw.mainBranches.map(String) : [],
    evidenceBranches: Array.isArray(raw.evidenceBranches) ? raw.evidenceBranches.map(String) : [],
    looseAfterHours: Number.isFinite(Number(raw.looseAfterHours)) ? Number(raw.looseAfterHours) : 24,
    inputs: Array.isArray(raw.inputs) ? raw.inputs.filter(i => i && (typeof i === 'string' || i.dir)) : [],
    inputsWithinDays: Number.isFinite(Number(raw.inputsWithinDays)) ? Number(raw.inputsWithinDays) : 3,
    holders: parseHoldersConfig(raw.holders),
    raw,
    configPath: hasConfig ? configPath : null,
  };
}

// ── Clock helpers (system clock in configured IANA timezone) ─────────────────

const clockFormats = new Map();

function getClockParts(date, timeZone) {
  if (!clockFormats.has(timeZone)) clockFormats.set(timeZone, new Intl.DateTimeFormat('en-GB', {
    timeZone, year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
  }));
  const parts = {};
  for (const p of clockFormats.get(timeZone).formatToParts(date)) {
    if (p.type !== 'literal') parts[p.type] = p.value;
  }
  return parts;
}

const tzOffsetCache = new Map();

function getTzOffsetMs(timeZone, refDate = new Date()) {
  const hourBucket = Math.floor(refDate.getTime() / 3600000);
  const key = `${timeZone}:${hourBucket}`;
  const cached = tzOffsetCache.get(key);
  if (cached !== undefined) return cached;
  const p = getClockParts(refDate, timeZone);
  const asUtc = Date.UTC(
    Number(p.year), Number(p.month) - 1, Number(p.day),
    Number(p.hour), Number(p.minute), Number(p.second),
  );
  const offset = asUtc - Math.floor(refDate.getTime() / 1000) * 1000;
  tzOffsetCache.set(key, offset);
  return offset;
}

export function nowInZone(cfg, date = new Date()) {
  const tz = cfg.timezone || 'UTC';
  const label = cfg.tzLabel || defaultTzLabel(tz, date);
  const p = getClockParts(date, tz);
  const dateStr = `${p.year}-${p.month}-${p.day}`;
  return {
    year: Number(p.year),
    month: Number(p.month),
    day: Number(p.day),
    dateStr,
    timeStr: `${p.hour}:${p.minute}`,
    stamp: `${dateStr} ${p.hour}:${p.minute} ${label}`,
    compactDate: `${p.year}${p.month}${p.day}`,
    epochMs: date.getTime(),
    offsetMs: getTzOffsetMs(tz, date),
    tzLabel: label,
  };
}

export function isValidYmd(s) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const [y, m, d] = s.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

export function parseTimestamp(s, offsetMs = 0, timezone = '') {
  if (!s) return null;
  const m = /^(\d{4}-\d{2}-\d{2})(?:[ T](\d{2}):(\d{2})(?::(\d{2}))?\s*([A-Za-z0-9/_+:-]+)?)?$/.exec(String(s).trim());
  if (!m || !isValidYmd(m[1])) return null;
  const [y, mo, d] = m[1].split('-').map(Number);
  if (m[2] !== undefined) {
    const hh = Number(m[2]), mm = Number(m[3]), ss = Number(m[4] || 0);
    if (hh > 23 || mm > 59 || ss > 59) return null;
    const wall = Date.UTC(y, mo - 1, d, hh, mm, ss);
    const zone = m[5] || '';
    const offset = /^([+-])(\d{2}):?(\d{2})$/.exec(zone);
    if (/^(UTC|GMT|Z)$/i.test(zone)) offsetMs = 0;
    else if (offset) {
      if (Number(offset[2]) > 23 || Number(offset[3]) > 59) return null;
      offsetMs = (offset[1] === '+' ? 1 : -1) * (Number(offset[2]) * 60 + Number(offset[3])) * 60000;
    } else if (timezone && !/^(?:Etc\/)?UTC$/i.test(timezone)) {
      offsetMs = getTzOffsetMs(timezone, new Date(wall - offsetMs));
    }
    return {dateStr: m[1], hasTime: true, epochMs: wall - offsetMs};
  }
  return {dateStr: m[1], hasTime: false, epochMs: Date.UTC(y, mo - 1, d, 23, 59, 59) - offsetMs};
}


export function parseDue(raw, now, cfg) {
  const clean = String(raw ?? '').trim();
  if (!clean || /^(?:none|clear|-)$/i.test(clean)) return '';
  if (clean.startsWith('+')) {
    const deltaMs = parseDurationMs(clean, null);
    if (!deltaMs) fail(`invalid --due offset "${raw}" (expected e.g. +2h, +30m, +1d)`);
    return nowInZone(cfg, new Date(now.epochMs + deltaMs)).stamp;
  }
  const clockMatch = /^(\d{1,2}):(\d{2})$/.exec(clean);
  if (clockMatch) {
    const hh = Number(clockMatch[1]), mm = Number(clockMatch[2]);
    if (hh > 23 || mm > 59) fail(`invalid --due clock time "${raw}"`);
    return `${now.dateStr} ${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')} ${now.tzLabel}`;
  }
  if (isValidYmd(clean)) return clean;
  const ts = parseTimestamp(clean, now.offsetMs, cfg.timezone);
  if (ts && ts.hasTime) return nowInZone(cfg, new Date(ts.epochMs)).stamp;
  const bareDur = parseDurationMs(clean, null);
  if (bareDur) return nowInZone(cfg, new Date(now.epochMs + bareDur)).stamp;
  fail(`invalid --due "${raw}" (expected HH:MM in ${now.tzLabel}, +2h offset, or YYYY-MM-DD)`);
}

const slugifyCache = new Map();

export function slugify(text, maxLen = 64) {
  const key = typeof text === 'string' && text.length <= 120 ? `${maxLen}:${text}` : '';
  if (key) {
    const hit = slugifyCache.get(key);
    if (hit !== undefined) return hit;
  }
  const s = Array.from(String(text || '').normalize('NFC')
    .toLowerCase()
    .replace(/['"`’]/g, '')
    .replace(/[^\p{L}\p{M}\p{N}]+/gu, '-')
    .replace(/^-+|-+$/g, ''))
    .slice(0, maxLen).join('').replace(/-+$/g, '');
  const out = s || 'record';
  if (key && slugifyCache.size < 4096) slugifyCache.set(key, out);
  return out;
}

// ── Front matter parser and serializer (zero dependency) ─────────────────────

export function parseFrontMatter(text) {
  // A merge that left its markers in a record: name the line, so check shows it and render skips only this record.
  const marker = /^(?:<{7}|>{7})(?: |$)/m.exec(text);
  if (marker) return {meta: {}, body: text, error: `conflict markers at line ${text.slice(0, marker.index).split('\n').length}: resolve the merge`};
  if (text.startsWith('---\n') && !text.includes('\r')) {
    const closeIdx = text.indexOf('\n---\n', 3);
    if (closeIdx >= 3) {
      const header = text.slice(4, closeIdx);
      let bIdx = closeIdx + 5;
      while (bIdx < text.length && text.charCodeAt(bIdx) === 10) bIdx++;
      const body = text.slice(bIdx);
      const meta = {};
      for (const rawLine of header.split('\n')) {
        const line = rawLine.trim();
        if (!line || line.startsWith('#')) continue;
        const colon = line.indexOf(':');
        if (colon <= 0) return {meta, body, error: `malformed front matter line: ${rawLine}`};
        meta[line.slice(0, colon).trim()] = line.slice(colon + 1).trim();
      }
      return {meta, body, error: null};
    }
  }
  const norm = text.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n');
  const start = /^---[ \t]*\n/.exec(norm);
  if (!start) {
    return {meta: {}, body: norm, error: 'missing opening front matter delimiter (---)'};
  }
  const end = /^---[ \t]*$/gm;
  end.lastIndex = start[0].length;
  const closing = end.exec(norm);
  if (!closing) {
    return {meta: {}, body: norm, error: 'missing closing front matter delimiter (---)'};
  }
  const header = norm.slice(start[0].length, closing.index);
  const body = norm.slice(end.lastIndex).replace(/^\n+/, '');
  const meta = {};
  for (const rawLine of header.split('\n')) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const colon = line.indexOf(':');
    if (colon <= 0) return {meta, body, error: `malformed front matter line: ${rawLine}`};
    meta[line.slice(0, colon).trim()] = line.slice(colon + 1).trim();
  }
  return {meta, body, error: null};
}

export function serializeFrontMatter(meta, body, order = []) {
  const lines = ['---'];
  const emitted = new Set();
  const emit = (k) => {
    const v = meta[k];
    if (v === undefined || v === null || v === '') return;
    const clean = String(v).replace(/[\r\n]+/g, ' ').trim();
    if (!clean) return;
    lines.push(`${k}: ${clean}`);
    emitted.add(k);
  };
  for (const k of order) emit(k);
  for (const k of Object.keys(meta)) if (!emitted.has(k)) emit(k);
  lines.push('---', '');
  const cleanBody = String(body || '').replace(/\r\n/g, '\n').replace(/^\n+/, '').replace(/\n+$/, '');
  return lines.join('\n') + (cleanBody ? cleanBody + '\n' : '');
}

export function parseList(val) {
  if (!val) return [];
  return String(val).split(',').map(s => s.trim()).filter(Boolean);
}

export function formatList(arr) {
  const seen = new Set();
  const out = [];
  for (const item of arr || []) {
    const s = String(item || '').trim();
    if (s && !seen.has(s)) { seen.add(s); out.push(s); }
  }
  return out.join(', ');
}

export function normalizeStatus(raw, cfg) {
  const text = String(raw || '').trim();
  const lower = text.toLowerCase();
  return cfg?.statuses.find(s => s.toLowerCase() === lower) || text;
}

// ── File loaders ─────────────────────────────────────────────────────────────

function listMarkdownFiles(dir) {
  if (!existsSync(dir)) return [];
  const out = [];
  for (const entry of readdirSync(dir, {withFileTypes: true})) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...listMarkdownFiles(full));
    else if (entry.isFile() && entry.name.endsWith('.md')) out.push(full);
  }
  return out.sort();
}

export function loadWords(root, cfg, onlyDate) {
  const dir = join(root, cfg.recordsDir, 'words');
  const byDay = new Map();
  const byCite = new Map();
  const allEntries = [];
  const parseErrors = [];

  const dayFile = onlyDate ? join(dir, `${onlyDate}.md`) : '';
  const files = onlyDate ? (existsSync(dayFile) ? [dayFile] : []) : listMarkdownFiles(dir);
  for (const file of files) {
    const rel = posix(relative(root, file));
    const base = basename(file, '.md');
    const {meta, body, error} = parseFrontMatter(readFileSync(file, 'utf8'));
    if (error) { parseErrors.push({file: rel, error}); continue; }
    const date = meta.date || base;
    if (!isValidYmd(date)) parseErrors.push({file: rel, error: `invalid words date: ${date}`});
    if (meta.date && meta.date !== base) parseErrors.push({file: rel, error: `date ${meta.date} does not match filename ${base}`});

    const entries = [];
    const lines = body.split('\n');
    let cur = null;
    const flush = () => {
      if (!cur) return;
      cur.quote = cur.quoteLines.join('\n').trim();
      cur.cite = `${date}#${cur.id}`;
      entries.push(cur);
      allEntries.push(cur);
      byCite.set(cur.cite, cur);
      cur = null;
    };
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      if (line.startsWith('## ')) {
        flush();
        cur = {id: line.slice(3).trim(), date, time: '', tags: [], source: '', lane: '', context: '', note: '', supersedes: [], quoteLines: [], quote: '', file: rel, line: i + 1};
        continue;
      }
      if (!cur) {
        if (line.trim() && !line.startsWith('# ')) parseErrors.push({file: rel, error: `words outside an entry at line ${i + 1}`});
        continue;
      }
      if (cur.quoteLines.length === 0) {
        if (line.startsWith('time:')) { cur.time = line.slice(5).trim(); continue; }
        if (line.startsWith('tags:')) { cur.tags = parseList(line.slice(5)); continue; }
        if (line.startsWith('source:')) { cur.source = line.slice(7).trim(); continue; }
        if (line.startsWith('lane:')) { cur.lane = line.slice(5).trim(); continue; }
        if (line.startsWith('context:')) { cur.context = line.slice(8).trim(); continue; }
        if (line.startsWith('note:')) { cur.note = line.slice(5).trim(); continue; }
        if (line.startsWith('supersedes:')) { cur.supersedes = parseList(line.slice(11)); continue; }
        if (!line.trim()) continue;
      }
      if (line.startsWith('>')) cur.quoteLines.push(line.replace(/^> ?/, ''));
      else if (cur.quoteLines.length > 0 && line.trim()) cur.quoteLines.push(line);
    }
    flush();
    byDay.set(date, {date, file: rel, meta, entries});
  }
  for (const w of allEntries) for (const old of w.supersedes) { const o = byCite.get(old); if (o) o.supersededBy = w.cite; }
  return {byDay, byCite, allEntries, parseErrors};
}

// What the person settled: the pinned decisions, the newest MISSION among them. Fundamentals print beside them.
export function standingWords(root, cfg, decisions = null, wordsData = null) {
  const allDecs = decisions || loadDecisions(root, cfg).items;
  const words = wordsData || loadWords(root, cfg);
  const mission = activeMission(allDecs, words.byCite, cfg);
  return allDecs
    .filter(d => d.status === 'live' && d.pin && d.id !== 'charter' && (!isMissionDecision(d) || d.id === mission?.id))
    .sort((a, b) => compareDecisionsNewestFirst(a, b, words.byCite, cfg))
    .map(d => ({cite: d.id, title: d.title, words: d.words, date: decisionDate(d), isMission: isMissionDecision(d)}));
}

// ── Decisions: the intent. One file per decision: the person's quotes and a small note. ──

const DECISION_KEY_ORDER = ['id', 'title', 'area', 'status', 'pin', 'once', 'home', 'spec', 'test', 'topics', 'words', 'supersedes', 'superseded_by', 'beside', 'updated'];

export function loadDecisions(root, cfg) {
  const items = [];
  for (const file of listMarkdownFiles(join(root, cfg.recordsDir, 'decisions'))) {
    const rawText = readFileSync(file, 'utf8');
    const {meta, body, error} = parseFrontMatter(rawText);
    if (error) continue;
    let mtimeNs = 0n;
    try { mtimeNs = statSync(file, {bigint: true}).mtimeNs; } catch {}
    items.push({absPath: file, file: posix(relative(root, file)), rawText, meta, body, id: meta.id || basename(file, '.md'),
      title: meta.title || '', area: meta.area || '', status: meta.status || 'live', pin: meta.pin === 'true', once: meta.once || '',
      topics: parseList(meta.topics), words: parseList(meta.words),
      supersedes: parseList(meta.supersedes), supersededBy: meta.superseded_by || '',
      beside: parseList(meta.beside), specs: parseList(meta.spec), test: meta.test || '', updated: meta.updated || '', mtimeNs});
  }
  return {items};
}

function hasPersonCite(d, wordsByCite = null) {
  const cites = d.words?.length ? d.words : [...extractCitedWordIds(d.body)];
  if (!cites.length) return false;
  if (!wordsByCite) return true;
  return cites.some(c => {
    const w = wordsByCite.get(c);
    return !w || w.source !== 'relay';
  });
}

function isMissionDecision(d) {
  return d.status === 'live' && d.pin && (
    d.topics.some(t => /^mission$/i.test(t)) ||
    /^MISSION\b/i.test(d.title)
  );
}

function citedWordsTime(d, wordsByCite = null, cfg = null) {
  let best = null;
  for (const c of d.words || []) {
    const w = wordsByCite?.get(c);
    if (!w || w.source === 'relay') continue;
    const stamp = w.time || w.date;
    const ts = parseTimestamp(stamp, 0, cfg?.timezone || '');
    const ms = ts ? ts.epochMs : 0;
    if (!best || ms >= best.ms) best = {ms, stamp};
  }
  return best ? best.stamp : '';
}

function activeMission(decisions, wordsByCite = null, cfg = null) {
  const missions = decisions.filter(isMissionDecision);
  if (!missions.length) return null;
  missions.sort((a, b) =>
    Number(hasPersonCite(b, wordsByCite)) - Number(hasPersonCite(a, wordsByCite)) ||
    compareDecisionsNewestFirst(a, b, wordsByCite, cfg)
  );
  return missions[0];
}

const RELEASE_TAG_RE = /^(?:v?\d+\.\d+(?:\.\d+)*(?:-[\w.]+)?|release[-_][\w.]+)$/i;

function matchesTagInText(tag, text) {
  const esc = String(tag || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`(?:^|[^\\p{L}\\p{N}._-])${esc}(?=$|[^\\p{L}\\p{N}._-])`, 'iu').test(String(text || ''));
}

function isReleaseTag(tag, decisions) {
  if (RELEASE_TAG_RE.test(String(tag || ''))) return true;
  const low = String(tag || '').toLowerCase();
  return decisions.some(d =>
    d.status === 'live' && d.id !== 'charter' &&
    d.topics.some(t => t.toLowerCase() === low) &&
    (d.topics.some(t => t.toLowerCase() === 'scope') || /\bscope\b/i.test(d.title))
  );
}

function releaseScopeDecisions(tag, decisions, wordsByCite = null, cfg = null) {
  const low = String(tag || '').toLowerCase();
  const matches = decisions.filter(d =>
    d.status === 'live' && d.id !== 'charter' &&
    (d.topics.some(t => t.toLowerCase() === low) || matchesTagInText(tag, d.title))
  );
  if (!matches.length) return [];
  const isScope = d => d.topics.some(t => t.toLowerCase() === 'scope') || /\bscope\b/i.test(d.title);
  const explicit = matches.filter(isScope);
  return (explicit.length ? explicit : matches).sort((a, b) =>
    Number(hasPersonCite(b, wordsByCite)) - Number(hasPersonCite(a, wordsByCite)) ||
    Number(b.topics.some(t => t.toLowerCase() === low)) - Number(a.topics.some(t => t.toLowerCase() === low)) ||
    compareDecisionsNewestFirst(a, b, wordsByCite, cfg)
  );
}

function printReleaseScope(root, cfg, id, action, tags, updateCites) {
  const decisions = loadDecisions(root, cfg).items;
  const relTags = tags.filter(t => isReleaseTag(t, decisions));
  if (!relTags.length) return;
  const {byCite} = loadWords(root, cfg);
  const personUpdateWords = updateCites.map(c => byCite.get(c)).filter(w => w && w.source !== 'relay');
  for (const rel of relTags) {
    const scopes = releaseScopeDecisions(rel, decisions, byCite, cfg);
    console.log(`RELEASE SCOPE (${rel} — ${action} ${id}):`);
    if (scopes.length) {
      for (const d of scopes.slice(0, 3)) {
        const date = decisionDate(d);
        console.log(`- ${d.title} [${d.id}${date ? `, ${date}` : ''}]`);
        const scopeWords = d.words.map(c => byCite.get(c)).filter(w => w && w.source !== 'relay');
        if (scopeWords.length) {
          for (const w of scopeWords) console.log(`    > "${w.quote}" (${w.cite}, ${w.time || w.date})`);
        } else {
          const quote = /^> ?(.+)$/m.exec(d.body)?.[1];
          if (quote) console.log(`    > ${quote}`);
          else console.log('    (scope decision: no words cited)');
        }
      }
    } else {
      console.log(`- no scope decision recorded for ${rel}`);
    }
    if (personUpdateWords.length) {
      for (const w of personUpdateWords) console.log(`- words for ${action}: "${w.quote}" (${w.cite}, ${w.time || w.date})`);
    } else {
      console.log(`- words for ${action}: no words cited`);
    }
  }
}

function decisionDate(d) {
  return (d.updated || '').slice(0, 10) || (d.words?.[0] || '').slice(0, 10) || '';
}

function decisionUpdatedMs(d, cfg = null) {
  const stamp = d.updated || '';
  if (!stamp) return null;
  const ts = parseTimestamp(stamp, 0, cfg?.timezone || '');
  return ts ? ts.epochMs : null;
}

function decisionCitedMs(d, wordsByCite = null, cfg = null) {
  let best = null;
  for (const c of d.words || []) {
    const w = wordsByCite?.get(c);
    if (!w || w.source === 'relay') continue;
    const ts = parseTimestamp(w.time || w.date, 0, cfg?.timezone || '');
    if (ts && (best === null || ts.epochMs > best)) best = ts.epochMs;
  }
  return best;
}

function compareDecisionsNewestFirst(a, b, wordsByCite = null, cfg = null) {
  const au = decisionUpdatedMs(a, cfg), bu = decisionUpdatedMs(b, cfg);
  if (au !== null && bu !== null && au !== bu) return bu - au;
  if (au !== null && bu === null) return -1;
  if (au === null && bu !== null) return 1;
  const ac = decisionCitedMs(a, wordsByCite, cfg), bc = decisionCitedMs(b, wordsByCite, cfg);
  if (ac !== null && bc !== null && ac !== bc) return bc - ac;
  if (a.mtimeNs !== undefined && b.mtimeNs !== undefined && a.mtimeNs !== b.mtimeNs) {
    return b.mtimeNs > a.mtimeNs ? 1 : -1;
  }
  return String(b.updated || '').localeCompare(String(a.updated || '')) || a.id.localeCompare(b.id);
}

function decisionsAreBeside(a, b) {
  return a.beside.includes(b.id) || b.beside.includes(a.id) || a.beside.includes('true') || b.beside.includes('true');
}

function sameTopicConflicts(decisions, wordsByCite = null, cfg = null) {
  const byTopic = new Map();
  for (const d of decisions) {
    if (d.status !== 'live' || d.id === 'charter') continue;
    for (const raw of d.topics) {
      const t = raw.toLowerCase();
      if (!t) continue;
      if (!byTopic.has(t)) byTopic.set(t, []);
      byTopic.get(t).push(d);
    }
  }
  const pairs = new Map();
  for (const [topic, list] of byTopic) {
    if (list.length < 2) continue;
    for (let i = 0; i < list.length; i++) {
      for (let j = i + 1; j < list.length; j++) {
        const a = list[i], b = list[j];
        if (decisionsAreBeside(a, b)) continue;
        const key = a.id < b.id ? `${a.id}\0${b.id}` : `${b.id}\0${a.id}`;
        let entry = pairs.get(key);
        if (!entry) {
          const [newer, older] = compareDecisionsNewestFirst(a, b, wordsByCite, cfg) <= 0 ? [a, b] : [b, a];
          entry = {newer, older, topics: []};
          pairs.set(key, entry);
        }
        if (!entry.topics.includes(topic)) entry.topics.push(topic);
      }
    }
  }
  return [...pairs.values()].sort((x, y) => compareDecisionsNewestFirst(x.newer, y.newer, wordsByCite, cfg));
}

const stemOf = w => (w.length > 3 ? w.replace(/(?:ing|ed|es|s|e)$/, '') : w);
const topicTokens = text => { const s = String(text || ''); return (/[^\x00-\x7f]/.test(s) ? searchText(s).match(/\d+(?:\.\d+)+|[\p{L}\p{N}$]{2,}/gu) : s.toLowerCase().match(/\d+(?:\.\d+)+|[a-z0-9$]{2,}/g)) || []; };
const textStems = text => new Set(topicTokens(text).map(stemOf));

// Each term of a question becomes a group: the term and the other words the project uses for it (config `synonyms`).
function topicGroups(text, cfg) {
  const syn = Object.entries(cfg.raw.synonyms || {}).map(([k, v]) => [k, ...[].concat(v)].map(w => stemOf(searchText(w))));
  const seen = new Set();
  const groups = [];
  for (const w of topicTokens(text)) {
    if (QUERY_FILLER.has(w) || COMMON.has(w)) continue;
    const s = stemOf(w);
    if (seen.has(s)) continue;
    const group = syn.find(g => g.includes(s)) || [s];
    for (const x of group) seen.add(x);
    groups.push(group);
  }
  return groups;
}

const sharedGroups = (groups, text) => { const have = textStems(text); return groups.filter(g => g.some(s => have.has(s))).length; };

export function findDecisions(root, cfg, text, {all = false, skip = [], decisions = null, wordsByCite = null, minScore = 0, narrow = false, narrowLimit = 8, withMeta = false} = {}) {
  let groups = topicGroups(text, cfg);
  if (!groups.length) return [];
  const byCite = wordsByCite || loadWords(root, cfg).byCite;
  const pool = (decisions || loadDecisions(root, cfg).items).filter(d => (all || d.status === 'live') && !skip.includes(d.id) && d.id !== 'charter');
  const stems = pool.map(d => ({d, head: textStems(`${d.title} ${d.topics.join(' ')} ${d.area}`), body: textStems(d.body)}));
  // With a threshold, a word that sits in more than one decision in five is filler and counts for nothing.
  if (minScore) groups = groups.filter(g => stems.filter(x => g.some(s => x.head.has(s) || x.body.has(s))).length <= Math.max(3, stems.length / 5));
  const groupDf = groups.map(g => stems.filter(x => g.some(s => x.head.has(s) || x.body.has(s))).length);
  const rareCut = Math.max(4, stems.length * 0.35);
  const hasRareGroup = groups.length >= 2 && groupDf.some(n => n > 0 && n <= rareCut);
  let out = [];
  for (const {d, head, body} of stems) {
    let score = 0, headHits = 0, totalHits = 0, rareHits = 0;
    for (let i = 0; i < groups.length; i++) {
      const g = groups[i];
      if (g.some(s => head.has(s))) { score += 3; headHits++; totalHits++; if (groupDf[i] <= rareCut) rareHits++; }
      else if (g.some(s => body.has(s))) { score += 1; totalHits++; if (groupDf[i] <= rareCut) rareHits++; }
    }
    // A pinned decision is settled: it leads whenever it matches. minScore keeps filler out: one word in a title is 3.
    if (score && score + (d.pin ? 3 : 0) >= minScore) {
      out.push({d, cited: hasPersonCite(d, byCite), score: score + (d.pin ? 3 : 0), headHits, totalHits, rareHits});
    }
  }
  if (narrow && out.length > narrowLimit) {
    if (hasRareGroup && out.some(x => x.rareHits > 0)) out = out.filter(x => x.rareHits > 0);
    if (groups.length >= 2) {
      const multiHead = out.filter(x => x.totalHits >= 2 && x.headHits >= 1);
      if (multiHead.length) out = multiHead;
      else if (out.some(x => x.headHits >= 1)) out = out.filter(x => x.headHits >= 1);
      else if (out.some(x => x.totalHits >= 2)) out = out.filter(x => x.totalHits >= 2);
    } else if (out.some(x => x.headHits >= 1)) {
      out = out.filter(x => x.headHits >= 1);
    }
  }
  out.sort((a, b) =>
    Number(b.totalHits >= 2) - Number(a.totalHits >= 2) ||
    Number(b.headHits >= 1) - Number(a.headHits >= 1) ||
    Number(b.cited) - Number(a.cited) ||
    b.headHits - a.headHits ||
    b.score - a.score ||
    compareDecisionsNewestFirst(a.d, b.d, byCite, cfg)
  );
  return withMeta ? out : out.map(x => x.d);
}

function printDecided(root, cfg, text, {limit = 8, all = false, skip = [], decisions = null, wordsByCite = null, showMore = true, head = "DECIDED (the person's live decisions on this, best match first. State them as facts and never re-ask)"} = {}) {
  const byCite = wordsByCite || loadWords(root, cfg).byCite;
  const found = findDecisions(root, cfg, text, {all, skip, decisions, wordsByCite: byCite, narrow: true, narrowLimit: limit, withMeta: true});
  if (!found.length) return 0;
  console.log(`${head}:`);
  for (const {d} of found.slice(0, limit)) {
    const quote = /^> ?(.+)$/m.exec(d.body)?.[1] || '';
    const parts = [d.id];
    if (d.status !== 'live') parts.push(d.status);
    if (!hasPersonCite(d, byCite)) parts.push("lead's call");
    const date = decisionDate(d);
    if (date) parts.push(date);
    console.log(`- ${d.title} [${parts.join(', ')}]`);
    if (quote) console.log(`    ${clip(quote, 200)}`);
  }
  if (showMore) {
    const restActionable = found.slice(limit).filter(x => x.headHits >= 1).length;
    if (restActionable > 0) console.log(`  + ${restActionable} more matching decisions: narrow with a rarer word (or --full)`);
  }
  return found.length;
}

// decide: record what the person's words decide, with their quotes, and retire what it replaces.
function cmdDecide(root, cfg, flags, pos) {
  rejectInventedTimeFlags(flags);
  const now = nowInZone(cfg);
  const title = pos.join(' ').replace(/\s+/g, ' ').trim();
  const name = optionText(flags.name);
  if (!title && !name) fail('usage: recollector decide "<the decision in one line>" --words CITES [--into PLAYBOOK[:STEP] | --into charter] [--topics a,b] [--area AREA] [--supersedes ID] [--beside [ID]] [--pin] [--once WORK] [--name ID] [--body -]');
  const id = slugify(name || title);
  const dir = join(root, cfg.recordsDir, 'decisions');
  const file = join(dir, `${id}.md`);
  const prev = existsSync(file) ? parseFrontMatter(readFileSync(file, 'utf8')) : null;
  if (!prev && !title) fail(`decision not found: ${id}`);
  const cites = parseList(optionText(flags.words));
  const byCite = citedWords(root, cfg, cites);
  const wordsMap = cites.length ? byCite : null;
  const personCites = [];
  for (const cite of cites) {
    const w = byCite.get(cite);
    if (w && w.source === 'relay') {
      console.warn(`Warning: ${cite} is a relay (source: relay), not the person's words — not quoted`);
      continue;
    }
    personCites.push(cite);
  }
  // A new decision whose name matches the one it replaces rewrites that record in place: it never supersedes itself.
  const old = parseList(optionText(flags.supersedes)).map(o => slugify(o)).filter(o => o !== id);
  const topicsList = parseList(formatList([...parseList(prev?.meta.topics), ...parseList(optionText(flags.topics))]));
  const topicSet = new Set(topicsList.map(t => t.toLowerCase()));
  const existingLive = loadDecisions(root, cfg).items
    .filter(d => d.status === 'live' && d.id !== id && !old.includes(d.id) && d.id !== 'charter');
  const sameTopicBefore = topicSet.size
    ? existingLive.filter(d => d.topics.some(t => topicSet.has(t.toLowerCase())))
        .sort((a, b) => compareDecisionsNewestFirst(a, b, wordsMap, cfg))
    : [];
  const besideIds = [];
  if (flags.beside !== undefined) {
    if (flags.beside === true) besideIds.push(...sameTopicBefore.map(d => d.id));
    else {
      for (const b of parseList(optionText(flags.beside)).map(o => slugify(o))) {
        if (!existsSync(join(dir, `${b}.md`))) console.warn(`Warning: no decision ${b} to sit beside`);
        besideIds.push(b);
      }
    }
  }
  const meta = {...prev?.meta, id, title: title || prev.meta.title, area: optionText(flags.area) || prev?.meta.area || cfg.areas[0], status: 'live',
    topics: formatList(topicsList),
    words: formatList([...parseList(prev?.meta.words), ...personCites]),
    supersedes: formatList([...parseList(prev?.meta.supersedes), ...old]),
    beside: formatList([...parseList(prev?.meta.beside), ...besideIds]),
    updated: now.stamp};
  if (flags.pin !== undefined) meta.pin = flags.pin === true || flags.pin === 'true' ? 'true' : '';
  // A one-off decision about one piece of work: tidy archives it once that item or tag has no live work.
  if (flags.once !== undefined) meta.once = optionText(flags.once);
  // --spec: the rule is part of what a product is, and `spec <product>` prints it. A lead's ruling (no words of the
  // person) names the test that proves it (Recollector 1.2: every rule has a test).
  // A rule can be part of more than one product: --spec adds this one to the list it already has.
  if (flags.spec !== undefined) meta.spec = formatList([...new Set([...parseList(meta.spec), slugify(optionText(flags.spec))])]);
  if (flags.test !== undefined) meta.test = optionText(flags.test);
  if (meta.spec && !personCites.length && !parseList(meta.words).length && !meta.test) fail(`a ruling on ${meta.spec} with no words of theirs names the test that proves it: --test <test file or name>`);
  delete meta.superseded_by;
  let body = flags.body !== undefined ? optionBody(flags.body) : (prev?.body.trim() || '');
  for (const cite of personCites) {
    const w = byCite.get(cite);
    if (w && !body.includes(cite)) body += `${body ? '\n\n' : ''}> "${clip(w.quote, 400)}" (${cite}, ${w.time || w.date})`;
  }
  // --into: the rule is written where it is read, in the same turn. A playbook step gets the rule with the time and cite
  // of the words it rests on, a playbook with fewer than twelve steps can take it as a new step, and the charter takes a
  // project fact. The decision keeps `home`, so health counts it as read before acting.
  const into = optionText(flags.into);
  const homeCite = personCites[0] || parseList(meta.words)[0] || '';
  if (into) meta.home = writeRuleHome(root, cfg, into, meta.title, homeCite ? citedWords(root, cfg, [homeCite]).get(homeCite) : null, homeCite, now);
  // A rule whose words change is rewritten where it lives, so its playbook never keeps the old rule beside the record.
  else if (prev?.meta.home && title && prev.meta.title && title !== prev.meta.title) rewriteRuleHome(root, cfg, prev.meta.home, prev.meta.title, title, now);
  writeFileAtomic(file, serializeFrontMatter(meta, body, DECISION_KEY_ORDER));
  for (const o of old) {
    const path = join(dir, `${o}.md`);
    if (!existsSync(path)) { console.warn(`Warning: no decision ${o} to supersede`); continue; }
    const gone = parseFrontMatter(readFileSync(path, 'utf8'));
    writeFileAtomic(path, serializeFrontMatter({...gone.meta, status: 'superseded', superseded_by: id, updated: now.stamp}, gone.body, DECISION_KEY_ORDER));
  }
  const rels = [
    ...(old.length ? [`supersedes ${old.join(', ')}`] : []),
    ...(besideIds.length ? [`beside ${besideIds.join(', ')}`] : []),
  ];
  // A reminder, never a hold: the agent puts the decision into the procedure for the work that could break it.
  if (!meta.home) markLesson(root, {cite: personCites[0] || id, decision: id});
  if (meta.title.length > 140) console.warn('Warning: say the decision in under 140 characters. The quotes carry the rest.');
  const savedBeside = parseList(meta.beside);
  if (sameTopicBefore.length) {
    const settled = sameTopicBefore.every(d => savedBeside.includes(d.id) || d.beside.includes(id) || savedBeside.includes('true') || d.beside.includes('true'));
    const shared = [...new Set(sameTopicBefore.flatMap(d => d.topics.filter(t => topicSet.has(t.toLowerCase()))))].join(', ');
    console.log(settled
      ? `SAME TOPIC (live beside ${id} on ${shared}):`
      : `SAME TOPIC (still live on ${shared}; settle with: recollector decide --name ${id} --supersedes <id> or --beside <id>):`);
    for (const d of sameTopicBefore) {
      const date = decisionDate(d);
      console.log(`- ${d.title} [${d.id}${date ? `, ${date}` : ''}]`);
    }
  }
  printDecided(root, cfg, meta.title, {limit: 5, skip: [id, ...old, ...sameTopicBefore.map(d => d.id)], wordsByCite: wordsMap, showMore: false, head: `NEAR (still live. If ${id} replaces one: recollector decide --name ${id} --supersedes <id>)`});
  if (meta.home) console.log(`HOME: written into ${meta.home}`);
  else console.log(`PROCEDURE: put this rule where it is read, this turn: recollector decide --name ${id} --into <playbook>:<step> (or --into charter for a project fact).`);
  console.log(`decided ${id}${rels.length ? ` (${rels.join('; ')})` : ''} (${now.stamp})`);
}

function rewriteRuleHome(root, cfg, home, oldRule, newRule, now) {
  const strip = r => r.replace(/[.\s]+$/, '');
  if (home === 'charter') {
    const path = join(root, cfg.recordsDir, 'fundamentals.md');
    if (existsSync(path)) writeFileAtomic(path, readFileSync(path, 'utf8').replace(strip(oldRule), strip(newRule)));
    return;
  }
  const entry = findRecord(root, cfg, 'procedures', home.split(':')[0], loadProcedures);
  if (!entry || !entry.body.includes(strip(oldRule))) { console.warn(`Warning: the old rule is not in ${home} as written: rewrite it there by hand`); return; }
  writeFileAtomic(entry.absPath, serializeFrontMatter({...entry.meta, updated: now.stamp}, entry.body.replace(strip(oldRule), strip(newRule)), PROCEDURE_KEY_ORDER));
  console.log(`HOME: rewritten in ${home}`);
}
// Writes a decided rule into its home and returns where: `<playbook>:<step>` or `charter`. A step that already carries the
// rule's cite is left as it is, so deciding again never writes it twice.
function writeRuleHome(root, cfg, into, rule, words, cite, now) {
  const when = words ? ` (${shortStamp(words.time || words.date)}, ${cite})` : '';
  const line = `${rule.replace(/[.\s]+$/, '')}${when}.`;
  if (into === 'charter') {
    const path = join(root, cfg.recordsDir, 'fundamentals.md');
    const have = loadFundamentals(root, cfg);
    if (have.some(f => f.startsWith(rule.slice(0, 40)))) return 'charter';
    if (have.length >= FUNDAMENTALS_MAX) fail(`the charter has ${have.length} fundamentals: merge or drop one in ${cfg.recordsDir}/fundamentals.md first, or put the rule in its playbook (--into <playbook>:<step>)`);
    if (rule.split(/\s+/).length > FUNDAMENTAL_WORDS) fail(`a fundamental is ${FUNDAMENTAL_WORDS} words at most: say the fact shorter, or put the rule in its playbook`);
    const text = existsSync(path) ? readFileSync(path, 'utf8') : '';
    writeFileAtomic(path, `${text}${text && !text.endsWith('\n') ? '\n' : ''}- ${rule.replace(/[.\s]+$/, '')}.\n`);
    return 'charter';
  }
  const [pid, stepText] = into.split(':');
  const found = findRecord(root, cfg, 'procedures', pid, loadProcedures);
  if (!found) fail(`no playbook ${pid}: recollector brief <the job> names it`);
  const entry = {...found, id: found.id || found.meta?.id || pid, body: found.body || ''};
  const lines = entry.body.split('\n');
  const steps = lines.map((l, i) => [i, /^(\d+)\.\s/.exec(l)]).filter(([, m]) => m);
  let body = entry.body, home;
  if (stepText) {
    const at = steps.find(([, m]) => m[1] === stepText);
    if (!at) fail(`${entry.id} has no step ${stepText} (steps ${steps.map(([, m]) => m[1]).join(', ') || 'none'})`);
    // A step runs to the line before the next step.
    const next = steps.find(([i]) => i > at[0]);
    const end = (next ? next[0] : lines.length) - 1;
    let last = end; while (last > at[0] && !lines[last].trim()) last--;
    const stepNow = lines.slice(at[0], last + 1).join('\n');
    // A step that already says the rule, or already rests on the same words, carries it: nothing is written twice.
    if (!stepNow.includes(rule.replace(/[.\s]+$/, '')) && !(cite && stepNow.includes(cite))) lines[last] = `${lines[last].replace(/\s+$/, '')} ${line}`;
    body = lines.join('\n'); home = `${entry.id}:${stepText}`;
  } else {
    const have = steps.find(([i]) => lines[i].includes(rule.replace(/[.\s]+$/, '')));
    if (have) return `${entry.id}:${have[1][1]}`;
    if (steps.length >= 12) fail(`${entry.id} has ${steps.length} steps: name the step this rule changes (--into ${entry.id}:<step>), never a thirteenth`);
    const n = steps.length ? Number(steps[steps.length - 1][1][1]) + 1 : 1;
    body = `${body.replace(/\s+$/, '')}\n${n}. ${line}`; home = `${entry.id}:${n}`;
  }
  const meta = {...entry.meta, words: formatList([...parseList(entry.meta.words), ...(cite ? [cite] : [])]), updated: now.stamp};
  writeFileAtomic(entry.absPath, serializeFrontMatter(meta, body, PROCEDURE_KEY_ORDER));
  return home;
}

// Keys never reach a record: known key shapes, and any long unbroken mixed token. Extend with config `secretPatterns`.
export function redactSecrets(text, cfg) {
  let out = String(text).replace(/\b(?:sk-|AIza|gh[pousr]_|github_pat_|xox[abprs]-)[A-Za-z0-9_-]{12,}|\b[A-Za-z0-9]{32,}\b/g, m =>
    /^(?:sk-|AIza|gh[pousr]_|github_pat_|xox)/.test(m) || (/[a-z]/.test(m) && /[A-Z]/.test(m) && /\d/.test(m)) ? '[key removed]' : m);
  for (const pattern of [].concat(cfg?.raw?.secretPatterns || [])) out = out.replace(new RegExp(pattern, 'g'), '[key removed]');
  return out;
}

// Two clones append to the same day of words: a union merge never conflicts. The file sits beside the words.
function ensureUnionMerge(root, cfg) {
  const path = join(root, cfg.recordsDir, 'words', '.gitattributes');
  if (!existsSync(path)) writeFileAtomic(path, '*.md merge=union\n');
}

export function loadWork(root, cfg) {
  const dir = join(root, cfg.recordsDir, 'work');
  const items = [];
  const byId = new Map();
  const parseErrors = [];
  const defView = defaultWorkViewId(cfg);

  for (const file of listMarkdownFiles(dir)) {
    const rel = posix(relative(root, file));
    const expectedId = basename(file, '.md');
    const rawText = readFileSync(file, 'utf8');
    const {meta, body, error} = parseFrontMatter(rawText);
    if (error) { parseErrors.push({file: rel, error}); continue; }
    const entry = {
      file: rel,
      absPath: file,
      rawText,
      expectedId,
      id: meta.id || expectedId,
      title: meta.title || '',
      area: meta.area || cfg.areas[0] || 'general',
      status: meta.status || 'running',
      priority: /^P[012]$/.test(meta.priority || '') ? meta.priority : '',
      holder: meta.holder || '',
      where: meta.where || '',
      next: meta.next || '',
      due: meta.due || '',
      done_when: meta.done_when || '',
      updated: meta.updated || '',
      status_inferred: meta.status_inferred === 'true',
      words: parseList(meta.words),
      tags: parseList(meta.tags),
      view: meta.view || defView,
      section: meta.section || '',
      order: meta.order !== undefined ? Number(meta.order) : 999999,
      spec: meta.spec || '',
      meta,
      body,
    };
    items.push(entry);
    byId.set(entry.id, entry);
  }
  return {items, byId, parseErrors};
}

export function loadProcedures(root, cfg) {
  const dir = join(root, cfg.recordsDir, 'procedures');
  const items = [];
  const byId = new Map();
  const parseErrors = [];

  for (const file of listMarkdownFiles(dir)) {
    const rel = posix(relative(root, file));
    const expectedId = basename(file, '.md');
    const rawText = readFileSync(file, 'utf8');
    const {meta, body, error} = parseFrontMatter(rawText);
    if (error) { parseErrors.push({file: rel, error}); continue; }
    const entry = {
      file: rel,
      absPath: file,
      rawText,
      expectedId,
      id: meta.id || expectedId,
      title: meta.title || '',
      when: meta.when || '',
      on: meta.on || '',
      tool: meta.tool || '',
      updated: meta.updated || '',
      words: parseList(meta.words),
      tags: parseList(meta.tags),
      section: meta.section || '',
      order: meta.order !== undefined ? Number(meta.order) : 999999,
      spec: meta.spec || '',
      names: parseList(meta.names),
      meta,
      body,
    };
    items.push(entry);
    byId.set(entry.id, entry);
  }
  return {items, byId, parseErrors};
}


// A page or rule that quotes the person can fall behind what they said later on the same topic (3 Dec: a product page
// quoted an early count of colors and brushes, while the person's later words that day gave every free app a different
// count, and a worker was sent to cut a design the person had made). For the cites in a text this returns
// the newer words on the same topic it does not quote (most of the cited word's tags shared), and the cites already
// retired by later words. The newest words win, so whoever reads the page reads these first.
const wordAt = w => String(w.time || w.date).replace(/~/g, '');
const WORD_CITE_RE = /\b(\d{4}-\d{2}-\d{2})#(w-[A-Za-z0-9-]+)/g;
export function wordsBehind(text, words, {minShared = 3, share = 0.6, limit = 6} = {}) {
  const citesIn = t => new Set([...String(t || '').matchAll(WORD_CITE_RE)].map(m => `${m[1]}#${m[2]}`));
  const cited = citesIn(text);
  // Words a page lists as read and left out count as read, but they are off its topic, so they never anchor a search.
  const anchors = citesIn(String(text || '').split('\n').filter(l => !/\bleft out\b/i.test(l)).join('\n'));
  // Common tags (app, windows, store) join unrelated words, so a match needs two tags rarer than one word in fifty.
  if (!words.tagCount) {
    words.tagCount = new Map();
    for (const e of words.allEntries) for (const t of new Set(e.tags)) words.tagCount.set(t, (words.tagCount.get(t) || 0) + 1);
  }
  const rare = t => (words.tagCount.get(t) || 0) < Math.max(3, words.allEntries.length / 50);
  const newer = new Map();
  const retired = [];
  for (const c of anchors) {
    const w = words.byCite.get(c);
    if (!w) continue;
    if (w.supersededBy && !cited.has(w.supersededBy)) retired.push({cite: c, by: w.supersededBy});
    if (!w.tags.length) continue;
    for (const n of words.allEntries) {
      if (n === w || cited.has(n.cite) || n.supersededBy || n.source === 'relay') continue;
      if (wordAt(n) <= wordAt(w)) continue;
      const both = n.tags.filter(t => w.tags.includes(t));
      const shared = both.length;
      if (shared < minShared || shared < Math.ceil(share * Math.min(w.tags.length, n.tags.length))) continue;
      if (both.filter(rare).length < 2) continue;
      const prev = newer.get(n.cite);
      if (!prev || shared > prev.shared) newer.set(n.cite, {word: n, over: c, shared});
    }
  }
  const list = [...newer.values()].sort((a, b) => wordAt(b.word).localeCompare(wordAt(a.word)));
  return {newer: list.slice(0, limit), more: Math.max(0, list.length - limit), retired};
}

export function behindLines(text, words, indent = '  ') {
  const {newer, more, retired} = wordsBehind(text, words);
  const out = [];
  for (const r of retired) out.push(`${indent}RETIRED QUOTE: ${r.cite} was superseded by ${r.by}`);
  for (const {word, over} of newer) out.push(clip(`${indent}NEWER WORDS (after ${over}, not quoted here): ${word.cite} ${word.time || word.date}: "${word.quote.replace(/\s+/g, ' ')}"`, 230));
  if (more) out.push(`${indent}  + ${more} more newer words on the same topics`);
  return out;
}

function loadRecentWords(root, cfg, days) {
  const dir = join(root, cfg.recordsDir, 'words');
  if (!existsSync(dir)) return {recentDates: [], recentWords: []};
  const entries = readdirSync(dir, {withFileTypes: true});
  if (entries.some(e => e.isDirectory() || (e.isFile() && e.name.endsWith('.md') && !/^\d{4}-\d{2}-\d{2}\.md$/.test(e.name)))) {
    const {byDay} = loadWords(root, cfg);
    const recentDates = [...byDay.keys()].sort().reverse().slice(0, days);
    const recentWords = recentDates.flatMap(date => byDay.get(date).entries.filter(w => w.source !== 'relay').toReversed());
    return {recentDates, recentWords};
  }
  const dates = entries
    .filter(e => e.isFile() && /^\d{4}-\d{2}-\d{2}\.md$/.test(e.name))
    .map(e => e.name.slice(0, 10))
    .sort()
    .reverse()
    .slice(0, days);
  const recentDates = [];
  const recentWords = [];
  for (const d of dates) {
    const dayData = loadWords(root, cfg, d).byDay.get(d);
    if (dayData) {
      const own = dayData.entries.filter(w => w.source !== 'relay');
      if (own.length) {
        recentDates.push(d);
        recentWords.push(...own.toReversed());
      }
    }
  }
  return {recentDates, recentWords};
}

function defaultWorkViewId(cfg) {
  const v = cfg.views.find(x => x.type === 'work');
  return v ? v.id : 'open-work';
}

function isLiveWork(w, cfg) {
  if (CLOSED_STATUSES.has(w.status)) return false;
  return !w.view || !cfg.views.some(v => v.type === 'work') || cfg.views.some(v => v.type === 'work' && v.id === w.view);
}

// ── Date extraction from prose for recency ranking ───────────────────────────

const MONTHS = {
  jan: '01', feb: '02', mar: '03', apr: '04', may: '05', jun: '06',
  jul: '07', aug: '08', sep: '09', sept: '09', oct: '10', nov: '11', dec: '12',
  january: '01', february: '02', march: '03', april: '04', june: '06',
  july: '07', august: '08', september: '09', october: '10', november: '11', december: '12',
};

export function extractLatestDateFromText(text, fallbackYear = new Date().getUTCFullYear(), maxDate = '') {
  if (!text) return '';
  const found = [];
  const accept = d => { if (isValidYmd(d) && (!maxDate || d <= maxDate)) found.push(d); };
  let m;
  const isoRe = /\b(20\d{2})-(\d{2})-(\d{2})\b/g;
  while ((m = isoRe.exec(text))) accept(`${m[1]}-${m[2]}-${m[3]}`);
  const compactRe = /\b(20\d{2})(0[1-9]|1[0-2])(0[1-9]|[12]\d|3[01])\b/g;
  while ((m = compactRe.exec(text))) accept(`${m[1]}-${m[2]}-${m[3]}`);
  const dayMonRe = /\b(\d{1,2})\s+(Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|Jul(?:y)?|Aug(?:ust)?|Sep(?:t(?:ember)?)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)(?:\s+(20\d{2}))?\b/gi;
  while ((m = dayMonRe.exec(text))) {
    const day = m[1].padStart(2, '0');
    const mon = MONTHS[m[2].toLowerCase()];
    const yr = m[3] || String(fallbackYear);
    if (mon) accept(`${yr}-${mon}-${day}`);
  }
  if (!found.length) return '';
  found.sort();
  return found[found.length - 1];
}

// ── CLI option parsing ───────────────────────────────────────────────────────

const TIME_FLAGS = new Set(['time', 'date', 'updated', 'timestamp', 'at']);
const WORD_FLAGS = new Set(['tags', 'context', 'source', 'lane', 'note', 'supersedes', 'help', 'root', ...TIME_FLAGS]);
const BRIEF_FLAGS = new Set(['all', 'limit', 'full', 'help', 'root']);
const BOOL_FLAGS = new Set(['all', 'full', 'strict', 'check', 'update', 'help', 'mail', 'config', 'evidence', 'show', 'stop', 'pin', 'fetch', 'claude-code', 'starter', 'no-lesson', 'compact', 'mine']);

function parseCli(argv) {
  const flags = Object.create(null);
  const pos = [];
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--') { pos.push(...argv.slice(i + 1)); break; }
    const allowed = pos[0] === 'word' ? (pos.length > 1 ? TIME_FLAGS : WORD_FLAGS)
      : pos[0] === 'brief' ? BRIEF_FLAGS : null;
    const match = /^--([\w-]+)(?:=([\s\S]*))?$/.exec(arg);
    if (!match || (allowed && !allowed.has(match[1]))) {
      pos.push(arg);
      continue;
    }
    const [, key, value] = match;
    if (value !== undefined) flags[key] = value;
    else if (BOOL_FLAGS.has(key) || i + 1 >= argv.length || /^--(?:[\w-]+(?:=|$)|$)/.test(argv[i + 1])) {
      flags[key] = true;
    } else {
      flags[key] = argv[++i];
    }
  }
  return {flags, pos};
}

function rejectInventedTimeFlags(flags) {
  for (const forbidden of TIME_FLAGS) {
    if (flags[forbidden] !== undefined) {
      fail(`Refused: --${forbidden} is not allowed. Times come from the system clock and are never invented.`);
    }
  }
}

export function fail(msg) {
  throw new Error(msg);
}

export function clip(str, max = 120) {
  const clean = String(str || '').replace(/\s+/g, ' ').trim();
  return clean.length > max ? clean.slice(0, max - 3).replace(/[\ud800-\udbff]$/, '') + '...' : clean;
}

// ── Command: init ────────────────────────────────────────────────────────────

const AGENTS_SECTION_START = '<!-- recollector:start -->';
const AGENTS_SECTION_END = '<!-- recollector:end -->';

const HANDOFF_TEMPLATE = `# Handoff

Keep this file short (about one page) and read it whole at every start and after every compaction. Update it directly when things change. \`recollector\` never parses, ranks, or renders it.

## Who is who

- Owner: <name and how they prefer updates>
- Lead agent: <role and active branch>
- Other agents: <names and responsibilities>

## Where things are

- Workspace branch: \`<branch>\`
- Records: \`records/\` (\`words/\`, \`work/\`, \`procedures/\`)
- Rendered docs: \`docs/open-work.md\`, \`docs/procedures.md\`
- Key files and tools: <paths>

## Three things that matter now

1. <highest-priority goal or blocker>
2. <second priority>
3. <third priority>

## How to start

1. Read this file whole at every start and after every compaction.
2. Run \`recollector now\` (or read \`docs/open-work.md\` if you have only file access).
3. Before planning or acting on any topic, run \`recollector brief <topic words>\`.
`;

function buildMailGuardWorkflow(branch) {
  return `name: Recollector mail wipe guard

on:
  push:
    branches:
      - ${branch}

permissions:
  contents: write

jobs:
  mail-guard:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
        with:
          fetch-depth: 0
      - uses: actions/setup-node@v4
        with:
          node-version: 22
      - name: Check mail branch for unrecorded bulk deletions
        run: |
          git config user.name "recollector-mail-guard"
          git config user.email "recollector-mail-guard@users.noreply.github.com"
          npx --yes recollector mail check --write-alerts
`;
}

function buildAgentsSection(withMail) {
  const lines = [
    AGENTS_SECTION_START,
    "## Records",
    "",
    "Your memory for this project is plain Markdown in this repository: `HANDOFF.md` and `records/`. Read and write it with the `recollector` command or as ordinary files.",
    "- When you start, and after any reset of your context, run `recollector now` and read it whole.",
    "- Before a task, run `recollector brief <the task>` and follow what it prints. Before you ask the user anything, run `recollector brief <your question>`, and if they already answered, use that answer.",
    "- Nothing leaves you unchecked: write anything going to the user or another agent (a message, a mail, a prompt, a file) as a draft and run `recollector before <draft>`. It stops only when the draft breaks a rule (a leaked key, a forbidden command or phrase, a public-text rule, a question a live decision already answers, or a positively asserted procedure prohibition) and shows other related rules as non-blocking reminders. Change a violating draft, or rerun with `--ok \"<why it obeys>\"` for a real exception. Send exactly what passed. Where the harness has hooks, `recollector hook send` and `hook stop` run the same check.",
    "- The user's messages are recorded as they arrive where the hooks are installed. Otherwise record their exact words yourself (`word`). Say in one line what a word decides (`note`), and open anything to do (`item`, with who does it and when it is done). Treat ideas and findings from anywhere, other agents and reports included, the same way: work, a note, or a recorded decision not to, with the reason.",
    "- When the user corrects you or something goes wrong, the lesson goes into the how-to it came from (`procedure`) that turn, before you fix the thing itself, so no agent repeats it. When the lesson forbids something, write it as a never or only line: `before` then shows it beside every draft it touches. Add no check that refuses: the hooks show the goal, the procedures a message touches and the person's words, and you act on them.",
    "- A note, title or summary an agent writes is never the user's words. Quote them verbatim and never attribute to them a figure or rule they did not say.",
    "- Every decision of the user's goes into the procedure for the work that could break it, the turn you record it, without being asked.",
    "- Keep to the user's order: read the goal and the parked items every turn. Work they put after something else is an item with `--status parked` saying what it waits for, and `before` names it beside any draft that touches it.",
    "- Before you stop, act on the loose ends `now` lists and update `HANDOFF.md` to how things stand.",
    "- Only the user's own recorded words count as their approval. Keep the records short and true, and close what is done.",
  ];
  if (withMail) {
    lines.push("- Talk to other agents on the mail branch (`mail/<name>/`) with `recollector mail list`, `send`, `read` and `done`, or as ordinary files.");
  }
  lines.push(AGENTS_SECTION_END);
  return lines.join("\n");
}

function cmdInit(root, cfg, flags) {
  const withMail = Boolean(flags.mail);
  const recDir = join(root, cfg.recordsDir);
  mkdirSync(join(recDir, 'words'), {recursive: true});
  mkdirSync(join(recDir, 'work'), {recursive: true});
  mkdirSync(join(recDir, 'procedures'), {recursive: true});
  // Two clones append to the same day of words and regenerate the same views. A union merge never conflicts, and
  // the next render rewrites a view whole.
  const attrPath = join(root, '.gitattributes');
  const attrs = existsSync(attrPath) ? readFileSync(attrPath, 'utf8') : '';
  const wanted = [`${cfg.recordsDir}/words/*.md`, ...cfg.views.map(view => view.path)]
    .map(path => `${path} merge=union`).filter(line => !attrs.includes(line));
  if (wanted.length) writeFileSync(attrPath, attrs + (attrs && !attrs.endsWith('\n') ? '\n' : '') + wanted.join('\n') + '\n');

  const cfgData = cfg.configPath ? cfg.raw : {timezone: cfg.timezone};
  if (withMail && !cfgData.mail?.enabled) {
    cfgData.mail = {...cfgData.mail, enabled: true};
    writeFileAtomic(join(root, 'records', 'config.json'), JSON.stringify(cfgData, null, 2) + '\n');
  } else if (flags.config && !cfg.configPath) {
    writeFileAtomic(join(root, 'records', 'config.json'), JSON.stringify(cfgData, null, 2) + '\n');
  }

  const handoffPath = join(root, 'HANDOFF.md');
  let handoffStatus;
  if (existsSync(handoffPath)) {
    handoffStatus = 'kept existing';
  } else {
    writeFileSync(handoffPath, HANDOFF_TEMPLATE);
    handoffStatus = 'created template';
  }

  let workflowStatus = null;
  if (withMail) {
    const wfPath = join(root, '.github', 'workflows', 'recollector-mail-guard.yml');
    if (existsSync(wfPath)) {
      workflowStatus = 'kept existing';
    } else {
      mkdirSync(dirname(wfPath), {recursive: true});
      writeFileSync(wfPath, buildMailGuardWorkflow(cfgData.mail?.branch || 'mail'));
      workflowStatus = 'created';
    }
  }

  const agentsPath = join(root, 'AGENTS.md');
  const section = buildAgentsSection(Boolean(cfgData.mail?.enabled));
  let agentsStatus;
  if (!existsSync(agentsPath)) {
    writeFileSync(agentsPath, section + '\n');
    agentsStatus = 'created';
  } else {
    const prev = readFileSync(agentsPath, 'utf8');
    const eol = prev.includes('\r\n') ? '\r\n' : '\n';
    const nextSection = section.replace(/\n/g, eol);
    if (prev.includes(AGENTS_SECTION_START) && prev.includes(AGENTS_SECTION_END)) {
      const next = prev.replace(
        new RegExp(`${AGENTS_SECTION_START}[\\s\\S]*?${AGENTS_SECTION_END}`),
        nextSection,
      );
      if (next !== prev) {
        writeFileSync(agentsPath, next);
        agentsStatus = 'updated Records section';
      } else {
        agentsStatus = 'unchanged (already configured)';
      }
    } else if (/^## Records\b/m.test(prev) && prev.includes('recollector brief')) {
      agentsStatus = 'unchanged (already configured)';
    } else {
      const sep = prev.endsWith(eol + eol) ? '' : (prev.endsWith(eol) ? eol : eol + eol);
      writeFileSync(agentsPath, prev + sep + nextSection + eol);
      agentsStatus = 'appended Records section';
    }
  }

  console.log(`initialized recollector in ${root}`);
  console.log(`  HANDOFF.md: ${handoffStatus}`);
  if (workflowStatus) console.log(`  .github/workflows/recollector-mail-guard.yml: ${workflowStatus}`);
  console.log(`  AGENTS.md: ${agentsStatus}`);
  if (flags.starter) {
    const starterDir = join(dirname(fileURLToPath(import.meta.url)), 'starter');
    for (const name of readdirSync(starterDir).filter(name => name.endsWith('.md')).sort()) {
      const target = join(recDir, 'procedures', name);
      let status = 'created';
      try { copyFileSync(join(starterDir, name), target, constants.COPYFILE_EXCL); }
      catch (err) {
        if (err.code !== 'EEXIST') throw err;
        status = 'kept existing';
      }
      console.log(`  ${posix(relative(root, target))}: ${status}`);
    }
  }
  const claudePath = join(root, 'CLAUDE.md');
  if (!existsSync(claudePath)) { writeFileSync(claudePath, '@AGENTS.md\n'); console.log('  CLAUDE.md: created (imports AGENTS.md)'); }
  else console.log('  CLAUDE.md: kept existing');
  // Claude Code's hooks are an optional add-on (claude-code.md): the core works in any agent from AGENTS.md alone.
  if (flags['claude-code']) console.log(`  .claude/settings.json: ${writeClaudeHooks(root)}`);
  else console.log('  Claude Code hooks: not written (optional: recollector init --claude-code, see claude-code.md)');
}

// ── Command: brief ───────────────────────────────────────────────────────────

const QUERY_FILLER = new Set(['a', 'an', 'are', 'for', 'from', 'how', 'in', 'is', 'of', 'on', 'the', 'to', 'with']);

function searchText(value) {
  return (value || '').normalize('NFC').toLowerCase();
}

function searchTerms(phrase) {
  const tokens = phrase.match(/[\p{L}\p{M}\p{N}/@.#_-]+|\p{Extended_Pictographic}/gu) || [];
  const terms = [...new Set(tokens.map(token => token.replace(/^\.+|\.+$/g, '')).filter(Boolean))];
  const useful = terms.filter(term => !QUERY_FILLER.has(term));
  return (useful.length ? useful : terms).map(term => {
    if (/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\p{Script=Thai}]/u.test(term)) {
      return text => text.includes(term);
    }
    const escaped = term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const plural = /^[a-z]{3,}$/.test(term) && !term.endsWith('s') ? '(?:s|es)?' : '';
    const pattern = new RegExp(`(?:^|[^\\p{L}\\p{M}\\p{N}])${escaped}${plural}(?=$|[^\\p{L}\\p{M}\\p{N}])`, 'u');
    return text => text.includes(term) && pattern.test(text);
  });
}

function matchRecord(candidate, terms, phrase) {
  const title = searchText(candidate.title);
  const labels = searchText([candidate.id, candidate.when, ...candidate.tags].join(' '));
  const body = searchText(candidate.body);
  let matched = 0;
  let score = 0;
  for (const match of terms) {
    if (match(title)) score += 4;
    else if (match(labels)) score += 3;
    else if (match(body)) score += 1;
    else continue;
    matched++;
  }
  if (matched) {
    const exactHint = candidate.when?.split(',').some(hint => searchText(hint.trim()) === phrase);
    if (title === phrase || exactHint) score += 5;
    else if (title.includes(phrase) || labels.includes(phrase)) score += 3;
  }
  return {candidate, matched, score, exactProcedure: matched === terms.length && candidate.kind === 'procedure'};
}

function loadConfiguredLogs(root, cfg, {includeAll, now}) {
  const out = [];
  for (const logCfg of cfg.logs || []) {
    if (!logCfg || !logCfg.path) continue;
    if (logCfg.archiveOnly && !includeAll) continue;
    const abs = join(root, logCfg.path);
    if (!existsSync(abs)) continue;
    const text = readFileSync(abs, 'utf8');
    const lines = text.split(/\r?\n/);
    const labelBase = logCfg.label || 'LOG';
    const baseTag = logCfg.tag || 'log';

    if (logCfg.format === 'numbered') {
      let cur = null;
      const flush = () => {
        if (!cur) return;
        const bold = /\*\*(.+?)\*\*/.exec(cur.text);
        const title = bold ? bold[1] : clip(cur.text, 90);
        out.push({
          kind: 'log',
          label: `${labelBase} #${cur.num}`,
          id: `${baseTag}-${cur.num}`,
          title,
          tags: [baseTag, String(cur.num), `${baseTag} ${cur.num}`],
          body: cur.text,
          date: extractLatestDateFromText(cur.text, now.year, now.dateStr),
          file: `${logCfg.path}#L${cur.line}`,
          summary: clip(title, 95),
        });
        cur = null;
      };
      for (let i = 0; i < lines.length; i++) {
        const line = lines[i];
        const m = /^(\d+)\.\s+(.*)/.exec(line);
        if (m) { flush(); cur = {num: Number(m[1]), line: i + 1, text: m[2]}; continue; }
        if (cur && (/^\s+\S/.test(line) || (line.trim() && !line.startsWith('#')))) { cur.text += ' ' + line.trim(); continue; }
        flush();
      }
      flush();
    } else {
      const rows = [];
      const latest = new Map();
      for (let i = 0; i < lines.length; i++) {
        const line = lines[i];
        if (!line.trim() || line.startsWith('#')) continue;
        const cols = line.split('\t');
        const row = {key: cols[0] || `L${i + 1}`, cols, line: i + 1, raw: line};
        rows.push(row);
        latest.set(row.key, row);
      }
      const chosen = (logCfg.latestOnly && !includeAll) ? [...latest.values()] : rows;
      for (const r of chosen) {
        const col2 = r.cols[2] || '';
        const tail = r.cols.slice(3).join(' ');
        const label = logCfg.stateColumn !== undefined && r.cols[logCfg.stateColumn]
          ? `${labelBase}:${r.cols[logCfg.stateColumn]}`
          : labelBase;
        out.push({
          kind: 'log',
          label,
          id: r.key,
          title: r.key,
          tags: [baseTag, ...(col2 ? [col2] : [])],
          body: r.raw,
          date: extractLatestDateFromText(r.raw, now.year, now.dateStr),
          file: `${logCfg.path}#L${r.line}`,
          summary: tail
            ? `${r.key} (${clip(col2, 24)}): ${clip(tail, 68)}`
            : clip(r.raw.replace(/\t+/g, ' | '), 100),
        });
      }
    }
  }
  return out;
}

function cmdBrief(root, cfg, flags, pos, hooks) {
  const query = pos.join(' ').trim();
  const phrase = searchText(query);
  const terms = searchTerms(phrase);
  if (!terms.length) fail('usage: recollector brief <words...>');
  const includeAll = Boolean(flags.all);
  const full = Boolean(flags.full);
  const limit = flags.limit === undefined ? 24 : Number(flags.limit);
  if (!Number.isInteger(limit) || limit < 1) fail('--limit must be a positive integer');
  const now = nowInZone(cfg);
  const wordsData = loadWords(root, cfg);
  const candidates = [];
  printDecided(root, cfg, query, {limit: full ? 24 : 8, all: includeAll, wordsByCite: wordsData.byCite});

  for (const p of loadProcedures(root, cfg).items) {
    candidates.push({...p, kind: 'procedure', label: 'PROCEDURE', date: p.updated.slice(0, 10)});
  }
  for (const w of loadWork(root, cfg).items) {
    if (!includeAll && !isLiveWork(w, cfg)) continue;
    candidates.push({
      ...w,
      kind: 'work',
      label: `WORK ${w.status}`,
      tags: [...w.tags, w.area, w.holder, w.status],
      body: [w.where, w.next, w.done_when, w.body].join('\n'),
      date: w.updated.slice(0, 10),
    });
  }
  for (const w of wordsData.allEntries) {
    if ((w.supersededBy || w.source === 'relay') && !includeAll) continue;
    candidates.push({...w, id: w.cite, kind: 'words', title: w.note, label: w.source === 'relay' ? 'RELAY' : 'WORDS', body: [w.context, w.quote].join('\n')});
  }
  candidates.push(...loadConfiguredLogs(root, cfg, {includeAll, now}));
  candidates.push(...(hooks?.extraBrief?.(root, cfg, {includeAll, now}) || []));

  const matches = [];
  for (const candidate of candidates) {
    const match = matchRecord(candidate, terms, phrase);
    if (!match.matched) continue;
    candidate.date ||= extractLatestDateFromText(candidate.body, now.year, now.dateStr);
    matches.push(match);
  }
  const exactCount = matches.filter(match => match.matched === terms.length).length;
  const multiCount = !exactCount && terms.length >= 2 ? matches.filter(match => match.matched >= 2).length : 0;
  const ranked = exactCount
    ? matches.filter(match => match.matched === terms.length)
    : multiCount
      ? matches.filter(match => match.matched >= 2)
      : matches;
  ranked.sort((a, b) =>
    Number(b.exactProcedure) - Number(a.exactProcedure) ||
    b.matched - a.matched ||
    b.score - a.score ||
    (b.candidate.date || '').localeCompare(a.candidate.date || '') ||
    (b.candidate.updated || b.candidate.time || '').localeCompare(a.candidate.updated || a.candidate.time || '') ||
    a.candidate.id.localeCompare(b.candidate.id));
  const shown = ranked.slice(0, limit).map(match => match.candidate);
  const scope = includeAll ? 'all' : 'live';
  const note = !exactCount && ranked.length ? ' (partial)' : '';
  console.log(`brief "${query}" (${ranked.length} ${scope} matches${note}; showing ${shown.length})`);

  const firstProcedure = shown.find(candidate => candidate.kind === 'procedure');
  for (const candidate of shown) {
    const {kind, label, id, date, title, when, file, body, quote, holder, next} = candidate;
    const heading = `[${label}] ${id}${date ? ` (${date})` : ''}`;
    let summary = candidate.summary || title;
    if (kind === 'words') summary = `"${clip(quote.replace(/\s+/g, ' '), title ? 80 : 110)}"${title ? ` (note: ${clip(title, 50)})` : ''}`;
    if (kind === 'procedure' && when) summary += ` — when: ${clip(when, 65)}`;
    if (kind === 'work') summary += `${holder ? ` [${holder}]` : ''}${next ? ` — next: ${clip(next, 55)}` : ''}`;

    if (full) {
      console.log(`\n${heading} — ${file}`);
      if (when) console.log(`  when: ${when}`);
      console.log(`  ${summary}`);
    } else {
      console.log(clip(`${heading}: ${summary}`, 142));
    }
    if (kind === 'procedure' && oneTool(candidate)) console.log('  ' + oneTool(candidate));
    // A product page converted to a spec prints the spec, generated from the records (Recollector 1.2).
    if (kind === 'procedure' && candidate.spec && (full || candidate === firstProcedure)) {
      const {rules, tagged} = specLines(root, cfg, candidate.spec, {wordsData});
      console.log('  ' + [...rules, ...tagged].join('\n').split('\n').slice(0, full ? undefined : 24).join('\n  '));
      console.log(`  (all of it: recollector spec ${candidate.spec})`);
    } else if ((full || candidate === firstProcedure) && body.trim() && body.trim() !== summary) {
      console.log('  ' + body.trim().split('\n').join('\n  '));
    }
    if (kind === 'procedure') for (const line of behindLines(body, wordsData)) console.log(line);
  }
}

// ── Command: now ─────────────────────────────────────────────────────────────

function primaryHolder(holder, cfg = null) {
  const first = String(holder || '').trim().split(/[;,(]/)[0].trim();
  if (!first) return 'unassigned';
  const people = cfg?.holders?.people || [];
  for (const person of people) {
    const low = person.toLowerCase();
    if (first.toLowerCase() === low || first.toLowerCase().startsWith(low + ' ')) return person;
  }
  const beforeConj = first.split(/\s+(?:then|and)\b/i)[0].trim() || first;
  const codeMatch = /^([A-Z]{2,6}\d+[A-Za-z0-9-]*)\s+/.exec(beforeConj);
  if (codeMatch) return codeMatch[1];
  return clip(beforeConj, 24) || 'unassigned';
}

function holderCadenceMs(holderName, cfg) {
  const hCfg = effectiveHolders(cfg);
  for (const p of hCfg.patterns) {
    if (matchGlob(p.match, holderName) || matchGlob(p.match, slugify(holderName, 48))) return p.cadenceMs;
  }
  if (hCfg.people.some(person => person.toLowerCase() === holderName.toLowerCase())) {
    return hCfg.peopleCadenceMs;
  }
  return hCfg.agentCadenceMs;
}

function shellArg(text) {
  return /\s/.test(text) ? `"${text.replace(/"/g, '\\"')}"` : text;
}

function compileBranchMatchers(patterns, knownSlugs = []) {
  const esc = s => s.replace(/[.+^$${}()|[\]\\]/g, '\\$&');
  const slugAlt = knownSlugs.length ? knownSlugs.map(esc).join('|') : '';
  const matchers = [];
  for (const pat of patterns) {
    if (!pat.includes('{id}')) continue;
    const rawParts = pat.split('{id}');
    const literalPrefix = rawParts[0].split(/[*?]/)[0].toLowerCase();
    const parts = rawParts.map(part => esc(part).replace(/\*/g, '.*').replace(/\?/g, '.'));
    const knownRe = slugAlt ? new RegExp('^' + parts[0] + '(' + slugAlt + ')' + parts.slice(1).join('') + '$', 'i') : null;
    const tokenRe = rawParts[1]?.startsWith('/') || !rawParts[1] ? '([^/]+)' : '([A-Za-z0-9_]+)';
    const fallbackRe = new RegExp('^' + parts[0] + tokenRe + parts.slice(1).join('') + '$', 'i');
    matchers.push({literalPrefix, knownRe, fallbackRe});
  }
  return matchers;
}

function extractBranchHolderId(branch, patternsOrMatchers, knownSlugs = []) {
  const clean = String(branch || '').replace(/^refs\/(?:remotes\/[^/]+\/|heads\/)/, '').replace(/^origin\//, '');
  if (!clean) return '';
  const low = clean.toLowerCase();
  const matchers = patternsOrMatchers.length && typeof patternsOrMatchers[0] === 'object'
    ? patternsOrMatchers
    : compileBranchMatchers(patternsOrMatchers, knownSlugs);
  for (const {literalPrefix, knownRe, fallbackRe} of matchers) {
    if (literalPrefix && !low.startsWith(literalPrefix)) continue;
    if (knownRe) {
      const km = knownRe.exec(clean);
      if (km) return km[1].toLowerCase();
    }
    const m = fallbackRe.exec(clean);
    if (m) return m[1].toLowerCase();
  }
  return '';
}

function loadGitState(root) {
  const refs = new Map();
  let isRepo = false;
  if (existsSync(join(root, '.git'))) {
    try {
      const out = execFileSync('git', ['-C', root, 'for-each-ref', '--format=%(refname)\t%(objectname)\t%(committerdate:unix)', 'refs/heads', 'refs/remotes'], {
        encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 32 * 1024 * 1024,
      });
      isRepo = true;
      for (const line of out.split('\n')) {
        if (!line.trim()) continue;
        const [refName, sha, unixStr] = line.split('\t');
        if (!refName || refName.endsWith('/HEAD')) continue;
        const sec = Number(unixStr);
        refs.set(refName, {sha: sha || '', epochMs: Number.isFinite(sec) && sec > 0 ? sec * 1000 : 0});
      }
    } catch {}
  }
  return {isRepo, refs, mailCache: null};
}

function hasConfiguredRemote(root, remote = 'origin') {
  const gitDot = join(root, '.git');
  if (!existsSync(gitDot)) return false;
  try {
    const cfgFile = statSync(gitDot).isDirectory() ? join(gitDot, 'config') : null;
    if (cfgFile && existsSync(cfgFile)) {
      return readFileSync(cfgFile, 'utf8').includes(`[remote "${remote}"]`);
    }
  } catch {}
  return true;
}

function listMailSignalPaths(root, cfg, gitState = null) {
  if (gitState?.mailCache) return gitState.mailCache;
  const folder = posix(cfg.mail?.folder || 'mail').replace(/^\/+|\/+$/g, '');
  const remote = cfg.mail?.remote || 'origin';
  const branch = cfg.mail?.branch || 'mail';
  const paths = new Set();
  const walkDisk = (absDir, relDir) => {
    if (!existsSync(absDir)) return;
    for (const d of readdirSync(absDir, {withFileTypes: true})) {
      const full = join(absDir, d.name);
      const rel = `${relDir}/${d.name}`;
      if (d.isDirectory()) walkDisk(full, rel);
      else if (d.isFile()) paths.add(rel);
    }
  };
  walkDisk(join(root, folder), folder);
  const state = gitState || loadGitState(root);
  const candidates = [`refs/remotes/${remote}/${branch}`, `refs/heads/${branch}`, 'refs/remotes/origin/mail', 'refs/heads/mail']
    .filter(ref => state.refs.has(ref));
  for (const candidate of candidates) {
    try {
      const out = execFileSync('git', ['-c', 'core.quotepath=false', '-C', root, 'ls-tree', '-r', '--name-only', candidate, '--', `${folder}/`], {
        encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 16 * 1024 * 1024,
      });
      for (const line of out.split('\n')) if (line.trim()) paths.add(line.trim());
      if (paths.size) break;
    } catch {}
  }
  const result = {folder, paths: [...paths]};
  if (gitState) gitState.mailCache = result;
  return result;
}

function parseMailSignal(filePath, folder, knownSlugs = []) {
  if (!filePath.startsWith(`${folder}/`)) return null;
  const base = filePath.split('/').pop() || '';
  if (!base || base === 'CLEANUPS.md' || base === 'ALERT.md') return null;
  const m = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})?Z-(.+?)(?:\.md)?$/i.exec(base);
  if (!m) return null;
  const epochMs = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4]), Number(m[5]), Number(m[6] || 0));
  const rest = m[7].toLowerCase();
  let sender = '';
  for (const slug of knownSlugs) {
    if (rest === slug || rest.startsWith(slug + '-')) { sender = slug; break; }
  }
  if (!sender) sender = rest.split('-')[0];
  return sender ? {sender, epochMs, filePath} : null;
}

function latestItemTimestamp(w, now, cfg) {
  if (w._latestTs !== undefined && w._latestTsZone === cfg.timezone) return w._latestTs;
  const direct = parseTimestamp(w.updated, now.offsetMs, cfg.timezone);
  if (direct) { w._latestTsZone = cfg.timezone; return (w._latestTs = {epochMs: direct.epochMs, stamp: w.updated}); }
  const log = w.body?.split(/^## Log\b/m)[1] || '';
  let best = null;
  for (const m of log.matchAll(/^- (\d{4}-\d{2}-\d{2}[^\n:]*?): /gm)) {
    const ts = parseTimestamp(m[1], now.offsetMs, cfg.timezone);
    if (ts && (!best || ts.epochMs > best.epochMs)) best = {epochMs: ts.epochMs, stamp: m[1]};
  }
  w._latestTsZone = cfg.timezone;
  return (w._latestTs = best);
}

export function collectHolders(root, cfg, now, workItems, gitState = null) {
  const state = gitState || loadGitState(root);
  const hCfg = effectiveHolders(cfg);
  const bySlug = new Map();
  const ensure = (display) => {
    const clean = String(display || '').trim();
    if (!clean || clean === 'unassigned') return null;
    const key = slugify(clean, 48);
    let entry = bySlug.get(key);
    if (!entry) {
      entry = {key, name: clean, openItems: [], activeCount: 0, lastSeen: null, cadenceMs: holderCadenceMs(clean, cfg)};
      bySlug.set(key, entry);
    } else if (entry.name === entry.name.toLowerCase() && clean !== clean.toLowerCase()) {
      entry.name = clean;
      entry.cadenceMs = holderCadenceMs(clean, cfg);
    }
    return entry;
  };
  const recordSignal = (entry, epochMs, stamp, source) => {
    if (!entry || !Number.isFinite(epochMs)) return;
    if (!entry.lastSeen || epochMs > entry.lastSeen.epochMs) {
      entry.lastSeen = {epochMs, stamp, source};
    }
  };

  for (const w of workItems) {
    const hName = primaryHolder(w.holder, cfg);
    const entry = ensure(hName);
    if (!entry) continue;
    const ts = latestItemTimestamp(w, now, cfg);
    if (ts) recordSignal(entry, ts.epochMs, ts.stamp, `item:${w.id}`);
    if (isLiveWork(w, cfg) && !['parked', 'idea'].includes(w.status)) {
      entry.openItems.push(w);
      if (!['queued', 'waiting on the owner'].includes(w.status)) entry.activeCount++;
    }
  }

  const knownSlugs = [...bySlug.keys()].sort((a, b) => b.length - a.length);

  const {folder, paths} = listMailSignalPaths(root, cfg, state);
  for (const p of paths) {
    const sig = parseMailSignal(p, folder, knownSlugs);
    if (!sig) continue;
    const entry = bySlug.get(sig.sender) || ensure(sig.sender);
    if (!entry.lastSeen || sig.epochMs > entry.lastSeen.epochMs) {
      recordSignal(entry, sig.epochMs, nowInZone(cfg, new Date(sig.epochMs)).stamp, 'mail');
    }
  }

  if (hCfg.branches.length && state.refs.size) {
    const branchMatchers = compileBranchMatchers(hCfg.branches, knownSlugs);
    for (const [refName, {epochMs}] of state.refs) {
      if (!epochMs) continue;
      const shortBranch = refName.replace(/^refs\/(?:remotes\/[^/]+\/|heads\/)/, '');
      const id = extractBranchHolderId(shortBranch, branchMatchers, knownSlugs);
      if (!id) continue;
      const entry = bySlug.get(id) || ensure(id);
      if (!entry.lastSeen || epochMs > entry.lastSeen.epochMs) {
        recordSignal(entry, epochMs, nowInZone(cfg, new Date(epochMs)).stamp, `branch:${shortBranch}`);
      }
    }
  }

  for (const entry of bySlug.values()) {
    entry.ageMs = entry.lastSeen ? Math.max(0, now.epochMs - entry.lastSeen.epochMs) : Infinity;
    entry.silent = entry.activeCount > 0 && entry.ageMs >= entry.cadenceMs;
  }
  return bySlug;
}

// Loose ends: the work that gets left behind. Running work nobody touched for `looseAfterHours`, a branch named on an
// item that no main branch contains, and the owner's words of the last day that no record cites. Each is a line to act
// on the same turn: move the work, merge the branch, or record what the words decide. Nothing refuses.
export function extractCitedWordIds(text) {
  const out = new Set();
  if (!text) return out;
  for (const m of String(text).matchAll(/(\d{4}-\d{2}-\d{2}#w-[0-9a-z-]+)/gi)) {
    out.add(m[1]);
  }
  for (const m of String(text).matchAll(/(?<![#0-9a-z-])w-(20\d{2})(\d{2})(\d{2})-([0-9a-z-]+)/gi)) {
    out.add(`${m[1]}-${m[2]}-${m[3]}#w-${m[1]}${m[2]}${m[3]}-${m[4]}`);
  }
  return out;
}

export function inspectFindingsSection(body, workById) {
  if (!body) return null;
  const lines = String(body).replace(/\r\n/g, '\n').split('\n');
  const headIdx = lines.findIndex(l => /^(?:#{1,6}\s+Findings\b.*|(?:\*\*|__)?Findings(?:\*\*|__)?\s*:)$/i.test(l.trim()));
  if (headIdx < 0) return null;
  const items = [];
  for (let i = headIdx + 1; i < lines.length; i++) {
    const line = lines[i];
    if (/^#{1,6}\s+\S/.test(line)) break;
    const m = /^\s*[-*]\s*\[([ xX])\]\s+(.*)$/.exec(line);
    if (!m) continue;
    const checked = m[1].toLowerCase() === 'x';
    const text = m[2].trim();
    const hasBuilt = /\bbuilt(?::|\s+in|\s+on|\s+at)?\s+\S+/i.test(text);
    const hasDeclined = /\bdeclined\s*:\s*\S+/i.test(text);
    let hasItem = false;
    if (workById) {
      for (const tok of text.matchAll(/[a-z0-9][a-z0-9-]*/gi)) {
        if (workById.has(tok[0].toLowerCase()) || workById.has(tok[0])) { hasItem = true; break; }
      }
    }
    const valid = checked && (hasBuilt || hasDeclined || hasItem);
    items.push({checked, valid, invalidTick: checked && !valid, text});
  }
  const openCount = items.length === 0 ? 1 : items.filter(f => !f.valid).length;
  return {total: items.length, openCount, items};
}

function configuredMailboxes(cfg) {
  const boxes = new Set();
  const rawInbox = cfg.mail?.inbox ?? cfg.mail?.box;
  if (Array.isArray(rawInbox)) for (const b of rawInbox) { if (b) boxes.add(String(b).trim()); }
  else if (rawInbox) boxes.add(String(rawInbox).trim());
  for (const inp of cfg.inputs || []) {
    if (inp && typeof inp === 'object' && (inp.inbox || inp.mail)) {
      boxes.add(String(inp.inbox || inp.mail).trim());
    }
  }
  return [...boxes].filter(Boolean);
}

function isEvidenceBranch(branch, item, cfg) {
  if (item?.evidence || item?.meta?.evidence === 'true') return true;
  const clean = String(branch || '').replace(/^refs\/(?:remotes\/[^/]+\/|heads\/)/, '').replace(/^origin\//, '');
  return (cfg.evidenceBranches || []).some(pat => matchGlob(pat, clean));
}

export function looseEnds(root, cfg, now, items, words, preloaded = null) {
  const state = preloaded?.gitState || loadGitState(root);
  const ends = [];
  if (cfg.holders) {
    const holders = collectHolders(root, cfg, now, items, state);
    const silentList = [...holders.values()].filter(h => h.silent)
      .sort((a, b) => b.ageMs - a.ageMs || b.openItems.length - a.openItems.length || a.name.localeCompare(b.name));
    for (const h of silentList) {
      const ageText = Number.isFinite(h.ageMs) ? formatAge(h.ageMs) : 'never seen';
      ends.push({
        kind: 'silent',
        ageMs: h.ageMs,
        text: `${h.name} silent ${ageText}, holds ${h.openItems.length}: reassign its items with recollector item update <id> --holder <to>`,
      });
    }
  }
  const hours = Number(cfg.looseAfterHours ?? 24);
  const overdueEnds = [];
  const untouchedEnds = [];
  for (const w of items) {
    if (!isLiveWork(w, cfg) || ['parked', 'idea'].includes(w.status)) continue;
    const hName = primaryHolder(w.holder, cfg);
    const dueRaw = String(w.due || w.meta?.due || '').trim();
    if (dueRaw) {
      const dueTs = parseTimestamp(dueRaw, now.offsetMs, cfg.timezone);
      if (dueTs && now.epochMs > dueTs.epochMs) {
        const overdueMs = now.epochMs - dueTs.epochMs;
        overdueEnds.push({
          kind: 'overdue',
          ageMs: overdueMs,
          itemId: w.id,
          text: `overdue ${formatAge(overdueMs)}: ${w.id} [${hName}]: recollector item update ${w.id} --next "<step>" --due +2h`,
        });
      }
      continue;
    }
    if (w.status === 'running' && cfg.holders && hName !== 'unassigned') {
      const at = latestItemTimestamp(w, now, cfg);
      if (at) {
        const dueEpochMs = at.epochMs + holderCadenceMs(hName, cfg);
        if (now.epochMs >= dueEpochMs) {
          const overdueMs = now.epochMs - dueEpochMs;
          overdueEnds.push({
            kind: 'overdue',
            ageMs: overdueMs,
            itemId: w.id,
            text: `overdue ${formatAge(overdueMs)}: ${w.id} [${hName}]: recollector item update ${w.id} --next "<step>" --due +2h`,
          });
        }
      }
      continue;
    }
    if (!['running', 'blocked', 'open'].includes(w.status)) continue;
    const at = parseTimestamp(w.updated, now.offsetMs, cfg.timezone);
    if (!at?.hasTime) continue;
    const idle = Math.floor((now.epochMs - at.epochMs) / 3600000);
    if (idle >= hours) {
      untouchedEnds.push({
        kind: 'untouched',
        ageMs: now.epochMs - at.epochMs,
        idle,
        itemId: w.id,
        text: `untouched ${idle}h: ${w.id} [${hName || 'no holder'}]: recollector item update ${w.id} --next "<step>" --due +2h`,
      });
    }
  }
  overdueEnds.sort((a, b) => b.ageMs - a.ageMs || a.itemId.localeCompare(b.itemId));
  untouchedEnds.sort((a, b) => b.idle - a.idle || a.itemId.localeCompare(b.itemId));
  ends.push(...overdueEnds, ...untouchedEnds);

  const mains = Array.isArray(cfg.mainBranches) ? cfg.mainBranches : [];
  if (mains.length) {
    const tip = name => {
      const clean = name.replace(/^refs\/(?:remotes\/origin\/|heads\/)/, '').replace(/^origin\//, '');
      return state.refs.get(`refs/remotes/origin/${clean}`)?.sha || state.refs.get(`refs/heads/${clean}`)?.sha || null;
    };
    const foundMainShas = mains.map(tip).filter(Boolean);
    const mainTips = [...new Set(foundMainShas)];
    if (foundMainShas.length < mains.length) {
      ends.push({kind: 'unmerged', text: `not checked: main branch missing here: git fetch origin ${mains.join(' ')}`});
    }
    const candidates = [];
    const seen = new Set();
    const missing = [];
    for (const w of items) {
      if (CLOSED_STATUSES.has(w.status) || w.status === 'parked' || w.status === 'idea') continue;
      for (const branch of parseList(w.meta?.branches)) {
        if (isEvidenceBranch(branch, w, cfg)) continue;
        if (seen.has(branch)) continue;
        seen.add(branch);
        if (!mainTips.length) continue;
        const sha = tip(branch);
        if (!sha) { missing.push(branch); continue; }
        candidates.push({branch, sha, w});
      }
    }
    if (candidates.length && mainTips.length) {
      const mergedShas = new Set(mainTips);
      try {
        const mergedOut = execFileSync('git', [
          '-C', root, 'for-each-ref', '--format=%(objectname)',
          ...mainTips.map(m => `--merged=${m}`),
          'refs/heads', 'refs/remotes',
        ], {encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 16 * 1024 * 1024});
        for (const line of mergedOut.split('\n')) if (line.trim()) mergedShas.add(line.trim());
      } catch {}
      for (const {branch, sha, w} of candidates) {
        if (!mergedShas.has(sha)) {
          ends.push({kind: 'unmerged', text: `unmerged: ${branch} (${w.id}, ${w.status}): git merge ${branch}`});
        }
      }
    }
    if (missing.length) {
      ends.push({kind: 'unmerged', text: `not checked: ${missing.length} named branch${missing.length === 1 ? '' : 'es'} not fetched here (e.g. ${missing[0]}): git fetch origin ${missing[0]}`});
    }
  }

  const procedureItems = preloaded?.procedureItems || loadProcedures(root, cfg).items;
  const decisions = preloaded?.decisions || loadDecisions(root, cfg).items;
  const wordsByCite = preloaded?.wordsByCite || null;
  const workById = new Map(items.map(w => [w.id, w]));
  const lastDay = words.length ? words[0].date : '';
  const wordDays = [...new Set(words.flatMap(w => [w.date, w.date.replaceAll('-', '')]))];
  const allRecordTexts = [];
  const cited = new Set();
  const needTextScan = Boolean(lastDay || configuredMailboxes(cfg).length || (cfg.inputs && cfg.inputs.length));
  if (needTextScan) {
    const collectRecord = (record, kind) => {
      const fullText = record.rawText || `${Object.values(record.meta || {}).join('\n')}\n${record.body || ''}`;
      allRecordTexts.push({record, kind, fullText});
      if (wordDays.some(day => fullText.includes(day))) {
        for (const c of extractCitedWordIds(fullText)) cited.add(c);
      }
    };
    for (const w of items) collectRecord(w, 'work');
    for (const p of procedureItems) collectRecord(p, 'procedure');
    for (const d of decisions) collectRecord(d, 'decision');
  }

  const uncited = words
    .map((w, idx) => ({w, idx}))
    // A word the prompt hook recorded was answered as it landed (the hook prints DECIDED and asks for the decision then).
    // Listing it again buried the real loose ends. Words recorded by hand still wait for a note.
    .filter(({w}) => !w.note && !cited.has(w.cite) && w.source !== 'prompt' && w.source !== 'relay')
    .map(({w, idx}) => {
      const ts = parseTimestamp(w.time || w.date, now.offsetMs, cfg.timezone);
      return {
        kind: 'uncited',
        epochMs: ts ? ts.epochMs : now.epochMs,
        seq: -idx,
        cite: w.cite,
        text: `uncited word ${w.time || w.date}: "${clip(w.quote, 76)}": recollector note ${w.cite} "<what it decides>"`,
      };
    })
    .sort((a, b) => a.epochMs - b.epochMs || a.seq - b.seq || a.cite.localeCompare(b.cite));
  ends.push(...uncited);

  const arrivalEnds = [];
  // Mail to configured box(es): stays open until moved to done/ or cited by a record.
  const mailboxes = configuredMailboxes(cfg);
  // mail.since (YYYY-MM-DD): mail stamped before it counts as already handled history.
  // mail.withinHours (24): older mail is history the lead read as it landed, not a loose end.
  const sinceDate = /^\d{4}-\d{2}-\d{2}$/.test(String(cfg.mail?.since || '')) ? Date.parse(cfg.mail.since + 'T00:00:00Z') : null;
  const withinHours = Number(cfg.mail?.withinHours ?? 24);
  const recentMs = Number.isFinite(withinHours) && withinHours > 0 ? now.epochMs - withinHours * 3600000 : null;
  const mailSinceMs = sinceDate === null ? recentMs : recentMs === null ? sinceDate : Math.max(sinceDate, recentMs);
  // mail.looseEnds false: a mail watch reads the inbox as it lands, so its mail is not listed here (a busy inbox takes
  // over a thousand mails a day).
  if (mailboxes.length && cfg.mail?.looseEnds !== false) {
    const {folder, paths} = listMailSignalPaths(root, cfg, state);
    const sortedPaths = paths.slice().sort();
    const hasCandidateMail = mailboxes.some(box => {
      const prefix = `${folder}/${box}/`;
      const donePrefix = `${folder}/${box}/done/`;
      return sortedPaths.some(p => p.startsWith(prefix) && !p.startsWith(donePrefix));
    });
    const citedMailTokens = new Set();
    const fallbackMailRecords = [];
    if (hasCandidateMail) {
      const folderSlash = `${folder}/`;
      const escFolder = folder.replace(/[.+^$${}()|[\]\\]/g, '\\$&');
      const pathRe = new RegExp(escFolder + "/[^\\s)\\x22'\\x60>,;:]+", "g");
      for (const {fullText} of allRecordTexts) {
        if (fullText.includes('Z-') || fullText.includes('z-')) {
          for (const m of fullText.matchAll(/\b20\d{6}T\d{4}(?:\d{2})?Z-[A-Za-z0-9._-]+/gi)) {
            citedMailTokens.add(m[0].replace(/\.md$/i, ''));
          }
        }
        if (fullText.includes(folderSlash)) {
          fallbackMailRecords.push(fullText);
          for (const m of fullText.matchAll(pathRe)) {
            citedMailTokens.add(m[0]);
          }
        }
      }
    }
    for (const box of mailboxes) {
      const prefix = `${folder}/${box}/`;
      const donePrefix = `${folder}/${box}/done/`;
      for (const p of sortedPaths) {
        if (!p.startsWith(prefix) || p.startsWith(donePrefix)) continue;
        const base = p.split('/').pop() || '';
        if (!base || base === 'ALERT.md' || base === 'CLEANUPS.md') continue;
        const stem = base.replace(/\.md$/i, '');
        if (citedMailTokens.has(p) || citedMailTokens.has(stem)) continue;
        if (!/^20\d{6}T\d{4}/i.test(stem) && (fallbackMailRecords.some(t => t.includes(p)) || (stem.length >= 12 && allRecordTexts.some(r => r.fullText.includes(stem))))) continue;
        const sig = parseMailSignal(p, folder);
        if (mailSinceMs !== null && sig && sig.epochMs < mailSinceMs) continue;
        const epochMs = sig ? sig.epochMs : now.epochMs;
        const clearCmd = cfg.mail?.enabled
          ? `recollector mail done ${p}`
          : `recollector item open "<title>" --note "from ${p}"`;
        arrivalEnds.push({
          kind: 'unassessed',
          epochMs,
          mailPath: p,
          text: `unassessed mail: ${p}: ${clearCmd}`,
        });
      }
    }
  }

  // Inputs (returns/reports): stays open until cited, and if citing record has a Findings checklist, until every line is ticked.
  const inputs = Array.isArray(cfg.inputs) ? cfg.inputs.filter(i => typeof i === 'string' || i.dir) : [];
  if (inputs.length) {
    const days = Number(cfg.inputsWithinDays ?? 3);
    const dayNumber = s => Date.UTC(Number(s.slice(0, 4)), Number(s.slice(4, 6)) - 1, Number(s.slice(6, 8))) / 86400000;
    const today = dayNumber(now.compactDate);
    const gitInputNames = new Map();
    if (state.isRepo) {
      const dirs = inputs.map(i => `${String(i.dir || i).replace(/\/+$/, '')}/`);
      try {
        const listed = execFileSync('git', ['-C', root, 'ls-tree', '--name-only', 'HEAD', '--', ...dirs], {encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore']});
        for (const line of listed.split('\n')) {
          const clean = line.trim();
          if (!clean) continue;
          const idx = clean.lastIndexOf('/');
          if (idx > 0) {
            const dKey = clean.slice(0, idx);
            if (!gitInputNames.has(dKey)) gitInputNames.set(dKey, new Set());
            gitInputNames.get(dKey).add(clean.slice(idx + 1));
          }
        }
      } catch {}
    }
    const assessedPath = join(root, cfg.recordsDir, 'assessed.txt');
    const assessed = existsSync(assessedPath) ? new Set(readFileSync(assessedPath, 'utf8').split('\n').map(l => l.trim()).filter(Boolean)) : new Set();
    for (const input of inputs) {
      const dir = String(input.dir || input).replace(/\/+$/, '');
      const label = input.label || 'input';
      const names = new Set([...(gitInputNames.get(dir) || [])].filter(n => !assessed.has(`${dir}/${n}`)));
      if (existsSync(join(root, dir))) for (const d of readdirSync(join(root, dir), {withFileTypes: true})) if (d.isDirectory()) names.add(d.name);
      for (const name of [...names].sort()) {
        if (assessed.has(`${dir}/${name}`)) continue;
        const m = /(20\d{6})(?!.*20\d{6})/.exec(name);
        if (!m || today - dayNumber(m[1]) > days) continue;
        const epochMs = dayNumber(m[1]) * 86400000;
        const citing = allRecordTexts.filter(r => r.kind === 'work' && r.fullText.includes(name));
        if (!citing.length) {
          arrivalEnds.push({
            kind: 'unassessed',
            epochMs,
            returnPath: `${dir}/${name}`,
            text: `unassessed ${label}: ${dir}/${name}: recollector item open "<title>" --note "from ${dir}/${name}"`,
          });
          continue;
        }
        const withFindings = citing.map(c => ({...c, findings: inspectFindingsSection(c.record.body || parseFrontMatter(c.fullText).body, workById)})).filter(c => c.findings !== null);
        if (withFindings.length) {
          const incomplete = withFindings.find(c => c.findings.openCount > 0);
          if (incomplete && !withFindings.some(c => c.findings.openCount === 0 && c.findings.total > 0)) {
            const f = incomplete.findings;
            const detail = f.total === 0 ? 'empty Findings list' : `${f.openCount}/${f.total} finding(s) unticked`;
            const clearCmd = `recollector item update ${incomplete.record.id} --body -`;
            arrivalEnds.push({
              kind: 'unassessed',
              epochMs,
              citingRecord: incomplete.record,
              citingKind: incomplete.kind,
              returnPath: `${dir}/${name}`,
              text: `open ${label}: ${dir}/${name} (${detail} in ${incomplete.record.id}): ${clearCmd}`,
            });
          }
        }
      }
    }
  }
  arrivalEnds.sort((a, b) => a.epochMs - b.epochMs || a.text.localeCompare(b.text));
  ends.push(...arrivalEnds);

  // Unsettled same-topic live decisions: two live decisions on the same topic without --supersedes or --beside.
  for (const {newer, older, topics} of sameTopicConflicts(decisions, wordsByCite, cfg)) {
    const nd = decisionDate(newer), od = decisionDate(older);
    ends.push({
      kind: 'conflict',
      text: `two live decisions on ${topics.join(', ')}: ${newer.id}${nd ? ` (${nd})` : ''} and ${older.id}${od ? ` (${od})` : ''}: recollector decide --name ${newer.id} --supersedes ${older.id} (or --beside ${older.id})`,
    });
  }

  // Parked without the user's word: a parked item whose record cites none of the user's words. Only the user's parks are deliberate.
  const parked = items.filter(w => w.status === 'parked' && !/\d{4}-\d{2}-\d{2}#w-|\bw-\d{8}-\d+/.test(w.rawText || `${w.body || ''}\n${Object.values(w.meta || {}).join('\n')}`));
  if (parked.length) {
    ends.push({
      kind: 'parked',
      text: `parked without the user's word: ${parked.length} item${parked.length === 1 ? '' : 's'} (e.g. ${parked.slice(0, 3).map(w => w.id).join(', ')}): recollector item update ${parked[0].id} --words <cite>`,
    });
  }
  const rank = {conflict: 0, uncited: 1, silent: 2, unassessed: 3, overdue: 4, untouched: 5, unmerged: 6, parked: 7};
  ends.sort((a, b) => (rank[a.kind] ?? 9) - (rank[b.kind] ?? 9));
  return ends;
}


// Uncited words older than the health limit (a day) are history to clear in one sitting, not the page's first lines.
function splitUncited(ends, now) {
  const cut = now.epochMs - HEALTH_LIMITS.uncitedHours * 3600e3, fresh = [], old = [];
  for (const e of ends) if (e.kind === 'uncited') (e.epochMs < cut ? old : fresh).push(e);
  return {fresh, old};
}
const oldUncitedLine = n => `- ${n} uncited word${n === 1 ? '' : 's'} over a day old: recollector now --full lists them`;

async function cmdNow(root, cfg, flags) {
  const now = nowInZone(cfg);
  const full = Boolean(flags.full);
  const days = flags.days === undefined ? 2 : Number(flags.days);
  if (!Number.isInteger(days) || days < 1) fail('--days must be a positive integer');

  const gitState = loadGitState(root);
  if (cfg.mail?.enabled) {
    const mailBranch = cfg.mail.branch || 'mail';
    const mailRemote = cfg.mail.remote || 'origin';
    const hasMailOrRemote = gitState.refs.has(`refs/heads/${mailBranch}`) ||
      gitState.refs.has(`refs/remotes/${mailRemote}/${mailBranch}`) ||
      hasConfiguredRemote(root, mailRemote);
    if (hasMailOrRemote) {
      try {
        const {checkMailAlerts, formatMailAlerts} = await import('./mail.mjs');
        const {alerts} = checkMailAlerts(root, cfg.mail, {fetch: flags.fetch === true});
        for (const line of formatMailAlerts(alerts)) console.log(line);
      } catch { /* The record view is available even when the mail branch is offline. */ }
    }
  }

  const workItems = loadWork(root, cfg).items;
  const procedureItems = loadProcedures(root, cfg).items;
  const allDecisions = loadDecisions(root, cfg).items;
  const wordsData = loadWords(root, cfg);
  const standing = standingWords(root, cfg, allDecisions, wordsData).filter(s => !s.isMission);
  const byStatus = Map.groupBy(workItems.filter(w => isLiveWork(w, cfg)), w => w.status);
  const waiting = byStatus.get('waiting on the owner') || [];
  const blocked = byStatus.get('blocked') || [];
  const running = byStatus.get('running') || [];
  const byHolder = [...Map.groupBy(running, w => primaryHolder(w.holder, cfg))]
    .sort((a, b) => b[1].length - a[1].length || a[0].localeCompare(b[0]));

  const {recentDates, recentWords} = loadRecentWords(root, cfg, days);
  const printList = (title, items, cap, format) => {
    console.log(`${title} (${items.length}):`);
    if (!items.length) console.log('  (none)');
    for (const item of items.slice(0, full ? items.length : cap)) console.log(clip(format(item), 120));
    if (!full && items.length > cap) console.log(`  ... (+${items.length - cap} more, recollector now --full)`);
  };
  const task = w => `${w.title}${w.next ? ` -> ${w.next}` : ''}`;

  if (!full) {
    // About 6 KB: what a frontier agent needs to act, one line each. --full prints everything else.
    console.log(`recollector now — ${now.stamp}`);
    printFundamentals(root, cfg, {rules: true});
    const mission = activeMission(allDecisions, wordsData.byCite, cfg);
    if (mission) console.log(clip(mission.title.replace(/^MISSION:?\s*/i, `MISSION (words ${citedWordsTime(mission, wordsData.byCite, cfg) || 'not cited'}): `), 400));
    {
      // What each product is, in the person's words: one page per product. A page behind the person's newer words is fixed first.
      const products = loadProcedures(root, cfg).items.filter(p => p.id.startsWith('product-'));
      if (products.length) {
        console.log(`PRODUCTS (${products.length}, read the page before any work on it):`);
        for (const p of products) {
          if (p.spec) { console.log(clip(`- ${p.id}: ${p.title.replace(/\s*\(read before.*\)$/, '')} — generated: recollector spec ${p.spec}`, 160)); continue; }
          const b = wordsBehind(p.body, wordsData);
          const n = b.newer.length + b.more + b.retired.length;
          console.log(clip(`- ${p.id}: ${p.title.replace(/\s*\(read before.*\)$/, '')}${n ? ` — BEHIND THE OWNER'S WORDS: ${n} newer or retired quotes, recollector brief ${p.id.replace(/^product-/, '')}` : ''}`, 160));
        }
      }
    }
    const parked = workItems.filter(w => isLiveWork(w, cfg) && w.status === 'parked');
    if (parked.length) {
      console.log(`WAITS (${parked.length}):`);
      for (const w of parked.slice(0, 12)) console.log(`- ${clip(w.title, 90)}`);
      if (parked.length > 12) console.log(`  + ${parked.length - 12} more: recollector now --full`);
    }
    const live = workItems.filter(w => isLiveWork(w, cfg) && !['parked', 'idea'].includes(w.status));
    const hoursSince = w => { const ts = latestItemTimestamp(w, now, cfg); return ts ? (now.epochMs - ts.epochMs) / 3600000 : Infinity; };
    const stamp = now.stamp.slice(0, 16);
    const late = w => Boolean(w.due && w.due.slice(0, 16) < stamp);
    const promises = live.filter(w => w.tags.includes('promise'));
    if (promises.length) {
      console.log(`PROMISED (${promises.length}):`);
      for (const w of promises.slice(0, 8)) console.log(`- ${clip(w.title, 90)}${w.due ? ` due ${w.due.slice(5, 16)}` : ''}${late(w) ? ' OVERDUE' : ''}`);
      if (promises.length > 8) console.log(`  + ${promises.length - 8} more: recollector now --full`);
    }
    for (const l of shippedLines(shippedUnsaved(root, cfg, {fetch: true}))) console.log(l);
    { const over = healthRows(root, cfg).filter(r => r.over); if (over.length) console.log(clip(`HEALTH: ${over.length} over their limit (${over.map(r => r.measure.replace(/ \(.*$/, '')).join(', ')}): recollector health`, 300)); }
    { const owed = lessonOwed(root, cfg); if (owed) console.log(clip(owedLine(owed), 220)); }
    const ends = looseEnds(root, cfg, now, workItems, recentWords, {procedureItems, gitState, decisions: allDecisions, wordsByCite: wordsData.byCite});
    if (ends.length) {
      console.log(`LOOSE ENDS (${ends.length}):`);
      // The owner's words nobody cited come first (the newest three), then the first others. Words over a day old fold
      // into one count, so hundreds of them never bury the rest (6 Dec: 602 loose ends on one lane).
      const {fresh, old} = splitUncited(ends, now);
      const shown = [...fresh.slice(-3), ...ends.filter(e => e.kind !== 'uncited').slice(0, 3)];
      for (const e of shown) console.log(`- ${clip(e.text, 120)}`);
      if (old.length) console.log(oldUncitedLine(old.length));
      if (ends.length > shown.length + old.length) console.log(`  + ${ends.length - shown.length - old.length} more: recollector now --full`);
    }
    const rank = w => (late(w) ? 0 : 1) + (hoursSince(w) > TRIAGE_STALE_HOURS[w.priority || 'P2'] ? 0 : 2);
    const order = [...live].sort((a, b) => String(a.priority || 'P3').localeCompare(String(b.priority || 'P3')) || rank(a) - rank(b) || hoursSince(b) - hoursSince(a));
    console.log(`OPEN (${live.length}):`);
    for (const w of order.slice(0, 20)) {
      const h = hoursSince(w);
      console.log(clip(`${w.priority || '--'}${h > TRIAGE_STALE_HOURS[w.priority || 'P2'] ? ' STALE' : ''}${late(w) ? ' OVERDUE' : ''} ${w.title} [${w.holder || 'nobody'}]`, 110));
    }
    if (live.length > 20) console.log(`  + ${live.length - 20} more: recollector now --full`);
    console.log('More: recollector now --full (decisions, hand-off, words, ideas), recollector brief <topic>.');
    return;
  }

  console.log(`recollector now — ${now.stamp}`);
  printFundamentals(root, cfg, {rules: true});
  // Exactly one pinned MISSION prints, the newest, with the time of its cited words.
  const mission = activeMission(allDecisions, wordsData.byCite, cfg);
  if (mission) {
    const wordTime = citedWordsTime(mission, wordsData.byCite, cfg);
    const parts = [mission.id, wordTime || mission.updated || 'undated'];
    if (mission.words.length) parts.push(mission.words.join(', '));
    console.log(`MISSION (${wordTime ? `words ${wordTime}` : 'no words cited'}):`);
    console.log(`  ${mission.title} [${parts.join(', ')}]`);
  }
  const parkedItems = workItems.filter(w => isLiveWork(w, cfg) && w.status === 'parked');
  if (parkedItems.length) {
    const sortedParked = [...parkedItems].sort((a, b) =>
      (latestItemTimestamp(b, now, cfg)?.epochMs ?? 0) - (latestItemTimestamp(a, now, cfg)?.epochMs ?? 0) ||
      a.id.localeCompare(b.id)
    );
    console.log(`WAITS (${sortedParked.length} parked):`);
    for (const w of sortedParked) {
      const ts = latestItemTimestamp(w, now, cfg);
      const date = ts ? ts.stamp.slice(0, 10) : (w.updated || '').slice(0, 10);
      console.log(`- ${date ? `${date} ` : ''}${w.title} [${w.id}]${w.next ? ` -> ${w.next}` : ''}`);
    }
  }
  {
    const releaseCounts = new Map();
    for (const w of workItems) {
      if (['declined', 'superseded'].includes(w.status)) continue;
      for (const t of w.tags) {
        if (!isReleaseTag(t, allDecisions)) continue;
        const key = t.toLowerCase();
        if (!releaseCounts.has(key)) releaseCounts.set(key, {label: t, total: 0, notDone: 0});
        const rec = releaseCounts.get(key);
        rec.total++;
        if (w.status !== 'done') rec.notDone++;
      }
    }
    for (const {label, total, notDone} of [...releaseCounts.values()].sort((a, b) => b.label.localeCompare(a.label))) {
      console.log(`${label}: ${total} in scope, ${notDone} not done`);
    }
  }
  { const owed = lessonOwed(root, cfg); if (owed) console.log(owedLine(owed)); }
  { const tally = beforeTally(root); if (tally.passed + tally.stopped + tally.waved) console.log(`BEFORE (24h): ${tally.passed} passed, ${tally.stopped} stopped, ${tally.waved} waved through with --ok${tally.by.size ? `. Stops by procedure: ${[...tally.by].sort((a, b) => b[1] - a[1]).map(([id, n]) => `${id} ${n}`).join(', ')}` : ''}${tally.wavedBy.size ? `. Waved with --ok: ${[...tally.wavedBy].sort((a, b) => b[1] - a[1]).map(([id, n]) => `${id} ${n}`).join(', ')}` : ''}`); }
  // The state, computed from the sources each time (config `state`: a command, run from the records root), so it cannot go
  // stale the way hand-written facts do.
  if (cfg.state && !flags.nostate) {
    const r = spawnSync('bash', ['-c', cfg.state], {cwd: root, encoding: 'utf8', timeout: 120000});
    const text = (r.stdout || '').trimEnd();
    console.log(text || `STATE: \`${cfg.state}\` printed nothing (${r.error?.message || 'exit ' + r.status}); read the sources yourself`);
  }
  // The triage queue: every live item has a priority, a holder and a last-touched
  // time. Untriaged and stale items lead. A promise to the person (tag `promise`) closes only when they have it.
  {
    const live = workItems.filter(w => isLiveWork(w, cfg) && !['parked', 'idea'].includes(w.status));
    const hoursSince = w => { const ts = latestItemTimestamp(w, now, cfg); return ts ? (now.epochMs - ts.epochMs) / 3600000 : Infinity; };
    const stamp = now.stamp.slice(0, 16);
    const line = w => {
      const h = hoursSince(w), stale = h > TRIAGE_STALE_HOURS[w.priority || 'P2'];
      const age = h === Infinity ? 'never touched' : h < 1 ? `${Math.round(h * 60)}m` : `${Math.round(h)}h`;
      const late = w.due && w.due.slice(0, 16) < stamp;
      return clip(`  ${w.priority || '--'} ${stale ? 'STALE ' : ''}${late ? 'OVERDUE ' : ''}${w.tags.includes('promise') ? 'PROMISED ' : ''}${age} | ${w.title} [${w.holder || 'nobody'}]${w.due ? ` due ${w.due.slice(5, 16)}` : ''}${w.next ? ` -> ${w.next}` : ''}`, 220);
    };
    const untriaged = live.filter(w => !w.priority);
    const rank = w => (w.due && w.due.slice(0, 16) < stamp ? 0 : 1) + (hoursSince(w) > TRIAGE_STALE_HOURS[w.priority] ? 0 : 2);
    const p0 = live.filter(w => w.priority === 'P0').sort((a, b) => rank(a) - rank(b) || hoursSince(b) - hoursSince(a));
    const p1 = live.filter(w => w.priority === 'P1').sort((a, b) => rank(a) - rank(b) || hoursSince(b) - hoursSince(a));
    const p2 = live.filter(w => w.priority === 'P2');
    const p2stale = p2.filter(w => hoursSince(w) > TRIAGE_STALE_HOURS.P2);
    console.log(`QUEUE (P0 the person's goal and promises, stale after ${TRIAGE_STALE_HOURS.P0}h; P1 needed for them or the next release, after ${TRIAGE_STALE_HOURS.P1}h; P2 the rest, after ${TRIAGE_STALE_HOURS.P2}h. Touch, finish or re-triage every STALE line this turn):`);
    if (untriaged.length) {
      console.log(`  UNTRIAGED ${untriaged.length}: give each a priority, holder and due this turn (recollector item update <id> --priority P0|P1|P2):`);
      for (const w of untriaged.slice(0, full ? untriaged.length : 8)) console.log(line(w));
      if (!full && untriaged.length > 8) console.log(`  ... (+${untriaged.length - 8} more, recollector now --full)`);
    }
    for (const w of p0) console.log(line(w));
    for (const w of p1) console.log(line(w));
    console.log(`  P2: ${p2.length} items, ${p2stale.length} stale (recollector tidy moves those to the backlog)`);
  }
  // The handoff next: after a compaction this one command gives the state and the live list (config `handoff`).
  const handoffPath = join(root, cfg.handoff);
  if (existsSync(handoffPath)) {
    const lines = readFileSync(handoffPath, 'utf8').trimEnd().split('\n');
    console.log(`HANDOFF (${cfg.handoff}, read whole):`);
    for (const line of lines.slice(0, 150)) console.log(`  ${line}`);
    if (lines.length > 150) console.log(`  ... (${lines.length - 150} more lines in ${cfg.handoff})`);
  }
  const nonCharter = allDecisions.filter(d => d.id !== 'charter');
  const liveDecisions = nonCharter.filter(d => d.status === 'live');
  const charter = allDecisions.find(d => d.status === 'live' && d.id === 'charter');
  if (charter) {
    console.log(`WHAT WE ARE BUILDING (${charter.file}, read whole):`);
    for (const line of charter.body.trim().split('\n').slice(0, 40)) console.log(`  ${line}`);
  }
  if (standing.length) printList('STANDING (the person settled these: state them as facts, never doubt or re-ask them)', standing, 25, s => `- ${s.date ? `${s.date} ` : ''}${s.title} (${s.cite})`);

  // Decisions: made or retired since the caller's last `now` (default 24h), plus live decisions sharing a tag with
  // items the caller holds. Everything else is a count reached by `brief`. Newest first, dated.
  const caller = optionText(flags.holder) || optionText(flags.as) || String(process.env.RECOLLECTOR_HOLDER || cfg.raw.holder || '').trim();
  const callerKey = caller ? slugify(caller, 48) : 'default';
  const callerLow = caller.toLowerCase();
  const lastNowMs = readLastNowMs(root, callerKey);
  const sinceMs = lastNowMs ?? (now.epochMs - 24 * 3600000);
  const heldItems = workItems.filter(w => {
    if (!isLiveWork(w, cfg) || ['parked', 'idea'].includes(w.status)) return false;
    const rawH = String(w.holder || '').trim();
    if (!caller) return Boolean(rawH);
    const pH = primaryHolder(rawH, cfg);
    return rawH.toLowerCase() === callerLow || pH.toLowerCase() === callerLow || slugify(pH, 48) === callerKey;
  });
  const heldTags = new Set(heldItems.flatMap(w => w.tags.map(t => t.toLowerCase())).filter(Boolean));
  const isChangedSince = d => {
    if (isMissionDecision(d)) return false;
    const uMs = decisionUpdatedMs(d, cfg);
    if (uMs !== null) {
      const uMin = Math.floor(uMs / 60000), sMin = Math.floor(sinceMs / 60000);
      if (uMin !== sMin) return uMin > sMin;
      return lastNowMs !== null ? Number(d.mtimeNs / 1000000n) > lastNowMs : uMs >= sinceMs;
    }
    const cMs = decisionCitedMs(d, wordsData.byCite, cfg);
    if (cMs !== null) return cMs >= sinceMs;
    return lastNowMs !== null && Number(d.mtimeNs / 1000000n) > lastNowMs;
  };
  const otherLive = liveDecisions.filter(d => !isMissionDecision(d));
  const changedDecs = nonCharter.filter(isChangedSince);
  const changedIds = new Set(changedDecs.map(d => d.id));
  const heldDecs = otherLive.filter(d => !changedIds.has(d.id) && [...d.topics, ...parseList(d.meta?.tags)].some(t => heldTags.has(t.toLowerCase())));
  const heldIds = new Set(heldDecs.map(d => d.id));
  const shownDecs = [...changedDecs, ...heldDecs].sort((a, b) => compareDecisionsNewestFirst(a, b, wordsData.byCite, cfg));
  const shownIds = new Set(shownDecs.map(d => d.id));
  const moreDecs = otherLive.filter(d => !shownIds.has(d.id)).length;
  if (liveDecisions.length || shownDecs.length) {
    const areas = [...Map.groupBy(liveDecisions, d => d.area || 'general')].map(([area, list]) => `${area} ${list.length}`).join(', ');
    console.log(`DECIDED (${liveDecisions.length} live${areas ? `: ${areas}` : ''}):`);
    for (const d of shownDecs) {
      const tags = [];
      if (d.status !== 'live') tags.push(d.supersededBy ? `retired by ${d.supersededBy}` : d.status);
      else if (changedIds.has(d.id)) tags.push('new');
      if (heldIds.has(d.id)) tags.push('held');
      if (!hasPersonCite(d, wordsData.byCite)) tags.push("lead's call");
      const date = decisionDate(d);
      console.log(`- ${date ? `${date} ` : ''}${d.title} [${d.id}${tags.length ? `, ${tags.join(', ')}` : ''}]`);
    }
    if (moreDecs > 0) console.log(`  + ${moreDecs} more: recollector brief <topic>`);
    else if (!shownDecs.length) console.log('  (none changed; recollector brief <topic>)');
  }

  if (full) {
    printList('WAITING ON THE OWNER', waiting, waiting.length, w => `- ${w.id}: ${task(w)}`);
    printList('BLOCKED', blocked, blocked.length, w => `- ${w.id} [${primaryHolder(w.holder, cfg)}]: ${task(w)}`);
  } else {
    console.log(`WAITING ON THE OWNER (${waiting.length}): ${waiting.length ? 'recollector now --full' : 'none'}`);
    console.log(`BLOCKED (${blocked.length}): ${blocked.length ? 'recollector now --full' : 'none'}`);
  }

  const ends = looseEnds(root, cfg, now, workItems, recentWords, {procedureItems, gitState, decisions: allDecisions, wordsByCite: wordsData.byCite});
  if (ends.length) {
    console.log(`LOOSE ENDS (${ends.length}):`);
    if (full) {
      for (const e of ends) console.log(`- ${e.text}`);
    } else {
      const {fresh: allUncited, old: oldUncited} = splitUncited(ends, now);
      const uncitedEnds = allUncited.slice(-6);
      const restEnds = ends.filter(e => e.kind !== 'uncited');
      const budget = Math.max(0, 12 - uncitedEnds.length);
      const shown = [...uncitedEnds, ...restEnds.slice(0, budget)];
      const hidden = [...allUncited.slice(0, -6), ...restEnds.slice(budget)];
      for (const e of shown) console.log(`- ${e.text}`);
      if (oldUncited.length) console.log(oldUncitedLine(oldUncited.length));
      if (hidden.length) {
        const labelOf = k => k === 'unassessed' ? 'arrivals' : k === 'untouched' ? 'overdue' : k;
        const counts = new Map();
        for (const e of hidden) {
          const lbl = labelOf(e.kind);
          counts.set(lbl, (counts.get(lbl) || 0) + 1);
        }
        const breakdown = [...counts].map(([k, n]) => `${n} ${k}`).join(', ');
        console.log(`  + ${hidden.length} more (${breakdown}): recollector now --full`);
      }
    }
  }

  if (full) {
    console.log(`RUNNING BY HOLDER (${running.length} across ${byHolder.length} holders):`);
    if (!byHolder.length) console.log('  (none)');
    for (const [holder, tasks] of byHolder) printList(holder, tasks, tasks.length, w => `- ${w.id}: ${task(w)}`);
  } else if (!running.length) {
    console.log('RUNNING BY HOLDER (0): none');
  } else if (running.length === 1) {
    console.log(`RUNNING BY HOLDER (1): ${byHolder[0][0]} (1): ${clip(running[0].title, 54)} — recollector now --full`);
  } else {
    console.log(`RUNNING BY HOLDER (${running.length} across ${byHolder.length} holders): recollector now --full`);
  }

  const ideas = byStatus.get('idea') || [];
  for (const status of ['waiting on the owner', 'blocked', 'running', 'idea', 'parked']) byStatus.delete(status);
  if (ideas.length) {
    let oldestAgeMs = 0;
    for (const w of ideas) {
      const ts = latestItemTimestamp(w, now, cfg);
      if (ts) oldestAgeMs = Math.max(oldestAgeMs, Math.max(0, now.epochMs - ts.epochMs));
    }
    const oldestLabel = formatAge(oldestAgeMs);
    if (full) {
      printList(`IDEAS (oldest ${oldestLabel})`, ideas, ideas.length, w => {
        const ts = latestItemTimestamp(w, now, cfg);
        const age = ts ? formatAge(Math.max(0, now.epochMs - ts.epochMs)) : 'undated';
        return `- ${w.id} (${age}): ${task(w)}`;
      });
    } else {
      console.log(`IDEAS (${ideas.length}, oldest ${oldestLabel}): recollector now --full`);
    }
  }

  if (full) {
    for (const [status, tasks] of byStatus) printList(status, tasks, tasks.length, w => `- ${w.id}: ${task(w)}`);
  } else if (byStatus.size) {
    const otherTotal = [...byStatus.values()].reduce((sum, list) => sum + list.length, 0);
    if (otherTotal === 1) {
      const [[st, list]] = [...byStatus];
      console.log(`OTHER WORK (1): ${st} (1): ${clip(list[0].title, 54)} — recollector now --full`);
    } else {
      const summary = [...byStatus].map(([st, list]) => `${st} (${list.length})`).join(', ');
      console.log(clip(`OTHER WORK (${otherTotal}): ${summary} — recollector now --full`, 120));
    }
  }

  if (full) {
    printList(`OWNER WORDS (${recentDates.join(', ') || 'none'})`, recentWords, recentWords.length, w =>
      `- ${w.time || w.date}${w.tags.length ? ` [${w.tags.slice(0, 3).join(', ')}]` : ''}: "${w.quote}"`);
  } else if (!recentWords.length) {
    console.log('OWNER WORDS (0): none');
  } else {
    // Whole, not counted: after a compaction the lead has none of them, and every mistake was in a message they had
    // already sent (12:24: "we made those last night. We worked together on those").
    const nowZ = nowInZone(cfg);
    const fresh = recentWords.filter(w => { const ts = parseTimestamp(w.time || w.date, nowZ.offsetMs, cfg.timezone); return ts && nowZ.epochMs - ts.epochMs <= 6 * 3600000; });
    console.log(`THE PERSON'S WORDS (last 6h, ${fresh.length} of ${recentWords.length} on ${recentDates.join(', ')}; older: recollector now --full):`);
    for (const w of fresh.toReversed()) console.log(`- ${String(w.time || w.date).slice(11, 16)}: ${clip(w.quote, 400)}`);
  }
  writeLastNowMs(root, callerKey, now.epochMs);
}

// ── Command: word ────────────────────────────────────────────────────────────

function cmdWord(root, cfg, flags, pos, quiet = false) {
  rejectInventedTimeFlags(flags);
  let text = pos.join(' ').trim();
  if ((!text || text === '-') && !process.stdin.isTTY) text = readFileSync(0, 'utf8').trim();
  if (!text) fail('usage: recollector word <quote>');
  text = redactSecrets(text, cfg);
  ensureUnionMerge(root, cfg);

  const now = nowInZone(cfg);
  const dir = join(root, cfg.recordsDir, 'words');
  mkdirSync(dir, {recursive: true});
  const file = join(dir, `${now.dateStr}.md`);

  const existing = existsSync(file)
    ? readFileSync(file, 'utf8').replace(/\r\n/g, '\n')
    : `---\ndate: ${now.dateStr}\n---\n\n# Owner words, ${now.dateStr}\n`;

  // The id is the clock time plus two random characters, so two clones never write the same id on one day.
  const clock = getClockParts(new Date(now.epochMs), cfg.timezone);
  let id;
  do id = `w-${now.compactDate}-${clock.hour}${clock.minute}${clock.second}${randomUUID().slice(0, 2)}`;
  while (existing.includes(`\n## ${id}\n`));
  const cite = `${now.dateStr}#${id}`;

  const context = String(flags.context || '').replace(/[\r\n]+/g, ' ').trim();
  const entries = loadWords(root, cfg, now.dateStr).allEntries;
  const duplicate = entries.find(entry => quoteKey(entry.quote, entry.context) === quoteKey(text, context));
  if (duplicate) console.warn(`Warning: quote already recorded at ${duplicate.cite}`);
  noteClock(now, cfg, entries.at(-1)?.time, entries.at(-1)?.cite);

  const tags = formatList(parseList(flags.tags));
  const blockLines = [`\n## ${id}`, `time: ${now.stamp}`];
  if (tags) blockLines.push(`tags: ${tags}`);
  if (context) blockLines.push(`context: ${context}`);
  if (flags.source) blockLines.push(`source: ${String(flags.source).replace(/[\r\n]+/g, ' ').trim()}`);
  if (optionText(flags.lane)) blockLines.push(`lane: ${optionText(flags.lane).replace(/\s+/g, ' ')}`);
  if (optionText(flags.note)) blockLines.push(`note: ${optionText(flags.note).replace(/\s+/g, ' ')}`);
  if (optionText(flags.supersedes)) blockLines.push(`supersedes: ${formatList(parseList(flags.supersedes))}`);
  blockLines.push('');
  for (const line of text.replace(/\r\n/g, '\n').split('\n')) blockLines.push(line ? `> ${line}` : '>');
  blockLines.push('');

  writeFileAtomic(file, existing.replace(/\n*$/, '\n') + blockLines.join('\n'));
  console.log(`recorded ${cite} in ${cfg.recordsDir}/words/${now.dateStr}.md (${now.stamp})`);
  if (!quiet) {
    printKnown(root, cfg, text);
    printSaid(root, cfg, text, {skip: [cite]});
  }
  // A page that quotes older words on this topic is now behind: update it this turn, or retire the old quote.
  const after = loadWords(root, cfg);
  for (const p of loadProcedures(root, cfg).items) {
    const hit = wordsBehind(p.body, after, {limit: 1000}).newer.find(x => x.word.cite === cite);
    if (hit) console.log(`UPDATE ${p.id}: it quotes ${hit.over} on the same topic. Rewrite that line from these newer words, or recollector note ${cite} "<what it decides>" --supersedes ${hit.over}`);
  }
  return cite;
}

// ── Command: note ────────────────────────────────────────────────────────────

// A word is noted in one line: what it decides. --supersedes retires an older word
// without touching it. Header lines sit above the quote, and the quote is never edited.
function cmdNote(root, cfg, flags, pos) {
  rejectInventedTimeFlags(flags);
  const help = 'usage: recollector note <cite> <what it decides> [--supersedes CITE]';
  const cite = pos[0] || '';
  const [day, id] = cite.split('#');
  if (!id || !isValidYmd(day)) fail(help);
  const file = join(root, cfg.recordsDir, 'words', `${day}.md`);
  const lines = existsSync(file) ? readFileSync(file, 'utf8').replace(/\r\n/g, '\n').split('\n') : [];
  const at = lines.indexOf(`## ${id}`);
  if (at < 0) fail(`word not found: ${cite}`);
  let end = at + 1;
  while (end < lines.length && lines[end].trim() && !lines[end].startsWith('>') && !lines[end].startsWith('## ')) end++;
  const set = (key, value) => {
    let i = -1;
    for (let n = at + 1; n < end; n++) if (lines[n].startsWith(`${key}:`)) i = n;
    if (i >= 0 && value) lines[i] = `${key}: ${value}`;
    else if (i >= 0) { lines.splice(i, 1); end--; }
    else if (value) lines.splice(end++, 0, `${key}: ${value}`);
  };
  const note = pos.slice(1).join(' ').replace(/\s+/g, ' ').trim();
  if (!note && flags.supersedes === undefined) fail(help);
  if (note) set('note', note);
  if (flags.supersedes !== undefined) {
    const old = parseList(optionText(flags.supersedes));
    citedWords(root, cfg, old);
    set('supersedes', formatList(old));
  }
  writeFileAtomic(file, lines.join('\n'));
  if (flags['no-lesson']) clearLesson(root);
  console.log(`noted ${cite}`);
  if (note.length > 90) console.warn('Warning: now clips a note over 90 characters. Say it in fewer words.');
}

// The names in what the user just said (a tool, a person, a lane, a product) are looked up across every record before the
// agent acts: for each, the procedure that covers it, the hand-off line that names it and the newest work on it. A name the
// records already know is never acted on from memory or a guess. Names are the quote's words that the records use but
// that are rare among them (a word in most records names nothing).
const COMMON = new Set(('about above after again against also always another anything are because been before being below between both but ' +
  'can cannot could did does doing done down during each else even every few first from further get got had has have having here ' +
  'how into its just know last least let like make many may might more most much must need never next not now off once only other ' +
  'our out over own same should since some still such than that the their them then there these they thing think this those though ' +
  'through too under until upon very want was way well were what when where which while who why will with within without would ' +
  'yes you your yours dude okay please really right sure thanks today tonight good great new old one two three four five use used ' +
  'work works working left run running going doing want wants check checked help helps').split(' '));
export function knownNames(root, cfg, text) {
  const docs = [];
  for (const p of loadProcedures(root, cfg).items) docs.push({kind: 'procedure', id: p.id, label: p.title, raw: `${p.title}\n${p.when}\n${p.body}`, rank: 0, when: parseList(p.when)});
  for (const w of loadWork(root, cfg).items) docs.push({kind: 'work', id: w.id, label: w.title, raw: `${w.title}\n${w.holder}\n${w.where}\n${w.next}\n${w.body}`, rank: 2, updated: w.updated, status: w.status, holder: w.holder});
  const handoffPath = join(root, cfg.handoff);
  const handoff = existsSync(handoffPath) ? readFileSync(handoffPath, 'utf8').split('\n') : [];
  // A name is what the records write as one: a capitalized word in mid-sentence three times or more, a holder, or a
  // procedure's when-word. Ordinary words never qualify, however often they appear.
  const vocab = new Map();
  const add = (w, n = 1) => { w = w.toLowerCase(); if (w.length > 2 && !COMMON.has(w)) vocab.set(w, (vocab.get(w) || 0) + n); };
  for (const t of [...docs.map(d => d.raw), handoff.join('\n')]) for (const m of t.matchAll(/[\p{Ll}\p{N},;:)] +(\p{Lu}[\p{L}\p{N}-]{2,})/gu)) add(m[1]);
  for (const [w, n] of [...vocab]) if (n < 3) vocab.delete(w);
  for (const d of docs) { for (const w of d.when || []) for (const part of String(w).split(/\s+/)) add(part, 3); if (d.holder) add(String(d.holder).split(/[\s(,]/)[0], 3); }
  const words = [...new Set(String(text).toLowerCase().match(/[\p{L}][\p{L}\p{N}-]{2,}/gu) || [])].filter(w => vocab.has(w));
  const has = (t, w) => new RegExp(`(^|[^\\p{L}\\p{N}])${w}([^\\p{L}\\p{N}]|$)`, 'iu').test(t);
  const names = [];
  for (const w of words) {
    const hits = docs.filter(d => has(d.raw, w));
    const lines = handoff.filter(l => has(l, w));
    if (!hits.length && !lines.length) continue;
    const proc = hits.filter(d => d.kind === 'procedure').sort((a, b) => Number(has(b.label + ' ' + (b.when || []).join(' '), w)) - Number(has(a.label + ' ' + (a.when || []).join(' '), w)))[0];
    const work = hits.filter(d => d.kind === 'work').sort((a, b) => String(b.updated || '').localeCompare(String(a.updated || '')))[0];
    names.push({name: w, weight: vocab.get(w), count: hits.length, procedure: proc, work, handoff: lines[0]?.trim()});
  }
  return names.sort((a, b) => b.weight - a.weight).slice(0, 5);
}

function printKnown(root, cfg, text) {
  const names = knownNames(root, cfg, text);
  const acts = procedureMatches(root, cfg, text).slice(0, 2);
  if (!names.length && !acts.length) return;
  console.log('KNOWN (what the records already say about the names in these words; act from this, never from memory):');
  for (const n of names) {
    console.log(`- ${n.name}:`);
    if (n.procedure) console.log(`    procedure ${n.procedure.id}: ${clip(n.procedure.label, 120)}  (recollector brief ${n.name})`);
    if (n.handoff) console.log(`    hand-off: ${clip(n.handoff, 200)}`);
    if (n.work) console.log(`    newest work ${n.work.id} [${n.work.status}]: ${clip(n.work.label, 140)}`);
  }
  for (const {p, hits} of acts) {
    console.log(`- procedure ${p.id} (named by: ${hits.join(', ')}; whole: recollector brief ${p.id}):`);
    const lines = p.body.split('\n').filter(l => l.trim());
    const shown = lines.length <= 14 ? lines : lines.filter((l, i) => i < 3 || hits.some(h => l.toLowerCase().includes(h))).slice(0, 10);
    for (const l of shown) console.log(`    ${clip(l.trim(), 240)}`);
  }
}

// What the user just said names a how-to more often than an agent remembers it does. Every procedure whose `when` words
// appear in the quote is printed under it, so the agent acts on the recorded way (the model, the host, the order), not a
// guess. Short procedures print whole; long ones print the steps that name what matched.
export function procedureMatches(root, cfg, text) {
  const said = ` ${String(text).toLowerCase().replace(/[^\p{L}\p{N}.-]+/gu, ' ')} `;
  const procedures = loadProcedures(root, cfg).items.map(p => ({p, terms: new Set(searchText(`${p.title}\n${p.when}\n${p.body}`).match(/[\p{L}\p{N}]{4,}/gu) || [])}));
  // A task said in other words still names its procedure by a term few procedures hold. Each shared term counts 1
  // over the number of procedures that hold it, and a procedure prints from a score of 1.
  const rare = [...new Set(said.match(/[\p{L}\p{N}]{4,}/gu) || [])].filter(term => !COMMON.has(term))
    .map(term => ({term, holders: procedures.filter(entry => entry.terms.has(term))})).filter(({holders}) => holders.length);
  const found = [];
  for (const entry of procedures) {
    const {p} = entry;
    const when = parseList(p.when).map(w => w.toLowerCase().trim()).filter(w => w.length > 2 && said.includes(` ${w} `));
    const shared = rare.filter(({holders}) => holders.includes(entry));
    const score = shared.reduce((sum, {holders}) => sum + 1 / holders.length, 0);
    if (when.length || score >= 1) found.push({p, hits: when.length ? when : shared.map(({term}) => term), exact: when.length, score});
  }
  return found.sort((a, b) => b.exact - a.exact || b.score - a.score);
}

// One recall for every command that writes or asks. A record's cited words print whole. Then the person's other words and
// that share its rarest terms. Each shared term counts 1 over the number of records that hold it, so common
// words fall away in any language without a word list.
export function saidAbout(root, cfg, text, {cites = [], skip = [], limit = 3} = {}) {
  const {allEntries, byCite} = loadWords(root, cfg);
  const cited = cites.map(cite => byCite.get(cite)).filter(w => w && w.source !== 'relay');
  const hidden = new Set([...cites, ...skip]);
  const docs = [];
  for (const w of allEntries) {
    if (!hidden.has(w.cite) && !w.supersededBy && w.source !== 'relay') docs.push({kind: 'words', id: w.cite, at: w.time || w.date, show: w.quote, note: w.note, text: searchText(`${w.quote}\n${w.context}\n${w.note}`)});
  }
  const scores = new Map();
  for (const match of searchTerms(searchText(text))) {
    const hits = docs.filter(doc => match(doc.text));
    for (const doc of hits) scores.set(doc, (scores.get(doc) || 0) + 1 / hits.length);
  }
  const related = [...scores]
    .filter(([, score]) => score >= 0.25)
    .sort((a, b) => b[1] - a[1] || String(b[0].at).localeCompare(String(a[0].at)))
    .slice(0, limit)
    .map(([doc]) => doc);
  return {cited, related};
}

function printSaid(root, cfg, text, opts) {
  const {cited, related} = saidAbout(root, cfg, text, opts);
  if (!cited.length && !related.length) return false;
  console.log("SAID (the person's own words on this. Act and ask from these, never from memory):");
  for (const w of cited) console.log(`- cited ${w.cite} ${w.time || w.date}: "${clip(w.quote, 220)}"`);
  for (const doc of related) {
    console.log(`- ${doc.id} ${doc.at}: "${clip(doc.show, 220)}"${doc.note ? ` — lead's note, not the person's words: ${doc.note}` : ''}`);
  }
  return true;
}


function quoteKey(quote, context) {
  return JSON.stringify([quote.replace(/\s+/g, ' ').trim().normalize('NFC'), context]);
}

function noteClock(now, cfg, stamp, id) {
  const time = parseTimestamp(stamp, now.offsetMs, cfg.timezone);
  if (time?.hasTime && time.epochMs > now.epochMs + CLOCK_GRACE_MS) {
    console.warn(`Warning: the clock is behind the last timestamp for ${id} (${stamp})`);
  }
}

function optionText(value) {
  return typeof value === 'string' ? value.trim() : '';
}

function optionBody(value) {
  return value === '-' ? readFileSync(0, 'utf8').trim() : optionText(value);
}

function recordSlug(dir, name, title, update = false) {
  const base = slugify(name || title);
  if (name || update) return base;
  let slug = base;
  for (let seq = 2; existsSync(join(dir, `${slug}.md`)); seq++) slug = `${base}-${seq}`;
  return slug;
}

function citedWords(root, cfg, ids) {
  if (!ids.length) return new Map();
  const {byCite} = loadWords(root, cfg);
  for (const id of ids) {
    // A cite is the authority a record rests on, so one that names no recorded words is refused, never kept with a warning
    // (5 Dec 03:2x: a lead typed a cite that did not exist on a decision). Copy cites from the words file.
    if (!byCite.has(id)) fail(`no recorded words have the cite ${id}: copy it from records/words/<day>.md (grep -n "## w-")`);
  }
  return byCite;
}

// ── Command: item ────────────────────────────────────────────────────────────

function findRecord(root, cfg, folder, id, load) {
  const file = join(root, cfg.recordsDir, folder, `${id}.md`);
  if (!/[\\/]/.test(id) && existsSync(file)) {
    const parsed = parseFrontMatter(readFileSync(file, 'utf8'));
    if (parsed.error) fail(`${id}: ${parsed.error}`);
    if (!parsed.meta.id || parsed.meta.id === id) return {...parsed, absPath: file};
  }
  const all = load(root, cfg).byId, exact = all.get(id);
  if (exact || /[\\/]/.test(id) || id.length < 12) return exact;
  // The board and other views print ids cut to fit. What a tool prints is what an agent pastes back, so a unique start of an
  // id finds its record (5 Dec: two closes failed on board ids cut at 40 characters).
  const hits = [...all.keys()].filter(k => k.startsWith(id));
  if (hits.length > 1) fail(`${id} starts ${hits.length} ids: ${hits.slice(0, 4).join(', ')}`);
  return hits.length ? all.get(hits[0]) : undefined;
}

function cmdItem(root, cfg, flags, pos) {
  rejectInventedTimeFlags(flags);
  const now = nowInZone(cfg);
  const sub = pos[0] || (flags.title ? 'open' : '');
  if (!sub) fail('usage: recollector item <open|idea|move|update|done|close|decline|merge> ...');
  const isNewIdea = sub === 'idea' && (Boolean(flags.title) || !findRecord(root, cfg, 'work', pos[1] || '', loadWork));

  if (sub === 'open' || sub === 'add' || sub === 'new' || isNewIdea) {
    const title = optionText(flags.title) || pos.slice(1).join(' ').trim();
    if (!title) fail('--title is required');
    const area = optionText(flags.area) || cfg.areas[0] || 'general';
    const status = isNewIdea ? 'idea' : (normalizeStatus(flags.status, cfg) || 'open');
    const holder = optionText(flags.holder);
    const dir = join(root, cfg.recordsDir, 'work');
    const slug = recordSlug(dir, optionText(flags.name), title);
    const filePath = join(dir, `${slug}.md`);
    if (existsSync(filePath)) fail(`work item already exists: ${slug} (use recollector item move ${slug} ...)`);

    const view = flags.view ? String(flags.view).trim() : defaultWorkViewId(cfg);
    const workView = cfg.views.find(v => v.id === view && v.type === 'work');
    const defaultSection = (workView && Array.isArray(workView.sections) && workView.sections[0]) || area;
    const meta = {
      id: slug,
      title,
      area,
      status,
      priority: workPriority(flags.priority, parseList(flags.tags).includes('promise') ? 'P0' : ''),
      holder,
      where: String(flags.where || '').trim(),
      next: nextWithoutTime(flags.next || ''),
      due: flags.due !== undefined ? (flags.due === true ? fail('--due requires a value') : parseDue(flags.due, now, cfg)) : '',
      done_when: String(flags['done-when'] || flags.done_when || '').trim(),
      updated: now.stamp,
      tags: formatList(parseList(flags.tags)),
      view,
      section: String(flags.section || defaultSection).trim(),
    };
    if (flags.lane !== undefined && flags.lane !== true) meta.lane = laneConfig(cfg, optionText(flags.lane)).id;
    if (flags.order !== undefined && flags.order !== true) meta.order = String(Number(flags.order));
    const wordCites = parseList(flags.words);
    citedWords(root, cfg, wordCites);
    if (wordCites.length) meta.words = formatList(wordCites);
    if (flags.branch !== undefined) meta.branches = formatList(parseList(flags.branch));
    if (flags.evidence !== undefined && flags.evidence !== false && flags.evidence !== 'false') meta.evidence = 'true';

    const note = flags.note ? String(flags.note).trim() : `Opened (${status}, holder: ${holder || 'none'})`;
    const bodyParts = [];
    if (flags.body) bodyParts.push(optionBody(flags.body), '');
    bodyParts.push('## Log', '', `- ${now.stamp}: ${note}`);
    writeFileAtomic(filePath, serializeFrontMatter(meta, bodyParts.join('\n'), WORK_KEY_ORDER));
    console.log(`opened work item ${slug} (${status}, holder: ${holder || 'none'}, ${now.stamp})`);
    printSaid(root, cfg, `${title}\n${optionText(flags.next)}\n${optionText(flags.note)}`, {cites: wordCites});
    return;
  }

  // merge: one deliverable split across items (a job's queue, a sub-step) becomes one item. The source's title, next and log
  // move into the target's log, its words join the target's, and the source leaves the records. Not done and not declined:
  // no LANDED row and no proof, because nothing finished.
  if (sub === 'merge') {
    const from = findRecord(root, cfg, 'work', pos[1] || '', loadWork), into = findRecord(root, cfg, 'work', optionText(flags.into), loadWork);
    if (!from || !into) fail('usage: recollector item merge <id> --into <id>');
    const fid = from.meta.id || basename(from.absPath, '.md'), tid = into.meta.id || basename(into.absPath, '.md');
    if (fid === tid) fail('an item cannot merge into itself');
    const fromLog = (from.body.split(/^## Log\b.*$/m)[1] || '').trim().split('\n').filter(l => l.startsWith('- ')).slice(-3);
    const moved = [`- ${now.stamp}: merged in ${fid}: ${clip(from.meta.title || '', 160)}${from.meta.next ? `. Its next: ${clip(from.meta.next, 300)}` : ''}`, ...fromLog.map(l => `  ${l}`)];
    let body = into.body.trim();
    body = /^## Log\b/m.test(body) ? `${body}\n${moved.join('\n')}` : `${body}\n\n## Log\n\n${moved.join('\n')}`;
    const words = formatList([...parseList(into.meta.words), ...parseList(from.meta.words)]);
    writeFileAtomic(into.absPath, serializeFrontMatter({...into.meta, ...(words ? {words} : {}), updated: now.stamp}, body, WORK_KEY_ORDER));
    keepAssessed(root, cfg, [readFileSync(from.absPath, 'utf8')]);
    unlinkSync(from.absPath);
    console.log(`merged work item ${fid} into ${tid} (${now.stamp})`);
    return;
  }
  const isActionWord = ['move', 'update', 'done', 'close', 'decline', 'declined', 'idea'].includes(sub);
  const id = isActionWord ? pos[1] : sub;
  if (!id) fail(`usage: recollector item ${sub} <id> [options]`);
  const entry = findRecord(root, cfg, 'work', id, loadWork);
  if (!entry) fail(`work item not found: ${id}`);

  const prevStatus = entry.meta.status || 'running';
  const prevHolder = entry.meta.holder || '';
  let newStatus = prevStatus;
  if (sub === 'done' || sub === 'close') newStatus = 'done';
  else if (sub === 'decline' || sub === 'declined') newStatus = 'declined';
  else if (sub === 'idea') newStatus = 'idea';
  else if (flags.status !== undefined) newStatus = normalizeStatus(flags.status, cfg) || 'open';

  const newHolder = flags.holder !== undefined ? String(flags.holder).trim() : prevHolder;

  const changes = [];
  if (newStatus !== prevStatus) { entry.meta.status = newStatus; changes.push(`status ${prevStatus} -> ${newStatus}`); }
  if (newHolder !== prevHolder) { entry.meta.holder = newHolder; changes.push(`holder -> ${newHolder}`); }
  if (flags.area !== undefined) {
    const area = optionText(flags.area);
    entry.meta.area = area;
    changes.push(`area -> ${area}`);
  }
  if (flags.priority !== undefined) { entry.meta.priority = workPriority(flags.priority, ''); changes.push(`priority -> ${entry.meta.priority}`); }
  if (flags.title !== undefined) { entry.meta.title = String(flags.title).trim(); changes.push('title updated'); }
  if (flags.where !== undefined) { entry.meta.where = String(flags.where).trim(); changes.push('where updated'); }
  if (flags.next !== undefined) { entry.meta.next = nextWithoutTime(flags.next); changes.push(`next -> ${entry.meta.next}`); }
  if (flags.due !== undefined) {
    if (flags.due === true) fail('--due requires a value');
    const nextDue = parseDue(flags.due, now, cfg);
    if (nextDue) { entry.meta.due = nextDue; changes.push(`due -> ${nextDue}`); }
    else { delete entry.meta.due; changes.push('due cleared'); }
  }
  if (flags['done-when'] !== undefined || flags.done_when !== undefined) {
    entry.meta.done_when = String(flags['done-when'] ?? flags.done_when).trim();
    changes.push('done_when updated');
  }
  if (flags.words !== undefined) {
    const wordCites = parseList(flags.words);
    citedWords(root, cfg, wordCites);
    entry.meta.words = formatList([...parseList(entry.meta.words), ...wordCites]);
    changes.push(`words -> ${entry.meta.words}`);
  }
  const prevTags = parseList(entry.meta.tags);
  let nextTags = [...prevTags];
  if (flags.tags !== undefined) {
    const raw = String(flags.tags === true ? '' : flags.tags).trim();
    if (!raw || /^(?:none|clear|-)$/i.test(raw)) nextTags = [];
    else {
      for (const t of parseList(raw)) {
        if (t.startsWith('-') && t.length > 1) {
          const rem = t.slice(1).toLowerCase();
          nextTags = nextTags.filter(x => x.toLowerCase() !== rem);
        } else if (!nextTags.some(x => x.toLowerCase() === t.toLowerCase())) {
          nextTags.push(t);
        }
      }
    }
  }
  if (flags.untag !== undefined) {
    const toRemove = new Set(parseList(optionText(flags.untag)).map(t => t.toLowerCase()));
    nextTags = nextTags.filter(x => !toRemove.has(x.toLowerCase()));
  }
  const removedTags = prevTags.filter(t => !nextTags.some(x => x.toLowerCase() === t.toLowerCase()));
  if (formatList(nextTags) !== formatList(prevTags)) {
    const formatted = formatList(nextTags);
    if (formatted) entry.meta.tags = formatted;
    else delete entry.meta.tags;
    changes.push(`tags -> ${formatted || 'none'}`);
  }
  if (flags.view !== undefined) { entry.meta.view = String(flags.view).trim(); changes.push(`view -> ${entry.meta.view}`); }
  if (flags.branch !== undefined) {
    entry.meta.branches = formatList([...parseList(entry.meta.branches), ...parseList(flags.branch)]);
    changes.push(`branches -> ${entry.meta.branches}`);
  }
  if (flags.section !== undefined) { entry.meta.section = String(flags.section).trim(); changes.push(`section -> ${entry.meta.section}`); }
  if (flags.order !== undefined && flags.order !== true) { entry.meta.order = String(Number(flags.order)); changes.push(`order -> ${entry.meta.order}`); }
  if (flags.lane !== undefined) {
    const laneId = flags.lane === true || /^(?:none|-)$/i.test(String(flags.lane)) ? '' : laneConfig(cfg, optionText(flags.lane)).id;
    if (laneId) entry.meta.lane = laneId; else delete entry.meta.lane;
    changes.push(`lane -> ${laneId || 'none'}`);
  }
  if (flags.evidence !== undefined) {
    if (flags.evidence === false || flags.evidence === 'false') { delete entry.meta.evidence; changes.push('evidence cleared'); }
    else { entry.meta.evidence = 'true'; changes.push('evidence -> true'); }
  }

  // Done is evidence the tool checks, never a typed claim: --proof names it and a proof that does not hold is refused.
  const proof = flags.proof !== undefined ? checkProofs(root, cfg, parseList(optionText(flags.proof))) : '';
  const outcome = flags.outcome ? String(flags.outcome).trim() : '';
  const note = flags.note ? String(flags.note).trim() : '';
  // Triage is not progress: a change of priority, tags or section alone keeps the last-touched time, so a re-triaged item
  // that nobody worked on still shows how long it has sat.
  const bookkeeping = changes.length && !outcome && !note && changes.every(c => /^(priority|tags|section|view|lane|order) /.test(c));
  if (!bookkeeping) {
    noteClock(now, cfg, entry.meta.updated, id);
    entry.meta.updated = now.stamp;
  }
  delete entry.meta.status_inferred;

  const logParts = [];
  if (changes.length) logParts.push(changes.join('; '));
  if (outcome) logParts.push(`outcome: ${outcome}`);
  if (note) logParts.push(note);
  const logLine = `- ${now.stamp}: ${logParts.join(' — ') || 'updated'}`;

  const updateCites = [...parseList(flags.words), ...extractCitedWordIds(note), ...extractCitedWordIds(outcome)];

  // A closed item leaves the records the moment it closes: Git keeps its history, the records keep only what is live.
  if (CLOSED_STATUSES.has(newStatus)) {
    if (newStatus === 'done') appendLanded(root, cfg, entry.meta.lane || '', now.stamp, entry.meta.title, outcome || note, proof);
    keepAssessed(root, cfg, [readFileSync(entry.absPath, 'utf8')]);
    unlinkSync(entry.absPath);
    console.log(`closed work item ${id} (${newStatus}${outcome ? `: ${outcome}` : ''}): removed, Git keeps it`);
    if (newStatus === 'declined' && prevTags.length) {
      printReleaseScope(root, cfg, id, 'declining', prevTags, updateCites);
    }
    return;
  }
  let body = entry.body.trim();
  body = /^## Log\b/m.test(body) ? `${body}\n${logLine}` : `${body}\n\n## Log\n\n${logLine}`;
  writeFileAtomic(entry.absPath, serializeFrontMatter(entry.meta, body, WORK_KEY_ORDER));
  const summary = [...changes, ...(outcome ? [`outcome: ${outcome}`] : []), ...(note ? [clip(note, 80)] : [])].join('; ') || `${newStatus}, holder: ${newHolder || 'none'}`;
  console.log(`updated work item ${id}: ${summary} (${now.stamp})`);
  const cites = parseList(entry.meta.words);
  if (newStatus === 'parked' && (newStatus !== prevStatus || flags.status !== undefined) && prevTags.length) {
    printReleaseScope(root, cfg, id, 'parking', prevTags, updateCites);
  } else if (removedTags.length) {
    printReleaseScope(root, cfg, id, 'untagging', removedTags, updateCites);
  }
  if (newStatus !== prevStatus && ['parked', 'idea'].includes(newStatus) && !cites.length && !extractCitedWordIds(note).size) {
    console.log(`No word of the person's is cited for moving ${id} to ${newStatus}. Only their words defer work: recollector item update ${id} --words <cite>`);
  }
}

// When a record leaves the records, the returns it cites stay assessed (records/assessed.txt), so removing a closed record
// never turns an old return back into a loose end.
function keepAssessed(root, cfg, texts) {
  const inputs = Array.isArray(cfg.inputs) ? cfg.inputs.filter(i => typeof i === 'string' || i.dir) : [];
  const found = new Set();
  for (const input of inputs) {
    const dir = String(input.dir || input).replace(/\/+$/, '');
    const re = new RegExp(dir.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '/([A-Za-z0-9._-]+)', 'g');
    for (const t of texts) for (const m of t.matchAll(re)) found.add(`${dir}/${m[1]}`);
  }
  if (!found.size) return;
  const path = join(root, cfg.recordsDir, 'assessed.txt');
  const have = existsSync(path) ? new Set(readFileSync(path, 'utf8').split('\n').map(l => l.trim()).filter(Boolean)) : new Set();
  for (const f of found) have.add(f);
  writeFileAtomic(path, [...have].sort().join('\n') + '\n');
}

// ── Command: tidy ────────────────────────────────────────────────────────────

// Keeps records/work/ to what is live: closed items are removed, and an item nobody touched for --days (default 3) moves
// to records/backlog.md as one line. An item that cites the person's words, or waits on them, stays.
function cmdTidy(root, cfg, flags) {
  const now = nowInZone(cfg);
  const days = flags.days === undefined ? 3 : Number(flags.days);
  if (!Number.isFinite(days) || days < 1) fail('--days must be a positive number');
  const backlogPath = join(root, cfg.recordsDir, 'backlog.md');
  const items = loadWork(root, cfg).items;
  let removed = 0;
  const moved = [];
  for (const w of items) {
    if (CLOSED_STATUSES.has(w.status)) { keepAssessed(root, cfg, [w.rawText]); unlinkSync(w.absPath); removed++; continue; }
    // An idea is not work: it always becomes one backlog line, with the owner's words it cites kept on the line so the cite
    // still counts (DESIGN-1.2: ideas are a backlog, and the board shows their count).
    if (w.status === 'idea') {
      const ts = latestItemTimestamp(w, now, cfg), cites = parseList(w.words);
      moved.push(clip(`- ${w.id}: ${clip(w.title, 120)}${cites.length ? ` {words ${cites.join(' ')}}` : ''}${w.holder ? ` [${w.holder}]` : ''}${w.next ? ` -> ${w.next}` : ''} (${ts ? ts.stamp : 'undated'})`, 400));
      unlinkSync(w.absPath); continue;
    }
    if (w.status === 'waiting on the owner' || parseList(w.words).length || parseList(w.tags).includes('promise') || ['P0', 'P1'].includes(w.priority)) continue;
    const ts = latestItemTimestamp(w, now, cfg);
    if (ts && now.epochMs - ts.epochMs <= days * 86400000) continue;
    moved.push(`- ${w.id}: ${w.title}${w.holder ? ` [${w.holder}]` : ''}${w.next ? ` -> ${w.next}` : ''} (${ts ? ts.stamp : 'undated'})`);
    unlinkSync(w.absPath);
  }
  if (moved.length) {
    const head = existsSync(backlogPath) ? readFileSync(backlogPath, 'utf8').trimEnd() + '\n'
      : '# Backlog\n\nOne line per item nobody is working on. Open one again with `recollector item open`. Git keeps each item\'s history.\n\n';
    writeFileAtomic(backlogPath, head + moved.map(l => l.includes(' {words ') ? l : clip(l, 220)).join('\n') + '\n');
  }
  // Decisions leave the matching set when they stop deciding anything: a superseded one, and a one-off (--once <work id or tag>)
  // whose work has no live item left. They move to <records>/archive/decisions/.
  const liveWork = loadWork(root, cfg).items;
  const named = new Set(liveWork.flatMap(w => [w.id, ...w.tags].map(x => String(x).toLowerCase())));
  const archived = [];
  for (const d of loadDecisions(root, cfg).items) {
    if (d.status === 'live' && !(d.once && !named.has(d.once.toLowerCase()))) continue;
    const target = join(root, cfg.recordsDir, 'archive', 'decisions', basename(d.absPath));
    mkdirSync(dirname(target), {recursive: true});
    renameSync(d.absPath, target);
    archived.push(d.id);
  }
  console.log(`tidy: removed ${removed} closed, moved ${moved.length} untouched for ${days}+ days to ${cfg.recordsDir}/backlog.md, ${items.length - removed - moved.length} live; archived ${archived.length} decisions (superseded or finished)`);
}

// ── Command: procedure ───────────────────────────────────────────────────────

function cmdProcedure(root, cfg, flags, pos) {
  rejectInventedTimeFlags(flags);
  const now = nowInZone(cfg);
  const [sub, target] = pos;
  const editing = sub === 'update' || sub === 'edit';
  const name = optionText(flags.name);
  const title = optionText(flags.title) || (editing ? '' : (['add', 'new'].includes(sub) ? pos.slice(1) : pos).join(' ').trim());
  const dir = join(root, cfg.recordsDir, 'procedures');
  const id = editing ? target || (name ? slugify(name) : '') : recordSlug(dir, name, title, flags.update);
  if (!id) fail('usage: recollector procedure update <id>');
  const entry = findRecord(root, cfg, 'procedures', id, loadProcedures);
  if (editing && !entry) fail(`procedure not found: ${id}`);
  if (entry && !editing && !flags.update) fail(`procedure already exists: ${id} (use recollector procedure update ${id})`);
  if (!entry && !title) fail('--title is required');

  let body = flags.body !== undefined ? optionBody(flags.body) : entry?.body.trim();
  if (!entry && flags.body === undefined && !process.stdin.isTTY) body = optionBody('-');
  if (!entry && !body) fail('--body is required. Use --body - to read it from stdin.');
  if (flags.note) body = body ? `${body}\n\n- ${flags.note}` : `- ${flags.note}`;

  const words = parseList(flags.words);
  citedWords(root, cfg, words);
  noteClock(now, cfg, entry?.meta.updated, id);
  const meta = {
    ...entry?.meta,
    id,
    title: title || entry?.meta.title,
    when: flags.when ?? entry?.meta.when,
    on: flags.on ?? entry?.meta.on,
    tool: flags.tool ?? entry?.meta.tool,
    words: formatList([...parseList(entry?.meta.words), ...words]),
    tags: formatList([...parseList(entry?.meta.tags), ...parseList(flags.tags)]),
    updated: now.stamp,
  };
  writeFileAtomic(entry?.absPath || join(dir, `${id}.md`), serializeFrontMatter(meta, body, PROCEDURE_KEY_ORDER));
  console.log(`${entry ? 'updated' : 'recorded'} procedure ${id} (${now.stamp})`);
}

// ── Command: check ───────────────────────────────────────────────────────────

function recordProblems(records) {
  const problems = records.parseErrors.map(({file, error}) => `${file}: ${error}`);
  const ids = new Set();
  for (const record of records.items) {
    if (ids.has(record.id)) problems.push(`duplicate record id ${record.id}: ${record.file}`);
    ids.add(record.id);
    if (record.meta.order !== undefined && !Number.isFinite(record.order)) {
      problems.push(`invalid order "${record.meta.order}": ${record.file}`);
    }
  }
  return problems;
}

function cmdCheck(root, cfg, flags, hooks) {
  const started = Date.now();
  const now = nowInZone(cfg);
  const words = loadWords(root, cfg);
  const work = loadWork(root, cfg);
  const procedures = loadProcedures(root, cfg);
  const warnings = words.parseErrors.map(({file, error}) => `${file}: ${error}`);
  for (const records of [work, procedures]) warnings.push(...recordProblems(records));
  const fundamentals = loadFundamentals(root, cfg);
  // A procedure is the judgment steps for one job, short enough to follow. Mechanical lessons go into the job's one tool.
  for (const p of procedures.items) {
    const nums = [...p.body.matchAll(/^(\d+)\. /gm)].map(m => Number(m[1]));
    const dup = nums.filter((n, i) => nums.indexOf(n) !== i);
    if (dup.length && !/^Retired:/.test(p.title || '')) warnings.push(`procedure ${p.id}: step numbers repeat (${[...new Set(dup)].join(', ')}): renumber it`);
    // A product page's numbered lines are the owner's words, and a retired place's are history: neither is steps to follow.
    if (nums.length > PROCEDURE_STEPS_MAX && !p.id.startsWith('product-') && !/^Retired:/.test(p.title || '')) warnings.push(`procedure ${p.id}: ${nums.length} steps, keep ${PROCEDURE_STEPS_MAX} or fewer: move the mechanical ones into its tool${p.tool ? '' : ' (it names none: give it a tool: line)'}`);
  }
  for (const r of shippedUnsaved(root, cfg, {fetch: true})) warnings.push(`NOT SAVED: ${r.what} shipped ${r.stamp.slice(0, 16)} from ${r.commit.slice(0, 12)}, ${r.state}`);
  if (fundamentals.length > FUNDAMENTALS_MAX) warnings.push(`fundamentals: ${fundamentals.length} lines, keep ${FUNDAMENTALS_MAX} or fewer`);
  for (const line of fundamentals) {
    if (line.split(/\s+/).length > FUNDAMENTAL_WORDS) warnings.push(`fundamentals: over ${FUNDAMENTAL_WORDS} words: ${line.slice(0, 60)}`);
  }
  const cutOff = now.epochMs + CLOCK_GRACE_MS;
  const checkTime = (stamp, subject) => {
    if (!stamp) return null;
    const time = parseTimestamp(stamp, now.offsetMs, cfg.timezone);
    if (!time) warnings.push(`invalid timestamp "${stamp}": ${subject}`);
    else if ((time.hasTime ? time.epochMs : time.epochMs - 86399000) > cutOff) {
      warnings.push(`future timestamp "${stamp}": ${subject}`);
    }
    return time;
  };
  const checkCites = (record) => {
    for (const cite of record.words) {
      if (!words.byCite.has(cite)) warnings.push(`broken words citation "${cite}": ${record.file}`);
    }
  };
  const checkSequence = (times, file, allowApproximate = false) => {
    let previous;
    for (const stamp of times) {
      const approximate = allowApproximate && /^(\d{4}-\d{2}-\d{2}) (?:~\d{2}:\d{2}|~?\d{2}:\dx)(?: [A-Za-z0-9/_+-]+)?$/.exec(stamp);
      const time = checkTime(approximate ? approximate[1] : stamp, file);
      if (!time?.hasTime) continue;
      if (previous && previous.epochMs - time.epochMs > CLOCK_GRACE_MS) {
        warnings.push(`timestamps out of order at "${stamp}": ${file}`);
      }
      previous = time;
    }
  };
  for (const day of words.byDay.values()) {
    checkTime(day.date, day.file);
    const ids = new Set();
    const quotes = new Map();
    for (const item of day.entries) {
      if (ids.has(item.id)) warnings.push(`duplicate words id: ${item.cite}`);
      ids.add(item.id);
      if (!item.quote) warnings.push(`empty quote: ${item.cite}`);
      const key = quoteKey(item.quote, item.context);
      if (quotes.has(key)) warnings.push(`duplicate quote: ${item.cite} also at ${quotes.get(key)}`);
      else quotes.set(key, item.cite);
      for (const old of item.supersedes) if (!words.byCite.has(old)) warnings.push(`broken supersedes "${old}": ${item.cite}`);
    }
    checkSequence(day.entries.map(item => item.time), day.file, true);
  }

  for (const record of [...work.items, ...procedures.items]) {
    if (!record.title) warnings.push(`missing title: ${record.file}`);
    if (record.id !== record.expectedId) warnings.push(`id "${record.id}" mismatches path "${record.expectedId}": ${record.file}`);
    checkTime(record.updated, record.file);
    if (record.due && !parseTimestamp(record.due, now.offsetMs, cfg.timezone)) {
      warnings.push(`invalid due timestamp "${record.due}": ${record.file}`);
    }
    if (record.words) checkCites(record);
    const fCheck = inspectFindingsSection(record.body, work.byId);
    if (fCheck) {
      for (const item of fCheck.items) {
        if (item.invalidTick) warnings.push(`ticked finding needs built <where>, an item id, or declined: <reason>: ${record.file} ("${clip(item.text, 60)}")`);
      }
    }
  }
  const silent = [];
  for (const item of work.items) {
    const log = item.body.split(/^## Log\b/m)[1] || '';
    checkSequence([...log.matchAll(/^- (\d{4}-\d{2}-\d{2}[^\n]*?): /gm)].map(match => match[1]), item.file);
    if (item.status !== 'running' || !isLiveWork(item, cfg)) continue;
    const time = parseTimestamp(item.updated, now.offsetMs, cfg.timezone);
    if (!item.updated || (time && now.epochMs - time.epochMs > 86400000)) silent.push(item.id);
  }
  if (silent.length) warnings.push(`${silent.length} running item(s) silent for over 24h (first 10: ${silent.slice(0, 10).join(', ')})`);
  const extra = hooks?.extraCheck?.(root, cfg, {words, work, procedures, flags, now});
  warnings.push(...(extra?.errors || []), ...(extra?.warnings || []));
  // Two clones render the same views and append to the same day of words. Without the union lines every push conflicts
  // on them (6 Dec: three by hand in one morning). init adds the lines to a project made before them.
  const attrs = existsSync(join(root, '.gitattributes')) ? readFileSync(join(root, '.gitattributes'), 'utf8') : '';
  const unmerged = [`${cfg.recordsDir}/words/*.md`, ...cfg.views.map(view => view.path)].filter(path => !attrs.includes(`${path} merge=union`));
  if (unmerged.length) warnings.push(`.gitattributes lacks merge=union for ${unmerged.join(', ')}, so merges conflict on them: recollector init adds the lines`);
  // A record a merge left markers in is named first: until it is resolved render leaves it out of every view.
  warnings.sort((a, b) => /: conflict markers at line/.test(b) - /: conflict markers at line/.test(a));

  console.log(`recollector check: ${words.allEntries.length} words, ${work.items.length} work items, ${procedures.items.length} procedures — ${warnings.length} warning(s) (${Date.now() - started} ms)`);
  for (const warning of warnings) console.log(`  WARN: ${warning}`);
}

// ── Command: render ──────────────────────────────────────────────────────────

const GENERATED_COMMENT = '<!-- Generated by recollector render — do not edit by hand; edit records via recollector (word, note, item, procedure) and re-run recollector render. -->';

function renderProceduresView(procedures, viewCfg) {
  const canonicalSections = viewCfg.sections || [];
  const sorted = [...procedures].sort((a, b) => a.order - b.order || a.id.localeCompare(b.id));

  const lines = [
    GENERATED_COMMENT,
    `# ${viewCfg.title}`,
    '',
    `> Generated view of procedures (${sorted.length} procedures). Do not edit by hand: edit under \`records/procedures/\` (or via \`recollector procedure\`) and run \`recollector render\`.`,
    '',
  ];
  if (viewCfg.intro) lines.push(viewCfg.intro, '');

  if (canonicalSections.length > 0 || sorted.some(p => p.section)) {
    const bySection = new Map();
    for (const p of sorted) {
      const sec = p.section || canonicalSections[0] || 'Procedures';
      if (!bySection.has(sec)) bySection.set(sec, []);
      bySection.get(sec).push(p);
    }
    const orderedSections = [
      ...canonicalSections.filter(s => bySection.has(s)),
      ...[...bySection.keys()].filter(s => !canonicalSections.includes(s)).sort(),
    ];
    for (const sec of orderedSections) {
      lines.push(`## ${sec}`, '');
      for (const p of bySection.get(sec)) {
        lines.push(`### ${p.title || p.id}`, '');
        if (p.when) lines.push(`> When: ${p.when}`, '');
        if (p.body.trim()) lines.push(p.body.trim(), '');
      }
    }
  } else {
    for (const p of sorted) {
      lines.push(`## ${p.title || p.id}`, '');
      if (p.when) lines.push(`> When: ${p.when}`, '');
      if (p.body.trim()) lines.push(p.body.trim(), '');
    }
  }
  return lines.join('\n').replace(/\n+$/, '\n');
}

export function extractOriginalText(body) {
  if (!body) return '';
  const cutLog = body.split(/(?:^|\n)## Log\b/)[0];
  return cutLog
    .split('\n')
    .filter(l => !/^<!-- [a-z_]+: .* -->$/.test(l.trim()))
    .join('\n')
    .trim();
}

function renderWorkView(workItems, viewCfg, hooks) {
  const canonicalSections = viewCfg.sections || [];
  const live = workItems.filter(w => w.view === viewCfg.id && !CLOSED_STATUSES.has(w.status));
  const bySection = new Map();
  for (const w of live) {
    const sec = w.section || canonicalSections[0] || w.area || 'Work';
    if (!bySection.has(sec)) bySection.set(sec, []);
    bySection.get(sec).push(w);
  }
  for (const list of bySection.values()) list.sort((a, b) => a.order - b.order || a.id.localeCompare(b.id));

  const lines = [
    GENERATED_COMMENT,
    `# ${viewCfg.title}`,
    '',
    `> Generated view of live work items (${live.length} live items). Do not edit by hand: edit with \`recollector item\` and run \`recollector render\`.`,
    '',
  ];
  if (viewCfg.intro) lines.push(viewCfg.intro, '');

  const orderedSections = [
    ...canonicalSections.filter(s => bySection.has(s)),
    ...[...bySection.keys()].filter(s => !canonicalSections.includes(s)).sort(),
  ];
  for (const sec of orderedSections) {
    lines.push(`## ${sec}`, '');
    const custom = hooks?.renderWorkSection?.(sec, bySection.get(sec), viewCfg);
    if (Array.isArray(custom)) {
      lines.push(...custom);
    } else {
      for (const w of bySection.get(sec)) {
        const raw = extractOriginalText(w.body);
        if (raw && raw.startsWith('- ')) lines.push(raw);
        else if (raw) lines.push(`- ${raw}`);
        else {
          const tail = [w.where, w.next ? `Next: ${w.next}` : '', w.done_when ? `Done when: ${w.done_when}` : ''].filter(Boolean).join('. ');
          lines.push(`- **${w.title}** \`[${w.status} | ${w.holder || 'unassigned'}]\`${tail ? `: ${tail}` : ''}`);
        }
      }
    }
    lines.push('');
  }
  return lines.join('\n').replace(/\n+$/, '\n');
}

export function renderAllViews(root, cfg, hooks) {
  const work = loadWork(root, cfg);
  const procedures = loadProcedures(root, cfg);
  // A record that does not parse is left out of the views and named, so one bad merge never stops every view.
  for (const {file, error} of [work, procedures].flatMap(r => r.parseErrors)) console.error(`skipped ${file}: ${error}`);
  const problems = [work, procedures].flatMap(r => recordProblems({...r, parseErrors: []}));
  if (problems.length) fail(`Cannot render until record problems are resolved. ${problems[0]}`);
  const out = {};
  for (const viewCfg of cfg.views) {
    if (viewCfg.type === 'work') out[viewCfg.path] = renderWorkView(work.items, viewCfg, hooks);
    else if (viewCfg.type === 'procedures') out[viewCfg.path] = renderProceduresView(procedures.items, viewCfg);
  }
  return out;
}

function cmdRender(root, cfg, flags, hooks) {
  const views = renderAllViews(root, cfg, hooks);
  const checkOnly = Boolean(flags.check);
  let stale = 0;
  for (const [rel, content] of Object.entries(views)) {
    const abs = join(root, rel);
    const prev = existsSync(abs) ? readFileSync(abs, 'utf8').replace(/\r\n/g, '\n') : '';
    if (checkOnly) {
      if (prev !== content) { console.error(`STALE: ${rel} differs from rendered records`); stale++; }
      else console.log(`ok: ${rel} (${Buffer.byteLength(content)} B)`);
    } else {
      if (prev !== content) writeFileAtomic(abs, content);
      console.log(`rendered ${rel} (${Buffer.byteLength(content)} B)`);
    }
  }
  if (checkOnly && stale > 0) process.exitCode = 1;
  return Object.keys(views);
}

// ── Usage and entrypoint ─────────────────────────────────────────────────────

function usage(command) {
  const word = 'word [--tags a,b] [--context TEXT] <quote>';
  if (command === 'word') {
    console.log(`recollector ${word}\n\nKeep the exact words you need and use ... where you cut text. Use -- before a quote that starts with a flag.`);
    return;
  }
  console.log(`recollector — plain Markdown records in Git

  init [--config] [--mail] [--claude-code] [--starter]   (mail, hooks and starter procedures are optional add-ons)
  ${word}
  note <cite> <what it decides> [--supersedes CITE]
  decide <the decision in one line> --words CITES [--topics a,b] [--area AREA] [--supersedes ID] [--beside [ID]] [--pin] [--once WORK] [--spec PRODUCT [--test TEST]]
  spec [<product>] [--full]   (a product's spec, generated: the rules decided into it, the rulings with their tests, the person's words tagged with it)
  item open|idea <title> [--status TEXT] [--holder TEXT] [--words CITES] [--evidence]
  item update|done|decline <id> [--next TEXT] [--due WHEN] [--note TEXT] [--outcome TEXT] [--proof commit:<sha>@<branch>|run:<log>|mail:<commit>] [--untag a,b]  (done and decline remove the item)
  tidy [--days N]   remove closed items, move items untouched for N days (3) to records/backlog.md
  procedure --title TEXT --body TEXT [--when TEXT]
  procedure update <id> [--title TEXT] [--body TEXT]
  before <draft file...|-|text> [--kind KIND] [--ok WHY] [--show]   (check a draft before it leaves you: stops only on an exact check, shows related rules as reminders; --show prints all it checked)
  before --stamped <file|->     (exit 0 if that exact text passed before in the last 24 hours, else 4)
  brief [--all] [--limit N] [--full] <words...>   (decisions, procedures, work and the person's words on it: run before a task and before asking the person anything)
  settled [--check FILE|-]      (fundamentals and pinned decisions: paste into every packet, and check a draft before it reaches them)
  shipped "<what shipped>" --commit SHA --home BRANCH | shipped --list   (the tool that ships writes it: boards show NOT SAVED until the commit is on its home)
  health [--quick]   (one line per measure with its limit: what passed its budget and the command that clears it)
  now [--days N] [--holder NAME] [--full]   (about 6 KB: --full prints everything)
  check
  render [--check]
  hook start|prompt|send|stop   (a harness calls these: each start, each message from the person, each send, the last message)
  mail <send|list|read|done|clean|check|restore>

Use --root PATH to select the project directory. Use --body - to read Markdown from stdin.`);
}

// Settled facts are the pinned decisions. `settled` prints them for any packet sent to another agent or lab, and
// `settled --check FILE` (or stdin) flags each line of a draft that touches one, before the text reaches the person. A worker's
// doubt about a settled fact is never relayed: a packet carries the facts, and the lead's own message is checked.
const SETTLED_STOP = new Set('about after again also always being every from have into just more most never only other over same should since some than that their them then there these they this those very what when where which while will with would your'.split(' '));
const settledKeys = text => [...new Set(String(text || '').toLowerCase().match(/[a-z][a-z0-9-]{3,}/g) || [])]
  .filter(w => !SETTLED_STOP.has(w)).map(w => w.slice(0, 6));
// Two shared stems, or one distinctive one (a word of six letters or more, kept as a six-letter stem): "iPhone" alone must
// reach a pinned decision about having no iPhone.
const touches = (keys, have) => { const shared = keys.filter(k => have.has(k)); return keys.length > 0 && (shared.length >= Math.min(2, keys.length) || shared.some(k => k.length >= 6)); };
// ── Add-on: fundamentals ────────────────────────────────────────────────────────
// A project's few fundamentals, one short line each, in <records>/fundamentals.md ("- " or "1. " lines). Written for
// frontier agents: no explanation. Agents see them at start (now), in every packet (settled) and on every prompt.
const FUNDAMENTALS_MAX = 12;
const FUNDAMENTAL_WORDS = 20;
function loadFundamentals(root, cfg) {
  const path = join(root, cfg.recordsDir, 'fundamentals.md');
  if (!existsSync(path)) return [];
  return readFileSync(path, 'utf8').split('\n').map(line => line.trim())
    .filter(line => /^(?:[-*]|\d+\.)\s+\S/.test(line)).map(line => line.replace(/^(?:[-*]|\d+\.)\s+/, ''));
}
// Recollector's own rules: how any team of agents works with it, the same in every project and kept in the tool, never in a
// project's fundamentals.
// Each line is a mechanism the tool runs: words recorded by the hook, stamps and cites resolved by the tool, the repeated
// work line, playbooks printed by the hook, shipped and NOT SAVED, stale items, the money guard.
export const RECOLLECTOR_RULES = [
  "Only the owner's recorded words approve anything. Newest words win. Cite them, never put words in their mouth.",
  'Times, hashes, cites and done come from tools, never typed.',
  'One tool per job. Work done three times becomes its tool that turn, named on its playbook. A lesson becomes a line of the tool.',
  'A rule lives in one playbook and prints when its job runs.',
  'Done is evidence: a commit on its home branch, a green run, a file the person has. What ships is built from its home branch.',
  'Never idle. A stopped job moves at once. A wait is a watcher.',
  'What bills the owner and what people see change only on their words.',
];
export const recollectorRuleLines = () => ['RECOLLECTOR (the same in every project):', ...RECOLLECTOR_RULES.map((line, i) => `${i + 1}. ${line}`)];
function printFundamentals(root, cfg, {rules = false} = {}) {
  if (rules) for (const line of recollectorRuleLines()) console.log(line);
  const items = loadFundamentals(root, cfg);
  if (!items.length) return;
  console.log('FUNDAMENTALS (this project):');
  items.forEach((line, i) => console.log(`${i + 1}. ${line}`));
}

// ── Command: spec ──────────────────────────────────────────────────────────────
// A product's spec is generated, never hand-kept (Recollector 1.2): the rules decided into it with `decide --spec`, the
// leads' rulings each naming its test, and the person's words tagged with it, newest first and at most 4 KB.
const SPEC_MAX_BYTES = 4096;
export function specLines(root, cfg, product, {wordsData = null, decisions = null, procedures = null} = {}) {
  const id = slugify(product);
  const words = wordsData || loadWords(root, cfg);
  // The names the person calls the product (`names:` on its page): every word of theirs that says one belongs to the spec,
  // with no one tagging it. A spec word nobody tagged was lost (6 Dec 10:17: "my verbatim words for specs for projects need
  // to be kept with the projects").
  const names = (procedures || loadProcedures(root, cfg).items).filter(p => p.spec === id).flatMap(p => p.names).filter(Boolean);
  const nameRe = names.length ? new RegExp(`(^|[^a-z0-9])(${names.map(n => n.toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s+/g, '\\s*')).join('|')})(?![a-z0-9])`, 'i') : null;
  // An upload's message is the worker's report the person passed on, not the person's words.
  const naming = w => nameRe && !/^@["\/]/.test(w.quote) && nameRe.test(w.quote);
  // The sentence that names the product, never the opening of a long dictation about something else.
  const excerpt = w => {
    const at = w.quote.search(nameRe);
    const start = Math.max(0, w.quote.lastIndexOf('. ', at) + 1, w.quote.lastIndexOf('? ', at) + 1, w.quote.lastIndexOf('! ', at) + 1);
    return (start ? '...' : '') + w.quote.slice(start).trim();
  };
  const live = (decisions || loadDecisions(root, cfg).items).filter(d => d.status === 'live' && d.specs.includes(id));
  // Newest of the person's words first (a lead's ruling by its own date): tagging a rule never moves it.
  const newest = d => d.words.map(c => words.byCite.get(c)).filter(Boolean).sort((a, b) => wordTime(b).localeCompare(wordTime(a)))[0] || null;
  const wordTime = w => `${w.date} ${String(w.time || '').replace(/^\d{4}-\d{2}-\d{2}\s*/, '')}`;
  const when = d => { const w = newest(d); return w ? wordTime(w) : String(d.updated || '').slice(0, 16); };
  const rules = live.sort((a, b) => when(b).localeCompare(when(a))).map(d => {
    const w = newest(d);
    const by = w ? `words ${w.time || w.date}` : "lead's call";
    // The decision's own quote is the part of the words that decides it; the whole message can be long and about more.
    const quote = /^> ?(.+)$/m.exec(d.body || '')?.[1] || w?.quote || '';
    // A decision's quote line already carries its cite: "words" (cite, time). Print it as written, else add the cite.
    const line = /^".*"\s*\(\d{4}-\d{2}-\d{2}#w-[^)]*\)\s*$/.test(quote) ? clip(quote, 240)
      : `"${clip(quote.replace(/^"|"$/g, ''), 180)}"${w ? ` (${w.cite})` : ''}`;
    return `- ${d.title} [${[d.id, by, d.test ? `test: ${d.test}` : ''].filter(Boolean).join(', ')}]${quote ? `\n    ${line}` : ''}`;
  });
  const cited = new Set(live.flatMap(d => d.words));
  const tagged = words.allEntries.filter(w => (w.tags.map(t => slugify(t)).includes(id) || naming(w)) && !cited.has(w.cite))
    .sort((a, b) => `${b.date} ${b.time}`.localeCompare(`${a.date} ${a.time}`))
    .map(w => `- ${w.time || w.date}: "${clip(naming(w) ? excerpt(w) : w.quote, 400)}" (${w.cite})`);
  return {id, rules, tagged};
}
function cmdSpec(root, cfg, flags, rest) {
  const product = rest.join(' ').trim();
  const decisions = loadDecisions(root, cfg).items;
  if (!product) {
    const counts = new Map();
    for (const d of decisions) if (d.status === 'live') for (const sp of d.specs) counts.set(sp, (counts.get(sp) || 0) + 1);
    if (!counts.size) { console.log('No specs yet: `decide "<rule>" --words <cite> --spec <product>` starts one.'); return; }
    console.log('SPECS (recollector spec <product>):');
    for (const [id, n] of [...counts].sort()) console.log(`- ${id}: ${n} rules and rulings`);
    return;
  }
  const {id, rules, tagged} = specLines(root, cfg, product, {decisions});
  if (!rules.length && !tagged.length) fail(`no spec for "${id}": decide "<rule>" --words <cite> --spec ${id}, or tag the person's words with ${id}`);
  const out = [`SPEC ${id} (generated from the records, newest first)`];
  if (rules.length) out.push('RULES AND RULINGS:', ...rules);
  if (tagged.length) out.push("THE PERSON'S WORDS ON IT:", ...tagged);
  let text = '', cut = 0;
  for (const line of out) {
    if (!flags.full && Buffer.byteLength(text + line + '\n') > SPEC_MAX_BYTES) { cut++; continue; }
    text += line + '\n';
  }
  process.stdout.write(text);
  if (cut) console.log(`+ ${cut} more lines: recollector spec ${id} --full`);
}

function cmdSettled(root, cfg, flags, rest = []) {
  const facts = standingWords(root, cfg);
  const check = flags.check === true && rest[0] ? rest[0] : flags.check;
  if (check === undefined) {
    printFundamentals(root, cfg);
    console.log('SETTLED (state as facts, never doubt):');
    if (!facts.length) console.log('  (none: settle one with decide "<the fact>" --words <cite> --pin)');
    for (const f of facts) console.log(`- ${f.title}`);
    return;
  }
  const text = check === true || check === '-' ? readFileSync(0, 'utf8') : readFileSync(resolve(root, check), 'utf8');
  const keyed = facts.map(f => ({f, keys: settledKeys(f.title)}));
  let hits = 0;
  text.split('\n').forEach((line, i) => {
    const have = new Set(settledKeys(line));
    for (const {f, keys} of keyed) {
      if (touches(keys, have)) {
        hits++;
        console.log(`line ${i + 1} touches settled "${f.title}": ${clip(line.trim(), 140)}`);
      }
    }
  });
  console.log(hits ? `${hits} line(s) touch settled facts: state each as settled or drop it, never relay a doubt.` : 'no line touches a settled fact.');
}

// ── Command: before ──────────────────────────────────────────────────────────
// Everything that leaves an agent goes through `before` first: a message to the person, a mail, a packet, a brief, a new
// session's prompt, a public doc or a file. Any agent in any environment runs it as a command; a harness with hooks calls
// the same check (hook send, hook stop). It stops (exit 3) only when the draft actually does what a rule forbids:
//   1. Known secret/API-key or private-key shapes in the draft text.
//   2. Literal forbidden commands, paths or quoted phrases extracted from procedures (or `before.forbid` in config.json).
//   3. Semicolons in public text when a public-text rule forbids them.
//   4. Questions directed to the person that a live cited/pinned decision already answers.
//   5. Scoped prose rules (`never`, `only`, `nothing`) whose forbidden action the draft positively asserts.
// Other related rule lines show as a short non-blocking reminder (`--show` prints the full check).
const BEFORE_HIT = 5.5;
// A decision reaches the prompt hook only when its title matches two of the message's words, or a pinned one matches one.
const HOOK_DECISION_SCORE = 6;
const DRAFT_KINDS = new Set(['message', 'mail', 'packet', 'brief', 'public', 'general']);
const SECRET_SHAPE_RE = /\b(?:re_[A-Za-z0-9]{6,}_[A-Za-z0-9]{16,}|sk-(?:ant-|proj-)?[A-Za-z0-9_-]{20,}|gh[pousr]_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{40,}|AKIA[0-9A-Z]{16}|xox[abprs]-[A-Za-z0-9-]{10,}|AIza[0-9A-Za-z_-]{35}|glpat-[A-Za-z0-9_-]{20,})\b|-----BEGIN (?:[A-Z0-9 ]+ )?PRIVATE KEY-----/g;
const RULE_STOP = new Set((
  'a about above after again against all almost alone along already also although always am among an and another any anybody anyone anything anywhere ' +
  'are around as at back be became because become becomes been before being below beside besides between both but by ' +
  'can cannot cant could couldnt did didnt do does doesnt doing done dont down during each either else enough etc even ever every everybody everyone everything everywhere ' +
  'far few first for from further get gets getting got gotten had hadnt has hasnt have havent having he her here hers herself him himself his how however ' +
  'i id if ill im in inside into is isnt it its itself just keep keeps ' +
  'last least less let lets like likely make makes making many may maybe me might mine more most mostly much must mustnt my myself ' +
  'near nearly need needed needing needs neither never next no nobody none noone nor not nothing now nowhere ' +
  'of off often ok okay on once one ones only onto or other others otherwise our ours ourselves out outside over own owner ' +
  'part per person please plus rather really right ' +
  'said same saw say saying says see seeing seen several shall she should shouldnt since so some somebody someone something sometime sometimes somewhere still such ' +
  'take taken takes taking tell telling tells than that the their theirs them themselves then there therefore these they thing things think thinks this those though through throughout thus to today together tonight too toward towards ' +
  'under unless until up upon us use used uses using user users usually very via want wanted wants was wasnt way ways we well were werent what whatever when whenever where wherever whether which while who whoever whole whom whose why will with within without wont would wouldnt ' +
  'yes yet you your yours yourself yourselves'
).split(' '));
const RULE_IRREGULAR = {
  drew: 'draw', drawn: 'draw', wrote: 'writ', written: 'writ', sent: 'send', ran: 'run', kept: 'keep', held: 'hold',
  chose: 'choos', chosen: 'choos', broke: 'break', broken: 'break', spoke: 'speak', spoken: 'speak', lost: 'los',
  spent: 'spend', paid: 'pay', pc: 'computer', pcs: 'computer', repo: 'repository', repos: 'repository',
};
function ruleStem(raw) {
  let w = raw.toLowerCase();
  if (RULE_IRREGULAR[w]) return RULE_IRREGULAR[w];
  if (w.length <= 3) return w;
  if ((w.endsWith('ies') || w.endsWith('ied')) && w.length > 4) return w.slice(0, -3) + 'y';
  if ((w.endsWith('ing') && w.length > 5) || (w.endsWith('ed') && w.length > 4 && !w.endsWith('eed'))) {
    let b = w.endsWith('ing') ? w.slice(0, -3) : w.slice(0, -2);
    if (/([bcdfghjklmnpqrstvwxz])\1$/.test(b)) b = b.slice(0, -1);
    else if (b.endsWith('e') && !b.endsWith('ee') && b.length >= 4) b = b.slice(0, -1);
    return RULE_IRREGULAR[b] || b;
  }
  if (w.endsWith('es') && w.length > 4 && !/(?:ss|us|is)$/.test(w)) return ruleStem(w.slice(0, -1));
  if (w.endsWith('s') && !w.endsWith('ss') && !w.endsWith('us') && !w.endsWith('is') && w.length > 3) {
    w = w.slice(0, -1);
    if (RULE_IRREGULAR[w]) return RULE_IRREGULAR[w];
  }
  if (w.endsWith('e') && !w.endsWith('ee') && w.length >= 4) w = w.slice(0, -1);
  return RULE_IRREGULAR[w] || w;
}
function ruleTokens(text, keepOurs = false) {
  const prepped = String(text || '').normalize('NFC').replace(/\b[A-Z0-9]*_[A-Z0-9_]+\b/g, m => m.replace(/_/g, ''));
  const out = [];
  const low = prepped.toLowerCase();
  for (const t of (/[^\x00-\x7f]/.test(low) ? low.match(/[\p{L}\p{N}]+/gu) : low.match(/[a-z0-9]+/g)) || []) {
    if (keepOurs && (t === 'our' || t === 'ours')) { out.push('our'); continue; }
    if (t.length < 2 || RULE_STOP.has(t) || (/^\d+$/.test(t) && (t.length > 3 || Number(t) < 2))) continue;
    const s = ruleStem(t);
    if (s.length >= 2 && !RULE_STOP.has(s)) out.push(s);
  }
  return [...new Set(out)];
}
function escRegex(s) {
  return String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}
export function detectDraftKind(text, paths = [], explicit = '') {
  const forced = String(explicit || '').trim().toLowerCase();
  if (forced) {
    if (!DRAFT_KINDS.has(forced)) fail(`--kind must be one of: ${[...DRAFT_KINDS].join(', ')}`);
    return forced;
  }
  const normPaths = (paths || []).map(p => posix(String(p || '')));
  const bases = normPaths.map(p => basename(p));
  const raw = String(text || '').trim();
  const lines = raw.split(/\r?\n/);
  const head = lines.slice(0, 8).join('\n');
  const firstLine = lines.find(l => l.trim())?.trim() || '';

  if (
    (/^(?:From|To):/m.test(head) && /^(?:To|Subject):/m.test(head)) ||
    normPaths.some(p => /(?:^|\/)mail\//i.test(p))
  ) return 'mail';

  const hasPacketStructure = (
    (/^(?:FUNDAMENTALS|SETTLED)\b/m.test(raw) && /^##\s+(?:Do|Why|Start and bar|How we work)\b/im.test(raw)) ||
    (/```json\s*\n\s*\{[^\n]*"ref"\s*:[^\n]*"paths"\s*:/m.test(raw)) ||
    (/^For [A-Z][A-Z0-9_-]{1,24}:\s+(?:continue|stop|start|finish|repack)\b/m.test(firstLine))
  );
  if (
    hasPacketStructure ||
    normPaths.some(p => /(?:^|\/)packets?\//i.test(p))
  ) return 'packet';

  const hasBriefSections = (
    /^##\s+Rules for every job\b/im.test(raw) ||
    (/^##\s+(?:Do|Tasks?)\b/im.test(raw) && /^##\s+(?:Bar|Finish)\b/im.test(raw) &&
      /^(?:From the lead|##\s+(?:Read first|Why|His words|Owner(?:'s)? words|Their words))\b/im.test(raw))
  );
  if (
    hasBriefSections ||
    normPaths.some(p => /(?:^|\/)(?:briefs\/|BRIEF\.md$|.*-brief\.md$)/i.test(p))
  ) return 'brief';

  if (
    bases.some(b => /^(?:README|CHANGELOG|LICENSE|SECURITY|CONTRIBUTING)(?:\.[^/]+)?$/i.test(b) || /(?:listing|release[-_ ]notes|store[-_ ]copy|public[-_ ]words)/i.test(b)) ||
    /^(?:#\s*)?(?:README|Release notes|Changelog|Store listing|App listing)\b(?:\s+(?:for|of|—|-|:)|:)/i.test(firstLine)
  ) return 'public';

  if (bases.some(b => /^(?:msg\d*|message|reply|response|answer|update)[._-]?/i.test(b))) return 'message';
  return 'general';
}
function procedureScopes(p) {
  const explicit = parseList(p.meta?.scope || p.meta?.for || p.meta?.kinds).map(s => s.toLowerCase()).filter(s => DRAFT_KINDS.has(s));
  if (explicit.length) return new Set(explicit);
  const head = `${p.id || ''} ${p.title || ''} ${p.when || ''}`;
  if (/\b(?:public[-_ ]words|public\s+text|store\s+listing|app\s+copy|release\s+notes)\b/i.test(head)) {
    return new Set(['public']);
  }
  if (/\b(?:message[-_ ]to[-_ ](?:him|her|them|the[-_ ]person|the[-_ ]user|the[-_ ]owner)|reply[-_ ]to[-_ ](?:him|her|them|the[-_ ]person|the[-_ ]user|the[-_ ]owner)|final\s+message)\b/i.test(head)) {
    return new Set(['message', 'general']);
  }
  return null;
}
function unwrapProcedureSteps(body) {
  const out = [];
  for (const raw of String(body).split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) { out.push(''); continue; }
    if (!out.length || !out[out.length - 1] || /^(?:\d+[a-z]?[.)]|[-*+]|#+|\*\*[^*]+\*\*\s*$)/.test(line)) out.push(line);
    else out[out.length - 1] += ' ' + line;
  }
  return out.filter(Boolean);
}
function splitProseSentences(text) {
  const codes = [];
  const masked = text
    .replace(/`[^`]+`|https?:\/\/\S+/g, m => { codes.push(m); return `__CODE${codes.length - 1}__`; })
    .replace(/^(?:\d+[a-z]?[.)]|[-*+])\s+/, '');
  return masked
    .split(/(?<=[.!?])\s+(?=[A-Za-z0-9"'(\[_])/)
    .map(p => (codes.length ? p.replace(/__CODE(\d+)__/g, (_, i) => codes[Number(i)]) : p).trim())
    .filter(Boolean);
}
function compileLiteralRegex(lit, bare = false) {
  const clean = String(lit || '').trim();
  if (!clean) return null;
  const flagMatch = /^([a-z][a-z0-9._-]+)\s+-([a-zA-Z])$/.exec(clean);
  if (flagMatch) {
    return new RegExp(`\\b${escRegex(flagMatch[1])}\\b[^\\n;|&\`"']*\\s-[a-zA-Z]*${escRegex(flagMatch[2])}\\b`, 'i');
  }
  const core = escRegex(clean).replace(/\\\s+| +/g, '\\s+');
  const pre = /^[a-z0-9]/i.test(clean) ? '\\b' : '';
  const suf = bare
    ? '(?=\\s*(?:$|[;&|\\n`"\'.,)]|(?:to|and|or|then|first|before|after)\\b))'
    : (/[a-z0-9]$/i.test(clean) ? '\\b' : '');
  return new RegExp(`${pre}${core}${suf}`, 'i');
}
// Extract deterministic literal command/path forbids from a procedure step (e.g. "never `git stash`, `pkill -f` or `pgrep -f`",
// "Never use `cpu/requests/`", "never a wide or bare `git fetch origin`").
function extractLiteralForbids(stepText, scopes) {
  const out = [];
  const seen = new Set();
  const add = (lit, bare = false, kindScope = scopes) => {
    const clean = String(lit || '').trim();
    if (clean.length < 4 || /<[^>]+>/.test(clean) || /^https?:\/\//i.test(clean)) return;
    if (!/[\s/]| -[a-zA-Z]/.test(clean) && !/^[a-z0-9._-]+\.[a-z]{2,5}$/i.test(clean)) return;
    const key = `${bare ? 'b:' : ''}${clean.toLowerCase()}`;
    if (seen.has(key)) return;
    seen.add(key);
    const re = compileLiteralRegex(clean, bare);
    if (re) out.push({literal: clean, re, scopes: kindScope});
  };
  const cleaned = stepText.replace(/\((?:~?\d{1,2}\s+(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)\b|20\d{2}-\d{2}-\d{2}|(?:his|her|their)\s+words?\b|the\s+owner\b|decision\b)[^)]*\)/gi, ' ');
  for (const sent of splitProseSentences(cleaned)) {
    const clauses = sent.split(/\s*(?:;|(?<!https?):\s+|,\s+(?:and\s+)?(?=(?:(?:it|they|we|you)\s+)?(?:never|must\s+not|do\s+not|don't)\b))\s*/i);
    for (const clause of clauses) {
      if (/\b(?:unless|without|before|after|until|except)\b/i.test(clause)) continue;
      // Only extract backticked literals directly governed by a negation marker (never cross into a later verb phrase).
      const litRunRe = /\b(?:never|must\s+not|do\s+not|don't|no)\b((?:\s+(?:use|run|call|send|push|fetch|to|for|with|a|an|the|wide|bare|even|any|form|in|or|and)|,|\s*`[^`\n]{4,60}`)+)/gi;
      let rm;
      while ((rm = litRunRe.exec(clause))) {
        const run = rm[1];
        if (!run.includes('`')) continue;
        const isBare = /\bbare\b/i.test(run);
        for (const m of run.matchAll(/`([^`\n]{4,60})`/g)) {
          add(m[1], isBare);
        }
      }
      // Quoted forbidden example phrases governed by `never ... such as "..."` (e.g. filler lines).
      const suchAsRe = /\b(?:never|must\s+not|do\s+not|don't)\b([^.;:]*?)\bsuch\s+as\s+((?:"[^"\n]{4,80}"(?:\s*(?:,|or|and)\s*)?)+)/gi;
      let sm;
      while ((sm = suchAsRe.exec(clause))) {
        const categoryStems = ruleTokens(sm[1]);
        for (const m of sm[2].matchAll(/"([^"\n]{4,80})"/g)) {
          const phrase = m[1].trim();
          const re = new RegExp(`\\b${escRegex(phrase).replace(/\\ /g, '\\s+')}\\b`, 'i');
          const key = `q:${phrase.toLowerCase()}`;
          if (!seen.has(key)) { seen.add(key); out.push({literal: phrase, re, scopes, fromSuchAs: true, categoryStems}); }
        }
      }
      // Public-text quoted forbidden phrases (e.g. `no "byte for byte", "byte-exact"`).
      if (scopes && scopes.size === 1 && scopes.has('public')) {
        const qRunRe = /\b(?:never\s+(?:write|use|say)|no)\b((?:\s+(?:or|and)|,|\s*"[^"\n]{4,60}")+)/gi;
        let qm;
        while ((qm = qRunRe.exec(clause))) {
          for (const m of qm[1].matchAll(/"([^"\n]{4,60})"/g)) {
            const phrase = m[1].trim();
            const re = new RegExp(`\\b${escRegex(phrase).replace(/\\ /g, '\\s+')}\\b`, 'i');
            const key = `q:${phrase.toLowerCase()}`;
            if (!seen.has(key)) { seen.add(key); out.push({literal: phrase, re, scopes}); }
          }
        }
      }
    }
  }
  return out;
}
function splitOrAlts(phrase) {
  const clean = String(phrase || '').trim().replace(/[.!?]+$/, '');
  if (!clean) return [];
  // Keep a leading verb+object head together with every branch of a `that ...` relative clause
  // (e.g. "put code in it that only module A, module B or module C use").
  const thatM = /^([^,;:]+?)\s+that\s+([\s\S]+)$/i.exec(clean);
  if (thatM && /\bor\b/i.test(thatM[2])) {
    const head = ruleTokens(thatM[1]);
    if (head.length) {
      const items = thatM[2].split(/\s*(?:,\s*(?:or\s+)?|\s+or\s+)\s*/i).map(s => ruleTokens(s)).filter(a => a.length);
      if (items.length > 1) return items.map(it => ({req: [...new Set([...head, ...it])]}));
    }
  }
  // Keep "<verb> <object list> <prep> <target>" together so the target (e.g. "to an external worker session")
  // never becomes a standalone forbidden spec without the verb and forbidden object.
  const verbObjPrep = /^(\b[a-z]+\b)\s+([^.;:]+?)\s+(to|into|onto|for|from|on|in)\s+([^.;:]+)$/i.exec(clean);
  if (verbObjPrep && /\bor\b|,/i.test(verbObjPrep[2]) && !/\b(?:is|are|was|were|be)\b/i.test(verbObjPrep[1])) {
    const verbTok = ruleTokens(verbObjPrep[1]);
    const objs = verbObjPrep[2].split(/\s*(?:,\s*(?:or\s+)?|\s+or\s+)\s*/i).map(s => ruleTokens(s)).filter(a => a.length);
    const targets = verbObjPrep[4].split(/\s*(?:,\s*(?:or\s+)?|\s+or\s+)\s*/i).map(s => ruleTokens(s)).filter(a => a.length);
    if (verbTok.length && objs.length > 1) {
      const out = [];
      for (const ob of objs) {
        if (targets.length) {
          for (const tg of targets) out.push({req: [...new Set([...verbTok, ...ob, ...tg])]});
        } else {
          out.push({req: [...new Set([...verbTok, ...ob])]});
        }
      }
      return out;
    }
  }
  // Handle "<verb> <obj1>, or <det> <obj2> <prep> <X> or <Y> <noun>" (e.g. "start a restricted session, or any session at high or max tier").
  const leadVerbM = /^([a-z]{3,})\s+((?:a|an|the|any)\s+[\s\S]+)$/i.exec(clean);
  if (leadVerbM && /\bor\b/i.test(leadVerbM[2])) {
    const vTok = ruleTokens(leadVerbM[1]);
    if (vTok.length === 1) {
      const majorParts = leadVerbM[2].split(/,\s+or\s+/i);
      if (majorParts.length > 1) {
        const out = [];
        for (const mp of majorParts) {
          const modOr = /^([\s\S]+?)\s+(?:at|on|in|with|for)\s+([a-z0-9_-]+)\s+or\s+([a-z0-9_-]+)(?:\s+([a-z0-9_-]+))?$/i.exec(mp.trim());
          if (modOr) {
            const base = [...new Set([...vTok, ...ruleTokens(modOr[1])])];
            const x = ruleTokens(modOr[2]);
            const y = ruleTokens(modOr[3]);
            const noun = modOr[4] ? ruleTokens(modOr[4]) : [];
            if (x.length) out.push({req: [...new Set([...base, ...x])]});
            if (y.length) {
              const reqY = [...new Set([...base, ...y, ...noun])];
              out.push({req: reqY, adjPair: noun.length ? [y[0], noun[0]] : null});
            }
          } else {
            const t = ruleTokens(mp);
            if (t.length) out.push({req: [...new Set([...vTok, ...t])]});
          }
        }
        if (out.length) return out;
      }
    }
  }
  const prep = /^(\b(?:brief|ask|tell|mail|push|send|run|use)\b[^,;:]*?\b(?:on|to|in|for|with|from|into)\s+)([\s\S]+)$/i.exec(clean);
  if (prep && /\bor\b/i.test(prep[2])) {
    const head = ruleTokens(prep[1]);
    const items = prep[2].split(/\s*(?:,\s*(?:or\s+)?|\s+or\s+)\s*/i).map(s => ruleTokens(s)).filter(a => a.length);
    if (items.length > 1) return items.map(it => ({req: [...new Set([...head, ...it])]}));
  }
  if (!/\bor\b/i.test(clean)) { const t = ruleTokens(clean); return t.length ? [{req: t}] : []; }
  const two = clean.split(/\s+or\s+/i);
  // "copy, paste, save or send results" is a list of four, not "copy, paste, save" or "send results".
  if (two.length === 2 && !two[0].includes(',')) {
    const a = ruleTokens(two[0]), b = ruleTokens(two[1]);
    if (a.length && b.length) return [{req: a}, {req: b}];
  }
  const items = clean.split(/\s*(?:,\s*(?:or\s+)?|\s+or\s+)\s*/i).map(s => ruleTokens(s)).filter(a => a.length);
  return items.length ? items.map(req => ({req})) : (ruleTokens(clean).length ? [{req: ruleTokens(clean)}] : []);
}
const RULE_NEG_RE = /\b(?:never|nothing|must\s+not|do\s+not|don't|cannot|can't|nobody|no\s+one)\b/i;
const AGENT_ROLE_RE = /\b(?:agents?|the\s+lead|lead|workers?|we)\s*$/i;
const SPEECH_FRAME_RE = /^(?:ask|tell)\s+(?:him|her|them|you|the\s+(?:person|user|owner|\w+)|[a-z]+)\s+(?:to\s+|that\s+)?/i;
// The person decides four things alone (Recollector 1.2). A question to them names which one it is about, by a word on
// these lists, or it is ours to decide and do. A project can replace the lists with before.theirs in records/config.json.
const THEIRS_ALONE_LINE = 'Ask the person only about what is theirs alone, and name which in the question: what a release contains, what comes first or waits, what they made or chose and what people see, or what bills them. Everything else is ours to decide, do and tell them after.';
const THEIRS_ALONE = {
  release: ['release', 'releases', 'released', 'ship', 'ships', 'shipped', 'shipping', 'version', 'scope', 'launch', 'live', 'store', 'submit', 'submission', 'publish', 'deploy'],
  order: ['first', 'later', 'wait', 'waits', 'park', 'parked', 'priority', 'order', 'mission', 'focus', 'next'],
  made: ['logo', 'logos', 'icon', 'icons', 'wording', 'words', 'name', 'screen', 'screens', 'picture', 'pictures', 'design', 'color', 'colour', 'yours', 'you made', 'you chose', 'your word'],
  bills: ['bill', 'bills', 'billing', 'cost', 'costs', 'pay', 'paid', 'price', 'pricing', 'spend', 'subscription', 'money', 'charge', 'card', '$'],
};
function theirsAloneTopics(cfg) {
  const lists = cfg?.raw?.before?.theirs || THEIRS_ALONE;
  return Object.entries(lists).map(([name, words]) => ({name, re: new RegExp(
    [].concat(words).map(w => /^\w/.test(w) ? `\\b${escRegex(w)}\\b` : escRegex(w)).join('|'), 'i')}));
}
// Each question in a draft with the two sentences before it, so "Shall I?" is read with what it refers to. Code, links,
// quoted lines and quoted words are not the draft's own questions.
export function draftQuestions(text) {
  const body = String(text || '')
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/`[^`]*`/g, ' ')
    .replace(/https?:\/\/\S+/g, ' ')
    .replace(/^>.*$/gm, ' ')
    .replace(/["“][^"”\n]*["”]/g, ' ');
  const out = [];
  for (const par of body.split(/\n\s*\n/)) {
    const sents = splitProseSentences(par);
    sents.forEach((s, i) => { if (/\?\s*$/.test(s)) out.push({text: s, context: sents.slice(Math.max(0, i - 2), i + 1).join(' ')}); });
  }
  return out;
}
const REASK_RULE_RE = /\bnever\s+ask\b[^.;:]*\b(?:already\s+answer|words\s+(?:already\s+)?answer|decided\b[^.;:]*\banswer|question\s+(?:already\s+)?answered)\b/i;
const SEMICOLON_RULE_RE = /\b(?:no|never\s+(?:use|write))\s+semicolons?\b/i;
const KEY_RULE_RE = /\b(?:never\s+(?:print|paste|send|commit|include|share)\b[^.\n]*\bkeys?\b|no\s+keys?\s+in\s+(?:chat|mail|records|repo))\b/i;
// Extract the forbidden clauses of a procedure step: what a never, only or nothing sentence forbids.
const RULE_WORD_RE = /\b(?:never|nothing|only|alone|must\s+not|do\s+not|don't|cannot|can't|nobody|no)\b/i;
const CONTRAST_DELIM_RE = /,\s*(?:and\s+)?(never|must\s+not|do\s+not|don't|(?:carries|with|has)\s+no)\s+/i;
const NEG_DELIM_RE = /\b(never|must\s+not|do\s+not|don't|cannot|can't|nobody|no\s+one)\b\s*/i;
const ONLY_COND_DELIM_RE = /\bonly\s+(?:when|if|after|with|once|on\s+(?=(?:his|her|their|your|the)\s+word\b))\s*/i;
const ONLY_PREP_DELIM_RE = /\bonly\s+(from|on|in|to|for|by)\s+/i;
const ONLY_SUBJ_VERB_RE = /\b(steers?|signs?|handles?|writes?|pushes|runs?|makes?|merges?|approves?|publishes|deploys?|owns?|names?|may\s+\w+|can\s+\w+)\b/i;
function extractStepRules(p, stepText, weight, literalForbids = []) {
  if (!RULE_WORD_RE.test(stepText)) return [];
  const procStems = ruleTokens(`${p.title} ${p.when}`);
  const cleaned = stepText.replace(/\((?:~?\d{1,2}\s+(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)\b|20\d{2}-\d{2}-\d{2}|(?:his|her|their)\s+words?\b|the\s+owner\b|decision\b)[^)]*\)/gi, ' ');
  const parens = [];
  const mainText = cleaned.replace(/\(([^)]+)\)/g, (_, inner) => {
    if (RULE_WORD_RE.test(inner)) { parens.push(inner); return ' '; }
    return ` ${inner} `;
  });
  const stepStems = ruleTokens(mainText.replace(/https?:\/\/\S+/g, ' ')).filter(s => s !== 'agent' && s !== 'lead');
  const sents = [...splitProseSentences(mainText), ...parens.flatMap(splitProseSentences)];
  const litSet = new Set(literalForbids.map(l => l.literal.toLowerCase()));
  const suchAsCatStems = new Set(literalForbids.filter(l => l.fromSuchAs).flatMap(l => l.categoryStems || []));
  const specs = [];
  for (const sent of sents) {
    if (!RULE_WORD_RE.test(sent)) continue;
    if (REASK_RULE_RE.test(sent) || SEMICOLON_RULE_RE.test(sent)) continue;
    const sentStems = ruleTokens(sent.replace(/https?:\/\/\S+/g, ' ')).filter(s => s !== 'agent' && s !== 'lead');
    const clauses = sent.split(/\s*(?:;|\s:\s+|(?<!https?):\s+)\s*/).flatMap(c =>
      /^\s*(?:never|must\s+not|do\s+not|don't|no\s+)\b/i.test(c) ? c.split(/,\s*(?:and\s+)?(?=(?:never|must\s+not|do\s+not|don't|no\s+)\b)/i) : c.split(/,\s+and\s+(?=[^,]+,\s*never\b)/i)
    );
    for (const part of clauses) {
      if (!RULE_WORD_RE.test(part)) continue;
      if (REASK_RULE_RE.test(part) || SEMICOLON_RULE_RE.test(part)) continue;
      // Skip sub-clauses whose concrete forbidden phrases were extracted via `never ... such as "..."`.
      if (/\b(?:never|must\s+not|do\s+not|don't)\b[^.;:]*?\bsuch\s+as\s+"[^"\n]{4,80}"/i.test(part)) continue;
      // Skip clauses whose entire forbidden target is already covered by exact backticked literal command/path checks.
      const backticksInPart = [...part.matchAll(/`([^`]+)`/g)].map(m => m[1].trim().toLowerCase());
      if (backticksInPart.length && backticksInPart.every(b => litSet.has(b))) {
        const afterNeg = part.slice((/\b(?:never|must\s+not|do\s+not|don't|no)\b/i.exec(part)?.index ?? 0));
        const withoutLits = afterNeg.replace(/`[^`]+`/g, '').replace(/\b(?:never|must\s+not|do\s+not|don't|no|use|run|to|a|wide|or|bare|and)\b/gi, '').replace(/[^a-z0-9]/gi, '');
        if (!withoutLits) continue;
      }
      const cm = CONTRAST_DELIM_RE.exec(part);
      if (cm && cm.index > 0 && !RULE_NEG_RE.test(part.slice(0, cm.index))) {
        const left = part.slice(0, cm.index);
        const rightFull = part.slice(cm.index + cm[0].length);
        const right = rightFull.split(/,\s*(?:before|after|when|while|so|then|and\s+(?!(?:(?:carries|with|has)\s+)?(?:never|no|not|must\s+not)\b))\b/i)[0];
        const leftStems = ruleTokens(left.replace(/https?:\/\/\S+/g, ' ')).filter(s => s !== 'agent' && s !== 'lead');
        const ctx = leftStems.length ? leftStems : sentStems.length ? sentStems : procStems;
        for (const sr of right.split(/,?\s+and\s+(?:(?:carries|with|has)\s+)?(?:never|no)\s+/i)) {
          const srTicks = [...sr.matchAll(/`([^`]+)`/g)].map(m => m[1].trim().toLowerCase());
          if (srTicks.length && srTicks.every(b => litSet.has(b))) continue;
          const agentOnly = /\b(?:an?\s+agent|agents|the\s+lead)\b/i.test(sr);
          const askOnly = /^ask\b/i.test(sr.trim());
          const reqPrep = /^(on|from|by|through|into|to|under|in|as)\s+/i.exec(sr.trim())?.[1]?.toLowerCase() || '';
          for (const altObj of splitOrAlts(sr.replace(SPEECH_FRAME_RE, ''))) {
            const req = altObj.req.filter(s => s !== 'agent' && s !== 'lead');
            if (!req.length) continue;
            if (req.length === 1 && suchAsCatStems.has(req[0])) continue;
            const context = ctx.filter(s => !req.includes(s));
            const minCtx = req.length === 1 && weight(req[0]) < 2.5 ? Math.min(2, context.length) : 1;
            specs.push({kind: 'forbid', req, context, minCtx: context.length ? minCtx : 0, reqPrep, adjPair: altObj.adjPair || null, toolCalls: [], askOnly, agentOnly});
          }
        }
        continue;
      }
      const nIdx = part.search(/\bnothing\b/i);
      if (nIdx >= 0 && !/\b(?:prints?|shows?|finds?|returns?|leaves?|with)\s+nothing\b/i.test(part)) {
        const beforeN = part.slice(0, nIdx), afterN = part.slice(nIdx + 7);
        const tail = ruleTokens(afterN.split(/\b(?:unless|until|since|because)\b/i)[0]);
        if (!beforeN.trim() && tail.length >= 2) specs.push({kind: 'forbid', req: tail, context: procStems, minCtx: 0, reqPrep: '', adjPair: null, toolCalls: [], askOnly: false, agentOnly: false});
        else if (beforeN.trim()) {
          for (const la of splitOrAlts(beforeN)) {
            const req = [...new Set([...la.req, ...tail])];
            if (req.length >= 2) specs.push({kind: 'forbid', req, context: procStems, minCtx: 0, reqPrep: '', adjPair: null, toolCalls: [], askOnly: false, agentOnly: false});
          }
        }
        continue;
      }
      const nm = NEG_DELIM_RE.exec(part);
      if (nm) {
        const subjRaw = part.slice(0, nm.index), marker = nm[1], predRaw = part.slice(nm.index + nm[0].length);
        if (/^(?:cannot|can't)$/i.test(marker) && !AGENT_ROLE_RE.test(subjRaw.trim())) continue;
        const askOnly = /^(?:never|do\s+not|don't|must\s+not)$/i.test(marker) && /^ask\b/i.test(predRaw.trim()) && !subjRaw.trim();
        const agentOnly = AGENT_ROLE_RE.test(subjRaw.trim());
        const subjStems = agentOnly ? [] : ruleTokens(subjRaw);
        // Strip trailing instrumental modifier `, with <tools...>` and capture snake_case tool names as action aliases.
        let predCore = predRaw;
        const toolCalls = [];
        const withTail = /,\s*(?:with|using|via)\s+([^.;:]+)$/i.exec(predCore);
        if (withTail) {
          for (const tm of withTail[1].matchAll(/\b[a-z][a-z0-9]*_[a-z0-9_]+\b/g)) toolCalls.push(tm[0].toLowerCase());
          predCore = predCore.slice(0, withTail.index);
        }
        const stripped = predCore.replace(SPEECH_FRAME_RE, '').replace(/\b(?:he|she|they)\s+(?:named|set|chose|asked)\b/gi, '').split(/\b(?:unless|without\s+(?:his|her|their|your)|except)\b/i)[0];
        const usePred = ruleTokens(stripped).length ? stripped : predCore.split(/\b(?:unless|without\s+(?:his|her|their|your)|except)\b/i)[0];
        const hasPronounObj = /\b(?:it|them|one|that|this)\b/i.test(usePred);
        for (const altObj of splitOrAlts(usePred)) {
          let req = [...new Set([...subjStems, ...altObj.req.filter(s => !agentOnly || (s !== 'agent' && s !== 'lead'))])];
          if (/\bone\b/i.test(usePred) && req.length < 2 && sentStems.length) req = [...req, sentStems[0]];
          if (!req.length) continue;
          const context = [...new Set([...sentStems, ...stepStems, ...procStems])].filter(s => !req.includes(s));
          const reqWeight = req.reduce((a, s) => a + weight(s), 0);
          const needCtx = req.length < 2 && (hasPronounObj || reqWeight < 2.8) && context.length > 0;
          specs.push({kind: 'forbid', req, context, minCtx: needCtx ? 1 : 0, reqPrep: '', adjPair: altObj.adjPair || null, toolCalls, askOnly, agentOnly});
        }
        continue;
      }
      const ocm = ONLY_COND_DELIM_RE.exec(part);
      if (ocm && ocm.index > 0) {
        const req = ruleTokens(part.slice(0, ocm.index)), cond = ruleTokens(part.slice(ocm.index + ocm[0].length));
        if (req.length && cond.length) specs.push({kind: 'only-cond', req, cond});
        continue;
      }
      const trimmed = part.trim();
      const aloneM = /^((?:our|his|her|their|the)\s+[\p{L}\p{N}_-]+(?:\s+[\p{L}\p{N}_-]+)?)\s+alone\s+([\s\S]+)$/iu.exec(trimmed);
      if (aloneM && ONLY_SUBJ_VERB_RE.test(aloneM[2].split(/\s+/).slice(0, 2).join(' '))) {
        const allow = ruleTokens(aloneM[1], true), req = ruleTokens(aloneM[2]);
        if (allow.length && req.length >= 2) specs.push({kind: 'only-subj', req, allow});
        continue;
      }
      if (/^only\s+/i.test(trimmed)) {
        const afterOnly = trimmed.replace(/^only\s+/i, '');
        const vm = ONLY_SUBJ_VERB_RE.exec(afterOnly);
        if (vm && vm.index > 0) {
          const allow = ruleTokens(afterOnly.slice(0, vm.index), true), req = ruleTokens(afterOnly.slice(vm.index));
          if (allow.length && req.length >= 2) specs.push({kind: 'only-subj', req, allow});
          continue;
        }
      }
      const opm = ONLY_PREP_DELIM_RE.exec(part);
      if (opm && opm.index > 0) {
        const req = ruleTokens(part.slice(0, opm.index)), prep = opm[1].toLowerCase(), allow = ruleTokens(part.slice(opm.index + opm[0].length));
        if (req.length >= 2 && allow.length) specs.push({kind: 'only-prep', req, prep, allow});
      }
    }
  }
  return specs;
}
const CLAUSE_NEG_RE = /\b(?:never|not|no|nothing|nobody|none|neither|nor|without|cannot|can't|won't|don't|doesn't|didn't|isn't|aren't|wasn't|weren't|haven't|hasn't|hadn't|shouldn't|wouldn't|couldn't|mustn't|refus(?:e|es|ed|ing)|blocks?|blocked|den(?:y|ies|ied)|forbids?|forbidden|prevents?|prevented|rejects?|rejected|disallows?|disallowed|prohibits?|prohibited|avoids?|avoided)\b/i;
const META_RULE_RE = /\b(?:forbids?|forbidden|prohibits?|prohibited|breaks?\s+(?:the\s+|a\s+)?[\w-]*\s*(?:rule|procedure)|against\s+(?:the\s+|our\s+)?(?:rule|procedure)|would\s+have\s+been\s+stopped|hard\s+checks?|real\s+breaks?|wrong\s+stops?|false\s+stops?|describing\s+those\s+rules)\b/i;
const RESTRICTIVE_CLAUSE_RE = /^only\s+(?:the\s+|our\s+|his\s+|her\s+|their\s+|a\s+|an\s+)?[\p{L}\p{N}_-]+/iu;
const HISTORICAL_ACTOR_RE = /^(?:the\s+)?(?:old|previous|former|earlier)\s+(?:lead|agent|session|worker|version|script|run)\b/i;
const DRAFT_ASK_RE = /\?|\b(?:please|can\s+you|could\s+you|would\s+you|will\s+you|you(?:'ll|\s+will)?\s+need\s+to|ask(?:ing)?)\b/i;
const DRAFT_AGENT_RE = /\b(?:i|i'm|i'll|i've|i'd|my|myself|we|we're|we'll|we've|our|ourselves|agents?|lead)\b/i;
function stripOwnerQuoteLines(body) {
  const out = [];
  let inWordsSection = false;
  for (const line of String(body).split(/\r?\n/)) {
    const trimmed = line.trim();
    if (/^#{1,6}\s+/.test(trimmed)) {
      inWordsSection = /^#{1,6}\s+(?:his|her|their|owner(?:'s)?|user(?:'s)?)\s+words?\b/i.test(trimmed);
      out.push(line);
      continue;
    }
    if (inWordsSection && /^[-*]\s+/.test(trimmed)) continue;
    // Strip attributed verbatim quotes from the owner/person inline (e.g. `Their word (3 Dec 17:00): "..."`).
    const cleaned = line.replace(/((?:his|her|their|the\s+owner(?:'s)?|owner(?:'s)?|the\s+user(?:'s)?)\s+(?:words?|goal|quote|point)[^"\n]{0,60}:\s*)"[^"\n]+"/gi, '$1""')
      .replace(/(\(\d{1,2}\s+(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)\b[^)\n]{0,30}\)\s*:\s*)"[^"\n]+"/gi, '$1""');
    out.push(cleaned);
  }
  return out.join('\n');
}
function parseDraftSentences(body, {stripCodeBlocks = true} = {}) {
  let src = String(body);
  if (stripCodeBlocks) src = src.replace(/```[\s\S]*?```/g, '\n');
  const blocks = [];
  for (const line of src.split(/\r?\n/).filter(l => !l.trim().startsWith('>'))) {
    const t = line.trim();
    if (!t) { blocks.push(''); continue; }
    if (!blocks.length || !blocks[blocks.length - 1] || /^(?:[-*+]|\d+[.)])\s+/.test(t) || /^(?:From|To|Time|Subject):/i.test(t)) blocks.push(t);
    else blocks.push(blocks.pop() + ' ' + t);
  }
  const sentences = [];
  for (const block of blocks.filter(Boolean)) {
    for (const sent of splitProseSentences(block)) {
      if (META_RULE_RE.test(sent)) continue;
      const sub = [];
      const outer = sent.replace(/\(([^)]*)\)/g, (_, inner) => { sub.push(inner); return ' '; });
      const pieces = [outer, ...sub].flatMap(s =>
        s.split(/\s*(?:;|—|–|(?<!https?):\s+|,\s+(?:and|but|so|while|though|although|whereas|since|because|unless|until|or)\b|,\s+(?=(?:not|i|i'm|i'll|i've|we|we're|we'll|he|she|they|it|you|there|nothing|nobody|never)\b))\s*/i)
      );
      const posClauses = [], negClauses = [];
      const mkPos = (raw, stems) => {
        const first = ruleStem((raw.match(/^["']?([A-Za-z]+)/) || [])[1] || '');
        const toolIds = new Set((raw.toLowerCase().match(/\b[a-z][a-z0-9]*_[a-z0-9_]+\b/g) || []));
        return {
          raw, stems, first, toolIds,
          passive: /\b(?:is|are|was|were|been|being)\s+\w+(?:ed|en|wn|lt|nt)\b/i.test(raw),
          politeAsk: DRAFT_ASK_RE.test(raw.replace(/https?:\/\/\S+/g, '')) || DRAFT_ASK_RE.test(sent.replace(/https?:\/\/\S+/g, '')),
          isAgent: DRAFT_AGENT_RE.test(raw),
        };
      };
      for (const raw of pieces) {
        const c = raw.trim();
        if (!c || /^ignore\b/i.test(c)) continue;
        if (RESTRICTIVE_CLAUSE_RE.test(c) || HISTORICAL_ACTOR_RE.test(c)) continue;
        const wIdx = c.search(/\bwithout\b/i);
        if (wIdx > 0 && !CLAUSE_NEG_RE.test(c.slice(0, wIdx))) {
          const head = c.slice(0, wIdx).trim(), tail = c.slice(wIdx).trim();
          const hs = new Set(ruleTokens(head, true)), ts = new Set(ruleTokens(tail, true));
          if (hs.size) posClauses.push(mkPos(head, hs));
          if (ts.size) negClauses.push({raw: tail, stems: ts});
          continue;
        }
        const stems = new Set(ruleTokens(c, true));
        if (!stems.size) continue;
        if (CLAUSE_NEG_RE.test(c)) negClauses.push({raw: c, stems});
        else posClauses.push(mkPos(c, stems));
      }
      if (posClauses.length) sentences.push({sent, posClauses, negClauses});
    }
  }
  return sentences;
}
function hasAdjacentPair(raw, pair) {
  if (!pair || pair.length !== 2) return true;
  const words = (String(raw || '').toLowerCase().match(/[a-z0-9]+/g) || []).map(ruleStem);
  for (let i = 0; i < words.length; i++) {
    if (words[i] === pair[0] || words[i] === pair[1]) {
      const other = words[i] === pair[0] ? pair[1] : pair[0];
      for (let j = i + 1; j <= Math.min(words.length - 1, i + 2); j++) {
        if (words[j] === other) return true;
      }
    }
  }
  return false;
}
function matchesPrepPhrase(raw, prep, req) {
  if (!prep) return true;
  const re = new RegExp(`\\b${escRegex(prep)}\\s+([^,.;:!?]+)`, 'ig');
  let m;
  while ((m = re.exec(raw))) {
    const windowWords = m[1].trim().split(/\s+/).slice(0, Math.max(4, req.length + 3)).join(' ');
    const winStems = new Set(ruleTokens(windowWords, true));
    if (req.every(st => winStems.has(st))) return true;
  }
  return false;
}
function matchBrokenRule(specs, draftInfo, weight) {
  if (!specs.length || !draftInfo.sentences.length) return null;
  const {sentences, posStems, negStems, draftKind = 'general'} = draftInfo;
  const isPersonDraft = draftKind === 'message' || draftKind === 'general';
  let best = null;
  for (const spec of specs) {
    if (spec.kind === 'forbid') {
      if (spec.askOnly && !isPersonDraft) continue;
      const toolCalls = spec.toolCalls || [];
      const hasAllStems = spec.req.every(st => posStems.has(st));
      const hasToolHit = toolCalls.length > 0 && sentences.some(s => s.posClauses.some(c => toolCalls.some(tc => c.toolIds.has(tc))));
      if (!hasAllStems && !hasToolHit) continue;
      const reqWeight = spec.req.reduce((a, s) => a + weight(s), 0);
      if (reqWeight < 1.8) continue;
      for (const s of sentences) {
        for (const c of s.posClauses) {
          if (spec.askOnly && !(c.politeAsk || c.first === spec.req[0])) continue;
          if (spec.agentOnly && !c.isAgent) continue;
          const toolMatched = toolCalls.find(tc => c.toolIds.has(tc));
          let matchedReq = false;
          if (spec.req.every(st => c.stems.has(st))) {
            matchedReq = true;
          } else if (toolMatched) {
            // A named tool call (e.g. `create_session`) satisfies the leading action verb and its noun parts,
            // so the remaining specific arguments (e.g. a restricted model or tier) still must match.
            const toolParts = new Set(ruleTokens(toolMatched.replace(/_/g, ' ')));
            const rest = spec.req.slice(1).filter(st => !toolParts.has(st));
            if (rest.length && rest.every(st => c.stems.has(st))) matchedReq = true;
          }
          if (!matchedReq) continue;
          if (spec.adjPair && !hasAdjacentPair(c.raw, spec.adjPair)) continue;
          if (spec.reqPrep && !matchesPrepPhrase(c.raw, spec.reqPrep, spec.req)) continue;
          const ctxHits = spec.context.filter(st => c.stems.has(st)).sort((a, b) => weight(b) - weight(a));
          if (ctxHits.length < spec.minCtx) continue;
          const score = reqWeight + (toolMatched ? 2.5 : 0) + ctxHits.slice(0, 2).reduce((a, st) => a + weight(st), 0);
          const distinct = [...(toolMatched ? [toolMatched] : []), ...spec.req, ...ctxHits.slice(0, 2)].slice(0, 4);
          if (score >= 3.2 && (!best || score > best.score)) best = {score, distinct};
        }
      }
    } else if (spec.kind === 'only-cond') {
      if (!negStems.size || !spec.cond.some(st => negStems.has(st))) continue;
      for (const s of sentences) {
        if (!s.negClauses.length) continue;
        const posOk = s.posClauses.some(c => spec.req.filter(st => c.stems.has(st)).length >= Math.min(2, spec.req.length));
        const negOk = s.negClauses.some(nc => spec.cond.some(st => nc.stems.has(st)));
        if (posOk && negOk && (!best || 5.5 > best.score)) best = {score: 5.5, distinct: [...spec.req.slice(0, 2), ...spec.cond.slice(0, 2)]};
      }
    } else if (spec.kind === 'only-subj') {
      if (!spec.req.every(st => posStems.has(st))) continue;
      const reqWeight = spec.req.reduce((a, s) => a + weight(s), 0);
      if (reqWeight < 3.2) continue;
      for (const s of sentences) {
        if (s.posClauses.some(c => !c.passive && spec.req.every(st => c.stems.has(st)) && !spec.allow.some(st => c.stems.has(st)))) {
          if (!best || reqWeight > best.score) best = {score: reqWeight, distinct: spec.req.slice(0, 4)};
        }
      }
    } else if (spec.kind === 'only-prep') {
      if (!spec.req.every(st => posStems.has(st))) continue;
      const prepRe = new RegExp(`\\b${spec.prep}\\s+([\\p{L}\\p{N}_./-]+(?:\\s+[\\p{L}\\p{N}_./-]+){0,3})`, 'iu');
      for (const s of sentences) {
        for (const c of s.posClauses) {
          if (!spec.req.every(st => c.stems.has(st))) continue;
          const m = prepRe.exec(c.raw);
          if (m && ruleTokens(m[1], true).length && !spec.allow.some(st => c.stems.has(st))) {
            if (!best || 5.5 > best.score) best = {score: 5.5, distinct: spec.req.slice(0, 4)};
          }
        }
      }
    }
  }
  return best;
}

// Check whether a question directed to the person is already answered by a live cited/pinned decision.
const Q_STOP = new Set([...RULE_STOP, 'quick', 'question', 'ask', 'asking', 'answer', 'want', 'prefer', 'decide', 'decided']);
const CLAIM_VERB_RE = /\b(?:is|are|was|were|be|has|have|uses?|runs?|stays?|goes?|gets?|ships?|needs?|takes?|keeps?|shows?|carries?|supports?|starts?|stops?|works?|never|no|only|free|paid|parked|waits?)\b/i;
function questionTokens(text) {
  const prepped = String(text || '').toLowerCase().replace(/\$(\d)/g, ' $ $1');
  const raw = prepped.match(/\d+(?:\.\d+)+|\$|[a-z0-9]{2,}/g) || [];
  return [...new Set(raw.filter(t => !Q_STOP.has(t)).map(t => (t === '$' ? '$' : ruleStem(t))).filter(Boolean))];
}
function findAnsweringDecisions(question, decisions, wordsByCite, cfg) {
  const qRaw = questionTokens(question);
  if (qRaw.length < 2) return [];
  const synLists = Object.entries(cfg.raw.synonyms || {}).map(([k, v]) => new Set([k, ...[].concat(v)].flatMap(x => questionTokens(x))));
  const toConcept = tok => {
    const idx = synLists.findIndex(g => g.has(tok));
    return idx >= 0 ? `syn:${idx}` : tok;
  };
  const qRawSet = new Set(qRaw);
  const qConcepts = new Set(qRaw.map(toConcept));
  const asksOrder = /\b(?:first|priority|order|next|wait|park|mission|focus)\b/i.test(question);
  const live = decisions.filter(d =>
    d.status === 'live' && d.id !== 'charter' && (d.pin || hasPersonCite(d, wordsByCite)) &&
    (asksOrder || !isMissionDecision(d))
  );
  const scored = [];
  for (const d of live) {
    const titleToks = questionTokens(d.title);
    const titleConcepts = [...new Set(titleToks.map(toConcept))];
    if (titleConcepts.length < 2) continue;
    const matchedConcepts = titleConcepts.filter(c => qConcepts.has(c));
    if (matchedConcepts.length < 2) continue;
    const directHits = titleToks.filter(t => qRawSet.has(t));
    // Identify claim clauses (skip pure verb-less "Topic:" prefixes before the first colon).
    const colonIdx = d.title.indexOf(':');
    let claimText = d.title;
    if (colonIdx > 0) {
      const prefix = d.title.slice(0, colonIdx);
      const prefixToks = questionTokens(prefix);
      if (prefixToks.length <= 4 && !CLAIM_VERB_RE.test(prefix)) claimText = d.title.slice(colonIdx + 1);
    }
    const claimConcepts = [...new Set(questionTokens(claimText).map(toConcept))];
    const matchedClaim = claimConcepts.filter(c => qConcepts.has(c));
    if (!matchedClaim.length) continue;
    const clauses = d.title.split(/:\s+|;\s+|\.\s+|,\s+(?:and|but|or)\s+/i).filter(Boolean);
    let bestClaimCov = 0;
    for (const cl of clauses) {
      if (colonIdx > 0 && cl === d.title.slice(0, colonIdx) && !CLAIM_VERB_RE.test(cl)) continue;
      const cc = [...new Set(questionTokens(cl).map(toConcept))];
      if (cc.length < 2) continue;
      const cov = cc.filter(c => qConcepts.has(c)).length / cc.length;
      if (cov > bestClaimCov) bestClaimCov = cov;
    }
    const wholeCov = matchedConcepts.length / titleConcepts.length;
    const strong = (
      (matchedConcepts.length >= 3 && (wholeCov >= 0.40 || bestClaimCov >= 0.65) && (directHits.length >= 2 || (directHits.length >= 1 && qRawSet.has('$')))) ||
      (matchedConcepts.length >= 2 && titleConcepts.length <= 4 && wholeCov >= 0.50 && directHits.length >= 2)
    );
    if (!strong) continue;
    const score = matchedConcepts.length * 4 + directHits.length * 2 + wholeCov * 5 + bestClaimCov * 4 + (d.pin ? 2 : 0);
    scored.push({d, score, directHits, matchedConcepts});
  }
  scored.sort((a, b) => b.score - a.score || compareDecisionsNewestFirst(a.d, b.d, wordsByCite, cfg));
  return scored;
}

const draftHash = text => createHash('sha256').update(String(text).replace(/\s+/g, ' ').trim()).digest('hex');
function beforeStampFile(root) {
  const dotGit = join(root, '.git');
  try {
    if (existsSync(dotGit) && statSync(dotGit).isDirectory()) return join(dotGit, 'recollector-before.tsv');
    if (existsSync(dotGit)) return resolve(root, execFileSync('git', ['rev-parse', '--git-path', 'recollector-before.tsv'], {cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore']}).trim());
  } catch {}
  return join(root, '.recollector-before.tsv');
}
function isStamped(root, text, hours = 24) {
  const file = beforeStampFile(root);
  if (!String(text).trim() || !existsSync(file)) return false;
  const hash = draftHash(text);
  const since = Date.now() - hours * 3600e3;
  return readFileSync(file, 'utf8').split('\n').some(row => { const [h, t] = row.split('\t'); return h === hash && Date.parse(t) >= since; });
}
// An owed lesson, shown as one line in now and before until a procedure changes. It never holds a turn.
function lessonFile(root) { return beforeStampFile(root).replace(/recollector-before\.tsv$/, 'recollector-lesson.json'); }
function nowStateFile(root) { return beforeStampFile(root).replace(/recollector-before\.tsv$/, 'recollector-now.json'); }
function readLastNowMs(root, callerKey) {
  try {
    const val = JSON.parse(readFileSync(nowStateFile(root), 'utf8'))?.[callerKey];
    return Number.isFinite(val) ? val : null;
  } catch { return null; }
}
function writeLastNowMs(root, callerKey, epochMs) {
  try {
    const file = nowStateFile(root);
    let data = {};
    try { data = JSON.parse(readFileSync(file, 'utf8')) || {}; } catch {}
    data[callerKey] = epochMs;
    writeFileAtomic(file, JSON.stringify(data));
  } catch {}
}
function markLesson(root, lesson) { try { writeFileSync(lessonFile(root), JSON.stringify({...lesson, at: Date.now()})); } catch {} }
function clearLesson(root) { try { unlinkSync(lessonFile(root)); } catch {} }
function lessonOwed(root, cfg) {
  let lesson;
  try { lesson = JSON.parse(readFileSync(lessonFile(root), 'utf8')); } catch { return null; }
  const changed = loadProcedures(root, cfg).items.some(p => { try { return statSync(p.absPath || join(root, p.file)).mtimeMs > lesson.at; } catch { return false; } });
  if (changed) { clearLesson(root); return null; }
  return lesson;
}
const owedLine = l => `LESSON OWED (${l.decision ? `decision ${l.decision}` : `correction ${l.cite}`}): no procedure carries it yet. recollector procedure update <id> --body -, or recollector note ${l.cite} "<why none can>" --no-lesson`;
// Every stop is counted, so the lead can see each day whether the check helps or only gets in the way.
const logStop = (root, rules) => { try { appendFileSync(beforeStampFile(root), `stop\t${new Date().toISOString()}\t${[...new Set(rules.map(h => h.p.id))].join(',')}\n`); } catch {} };
export function beforeTally(root, hours = 24) {
  const file = beforeStampFile(root), since = Date.now() - hours * 3600e3;
  const t = {passed: 0, stopped: 0, waved: 0, by: new Map(), wavedBy: new Map()};
  for (const row of existsSync(file) ? readFileSync(file, 'utf8').split('\n') : []) {
    const [h, at, note = ''] = row.split('\t');
    if (!h || !(Date.parse(at) >= since)) continue;
    if (h === 'stop') { t.stopped++; for (const id of note.split(',').filter(Boolean)) t.by.set(id, (t.by.get(id) || 0) + 1); }
    else if (note.startsWith('ok:')) {
      t.waved++;
      const rm = /\[rules:\s*([^\]]+)\]\s*$/.exec(note);
      if (rm) for (const id of rm[1].split(',').map(s => s.trim()).filter(Boolean)) t.wavedBy.set(id, (t.wavedBy.get(id) || 0) + 1);
    }
    else if (note !== 'stop hook shown') t.passed++;
  }
  return t;
}
function stampDraft(root, text, note = '') {
  appendFileSync(beforeStampFile(root), `${draftHash(text)}\t${new Date().toISOString()}\t${String(note).replace(/\s+/g, ' ')}\n`);
}

// The report itself, as lines, so a hook can return it as text.
export function beforeReport(root, cfg, text, opts = {}) {
  const rawText = String(text || '');
  const draftKind = detectDraftKind(rawText, opts.paths || [], opts.kind || '');
  const procs = loadProcedures(root, cfg).items;
  const stems = s => new Set(topicTokens(s).filter(w => w.length >= 4 && !COMMON.has(w) && !QUERY_FILLER.has(w) && !/^\d+$/.test(w)).map(stemOf).filter(w => w.length >= 4));
  // The settled facts and fundamentals a packet opens with are the records' own words, not what the draft does: leave them out.
  const decisions = loadDecisions(root, cfg).items;
  const wordsByCite = decisions.length ? loadWords(root, cfg).byCite : new Map();
  const standing = decisions.length ? standingWords(root, cfg, decisions, {byCite: wordsByCite}) : [];
  const own = [
    ...standing.map(f => f.title.slice(0, 48)).filter(t => t.length > 20),
    ...loadFundamentals(root, cfg).map(f => f.slice(0, 48)).filter(t => t.length > 16),
  ];
  const body = rawText.split('\n').filter(line => !own.some(t => line.includes(t))).join('\n');
  const proseBody = stripOwnerQuoteLines(body);
  const chunks = proseBody.split(/\n\s*\n/).flatMap(par => (par.length > 600 ? par.split(/(?<=[.!?:])\s+/) : [par]))
    .map(stems).filter(c => c.size);
  const sentences = parseDraftSentences(proseBody);
  const literalSentences = proseBody.includes('```') ? parseDraftSentences(proseBody, {stripCodeBlocks: false}) : sentences;
  const posStems = new Set(), negStems = new Set();
  for (const s of sentences) {
    for (const c of s.posClauses) for (const st of c.stems) posStems.add(st);
    for (const nc of s.negClauses) for (const st of nc.stems) negStems.add(st);
  }
  const draftInfo = {sentences, posStems, negStems, draftKind};
  const df = new Map();
  const ruleDf = new Map();
  for (const p of procs) {
    const allText = `${p.title} ${p.when} ${p.body}`;
    for (const s of stems(allText)) df.set(s, (df.get(s) || 0) + 1);
    for (const s of ruleTokens(allText)) ruleDf.set(s, (ruleDf.get(s) || 0) + 1);
  }
  const weight = s => Math.log(Math.max(procs.length + 1, 16) / (df.get(s) || 1));
  const ruleWeight = s => Math.log(Math.max(procs.length + 1, 16) / (ruleDf.get(s) || 1));
  const hits = [];
  const perProc = new Map();

  // 1. Deterministic check: leaked API keys, tokens or private keys anywhere in rawText (never echoes the secret).
  {
    let secretKind = '';
    SECRET_SHAPE_RE.lastIndex = 0;
    const sm = SECRET_SHAPE_RE.exec(rawText);
    if (sm) secretKind = sm[0].startsWith('-----BEGIN') ? 'private-key' : 'api-key';
    if (!secretKind) {
      for (const pat of [].concat(cfg?.raw?.secretPatterns || [])) {
        if (new RegExp(pat).test(rawText)) { secretKind = 'secret-pattern'; break; }
      }
    }
    if (secretKind) {
      let keyProc = {id: 'secrets', file: ''};
      let keyLine = 'Never include API keys, tokens or private keys in outgoing text.';
      outerKey: for (const p of procs) {
        for (const step of unwrapProcedureSteps(p.body)) {
          if (KEY_RULE_RE.test(step)) {
            keyProc = p;
            keyLine = splitProseSentences(step).find(s => KEY_RULE_RE.test(s)) || step;
            break outerKey;
          }
        }
      }
      hits.push({p: keyProc, line: keyLine, distinct: [secretKind], rule: true, score: 20, hard: true});
    }
  }

  // 2. Deterministic check: optional `before.forbid` hard rules from records/config.json.
  for (const entry of [].concat(cfg?.raw?.before?.forbid || [])) {
    if (!entry || !entry.pattern) continue;
    const kinds = Array.isArray(entry.kinds) && entry.kinds.length ? new Set(entry.kinds.map(k => String(k).toLowerCase())) : null;
    if (kinds && !kinds.has(draftKind)) continue;
    const re = new RegExp(entry.pattern, entry.flags || 'i');
    const matched = entry.raw
      ? re.test(rawText)
      : literalSentences.some(s => s.posClauses.some(c => re.test(c.raw)));
    if (matched) {
      hits.push({
        p: {id: entry.id || 'config', file: 'records/config.json'},
        line: entry.rule || `Forbidden pattern: ${entry.pattern}`,
        distinct: [entry.label || entry.pattern],
        rule: true,
        score: 20,
        hard: true,
      });
    }
  }

  // 3. Deterministic check: semicolons in public text when a project rule forbids them.
  if (draftKind === 'public') {
    let semiProc = null, semiLine = '';
    outerSemi: for (const p of procs) {
      for (const step of unwrapProcedureSteps(p.body)) {
        if (SEMICOLON_RULE_RE.test(step)) { semiProc = p; semiLine = step; break outerSemi; }
      }
    }
    if (!semiProc) {
      const agentsPath = join(root, 'AGENTS.md');
      if (existsSync(agentsPath)) {
        for (const l of readFileSync(agentsPath, 'utf8').split(/\r?\n/)) {
          if (SEMICOLON_RULE_RE.test(l)) { semiProc = {id: 'public-words', file: 'AGENTS.md'}; semiLine = l.trim(); break; }
        }
      }
    }
    if (semiProc) {
      const publicProse = body
        .replace(/```[\s\S]*?```/g, ' ')
        .replace(/`[^`]*`/g, ' ')
        .replace(/https?:\/\/\S+/g, ' ')
        .replace(/&(?:#\d+|#x[0-9a-f]+|[a-z]+);/gi, ' ');
      if (publicProse.includes(';')) {
        hits.push({p: semiProc, line: semiLine, distinct: ['semicolon'], rule: true, score: 20, hard: true});
      }
    }
  }

  // 4. Deterministic check: questions directed to the person that a live cited/pinned decision already answers.
  const answeredDecisions = [];
  if (decisions.length && (draftKind === 'message' || draftKind === 'general')) {
    const qBody = proseBody
      .replace(/```[\s\S]*?```/g, ' ')
      .replace(/`[^`]*`/g, ' ')
      .replace(/https?:\/\/\S+/g, ' ')
      .replace(/^>.*$/gm, ' ')
      .replace(/"[^"\n]*"/g, ' ');
    const qSents = splitProseSentences(qBody);
    const questions = [];
    for (let i = 0; i < qSents.length; i++) {
      if (!/\?\s*$/.test(qSents[i])) continue;
      const toks = questionTokens(qSents[i]);
      if (toks.length >= 3) {
        questions.push(qSents[i]);
        if (i > 0 && /\b(?:that|this|it|those|these)\b/i.test(qSents[i])) {
          questions.push(`${qSents[i - 1]} ${qSents[i]}`);
        }
      } else if (i > 0) {
        // Short anaphoric question (e.g. "Do you want that?"): evaluate with the preceding 1-2 sentences it refers to.
        questions.push(qSents.slice(Math.max(0, i - 2), i + 1).join(' '));
      }
    }
    if (questions.length) {
      const seenDecs = new Set();
      let bestMatch = null;
      for (const q of questions) {
        const ans = findAnsweringDecisions(q, decisions, wordsByCite, cfg);
        for (const item of ans.slice(0, 2)) {
          if (!seenDecs.has(item.d.id)) { seenDecs.add(item.d.id); answeredDecisions.push(item.d); }
          if (!bestMatch || item.score > bestMatch.score) bestMatch = item;
        }
      }
      if (bestMatch) {
        let askProc = {id: 'decided', file: ''};
        let askLine = 'Never ask a question that a live decision already answers.';
        outerAsk: for (const p of procs) {
          const sc = procedureScopes(p);
          if (sc && !sc.has(draftKind)) continue;
          for (const step of unwrapProcedureSteps(p.body)) {
            if (REASK_RULE_RE.test(step)) { askProc = p; askLine = step; break outerAsk; }
          }
        }
        // A topic match is never exact, so it reminds (1.2: 1.1's prose stops were waved through more than they caught).
        hits.push({
          p: askProc,
          line: `${askLine} It may be answered by: ${clip(bestMatch.d.title, 140)} [${bestMatch.d.id}]`,
          distinct: bestMatch.directHits.slice(0, 4),
          rule: false,
          reminder: true,
          likely: true,
          score: 18,
        });
      }
    }
  }

  // 4b. Exact check: a question to the person asks only about what is theirs alone and names which of the four it is.
  if (draftKind === 'message' || draftKind === 'general') {
    const topics = theirsAloneTopics(cfg);
    const bare = draftQuestions(proseBody).filter(q => !topics.some(t => t.re.test(q.context)));
    if (bare.length) {
      hits.push({
        p: {id: 'theirs-alone', file: ''},
        line: THEIRS_ALONE_LINE,
        distinct: bare.slice(0, 2).map(q => clip(q.text, 90)),
        rule: true,
        score: 19,
        hard: true,
      });
    }
  }

  // 5. Procedure checks: literal forbidden commands/paths stop, prose rules that look broken remind first.
  for (const p of procs) {
    const scopes = procedureScopes(p);
    const inScope = !scopes || scopes.has(draftKind);
    for (const line of unwrapProcedureSteps(p.body)) {
      if (line.length < 12) continue;
      const lineStems = [...stems(line)];
      let shared = [];
      let score = 0;
      for (const chunk of chunks) {
        const here = lineStems.filter(s => chunk.has(s));
        const sum = here.reduce((acc, s) => acc + weight(s), 0);
        if (sum > score) { score = sum; shared = here.sort((a, b) => weight(b) - weight(a)); }
      }
      const litForbids = RULE_WORD_RE.test(line) ? extractLiteralForbids(line, scopes) : [];
      let broken = null;
      if (inScope && litForbids.length) {
        const matchedLits = [];
        for (const lf of litForbids) {
          if (lf.scopes && !lf.scopes.has(draftKind)) continue;
          if (literalSentences.some(s => s.posClauses.some(c => lf.re.test(c.raw)))) {
            matchedLits.push(lf.literal);
          }
        }
        if (matchedLits.length) broken = {score: 16, distinct: matchedLits.slice(0, 4), literal: true};
      }
      if (!broken && inScope && RULE_WORD_RE.test(line)) {
        broken = matchBrokenRule(extractStepRules(p, line, ruleWeight, litForbids), draftInfo, ruleWeight);
      }
      // Only a forbidden literal is exact enough to stop. A prose rule that reads as broken is the first reminder.
      const rule = Boolean(broken?.literal);
      if (!broken && (shared.length < 2 || score < BEFORE_HIT)) continue;
      const finalScore = broken ? Math.max(score, broken.score) : score;
      const distinct = broken ? broken.distinct : shared.slice(0, 4);
      const isRuleLine = RULE_WORD_RE.test(line) && inScope;
      const hit = {p, line, distinct, rule, score: finalScore, reminder: !rule && isRuleLine, likely: Boolean(broken) && !rule};
      hits.push(hit);
      perProc.set(p, (perProc.get(p) || 0) + hit.score);
    }
  }

  // 6. Parked work: warn (non-blocking) only when a positive action clause actually names a parked item cleanly.
  const ACTION_RE = /\b(?:launch|start|begin|kick\s+off|resume|work\s+on|build|ship|submit|post|publish|packet|send)\w*/i;
  const wordRe = t => new RegExp(`(^|[^\\p{L}\\p{N}])${escRegex(t)}([^\\p{L}\\p{N}]|$)`, 'iu');
  const allWork = loadWork(root, cfg).items.filter(w => isLiveWork(w, cfg));
  const tagCounts = new Map();
  const titleStemDf = new Map();
  for (const w of allWork) {
    for (const t of w.tags || []) tagCounts.set(t.toLowerCase(), (tagCounts.get(t.toLowerCase()) || 0) + 1);
    for (const k of stems(w.title)) titleStemDf.set(k, (titleStemDf.get(k) || 0) + 1);
  }
  for (const p of procs) {
    for (const k of stems(`${p.title} ${p.when}`)) titleStemDf.set(k, (titleStemDf.get(k) || 0) + 1);
  }
  const genericTagSet = new Set([
    'promise', 'parked', 'idea', 'running', 'queued', 'blocked', 'done', 'declined',
    ...(cfg.areas || []).map(a => a.toLowerCase()),
    ...(cfg.statuses || []).map(s => s.toLowerCase()),
  ]);
  for (const w of allWork.filter(w => w.status === 'parked')) {
    // Only a unique, distinctive multi-part/specific tag (e.g. `mobile-port`, `sync-v2`) can trigger alone.
    const uniqueNames = (w.tags || []).filter(t => {
      const low = String(t || '').toLowerCase();
      if (!low || genericTagSet.has(low)) return false;
      if ((tagCounts.get(low) || 0) > 1) return false;
      return /[-/]/.test(low) || low.length >= 8;
    });
    const coreTitle = w.title.split(/\s*[:(]\s*/)[0] || w.title;
    // An explicit code/packet ID in the title (e.g. `WIDGET-SYNC-3`) identifies that parked item directly;
    // do not split it into generic words like `widget` + `sync`.
    const codeIds = coreTitle.match(/\b[A-Z]{2,}(?:-[A-Z0-9]+)+\b/g) || [];
    const allUniqueNames = [...new Set([...uniqueNames, ...codeIds])];
    const keys = codeIds.length ? [] : [...stems(coreTitle)].filter(k => k.length >= 4 && !RULE_STOP.has(k));
    if (!allUniqueNames.length && keys.length < 2) continue;
    const needStems = keys.length >= 5 ? 3 : Math.min(2, keys.length);
    const minDf = keys.length ? Math.min(...keys.map(k => titleStemDf.get(k) || 1)) : 1;
    const rarestKeys = keys.filter(k => (titleStemDf.get(k) || 1) <= minDf + 1);
    for (const s of sentences) {
      let matched = null;
      for (const c of s.posClauses) {
        const verb = ACTION_RE.exec(c.raw);
        if (!verb) continue;
        const after = c.raw.slice(verb.index);
        const byName = allUniqueNames.filter(t => wordRe(t).test(after));
        if (byName.length) { matched = byName; break; }
        if (keys.length >= 2) {
          const have = stems(after);
          const byStem = keys.filter(k => have.has(k));
          const hitsRare = rarestKeys.some(k => have.has(k));
          if (byStem.length >= needStems && byStem.length / keys.length >= 0.50 && hitsRare) { matched = byStem; break; }
        }
      }
      if (matched) {
        hits.push({p: {id: `parked:${w.id}`, file: w.file || ''}, line: `PARKED: ${w.title} waits: ${w.next || 'for what the person put before it'}.`, distinct: matched, rule: false, score: 10});
        break;
      }
    }
  }

  hits.sort((a, b) => Number(b.rule) - Number(a.rule) || b.score - a.score);
  const rules = hits.filter(h => h.rule);
  const reminders = hits.filter(h => h.reminder).sort((a, b) => Number(Boolean(b.likely)) - Number(Boolean(a.likely)) || b.score - a.score).slice(0, 3);
  const out = [];
  const read = [...perProc].sort((a, b) => b[1] - a[1]).slice(0, 3).map(([p]) => p.file);
  if (hits.length) {
    out.push(`HOW WE DO IT (kind: ${draftKind}; procedure lines this draft touches; read whole: ${read.join(', ')}):`);
    for (const h of hits.slice(0, 12)) out.push(`  ${h.rule ? 'RULE ' : ''}[${h.p.id}] ${clip(h.line, 300)}   (on: ${h.distinct.join(', ')}; ${h.score.toFixed(1)})`);
    if (hits.length > 12) out.push(`  + ${hits.length - 12} more lines in those procedures`);
  } else {
    out.push('HOW WE DO IT: no procedure line touches this draft. If it does something the project does often, the procedure is missing: write it.');
  }
  const decided = decisions.length ? findDecisions(root, cfg, rawText, {decisions, wordsByCite}) : [];
  if (decided.length) {
    out.push("DECIDED (the person's live decisions it touches: the draft must agree with each):");
    for (const d of decided.slice(0, 6)) {
      const quote = /^> ?(.+)$/m.exec(d.body)?.[1] || '';
      const parts = [d.id];
      if (!hasPersonCite(d, wordsByCite)) parts.push("lead's call");
      const date = decisionDate(d);
      if (date) parts.push(date);
      out.push(`- ${d.title} [${parts.join(', ')}]${quote ? `\n    ${clip(quote, 180)}` : ''}`);
    }
  }
  const settled = [];
  if (standing.length) {
    const facts = standing.map(f => ({f, keys: settledKeys(f.title)}));
    for (const line of rawText.split('\n')) {
      const have = new Set(settledKeys(line));
      for (const {f, keys} of facts) if (touches(keys, have) && !settled.includes(f.title)) settled.push(f.title);
    }
  }
  if (settled.length) out.push('SETTLED (state as fact, never doubt):', ...settled.slice(0, 5).map(t => `- ${t}`));
  const read3 = [...new Set(rules.map(h => h.p.file).filter(Boolean))].join(', ');
  const ruleOut = [];
  if (rules.length) {
    ruleOut.push(`RULES BROKEN${read3 ? ` (read whole: ${read3})` : ''}:`);
    for (const h of rules.slice(0, 8)) ruleOut.push(`  RULE [${h.p.id}] ${clip(h.line, 300)}   (on: ${h.distinct.join(', ')}; ${h.score.toFixed(1)})`);
    const contradicted = [...answeredDecisions];
    const seenC = new Set(contradicted.map(d => d.id));
    for (const d of decided) {
      if (seenC.has(d.id)) continue;
      if (matchBrokenRule(extractStepRules({title: d.title, when: ''}, d.title, ruleWeight), draftInfo, ruleWeight)) {
        seenC.add(d.id);
        contradicted.push(d);
      }
    }
    if (contradicted.length) ruleOut.push('DECISIONS CONTRADICTED:', ...contradicted.slice(0, 3).map(d => `- ${clip(d.title, 220)} [${d.id}]`));
  }
  const reminderOut = reminders.map(h => `  ${h.likely ? 'MAY BREAK ' : ''}[${h.p.id}] ${clip(h.line, h.likely ? 300 : 160)}${h.likely ? `   (on: ${h.distinct.join(', ')})` : ''}`);
  const parkedOut = hits.filter(h => String(h.p.id).startsWith('parked:')).slice(0, 3).map(h => `  ${clip(h.line, 220)}`);
  return {out, rules, hits, decided, ruleOut, reminderOut, parkedOut, draftKind};
}

function readDraftWithPaths(root, rest) {
  if (!rest.length || (rest.length === 1 && rest[0] === '-')) {
    return {text: process.stdin.isTTY ? '' : readFileSync(0, 'utf8'), paths: []};
  }
  const paths = rest.map(a => [resolve(process.cwd(), a), resolve(root, a)].find(p => existsSync(p) && statSync(p).isFile()));
  if (paths.every(Boolean)) return {text: paths.map(p => readFileSync(p, 'utf8')).join('\n'), paths};
  return {text: rest.join(' '), paths: []};
}
function readDraft(root, rest) {
  return readDraftWithPaths(root, rest).text;
}

function cmdBefore(root, cfg, flags, rest) {
  if (flags.stamped !== undefined) {
    const text = readDraft(root, flags.stamped === true ? rest : [flags.stamped, ...rest]);
    if (isStamped(root, text)) { console.log('checked'); return; }
    console.log('not checked: run `recollector before <this file>` and obey what it prints, then send it');
    process.exitCode = 4;
    return;
  }
  const {text, paths} = readDraftWithPaths(root, rest);
  if (!text.trim()) fail('usage: recollector before <draft file...|-|text> [--kind KIND] [--ok "<why it obeys the rules it prints>"] [--show]');
  const {out, rules, ruleOut, reminderOut, parkedOut} = beforeReport(root, cfg, text, {paths, kind: optionText(flags.kind)});
  for (const p of proceduresOn(root, cfg, text)) console.log(procedureSteps(p, root, cfg) + '\n');
  if (flags.show) console.log(out.join('\n'));
  else {
    if (rules.length && flags.ok === undefined) console.log(ruleOut.join('\n'));
    if (reminderOut.length && (!rules.length || flags.ok !== undefined)) console.log(`REMINDERS (non-blocking):\n${reminderOut.join('\n')}`);
    if (parkedOut.length) console.log(`PARKED (this draft starts work that waits):\n${parkedOut.join('\n')}`);
  }
  { const owed = lessonOwed(root, cfg); if (owed) console.log(owedLine(owed)); }
  if (rules.length && flags.ok === undefined) {
    logStop(root, rules);
    console.log(`STOP: the draft breaks ${rules.length} RULE line(s) above. Change the draft to obey each one. If it already obeys them, rerun with --ok "<why>".`);
    process.exitCode = 3;
    return;
  }
  const waived = flags.ok !== undefined && rules.length ? ` [rules: ${[...new Set(rules.map(h => h.p.id))].join(',')}]` : '';
  stampDraft(root, text, flags.ok === undefined ? '' : `ok: ${flags.ok}${waived}`);
  console.log(`PASS (stamped ${draftHash(text).slice(0, 10)}): send it as checked. Anything you change after this goes through before again.`);
}

export async function main(argv = process.argv.slice(2), opts = {}) {
  const {flags, pos} = parseCli(argv);
  const root = resolve(posix(flags.root || process.env.RECOLLECTOR_ROOT || opts.root || process.cwd()));
  const hooks = opts.hooks || null;
  const [command, ...rest] = pos;
  if (!command || command === 'help' || flags.help) {
    usage(command === 'help' ? rest[0] : command);
    return;
  }
  try {
    const config = () => loadConfig(root);
    const locked = fn => withRecordsLock(root, () => fn(config()));
    switch (command) {
      case 'init': return locked(cfg => cmdInit(root, cfg, flags));
      case 'brief': return cmdBrief(root, config(), flags, rest, hooks);
      case 'settled': return cmdSettled(root, config(), flags, rest);
      case 'spec': return cmdSpec(root, config(), flags, rest);
      case 'before': return cmdBefore(root, flags.stamped !== undefined ? null : config(), flags, rest);
      case 'now': return await cmdNow(root, config(), flags);
      case 'tidy': return locked(cfg => cmdTidy(root, cfg, flags));
      case 'word': return locked(cfg => cmdWord(root, cfg, flags, rest));
      case 'note': return locked(cfg => cmdNote(root, cfg, flags, rest));
      case 'decide': return locked(cfg => cmdDecide(root, cfg, flags, rest));
      case 'item': return locked(cfg => cmdItem(root, cfg, flags, rest));
      case 'procedure': return locked(cfg => cmdProcedure(root, cfg, flags, rest));
      case 'check': return cmdCheck(root, config(), flags, hooks);
      case 'render': return flags.check ? cmdRender(root, config(), flags, hooks) : locked(cfg => cmdRender(root, cfg, flags, hooks));
      case 'hook': return await cmdHook(root, config(), rest[0], flags);
      case 'board': return cmdBoard(root, config(), flags, rest);
      case 'health': return cmdHealth(root, config(), flags);
      case 'shipped': return flags.list ? cmdShipped(root, config(), flags, rest) : locked(cfg => cmdShipped(root, cfg, flags, rest));
      case 'lane': return locked(cfg => cmdLane(root, cfg, flags, rest));
      case 'mail': {
        const {mail} = config();
        if (!mail?.enabled) fail('Enable mail with recollector init --mail.');
        const {runMail} = await import('./mail.mjs');
        return runMail(root, mail, argv.slice(argv.indexOf('mail') + 1));
      }
      default: fail(`unknown command "${command}" (run with --help)`);
    }
  } catch (err) {
    const message = err.stderr?.trim() || err.message;
    if (command === 'check') console.log(`  WARN: ${message}`);
    else {
      console.error(`recollector: ${message}`);
      process.exitCode = 1;
    }
  }
}

function isDirectEntry() {
  if (!process.argv[1]) return false;
  try { return realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url)); }
  catch { return false; }
}


// ── Command: hook ────────────────────────────────────────────────────────────

// The harness calls these at the moments an agent acts without looking, so nothing depends on the agent remembering.
// start: every session start and every compaction. prompt: every message from the person. stop: once, after the
// agent's last message. Each prints plain text for the context. None refuses, and none exits 2.
// ── Lessons: a correction or a decision is a reminder to update the procedure it belongs to, never a hold ─────────
// The person rejects automatic blockers that trip agents up ("how about the lead just reads what the goals of the project
// are??"): the hooks show the goal, the order, the procedure and the person's words at the moment they matter, and the agent acts.
const CORRECTION_RE = /\b(?:why\s+(?:is|are|did|didn't|does|doesn't|do|would|isn't|aren't|wasn't|haven't|hasn't)|you\s+(?:didn't|did\s+not|forgot|keep|still|said|missed|broke|made|never)|still\s+(?:not|isn't|doesn't|broken|wrong)|not\s+what\s+i\s+asked|wrong|broken|failure|mistakes?|should\s+have|shouldn't\s+have|told\s+you|how\s+many\s+times|stop\s+(?:doing|saying)|don't\s+say|f+u+c+k\w*|shit|garbage)\b/i;
export function isRelayPrompt(text) {
  return /^@["“]/.test(String(text || '').trim());
}
// A correction also opens with a plain no, restates what was meant, or asks that something never happen again (5 Dec:
// "no but you have to think...", "I mean this for the whole recollector system" and "a new Gemini procedure to avoid this
// happening ever" each corrected the agent and printed nothing).
const CORRECTION_OPEN_RE = /^(?:no|nope|nah)\b(?![,.!]?\s+(?:rush|worries|problem|need)\b)|^i\s+mean(?:t)?\b|\bi\s+said\b|\b(?:avoid|prevent)\s+this\b|\bever\s+again\b|\bhappening\s+ever\b|\bthat'?s\s+not\s+(?:what|how|it)\b/i;
export function isCorrection(text) {
  const t = String(text || '').trim();
  if (!t || isRelayPrompt(t)) return false; // a pasted return or an attachment reports work, it does not correct the agent
  return CORRECTION_RE.test(t.slice(0, 2000)) || CORRECTION_OPEN_RE.test(t.slice(0, 2000));
}
// The procedures a message touches, by their `when` triggers: printed whole so the agent follows them before it acts.
export function proceduresFor(root, cfg, text, limit = 2) {
  const t = ` ${String(text).toLowerCase().replace(/\s+/g, ' ')} `;
  const scored = [];
  for (const p of loadProcedures(root, cfg).items) {
    let score = 0;
    for (const tr of String(p.when || '').split(',').map(x => x.trim().toLowerCase()).filter(x => x.length >= 3)) {
      if (new RegExp(`\\b${tr.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`).test(t)) score += tr.split(' ').length + (tr.length > 8 ? 1 : 0);
    }
    if (score >= 2) scored.push({p, score});
  }
  return scored.sort((a, b) => b.score - a.score || a.p.id.localeCompare(b.p.id)).slice(0, limit).map(x => x.p);
}

// ── Lanes and the board ──────────────────────────────────────────────────────
// A lane is one lead's share of the work (config.json "lanes"). The board is that lane on one screen: the person's own
// words that set its goal (verbatim, from cites, never an agent's paraphrase), the owner's newest words on it, what is in flight,
// waiting and next, and what landed. It is what a lead reads at every start, after every compaction and when asked how
// the work is going. Only items carrying `lane: <id>` are on it, so the lead keeps it short and true by hand.
const LANE_STALE_HOURS = {flight: 6, waiting: 24};
function laneConfig(cfg, id, root = '') {
  const lanes = cfg.raw?.lanes || {};
  // The lane is this machine's, not the repository's: --lane, then RECOLLECTOR_LANE, then the file `lane <id> --mine` writes.
  const key = (id && id !== true ? String(id) : '') || process.env.RECOLLECTOR_LANE || (root ? readMyLane(root) : '');
  if (!key) return null;
  const lane = lanes[key];
  if (!lane) fail(`unknown lane "${key}" (records/config.json lanes: ${Object.keys(lanes).join(', ') || 'none'})`);
  return {id: key, ...lane};
}
function myLaneFile(root) { return beforeStampFile(root).replace(/recollector-before\.tsv$/, 'recollector-lane'); }
function readMyLane(root) { try { return readFileSync(myLaneFile(root), 'utf8').trim(); } catch { return ''; } }
function laneGoals(lane) { return (lane.goal || []).map(g => typeof g === 'string' ? {cite: g} : g); }
function laneLogFile(root, cfg) { return join(root, cfg.recordsDir, 'lanes', 'landed.tsv'); }
function appendLanded(root, cfg, lane, stamp, title, outcome, proof = '') {
  const file = laneLogFile(root, cfg);
  mkdirSync(dirname(file), {recursive: true});
  const clean = s => String(s || '').replace(/[\t\r\n]+/g, ' ').trim();
  appendFileSync(file, `${clean(stamp)}\t${clean(lane)}\t${clean(title)}\t${clean(outcome)}\t${clean(proof)}\n`);
}
// The proofs `item done --proof` takes, each checked here: a commit on its branch (fetched by name), a log that passed,
// or a sent mail commit in this clone. What is returned is written beside the done item in the landed log.
export function checkProofs(root, cfg, proofs) {
  if (!proofs.length) fail('--proof needs commit:<sha>@<branch>, run:<log file> or mail:<commit>');
  const git = (...a) => spawnSync('git', ['-C', root, ...a], {encoding: 'utf8', timeout: 90000});
  const out = [];
  for (const p of proofs) {
    const [kind, ...restParts] = p.split(':'); const rest = restParts.join(':');
    if (kind === 'commit') {
      const [sha, branch] = rest.split('@');
      if (!sha || !branch) fail(`proof ${p}: write commit:<sha>@<branch>`);
      git('fetch', '-q', 'origin', `+refs/heads/${branch}:refs/remotes/origin/${branch}`);
      const full = git('rev-parse', '--verify', '-q', `${sha}^{commit}`);
      if (full.status !== 0) fail(`proof ${p}: no commit ${sha} in this clone`);
      if (git('rev-parse', '--verify', '-q', `refs/remotes/origin/${branch}`).status !== 0) fail(`proof ${p}: no branch ${branch} on origin`);
      if (git('merge-base', '--is-ancestor', full.stdout.trim(), `refs/remotes/origin/${branch}`).status !== 0) fail(`proof ${p}: ${sha.slice(0, 12)} is not on ${branch}: it is not done until it is there`);
      out.push(`commit:${full.stdout.trim().slice(0, 12)}@${branch}`);
    } else if (kind === 'run') {
      const path = resolve(rest);
      if (!rest || !existsSync(path)) fail(`proof ${p}: no log at ${rest}`);
      const text = readFileSync(path, 'utf8');
      const bad = /^not ok\b|^# fail [1-9]|\bFAULT\b|\bFAILED\b|\*\* (?:BUILD|TEST) FAILED|exit(?:ed)?(?: code)?[ :=]+[1-9]/m.exec(text);
      if (bad) fail(`proof ${p}: the log says "${clip(bad[0], 60)}"`);
      if (!/^# fail 0\b|\bPASS\b|\*\* (?:BUILD|TEST) SUCCEEDED|exit(?:ed)?(?: code)?[ :=]+0\b|\bpassed\b/m.test(text)) fail(`proof ${p}: the log shows no pass (# fail 0, PASS, SUCCEEDED or exit 0)`);
      out.push(`run:${rest}`);
    } else if (kind === 'mail') {
      if (git('cat-file', '-e', `${rest}^{commit}`).status !== 0) fail(`proof ${p}: no mail commit ${rest} in this clone`);
      out.push(`mail:${rest.slice(0, 12)}`);
    } else fail(`proof ${p}: a proof is commit:<sha>@<branch>, run:<log file> or mail:<commit>`);
  }
  return out.join(', ');
}
function laneWordsMatch(lane) {
  const pattern = lane.match || (lane.topics || []).map(t => String(t).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|');
  return pattern ? new RegExp(pattern, 'i') : null;
}
function stampMs(stamp, cfg, nowZ) {
  const ts = parseTimestamp(stamp || '', nowZ.offsetMs, cfg.timezone);
  return ts ? ts.epochMs : 0;
}
function shortStamp(stamp) {
  const m = /^(\d{4})-(\d{2})-(\d{2})(?:\s+~?(\d{2}:\d{2}))?/.exec(stamp || '');
  if (!m) return stamp || '';
  const mon = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][Number(m[2]) - 1];
  return `${Number(m[3])} ${mon}${m[4] ? ` ${m[4]}` : ''}`;
}
function laneItems(root, cfg, lane) {
  return loadWork(root, cfg).items.filter(w => (w.meta.lane || '') === lane.id && !CLOSED_STATUSES.has(w.status));
}
function laneGroup(w) {
  const s = (w.status || '').toLowerCase();
  if (s === 'parked') return 'parked';
  if (s === 'idea') return 'idea';
  if (s === 'queued') return 'next';
  if (/waiting|blocked|held/.test(s)) return 'waiting';
  return 'flight';
}
function laneLine(w, cfg, nowZ, compact = false, L = compact ? BOARD_LEVELS[0] : null) {
  const ms = stampMs(w.updated, cfg, nowZ);
  const age = ms ? nowZ.epochMs - ms : 0;
  const group = laneGroup(w);
  const staleH = group === 'waiting' ? LANE_STALE_HOURS.waiting : LANE_STALE_HOURS.flight;
  const stale = ms && (group === 'flight' || group === 'waiting') && age > staleH * 3600000 ? ' STALE' : '';
  const parts = [clip(w.title, L ? L.title : 120)];
  if (w.holder && (!L || L.holder)) parts.push(clip(w.holder, L ? L.holder : 40));
  if (w.next && (!L || L.next)) parts.push(`next: ${clip(w.next, L ? L.next : 110)}`);
  if (w.due) parts.push(`due ${shortStamp(w.due)}`);
  return `- ${parts.join(' | ')} (${ms ? formatAge(age) : 'no time'} ago${stale}) [${w.id.slice(0, 40)}]`;
}
// The board an agent reads at start fits in 4 KB (DESIGN-1.2): a compact board too big at one level is printed at the next,
// shorter one, and only the full `board` command prints everything.
const BOARD_LEVELS = [
  {title: 80, holder: 20, next: 70, flight: 10, words: 3, wordLen: 180, goalLen: 260, landed: 4, activity: 5, other: 4, act: 140},
  {title: 64, holder: 16, next: 56, flight: 8, words: 3, wordLen: 140, goalLen: 200, landed: 3, activity: 4, other: 3, act: 110},
  {title: 52, holder: 0, next: 44, flight: 7, words: 2, wordLen: 110, goalLen: 150, landed: 2, activity: 3, other: 2, act: 90},
  {title: 44, holder: 0, next: 0, flight: 6, words: 2, wordLen: 90, goalLen: 110, landed: 2, activity: 2, other: 2, act: 80},
];
export function laneBoardFit(root, cfg, lane, budget = HEALTH_LIMITS.boardBytes) {
  let lines = [];
  for (let level = 0; level < BOARD_LEVELS.length; level++) {
    lines = laneBoard(root, cfg, lane, {compact: true, level});
    if (Buffer.byteLength(lines.join('\n')) <= budget) break;
  }
  return lines;
}
function laneBoard(root, cfg, lane, {compact = false, level = 0} = {}) {
  const L = compact ? BOARD_LEVELS[level] : null;
  const nowZ = nowInZone(cfg);
  const out = [];
  const {byCite, allEntries} = loadWords(root, cfg);
  out.push(`BOARD: ${lane.name} (lane ${lane.id}, ${lane.holder || 'the lead'}), ${nowZ.stamp}`);
  // The owner's goal words: verbatim from the cites the lead keeps in config (recollector lane <id> --goal <cite>).
  const goal = laneGoals(lane).map(g => ({...g, w: byCite.get(g.cite)})).filter(g => g.w);
  if (goal.length) {
    out.push("THE OWNER'S GOAL WORDS (verbatim. Anything not in their words is our call, never theirs):");
    for (const {w, excerpt} of goal) {
      const text = excerpt ? `...${excerpt}...` : w.quote.replace(/\s+/g, ' ');
      out.push(`- ${shortStamp(w.time || w.date)}: "${clip(text, L ? L.goalLen : 420)}"`);
    }
  }
  // The owner's newest words that touch the lane, so a new instruction shows the turn after it is given. Only words sent to this
  // lane's lead, or older words with no lane: a word to another lead is that lead's to carry.
  const re = laneWordsMatch(lane);
  const goalSet = new Set(laneGoals(lane).map(g => g.cite));
  const recent = allEntries
    .filter(w => w.source !== 'relay' && (!w.lane || w.lane === lane.id) && !isRelayPrompt(w.quote) && !/^\S+ return\b|^I've (?:packaged|completed|finished)\b/i.test(w.quote) && !goalSet.has(w.cite) && re && re.test(w.quote))
    .map(w => ({w, ms: stampMs(w.time || w.date, cfg, nowZ)}))
    .filter(x => x.ms && nowZ.epochMs - x.ms < 36 * 3600000)
    .sort((a, b) => b.ms - a.ms)
    .slice(0, L ? L.words : 5);
  // A word of the owner's that no item, decision or procedure cites is an idea or order nobody is carrying: it is marked, so it
  // is put on an item or a decision that turn, never left in the words file (4 Dec 19:55: "recollector is still failing to
  // help us reliably execute on and keep track of work and ideas").
  const work = loadWork(root, cfg).items;
  const cited = new Set();
  for (const r of [...work, ...loadDecisions(root, cfg).items, ...loadProcedures(root, cfg).items]) {
    for (const c of extractCitedWordIds(r.rawText || `${Object.values(r.meta || {}).join('\n')}\n${r.body || ''}`)) cited.add(c);
  }
  if (recent.length) {
    out.push("THE OWNER'S NEWEST WORDS ON THIS LANE (36h, verbatim):");
    for (const {w} of recent) {
      const carried = w.note || cited.has(w.cite) ? '' : ` [ON NO ITEM: item open or update --note ${w.cite}, or decide --words ${w.cite}]`;
      out.push(`- ${shortStamp(w.time || w.date)}: "${clip(w.quote.replace(/\s+/g, ' '), L ? L.wordLen : 260)}"${carried}`);
    }
  }
  // Work another lane holds that names this lane's subjects (an idea the owner gave one lead that needs the other), so the
  // other lead sees it the turn it is opened, not when the owner forwards it (an idea given to one lead can have a half for
  // the other lead's lane, which then shows on no board of the lane that holds it).
  const touching = re ? work.filter(w => (w.meta.lane || '') !== lane.id && !CLOSED_STATUSES.has(w.status) && laneGroup(w) !== 'parked'
    && re.test(`${w.title} ${w.next || ''}`) && nowZ.epochMs - stampMs(w.updated, cfg, nowZ) < 48 * 3600000)
    .sort((a, b) => stampMs(b.updated, cfg, nowZ) - stampMs(a.updated, cfg, nowZ)) : [];
  const items = laneItems(root, cfg, lane);
  const groups = {flight: [], waiting: [], next: [], idea: [], parked: []};
  for (const w of items) groups[laneGroup(w)].push(w);
  const byRecent = (a, b) => stampMs(b.updated, cfg, nowZ) - stampMs(a.updated, cfg, nowZ);
  groups.flight.sort(byRecent);
  groups.waiting.sort(byRecent);
  groups.next.sort((a, b) => a.order - b.order || byRecent(a, b));
  const section = (label, list, max = Infinity) => {
    if (!list.length) return;
    out.push(`${label} (${list.length}):`);
    for (const w of list.slice(0, max)) out.push(laneLine(w, cfg, nowZ, compact, L));
    if (list.length > max) out.push(`  + ${list.length - max} more: recollector board ${lane.id}`);
  };
  out.push(...shippedLines(shippedUnsaved(root, cfg), compact ? 4 : 8));
  section('IN FLIGHT', groups.flight, L ? L.flight : Infinity);
  section('WAITING', groups.waiting, compact ? 4 : Infinity);
  section('NEXT, in order', groups.next, compact ? 4 : Infinity);
  section('OTHER LANES\' WORK THAT TOUCHES THIS LANE (48h, take your part onto an item of this lane)', touching, L ? L.other : 12);
  if (!items.length) out.push(`No items carry lane ${lane.id}. Put the live work on the board: recollector item update <id> --lane ${lane.id}`);
  const file = laneLogFile(root, cfg);
  if (existsSync(file)) {
    const landed = readFileSync(file, 'utf8').split('\n').filter(Boolean).map(l => l.split('\t'))
      .filter(([stamp, id]) => id === lane.id && nowZ.epochMs - stampMs(stamp, cfg, nowZ) < 48 * 3600000).reverse();
    if (landed.length) {
      out.push(`LANDED (48h, ${landed.length}):`);
      for (const [stamp, , title, outcome] of landed.slice(0, L ? L.landed : 8)) out.push(`- ${shortStamp(stamp)}: ${clip(title, L ? L.title : 100)}${outcome && (!L || L.next) ? `: ${clip(outcome, L ? L.next : 120)}` : ''}`);
    }
  }
  const activity = laneActivity(root, cfg, lane, 12, L ? L.activity : 10);
  if (activity.length) {
    out.push('ACTIVITY (logged by the hook as it happened, 12h):');
    for (const [stamp, , what] of activity) out.push(`- ${shortStamp(stamp)}: ${clip(what, L ? L.act : 140)}`);
  }
  const rest = [groups.idea.length && `${groups.idea.length} ideas`, groups.parked.length && `${groups.parked.length} parked`].filter(Boolean);
  if (rest.length) out.push(`Also on the lane: ${rest.join(', ')} (recollector board ${lane.id} --all).`);
  out.push(`Keep it true the turn things change: item update <id> --next/--status --note, item done <id> --outcome --proof <commit:sha@branch|run:log|mail:commit> (logs LANDED), item open --lane ${lane.id}.`);
  return out;
}
// hook tool (Claude Code PostToolUse on Bash): the lane's events write themselves. A command the project names in
// records/config.json `journal` (its landing, its packets, its builds) is logged to records/lanes/journal.tsv as it
// happens, so the board's ACTIVITY is current with no step to remember. It never blocks and never prints. Which commands
// matter is the project's, so the patterns live in its config, never in the package: each is {"match": "<regex after the
// command's start>", "say": "<line, $1 for a capture>"}.
// A command counts only where it starts a shell command (line start, after && ; | or a subshell), past env assignments
// and a bash, timeout or nohup prefix: text that merely quotes a command (a test, a heredoc) logs nothing.
const AT_CMD = String.raw`(?:^|[\n;&|(]\s*)(?:[A-Za-z_]\w*=\S*\s+)*(?:(?:bash|nohup|timeout\s+\S+)\s+)*`;
function journalEvents(cfg) {
  return (cfg.journal || []).filter(e => e && typeof e.match === 'string' && typeof e.say === 'string').flatMap(e => {
    try { return [[new RegExp(AT_CMD + e.match), m => e.say.replace(/\$(\d)/g, (_, i) => m[Number(i)] || '')]]; } catch { return []; }
  });
}
function journalFile(root, cfg) { return join(root, cfg.recordsDir, 'lanes', 'journal.tsv'); }
function hookTool(root, cfg, lane, input) {
  if (!lane) return;
  const command = String(input.tool_input?.command || '');
  if (!command) return;
  const nowZ = nowInZone(cfg);
  for (const [re, say] of journalEvents(cfg)) {
    const m = re.exec(command);
    if (!m) continue;
    const file = journalFile(root, cfg);
    mkdirSync(dirname(file), {recursive: true});
    const what = say(m).replace(/[\t\r\n]+/g, ' ').slice(0, 200);
    // The same event twice within the hour is one event (a retried push, a re-sent mail).
    const recent = existsSync(file) ? readFileSync(file, 'utf8').split('\n').slice(-30) : [];
    if (recent.some(l => { const [st, id, w] = l.split('\t'); return id === lane.id && w === what && nowZ.epochMs - stampMs(st, cfg, nowZ) < 3600000; })) continue;
    appendFileSync(file, `${nowZ.stamp}\t${lane.id}\t${what}\n`);
  }
}
function laneActivity(root, cfg, lane, hours, limit) {
  const file = journalFile(root, cfg);
  if (!existsSync(file)) return [];
  const nowZ = nowInZone(cfg);
  return readFileSync(file, 'utf8').split('\n').filter(Boolean).map(l => l.split('\t'))
    .filter(([stamp, id]) => id === lane.id && nowZ.epochMs - stampMs(stamp, cfg, nowZ) < hours * 3600000)
    .slice(-limit).reverse();
}
// Claude Code passes a hook's output whole only under 10,000 characters (larger goes to a file the agent never reads), so
// what the hooks print stays inside HOOK_BUDGET, the board cut at a line with a pointer to the rest.
const HOOK_BUDGET = 9000;
function withinBudget(lines, budget, lane) {
  const out = [];
  let used = 0;
  for (const l of lines) {
    if (used + l.length + 1 > budget - 80) { out.push(`(board cut to fit the hook: recollector board ${lane.id} prints all of it)`); break; }
    out.push(l); used += l.length + 1;
  }
  return out;
}
// health: the company's dashboard. One line per measure with its limit and the command that clears it, so a lead sees what
// passed its budget instead of reading the whole store. Views that grow past what an agent reads whole are the failure
// 1.1 showed (5 Dec: 450 live decisions, 8 of them named by any procedure, 1,069 idea items among the work).
export const HEALTH_LIMITS = {boardBytes: 4096, pinned: 12, fundamentals: 12, steps: 12, uncitedHours: 24};
export function healthRows(root, cfg, {fetch = false} = {}) {
  const nowZ = nowInZone(cfg), rows = [];
  const add = (measure, value, limit, fix, over = value > limit) => rows.push({measure, value, limit, fix, over});
  const decisions = loadDecisions(root, cfg).items.filter(d => (d.meta?.status || d.status || 'live') === 'live');
  const procedures = loadProcedures(root, cfg).items;
  const procText = procedures.map(p => p.rawText || `${JSON.stringify(p.meta || {})}\n${p.body || ''}`).join('\n');
  const pinned = decisions.filter(d => d.meta?.pin === 'true' || d.pin === true).length;
  add('pinned decisions (shown to every agent at start)', pinned, HEALTH_LIMITS.pinned, 'move each into a playbook it governs, or the charter');
  add('fundamentals', loadFundamentals(root, cfg).length, HEALTH_LIMITS.fundamentals, 'merge or drop one in records/fundamentals.md');
  const homeless = decisions.filter(d => !(d.meta?.pin === 'true' || d.pin === true) && !d.meta?.home && !procText.includes(d.id)).length;
  add('live rules with no home (a rule nobody reads before acting)', homeless, 0, 'recollector decide --name <id> --into <playbook>:<step>, or supersede it');
  {
    // Hooks run Recollector at the moments an agent forgets (claude-code.md). Each one stamps this clone when it runs, so
    // the evidence is whether they ran here, whatever harness or wrapper calls them: some hook in the last day, and once
    // hooks have run here for a day, the prompt hook that records the owner's words (4 Dec: a lead ran 24 hours with none).
    const stamps = existsSync(hookStampFile(root)) ? readFileSync(hookStampFile(root), 'utf8').split('\n').filter(Boolean).map(l => l.split('\t')) : [];
    const times = stamps.map(([, at]) => Date.parse(at) || 0).filter(Boolean), day = 24 * 3600e3, nowMs = Date.now();
    const lastPrompt = Math.max(0, ...stamps.filter(([s]) => s === 'prompt').map(([, at]) => Date.parse(at) || 0));
    const missing = [...(!times.length || nowMs - Math.max(...times) > day ? ['every hook'] : []),
      ...(times.length && nowMs - Math.min(...times) > day && nowMs - lastPrompt > day ? ['the prompt hook'] : [])];
    add('hooks that have not run on this machine in a day', missing.length, 0, missing.length ? `install them (recollector init --claude-code, or the project's install script, claude-code.md): ${missing.join(', ')}` : '');
  }
  // The guard against what bills the owner: config `guard` is a regex the matcher of a PreToolUse hook must match in the
  // project's or the user's Claude Code settings. A guard lost from settings is said at once, never found after the bill.
  if (cfg.raw.guard) {
    const re = new RegExp(cfg.raw.guard);
    const has = [join(root, '.claude', 'settings.json'), join(homedir(), '.claude', 'settings.json')].some(f => {
      try { return (JSON.parse(readFileSync(f, 'utf8')).hooks?.PreToolUse || []).some(e => re.test(e.matcher || '')); } catch { return false; }
    });
    add('the guard against what bills the owner, missing from settings', has ? 0 : 1, 0, has ? '' : `put back the PreToolUse hook whose matcher matches ${cfg.raw.guard} (.claude/settings.json)`);
  }
  {
    // Done is evidence: work closed in the last day without a proof the tool checked.
    const file = laneLogFile(root, cfg), nowZ = nowInZone(cfg);
    const rows = existsSync(file) ? readFileSync(file, 'utf8').split('\n').filter(Boolean).map(l => l.split('\t'))
      .filter(([stamp]) => nowZ.epochMs - stampMs(stamp, cfg, nowZ) < 24 * 3600000) : [];
    const bare = rows.filter(r => !r[4]);
    add('work done in a day with no proof the tool checked', bare.length, 0, bare.length ? `close with item done <id> --proof commit:<sha>@<branch>|run:<log>|mail:<commit>: ${bare.slice(-3).map(r => clip(r[2], 50)).join(', ')}` : '');
  }
  const longSteps = procedures.filter(p => !p.id.startsWith('product-') && !/^Retired:/.test(p.title || '')
    && [...(p.body || '').matchAll(/^\d+\. /gm)].length > HEALTH_LIMITS.steps).map(p => p.id);
  add('playbooks over twelve steps', longSteps.length, 0, longSteps.length ? `move mechanical steps into the tool: ${longSteps.join(', ')}` : '');
  const toolDirs = cfg.raw?.health?.toolDirs || [];
  const orphans = [];
  for (const dir of toolDirs) {
    const abs = join(root, dir);
    if (!existsSync(abs)) continue;
    for (const f of readdirSync(abs)) if (/\.(sh|mjs|js|py)$/.test(f) && !/\.test\./.test(f) && !procText.includes(f)) orphans.push(`${dir}/${f}`);
  }
  if (toolDirs.length) add('tools no playbook names (a second way to do a job)', orphans.length, 0, orphans.length ? `name it on its playbook's tool: line, or delete it: ${orphans.slice(0, 6).join(', ')}${orphans.length > 6 ? ' ...' : ''}` : '');
  const work = loadWork(root, cfg).items.filter(w => isLiveWork(w, cfg));
  const ideas = loadWork(root, cfg).items.filter(w => w.status === 'idea' && !CLOSED_STATUSES.has(w.status)).length;
  add('idea items among the work', ideas, 0, 'an idea is a backlog line, not an item: recollector item close <id> after writing it to records/backlog.md');
  const lanes = Object.keys(cfg.raw?.lanes || {});
  for (const id of lanes) {
    const lane = {id, ...cfg.raw.lanes[id]};
    const bytes = Buffer.byteLength(laneBoardFit(root, cfg, lane).join('\n'));
    add(`board ${id} bytes`, bytes, HEALTH_LIMITS.boardBytes, 'close finished items, merge duplicates, shorten next lines');
    const stale = laneItems(root, cfg, lane).filter(w => / STALE/.test(laneLine(w, cfg, nowZ))).length;
    add(`board ${id} stale items`, stale, 0, `recollector board ${id}: update or close each STALE line`);
  }
  const {allEntries, byCite} = loadWords(root, cfg);
  const cited = new Set();
  for (const r of [...work, ...decisions, ...procedures]) for (const c of extractCitedWordIds(r.rawText || `${Object.values(r.meta || {}).join('\n')}\n${r.body || ''}`)) cited.add(c);
  // An idea moved to the backlog keeps its cites on its line, and they still count as cited.
  const backlogPath = join(root, cfg.recordsDir, 'backlog.md');
  if (existsSync(backlogPath)) for (const c of extractCitedWordIds(readFileSync(backlogPath, 'utf8'))) cited.add(c);
  const old = allEntries.filter(w => !w.note && !cited.has(w.cite) && w.source !== 'relay' && w.source !== 'prompt'
    && nowZ.epochMs - (stampMs(w.time || w.date, cfg, nowZ) || nowZ.epochMs) > HEALTH_LIMITS.uncitedHours * 3600e3
    && nowZ.epochMs - (stampMs(w.time || w.date, cfg, nowZ) || 0) < 7 * 24 * 3600e3);
  add("the owner's words no record cites (last 7 days, older than a day)", old.length, 0, old.length ? `item update <id> --note ${old[0].cite}, or decide --words ${old[0].cite}` : '');
  add('NOT SAVED (shipped, not on its home branch)', shippedUnsaved(root, cfg, {fetch}).length, 0, 'recollector shipped --list, then merge each into its home today');
  const rep = repeatedUnnamed(root, cfg, procText);
  add('work run three times in a day that no playbook\'s tool covers', rep.length, 0, rep.length ? `make each the job's one tool and name it on its playbook: ${rep.slice(0, 5).map(r => `${repeatName(r.path)} (${r.n})`).join(', ')}` : '');
  const t = beforeTally(root);
  add('before waivers against stops (24h)', t.waved, Math.max(t.stopped, 1), 'a rule waved through twice is rewritten to stop only on what it can check', t.waved > t.stopped);
  return rows;
}
function cmdHealth(root, cfg, flags) {
  const rows = healthRows(root, cfg, {fetch: !flags.quick});
  for (const r of rows) console.log(`${r.over ? 'OVER' : 'ok  '}  ${r.measure}: ${r.value} (limit ${r.limit})${r.over && r.fix ? `\n      -> ${r.fix}` : ''}`);
  const over = rows.filter(r => r.over).length;
  console.log(over ? `health: ${over} of ${rows.length} over their limit` : `health: all ${rows.length} within their limits`);
}
function cmdBoard(root, cfg, flags, pos) {
  const lane = laneConfig(cfg, pos[0] || flags.lane, root);
  if (!lane) fail('usage: recollector board <lane>, or name this machine\'s lane once: recollector lane <id> --mine');
  for (const l of flags.compact ? laneBoardFit(root, cfg, lane) : laneBoard(root, cfg, lane)) console.log(l);
  if (flags.all) {
    for (const w of laneItems(root, cfg, lane).filter(w => ['idea', 'parked'].includes(laneGroup(w)))) console.log(`${laneGroup(w).toUpperCase()} ${laneLine(w, cfg, nowInZone(cfg))}`);
  }
}
// recollector lane <id> --goal <cite>[,<cite>]: keep the person's goal words for a lane (verbatim cites only).
// --drop-goal <cite> removes one. No cite, no goal: the board never shows an agent's paraphrase as the owner's.
function cmdLane(root, cfg, flags, pos) {
  const id = pos[0];
  if (!id) fail('usage: recollector lane <id> [--goal <cite>] [--drop-goal <cite>] [--name ...] [--holder ...] [--match <regex>]');
  // A records folder without a config file (the default init) gets one holding only the lanes.
  const path = join(root, 'records', 'config.json');
  const raw = existsSync(path) ? JSON.parse(readFileSync(path, 'utf8').replace(/^\uFEFF/, '')) : {};
  const lanes = (raw.lanes ??= {});
  const lane = (lanes[id] ??= {name: id});
  if (flags.name !== undefined) lane.name = optionText(flags.name);
  if (flags.holder !== undefined) lane.holder = optionText(flags.holder);
  if (flags.match !== undefined) lane.match = optionText(flags.match);
  if (flags.goal !== undefined) {
    // One cite, optionally with --excerpt: a verbatim part of the owner's words (checked here) when the whole message is long.
    const cite = optionText(flags.goal);
    const w = citedWords(root, cfg, [cite]).get(cite);
    if (!w) fail(`no words entry ${cite}: a goal is the owner's words, cited`);
    const norm = t => String(t || '').replace(/\s+/g, ' ').trim();
    const excerpt = flags.excerpt !== undefined ? norm(optionText(flags.excerpt)) : '';
    if (excerpt && w && !norm(w.quote).includes(excerpt)) fail(`--excerpt is not verbatim in ${cite}: copy it from their words`);
    lane.goal = laneGoals(lane).filter(g => !(g.cite === cite && (g.excerpt || '') === excerpt));
    lane.goal.push(excerpt ? {cite, excerpt} : {cite});
  }
  if (flags['drop-goal'] !== undefined) {
    const drop = new Set(parseList(flags['drop-goal']));
    lane.goal = laneGoals(lane).filter(g => !drop.has(g.cite));
  }
  writeFileAtomic(path, JSON.stringify(raw, null, 2) + '\n');
  if (flags.mine) writeFileSync(myLaneFile(root), `${id}\n`);
  console.log(`lane ${id}: ${lane.name}, ${lane.goal?.length || 0} goal cite(s)${flags.mine ? ', this machine\'s lane' : ''}`);
}
const STATUS_ASK = /\b(how(?:'s| is| are)\b.*\b(going|shaping|looking|doing)|status|progress|where (?:are|do) we|what(?:'s| is) left|plan|goals?|priorit|today|on track)\b/i;

function boardStateFile(root) { return beforeStampFile(root).replace(/recollector-before\.tsv$/, 'recollector-board.json'); }
function boardShownAgoMs(root) {
  try { return Date.now() - JSON.parse(readFileSync(boardStateFile(root), 'utf8')).at; } catch { return Infinity; }
}
function writeBoardShown(root) { try { writeFileSync(boardStateFile(root), JSON.stringify({at: Date.now()})); } catch {} }

// ── Procedures at the moment of action ─────────────────────────────────────
// A procedure's `on:` names the commands it governs: comma-separated plain substrings (case-insensitive) or /regex/
// entries, matched against a tool call (its name and command) or a draft. The pre hook prints the procedure's steps
// before such a call runs, and `before` prints them for a draft that names one. Nothing here refuses: a rule the project
// already learned is simply in front of the agent when it acts, because a rule recorded but not shown at the send is missed.
export function onMatchers(on) {
  // A /regex/ entry holds no comma: write alternatives with | instead.
  return String(on || '').split(',').map(part => part.trim()).filter(Boolean).map(part => {
    const re = part.match(/^\/(.+)\/([a-z]*)$/);
    if (re) { try { return new RegExp(re[1], re[2].includes('i') ? re[2] : re[2] + 'i'); } catch { return null; } }
    const lower = part.toLowerCase();
    return {test: text => text.toLowerCase().includes(lower)};
  }).filter(Boolean);
}

export function proceduresOn(root, cfg, text) {
  if (!text) return [];
  return loadProcedures(root, cfg).items.filter(p => onMatchers(p.on).some(m => m.test(text)));
}

// A job has one tool. Every place a procedure shows, its tool shows first, so nobody builds a second way.
export function oneTool(p) {
  return p.tool ? `THE ONE TOOL for this job: ${p.tool}. Use only it. A lesson about this job goes into it, never into a second tool, template or step.` : '';
}

// A product page converted to a spec reads as its generated spec everywhere a page is printed whole.
function pageBody(root, cfg, p) {
  if (!p.spec || !root) return p.body.trim();
  const {rules, tagged} = specLines(root, cfg, p.spec);
  return [...rules, ...tagged].join('\n').split('\n').slice(0, 24).join('\n') + `\n(all of it: recollector spec ${p.spec})`;
}
function procedureSteps(p, root = '', cfg = null) {
  const t = oneTool(p);
  return `PROCEDURE ${p.id} (${p.title}) governs this.${t ? ` ${t}` : ''} Every step applies:\n${pageBody(root, cfg, p)}`;
}

export function toolCallText(input) {
  const ti = input?.tool_input || {};
  const body = typeof ti.command === 'string' ? ti.command : JSON.stringify(ti);
  return `${input?.tool_name || ''} ${String(body).slice(0, 20000)}`;
}

const PRE_REPEAT_MS = 10 * 60 * 1000;
// Work done often becomes one tool at once. This is Recollector's own rule, the same in every project. The tool hook sees every command, so it counts what agents run: a script, or the same long hand-made command.
// The third run in a day that no playbook's tool covers prints one line saying to make it the job's tool, and health counts
// what is still uncovered. A test run and Recollector's own commands are never counted.
const REPEAT_RUNS = 3, REPEAT_HOURS = 24;
const INTERPRETERS = new Set(['bash', 'sh', 'node', 'python', 'python3', 'bun', 'deno']);
const WRAPPERS = new Set(['timeout', 'nohup', 'env', 'time', 'exec', 'setsid', 'nice']);
// The scripts a shell command runs: each segment's program, past env assignments and wrappers, when it is an interpreter
// with a script file or a script path itself. `cat x.sh` reads a script and runs none. A test run is never counted.
export function scriptsRun(command) {
  const out = new Set(), text = String(command);
  if (/\s--test\b/.test(text)) return [];
  for (const segment of text.split(/&&|\|\||[;&|\n()]/)) {
    const tokens = segment.trim().split(/\s+/).filter(Boolean);
    while (tokens.length && (/^[A-Za-z_]\w*=/.test(tokens[0]) || WRAPPERS.has(tokens[0]) || /^\d+[smh]?$/.test(tokens[0]))) tokens.shift();
    if (!tokens.length) continue;
    let path = '';
    if (INTERPRETERS.has(tokens[0].replace(/^.*\//, ''))) path = tokens.slice(1).find(t => !t.startsWith('-')) || '';
    else if (/\//.test(tokens[0])) path = tokens[0];
    path = path.replace(/^["']|["']$/g, '');
    if (!/\.(?:sh|mjs|cjs|js|py)$/.test(path) || /node_modules|\.test\.(?:mjs|js)$|\brecollector\.mjs$/.test(path)) continue;
    out.add(path.replace(/^\.\//, ''));
  }
  return [...out];
}
// A hand-made command an agent may be repeating: three or more steps and 120 characters or more, with quoted text, hashes and
// numbers made general so the same labor on another commit counts as the same. A heredoc counts by its first line.
export function commandShape(command) {
  let text = String(command).trim();
  if (/<</.test(text)) text = text.split('\n')[0];
  if (/\s--test\b|\brecollector\.mjs\b/.test(text) || text.length < 120 || text.split(/&&|\|\||[;|\n]/).filter(x => x.trim()).length < 3) return null;
  return text.replace(/'[^']*'|"(?:[^"\\]|\\.)*"/g, 'Q').replace(/\b[0-9a-f]{7,40}\b/g, 'H').replace(/\d+/g, 'N').replace(/\s+/g, ' ').slice(0, 300);
}
function hookStampFile(root) { return beforeStampFile(root).replace(/recollector-before\.tsv$/, 'recollector-hooks.tsv'); }
function commandsFile(root) { return beforeStampFile(root).replace(/recollector-before\.tsv$/, 'recollector-commands.tsv'); }
const REPEAT_SHAPE = 'shape:';
export function repeatedUnnamed(root, cfg, procText = null) {
  const file = commandsFile(root);
  if (!existsSync(file)) return [];
  const since = Date.now() - REPEAT_HOURS * 3600e3, counts = new Map();
  for (const line of readFileSync(file, 'utf8').split('\n')) {
    const [at, path] = line.split('\t');
    if (!path || !(Date.parse(at) >= since)) continue;
    counts.set(path, (counts.get(path) || 0) + 1);
  }
  const text = procText ?? loadProcedures(root, cfg).items.map(p => p.rawText || `${JSON.stringify(p.meta || {})}\n${p.body || ''}`).join('\n');
  // A script is covered when a playbook names it. A repeated command is covered when every script it runs is named, and a
  // command that runs no script is never covered: it is labor waiting for its tool.
  const covered = path => {
    if (!path.startsWith(REPEAT_SHAPE)) return text.includes(basename(path));
    const scripts = scriptsRun(path.slice(REPEAT_SHAPE.length));
    return scripts.length > 0 && scripts.every(s => text.includes(basename(s)));
  };
  return [...counts].filter(([path, n]) => n >= REPEAT_RUNS && !covered(path)).map(([path, n]) => ({path, n}));
}
const repeatName = path => path.startsWith(REPEAT_SHAPE) ? `the command \`${clip(path.slice(REPEAT_SHAPE.length), 110)}\`` : path;
function noteRepeats(root, cfg, input) {
  const command = input.tool_input?.command || '';
  const shape = commandShape(command);
  const keys = [...scriptsRun(command), ...(shape ? [REPEAT_SHAPE + shape] : [])];
  if (!keys.length) return '';
  const file = commandsFile(root), at = new Date().toISOString();
  try { appendFileSync(file, keys.map(p => `${at}\t${p}`).join('\n') + '\n'); } catch { return ''; }
  const hits = repeatedUnnamed(root, cfg).filter(r => keys.includes(r.path) && r.n === REPEAT_RUNS);
  return hits.map(r => `REPEATED WORK: ${repeatName(r.path)} ran ${r.n} times in ${REPEAT_HOURS} hours and no playbook's tool covers it. Recollector: work done often becomes the job's one tool, that turn. Make it now (in the tools folder, named on its playbook's tool: line), or use the tool its playbook already names.`).join('\n');
}

function hookPre(root, cfg, input) {
  const repeats = noteRepeats(root, cfg, input);
  const hits = proceduresOn(root, cfg, toolCallText(input));
  if (!hits.length) {
    if (repeats) console.log(JSON.stringify({hookSpecificOutput: {hookEventName: 'PreToolUse', additionalContext: repeats}}));
    return;
  }
  const file = beforeStampFile(root).replace(/recollector-before\.tsv$/, 'recollector-pre-shown.json');
  let shown = {};
  try { shown = JSON.parse(readFileSync(file, 'utf8')); } catch {}
  const nowMs = Date.now(), fresh = hits.filter(p => !(nowMs - (shown[p.id] || 0) < PRE_REPEAT_MS));
  if (!fresh.length) {
    if (repeats) console.log(JSON.stringify({hookSpecificOutput: {hookEventName: 'PreToolUse', additionalContext: repeats}}));
    return;
  }
  for (const p of fresh) shown[p.id] = nowMs;
  try { writeFileSync(file, JSON.stringify(shown)); } catch {}
  const context = [repeats, ...fresh.map(procedureSteps)].filter(Boolean).join('\n\n');
  console.log(JSON.stringify({hookSpecificOutput: {hookEventName: 'PreToolUse', additionalContext: context.slice(0, HOOK_BUDGET)}}));
}

async function cmdHook(root, cfg, sub, flags = {}) {
  let input = {};
  if (!process.stdin.isTTY) {
    const raw = readFileSync(0, 'utf8');
    try { input = JSON.parse(raw); } catch { input = {prompt: raw}; }
    if (!input || typeof input !== 'object') input = {prompt: raw};
  }
  const lane = laneConfig(cfg, flags.lane, root);
  // Each hook leaves a stamp in this clone when it runs, so health can tell from evidence whether this machine's hooks work.
  try { appendFileSync(hookStampFile(root), `${sub}\t${new Date().toISOString()}\n`); } catch {}
  if (sub === 'tool') return hookTool(root, cfg, lane, input);
  if (sub === 'pre') return hookPre(root, cfg, input);
  if (sub === 'start') {
    const startProcedures = () => loadProcedures(root, cfg).items.filter(p => /\bsession start\b/i.test(p.when));
    if (!lane) {
      await cmdNow(root, cfg, {});
      // The project's own start procedure, whole, every start: its steps are what a restart undoes.
      for (const p of startProcedures()) console.log(`\nSTART PROCEDURE (${p.file}, do every step now):\n${p.body.trim()}`);
      return;
    }
    // With a lane: the board is the state, so a compacted or restarted lead knows the goal and the work at once. The
    // whole start procedure prints only on a fresh container (source startup), where its setup steps are needed.
    const head = loadFundamentals(root, cfg).map((line, i) => `${i + 1}. ${line}`);
    const allDecs = loadDecisions(root, cfg).items;
    const mission = activeMission(allDecs, loadWords(root, cfg).byCite, cfg);
    const top = [...recollectorRuleLines(), 'FUNDAMENTALS (this project):', ...head, ...(mission ? [clip(mission.title.replace(/^MISSION:?\s*/i, 'MISSION: '), 400)] : []), ''];
    const used = top.join('\n').length + 400;
    for (const l of [...top, ...withinBudget(laneBoardFit(root, cfg, lane, Math.min(HEALTH_LIMITS.boardBytes, HOOK_BUDGET - used)), HOOK_BUDGET - used, lane)]) console.log(l);
    writeBoardShown(root);
    const source = String(input.source || 'startup');
    if (source === 'startup') {
      for (const p of startProcedures()) console.log(`\nA fresh session: run \`recollector brief ${p.id}\` and do every step (${p.file}). Other lanes and promises: recollector now.`);
    } else {
      console.log(`\n(${source}: the board above is where the lane stands. Other lanes, loose ends and promises: recollector now. Before a task: recollector brief <task>.)`);
    }
    return;
  }
  if (sub === 'prompt') {
    // Never write a pasted secret or API key into the words record.
    const text = redactKeys(String(input.prompt ?? '').trim());
    const skipped = [].concat(cfg.raw.hookSkip || []).some(pattern => new RegExp(pattern, 'i').test(text));
    if (!text || text.startsWith('/') || skipped) return;
    const relay = isRelayPrompt(text);
    // The lane of the lead the owner sent it to, so only that lead's board lists it as the owner's newest words, and another
    // lead never starts work that was sent to someone else.
    const toLane = process.env.RECOLLECTOR_LANE || readMyLane(root);
    const cite = withRecordsLock(root, () => cmdWord(root, cfg, {source: relay ? 'relay' : 'prompt', ...(toLane ? {lane: toLane} : {}), ...(isCorrection(text) ? {tags: 'correction'} : {})}, [text], true));
    const allDecs = loadDecisions(root, cfg).items;
    const wordsByCite = loadWords(root, cfg).byCite;
    const workItems = loadWork(root, cfg).items;
    // What a frontier agent needs on every message, in the fewest words: the fundamentals, the mission, the decisions that
    // really match these words (three at most, none on filler), a promise that is overdue or due within six hours, and the
    // procedures only when the message corrects the agent.
    const mission = activeMission(allDecs, wordsByCite, cfg);
    if (!lane) printFundamentals(root, cfg);
    if (mission) console.log(clip(mission.title.replace(/^MISSION:?\s*/i, 'MISSION: '), 160));
    if (lane) {
      // The board when the owner asks how it goes, names the lane's work, or it has not been shown for two hours. One line otherwise.
      const re = laneWordsMatch(lane);
      if (!relay && (STATUS_ASK.test(text) || (re && re.test(text)) || boardShownAgoMs(root) > 2 * 3600000)) {
        for (const l of withinBudget(laneBoardFit(root, cfg, lane, Math.min(HEALTH_LIMITS.boardBytes, HOOK_BUDGET - 1500)), HOOK_BUDGET - 1500, lane)) console.log(l);
        writeBoardShown(root);
      } else {
        const items = laneItems(root, cfg, lane);
        const n = g => items.filter(w => laneGroup(w) === g).length;
        const nowZ = nowInZone(cfg);
        const stale = items.filter(w => / STALE\)/.test(laneLine(w, cfg, nowZ))).length;
        console.log(`BOARD ${lane.id}: ${n('flight')} in flight, ${n('waiting')} waiting, ${n('next')} next${stale ? `, ${stale} STALE (fix them this turn)` : ''} (recollector board ${lane.id}).`);
      }
    }
    const found = findDecisions(root, cfg, text, {decisions: allDecs, wordsByCite, minScore: HOOK_DECISION_SCORE}).filter(d => d.id !== mission?.id).slice(0, lane ? 2 : 3);
    if (found.length) {
      // A decision's title is an agent's line. Only the quoted words are the owner's: say as theirs only what the quote holds.
      console.log("RECORDED DECISIONS (the line is ours, the quote is the owner's):");
      for (const d of found) {
        console.log(`- ${clip(d.title, 140)}`);
        const w = (d.words || []).map(c => wordsByCite.get(c)).find(x => x && x.source !== 'relay');
        if (w) console.log(`  their words ${shortStamp(w.time || w.date)}: "${clip(w.quote.replace(/\s+/g, ' '), 200)}"`);
      }
    }
    const nowZ = nowInZone(cfg);
    const owed = workItems.filter(w => isLiveWork(w, cfg) && (w.tags.includes('promise') || (lane && w.meta.lane === lane.id)) && w.due && (!lane || w.meta.lane === lane.id)).filter(w => {
      const due = parseTimestamp(w.due, nowZ.offsetMs, cfg.timezone);
      return due && due.epochMs - nowZ.epochMs <= 6 * 3600000;
    });
    if (owed.length) {
      console.log('PROMISED (overdue or due within 6h):');
      for (const w of owed.slice(0, 2)) console.log(`- ${clip(w.title, 80)} due ${w.due.slice(5, 16)}`);
      if (owed.length > 2) console.log(`  + ${owed.length - 2} more: recollector now`);
    }
    if (isCorrection(text)) {
      for (const p of proceduresFor(root, cfg, text, lane ? 1 : 2)) {
        if (oneTool(p)) console.log(oneTool(p));
        console.log(`HOW WE DO IT (${p.file}: follow every step before you act on this message):\n  ${pageBody(root, cfg, p).split('\n').map(l => clip(l, 320)).join('\n  ')}`);
      }
      markLesson(root, {cite});
      console.log(`CORRECTION: the lesson goes where it is read first, then the fix: \`recollector decide "<the rule>" --words ${cite} --into <playbook>:<step>\`, or a line of the job's tool with a test.`);
    }
    if (!relay) console.log(`Decides something? recollector decide "<one line>" --words ${cite}`);
    return;
  }
  if (sub === 'send') return hookSend(root, cfg, input);
  if (sub !== 'stop') fail('usage: recollector hook start|prompt|send|stop');
  // The stop hook asks one thing: did this turn's reply go through `before`? It never re-reads a reply that did, and it
  // says nothing when it did, so it costs nothing on a checked turn. A turn starts at the last message that is not a tool result.
  if (input.stop_hook_active || !input.transcript_path || !existsSync(input.transcript_path)) return;
  let last = '';
  let checked = false;
  for (const row of readFileSync(input.transcript_path, 'utf8').split('\n')) {
    if (!row.trim()) continue;
    let entry;
    try { entry = JSON.parse(row); } catch { continue; /* a line still being written */ }
    const parts = Array.isArray(entry.message?.content) ? entry.message.content : [];
    if (entry.type === 'user' && !entry.isMeta && (typeof entry.message?.content === 'string' || parts.some(part => part.type === 'text'))) {
      last = ''; checked = false;
    } else if (entry.type === 'assistant') {
      if (typeof entry.message?.content === 'string' && entry.message.content.trim()) last = entry.message.content;
      for (const part of parts) {
        if (part.type === 'text' && part.text.trim()) last = part.text;
        if (part.type === 'tool_use' && /recollector(?:\.mjs)?\b[^\n]*\bbefore\b/.test(JSON.stringify(part.input || {}))) checked = true;
      }
    }
  }
  if (!last.trim() || checked || isStamped(root, last)) return;
  const {ruleOut, rules} = beforeReport(root, cfg, last, {kind: 'message'});
  if (!rules.length) return;
  stampDraft(root, last, 'stop hook shown');
  console.log(JSON.stringify({decision: 'block', reason: `This reply breaks a RULE line in the procedures and did not go through \`recollector before\` this turn. The records say:\n${ruleOut.join('\n')}\nIf it breaks one of these lines, send the corrected reply. If it does not, end the turn without another message.`}));
}

// hook send: a harness calls this before a tool sends something out (Claude Code: PreToolUse on its file, message and
// session tools). Text already passed by `before` goes through. Otherwise the same report runs on what is being sent: a
// RULE it breaks refuses the send until the draft obeys or `before --ok` records why it does. A send that breaks no rule
// goes through at once: a hook never stops an obeying send only to show lines.
function sendPieces(input) {
  const ti = input.tool_input || {};
  const base = input.cwd || process.cwd();
  const pieces = [];
  for (const f of [].concat(ti.files || [], ti.file_path || [])) {
    const path = resolve(base, String(f));
    pieces.push(`(file ${basename(path)})`);
    try {
      if (statSync(path).size > 1 << 20) continue;
      const buf = readFileSync(path);
      if (!buf.subarray(0, 8192).includes(0)) pieces.push(buf.toString('utf8'));
    } catch { /* a missing file is the tool's error to report */ }
  }
  for (const key of ['caption', 'message', 'prompt', 'append_system_prompt', 'text', 'body', 'content']) {
    if (typeof ti[key] === 'string' && ti[key].trim()) pieces.push(ti[key]);
  }
  return pieces;
}
function hookSend(root, cfg, input) {
  const ti = input.tool_input || {};
  const base = input.cwd || process.cwd();
  const filePaths = [].concat(ti.files || [], ti.file_path || []).map(f => resolve(base, String(f)));
  const pieces = sendPieces(input).filter(p => !/^\(file [^)]*\)$/.test(p));
  if (!pieces.length) return;
  // Each part that already passed `before` (a packet, a mail) goes through; only the rest is checked now.
  if (isStamped(root, pieces.join('\n\n'))) return;
  const unchecked = pieces.filter(p => !isStamped(root, p));
  if (!unchecked.length) return;
  const draft = unchecked.join('\n\n');
  const {ruleOut, rules} = beforeReport(root, cfg, draft, {paths: filePaths});
  if (!rules.length) { stampDraft(root, draft, 'hook send: no rule broken'); return; }
  logStop(root, rules);
  const reason = `Not sent: it breaks RULE lines in the procedures. Change it to obey them, or if it already does, run recollector before <the text or file> --ok "<why>" and send again.\n${ruleOut.join('\n')}`;
  console.log(JSON.stringify({hookSpecificOutput: {hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: reason}}));
}

// The Claude Code tools that send something out of a session. Add a harness's own send tools to this matcher.
const CLAUDE_SEND_TOOLS = 'SendUserFile|mcp__claude-code-remote__send_message|mcp__claude-code-remote__create_session';
function writeClaudeHooks(root) {
  const path = join(root, '.claude', 'settings.json');
  let settings = {};
  try { if (existsSync(path)) settings = JSON.parse(readFileSync(path, 'utf8')); }
  catch { return 'kept existing (not JSON)'; }
  let added = 0;
  const add = (event, sub, matcher) => {
    const list = ((settings.hooks ??= {})[event] ??= []);
    if (JSON.stringify(list).includes(`recollector hook ${sub}`)) return;
    list.push({...(matcher ? {matcher} : {}), hooks: [{type: 'command', command: `npx recollector hook ${sub}`}]});
    added++;
  };
  add('SessionStart', 'start');
  add('UserPromptSubmit', 'prompt');
  add('PreToolUse', 'send', CLAUDE_SEND_TOOLS);
  add('Stop', 'stop');
  if (added) writeFileAtomic(path, JSON.stringify(settings, null, 2) + '\n');
  return added ? `${added} hook(s) written` : 'kept existing';
}

// Last, so every const above is initialized before a command runs (a call above them threw ReferenceError).
if (isDirectEntry()) await main();
