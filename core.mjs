import {execFileSync, spawnSync} from 'node:child_process';
import {createHash, randomUUID} from 'node:crypto';
import {appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, rmdirSync, statSync, unlinkSync, writeFileSync} from 'node:fs';
import {basename, dirname, join, relative, resolve} from 'node:path';
import {assertCites, unquotedFigures} from './cite.mjs';
import {applyAskFields, cmdDecideChoice, matchNoDecisions, parsePipeList, resolveParkStatus} from './choice.mjs';
import {ensureMergeDriver, mergeItem, MERGE_DRIVER} from './merge-item.mjs';

export {ensureMergeDriver, MERGE_DRIVER};

const KEY_SHAPE_SRC = String.raw`(?:4\/0A[\w-]{20,}|\b(?:re_[A-Za-z0-9]{6,}_[A-Za-z0-9]{16,}|sk-(?:ant-|proj-)?[A-Za-z0-9_-]{20,}|gh[pousr]_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{40,}|AKIA[0-9A-Z]{16}|xox[abprs]-[A-Za-z0-9-]{10,}|AIza[A-Za-z0-9_-]{35}|glpat-[A-Za-z0-9_-]{20,}))(?![A-Za-z0-9_-])`;
const KEY_ONLY_RE = new RegExp(KEY_SHAPE_SRC, 'g');
const CREDENTIAL_RE = new RegExp(`${KEY_SHAPE_SRC}|-----BEGIN (?:[A-Z0-9 ]+ )?PRIVATE KEY-----`);
export const SECRET_SHAPE_RE = new RegExp(`${KEY_SHAPE_SRC}|-----BEGIN (?:[A-Z0-9 ]+ )?PRIVATE KEY-----`, 'g');
export const redactKeys = text => String(text).replace(KEY_ONLY_RE, '[key removed]');

export function containsCredential(text, cfg = null) {
  const s = String(text ?? '');
  if (!s) return false;
  if (CREDENTIAL_RE.test(s)) return true;
  for (const pat of [].concat(cfg?.raw?.secretPatterns || [])) {
    try { if (new RegExp(pat).test(s)) return true; } catch {}
  }
  return false;
}

export function redactSecrets(text, cfg = null) {
  let out = String(text).replace(/\b(?:sk-|AIza|gh[pousr]_|github_pat_|xox[abprs]-|4\/0A)[A-Za-z0-9_-]{12,}|\b[A-Za-z0-9]{32,}\b/g, m =>
    /^(?:sk-|AIza|gh[pousr]_|github_pat_|xox|4\/0A)/.test(m) || (/[a-z]/.test(m) && /[A-Z]/.test(m) && /\d/.test(m)) ? '[key removed]' : m);
  for (const pat of [].concat(cfg?.raw?.secretPatterns || [])) out = out.replace(new RegExp(pat, 'g'), '[key removed]');
  return out;
}

export function cachePath(root) {
  const dir = gitOut(root, ['rev-parse', '--git-common-dir'], 5000).trim();
  return dir ? join(dir.startsWith('/') ? dir : join(root, dir), 'recollector-reconcile.json') : null;
}
export function readCache(root) {
  const p = cachePath(root);
  try { return p && existsSync(p) ? JSON.parse(readFileSync(p, 'utf8')) : null; } catch { return null; }
}

export function needPlugin(cfg, name) {
  if (!cfg.plugins.includes(name)) fail(`${name} is off. Turn it on: npx recollector init --with ${name}`);
  return cfg;
}

export const dispositionsPath = cfg => cfg?.raw?.reconcile?.dispositions || cfg?.raw?.dispositions || `${cfg?.recordsDir || 'records'}/dispositions.tsv`;

export const DEFAULT_STATUSES = ['running', 'waiting on the owner', 'blocked', 'queued', 'idea', 'done', 'declined', 'parked'];
export const CLOSED_STATUSES = new Set(['done', 'declined', 'superseded']);
export const CLOCK_GRACE_MS = 5 * 60 * 1000;
export const WORK_KEY_ORDER = ['id', 'title', 'area', 'status', 'priority', 'holder', 'lane', 'where', 'next', 'agent_note', 'question', 'options', 'asked', 'answered', 'due', 'minutes', 'done_when', 'updated', 'status_inferred', 'words', 'tags', 'view', 'section', 'order', 'branches', 'evidence', 'proof'];
export const DECISION_KEY_ORDER = ['id', 'title', 'area', 'status', 'pin', 'once', 'home', 'spec', 'test', 'topics', 'words', 'supersedes', 'superseded_by', 'beside', 'updated'];
export const PROCEDURE_KEY_ORDER = ['id', 'title', 'owner', 'when', 'on', 'tool', 'updated', 'words', 'replaced', 'tags', 'section', 'order'];
export const FUNDAMENTALS_MAX = 12;
export const FUNDAMENTAL_WORDS = 20;
export const SPEC_MAX_BYTES = 4096;
export const BOARD_BUDGET_BYTES = 4096;
export const PAGE_LINES = 40;
export const PAGE_CHARS = 4000;
export const CITE_RE = /\d{4}-\d\d-\d\d#w-[\w-]+/g;
export const TIME_FLAGS = new Set(['time', 'date', 'updated', 'timestamp', 'at', 'sent']);

export const recollectorRuleLines = cfg => { const rules = [].concat(cfg?.raw?.rules || []); return rules.length ? ['RULES:', ...rules.map((l, i) => `${i + 1}. ${l}`)] : []; };

export const posix = p => String(p).replace(/\\/g, '/');
export const escRegex = s => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
export const fail = msg => { throw new Error(msg); };
export const clip = (str, max = 120) => { const c = String(str || '').replace(/\s+/g, ' ').trim(); return c.length > max ? c.slice(0, max - 3).replace(/[\ud800-\udbff]$/, '') + '...' : c; };
export const optionText = v => (typeof v === 'string' ? v.trim() : '');
export const optionBody = v => (v === '-' ? readFileSync(0, 'utf8').trim() : optionText(v));
export const draftHash = text => createHash('sha256').update(String(text).replace(/\s+/g, ' ').trim()).digest('hex');
export const isRelayPrompt = text => /^(?:@["“]|<cross-session-message\b)/.test(String(text || '').trim());
export const parseList = val => (val ? String(val).split(',').map(s => s.trim()).filter(Boolean) : []);
export const normalizeStatus = (raw, cfg) => { const t = String(raw || '').trim(); return cfg?.statuses.find(s => s.toLowerCase() === t.toLowerCase()) || t; };
const nextWithoutTime = text => String(text).trim().replace(/^(?:\d{1,2} [A-Z][a-z]{2} )?\d{1,2}:\d[\dxX](?: [A-Z]{2,5})?(?: \d{1,2} [A-Z][a-z]{2})?:?\s+/, '');

const UPLOAD_REPORT_RE = /^(?:\S+ (?:is|are) (?:complete|ready|packaged)|\S+ return\b|(?:I've|I have|Your|Completed|The completed)\b)/i;
export function typedWithUpload(text) {
  const m = /^@["“][^"”\n]*["”]\s*([\s\S]*)$/.exec(String(text || '').trim());
  if (!m) return '';
  const cut = m[1].search(/\n[ \t\r]*\n/), typed = cut > 0 ? m[1].slice(0, cut).trim() : '';
  return typed && typed.length <= 600 && !UPLOAD_REPORT_RE.test(typed) ? typed : '';
}

const CORRECTION_RE = /\b(?:why\s+(?:is|are|did|didn't|does|doesn't|do|would|isn't|aren't|wasn't|haven't|hasn't)|you\s+(?:didn't|did\s+not|forgot|keep|still|said|missed|broke|made|never)|still\s+(?:not|isn't|doesn't|broken|wrong)|not\s+what\s+i\s+asked|wrong|broken|failure|mistakes?|should\s+have|shouldn't\s+have|told\s+you|how\s+many\s+times|stop\s+(?:doing|saying)|don't\s+say|f+u+c+k\w*|shit|garbage)\b/i;
const CORRECTION_OPEN_RE = /^(?:no|nope|nah)\b(?![,.!]?\s+(?:rush|worries|problem|need)\b)|^i\s+mean(?:t)?\b|\bi\s+said\b|\b(?:avoid|prevent)\s+this\b|\bever\s+again\b|\bhappening\s+ever\b|\bthat'?s\s+not\s+(?:what|how|it)\b/i;
export function isCorrection(text) {
  const t = String(text || '').trim();
  if (!t || isRelayPrompt(t)) return false;
  return CORRECTION_RE.test(t.slice(0, 2000)) || CORRECTION_OPEN_RE.test(t.slice(0, 2000));
}

export function formatList(arr) {
  const seen = new Set(), out = [];
  for (const item of arr || []) { const s = String(item || '').trim(); if (s && !seen.has(s)) { seen.add(s); out.push(s); } }
  return out.join(', ');
}

export function repoPath(value) {
  const p = posix(value || '').replace(/^\.\//, '').replace(/\/+$/, '');
  if (!p || p.startsWith('/') || /^[A-Za-z]:/.test(p) || p.split('/').some(s => ['.', '..', '.git'].includes(s.toLowerCase()))) fail(`expected a path inside the project: ${value}`);
  return p;
}

export function extractOriginalText(body) {
  return body ? body.split(/(?:^|\n)## Log\b/)[0].split('\n').filter(l => !/^<!-- [a-z_]+: .* -->$/.test(l.trim())).join('\n').trim() : '';
}


export function gitTry(root, args, timeout = 15000, extra = {}) {
  if (!existsSync(join(root, '.git'))) return {ok: false, status: 1, stdout: '', stderr: 'not a git repository'};
  const r = spawnSync('git', ['-c', 'core.quotepath=false', '-C', root, ...args], {
    encoding: 'utf8', maxBuffer: 32 << 20, timeout, ...extra,
  });
  return {ok: r.status === 0 && !r.error, status: r.status ?? 1, stdout: r.stdout || '', stderr: r.stderr || ''};
}

export const gitOut = (root, args, timeout = 15000) => {
  const r = gitTry(root, args, timeout);
  return r.ok ? r.stdout : '';
};

export function hasGitRemote(root, remote = 'origin') {
  const r = gitTry(root, ['remote', 'get-url', remote], 5000);
  return r.ok && Boolean(r.stdout.trim());
}

export const cleanBranchRef = branch => String(branch || '').trim().replace(/^refs\/(?:remotes\/[^/]+\/|heads\/)/, '').replace(/^origin\//, '');

export function resolveBranchRef(root, branch, remote = 'origin') {
  const clean = cleanBranchRef(branch);
  if (!clean) return '';
  for (const ref of [`refs/remotes/${remote}/${clean}`, `refs/heads/${clean}`]) {
    if (gitTry(root, ['rev-parse', '--verify', '-q', ref], 5000).ok) return ref;
  }
  return '';
}


export function writeFileAtomic(path, content) {
  mkdirSync(dirname(path), {recursive: true});
  const tmp = `${path}.${randomUUID()}.tmp`;
  try { writeFileSync(tmp, content, {flag: 'wx'}); renameSync(tmp, path); }
  finally { rmSync(tmp, {force: true}); }
}

export function appendRowAtomic(path, line) {
  const prev = existsSync(path) ? readFileSync(path, 'utf8') : '';
  const sep = prev && !prev.endsWith('\n') ? '\n' : '';
  const body = String(line).endsWith('\n') ? String(line) : `${line}\n`;
  writeFileAtomic(path, `${prev}${sep}${body}`);
}

const lockDepth = new Map();

const lockKey = (root, dir) => { let key = resolve(root); try { key = realpathSync(key); } catch {} return `${key}\0${dir}`; };
export const recordsLockHeld = root => lockDepth.has(lockKey(root, join(root, 'records', '.recollector-lock')));
export const withRecordsLock = (root, fn) => withLock(root, join(root, 'records', '.recollector-lock'), fn);
export const withWordsLock = (root, fn) => withLock(root, gitStateFile(root, 'recollector-words.lock'), fn);

function withLock(root, dir, fn, waitMs = 30000) {
  const key = lockKey(root, dir);
  const depth = lockDepth.get(key) || 0;
  if (depth > 0) {
    lockDepth.set(key, depth + 1);
    try { return fn(); }
    finally { lockDepth.set(key, depth); }
  }
  const owner = join(dir, `${process.pid}-${randomUUID()}`);
  mkdirSync(dirname(dir), {recursive: true});
  const delay = new Int32Array(new SharedArrayBuffer(4)), deadline = Date.now() + waitMs;
  while (true) {
    try { mkdirSync(dir); break; }
    catch (err) {
      if (err.code !== 'EEXIST') throw err;
      if (Date.now() >= deadline) fail(`timed out waiting for ${posix(relative(root, dir))}`);
      let lock;
      try { [lock] = readdirSync(dir); } catch (e) { if (e.code === 'ENOENT') continue; throw e; }
      if (lock) {
        try { process.kill(Number(lock.split('-')[0]), 0); }
        catch (e) { if (e.code === 'ESRCH') { try { unlinkSync(join(dir, lock)); rmdirSync(dir); } catch (e2) { if (e2.code !== 'ENOENT') throw e2; } } }
      } else if (Date.now() - (statSync(dir, {throwIfNoEntry: false})?.mtimeMs ?? Date.now()) > 2000) {
        try { rmdirSync(dir); } catch (e2) { if (!['ENOENT', 'ENOTEMPTY', 'EEXIST'].includes(e2.code)) throw e2; }
      }
      Atomics.wait(delay, 0, 0, 15);
    }
  }
  lockDepth.set(key, 1);
  try { writeFileSync(owner, '', {flag: 'wx'}); return fn(); }
  finally {
    lockDepth.delete(key);
    rmSync(owner, {force: true});
    try { rmdirSync(dir); } catch {}
  }
}

export function gitStateFile(root, name) {
  const dotGit = join(root, '.git');
  try {
    if (existsSync(dotGit) && statSync(dotGit).isDirectory()) return join(dotGit, name);
    if (existsSync(dotGit)) return resolve(root, execFileSync('git', ['rev-parse', '--git-path', name], {cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore']}).trim());
  } catch {}
  return join(root, `.${name}`);
}


function workPriority(value, fallback) {
  const p = String(value === true ? '' : value || '').trim().toUpperCase();
  if (p && !/^P[012]$/.test(p)) fail('--priority must be P0, P1 or P2');
  return p || fallback;
}
function parseMinutes(raw) {
  const clean = String(raw ?? '').trim();
  if (!clean || /^(?:none|clear|-)$/i.test(clean)) return '';
  const m = /^(\d+(?:\.\d+)?)\s*(?:m(?:in(?:ute)?s?)?)?$/i.exec(clean);
  if (!m || !(Number(m[1]) > 0)) fail(`invalid --minutes "${raw}" (expected a positive number of minutes, e.g. 5 or 15)`);
  return String(Number(m[1]));
}
export function rejectInventedTimeFlags(flags, allow = null) {
  for (const f of TIME_FLAGS) {
    if (allow?.has(f)) continue;
    if (flags[f] !== undefined) fail(`Refused: --${f} is not allowed. Times come from the system clock and are never invented.`);
  }
}

export const systemTimezone = () => { try { return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'; } catch { return 'UTC'; } };
function defaultTzLabel(timeZone, date = new Date()) {
  if (timeZone === 'UTC' || timeZone === 'Etc/UTC') return 'UTC';
  try {
    const name = new Intl.DateTimeFormat('en-US', {timeZone, timeZoneName: 'short'}).formatToParts(date).find(p => p.type === 'timeZoneName')?.value;
    if (name && /^[A-Za-z0-9/_+-]+$/.test(name)) return name;
  } catch {}
  return timeZone;
}

export function parseDurationMs(value, fallbackHours = null) {
  if (typeof value === 'number' && Number.isFinite(value) && value > 0) return Math.round(value * 3600000);
  if (typeof value === 'string' && value.trim()) {
    const clean = value.trim();
    if (/^\d+(?:\.\d+)?$/.test(clean)) return Math.round(Number(clean) * 3600000);
    const ms = /^\+?\s*(\d+(?:\.\d+)?)\s*ms$/i.exec(clean);
    if (ms) return Math.max(10, Math.round(Number(ms[1])));
    const sec = /^\+?\s*(\d+(?:\.\d+)?)\s*s(?:ec(?:ond)?s?)?$/i.exec(clean);
    if (sec) return Math.max(10, Math.round(Number(sec[1]) * 1000));
    const s = /^\+?\s*(\d+(?:\.\d+)?)\s*(m(?:in(?:ute)?s?)?|h(?:(?:ou)?rs?)?|d(?:ays?)?)$/i.exec(clean);
    if (s) return Math.round(Number(s[1]) * ({d: 86400000, h: 3600000, m: 60000}[s[2][0].toLowerCase()]));
    const m = /^\+?\s*(?:(\d+(?:\.\d+)?)\s*d)?\s*(?:(\d+(?:\.\d+)?)\s*h)?\s*(?:(\d+(?:\.\d+)?)\s*m)?$/i.exec(clean);
    if (m && (m[1] || m[2] || m[3])) return Math.round((Number(m[1] || 0) * 86400 + Number(m[2] || 0) * 3600 + Number(m[3] || 0) * 60) * 1000);
  }
  return fallbackHours !== null ? Math.round(fallbackHours * 3600000) : null;
}

export function formatAge(ms) {
  const min = Math.max(0, Math.floor(ms / 60000)), h = Math.floor(min / 60), d = Math.floor(h / 24);
  return min < 60 ? `${min}m` : h < 48 ? (min % 60 ? `${h}h ${min % 60}m` : `${h}h`) : (h % 24 ? `${d}d ${h % 24}h` : `${d}d`);
}

const clockFormats = new Map(), tzOffsetCache = new Map();
export function getClockParts(date, timeZone) {
  if (!clockFormats.has(timeZone)) clockFormats.set(timeZone, new Intl.DateTimeFormat('en-GB', {timeZone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23'}));
  const parts = {};
  for (const p of clockFormats.get(timeZone).formatToParts(date)) if (p.type !== 'literal') parts[p.type] = p.value;
  return parts;
}
function getTzOffsetMs(timeZone, refDate = new Date()) {
  const key = `${timeZone}:${Math.floor(refDate.getTime() / 3600000)}`;
  if (tzOffsetCache.has(key)) return tzOffsetCache.get(key);
  const p = getClockParts(refDate, timeZone);
  const offset = Date.UTC(Number(p.year), Number(p.month) - 1, Number(p.day), Number(p.hour), Number(p.minute), Number(p.second)) - Math.floor(refDate.getTime() / 1000) * 1000;
  tzOffsetCache.set(key, offset);
  return offset;
}

export function nowInZone(cfg, date = new Date()) {
  const tz = cfg?.timezone || 'UTC', label = cfg?.tzLabel || defaultTzLabel(tz, date), p = getClockParts(date, tz), dateStr = `${p.year}-${p.month}-${p.day}`;
  return {year: Number(p.year), month: Number(p.month), day: Number(p.day), dateStr, timeStr: `${p.hour}:${p.minute}`, stamp: `${dateStr} ${p.hour}:${p.minute} ${label}`, compactDate: `${p.year}${p.month}${p.day}`, epochMs: date.getTime(), offsetMs: getTzOffsetMs(tz, date), tzLabel: label};
}

export function isValidYmd(s) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const [y, m, d] = s.split('-').map(Number), dt = new Date(Date.UTC(y, m - 1, d));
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
    const wall = Date.UTC(y, mo - 1, d, hh, mm, ss), zone = m[5] || '', off = /^([+-])(\d{2}):?(\d{2})$/.exec(zone);
    if (/^(UTC|GMT|Z)$/i.test(zone)) offsetMs = 0;
    else if (off) { if (Number(off[2]) > 23 || Number(off[3]) > 59) return null; offsetMs = (off[1] === '+' ? 1 : -1) * (Number(off[2]) * 60 + Number(off[3])) * 60000; }
    else if (timezone && !/^(?:Etc\/)?UTC$/i.test(timezone)) offsetMs = getTzOffsetMs(timezone, new Date(wall - offsetMs));
    return {dateStr: m[1], hasTime: true, epochMs: wall - offsetMs};
  }
  return {dateStr: m[1], hasTime: false, epochMs: Date.UTC(y, mo - 1, d, 23, 59, 59) - offsetMs};
}

export function parseDue(raw, now, cfg) {
  const clean = String(raw ?? '').trim();
  if (!clean || /^(?:none|clear|-)$/i.test(clean)) return '';
  if (clean.startsWith('+')) { const d = parseDurationMs(clean, null); if (!d) fail(`invalid --due offset "${raw}" (expected e.g. +2h, +30m, +1d)`); return nowInZone(cfg, new Date(now.epochMs + d)).stamp; }
  const cm = /^(\d{1,2}):(\d{2})$/.exec(clean);
  if (cm) { const hh = Number(cm[1]), mm = Number(cm[2]); if (hh > 23 || mm > 59) fail(`invalid --due clock time "${raw}"`); return `${now.dateStr} ${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')} ${now.tzLabel}`; }
  if (isValidYmd(clean)) return clean;
  const ts = parseTimestamp(clean, now.offsetMs, cfg.timezone);
  if (ts?.hasTime) return nowInZone(cfg, new Date(ts.epochMs)).stamp;
  const dur = parseDurationMs(clean, null);
  if (dur) return nowInZone(cfg, new Date(now.epochMs + dur)).stamp;
  fail(`invalid --due "${raw}" (expected HH:MM in ${now.tzLabel}, +2h offset, or YYYY-MM-DD)`);
}

export const stampMs = (stamp, cfg, nowZ) => parseTimestamp(stamp || '', nowZ.offsetMs, cfg.timezone)?.epochMs ?? 0;
export function shortStamp(stamp) {
  const m = /^(\d{4})-(\d{2})-(\d{2})(?:\s+~?(\d{2}:\d{2}))?/.exec(stamp || '');
  return m ? `${Number(m[3])} ${['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][Number(m[2]) - 1]}${m[4] ? ` ${m[4]}` : ''}` : (stamp || '');
}
export function noteClock(now, cfg, stamp, id) {
  const t = parseTimestamp(stamp, now.offsetMs, cfg.timezone);
  if (t?.hasTime && t.epochMs > now.epochMs + CLOCK_GRACE_MS) console.warn(`Warning: the clock is behind the last timestamp for ${id} (${stamp})`);
}


const slugifyCache = new Map();
export function slugify(text, maxLen = 64) {
  const key = typeof text === 'string' && text.length <= 120 ? `${maxLen}:${text}` : '';
  if (key && slugifyCache.has(key)) return slugifyCache.get(key);
  const s = Array.from(String(text || '').normalize('NFC').toLowerCase().replace(/['"`’]/g, '').replace(/[^\p{L}\p{M}\p{N}]+/gu, '-').replace(/^-+|-+$/g, '')).slice(0, maxLen).join('').replace(/-+$/g, '') || 'record';
  if (key && slugifyCache.size < 4096) slugifyCache.set(key, s);
  return s;
}

export function recordSlug(dir, name, title, update = false) {
  let slug = slugify(name || title);
  if (!name && !update) for (let seq = 2; existsSync(join(dir, `${slug}.md`)); seq++) slug = `${slugify(name || title)}-${seq}`;
  return slug;
}

export function parseFrontMatter(text) {
  const marker = /^(?:<{7}|>{7})(?: |$)/m.exec(text);
  if (marker) return {meta: {}, body: text, error: `conflict markers at line ${text.slice(0, marker.index).split('\n').length}: resolve the merge`};
  const norm = text.charCodeAt(0) === 0xFEFF || text.includes('\r') ? text.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n') : text;
  const start = /^---[ \t]*\n/.exec(norm);
  if (!start) return {meta: {}, body: norm, error: 'missing opening front matter delimiter (---)'};
  const end = /^---[ \t]*$/gm;
  end.lastIndex = start[0].length;
  const closing = end.exec(norm);
  if (!closing) return {meta: {}, body: norm, error: 'missing closing front matter delimiter (---)'};
  const header = norm.slice(start[0].length, closing.index), body = norm.slice(end.lastIndex).replace(/^\n+/, ''), meta = {};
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
  const lines = ['---'], emitted = new Set();
  const emit = k => { const v = meta[k]; if (v === undefined || v === null || v === '') return; const c = String(v).replace(/[\r\n]+/g, ' ').trim(); if (c) { lines.push(`${k}: ${c}`); emitted.add(k); } };
  for (const k of order) emit(k);
  for (const k of Object.keys(meta)) if (!emitted.has(k)) emit(k);
  lines.push('---', '');
  const cleanBody = String(body || '').replace(/\r\n/g, '\n').replace(/^\n+/, '').replace(/\n+$/, '');
  return lines.join('\n') + (cleanBody ? cleanBody + '\n' : '');
}

function parseHoldersConfig(rawHolders) {
  if (!rawHolders || typeof rawHolders !== 'object' || Array.isArray(rawHolders)) return null;
  const patterns = [], rawPat = rawHolders.patterns;
  if (Array.isArray(rawPat)) {
    for (const e of rawPat) { const m = String(e?.match || e?.pattern || '').trim(), c = parseDurationMs(e?.cadence, null); if (m && c) patterns.push({match: m, cadenceMs: c}); }
  } else if (rawPat && typeof rawPat === 'object') {
    for (const [m, v] of Object.entries(rawPat)) { const c = parseDurationMs(v, null); if (m.trim() && c) patterns.push({match: m.trim(), cadenceMs: c}); }
  }
  return {
    agentCadenceMs: parseDurationMs(rawHolders.cadence, 2),
    peopleCadenceMs: parseDurationMs(rawHolders.peopleCadence, 24),
    people: Array.isArray(rawHolders.people) ? rawHolders.people.map(s => String(s).trim()).filter(Boolean) : [],
    branches: Array.isArray(rawHolders.branches) ? rawHolders.branches.map(s => String(s).trim()).filter(Boolean) : [],
    patterns,
  };
}

export function mailConfig(cfg) {
  const raw = cfg?.mail || cfg?.raw?.mail, listed = cfg?.raw?.plugins?.includes('mail');
  return {
    branch: 'mail', remote: 'origin', folder: 'mail', alarmFraction: 0.25, alarmMaxFiles: 20,
    ...(typeof raw === 'object' ? raw : {}),
    enabled: raw ? raw.enabled !== false : Boolean(listed),
  };
}

export function loadConfig(root) {
  const configPath = join(root, 'records', 'config.json'), hasConfig = existsSync(configPath);
  let raw = {};
  if (hasConfig) {
    try { raw = JSON.parse(readFileSync(configPath, 'utf8').replace(/^\uFEFF/, '')); }
    catch (err) { fail(`invalid JSON in ${configPath}: ${err.message}`); }
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) fail('records/config.json must be a JSON object');
  }
  let timezoneVal = raw.timezone || '', tzLabelVal = raw.tzLabel || '';
  if (timezoneVal) { try { new Intl.DateTimeFormat('en', {timeZone: timezoneVal}); } catch { fail(`invalid IANA timezone: ${timezoneVal}`); } }
  const views = Array.isArray(raw.views) ? raw.views : [
    {id: 'open-work', type: 'work', path: 'docs/open-work.md', title: 'Open work', intro: 'Live work items.', sections: []},
    {id: 'procedures', type: 'procedures', path: 'docs/procedures.md', title: 'Procedures', intro: 'Step-by-step recipes followed before an action.', sections: []},
  ];
  return {
    recordsDir: repoPath(raw.recordsDir || 'records'),
    get timezone() { return timezoneVal || (timezoneVal = systemTimezone()); },
    get tzLabel() { return tzLabelVal || (tzLabelVal = defaultTzLabel(this.timezone)); },
    areas: Array.isArray(raw.areas) && raw.areas.length ? raw.areas : ['general'],
    statuses: Array.isArray(raw.statuses) && raw.statuses.length ? raw.statuses : DEFAULT_STATUSES,
    views: views.map(v => ({...v, path: repoPath(v.path)})),
    plugins: [...new Set([...(Array.isArray(raw.plugins) ? raw.plugins.map(String) : []), ...(raw.walls === false ? [] : ['walls'])])],
    person: raw.person || null,
    logs: (Array.isArray(raw.logs) ? raw.logs : []).map(l => l?.path ? {...l, path: repoPath(l.path)} : l),
    journal: Array.isArray(raw.journal) ? raw.journal : [],
    wordsNoise: typeof raw.wordsNoise === 'string' ? raw.wordsNoise : '',
    mail: mailConfig({raw}),
    handoff: repoPath(raw.handoff || 'HANDOFF.md'),
    state: typeof raw.state === 'string' ? raw.state : '',
    mainBranches: Array.isArray(raw.mainBranches) ? raw.mainBranches.map(String) : [],
    evidenceBranches: Array.isArray(raw.evidenceBranches) ? raw.evidenceBranches.map(String) : [],
    looseAfterHours: Number.isFinite(Number(raw.looseAfterHours)) ? Number(raw.looseAfterHours) : 24,
    inputs: Array.isArray(raw.inputs) ? raw.inputs.filter(i => i && (typeof i === 'string' || i.dir)) : [],
    inputsWithinDays: Number.isFinite(Number(raw.inputsWithinDays)) ? Number(raw.inputsWithinDays) : 3,
    holders: parseHoldersConfig(raw.holders),
    raw, configPath: hasConfig ? configPath : null,
  };
}

function listMarkdownFiles(dir) {
  if (!existsSync(dir)) return [];
  try {
    return readdirSync(dir, {withFileTypes: true}).flatMap(e => {
      const full = join(dir, e.name);
      return e.isDirectory() ? listMarkdownFiles(full) : (e.isFile() && e.name.endsWith('.md') ? [full] : []);
    }).sort();
  } catch { return []; }
}

export function loadFundamentals(root, cfg) {
  const path = join(root, cfg.recordsDir, 'fundamentals.md');
  try {
    return existsSync(path) ? readFileSync(path, 'utf8').split('\n').map(l => l.trim()).filter(l => /^(?:[-*]|\d+\.)\s+\S/.test(l)).map(l => l.replace(/^(?:[-*]|\d+\.)\s+/, '')) : [];
  } catch { return []; }
}

export function extractCitedWordIds(text) {
  const out = new Set();
  if (!text) return out;
  for (const m of String(text).matchAll(/(\d{4}-\d{2}-\d{2}#w-[0-9a-z-]+)/gi)) out.add(m[1]);
  for (const m of String(text).matchAll(/(?<![#0-9a-z-])w-(20\d{2})(\d{2})(\d{2})-([0-9a-z-]+)/gi)) out.add(`${m[1]}-${m[2]}-${m[3]}#w-${m[1]}${m[2]}${m[3]}-${m[4]}`);
  return out;
}

const MONTHS = {jan: '01', feb: '02', mar: '03', apr: '04', may: '05', jun: '06', jul: '07', aug: '08', sep: '09', sept: '09', oct: '10', nov: '11', dec: '12', january: '01', february: '02', march: '03', april: '04', june: '06', july: '07', august: '08', september: '09', october: '10', november: '11', december: '12'};
export function extractLatestDateFromText(text, fallbackYear = new Date().getUTCFullYear(), maxDate = '') {
  if (!text) return '';
  const found = [], accept = d => { if (isValidYmd(d) && (!maxDate || d <= maxDate)) found.push(d); };
  for (const re of [/\b(20\d{2})-(\d{2})-(\d{2})\b/g, /\b(20\d{2})(0[1-9]|1[0-2])(0[1-9]|[12]\d|3[01])\b/g]) for (const m of text.matchAll(re)) accept(`${m[1]}-${m[2]}-${m[3]}`);
  for (const m of text.matchAll(/\b(\d{1,2})\s+(Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|Jul(?:y)?|Aug(?:ust)?|Sep(?:t(?:ember)?)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)(?:\s+(20\d{2}))?\b/gi)) {
    const mon = MONTHS[m[2].toLowerCase()];
    if (mon) accept(`${m[3] || fallbackYear}-${mon}-${m[1].padStart(2, '0')}`);
  }
  return found.length ? found.sort().at(-1) : '';
}


function readRecordDir(root, cfg, folder, mapEntry) {
  const items = [], byId = new Map(), parseErrors = [];
  for (const file of listMarkdownFiles(join(root, cfg.recordsDir, folder))) {
    const rel = posix(relative(root, file)), expectedId = basename(file, '.md');
    let rawText;
    try { rawText = readFileSync(file, 'utf8'); }
    catch (err) { if (err.code !== 'ENOENT') parseErrors.push({file: rel, error: err.message}); continue; }
    const {meta, body, error} = parseFrontMatter(rawText);
    if (error) { parseErrors.push({file: rel, error}); continue; }
    const entry = mapEntry({file: rel, absPath: file, rawText, expectedId, id: meta.id || expectedId, meta, body});
    items.push(entry); byId.set(entry.id, entry);
  }
  return {items, byId, parseErrors};
}

export function loadWords(root, cfg, onlyDate) {
  const dir = join(root, cfg.recordsDir, 'words'), byDay = new Map(), byCite = new Map(), allEntries = [], parseErrors = [];
  const dayFile = onlyDate ? join(dir, `${onlyDate}.md`) : '';
  const files = onlyDate ? (existsSync(dayFile) ? [dayFile] : []) : listMarkdownFiles(dir);
  for (const file of files) {
    const rel = posix(relative(root, file)), base = basename(file, '.md');
    let raw;
    try { raw = readFileSync(file, 'utf8'); }
    catch (err) { if (err.code !== 'ENOENT') parseErrors.push({file: rel, error: err.message}); continue; }
    const {meta, body, error} = parseFrontMatter(raw);
    if (error) { parseErrors.push({file: rel, error}); continue; }
    const date = meta.date || base;
    if (!isValidYmd(date)) parseErrors.push({file: rel, error: `invalid words date: ${date}`});
    if (meta.date && meta.date !== base) parseErrors.push({file: rel, error: `date ${meta.date} does not match filename ${base}`});
    const entries = [], lines = body.split('\n');
    let cur = null;
    const flush = () => { if (!cur) return; cur.quote = cur.quoteLines.join('\n').trim(); cur.cite = `${date}#${cur.id}`; entries.push(cur); allEntries.push(cur); byCite.set(cur.cite, cur); cur = null; };
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      if (line.startsWith('## ')) { flush(); cur = {id: line.slice(3).trim(), date, time: '', tags: [], source: '', lane: '', msg: '', context: '', note: '', supersedes: [], quoteLines: [], quote: '', file: rel, line: i + 1}; continue; }
      if (!cur) { if (line.trim() && !line.startsWith('# ')) parseErrors.push({file: rel, error: `words outside an entry at line ${i + 1}`}); continue; }
      if (cur.quoteLines.length === 0) {
        const kv = /^(time|tags|source|lane|context|note|supersedes|msg):(.*)$/.exec(line);
        if (kv) { cur[kv[1]] = kv[1] === 'tags' || kv[1] === 'supersedes' ? parseList(kv[2]) : kv[2].trim(); continue; }
        if (!line.trim()) continue;
      }
      if (line.startsWith('>')) cur.quoteLines.push(line.replace(/^> ?/, ''));
      else if (cur.quoteLines.length > 0 && line.trim()) cur.quoteLines.push(line);
    }
    flush();
    byDay.set(date, {date, file: rel, meta, entries});
  }
  for (const w of allEntries) for (const old of w.supersedes) { const o = byCite.get(old); if (o) o.supersededBy = w.cite; }
  markUnsure(allEntries);
  try { const t = readFileSync(join(root, cfg.recordsDir, 'cite-review.tsv'), 'utf8'); byCite.reviewedAt = /^# reviewed (.+)$/m.exec(t)?.[1] || ''; byCite.review = new Map(t.split('\n').map(l => l.split('\t')).filter(r => /^(?:NOT|PARTLY)$/.test(r[1] || ''))); } catch {}
  return {byDay, byCite, allEntries, parseErrors};
}

const UNSURE_TAGS = ['scripted', 'unconfirmed'];
function markUnsure(entries) {
  const norm = t => String(t).replace(/\s+/g, ' ').trim().toLowerCase(), unsure = w => w.tags.some(t => UNSURE_TAGS.includes(t));
  const typed = entries.filter(w => w.msg && !unsure(w) && /^prompt\b/.test(w.source || ''));
  for (const w of entries.filter(w => unsure(w) && w.source !== 'relay')) {
    if (typed.some(t => wordAt(t) >= wordAt(w) && (t.quote.includes(w.cite) || norm(t.quote) === norm(w.quote)))) continue;
    w.unsure = w.tags.includes('scripted') ? 'a scripted prompt' : 'a message with no mark of who sent it';
    w.source = 'relay';
  }
}
export const unsureWhy = w => `${w.cite} is ${w.unsure}, not the person's word. It counts once they type it themselves, the same words or "${w.cite}".`;
export function assertTheirs(byCite, ids) {
  for (const id of ids) if (byCite.get(id)?.unsure) fail(unsureWhy(byCite.get(id)));
}

export function citedWords(root, cfg, ids) {
  if (!ids.length) return new Map();
  const words = loadWords(root, cfg);
  for (const id of ids) if (!words.byCite.has(id)) { assertCites(root, cfg, id, words); fail(`no recorded words have the cite ${id}: copy it from records/words/<day>.md (grep -n "## w-")`); }
  assertTheirs(words.byCite, ids);
  return words.byCite;
}

const wordAt = w => String(w.time || w.date).replace(/~/g, '');
const WORD_CITE_RE = /\b(\d{4}-\d{2}-\d{2})#(w-[A-Za-z0-9-]+)/g;
export function wordsBehind(text, words, {minShared = 3, share = 0.6, limit = 6} = {}) {
  const citesIn = t => new Set([...String(t || '').matchAll(WORD_CITE_RE)].map(m => `${m[1]}#${m[2]}`));
  const cited = citesIn(text), anchors = citesIn(String(text || '').split('\n').filter(l => !/\bleft out\b/i.test(l)).join('\n'));
  if (!words.tagCount) { words.tagCount = new Map(); for (const e of words.allEntries) for (const t of new Set(e.tags)) words.tagCount.set(t, (words.tagCount.get(t) || 0) + 1); }
  const rare = t => (words.tagCount.get(t) || 0) < Math.max(3, words.allEntries.length / 50), newer = new Map(), retired = [];
  for (const c of anchors) {
    const w = words.byCite.get(c);
    if (!w) continue;
    if (w.supersededBy && !cited.has(w.supersededBy)) retired.push({cite: c, by: w.supersededBy});
    if (!w.tags.length) continue;
    for (const n of words.allEntries) {
      if (n === w || cited.has(n.cite) || n.supersededBy || n.source === 'relay' || wordAt(n) <= wordAt(w)) continue;
      const both = n.tags.filter(t => w.tags.includes(t));
      if (both.length < minShared || both.length < Math.ceil(share * Math.min(w.tags.length, n.tags.length)) || both.filter(rare).length < 2) continue;
      if (!newer.has(n.cite) || both.length > newer.get(n.cite).shared) newer.set(n.cite, {word: n, over: c, shared: both.length});
    }
  }
  const list = [...newer.values()].sort((a, b) => wordAt(b.word).localeCompare(wordAt(a.word)));
  return {newer: list.slice(0, limit), more: Math.max(0, list.length - limit), retired};
}

export function behindLines(text, words, indent = '  ') {
  const {newer, more, retired} = wordsBehind(text, words), out = [];
  for (const r of retired) out.push(`${indent}RETIRED QUOTE: ${r.cite} was superseded by ${r.by}`);
  for (const {word, over} of newer) out.push(clip(`${indent}NEWER WORDS (after ${over}, not quoted here): ${word.cite} ${word.time || word.date}: "${word.quote.replace(/\s+/g, ' ')}"`, 230));
  if (more) out.push(`${indent}  + ${more} more newer words on the same topics`);
  return out;
}

export function loadDecisions(root, cfg) {
  return readRecordDir(root, cfg, 'decisions', base => {
    let mtimeNs = 0n;
    try { mtimeNs = statSync(base.absPath, {bigint: true}).mtimeNs; } catch {}
    const m = base.meta;
    return {...base, title: m.title || '', area: m.area || '', status: m.status || 'live', pin: m.pin === 'true', once: m.once || '',
      topics: parseList(m.topics), words: parseList(m.words), supersedes: parseList(m.supersedes), supersededBy: m.superseded_by || '',
      beside: parseList(m.beside), specs: parseList(m.spec), test: m.test || '', updated: m.updated || '', mtimeNs};
  });
}

export const isPersonWords = w => !!w && !isRelayPrompt(w.quote) && (!w.source || /^(?:prompt\b|[\w-]+\/(?:intent|owner-words)[\w./-]*\.md\b)/.test(w.source));
export const reviewed = (d, byCite) => (byCite?.review && (!d.updated || d.updated.slice(0, 16) <= byCite.reviewedAt.slice(0, 16)) ? byCite.review.get(d.id) || '' : '');
export const hasPersonCite = (d, byCite = null) => { const c = d.words?.length ? d.words : [...extractCitedWordIds(d.body)]; return c.length > 0 && (!byCite || (reviewed(d, byCite) !== 'NOT' && c.some(x => isPersonWords(byCite.get(x))))); };
export const attribution = (d, byCite = null) => (!hasPersonCite(d, byCite) ? "agent's rule" : !byCite ? '' : reviewed(d, byCite) === 'PARTLY' ? 'says more than their words' : d.words.some(x => /^prompt\b/.test(byCite.get(x)?.source || '')) ? '' : 'their quote, copied by an agent');
export const isMissionDecision = d => d.status === 'live' && d.pin && (d.topics.some(t => /^mission$/i.test(t)) || /^MISSION\b/i.test(d.title));
export const decisionDate = d => (d.updated || '').slice(0, 10) || (d.words?.[0] || '').slice(0, 10) || '';
export const decisionUpdatedMs = (d, cfg = null) => (d.updated ? parseTimestamp(d.updated, 0, cfg?.timezone || '')?.epochMs ?? null : null);
export function decisionCitedMs(d, byCite = null, cfg = null) {
  let best = null;
  for (const c of d.words || []) { const w = byCite?.get(c); if (!w || w.source === 'relay') continue; const ts = parseTimestamp(w.time || w.date, 0, cfg?.timezone || ''); if (ts && (best === null || ts.epochMs > best)) best = ts.epochMs; }
  return best;
}
export function compareDecisionsNewestFirst(a, b, byCite = null, cfg = null) {
  const au = decisionUpdatedMs(a, cfg), bu = decisionUpdatedMs(b, cfg);
  if (au !== null && bu !== null && au !== bu) return bu - au;
  if (au !== null && bu === null) return -1;
  if (au === null && bu !== null) return 1;
  const ac = decisionCitedMs(a, byCite, cfg), bc = decisionCitedMs(b, byCite, cfg);
  if (ac !== null && bc !== null && ac !== bc) return bc - ac;
  if (a.mtimeNs !== undefined && b.mtimeNs !== undefined && a.mtimeNs !== b.mtimeNs) return b.mtimeNs > a.mtimeNs ? 1 : -1;
  return String(b.updated || '').localeCompare(String(a.updated || '')) || a.id.localeCompare(b.id);
}
export function activeMission(decisions, byCite = null, cfg = null) {
  const m = decisions.filter(isMissionDecision);
  return m.length ? m.sort((a, b) => Number(hasPersonCite(b, byCite)) - Number(hasPersonCite(a, byCite)) || compareDecisionsNewestFirst(a, b, byCite, cfg))[0] : null;
}
export function standingWords(root, cfg, decisions = null, wordsData = null) {
  const all = decisions || loadDecisions(root, cfg).items, words = wordsData || loadWords(root, cfg), mission = activeMission(all, words.byCite, cfg);
  return all.filter(d => d.status === 'live' && d.pin && d.id !== 'charter' && (!isMissionDecision(d) || d.id === mission?.id))
    .sort((a, b) => compareDecisionsNewestFirst(a, b, words.byCite, cfg))
    .map(d => ({cite: d.id, title: d.title, words: d.words, date: decisionDate(d), isMission: isMissionDecision(d)}));
}

export const rulingsLogs = cfg => (cfg?.logs || cfg?.raw?.logs || []).filter(l => l?.format === 'numbered' && l.path).map(l => l.path);
export function productContract(d, rulings) {
  if (d.test) return true;
  const src = String(d.meta?.source || '').split(/[,;]/).map(s => s.trim().replace(/#.*$/, '')).filter(Boolean);
  return src.length > 0 && src.every(s => rulings.includes(s));
}

const CARRIED_SKIP = new Set('about after agent agents always before every never other their there these which while with without would'.split(' '));
const carriedStems = text => [...new Set((String(text || '').toLowerCase().match(/[a-z][a-z0-9]{3,}/g) || []).filter(x => !CARRIED_SKIP.has(x)).map(x => x.slice(0, 5)))];
export function saysIt(title, step) {
  const want = carriedStems(title), have = new Set(carriedStems(step));
  return want.length >= 2 && want.filter(x => have.has(x)).length >= Math.max(2, Math.ceil(want.length * 0.4));
}
export function carriedWhole(live, procs) {
  const by = new Map();
  for (const p of procs) for (const line of String(p.body || '').split('\n').filter(l => /^\s*\d+\.\s/.test(l))) {
    const step = Number(/^\s*(\d+)\./.exec(line)?.[1] || 0);
    for (const c of line.match(CITE_RE) || []) by.set(c, [...(by.get(c) || []), {id: p.id, step, line}]);
  }
  const out = [];
  for (const d of live) {
    if (!d.words?.length || !d.words.every(c => by.has(c))) continue;
    const hits = d.words.flatMap(c => by.get(c).filter(s => saysIt(d.title, s.line)));
    const saying = [...new Set(hits.map(s => s.id))];
    if (saying.length) out.push({id: d.id, title: d.title, procs: saying, step: hits[0].step});
  }
  return out;
}

export function archiveDecisions(root, cfg, ids, because = '') {
  return withRecordsLock(root, () => {
    const from = join(root, cfg.recordsDir || 'records', 'decisions');
    const to = join(root, cfg.recordsDir || 'records', 'archive', 'decisions');
    const done = [];
    mkdirSync(to, {recursive: true});
    const stamp = nowInZone(cfg).stamp, reason = String(because).replace(/\s+/g, ' ').trim();
    for (const id of ids) {
      const src = join(from, `${id}.md`), dst = join(to, `${id}.md`);
      if (!existsSync(src) || !statSync(src).isFile()) { console.log(`no live decision ${id}`); continue; }
      const text = readFileSync(src, 'utf8');
      const next = reason && text.startsWith('---\n') ? `---\narchived: ${stamp}\narchived_because: ${reason}\n${text.slice(4)}` : text;
      writeFileAtomic(dst, next);
      unlinkSync(src);
      done.push(id);
    }
    return done;
  });
}


export function loadProcedures(root, cfg) {
  return readRecordDir(root, cfg, 'procedures', base => {
    const m = base.meta;
    return {...base, title: m.title || '', owner: m.owner || '', when: m.when || '', on: m.on || '', tool: m.tool || '', updated: m.updated || '',
      words: parseList(m.words), tags: parseList(m.tags), section: m.section || '', order: m.order !== undefined ? Number(m.order) : 999999,
      spec: m.spec || '', names: parseList(m.names)};
  });
}

export function onMatchers(on) {
  return String(on || '').split(',').map(p => p.trim()).filter(Boolean).map(part => {
    const re = part.match(/^\/(.+)\/([dgimsuvy]*)$/);
    if (re) { try { return new RegExp(re[1], re[2].includes('i') ? re[2] : re[2] + 'i'); } catch { return null; } }
    const lower = part.toLowerCase();
    return {test: text => text.toLowerCase().includes(lower)};
  }).filter(Boolean);
}
export const proceduresOn = (root, cfg, text) => (text ? loadProcedures(root, cfg).items.filter(p => onMatchers(p.on).some(m => m.test(text))) : []);
export const oneTool = p => (p.tool ? `THE ONE TOOL for this job: ${p.tool}. Use only it. A lesson about this job goes into it, never into a second tool, template or step.` : '');
export function pageBody(root, cfg, p) {
  if (!p.spec || !root) return p.body.trim();
  const {rules, tagged} = specLines(root, cfg, p.spec);
  return [...rules, ...tagged].join('\n').split('\n').slice(0, 24).join('\n') + `\n(all of it: recollector about --spec ${p.spec})`;
}
export function printProcedure(procOrId, root = '', cfg = null) {
  const c = cfg || (root ? loadConfig(root) : null);
  const p = typeof procOrId === 'string' ? (root ? findRecord(root, c, 'procedures', procOrId, loadProcedures) : null) : procOrId;
  if (!p) return '';
  const proc = {id: p.id || p.meta?.id || '', title: p.title || p.meta?.title || '', owner: p.owner || p.meta?.owner || '', tool: p.tool || p.meta?.tool || '', spec: p.spec || p.meta?.spec || '', body: p.body || ''};
  const t = oneTool(proc);
  return `PROCEDURE ${proc.id} (${proc.title}) governs this.${proc.owner ? ` Its owner: ${proc.owner}.` : ''}${t ? ` ${t}` : ''} Every step applies:\n${pageBody(root, c, proc)}`;
}

const citesInText = text => [...new Set(String(text || '').match(CITE_RE) || [])];
const STEP_RE = /^(\d+)\. /;

export function saysTerm(text, term) {
  const t = String(term || '').trim().toLowerCase();
  if (!t) return false;
  return new RegExp(`(^|[^a-z0-9])${escRegex(t).replace(/\\s+|\s+/g, '[\\s-]+')}(?:e?s)?(?![a-z0-9])`, 'i').test(` ${String(text || '').toLowerCase()} `);
}

export function procedureMatches(procedures, {text = '', command = ''} = {}) {
  const both = `${text}\n${command}`;
  return procedures.map(p => {
    const on = Boolean((command || text) && onMatchers(p.on).some(m => m.test(command || both)));
    const terms = parseList(p.when).filter(w => saysTerm(text, w));
    return {p, on, hits: terms.length, terms};
  }).filter(x => x.on || x.hits).sort((a, b) => Number(b.on) - Number(a.on) || b.hits - a.hits || a.p.id.localeCompare(b.p.id));
}

const stepSays = (line, title) => { const t = [...stems(title)], l = stems(line.replace(STEP_RE, '')); return t.length > 0 && t.filter(x => l.has(x)).length / t.length >= 0.5; };

export function putStep(root, cfg, id, rule, cites, {at = 0, replacing = [], replacingTitles = []} = {}) {
  return withRecordsLock(root, () => {
    const entry = findRecord(root, cfg, 'procedures', id, loadProcedures);
    if (!entry) fail(`procedure not found: ${id} (recollector decide --procedure --title "<the job>" --when "<its words>" --owner "<who>" makes it)`);
    const meta = entry.meta, lines = entry.body.trim().split('\n'), steps = lines.map((l, i) => [i, STEP_RE.exec(l)]).filter(([, m]) => m);
    const holding = cite => steps.find(([i]) => citesInText(lines[i]).includes(cite) && replacingTitles.some(t => stepSays(lines[i], t)));
    const said = title => steps.find(([i]) => lines[i].replace(STEP_RE, '').replace(/\s*\([^)]*#w-[^)]*\)\s*$/, '').replace(/\.$/, '').trim() === String(title).trim().replace(/\.$/, ''));
    const restated = () => steps.find(([i]) => { const c = citesInText(lines[i]); return c.length && cites.length > c.length && c.every(x => cites.includes(x)); });
    const target = at ? steps.find(([, m]) => Number(m[1]) === Number(at)) : [...replacingTitles.map(said), ...replacing.map(holding), said(rule), restated()].find(Boolean);
    if (at && !target) fail(`procedure ${id} has no step ${at}`);
    const text = `${String(rule).trim().replace(/\.?$/, '.')}${cites.length ? ` (${cites.join(', ')})` : ''}`;
    let step, gone = [];
    if (target) {
      const [i, m] = target;
      gone = citesInText(lines[i]).filter(c => !cites.includes(c));
      step = Number(m[1]); lines[i] = `${step}. ${text}`;
    } else {
      step = (steps.length ? Number(steps.at(-1)[1][1]) : 0) + 1;
      lines.push(`${step}. ${text}`);
    }
    const keep = new Set(citesInText(lines.join('\n'))), replaced = gone.filter(c => !keep.has(c));
    const words = formatList([...new Set([...parseList(meta.words).filter(c => !replaced.includes(c)), ...cites])]);
    const out = {...meta, words, replaced: formatList([...new Set([...parseList(meta.replaced), ...replaced])]), updated: nowInZone(cfg).stamp};
    writeFileAtomic(entry.absPath, serializeFrontMatter(out, lines.join('\n'), PROCEDURE_KEY_ORDER));
    return {id: meta.id || id, step, replaced};
  });
}

export function lostCites(root, cfg, procedures = loadProcedures(root, cfg).items) {
  const dir = join(cfg.recordsDir, 'procedures');
  const log = gitTry(root, ['log', '--format=', '-p', '--no-color', '--', dir], 30000);
  if (!log.ok) return [];
  const ever = new Map(), file = /^\+\+\+ b\/.*\/procedures\/(.+)\.md$/;
  let at = '';
  for (const line of log.stdout.split('\n')) {
    const m = file.exec(line);
    if (m) { at = m[1]; continue; }
    if (line.startsWith('+') && !line.startsWith('+++')) for (const c of citesInText(line)) if (!ever.has(c)) ever.set(c, at);
  }
  const specs = new Set(procedures.filter(p => p.spec).map(p => p.id)), now = new Set(), gone = new Set();
  for (const d of loadDecisions(root, cfg).items) if (d.status === 'live' && d.specs?.length) for (const c of d.words) now.add(c);
  for (const p of procedures) {
    for (const c of citesInText(`${p.meta?.words || ''}\n${p.body}`)) now.add(c);
    for (const c of parseList(p.meta?.replaced)) gone.add(c);
  }
  return [...ever].filter(([c, id]) => !now.has(c) && !gone.has(c) && !specs.has(id) && !id.startsWith('product-')).map(([cite, id]) => ({cite, id}));
}

export function specLines(root, cfg, product, {wordsData = null, decisions = null, procedures = null} = {}) {
  const id = slugify(product), words = wordsData || loadWords(root, cfg);
  const names = (procedures || loadProcedures(root, cfg).items).filter(p => p.spec === id).flatMap(p => p.names).filter(Boolean);
  const nameRe = names.length ? new RegExp(`(^|[^a-z0-9])(${names.map(n => escRegex(n.toLowerCase()).replace(/\s+/g, '\\s*')).join('|')})(?![a-z0-9])`, 'i') : null;
  const naming = w => nameRe && !/^@["\/]/.test(w.quote) && nameRe.test(w.quote);
  const excerpt = w => { const at = w.quote.search(nameRe), start = Math.max(0, w.quote.lastIndexOf('. ', at) + 1, w.quote.lastIndexOf('? ', at) + 1, w.quote.lastIndexOf('! ', at) + 1); return (start ? '...' : '') + w.quote.slice(start).trim(); };
  const live = (decisions || loadDecisions(root, cfg).items).filter(d => d.status === 'live' && d.specs.includes(id));
  const wordTime = w => `${w.date} ${String(w.time || '').replace(/^\d{4}-\d{2}-\d{2}\s*/, '')}`;
  const newest = d => d.words.map(c => words.byCite.get(c)).filter(Boolean).sort((a, b) => wordTime(b).localeCompare(wordTime(a)))[0] || null;
  const when = d => { const w = newest(d); return w ? wordTime(w) : String(d.updated || '').slice(0, 16); };
  const rules = live.sort((a, b) => when(b).localeCompare(when(a))).map(d => {
    const w = newest(d), by = w ? `words ${w.time || w.date}` : "agent's rule", quote = /^> ?(.+)$/m.exec(d.body || '')?.[1] || w?.quote || '';
    const qm = /^"(.*)"\s*(\(\d{4}-\d{2}-\d{2}#w-[^)]*\))\s*$/.exec(quote), line = qm ? `"${clip(qm[1], 180)}" ${qm[2]}` : `"${clip(quote.replace(/^"|"$/g, ''), 180)}"${w ? ` (${w.cite})` : ''}`;
    return `- ${d.test ? '' : 'OWED '}${d.title} [${[d.id, by, d.test ? `test: ${d.test}` : 'no test checks it yet'].join(', ')}]${quote ? `\n    ${line}` : ''}`;
  });
  const cited = new Set(live.flatMap(d => d.words));
  const tagged = words.allEntries.filter(w => (w.tags.map(t => slugify(t)).includes(id) || naming(w)) && !cited.has(w.cite))
    .sort((a, b) => `${b.date} ${b.time}`.localeCompare(`${a.date} ${a.time}`))
    .map(w => `- ${w.time || w.date}: "${clip(naming(w) ? excerpt(w) : w.quote, 400)}" (${w.cite})`);
  return {id, names, rules, tagged};
}

export function cmdSpec(root, cfg, flags, rest) {
  const product = rest.join(' ').trim(), decisions = loadDecisions(root, cfg).items;
  if (!product) {
    const counts = new Map();
    for (const d of decisions) if (d.status === 'live') for (const sp of d.specs) counts.set(sp, (counts.get(sp) || 0) + 1);
    if (!counts.size) { console.log('No specs yet: `decide "<rule>" --words <cite> --spec <product>` starts one.'); return; }
    console.log('SPECS (recollector about --spec <product>):');
    for (const [id, n] of [...counts].sort()) { const o = decisions.filter(d => d.status === 'live' && d.specs.includes(id) && !d.test).length; console.log(`- ${id}: ${n} rules and rulings${o ? `, ${o} OWED (recollector about --owed ${id})` : ''}`); }
    return;
  }
  const {id, rules, tagged} = specLines(root, cfg, product, {decisions});
  if (!rules.length && !tagged.length) fail(`no spec for "${id}": decide "<rule>" --words <cite> --spec ${id}, or tag the person's words with ${id}`);
  const out = [`SPEC ${id} (generated from the records, newest first)`, ...(rules.length ? ['RULES AND RULINGS:', ...rules] : []), ...(tagged.length ? ["THE PERSON'S WORDS ON IT:", ...tagged] : [])];
  let text = '', cut = 0;
  for (const line of out) { if (!flags.full && Buffer.byteLength(text + line + '\n') > SPEC_MAX_BYTES) { cut++; continue; } text += line + '\n'; }
  process.stdout.write(text);
  if (cut) console.log(`+ ${cut} more lines: recollector about --spec ${id} --full`);
}


const safeRegex = s => { try { return s ? new RegExp(s, 'i') : null; } catch { return null; } };

export function loadParked(root, cfg, parseErrors = null) {
  const dir = join(root, cfg.recordsDir, 'parked');
  if (!existsSync(dir)) return [];
  const out = [];
  for (const f of readdirSync(dir).filter(x => x.endsWith('.md')).sort()) {
    const abs = join(dir, f), rel = posix(relative(root, abs));
    let raw;
    try { raw = readFileSync(abs, 'utf8'); } catch (err) { if (err.code !== 'ENOENT') parseErrors?.push({file: rel, error: err.message}); continue; }
    const {meta: m, error} = parseFrontMatter(raw);
    if (error) { parseErrors?.push({file: rel, error}); continue; }
    const id = m.id || f.slice(0, -3), re = safeRegex(m.match), exceptRe = safeRegex(m.except);
    if (!re) { parseErrors?.push({file: rel, error: `invalid parked match regex: ${m.match || '(empty)'}`}); continue; }
    out.push({id, title: m.title || id, match: m.match || '', except: m.except || '', words: parseList(m.words), since: m.since || '', re, exceptRe});
  }
  return out;
}

export const parkedTopicOf = (topics, text, also = '') => topics.find(t => t.re.test(text) && !t.exceptRe?.test(`${text} ${also}`));

export function parkWork(root, cfg, closed, res) {
  const topics = loadParked(root, cfg);
  if (topics.length) for (const w of res.items) {
    if (closed.has(w.status) || ['parked', 'idea'].includes(w.status) || w.tags.some(t => /^(keep|job)$/i.test(t))) continue;
    const t = parkedTopicOf(topics, `${w.title} ${w.tags.filter(t => !/^job:/i.test(t)).join(' ')} area:${w.area}`, w.tags.join(' '));
    if (t) { w.parkedBy = t.id; w.status = 'parked'; }
  }
  return res;
}

const requireParkCites = (root, cfg, flags) => {
  const ids = [...extractCitedWordIds(optionText(flags.words))];
  if (!ids.length) fail("park and unpark take the person's words: --words <date>#w-<id>");
  const byCite = loadWords(root, cfg).byCite;
  for (const id of ids) if (!byCite.has(id)) fail(`no such words: ${id}`);
  assertTheirs(byCite, ids);
  return ids;
};

export function cmdPark(root, cfg, flags, pos) {
  rejectInventedTimeFlags(flags);
  const title = optionText(pos.join(' ')) || fail('usage: recollector item park "<topic>" --match "<regex>" [--except "<regex>"] --words <cite>');
  const match = optionText(flags.match) || fail("park needs --match \"<regex>\" over an item's title, tags and area");
  const except = optionText(flags.except);
  for (const r of [match, except]) if (r) try { new RegExp(r, 'i'); } catch (e) { fail(`bad regex ${r}: ${e.message}`); }
  const id = slugify(title);
  const hits = withRecordsLock(root, () => {
    const words = requireParkCites(root, cfg, flags), file = join(root, cfg.recordsDir, 'parked', `${id}.md`);
    writeFileAtomic(file, serializeFrontMatter({id, title, match, except, words: words.join(', '), since: nowInZone(cfg).stamp}, '', ['id', 'title', 'match', 'except', 'words', 'since']));
    return loadWork(root, cfg).items.filter(w => isLiveWork(w, cfg) && w.parkedBy === id).length;
  });
  console.log(`parked ${id}: ${hits} live item${hits === 1 ? '' : 's'} now read as parked (recollector about --parked ${id} lists them)`);
}

export function cmdUnpark(root, cfg, flags, pos) {
  rejectInventedTimeFlags(flags);
  const id = optionText(pos[0]) || fail('usage: recollector item unpark <topic-id> --words <cite>');
  withRecordsLock(root, () => {
    const file = join(root, cfg.recordsDir, 'parked', `${id}.md`);
    if (!existsSync(file)) fail(`no parked topic ${id} (recollector about --parked lists them)`);
    requireParkCites(root, cfg, flags);
    unlinkSync(file);
  });
  console.log(`unparked ${id}: its items are live work again (Git keeps the topic)`);
}

export function cmdParked(root, cfg, pos) {
  const topics = loadParked(root, cfg), items = loadWork(root, cfg).items.filter(w => isLiveWork(w, cfg) && w.status === 'parked');
  const one = optionText(pos[0]);
  for (const t of topics.filter(t => !one || t.id === one)) {
    const mine = items.filter(w => w.parkedBy === t.id);
    console.log(`PARKED ${t.title} [${t.id}] since ${t.since} (${t.words.join(', ')}): ${mine.length} items. match /${t.match}/${t.except ? ` except /${t.except}/` : ''}`);
    if (one) for (const w of mine) console.log(`- ${clip(w.title, 120)} [${w.id}]`);
  }
  if (!one) console.log(`PARKED ONE BY ONE: ${items.filter(w => !w.parkedBy).length} items (recollector board --full lists them)`);
}

export function parkedTopicsLine(root, cfg, workItems) {
  const topics = loadParked(root, cfg);
  if (!topics.length) return '';
  const n = id => workItems.filter(w => w.parkedBy === id && isLiveWork(w, cfg)).length;
  return `PARKED BY THE PERSON'S WORDS (nobody works on these; only their words unpark): ${topics.map(t => `${t.title} (${n(t.id)})`).join(', ')}. recollector about --parked`;
}

export function briefParkLines(root, cfg, task) {
  const t = parkedTopicOf(loadParked(root, cfg), task);
  return t ? [`PARKED: "${task}" falls under ${t.title}, parked by the person's words ${t.words.join(', ')} since ${t.since}. Do not start it. Only their newer words unpark it (recollector item unpark ${t.id} --words <cite>).`] : [];
}


const defaultWorkViewId = cfg => cfg.views.find(x => x.type === 'work')?.id || 'open-work';
export const isLiveWork = (w, cfg) => !CLOSED_STATUSES.has(w.status) && (!w.view || !cfg.views.some(v => v.type === 'work') || cfg.views.some(v => v.type === 'work' && v.id === w.view));

export function loadWork(root, cfg) {
  const defView = defaultWorkViewId(cfg);
  return parkWork(root, cfg, CLOSED_STATUSES, readRecordDir(root, cfg, 'work', base => {
    const m = base.meta, mins = m.minutes !== undefined && m.minutes !== '' ? Number(m.minutes) : null;
    return {...base, title: m.title || '', area: m.area || cfg.areas[0] || 'general', status: m.status || 'running',
      priority: /^P[012]$/.test(m.priority || '') ? m.priority : '', holder: m.holder || '', where: m.where || '',
      next: m.next || '', due: m.due || '', minutes: Number.isFinite(mins) && mins > 0 ? mins : null,
      done_when: m.done_when || '', updated: m.updated || '', status_inferred: m.status_inferred === 'true',
      words: parseList(m.words), tags: parseList(m.tags), view: m.view || defView, section: m.section || '',
      order: m.order !== undefined ? Number(m.order) : 999999, spec: m.spec || '', proof: parseList(m.proof),
      question: m.question || '', options: parsePipeList(m.options), asked: m.asked || '', answered: m.answered || '', agent_note: m.agent_note || ''};
  }));
}

export function findRecord(root, cfg, folder, id, load) {
  const file = join(root, cfg.recordsDir, folder, `${id}.md`);
  if (!/[\\/]/.test(id) && existsSync(file)) {
    const parsed = parseFrontMatter(readFileSync(file, 'utf8'));
    if (parsed.error) fail(`${id}: ${parsed.error}`);
    if (!parsed.meta.id || parsed.meta.id === id) return {...parsed, absPath: file};
  }
  const all = load(root, cfg).byId, exact = all.get(id);
  if (exact || /[\\/]/.test(id) || id.length < 12) return exact;
  const hits = [...all.keys()].filter(k => k.startsWith(id));
  if (hits.length > 1) fail(`${id} starts ${hits.length} ids: ${hits.slice(0, 4).join(', ')}`);
  return hits.length ? all.get(hits[0]) : undefined;
}

export function latestItemTimestamp(w, now, cfg) {
  if (w._latestTs !== undefined && w._latestTsZone === cfg.timezone) return w._latestTs;
  const direct = parseTimestamp(w.updated, now.offsetMs, cfg.timezone);
  if (direct) { w._latestTsZone = cfg.timezone; return (w._latestTs = {epochMs: direct.epochMs, stamp: w.updated}); }
  let best = null;
  for (const m of (w.body?.split(/^## Log\b/m)[1] || '').matchAll(/^- (\d{4}-\d{2}-\d{2}[^\n:]*?): /gm)) {
    const ts = parseTimestamp(m[1], now.offsetMs, cfg.timezone);
    if (ts && (!best || ts.epochMs > best.epochMs)) best = {epochMs: ts.epochMs, stamp: m[1]};
  }
  w._latestTsZone = cfg.timezone;
  return (w._latestTs = best);
}

export function readRecords(root, cfg, kind, opts = {}) {
  const c = cfg || loadConfig(root);
  switch (kind) {
    case 'words': return loadWords(root, c, opts.onlyDate);
    case 'decisions': return loadDecisions(root, c);
    case 'procedures': return loadProcedures(root, c);
    case 'work': return loadWork(root, c);
    case 'fundamentals': return loadFundamentals(root, c);
    case 'specs': {
      if (opts.product) return specLines(root, c, opts.product, opts);
      const counts = new Map();
      for (const d of loadDecisions(root, c).items) if (d.status === 'live') for (const sp of d.specs) counts.set(sp, (counts.get(sp) || 0) + 1);
      for (const p of loadProcedures(root, c).items) if (p.spec && !counts.has(p.spec)) counts.set(p.spec, 0);
      return [...counts.entries()].sort((a, b) => a[0].localeCompare(b[0])).map(([id, count]) => ({id, count}));
    }
    default: fail(`unknown record kind "${kind}" (expected words, decisions, procedures, specs, work or fundamentals)`);
  }
}

export const myLaneFile = root => gitStateFile(root, 'recollector-lane');
export const readMyLane = root => { try { return readFileSync(myLaneFile(root), 'utf8').trim(); } catch { return ''; } };
export function laneConfig(cfg, id, root = '') {
  const lanes = cfg.raw?.lanes || {}, key = (id && id !== true ? String(id) : '') || process.env.RECOLLECTOR_LANE || (root ? readMyLane(root) : '');
  if (!key) return null;
  if (!lanes[key]) fail(`unknown lane "${key}" (records/config.json lanes: ${Object.keys(lanes).join(', ') || 'none'})`);
  return {id: key, ...lanes[key]};
}
export const laneGoals = lane => (lane.goal || []).map(g => (typeof g === 'string' ? {cite: g} : g));
export const laneWordsMatch = lane => { const p = lane.match || (lane.topics || []).map(escRegex).join('|'); return p ? new RegExp(p, 'i') : null; };
export const laneItems = (root, cfg, lane) => loadWork(root, cfg).items.filter(w => (!lane || !w.meta.lane || w.meta.lane === lane.id) && !CLOSED_STATUSES.has(w.status));
export const statusKind = w => (w.status || '').toLowerCase().trim().split(/[\s:(,]/)[0];
export const laneGroup = w => { const s = (w.status || '').toLowerCase(), k = statusKind(w); return k === 'parked' ? 'parked' : k === 'idea' ? 'idea' : s === 'queued' ? 'next' : /waiting|blocked|held/.test(s) ? 'waiting' : 'flight'; };

const PIECE_TAG = /^job:(.+)$/i;
export const jobOf = w => (w.tags || parseList(w.meta?.tags)).map(t => PIECE_TAG.exec(String(t))?.[1]?.trim()).find(Boolean) || '';
export const isJobItem = (w, items) => (w.tags || parseList(w.meta?.tags)).some(t => String(t).toLowerCase() === 'job') || items.some(p => p !== w && jobOf(p) === w.id);
const isOpenItem = w => !CLOSED_STATUSES.has(w.status);

export function matchesHolder(w, holder) {
  if (!holder) return true;
  const want = String(holder).trim().toLowerCase(), raw = String(w.holder || '').trim().toLowerCase();
  if (!raw) return false;
  const first = raw.split(/[\s(;,]/)[0];
  return raw === want || first === want || raw.startsWith(`${want} `) || raw.startsWith(`${want}(`);
}

export function jobBoardLines({work, items, lane = null, holder = '', moveIds = new Set(), askedIds = new Set(), compact = false, level = 0, L = null, line, byOldest}) {
  const open = work.filter(isOpenItem), jobIds = new Set(open.filter(w => isJobItem(w, open)).map(w => w.id));
  if (!jobIds.size) return null;
  const rank = {flight: 0, waiting: 1, next: 2}, order = (a, b) => rank[laneGroup(a)] - rank[laneGroup(b)] || (laneGroup(a) === 'next' ? a.order - b.order : 0) || byOldest(a, b);
  const live = open.filter(w => !jobIds.has(w.id) && w.status !== 'closing' && rank[laneGroup(w)] !== undefined && !moveIds.has(w.id) && !askedIds.has(w.id)).sort(order);
  const loose = live.filter(w => !jobIds.has(jobOf(w)) && items.includes(w)), out = [];
  const allJobs = open.filter(w => jobIds.has(w.id)).sort((a, b) => a.order - b.order || a.title.localeCompare(b.title));
  const laneRe = lane ? laneWordsMatch(lane) : null;
  const jobIsMine = j => {
    const pieces = live.filter(w => jobOf(w) === j.id);
    if (holder) return matchesHolder(j, holder) || pieces.some(w => matchesHolder(w, holder));
    if (!lane) return true;
    if (j.meta?.lane) return j.meta.lane === lane.id;
    if (pieces.some(w => w.meta?.lane === lane.id)) return true;
    if (laneRe && laneRe.test(`${j.title} ${j.id} ${(j.tags || []).join(' ')}`)) return true;
    return !pieces.some(w => w.meta?.lane && w.meta.lane !== lane.id) && !laneRe;
  };
  const jobs = allJobs.filter(jobIsMine), otherJobs = allJobs.filter(j => !jobIsMine(j));
  if (loose.length) {
    out.push(`NOT UNDER A JOB (${loose.length}; put each under its job: item update <id> --job <job-id>, or make it a job: --tags job):`);
    for (const w of loose.slice(0, compact ? 6 : Infinity)) out.push(line(w));
    if (compact && loose.length > 6) out.push(`  + ${loose.length - 6} more: recollector item jobs`);
  }
  if (jobs.length) {
    out.push(`JOBS (${jobs.length}; each stays open until every piece under it has landed or been dropped by name; recollector item jobs <id> shows one whole):`);
    const perJob = compact ? [3, 2, 2, 1][level] ?? 1 : Infinity;
    for (const j of jobs) {
      const allPieces = live.filter(w => jobOf(w) === j.id);
      const minePieces = holder ? allPieces.filter(w => matchesHolder(w, holder)) : (lane ? allPieces.filter(w => !w.meta?.lane || w.meta.lane === lane.id) : allPieces);
      const otherPieceCount = allPieces.length - minePieces.length;
      const quiet = open.filter(w => jobOf(w) === j.id && ['idea', 'parked'].includes(laneGroup(w))).length;
      out.push(`JOB ${clip(j.title.replace(/^Job:\s*/i, ''), L ? L.title + 20 : 140)} [${j.holder || 'NO OWNER'}]: ${minePieces.length} open${otherPieceCount ? `, ${otherPieceCount} on other lanes` : ''}${quiet ? `, ${quiet} idea or parked` : ''}${j.status === 'closing' ? ', closing' : ''} [${j.id}]`);
      for (const w of minePieces.slice(0, perJob)) out.push(`  ${line(w)}`);
      if (minePieces.length > perJob) out.push(`    + ${minePieces.length - perJob} more: recollector item jobs ${j.id}`);
    }
  }
  if (otherJobs.length) {
    const otherOpen = otherJobs.reduce((n, j) => n + live.filter(w => jobOf(w) === j.id).length, 0);
    out.push(`Other ${holder ? 'holders' : 'lanes'}: ${otherJobs.length} job${otherJobs.length === 1 ? '' : 's'}, ${otherOpen} open item${otherOpen === 1 ? '' : 's'} (recollector item jobs).`);
  }
  return out;
}

export function jobLines(root, cfg, {limit = 8} = {}) {
  let items = [];
  try { items = loadWork(root, cfg).items.filter(isOpenItem); } catch { return []; }
  const jobs = items.filter(w => isJobItem(w, items)).sort((a, b) => (a.order ?? 999999) - (b.order ?? 999999) || a.title.localeCompare(b.title)), ids = new Set(items.map(w => w.id));
  const orphans = items.filter(w => jobOf(w) && !ids.has(jobOf(w))), loose = items.filter(w => !jobOf(w) && !jobs.includes(w));
  if (!jobs.length && !orphans.length) return loose.length ? [`NOT UNDER A JOB: all ${loose.length} open items. Make each job an item tagged job, and put the work started for it under it (recollector item update <id> --tags job:<job-id>); recollector item jobs lists them.`] : [];
  const line = j => { const ps = items.filter(p => jobOf(p) === j.id), owner = ps.filter(p => !p.holder).length; return `- ${clip(j.title.replace(/^Job:\s*/i, ''), 90)} [${j.holder || 'NO OWNER'}]: ${ps.length ? `${ps.length} open${owner ? `, ${owner} with no owner` : ''}: ${ps.slice(0, 2).map(p => `${clip(p.title, 40)} (${p.holder || 'no owner'})`).join('; ')}${ps.length > 2 ? `; +${ps.length - 2} more` : ''}` : 'no pieces open'}${j.status === 'closing' ? ', closing' : ''} [${j.id.slice(0, 40)}]`; };
  return [`JOBS (${jobs.length}; each stays open until every piece under it has landed or been dropped by name):`, ...jobs.slice(0, limit).map(line),
    ...(jobs.length > limit ? [`- and ${jobs.length - limit} more (recollector item jobs)`] : []),
    ...(orphans.length ? [`PIECES WHOSE JOB IS NOT OPEN (${orphans.length}): ${orphans.slice(0, 5).map(w => `${w.id.slice(0, 40)} -> ${jobOf(w)}`).join(', ')}`] : []),
    ...(loose.length ? [`NOT UNDER A JOB (${loose.length}): put each under its job (recollector item update <id> --tags job:<job-id>) or tag it job; recollector item jobs lists them.`] : [])];
}

export function requireJob(root, cfg, flags) {
  const tags = parseList(flags.tags).map(t => String(t).trim());
  if (tags.some(t => t.toLowerCase() === 'job')) return;
  const items = loadWork(root, cfg).items.filter(isOpenItem), jobs = items.filter(w => isJobItem(w, items));
  const named = tags.map(t => /^job:(.+)$/i.exec(t)?.[1]?.trim()).find(Boolean);
  if (named ? jobs.some(j => j.id === named) : !jobs.length) return;
  fail([named ? `no open job ${named}.` : 'new work opens under a job: add --job <job-id>, or open it as a job with --tags job.',
    ...(jobs.length ? ['Open jobs:', ...jobs.map(j => `  ${j.id}: ${clip(j.title, 100)} [${j.holder || 'no owner'}]`)] : ['No job is open: open one with recollector item job "<title>" --holder <who>.'])].join('\n'));
}

export function jobOpenFlags(flags, pos) {
  const title = (flags.title && flags.title !== true ? String(flags.title) : pos.join(' ')).trim();
  if (!title) fail('usage: recollector item job "<title>" --holder <who> [--words <cites>]');
  return {...flags, title: /^job:/i.test(title) ? title : `Job: ${title}`, tags: [...parseList(flags.tags), 'job'].join(', ')};
}

export function cmdJob(root, cfg, id) {
  const items = loadWork(root, cfg).items.filter(isOpenItem), job = items.find(w => w.id === id) || items.find(w => w.id.startsWith(id) && isJobItem(w, items));
  if (!job) fail(`no open job ${id} (recollector item jobs lists them)`);
  const pieces = items.filter(w => jobOf(w) === job.id);
  console.log(`JOB ${job.title} [${job.holder || 'NO OWNER'}] (${job.status}) [${job.id}]`);
  if (job.next) console.log(`  next: ${job.next}`);
  for (const w of pieces) console.log(`  - ${w.status} | ${clip(w.title, 110)} | ${w.holder || 'no owner'}${w.next ? ` | next: ${clip(w.next, 120)}` : ''} [${w.id}]`);
  if (!pieces.length) console.log('  no pieces open: when its work is done, recollector item done ' + job.id + ' --outcome "<what shipped>" --seen "<where a person sees it in the app>"');
}

export function cmdJobs(root, cfg) {
  const lines = jobLines(root, cfg, {limit: Infinity}), items = loadWork(root, cfg).items.filter(isOpenItem);
  const loose = items.filter(w => !jobOf(w) && !isJobItem(w, items));
  for (const l of lines.length ? lines : ['jobs: no open work']) console.log(l);
  for (const w of loose) console.log(`  - ${w.id}: ${clip(w.title, 100)} [${w.holder || 'no owner'}]`);
}


const QUERY_FILLER = new Set(['a', 'an', 'are', 'for', 'from', 'how', 'in', 'is', 'of', 'on', 'the', 'to', 'with']);
export const COMMON = new Set('about above after again against also always another anything are because been before being below between both but can cannot could did does doing done down during each else even every few first from further get got had has have having here how into its just know last least let like make many may might more most much must need never next not now off once only other our out over own same should since some still such than that the their them then there these they thing think this those though through too under until upon very want was way well were what when where which while who why will with within without would yes you your yours dude okay please really right sure thanks today tonight day days hour hours minute minutes week weeks tomorrow yesterday morning evening night good great new old one two three four five use used work works working left run running going doing want wants check checked help helps'.split(' '));
const SETTLED_STOP = new Set('about after again also always being every from have into just more most never only other over same should since some than that their them then there these they this those very what when where which while will with would your'.split(' '));
export const RULE_STOP = new Set('a about above after again against all almost alone along already also although always am among an and another any anybody anyone anything anywhere are around as at back be became because become becomes been before being below beside besides between both but by can cannot cant could couldnt did didnt do does doesnt doing done dont down during each either else enough etc even ever every everybody everyone everything everywhere far few first for from further get gets getting got gotten had hadnt has hasnt have havent having he her here hers herself him himself his how however i id if ill im in inside into is isnt it its itself just keep keeps last least less let lets like likely make makes making many may maybe me might mine more most mostly much must mustnt my myself near nearly need needed needing needs neither never next no nobody none noone nor not nothing now nowhere of off often ok okay on once one ones only onto or other others otherwise our ours ourselves out outside over own owner part per person please plus rather really right said same saw say saying says see seeing seen several shall she should shouldnt since so some somebody someone something sometime sometimes somewhere still such take taken takes taking tell telling tells than that the their theirs them themselves then there therefore these they thing things think thinks this those though through throughout thus to today together tonight too toward towards under unless until up upon us use used uses using user users usually very via want wanted wants was wasnt way ways we well were werent what whatever when whenever where wherever whether which while who whoever whole whom whose why will with within without wont would wouldnt yes yet you your yours yourself yourselves'.split(' '));
export const RULE_WORD_RE = /\b(?:never|nothing|only|alone|must\s+not|do\s+not|don't|cannot|can't|nobody|no)\b/i;
export const DATE_PAREN_RE = /\((?:~?\d{1,2}\s+(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)\b|20\d{2}-\d{2}-\d{2}|(?:his|her|their)\s+words?\b|the\s+owner\b|decision\b)[^)]*\)/gi;

export const searchText = v => (v || '').normalize('NFC').toLowerCase();
export const stemOf = w => (w.length > 3 ? w.replace(/(?:ing|ed|es|s|e)$/, '') : w);
export const topicTokens = text => { const s = String(text || ''); return (/[^\x00-\x7f]/.test(s) ? searchText(s).match(/\d+(?:\.\d+)+|[\p{L}\p{N}$]{2,}/gu) : s.toLowerCase().match(/\d+(?:\.\d+)+|[a-z0-9$]{2,}/g)) || []; };
export const textStems = text => new Set(topicTokens(text).map(stemOf));
export const settledKeys = text => [...new Set(String(text || '').toLowerCase().match(/[a-z][a-z0-9-]{3,}/g) || [])].filter(w => !SETTLED_STOP.has(w)).map(w => w.slice(0, 6));
export const touches = (keys, have) => { const shared = keys.filter(k => have.has(k)); return keys.length > 0 && (shared.length >= Math.min(2, keys.length) || shared.some(k => k.length >= 6)); };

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
    const checked = m[1].toLowerCase() === 'x', text = m[2].trim();
    const hasBuilt = /\bbuilt(?::|\s+in|\s+on|\s+at)?\s+\S+/i.test(text);
    const hasDeclined = /\bdeclined\s*:\s*\S+/i.test(text);
    let hasItem = false;
    if (workById) for (const tok of text.matchAll(/[a-z0-9][a-z0-9-]*/gi)) if (workById.has(tok[0].toLowerCase()) || workById.has(tok[0])) { hasItem = true; break; }
    const valid = checked && (hasBuilt || hasDeclined || hasItem);
    items.push({checked, valid, invalidTick: checked && !valid, text});
  }
  return {total: items.length, openCount: items.length === 0 ? 1 : items.filter(f => !f.valid).length, items};
}

export function keepAssessed(root, cfg, texts) {
  const inputs = Array.isArray(cfg.raw?.inputs) ? cfg.raw.inputs.filter(i => i && (typeof i === 'string' || i.dir)) : [];
  const found = new Set();
  for (const input of inputs) {
    const dir = String(input.dir || input).replace(/\/+$/, ''), re = new RegExp(escRegex(dir) + '/([A-Za-z0-9._-]+)', 'g');
    for (const t of texts) for (const m of t.matchAll(re)) found.add(`${dir}/${m[1]}`);
  }
  if (!found.size) return;
  withRecordsLock(root, () => {
    const path = join(root, cfg.recordsDir, 'assessed.txt');
    const have = existsSync(path) ? new Set(readFileSync(path, 'utf8').split('\n').map(l => l.trim()).filter(Boolean)) : new Set();
    for (const f of found) have.add(f);
    writeFileAtomic(path, [...have].sort().join('\n') + '\n');
  });
}

export function cmdSettled(root, cfg, flags, rest = []) {
  const decisions = readRecords(root, cfg, 'decisions').items, wordsData = readRecords(root, cfg, 'words');
  const facts = standingWords(root, cfg, decisions, wordsData);
  const check = flags.check === true && rest[0] ? rest[0] : flags.check;
  if (check === undefined) {
    const fundamentals = readRecords(root, cfg, 'fundamentals');
    if (fundamentals.length) { console.log('FUNDAMENTALS (this project):'); fundamentals.forEach((line, i) => console.log(`${i + 1}. ${line}`)); }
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
    for (const {f, keys} of keyed) if (touches(keys, have)) { hits++; console.log(`line ${i + 1} touches settled "${f.title}": ${clip(line.trim(), 140)}`); }
  });
  console.log(hits ? `${hits} line(s) touch settled facts: state each as settled or drop it, never relay a doubt.` : 'no line touches a settled fact.');
}


export function searchTerms(phrase) {
  const terms = [...new Set((phrase.match(/[\p{L}\p{M}\p{N}/@.#_-]+|\p{Extended_Pictographic}/gu) || []).map(t => t.replace(/^\.+|\.+$/g, '')).filter(Boolean))];
  const useful = terms.filter(t => !QUERY_FILLER.has(t));
  return (useful.length ? useful : terms).map(term => {
    if (/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\p{Script=Thai}]/u.test(term)) return text => text.includes(term);
    const plural = /^[a-z]{3,}$/.test(term) && !term.endsWith('s') ? '(?:s|es)?' : '';
    const pat = new RegExp(`(?:^|[^\\p{L}\\p{M}\\p{N}])${escRegex(term)}${plural}(?=$|[^\\p{L}\\p{M}\\p{N}])`, 'u');
    return text => text.includes(term) && pat.test(text);
  });
}

export function topicGroups(text, cfg) {
  const syn = Object.entries(cfg.raw.synonyms || {}).map(([k, v]) => [k, ...[].concat(v)].map(w => stemOf(searchText(w)))), seen = new Set(), groups = [];
  for (const w of topicTokens(text)) {
    if (QUERY_FILLER.has(w) || COMMON.has(w)) continue;
    const s = stemOf(w);
    if (seen.has(s)) continue;
    const g = syn.find(x => x.includes(s)) || [s];
    for (const x of g) seen.add(x);
    groups.push(g);
  }
  return groups;
}

export function unwrapProcedureSteps(body) {
  const out = [];
  for (const raw of String(body).split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) { out.push(''); continue; }
    if (!out.length || !out.at(-1) || /^(?:\d+[a-z]?[.)]|[-*+]|#+|\*\*[^*]+\*\*\s*$)/.test(line)) out.push(line);
    else out[out.length - 1] += ' ' + line;
  }
  return out.filter(Boolean);
}

export function splitProseSentences(text) {
  const codes = [];
  const masked = text.replace(/`[^`]+`|https?:\/\/\S+/g, m => (codes.push(m), `__CODE${codes.length - 1}__`)).replace(/^(?:\d+[a-z]?[.)]|[-*+])\s+/, '');
  return masked.split(/(?<=[.!?])\s+(?=[A-Za-z0-9"'(\[_])/).map(p => (codes.length ? p.replace(/__CODE(\d+)__/g, (_, i) => codes[Number(i)]) : p).trim()).filter(Boolean);
}

export function draftQuestions(text) {
  const body = String(text || '').replace(/```[\s\S]*?```/g, ' ').replace(/`[^`]*`/g, ' ').replace(/https?:\/\/\S+/g, ' ').replace(/^>.*$/gm, ' ').replace(/["“][^"”\n]*["”]/g, ' ');
  const out = [];
  for (const par of body.split(/\n\s*\n/)) {
    const sents = splitProseSentences(par);
    sents.forEach((s, i) => { if (/\?\s*$/.test(s)) out.push({text: s, context: sents.slice(Math.max(0, i - 2), i + 1).join(' ')}); });
  }
  return out;
}

const DRAFT_KINDS = new Set(['message', 'owner', 'mail', 'packet', 'brief', 'public', 'general']);
export function detectDraftKind(text, paths = [], explicit = '') {
  const forced = String(explicit || '').trim().toLowerCase();
  if (forced) { if (!DRAFT_KINDS.has(forced)) fail(`--kind must be one of: ${[...DRAFT_KINDS].join(', ')}`); return forced; }
  const normPaths = (paths || []).map(p => posix(String(p || ''))), bases = normPaths.map(p => basename(p));
  const raw = String(text || '').trim(), lines = raw.split(/\r?\n/), head = lines.slice(0, 8).join('\n'), firstLine = lines.find(l => l.trim())?.trim() || '';
  if ((/^(?:From|To):/m.test(head) && /^(?:To|Subject):/m.test(head)) || normPaths.some(p => /(?:^|\/)mail\//i.test(p))) return 'mail';
  if ((/^(?:FUNDAMENTALS|SETTLED)\b/m.test(raw) && /^##\s+(?:Do|Why|Start and bar|How we work)\b/im.test(raw)) || /```json\s*\n\s*\{[^\n]*"ref"\s*:[^\n]*"paths"\s*:/m.test(raw) || /^For [A-Z][A-Z0-9_-]{1,24}:\s+(?:continue|stop|start|finish|repack)\b/m.test(firstLine) || normPaths.some(p => /(?:^|\/)packets?\//i.test(p))) return 'packet';
  if (/^##\s+Rules for every job\b/im.test(raw) || (/^##\s+(?:Do|Tasks?)\b/im.test(raw) && /^##\s+(?:Bar|Finish)\b/im.test(raw) && /^(?:From the lead|##\s+(?:Read first|Why|His words|Owner(?:'s)? words|Their words))\b/im.test(raw)) || normPaths.some(p => /(?:^|\/)(?:briefs\/|BRIEF\.md$|.*-brief\.md$)/i.test(p))) return 'brief';
  if (bases.some(b => /^(?:README|CHANGELOG|LICENSE|SECURITY|CONTRIBUTING)(?:\.[^/]+)?$/i.test(b) || /(?:listing|release[-_ ]notes|store[-_ ]copy|public[-_ ]words)/i.test(b)) || /^(?:#\s*)?(?:README|Release notes|Changelog|Store listing|App listing)\b(?:\s+(?:for|of|—|-|:)|:)/i.test(firstLine)) return 'public';
  return bases.some(b => /^(?:msg\d*|message|reply|response|answer|update)[._-]?/i.test(b)) ? 'message' : 'general';
}
export function procedureScopes(p) {
  const explicit = parseList(p.meta?.scope || p.meta?.for || p.meta?.kinds).map(s => s.toLowerCase()).filter(s => DRAFT_KINDS.has(s));
  if (explicit.length) return new Set(explicit);
  const head = `${p.id || ''} ${p.title || ''} ${p.when || ''}`;
  if (/\b(?:public[-_ ]words|public\s+text|store\s+listing|app\s+copy|release\s+notes)\b/i.test(head)) return new Set(['public']);
  if (/\b(?:message[-_ ]to[-_ ](?:him|her|them|the[-_ ]person|the[-_ ]user|the[-_ ]owner)|reply[-_ ]to[-_ ](?:him|her|them|the[-_ ]person|the[-_ ]user|the[-_ ]owner)|final\s+message)\b/i.test(head)) return new Set(['message', 'owner', 'general']);
  return null;
}

export const decisionsShown = [];
export function noteShownLater(root, cfg, ids) { if (ids.length) for (const f of decisionsShown) try { f(root, cfg, ids); } catch {} }

export function findDecisions(root, cfg, text, {all = false, skip = [], decisions = null, wordsByCite = null, minScore = 0, narrow = false, narrowLimit = 8, withMeta = false} = {}) {
  let groups = topicGroups(text, cfg);
  const pool = (decisions || loadDecisions(root, cfg).items).filter(d => (all || d.status === 'live') && !skip.includes(d.id) && d.id !== 'charter');
  const noHits = matchNoDecisions(pool, text);
  if (!groups.length && !noHits.length) return [];
  const byCite = wordsByCite || loadWords(root, cfg).byCite;
  const stems = pool.map(d => ({d, head: textStems(`${d.title} ${d.topics.join(' ')} ${d.area}`), body: textStems(d.body)}));
  if (minScore) groups = groups.filter(g => stems.filter(x => g.some(s => x.head.has(s) || x.body.has(s))).length <= Math.max(3, stems.length / 5));
  const groupDf = groups.map(g => stems.filter(x => g.some(s => x.head.has(s) || x.body.has(s))).length);
  const rareCut = Math.max(4, stems.length * 0.35), hasRareGroup = groups.length >= 2 && groupDf.some(n => n > 0 && n <= rareCut);
  let out = [];
  for (const {d, head, body} of stems) {
    let score = 0, headHits = 0, totalHits = 0, rareHits = 0;
    for (let i = 0; i < groups.length; i++) {
      const g = groups[i], idf = Math.log2((stems.length + 2) / (groupDf[i] + 1));
      if (g.some(s => head.has(s))) { score += 1 + idf * 1.5; headHits++; totalHits++; if (groupDf[i] <= rareCut) rareHits++; }
      else if (g.some(s => body.has(s))) { score += 0.5 + idf * 0.5; totalHits++; if (groupDf[i] <= rareCut) rareHits++; }
    }
    if (score && score + (d.pin ? 1 : 0) >= minScore) out.push({d, cited: hasPersonCite(d, byCite), score: score + (d.pin ? 1 : 0), headHits, totalHits, rareHits});
  }
  for (const d of noHits) if (!out.some(x => x.d.id === d.id)) out.push({d, cited: hasPersonCite(d, byCite), score: 12, headHits: 2, totalHits: 2, rareHits: 1});
  if (narrow && out.length > narrowLimit) {
    if (hasRareGroup && out.some(x => x.rareHits > 0)) out = out.filter(x => x.rareHits > 0);
    if (groups.length >= 2) {
      const mh = out.filter(x => x.totalHits >= 2 && x.headHits >= 1);
      out = mh.length ? mh : out.some(x => x.headHits >= 1) ? out.filter(x => x.headHits >= 1) : out.some(x => x.totalHits >= 2) ? out.filter(x => x.totalHits >= 2) : out;
    } else if (out.some(x => x.headHits >= 1)) out = out.filter(x => x.headHits >= 1);
  }
  out.sort((a, b) => Number(b.totalHits >= 2) - Number(a.totalHits >= 2) || Number(hasRareGroup && b.rareHits > 0) - Number(hasRareGroup && a.rareHits > 0) || Number(b.headHits >= 1) - Number(a.headHits >= 1) || Math.min(b.headHits, 3) - Math.min(a.headHits, 3) || Number(b.cited) - Number(a.cited) || b.score - a.score || b.headHits - a.headHits || compareDecisionsNewestFirst(a.d, b.d, byCite, cfg));
  return withMeta ? out : out.map(x => x.d);
}

export function printDecided(root, cfg, text, {limit = 8, all = false, skip = [], decisions = null, wordsByCite = null, showMore = true, head = "DECIDED (the person's live decisions on this, best match first. State them as facts and never re-ask)"} = {}) {
  const byCite = wordsByCite || loadWords(root, cfg).byCite;
  const found = findDecisions(root, cfg, text, {all, skip, decisions, wordsByCite: byCite, narrow: true, narrowLimit: limit, withMeta: true});
  if (!found.length) return 0;
  console.log(`${head}:`);
  noteShownLater(root, cfg, found.slice(0, limit).map(x => x.d.id));
  for (const {d} of found.slice(0, limit)) {
    const quote = /^> ?(.+)$/m.exec(d.body)?.[1] || '';
    const parts = [d.id, ...(d.status !== 'live' ? [d.status] : []), ...[attribution(d, byCite)].filter(Boolean), ...(decisionDate(d) ? [decisionDate(d)] : []), ...(d.status === 'live' && d.specs.length && !d.test ? ['OWED: no test checks it yet'] : [])];
    console.log(`- ${d.title} [${parts.join(', ')}]`);
    if (quote) console.log(`    ${clip(quote, 200)}`);
  }
  if (showMore) { const rest = found.slice(limit).filter(x => x.headHits >= 1).length; if (rest > 0) console.log(`  + ${rest} more matching decisions: narrow with a rarer word (or --full)`); }
  return found.length;
}

export function saidAbout(root, cfg, text, {cites = [], skip = [], limit = 3} = {}) {
  const {allEntries, byCite} = loadWords(root, cfg), hidden = new Set([...cites, ...skip]);
  const cited = cites.map(c => byCite.get(c)).filter(w => w && w.source !== 'relay');
  const docs = allEntries.filter(w => !hidden.has(w.cite) && !w.supersededBy && w.source !== 'relay')
    .map(w => ({kind: 'words', id: w.cite, at: w.time || w.date, show: w.quote, note: w.note, text: searchText(`${w.quote}\n${w.context}\n${w.note}`)}));
  const scores = new Map();
  for (const match of searchTerms(searchText(text))) { const hits = docs.filter(d => match(d.text)); for (const d of hits) scores.set(d, (scores.get(d) || 0) + 1 / hits.length); }
  return {cited, related: [...scores].filter(([, sc]) => sc >= 0.25).sort((a, b) => b[1] - a[1] || String(b[0].at).localeCompare(String(a[0].at))).slice(0, limit).map(([d]) => d)};
}

export function printSaid(root, cfg, text, opts) {
  const {cited, related} = saidAbout(root, cfg, text, opts);
  if (!cited.length && !related.length) return false;
  console.log("SAID (the person's own words on this. Act and ask from these, never from memory):");
  for (const w of cited) console.log(`- cited ${w.cite} ${w.time || w.date}: "${clip(w.quote, 220)}"`);
  for (const d of related) console.log(`- ${d.id} ${d.at}: "${clip(d.show, 220)}"${d.note ? ` — lead's note, not the person's words: ${d.note}` : ''}`);
  return true;
}


export const stems = text => new Set(topicTokens(text).filter(t => !COMMON.has(t)).map(stemOf));
const windows = text => String(text).split(/\n+/).flatMap(par => {
  const s = par.split(/(?<=[.!?;])\s+/);
  return s.map((one, i) => stems(`${one} ${s[i + 1] || ''}`));
});
const weigh = (groups, sets) => groups.map(g => Math.log2((sets.length + 2) / (sets.filter(x => g.some(s => x.has(s))).length + 1)));
function cover(groups, weights, parts) {
  const total = weights.reduce((a, b) => a + b, 0) || 1;
  let best = {n: 0, share: 0};
  for (const p of parts) {
    let n = 0, w = 0;
    groups.forEach((g, i) => { if (g.some(s => p.has(s))) { n++; w += weights[i]; } });
    if (w / total > best.share) best = {n, share: w / total};
  }
  return best;
}

const atMs = w => parseTimestamp(w.time || w.date, 0, 'UTC')?.epochMs || 0;

export function wordsOn(cfg, line, words, share = 0.6) {
  const theirs = words.filter(w => w.source !== 'relay' && !w.supersededBy && !isRelayPrompt(w.quote));
  const groups = topicGroups(line, cfg), weights = weigh(groups, theirs.map(w => stems(w.quote))), need = Math.min(2, groups.length);
  if (!groups.length) return [];
  return theirs.filter(w => { const c = cover(groups, weights, windows(w.quote)); return c.n >= need && c.share >= share; }).reverse().sort((a, b) => atMs(b) - atMs(a));
}

export function decisionsOn(cfg, line, decisions, share = 0.5) {
  const live = decisions.filter(d => d.status === 'live' && d.id !== 'charter'), heads = live.map(d => stems(`${d.title} ${d.topics.join(' ')}`));
  const groups = topicGroups(line, cfg), weights = weigh(groups, heads), need = Math.min(2, groups.length);
  if (!groups.length) return [];
  return live.filter((d, i) => { const c = cover(groups, weights, [heads[i]]); return c.n >= need && c.share >= share; });
}

const decisionKeys = new WeakMap();
function keysOf(cfg, decisions) {
  const had = decisionKeys.get(decisions);
  if (had) return had;
  const live = decisions.filter(d => d.status === 'live' && d.id !== 'charter'), count = new Map();
  for (const d of live) for (const s of stems(d.title)) count.set(s, (count.get(s) || 0) + 1);
  const keys = live.map(d => ({d, key: topicGroups(d.title, cfg).map(g => ({g, w: Math.log2((live.length + 2) / (Math.max(0, ...g.map(s => count.get(s) || 0)) + 1))})).sort((x, y) => y.w - x.w).slice(0, 6)}));
  decisionKeys.set(decisions, keys);
  return keys;
}
export function strongDecisions(cfg, text, decisions) {
  const parts = windows(text), said = new Set(parts.flatMap(p => [...p])), need = 5;
  return keysOf(cfg, decisions).map(({d, key}) => {
    const c = key.filter(x => x.g.some(s => said.has(s))).length >= need ? cover(key.map(x => x.g), key.map(x => x.w), parts) : {n: 0, share: 0};
    return {d, ...c, need};
  }).filter(x => x.n >= x.need).sort((x, y) => y.share - x.share || y.n - x.n).map(x => x.d);
}

const OPPOSITES = [[/\bfree\b/i, /\b(?:paid|buy|purchase)\b/i], [/\balways\b/i, /\bnever\b/i]];
export function mayClash(a, b) {
  const x = stems(a), y = stems(b), shared = [...x].filter(s => y.has(s)).length;
  if (shared < 3 || shared < Math.min(x.size, y.size) / 2) return false;
  return OPPOSITES.some(([p, q], i) => [[a, b], [b, a]].some(([m, n]) => p.test(m) && !q.test(m) && q.test(n) && (!p.test(n) || (i === 0 && /\b(?:every|all)\b/i.test(m)))));
}

export function beforeDeciding(cfg, {title, cites, id}, words, decisions) {
  const said = [...new Map(wordsOn(cfg, title, words).map(w => [w.quote, w])).values()], on = decisionsOn(cfg, title, decisions).filter(d => d.id !== id), out = [];
  const short = (s, n) => { const t = String(s).replace(/\s+/g, ' '); return t.length > n ? `${t.slice(0, n - 3)}...` : t; };
  const newest = said[0], behind = list => newest && !list.includes(newest.cite) && !list.some(c => atMs(words.find(w => w.cite === c) || {}) > atMs(newest));
  const note = list => (behind(list) ? [`    does not cite the newest word on this: ${newest.cite}`] : []);
  if (said.length) out.push('THEIR WORDS ON THIS, newest first (read them all before this stands):', ...said.map(w => `- ${String(w.time || w.date).slice(5, 16)} "${short(w.quote, 130)}" (${w.cite})`));
  if (newest) out.push(`This decision${behind(cites) ? ' does not cite' : ' cites'} the newest word on it${behind(cites) ? `: ${newest.cite}` : '.'}`);
  if (on.length) out.push('LIVE DECISIONS ON THIS:', ...on.flatMap(d => [`- ${short(d.title, 160)} [${d.id}]`, ...note(d.words)]));
  const every = [{id: id || 'this', title}, ...on];
  for (let i = 0; i < every.length; i++) for (let j = i + 1; j < every.length; j++) {
    const a = every[i], b = every[j];
    if (a.beside?.includes(b.id) || b.beside?.includes(a.id) || !mayClash(a.title, b.title)) continue;
    out.push('MAY NOT BOTH HOLD:', `- ${short(a.title, 160)} [${a.id}]`, `- ${short(b.title, 160)} [${b.id}]`);
  }
  return out;
}


export const normQuoteText = q => String(q || '').replace(/\s+/g, ' ').trim().normalize('NFC');
export const quoteKey = (quote, context = '') => JSON.stringify([normQuoteText(quote), String(context || '').trim()]);
export const HARNESS_TEXT_RE = /^(?:This session is being continued from a previous conversation|This session's worker process was restarted|<system-reminder>|<task-notification>|\[SYSTEM NOTIFICATION|<cross-session-message|<command-name>|Tool loaded\.|\[Request interrupted|\(Written by the [^)]{0,80}not typed by the user)/;
export function isHarnessText(text) {
  const s = String(text ?? '').trim();
  return !s || s.startsWith('/') || HARNESS_TEXT_RE.test(s);
}

function ensureUnionMerge(root, cfg) {
  const path = join(root, cfg.recordsDir, 'words', '.gitattributes');
  if (!existsSync(path)) writeFileAtomic(path, '*.md merge=union\n');
}

function findMatchingWord(entries, text, context, now, cfg, {matchAnyTime = false, windowMs = 120000} = {}) {
  const norm = normQuoteText(text), ctx = String(context || '').trim();
  const minPrefix = `${now.dateStr} ${now.timeStr}`;
  for (const e of entries) {
    if (normQuoteText(e.quote) !== norm) continue;
    if (matchAnyTime) return e;
    if (String(e.time || '').startsWith(minPrefix)) return e;
    if (ctx && String(e.context || '').trim() === ctx) return e;
    const eMs = parseTimestamp(e.time || '', now.offsetMs, cfg.timezone)?.epochMs;
    if (eMs && Math.abs(now.epochMs - eMs) <= windowMs) return e;
  }
  return null;
}

export function recordWord(root, cfg, opts = {}) {
  const rawText = String(opts.text || '').trim();
  if (!rawText) fail('usage: recollector save <quote>');
  if (containsCredential(rawText, cfg)) {
    return {cite: '', skipped: true, skippedCredential: true, duplicate: false, stamp: '', dateStr: '', file: ''};
  }
  const text = redactSecrets(rawText, cfg);
  const clockMs = Date.now();
  const atMs = Number.isFinite(opts.atMs) && opts.atMs > 0 ? Math.min(opts.atMs, clockMs) : clockMs;
  const now = nowInZone(cfg, new Date(atMs));
  const context = redactKeys(String(opts.context || '').replace(/[\r\n]+/g, ' ').trim());
  const note = optionText(opts.note);
  const supersedes = optionText(opts.supersedes);
  return withWordsLock(root, () => {
    const dir = join(root, cfg.recordsDir, 'words');
    mkdirSync(dir, {recursive: true});
    ensureUnionMerge(root, cfg);
    const file = join(dir, `${now.dateStr}.md`);
    try { writeFileSync(file, `---\ndate: ${now.dateStr}\n---\n\n# Owner words, ${now.dateStr}\n`, {flag: 'wx'}); } catch (e) { if (e.code !== 'EEXIST') throw e; }
    const existing = readFileSync(file, 'utf8');
    const entries = loadWords(root, cfg, now.dateStr).allEntries;
    const matchOpts = {matchAnyTime: Boolean(opts.matchAnyTime), windowMs: opts.windowMs ?? 60000};
    let dup = opts.msg ? null : findMatchingWord(entries, text, context, now, cfg, matchOpts);
    if (!opts.msg && !dup && (matchOpts.matchAnyTime || matchOpts.windowMs)) {
      const prevDate = nowInZone(cfg, new Date(now.epochMs - 86400000)).dateStr;
      if (prevDate !== now.dateStr && existsSync(join(dir, `${prevDate}.md`))) {
        dup = findMatchingWord(loadWords(root, cfg, prevDate).allEntries, text, context, now, cfg, matchOpts);
      }
    }
    if (dup) return {cite: dup.cite, duplicate: true, stamp: dup.time || now.stamp, dateStr: dup.date || now.dateStr, file};
    assertCites(root, cfg, [context, note].filter(Boolean).join('\n'));
    if (supersedes) citedWords(root, cfg, parseList(supersedes));
    if (!opts.quiet) noteClock(now, cfg, entries.at(-1)?.time, entries.at(-1)?.cite);
    const clock = getClockParts(new Date(now.epochMs), cfg.timezone);
    let id;
    do id = `w-${now.compactDate}-${clock.hour}${clock.minute}${clock.second}${Math.random().toString(16).slice(2, 4)}`;
    while (existing.includes(`\n## ${id}\n`));
    const cite = `${now.dateStr}#${id}`;
    const tags = formatList(parseList(opts.tags));
    const blockLines = [`\n## ${id}`, `time: ${now.stamp}`];
    if (tags) blockLines.push(`tags: ${tags}`);
    if (context) blockLines.push(`context: ${context}`);
    if (opts.source) blockLines.push(`source: ${String(opts.source).replace(/[\r\n]+/g, ' ').trim()}`);
    if (optionText(opts.lane)) blockLines.push(`lane: ${optionText(opts.lane).replace(/\s+/g, ' ')}`);
    if (opts.msg) blockLines.push(`msg: ${opts.msg}`);
    if (note) blockLines.push(`note: ${note.replace(/\s+/g, ' ')}`);
    if (supersedes) blockLines.push(`supersedes: ${formatList(parseList(supersedes))}`);
    blockLines.push('', ...text.replace(/\r\n/g, '\n').split('\n').map(l => (l ? `> ${l}` : '>')), '');
    appendFileSync(file, (existing.endsWith('\n') ? '' : '\n') + blockLines.join('\n'));
    return {cite, duplicate: false, stamp: now.stamp, dateStr: now.dateStr, file};
  });
}

export function unsavedMessages(root, cfg, messages) {
  const entries = loadWords(root, cfg).allEntries, ids = new Set(entries.map(w => w.msg).filter(Boolean)), free = new Map();
  const offsetMs = nowInZone(cfg).offsetMs;
  for (const w of entries) if (!w.msg && !w.tags.includes('unconfirmed')) { const k = normQuoteText(w.quote); free.set(k, [...(free.get(k) || []), parseTimestamp(w.time || w.date, offsetMs, cfg.timezone)?.epochMs ?? Infinity]); }
  const missing = [], refused = [];
  for (const m of messages) {
    if (containsCredential(m.text, cfg)) { refused.push(m); continue; }
    if (ids.has(m.id)) continue;
    const times = free.get(normQuoteText(redactSecrets(m.text.trim(), cfg))) || [], i = times.findIndex(t => t >= (m.timeMs || 0) - 10 * 60 * 1000);
    if (i >= 0) times.splice(i, 1);
    else { missing.push(m); ids.add(m.id); }
  }
  return {missing, refused};
}

export function captureTranscriptWords(root, cfg, messages = [], {lane = '', skipPatterns = null} = {}) {
  const skip = (skipPatterns || cfg?.raw?.hookSkip || []).map(pat => { try { return new RegExp(pat, 'i'); } catch { return null; } }).filter(Boolean);
  const toLane = lane || process.env.RECOLLECTOR_LANE || readMyLane(root);
  const recorded = [], cites = [];
  let skipped = 0, skippedCredentials = 0;
  const list = Array.isArray(messages) ? messages : [];
  if (!list.length) return {recorded, skipped, skippedCredentials, cites};
  return withWordsLock(root, () => {
    const marked = list.filter(m => m?.id), fresh = marked.length ? new Set(unsavedMessages(root, cfg, marked).missing) : new Set();
    for (const msg of list) {
      const raw = String(msg?.text ?? '').trim();
      if (!raw || (!msg.id && (isHarnessText(raw) || skip.some(re => re.test(raw))))) { skipped++; continue; }
      if (containsCredential(raw, cfg)) { skipped++; skippedCredentials++; continue; }
      if (msg.id && !fresh.has(msg)) { skipped++; continue; }
      const upload = isRelayPrompt(raw), typed = upload ? typedWithUpload(raw) : '';
      const hasTime = Number.isFinite(msg.timeMs) && msg.timeMs > 0;
      const base = {
        atMs: hasTime ? msg.timeMs : undefined,
        matchAnyTime: !hasTime,
        windowMs: 30 * 60 * 1000,
        msg: msg.id,
        lane: msg.lane || toLane,
        context: msg.context ? redactKeys(msg.context) : '',
        quiet: true,
      };
      const parts = [{text: raw, source: upload ? 'relay' : 'prompt'}, ...(typed ? [{text: typed, source: 'prompt'}] : [])];
      for (const part of parts) {
        const r = recordWord(root, cfg, {...base, ...part, tags: [msg.scripted ? 'scripted' : '', msg.unmarked ? 'unconfirmed' : '', part.source === 'prompt' && isCorrection(part.text) ? 'correction' : ''].filter(Boolean).join(',')});
        if (r.skipped) { skipped++; if (r.skippedCredential) skippedCredentials++; }
        else if (!r.duplicate) { recorded.push(r.cite); cites.push(r.cite); }
        else skipped++;
      }
    }
    return {recorded, skipped, skippedCredentials, cites};
  });
}

export function cmdWord(root, cfg, flags, pos, opts = {}) {
  const quiet = typeof opts === 'boolean' ? opts : Boolean(opts?.quiet);
  const onRecorded = typeof opts === 'object' && opts ? opts.onRecorded : null;
  rejectInventedTimeFlags(flags);
  if (flags['from-transcript']) {
    const file = resolve(root, optionText(flags['from-transcript']));
    if (!existsSync(file)) fail(`transcript file not found: ${flags['from-transcript']}`);
    let msgs = [];
    const raw = readFileSync(file, 'utf8').trim();
    if (raw.startsWith('[')) { try { msgs = JSON.parse(raw); } catch (e) { fail(`invalid transcript JSON: ${e.message}`); } }
    else for (const line of raw.split('\n')) { if (!line.trim()) continue; try { msgs.push(JSON.parse(line)); } catch {} }
    const res = captureTranscriptWords(root, cfg, msgs.map(m => (m?.id ? m : {...m, unmarked: true})), {lane: optionText(flags.lane)});
    const credNote = res.skippedCredentials ? `, ${res.skippedCredentials} credential${res.skippedCredentials === 1 ? '' : 's'}` : '';
    console.log(`captured ${res.recorded.length} word${res.recorded.length === 1 ? '' : 's'} (${res.skipped} skipped${credNote})${res.recorded.length ? `: ${res.recorded.join(', ')}` : ''}`);
    return res.recorded;
  }
  let text = pos.join(' ').trim();
  if ((!text || text === '-') && !process.stdin.isTTY) text = readFileSync(0, 'utf8').trim();
  if (!text) fail('usage: recollector save <quote>');
  const res = recordWord(root, cfg, {
    text, tags: flags.tags, context: flags.context, source: flags.source, lane: flags.lane,
    note: flags.note, supersedes: flags.supersedes, quiet,
    ...(typeof opts === 'object' && opts ? {matchAnyTime: opts.matchAnyTime, windowMs: opts.windowMs} : {}),
  });
  if (res.skipped) {
    if (!quiet) console.log('skipped: message contains a credential');
    return '';
  }
  if (res.duplicate) {
    console.log(`already recorded ${res.cite} in ${cfg.recordsDir}/words/${res.dateStr}.md (${res.stamp})`);
    return res.cite;
  }
  console.log(`recorded ${res.cite} in ${cfg.recordsDir}/words/${res.dateStr}.md (${res.stamp})`);
  if (!quiet) {
    onRecorded?.(root, cfg, text, res.cite);
    printSaid(root, cfg, text, {skip: [res.cite]});
  }
  const after = loadWords(root, cfg);
  for (const p of loadProcedures(root, cfg).items) {
    const hit = wordsBehind(p.body, after, {limit: 1000}).newer.find(x => x.word.cite === res.cite);
    if (hit) console.log(`UPDATE ${p.id}: it quotes ${hit.over} on the same topic. Rewrite that line from these newer words, or recollector save --note ${res.cite} "<what it decides>" --supersedes ${hit.over}`);
  }
  return res.cite;
}

export function cmdNote(root, cfg, flags, pos) {
  rejectInventedTimeFlags(flags);
  const help = 'usage: recollector save --note <cite> <what it decides> [--supersedes CITE]', cite = pos[0] || '', [day, id] = cite.split('#');
  if (!id || !isValidYmd(day)) fail(help);
  const note = pos.slice(1).join(' ').replace(/\s+/g, ' ').trim();
  if (!note && flags.supersedes === undefined) fail(help);
  withWordsLock(root, () => {
    const file = join(root, cfg.recordsDir, 'words', `${day}.md`), lines = existsSync(file) ? readFileSync(file, 'utf8').replace(/\r\n/g, '\n').split('\n') : [], at = lines.indexOf(`## ${id}`);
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
    if (note) { assertCites(root, cfg, note); set('note', note); }
    if (flags.supersedes !== undefined) { const old = parseList(optionText(flags.supersedes)); citedWords(root, cfg, old); set('supersedes', formatList(old)); }
    writeFileAtomic(file, lines.join('\n'));
  });
  console.log(`noted ${cite}`);
  if (note.length > 90) console.warn('Warning: now clips a note over 90 characters. Say it in fewer words.');
}


function resolveDecisionPath(root, cfg, idOrPrefix) {
  const dirs = [join(root, cfg.recordsDir, 'decisions'), join(root, cfg.recordsDir, 'archive', 'decisions')];
  for (const dir of dirs) {
    if (!existsSync(dir)) continue;
    const exact = join(dir, `${idOrPrefix}.md`);
    if (existsSync(exact)) return {id: idOrPrefix, path: exact, archived: dir.includes('/archive/')};
  }
  const hits = [];
  for (const dir of dirs) {
    if (!existsSync(dir)) continue;
    for (const f of readdirSync(dir)) {
      const k = f.endsWith('.md') ? f.slice(0, -3) : '';
      if (k && k.startsWith(idOrPrefix) && !hits.some(h => h.id === k)) hits.push({id: k, path: join(dir, f), archived: dir.includes('/archive/')});
    }
  }
  if (hits.length === 1) return hits[0];
  fail(`--supersedes ${idOrPrefix}: ${hits.length ? `starts ${hits.length} decisions (${hits.slice(0, 3).map(h => h.id).join(', ')})` : 'names no decision'}`);
}

export function cmdDecide(root, cfg, flags, pos) {
  rejectInventedTimeFlags(flags);
  if (flags.chose !== undefined || flags.not !== undefined || flags.open !== undefined || flags.question !== undefined) return cmdDecideChoice(root, cfg, flags, pos, cmdDecide);
  return withRecordsLock(root, () => {
    const now = nowInZone(cfg), title = pos.join(' ').replace(/\s+/g, ' ').trim(), name = optionText(flags.name);
    if (!title && !name) fail('usage: recollector decide "<the decision in one line>" --words CITES [--into PROCEDURE[:STEP] | --into charter] [--topics a,b] [--area AREA] [--supersedes ID] [--beside [ID]] [--pin] [--once WORK] [--name ID] [--body -]');
    const id = slugify(name || title), dir = join(root, cfg.recordsDir, 'decisions'), file = join(dir, `${id}.md`);
    const prev = existsSync(file) ? parseFrontMatter(readFileSync(file, 'utf8')) : null;
    if (!prev && !title) fail(`decision not found: ${id}`);
    const cites = parseList(optionText(flags.words)), byCite = citedWords(root, cfg, cites), wordsMap = cites.length ? byCite : null, personCites = [];
    for (const c of cites) { if (byCite.get(c)?.source === 'relay') { console.warn(`Warning: ${c} is a relay (source: relay), not the person's words — not quoted`); continue; } personCites.push(c); }
    const oldEntries = parseList(optionText(flags.supersedes)).map(o => resolveDecisionPath(root, cfg, slugify(o))).filter(o => o.id !== id);
    const old = oldEntries.map(o => o.id);
    const topicsList = parseList(formatList([...parseList(prev?.meta.topics), ...parseList(optionText(flags.topics))])), topicSet = new Set(topicsList.map(t => t.toLowerCase()));
    const existingLive = loadDecisions(root, cfg).items.filter(d => d.status === 'live' && d.id !== id && !old.includes(d.id) && d.id !== 'charter');
    const sameTopicBefore = topicSet.size ? existingLive.filter(d => d.topics.some(t => topicSet.has(t.toLowerCase()))).sort((a, b) => compareDecisionsNewestFirst(a, b, wordsMap, cfg)) : [];
    const besideIds = [];
    if (flags.beside !== undefined) {
      if (flags.beside === true) besideIds.push(...sameTopicBefore.map(d => d.id));
      else for (const b of parseList(optionText(flags.beside)).map(o => slugify(o))) { if (!existsSync(join(dir, `${b}.md`))) console.warn(`Warning: no decision ${b} to sit beside`); besideIds.push(b); }
    }
    const meta = {
      ...prev?.meta, id, title: title || prev.meta.title, area: optionText(flags.area) || prev?.meta.area || cfg.areas[0], status: 'live',
      topics: formatList(topicsList), words: formatList([...parseList(prev?.meta.words), ...personCites]),
      supersedes: formatList([...parseList(prev?.meta.supersedes), ...old]), beside: formatList([...parseList(prev?.meta.beside), ...besideIds]), updated: now.stamp,
    };
    const linkOnly = prev && !title && !personCites.length && ['topics', 'area', 'pin', 'once', 'spec', 'test', 'body', 'into'].every(k => flags[k] === undefined);
    if (linkOnly && prev.meta.updated) meta.updated = prev.meta.updated;
    if (flags.pin !== undefined) meta.pin = flags.pin === true || flags.pin === 'true' ? 'true' : '';
    if (flags.once !== undefined) meta.once = optionText(flags.once);
    if (flags.spec !== undefined) {
      const given = parseList(optionText(flags.spec)).map(x => slugify(x)), known = new Set(loadProcedures(root, cfg).items.map(p => p.spec).filter(Boolean));
      const unknown = given.filter(x => !known.has(x) && x.split('-').length > 4);
      if (unknown.length) fail(`--spec ${unknown.join(', ')}: names no product spec (known: ${[...known].sort().join(', ')}). The rule itself goes in the decision's line.`);
      meta.spec = formatList([...new Set([...parseList(meta.spec), ...given])]);
    }
    if (flags.test !== undefined) meta.test = optionText(flags.test);
    if (meta.spec && !personCites.length && !parseList(meta.words).length && !meta.test) fail(`a ruling on ${meta.spec} with no words of theirs names the test that proves it: --test <test file or name>`);
    delete meta.superseded_by;
    let body = flags.body !== undefined ? optionBody(flags.body) : (prev?.body.trim() || '');
    assertCites(root, cfg, `${title}\n${body}`);
    const allCites = parseList(meta.words), quoted = allCites.length ? citedWords(root, cfg, allCites) : byCite;
    for (const c of allCites) { const w = quoted.get(c); if (w && w.source !== 'relay' && !body.includes(c)) body += `${body ? '\n\n' : ''}> "${clip(w.quote, 400)}" (${c}, ${w.time || w.date})`; }
    const extraFigs = personCites.length ? unquotedFigures(meta.title, personCites.map(c => byCite.get(c)?.quote || '')) : [];
    if (extraFigs.length) console.warn(`Warning: title includes figure(s) not in the cited words (${extraFigs.join(', ')}) — verify this figure is the person's, or write it as the lead's target`);
    const goneRecords = [];
    for (const o of oldEntries) {
      const gone = existsSync(o.path) ? parseFrontMatter(readFileSync(o.path, 'utf8')) : null;
      if (!gone) { console.warn(`Warning: no decision ${o.id} to supersede`); continue; }
      goneRecords.push({id: o.id, title: gone.meta.title || '', words: parseList(gone.meta.words)});
      writeFileAtomic(o.path, serializeFrontMatter({...gone.meta, status: 'superseded', superseded_by: id, updated: now.stamp}, gone.body, DECISION_KEY_ORDER));
    }
    writeFileAtomic(file, serializeFrontMatter(meta, body, DECISION_KEY_ORDER));
    const shown = beforeDeciding(cfg, {title: meta.title, cites: parseList(meta.words), id}, loadWords(root, cfg).allEntries, existingLive);
    for (const l of shown) console.log(l);
    noteShownLater(root, cfg, shown.map(l => /^- .* \[([a-z0-9-]+)\]$/.exec(l)?.[1]).filter(Boolean));
    const rels = [...(old.length ? [`supersedes ${old.join(', ')}`] : []), ...(besideIds.length ? [`beside ${besideIds.join(', ')}`] : [])], savedBeside = parseList(meta.beside);
    if (meta.title.length > 140) console.warn('Warning: say the decision in under 140 characters. The quotes carry the rest.');
    if (sameTopicBefore.length) {
      const settled = sameTopicBefore.every(d => savedBeside.includes(d.id) || d.beside.includes(id) || savedBeside.includes('true') || d.beside.includes('true'));
      const shared = [...new Set(sameTopicBefore.flatMap(d => d.topics.filter(t => topicSet.has(t.toLowerCase()))))].join(', ');
      console.log(settled ? `SAME TOPIC (live beside ${id} on ${shared}):` : `SAME TOPIC (still live on ${shared}; settle with: recollector decide --name ${id} --supersedes <id> or --beside <id>):`);
      for (const d of sameTopicBefore) console.log(`- ${d.title} [${d.id}${decisionDate(d) ? `, ${decisionDate(d)}` : ''}]`);
    }
    if (meta.spec && !meta.test) console.log(`OWED: a rule of ${meta.spec} that no test checks yet. Make it true, write the test that checks it, then: recollector decide --name ${id} --test <the test that checks it>`);
    console.log(`decided ${id}${rels.length ? ` (${rels.join('; ')})` : ''} (${now.stamp})`);

    const into = optionText(flags.into);
    if (into === 'charter' || meta.spec) return;
    const oldCites = goneRecords.flatMap(x => x.words), oldTitles = goneRecords.map(x => x.title);
    const procs = loadProcedures(root, cfg).items.filter(p => !p.spec);
    let [proc, at] = (into || '').split(':');
    if (!proc && goneRecords.length) proc = procs.find(p => oldTitles.some(t => t && (p.body.includes(t.replace(/\.$/, '')) || p.body.split('\n').some(l => oldCites.some(c => l.includes(c)) && stepSays(l, t)))))?.id || '';
    if (!proc) {
      const [best] = procedureMatches(procs, {text: meta.title});
      if (best) console.log(`HOW A JOB IS DONE? If this rule changes how a job is done, it is a step of that job's procedure: recollector decide --name ${id} --into ${best.p.id}`);
      return;
    }
    const res = putStep(root, cfg, proc, meta.title, allCites, {at: Number(at) || 0, replacing: oldCites, replacingTitles: oldTitles});
    console.log(`step ${res.step} of procedure ${res.id} holds it${res.replaced.length ? ` (its words replace ${res.replaced.join(', ')})` : ''}`);
    if (meta.pin !== 'true' && !meta.test) {
      const archived = archiveDecisions(root, cfg, [id], `carried whole by procedure ${res.id} step ${res.step}`);
      if (archived.length) console.log(`archived decision ${id} (carried whole by procedure ${res.id} step ${res.step})`);
    }
  });
}

export function archiveCarriedInProcedure(root, cfg, procId) {
  const proc = findRecord(root, cfg, 'procedures', procId, loadProcedures);
  if (!proc || proc.meta?.spec) return [];
  const rulings = rulingsLogs(cfg);
  const live = loadDecisions(root, cfg).items.filter(d => d.status === 'live' && !d.pin && !d.specs?.length && !productContract(d, rulings));
  const hits = carriedWhole(live, [{id: proc.meta.id || procId, body: proc.body}]);
  const archived = [];
  for (const h of hits) {
    const done = archiveDecisions(root, cfg, [h.id], `carried whole by procedure ${h.procs[0]} step ${h.step}`);
    archived.push(...done.map(id => ({id, proc: h.procs[0], step: h.step})));
  }
  return archived;
}


export const laneLogFile = (root, cfg) => join(root, cfg.recordsDir, 'lanes', 'landed.tsv');
export function appendRow(file, cells, cites = []) {
  const clean = s => String(s || '').replace(/[\t\r\n]+/g, ' ').trim();
  appendRowAtomic(file, `${cells.map(clean).join('\t')}${cites.length ? `\t${clean(cites.join(', '))}` : ''}`);
}
export const appendLanded = (root, cfg, lane, stamp, title, outcome, proof = '', cites = []) => appendRow(laneLogFile(root, cfg), [stamp, lane, title, outcome, proof], cites);

export function fetchProofs(root, proofs) {
  if (recordsLockHeld(root) || !hasGitRemote(root, 'origin')) return;
  for (const p of proofs) { const b = /^commit:[^@]*@(.+)$/.exec(p)?.[1]; if (b) gitTry(root, ['fetch', '-q', 'origin', `+refs/heads/${b}:refs/remotes/origin/${b}`], 90000); }
}

export function checkProofs(root, cfg, proofs) {
  if (!proofs.length) fail('--proof needs commit:<sha>@<branch>, run:<log file> or mail:<commit>');
  const out = [];
  for (const p of proofs) {
    const [kind, ...rp] = p.split(':'), rest = rp.join(':');
    if (kind === 'commit') {
      const [sha, branch] = rest.split('@');
      if (!sha || !branch) fail(`proof ${p}: write commit:<sha>@<branch>`);
      const full = gitTry(root, ['rev-parse', '--verify', '-q', `${sha}^{commit}`], 15000);
      if (!full.ok) fail(`proof ${p}: no commit ${sha} in this clone`);
      const targetRef = resolveBranchRef(root, branch, 'origin');
      if (!targetRef) fail(`proof ${p}: no branch ${branch} on origin or locally`);
      if (!gitTry(root, ['merge-base', '--is-ancestor', full.stdout.trim(), targetRef], 15000).ok) fail(`proof ${p}: ${sha.slice(0, 12)} is not on ${branch}: it is not done until it is there`);
      out.push(`commit:${full.stdout.trim().slice(0, 12)}@${branch}`);
    } else if (kind === 'run') {
      const path = resolve(rest);
      if (!rest || !existsSync(path)) fail(`proof ${p}: no log at ${rest}`);
      const text = readFileSync(path, 'utf8'), bad = /^not ok\b|^# fail [1-9]|\bFAULT\b|\bFAILED\b|\*\* (?:BUILD|TEST) FAILED|exit(?:ed)?(?: code)?[ :=]+[1-9]/m.exec(text);
      if (bad) fail(`proof ${p}: the log says "${clip(bad[0], 60)}"`);
      if (!/^# fail 0\b|\bPASS\b|\*\* (?:BUILD|TEST) SUCCEEDED|exit(?:ed)?(?: code)?[ :=]+0\b|\bpassed\b/m.test(text)) fail(`proof ${p}: the log shows no pass (# fail 0, PASS, SUCCEEDED or exit 0)`);
      out.push(`run:${rest}`);
    } else if (kind === 'mail') {
      if (!gitTry(root, ['cat-file', '-e', `${rest}^{commit}`], 15000).ok) fail(`proof ${p}: no mail commit ${rest} in this clone`);
      out.push(`mail:${rest.slice(0, 12)}`);
    } else fail(`proof ${p}: a proof is commit:<sha>@<branch>, run:<log file> or mail:<commit>`);
  }
  return out.join(', ');
}

function applyTags(prevTags, tagsOpt, untagOpt) {
  let next = [...prevTags];
  if (tagsOpt !== undefined) {
    const raw = Array.isArray(tagsOpt) ? tagsOpt.join(',') : String(tagsOpt === true ? '' : tagsOpt).trim();
    if (!raw || /^(?:none|clear|-)$/i.test(raw)) next = [];
    else for (const t of parseList(raw)) {
      if (t.startsWith('-') && t.length > 1) next = next.filter(x => x.toLowerCase() !== t.slice(1).toLowerCase());
      else if (!next.some(x => x.toLowerCase() === t.toLowerCase())) next.push(t);
    }
  }
  if (untagOpt !== undefined) {
    const rem = new Set((Array.isArray(untagOpt) ? untagOpt : parseList(untagOpt)).map(t => t.toLowerCase()));
    next = next.filter(x => !rem.has(x.toLowerCase()));
  }
  return next;
}

export function withLog(body, line) {
  const at = body.search(/^## Log\b/m), next = at < 0 ? -1 : body.slice(at + 6).search(/^## /m);
  if (at < 0) return `${body ? `${body}\n\n` : ''}## Log\n\n${line}`;
  return next < 0 ? `${body}\n${line}` : `${body.slice(0, at + 6 + next).trimEnd()}\n${line}\n\n${body.slice(at + 6 + next)}`;
}

export function writeItem(root, cfg, op, opts = {}) {
  if (opts.proof !== undefined && opts.proof !== true) fetchProofs(root, Array.isArray(opts.proof) ? opts.proof : parseList(opts.proof));
  return withRecordsLock(root, () => {
    const c = cfg || loadConfig(root), now = nowInZone(c);
    if (op === 'open' || op === 'add' || op === 'new' || op === 'idea-open') {
      const title = String(opts.title || '').trim();
      if (!title) fail('--title is required');
      const area = String(opts.area || '').trim() || c.areas[0] || 'general', status = op === 'idea-open' ? 'idea' : (normalizeStatus(opts.status, c) || 'open');
      const holder = String(opts.holder || '').trim(), dir = join(root, c.recordsDir, 'work'), slug = recordSlug(dir, String(opts.name || '').trim(), title), filePath = join(dir, `${slug}.md`);
      if (existsSync(filePath) || findRecord(root, c, 'work', slug, loadWork)?.meta.id === slug) fail(`work item already exists: ${slug} (use recollector item update ${slug} ...)`);
      const view = opts.view ? String(opts.view).trim() : defaultWorkViewId(c), tagList = Array.isArray(opts.tags) ? opts.tags : parseList(opts.tags);
      const wordCites = Array.isArray(opts.words) ? opts.words : parseList(opts.words);
      citedWords(root, c, wordCites);
      assertCites(root, c, [title, opts.next, opts.note, opts.done_when, opts.body, opts.ask, opts.options].filter(Boolean).join('\n'));
      const meta = {
        id: slug, title, area, status, priority: workPriority(opts.priority, tagList.includes('promise') ? 'P0' : ''), holder,
        where: String(opts.where || '').trim(), next: nextWithoutTime(opts.next || ''),
        due: opts.due !== undefined ? (opts.due === true ? fail('--due requires a value') : parseDue(opts.due, now, c)) : '',
        minutes: opts.minutes !== undefined ? (opts.minutes === true ? fail('--minutes requires a value') : parseMinutes(opts.minutes)) : '',
        done_when: String(opts.done_when || '').trim(), updated: now.stamp, tags: formatList(tagList), view,
        section: String(opts.section || c.views.find(v => v.id === view && v.type === 'work')?.sections?.[0] || area).trim(),
        ...(opts.lane && opts.lane !== true ? {lane: laneConfig(c, String(opts.lane).trim()).id} : {}),
        ...(opts.order !== undefined && opts.order !== true ? {order: String(Number(opts.order))} : {}),
        ...(wordCites.length ? {words: formatList(wordCites)} : {}),
        ...(opts.branch !== undefined ? {branches: formatList(Array.isArray(opts.branch) ? opts.branch : parseList(opts.branch))} : {}),
        ...(opts.evidence !== undefined && opts.evidence !== false && opts.evidence !== 'false' ? {evidence: 'true'} : {}),
        ...(opts.proof !== undefined && opts.proof !== true ? {proof: formatList(Array.isArray(opts.proof) ? opts.proof : parseList(opts.proof))} : {}),
      };
      applyAskFields(meta, opts, now, c);
      const note = opts.note ? String(opts.note).trim() : `Opened (${status}, holder: ${holder || 'none'})`;
      writeFileAtomic(filePath, serializeFrontMatter(meta, [...(opts.body ? [opts.body, ''] : []), '## Log', '', `- ${now.stamp}: ${note}`].join('\n'), WORK_KEY_ORDER));
      return {op: 'open', id: slug, path: filePath, meta, status, holder, stamp: now.stamp, wordCites};
    }
    if (op === 'merge') {
      const from = findRecord(root, c, 'work', opts.id || '', loadWork), into = findRecord(root, c, 'work', opts.into || '', loadWork);
      if (!from || !into) fail('usage: recollector item merge <id> --into <id>');
      const fid = from.meta.id || basename(from.absPath, '.md'), tid = into.meta.id || basename(into.absPath, '.md');
      if (fid === tid) fail('an item cannot merge into itself');
      const fromLog = (from.body.split(/^## Log\b.*$/m)[1] || '').trim().split('\n').filter(l => l.startsWith('- ')).slice(-3);
      const moved = [`- ${now.stamp}: merged in ${fid}: ${clip(from.meta.title || '', 160)}${from.meta.next ? `. Its next: ${clip(from.meta.next, 300)}` : ''}`, ...fromLog.map(l => `  ${l}`)];
      const body = withLog(into.body.trim(), moved.join('\n'));
      const words = formatList([...parseList(into.meta.words), ...parseList(from.meta.words)]);
      writeFileAtomic(into.absPath, serializeFrontMatter({...into.meta, ...(words ? {words} : {}), updated: now.stamp}, body, WORK_KEY_ORDER));
      opts.onClose?.(root, c, [readFileSync(from.absPath, 'utf8')]);
      unlinkSync(from.absPath);
      return {op: 'merge', fromId: fid, intoId: tid, stamp: now.stamp};
    }
    const id = opts.id || '';
    if (!id) fail(`usage: recollector item ${op} <id> [options]`);
    const entry = findRecord(root, c, 'work', id, loadWork);
    if (!entry) fail(`work item not found: ${id}`);
    assertCites(root, c, [opts.title, opts.next, opts.note, opts.outcome, opts.done_when, opts.body, opts.ask, opts.options].filter(Boolean).join('\n'));
    if (op !== 'done' && op !== 'close' && opts.status !== undefined && /^done(?![a-z])/i.test(String(opts.status).trim())) fail(`item ${op} refuses a status starting with "done": use recollector item done ${id} --outcome "<what it did>"`);
    const prevStatus = entry.meta.status || 'running', prevHolder = entry.meta.holder || '', rawNewStatus = op === 'done' || op === 'close' ? 'done' : op === 'decline' || op === 'declined' ? 'declined' : op === 'idea' ? 'idea' : opts.status !== undefined ? (normalizeStatus(opts.status, c) || 'open') : prevStatus;
    const addedWords = opts.words !== undefined ? (Array.isArray(opts.words) ? opts.words : parseList(opts.words)) : [];
    const addedMap = opts.words !== undefined ? citedWords(root, c, addedWords) : null;
    const {parkRejected, newStatus, agentNote} = resolveParkStatus(root, c, rawNewStatus, prevStatus, opts, addedWords, addedMap);
    const newHolder = opts.holder !== undefined ? String(opts.holder).trim() : prevHolder, changes = [];
    const had = {...entry.meta};
    if (newStatus !== prevStatus) { entry.meta.status = newStatus; changes.push(`status ${prevStatus} -> ${newStatus}`); if (newStatus === 'parked') delete entry.meta.agent_note; }
    if (parkRejected && agentNote) { entry.meta.agent_note = agentNote; changes.push(`agent_note -> ${agentNote}`); }
    if (newHolder !== prevHolder) { entry.meta.holder = newHolder; changes.push(`holder -> ${newHolder}`); }
    for (const [k, label, fn] of [['area', 'area', v => String(v).trim()], ['priority', 'priority', v => workPriority(v, '')], ['title', 'title updated'], ['where', 'where updated'], ['done_when', 'done_when updated'], ['next', 'next', nextWithoutTime], ['view', 'view', v => String(v).trim()], ['section', 'section', v => String(v).trim()]]) {
      if (opts[k] === undefined || (parkRejected && k === 'next')) continue;
      entry.meta[k] = fn ? fn(opts[k]) : String(opts[k]).trim();
      changes.push(fn ? `${label} -> ${entry.meta[k]}` : label);
    }
    applyAskFields(entry.meta, opts, now, c, changes);
    for (const [k, parseFn] of [['due', v => parseDue(v, now, c)], ['minutes', parseMinutes]]) {
      if (opts[k] === undefined) continue;
      if (opts[k] === true) fail(`--${k} requires a value`);
      const v = parseFn(opts[k]);
      if (v) { entry.meta[k] = v; changes.push(`${k} -> ${v}`); } else { delete entry.meta[k]; changes.push(`${k} cleared`); }
    }
    if (opts.words !== undefined) { entry.meta.words = formatList([...parseList(entry.meta.words), ...addedWords]); changes.push(`words -> ${entry.meta.words}`); }
    const prevTags = parseList(entry.meta.tags), nextTags = applyTags(prevTags, opts.tags, opts.untag);
    const removedTags = prevTags.filter(t => !nextTags.some(x => x.toLowerCase() === t.toLowerCase()));
    if (formatList(nextTags) !== formatList(prevTags)) { const f = formatList(nextTags); if (f) entry.meta.tags = f; else delete entry.meta.tags; changes.push(`tags -> ${f || 'none'}`); }
    if (opts.branch !== undefined) { entry.meta.branches = formatList([...parseList(entry.meta.branches), ...parseList(opts.branch)]); changes.push(`branches -> ${entry.meta.branches}`); }
    if (opts.order !== undefined && opts.order !== true) { entry.meta.order = String(Number(opts.order)); changes.push(`order -> ${entry.meta.order}`); }
    if (opts.lane !== undefined) { const lid = opts.lane === true || /^(?:none|-)$/i.test(String(opts.lane)) ? '' : laneConfig(c, String(opts.lane).trim()).id; if (lid) entry.meta.lane = lid; else delete entry.meta.lane; changes.push(`lane -> ${lid || 'none'}`); }
    if (opts.evidence !== undefined) { if (opts.evidence === false || opts.evidence === 'false') { delete entry.meta.evidence; changes.push('evidence cleared'); } else { entry.meta.evidence = 'true'; changes.push('evidence -> true'); } }
    const rawProofs = opts.proof !== undefined ? (opts.proof === true ? [] : (Array.isArray(opts.proof) ? opts.proof : parseList(opts.proof))) : [];
    const proof = opts.proof !== undefined && CLOSED_STATUSES.has(newStatus) ? checkProofs(root, c, rawProofs) : '';
    if (opts.proof !== undefined && !CLOSED_STATUSES.has(newStatus)) { const p = formatList([...parseList(entry.meta.proof), ...rawProofs]); if (p) { entry.meta.proof = p; changes.push(`proof -> ${p}`); } }
    for (const k of ['title', 'next', 'where', 'done_when', 'question']) if (had[k] && entry.meta[k] !== had[k] && !entry.body.includes(had[k])) changes.push(`${k} was: ${had[k]}`);
    const outcome = opts.outcome ? String(opts.outcome).trim() : '', note = opts.note ? String(opts.note).trim() : '';
    if (newStatus === 'done' && !outcome && !note) fail(`item done ${id} needs --outcome "<what it did>": the LANDED log keeps it`);
    if (!(changes.length && !outcome && !note && changes.every(ch => /^(priority|tags|section|view|lane|order) /.test(ch)))) { noteClock(now, c, entry.meta.updated, id); entry.meta.updated = now.stamp; }
    delete entry.meta.status_inferred; const updateCites = [...addedWords, ...extractCitedWordIds(note), ...extractCitedWordIds(outcome)];
    if (CLOSED_STATUSES.has(newStatus)) {
      const retDir = join(root, c.recordsDir, 'returns'), itemFile = readFileSync(entry.absPath, 'utf8'), rets = existsSync(retDir) ? readdirSync(retDir).filter(f => f.endsWith('.md')).map(f => f.slice(0, -3)).filter(r => itemFile.includes(r)) : [], closedText = `${outcome || note}${rets.length ? ` (returns: ${rets.join(', ')})` : ''}`;
      if (newStatus === 'done') appendLanded(root, c, entry.meta.lane || '', now.stamp, entry.meta.title, closedText, proof, [...new Set([...parseList(entry.meta.words), ...updateCites])]); else appendRow(join(root, c.recordsDir, 'archive', 'closed.tsv'), [now.stamp, id, entry.meta.title, newStatus, closedText], [...new Set([...parseList(entry.meta.words), ...updateCites])]);
      opts.onClose?.(root, c, [itemFile]);
      unlinkSync(entry.absPath);
      return {op, id, prevStatus, newStatus, prevTags, removedTags, changes, outcome, note, proof, updateCites, cites: parseList(entry.meta.words), stamp: now.stamp, closed: true};
    }
    const logLine = `- ${now.stamp}: ${[...(changes.length ? [changes.join('; ')] : []), ...(outcome ? [`outcome: ${outcome}`] : []), ...(note ? [note] : [])].join(' — ') || 'updated'}`;
    const rawBody = opts.body !== undefined ? String(opts.body).trim() : entry.body.trim();
    writeFileAtomic(entry.absPath, serializeFrontMatter(entry.meta, withLog(rawBody, logLine), WORK_KEY_ORDER));
    return {op, id, prevStatus, newStatus, newHolder, prevTags, removedTags, changes, outcome, note, proof, updateCites, cites: parseList(entry.meta.words), stamp: now.stamp, closed: false, parkRejected, agentNote};
  });
}

export function cmdItem(root, cfg, flags, pos, hooks = null) {
  rejectInventedTimeFlags(flags);
  const sub = pos[0] || (flags.title ? 'open' : '');
  if (!sub) fail('usage: recollector item <open|idea|move|update|done|close|decline|merge> ...');
  const isNewIdea = sub === 'idea' && (Boolean(flags.title) || !findRecord(root, cfg, 'work', pos[1] || '', loadWork));
  if (sub === 'open' || sub === 'add' || sub === 'new' || isNewIdea) {
    const title = optionText(flags.title) || pos.slice(1).join(' ').trim();
    const res = writeItem(root, cfg, isNewIdea ? 'idea-open' : 'open', {...flags, title, area: optionText(flags.area), holder: optionText(flags.holder), name: optionText(flags.name), done_when: flags['done-when'] || flags.done_when, body: flags.body ? optionBody(flags.body) : ''});
    console.log(`opened work item ${res.id} (${res.status}, holder: ${res.holder || 'none'}, ${res.stamp})`);
    if (/session_/.test(res.holder || '')) console.log(`SEND ${res.holder} its brief this turn: an item is not a message`);
    const twin = (loadWork(root, cfg).items || []).find(w => w.id !== res.id && String(w.title || '').trim().toLowerCase() === title.toLowerCase());
    if (twin) console.log(`SAME TITLE OPEN: ${twin.id}. Keep one: recollector item merge ${res.id} --into ${twin.id}`);
    hooks?.onOpen?.(root, cfg, `${title}\n${optionText(flags.next)}\n${optionText(flags.note)}`, res.wordCites);
    return res.id;
  }
  if (sub === 'merge') { const res = writeItem(root, cfg, 'merge', {id: pos[1] || '', into: optionText(flags.into), onClose: hooks?.onClose}); console.log(`merged work item ${res.fromId} into ${res.intoId} (${res.stamp})`); return; }
  const isAction = ['move', 'update', 'done', 'close', 'decline', 'declined', 'idea'].includes(sub);
  const res = writeItem(root, cfg, isAction ? sub : 'update', {
    ...flags, id: isAction ? pos[1] : sub, area: flags.area !== undefined ? optionText(flags.area) : undefined, done_when: flags['done-when'] ?? flags.done_when,
    untag: flags.untag !== undefined ? optionText(flags.untag) : undefined, proof: flags.proof !== undefined ? optionText(flags.proof) : undefined,
    body: flags.body !== undefined ? optionBody(flags.body) : undefined, onClose: hooks?.onClose,
  });
  if (res.closed) {
    console.log(`closed work item ${res.id} (${res.newStatus}${res.outcome ? `: ${res.outcome}` : ''}): removed, Git keeps it`);
    if (res.newStatus === 'declined' && res.prevTags.length) hooks?.onReleaseChange?.(root, cfg, res.id, 'declining', res.prevTags, res.updateCites);
    return;
  }
  console.log(`updated work item ${res.id}: ${[...res.changes, ...(res.outcome ? [`outcome: ${res.outcome}`] : []), ...(res.note ? [clip(res.note, 80)] : [])].join('; ') || `${res.newStatus}, holder: ${res.newHolder || 'none'}`} (${res.stamp})`);
  if ((res.newStatus === 'parked' || res.parkRejected) && (res.newStatus !== res.prevStatus || flags.status !== undefined) && res.prevTags.length) hooks?.onReleaseChange?.(root, cfg, res.id, 'parking', res.prevTags, res.updateCites);
  else if (res.removedTags.length) hooks?.onReleaseChange?.(root, cfg, res.id, 'untagging', res.removedTags, res.updateCites);
  if (res.parkRejected) {
    if (res.agentNote) console.log(`NOTE (the agent's, not the person's): ${res.agentNote}`);
    console.log(`Status kept as ${res.prevStatus}: moving ${res.id} to parked needs --words <cite> whose quote holds the wait (after, once, later, defer).`);
  } else if (res.newStatus !== res.prevStatus && ['parked', 'idea'].includes(res.newStatus) && !res.cites.length && !extractCitedWordIds(res.note).size) console.log(`No word of the person's is cited for moving ${res.id} to ${res.newStatus}. Only their words defer work: recollector item update ${res.id} --words <cite>`);
}

export function proofsOnBranch(root, cfg, items) {
  const hits = new Map();
  if (!items.length || !existsSync(join(root, '.git'))) return hits;
  const refSet = new Set(gitOut(root, ['for-each-ref', '--format=%(refname)', 'refs/heads', 'refs/remotes']).split('\n').filter(Boolean));
  const refCache = new Map(), logCache = new Map(), cfgMains = Array.isArray(cfg.raw?.mainBranches) && cfg.raw.mainBranches.length ? cfg.raw.mainBranches : ['main', 'master'];
  const resolveRef = br => {
    if (refCache.has(br)) return refCache.get(br);
    const clean = cleanBranchRef(br);
    const ref = [`refs/remotes/origin/${clean}`, `refs/heads/${clean}`].find(r => refSet.has(r)) || '';
    return (refCache.set(br, ref), ref);
  };
  const nowZ = nowInZone(cfg), minPkt = items.reduce((m, w) => (CLOSED_STATUSES.has(w.status) || w.status === 'parked' || w.status === 'idea' || !(/^(?:[A-Za-z]+\s+)?[Pp]acket\s+/.test(w.title || '') || (w.tags || []).some(t => t.toLowerCase() === 'packet')) ? m : Math.min(m, stampMs(w.updated, cfg, nowZ) || Infinity)), Infinity);
  const logSince = Number.isFinite(minPkt) && minPkt > 0 ? [`--since=${Math.floor(Math.max(0, minPkt - 3600000) / 1000)}`] : [];
  const branchLog = br => {
    if (logCache.has(br)) return logCache.get(br);
    const ref = resolveRef(br), out = ref ? gitOut(root, ['log', '-n', '2500', ...logSince, '--format=%h\x1f%ct\x1f%s\x1f%b\x1e', ref]) : '';
    return (logCache.set(br, out ? out.split('\x1e').filter(Boolean).map(c => { const [sha, ct = '0', subj = '', body = ''] = c.split('\x1f'); return {sha: sha.trim(), ms: Number(ct) * 1000, subj, body}; }) : []), logCache.get(br));
  };
  for (const w of items) {
    if (CLOSED_STATUSES.has(w.status) || w.status === 'parked' || w.status === 'idea') continue;
    for (const p of [...(w.proof || parseList(w.meta?.proof)), ...[...(w.next || '').matchAll(/\bcommit:([0-9a-f]{7,40})@([^\s,)]+)/gi)].map(m => m[0])]) {
      const m = /^commit:([0-9a-f]{7,40})@([^\s,)]+)$/i.exec(p.trim()), ref = m ? resolveRef(m[2]) : '';
      if (ref && gitTry(root, ['merge-base', '--is-ancestor', `${m[1]}^{commit}`, ref]).ok) { hits.set(w.id, {sha: m[1].slice(0, 12), branch: m[2]}); break; }
    }
    if (hits.has(w.id)) continue;
    const pkt = /^(?:[A-Za-z]+\s+)?[Pp]acket\s+([A-Z0-9][A-Z0-9_-]{2,})\b/.exec(w.title || '')?.[1] || ((w.tags || []).some(t => t.toLowerCase() === 'packet') ? (w.tags || []).find(t => t.toLowerCase() !== 'packet' && t.length >= 3) : '');
    if (!pkt) continue;
    const tok = `(?:^|[^A-Za-z0-9_-]|(?<=[0-9a-f]{6,12})-)${escRegex(pkt)}(?=$|[^A-Za-z0-9_-]|-(?:return|patch|port|zip)\\b)`;
    const reSubj = new RegExp(tok, 'i'), reRet = new RegExp(`^Return:[^\\n]*${tok}`, 'im');
    const rePort = new RegExp(`\\b(?:port(?:ed|s|ing)?|merge(?:d)?|from\\s+(?:worker|packet)|land(?:ed|s|ing)?)\\b[^\\n]*${tok}|${tok}[^\\n]*\\b(?:port(?:ed|s|ing)?|land(?:ed|s|ing)?)\\b`, 'im');
    for (const br of new Set([...(w.meta?.home ? [w.meta.home] : []), ...cfgMains.filter(b => (w.title || '').includes(b)), ...cfgMains])) {
      const seen = stampMs(w.updated, cfg, nowZ), hit = branchLog(br).find(c => c.ms > seen && (reRet.test(c.body) || reSubj.test(c.subj) || rePort.test(c.body)));
      if (hit) { hits.set(w.id, {sha: hit.sha, branch: br}); break; }
    }
  }
  return hits;
}


const sleepSync = ms => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

function mergeWatchesJson(root, rel) {
  const ours = gitTry(root, ['show', `:2:${rel}`]), theirs = gitTry(root, ['show', `:3:${rel}`]);
  if (!ours.ok || !theirs.ok) return false;
  try {
    const a = JSON.parse(ours.stdout)?.watches || [], b = JSON.parse(theirs.stdout)?.watches || [];
    const byName = new Map();
    for (const w of a) if (w?.name) byName.set(w.name, w);
    for (const w of b) {
      if (!w?.name) continue;
      const prev = byName.get(w.name);
      if (!prev || (w.addedMs || 0) >= (prev.addedMs || 0)) byName.set(w.name, w);
    }
    writeFileAtomic(join(root, rel), JSON.stringify({watches: [...byName.values()]}, null, 2) + '\n');
    return gitTry(root, ['add', '--', rel]).ok;
  } catch { return false; }
}

export function putBackDropped(root, ours, theirs) {
  const merge = gitTry(root, ['merge-tree', '--write-tree', '--name-only', '--no-messages', ours, theirs], 30000), [tree, ...conflicts] = merge.stdout.trim().split('\n');
  if (!/^[0-9a-f]{40,64}$/.test(tree || '')) return {back: [], left: []};
  const at = (ref, f) => gitTry(root, ['rev-parse', '-q', '--verify', `${ref}:${f}`]).stdout.trim(), back = [], left = [];
  for (const f of gitOut(root, ['diff', '--no-renames', '--name-only', '-z', 'HEAD', tree], 30000).split('\0').filter(Boolean)) {
    if (conflicts.includes(f) || at('HEAD', f) !== at(ours, f)) continue;
    if (!gitTry(root, ['diff', '--quiet', 'HEAD', '--', f]).ok) { left.push(f); continue; }
    if (gitTry(root, at(tree, f) ? ['checkout', '-q', tree, '--', f] : ['rm', '-q', '--ignore-unmatch', '--', f]).ok) back.push(f); else left.push(f);
  }
  if (back.length) gitTry(root, ['commit', '-q', '-m', `Records: ${back.length} file${back.length === 1 ? '' : 's'} a merge had dropped, put back`, '--', ...back]);
  return {back, left};
}

function keepChanged(root, cfg, files) {
  const kept = [], ids = new Map(), stages = new Map();
  for (const l of gitOut(root, ['ls-files', '-u', '-z', '--', ...files.filter(f => f.startsWith(`${cfg.recordsDir}/`))]).split('\0').filter(Boolean)) {
    const [, sha, stage, f] = /^\d+ (\S+) (\d)\t([\s\S]+)$/.exec(l);
    stages.set(f, {...stages.get(f), [stage]: sha});
  }
  const text = sha => gitTry(root, ['cat-file', 'blob', sha]).stdout, idOf = t => parseFrontMatter(t).meta.id || '';
  for (const [f, s] of stages) {
    if (s[2] && s[3]) continue;
    if (!s[2] && !s[3]) { gitTry(root, ['rm', '-q', '--cached', '--ignore-unmatch', '--', f]); rmSync(join(root, f), {force: true}); }
    else if (gitTry(root, ['checkout', '-q', s[2] ? '--ours' : '--theirs', '--', f]).ok && gitTry(root, ['add', '--', f]).ok) kept.push(f);
    const id = /\.md$/.test(f) ? idOf(text(s[2] || s[3] || s[1])) : '';
    if (id) ids.set(id, {...ids.get(id), ...(s[1] ? {base: s[1]} : {}), ...(s[2] ? {ours: f, oursText: text(s[2])} : {}), ...(s[3] ? {theirs: f, theirsText: text(s[3])} : {})});
  }
  for (const {base, ours, oursText, theirs, theirsText} of ids.values()) {
    const one = ours && theirs && ours !== theirs ? mergeItem(base ? text(base) : '', oursText, theirsText) : null;
    if (one === null) continue;
    writeFileAtomic(join(root, theirs), one);
    gitTry(root, ['rm', '-q', '-f', '--ignore-unmatch', '--', ours]); gitTry(root, ['add', '--', theirs]);
    kept.splice(kept.indexOf(ours), 1);
  }
  return kept;
}

export function pushRecords(root, cfg, opts = {}) {
  return withLock(root, gitStateFile(root, 'recollector-sync.lock'), () => syncRecords(root, cfg, opts), 180000);
}

function syncRecords(root, cfg, {message = 'Records: kept as written', tries = 3, pauseMs = 3000, remote = 'origin', renderViews = null} = {}) {
  ensureMergeDriver(root);
  const conflicted = () => gitOut(root, ['diff', '--name-only', '--diff-filter=U']).trim();
  if (conflicted()) return {ok: false, why: `a merge is unfinished in ${conflicted().split('\n').join(', ')}: resolve it, then sync again`};
  const branch = gitOut(root, ['symbolic-ref', '-q', '--short', 'HEAD']).trim();
  if (!branch) return {ok: false, why: 'not on a branch'};
  const paths = [cfg.recordsDir, 'HANDOFF.md', ...cfg.views.map(v => v.path)].filter(p => existsSync(join(root, p)));
  const marked = gitOut(root, ['grep', '--untracked', '-l', '-E', '^(<<<<<<<|>>>>>>>)( |$)', '--', ...paths]).trim();
  if (marked) return {ok: false, why: `conflict markers in ${marked.split('\n').join(', ')}: resolve them, then sync again`};
  let staged = false;
  const keep = () => {
    gitTry(root, ['add', '-A', '--', ...paths, `:(exclude)${cfg.recordsDir}/.recollector-lock`]);
    if (gitTry(root, ['diff', '--cached', '--quiet']).ok) return true;
    return (staged = gitTry(root, ['commit', '-q', '-m', message]).ok);
  };
  if (!withRecordsLock(root, keep)) return {ok: false, why: 'the commit failed'};
  if (!hasGitRemote(root, remote)) return {ok: false, why: `no git remote "${remote}" configured`};
  const viewPaths = new Set(cfg.views.map(v => v.path));
  const watchesRel = posix(join(cfg.recordsDir, 'watches.json')), putBack = [], kept = [];
  for (let i = 1; i <= tries; i++) {
    const ref = `refs/remotes/${remote}/${branch}`, fetched = gitTry(root, ['fetch', '-q', remote, `+${branch}:${ref}`], 30000);
    const stop = fetched.ok && withRecordsLock(root, () => {
      if (i > 1) keep();
      const ours = gitOut(root, ['rev-parse', 'HEAD']).trim(), theirs = gitOut(root, ['rev-parse', ref]).trim();
      const merged = gitTry(root, ['merge', '-q', '--no-edit', theirs], 30000);
      if (!merged.ok) {
        let files = conflicted().split('\n').filter(Boolean);
        if (files.includes(watchesRel) && mergeWatchesJson(root, watchesRel)) files = conflicted().split('\n').filter(Boolean);
        kept.push(...keepChanged(root, cfg, files));
        files = conflicted().split('\n').filter(Boolean);
        const viewConf = files.filter(f => viewPaths.has(f));
        if (viewConf.length && viewConf.length === files.length && renderViews) {
          for (const [rel, content] of Object.entries(renderViews())) writeFileAtomic(join(root, rel), content);
          gitTry(root, ['add', '--', ...viewConf]);
          files = conflicted().split('\n').filter(Boolean);
        }
        if (files.length) return {ok: false, why: `both sides changed the same lines of ${files.join(', ')}. Open it, keep what is right of both and take the marker lines out. Then run: git add ${files.join(' ')} && git commit --no-edit, and sync again`};
        if (!gitTry(root, ['commit', '-q', '--no-edit']).ok) return i < tries ? 'again' : {ok: false, why: `the merge failed: ${(merged.stderr || merged.stdout).trim().split('\n')[0]}`};
      }
      const {back, left} = putBackDropped(root, ours, theirs);
      putBack.push(...back);
      if (left.length) return {ok: false, why: `a merge dropped ${left.join(', ')} and it has changed here since: take it from ${theirs.slice(0, 12)}, commit, then sync again`};
      return null;
    });
    if (stop === 'again') continue;
    if (stop) return stop;
    if (gitTry(root, ['push', '-q', remote, `HEAD:${branch}`], 60000).ok) return {ok: true, committed: staged, branch, putBack, kept};
    if (i < tries) sleepSync(pauseMs * i);
  }
  return {ok: false, why: `the push to ${remote}/${branch} was refused ${tries} times: sync again`};
}

export function cmdPush(root, cfg, flags, opts = {}) {
  const res = pushRecords(root, cfg, {message: typeof flags.m === 'string' ? flags.m : typeof flags.message === 'string' ? flags.message : undefined, ...opts});
  if (!res.ok) { console.error(`sync: ${res.why}`); process.exitCode = 1; return; }
  for (const f of new Set(res.kept)) console.log(/\/work\/[^/]+\.md$/.test(f) ? `kept open: ${f} was closed or renamed on one machine and changed on the other. Close it again if it is done` : `kept: ${f} was deleted on one machine and written on the other`);
  if (res.putBack.length) console.log(`put back ${res.putBack.length} file${res.putBack.length === 1 ? '' : 's'} a merge had dropped: ${res.putBack.slice(0, 5).join(', ')}${res.putBack.length > 5 ? ', ...' : ''}`);
  console.log(`pushed the records to ${res.branch}${res.committed ? '' : ' (nothing new to commit)'}`);
}
