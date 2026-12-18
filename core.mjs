import {execFileSync, spawnSync} from 'node:child_process';
import {createHash, randomUUID} from 'node:crypto';
import {appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, rmdirSync, statSync, unlinkSync, writeFileSync} from 'node:fs';
import {basename, dirname, join, relative, resolve} from 'node:path';
import {assertCites, checkDraftCites, ownWordsOn, unquotedFigures} from './cite.mjs';
import {jobBoardLines} from './jobs-view.mjs';
import {parkWork} from './park-topics.mjs';
import {applyAskFields, choiceBoardLines, cmdDecideChoice, formatNoDecided, markLeftOpenShown, matchNoDecisions, parsePipeList, resolveParkStatus, unrecordedAskReminders} from './choice.mjs';

const KEY_ONLY_RE = /\b(?:re_[A-Za-z0-9]{6,}_[A-Za-z0-9]{16,}|sk-(?:ant-|proj-)?[A-Za-z0-9_-]{20,}|gh[pousr]_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{40,}|AKIA[0-9A-Z]{16}|xox[abprs]-[A-Za-z0-9-]{10,}|AIza[A-Za-z0-9_-]{35}|glpat-[A-Za-z0-9_-]{20,})\b/g;
const SECRET_SHAPE_RE = new RegExp(`${KEY_ONLY_RE.source}|-----BEGIN (?:[A-Z0-9 ]+ )?PRIVATE KEY-----`, 'g');
export const redactKeys = text => String(text).replace(KEY_ONLY_RE, '[key removed]');

export const DEFAULT_STATUSES = ['running', 'waiting on the owner', 'blocked', 'queued', 'idea', 'done', 'declined', 'parked'];
export const CLOSED_STATUSES = new Set(['done', 'declined', 'superseded']);
export const CLOCK_GRACE_MS = 5 * 60 * 1000;
export const WORK_KEY_ORDER = ['id', 'title', 'area', 'status', 'priority', 'holder', 'lane', 'where', 'next', 'agent_note', 'question', 'options', 'asked', 'answered', 'due', 'minutes', 'done_when', 'updated', 'status_inferred', 'words', 'tags', 'view', 'section', 'order', 'branches', 'evidence', 'proof'];
export const DECISION_KEY_ORDER = ['id', 'title', 'area', 'status', 'pin', 'once', 'home', 'spec', 'test', 'topics', 'words', 'supersedes', 'superseded_by', 'beside', 'updated'];
export const PROCEDURE_KEY_ORDER = ['id', 'title', 'owner', 'when', 'on', 'tool', 'updated', 'words', 'replaced', 'tags', 'section', 'order'];
export const TRIAGE_STALE_HOURS = {P0: 2, P1: 8, P2: 72};
export const PROCEDURE_STEPS_MAX = 12;
export const FUNDAMENTALS_MAX = 12;
export const FUNDAMENTAL_WORDS = 20;
const SPEC_MAX_BYTES = 4096;
export const BOARD_BUDGET_BYTES = 4096;
const LANE_STALE_HOURS = {flight: 6, waiting: 24};
export const TIME_FLAGS = new Set(['time', 'date', 'updated', 'timestamp', 'at']);

export const posix = p => String(p).replace(/\\/g, '/');
export const escRegex = s => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
export const fail = msg => { throw new Error(msg); };
export const clip = (str, max = 120) => { const c = String(str || '').replace(/\s+/g, ' ').trim(); return c.length > max ? c.slice(0, max - 3).replace(/[\ud800-\udbff]$/, '') + '...' : c; };
export const optionText = v => (typeof v === 'string' ? v.trim() : '');
export const optionBody = v => (v === '-' ? readFileSync(0, 'utf8').trim() : optionText(v));
const draftHash = text => createHash('sha256').update(String(text).replace(/\s+/g, ' ').trim()).digest('hex');
export const isRelayPrompt = text => /^(?:@["“]|<cross-session-message\b)/.test(String(text || '').trim());
export const parseList = val => (val ? String(val).split(',').map(s => s.trim()).filter(Boolean) : []);
export const normalizeStatus = (raw, cfg) => { const t = String(raw || '').trim(); return cfg?.statuses.find(s => s.toLowerCase() === t.toLowerCase()) || t; };
const nextWithoutTime = text => String(text).trim().replace(/^(?:\d{1,2} [A-Z][a-z]{2} )?\d{1,2}:\d[\dxX](?: [A-Z]{2,5})?(?: \d{1,2} [A-Z][a-z]{2})?:?\s+/, '');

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

export function writeFileAtomic(path, content) {
  mkdirSync(dirname(path), {recursive: true});
  const tmp = `${path}.${randomUUID()}.tmp`;
  try { writeFileSync(tmp, content, {flag: 'wx'}); renameSync(tmp, path); }
  finally { rmSync(tmp, {force: true}); }
}

export function withRecordsLock(root, fn) {
  const dir = join(root, 'records', '.recollector-lock'), owner = join(dir, `${process.pid}-${randomUUID()}`);
  mkdirSync(dirname(dir), {recursive: true});
  const delay = new Int32Array(new SharedArrayBuffer(4)), deadline = Date.now() + 30000;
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
  try { writeFileSync(owner, '', {flag: 'wx'}); return fn(); }
  finally { rmSync(owner, {force: true}); rmdirSync(dir); }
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
export function rejectInventedTimeFlags(flags) {
  for (const f of TIME_FLAGS) if (flags[f] !== undefined) fail(`Refused: --${f} is not allowed. Times come from the system clock and are never invented.`);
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
  const tz = cfg.timezone || 'UTC', label = cfg.tzLabel || defaultTzLabel(tz, date), p = getClockParts(date, tz), dateStr = `${p.year}-${p.month}-${p.day}`;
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
    plugins: Array.isArray(raw.plugins) ? raw.plugins.map(String) : [], person: raw.person || null,
    raw, configPath: hasConfig ? configPath : null,
  };
}

function listMarkdownFiles(dir) {
  if (!existsSync(dir)) return [];
  return readdirSync(dir, {withFileTypes: true}).flatMap(e => {
    const full = join(dir, e.name);
    return e.isDirectory() ? listMarkdownFiles(full) : (e.isFile() && e.name.endsWith('.md') ? [full] : []);
  }).sort();
}

export function loadFundamentals(root, cfg) {
  const path = join(root, cfg.recordsDir, 'fundamentals.md');
  return existsSync(path) ? readFileSync(path, 'utf8').split('\n').map(l => l.trim()).filter(l => /^(?:[-*]|\d+\.)\s+\S/.test(l)).map(l => l.replace(/^(?:[-*]|\d+\.)\s+/, '')) : [];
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
    const rel = posix(relative(root, file)), expectedId = basename(file, '.md'), rawText = readFileSync(file, 'utf8');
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
    const {meta, body, error} = parseFrontMatter(readFileSync(file, 'utf8'));
    if (error) { parseErrors.push({file: rel, error}); continue; }
    const date = meta.date || base;
    if (!isValidYmd(date)) parseErrors.push({file: rel, error: `invalid words date: ${date}`});
    if (meta.date && meta.date !== base) parseErrors.push({file: rel, error: `date ${meta.date} does not match filename ${base}`});
    const entries = [], lines = body.split('\n');
    let cur = null;
    const flush = () => { if (!cur) return; cur.quote = cur.quoteLines.join('\n').trim(); cur.cite = `${date}#${cur.id}`; entries.push(cur); allEntries.push(cur); byCite.set(cur.cite, cur); cur = null; };
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      if (line.startsWith('## ')) { flush(); cur = {id: line.slice(3).trim(), date, time: '', tags: [], source: '', lane: '', context: '', note: '', supersedes: [], quoteLines: [], quote: '', file: rel, line: i + 1}; continue; }
      if (!cur) { if (line.trim() && !line.startsWith('# ')) parseErrors.push({file: rel, error: `words outside an entry at line ${i + 1}`}); continue; }
      if (cur.quoteLines.length === 0) {
        const kv = /^(time|tags|source|lane|context|note|supersedes):(.*)$/.exec(line);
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
  try { const t = readFileSync(join(root, cfg.recordsDir, 'cite-review.tsv'), 'utf8'); byCite.reviewedAt = /^# reviewed (.+)$/m.exec(t)?.[1] || ''; byCite.review = new Map(t.split('\n').map(l => l.split('\t')).filter(r => /^(?:NOT|PARTLY)$/.test(r[1] || ''))); } catch {}
  return {byDay, byCite, allEntries, parseErrors};
}

export function citedWords(root, cfg, ids) {
  if (!ids.length) return new Map();
  const words = loadWords(root, cfg);
  for (const id of ids) if (!words.byCite.has(id)) { assertCites(root, cfg, id, words); fail(`no recorded words have the cite ${id}: copy it from records/words/<day>.md (grep -n "## w-")`); }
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
  return {items: readRecordDir(root, cfg, 'decisions', base => {
    let mtimeNs = 0n;
    try { mtimeNs = statSync(base.absPath, {bigint: true}).mtimeNs; } catch {}
    const m = base.meta;
    return {...base, title: m.title || '', area: m.area || '', status: m.status || 'live', pin: m.pin === 'true', once: m.once || '',
      topics: parseList(m.topics), words: parseList(m.words), supersedes: parseList(m.supersedes), supersededBy: m.superseded_by || '',
      beside: parseList(m.beside), specs: parseList(m.spec), test: m.test || '', updated: m.updated || '', mtimeNs};
  }).items};
}

export const isHisWords = w => !!w && !isRelayPrompt(w.quote) && /^(?:prompt\b|(?:docs|handover)\/(?:intent|owner-words)[\w./-]*\.md\b)/.test(w.source || '');
export const reviewed = (d, byCite) => (byCite?.review && (!d.updated || d.updated.slice(0, 16) <= byCite.reviewedAt.slice(0, 16)) ? byCite.review.get(d.id) || '' : '');
export const hasPersonCite = (d, byCite = null) => { const c = d.words?.length ? d.words : [...extractCitedWordIds(d.body)]; return c.length > 0 && (!byCite || (reviewed(d, byCite) !== 'NOT' && c.some(x => isHisWords(byCite.get(x))))); };
export const attribution = (d, byCite = null) => (!hasPersonCite(d, byCite) ? "agent's rule" : !byCite ? '' : reviewed(d, byCite) === 'PARTLY' ? 'says more than his words' : d.words.some(x => /^prompt\b/.test(byCite.get(x)?.source || '')) ? '' : 'his quote, copied by an agent');
export const isMissionDecision = d => d.status === 'live' && d.pin && (d.topics.some(t => /^mission$/i.test(t)) || /^MISSION\b/i.test(d.title));
export const decisionDate = d => (d.updated || '').slice(0, 10) || (d.words?.[0] || '').slice(0, 10) || '';
export const decisionUpdatedMs = (d, cfg = null) => (d.updated ? parseTimestamp(d.updated, 0, cfg?.timezone || '')?.epochMs ?? null : null);
export function decisionCitedMs(d, byCite = null, cfg = null) {
  let best = null;
  for (const c of d.words || []) { const w = byCite?.get(c); if (!w || w.source === 'relay') continue; const ts = parseTimestamp(w.time || w.date, 0, cfg?.timezone || ''); if (ts && (best === null || ts.epochMs > best)) best = ts.epochMs; }
  return best;
}
export function citedWordsTime(d, byCite = null, cfg = null) {
  let best = null;
  for (const c of d.words || []) { const w = byCite?.get(c); if (!w || w.source === 'relay') continue; const stamp = w.time || w.date, ms = parseTimestamp(stamp, 0, cfg?.timezone || '')?.epochMs ?? 0; if (!best || ms >= best.ms) best = {ms, stamp}; }
  return best ? best.stamp : '';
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
  return [...rules, ...tagged].join('\n').split('\n').slice(0, 24).join('\n') + `\n(all of it: recollector spec ${p.spec})`;
}
export function printProcedure(procOrId, root = '', cfg = null) {
  const c = cfg || (root ? loadConfig(root) : null);
  const p = typeof procOrId === 'string' ? (root ? findRecord(root, c, 'procedures', procOrId, loadProcedures) : null) : procOrId;
  if (!p) return '';
  const proc = {id: p.id || p.meta?.id || '', title: p.title || p.meta?.title || '', owner: p.owner || p.meta?.owner || '', tool: p.tool || p.meta?.tool || '', spec: p.spec || p.meta?.spec || '', body: p.body || ''};
  const t = oneTool(proc);
  return `PROCEDURE ${proc.id} (${proc.title}) governs this.${proc.owner ? ` Its owner: ${proc.owner}.` : ''}${t ? ` ${t}` : ''} Every step applies:\n${pageBody(root, c, proc)}`;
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
    console.log('SPECS (recollector spec <product>):');
    for (const [id, n] of [...counts].sort()) { const o = decisions.filter(d => d.status === 'live' && d.specs.includes(id) && !d.test).length; console.log(`- ${id}: ${n} rules and rulings${o ? `, ${o} OWED (recollector owed ${id})` : ''}`); }
    return;
  }
  const {id, rules, tagged} = specLines(root, cfg, product, {decisions});
  if (!rules.length && !tagged.length) fail(`no spec for "${id}": decide "<rule>" --words <cite> --spec ${id}, or tag the person's words with ${id}`);
  const out = [`SPEC ${id} (generated from the records, newest first)`, ...(rules.length ? ['RULES AND RULINGS:', ...rules] : []), ...(tagged.length ? ["THE PERSON'S WORDS ON IT:", ...tagged] : [])];
  let text = '', cut = 0;
  for (const line of out) { if (!flags.full && Buffer.byteLength(text + line + '\n') > SPEC_MAX_BYTES) { cut++; continue; } text += line + '\n'; }
  process.stdout.write(text);
  if (cut) console.log(`+ ${cut} more lines: recollector spec ${id} --full`);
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


const QUERY_FILLER = new Set(['a', 'an', 'are', 'for', 'from', 'how', 'in', 'is', 'of', 'on', 'the', 'to', 'with']);
export const COMMON = new Set('about above after again against also always another anything are because been before being below between both but can cannot could did does doing done down during each else even every few first from further get got had has have having here how into its just know last least let like make many may might more most much must need never next not now off once only other our out over own same should since some still such than that the their them then there these they thing think this those though through too under until upon very want was way well were what when where which while who why will with within without would yes you your yours dude okay please really right sure thanks today tonight day days hour hours minute minutes week weeks tomorrow yesterday morning evening night good great new old one two three four five use used work works working left run running going doing want wants check checked help helps'.split(' '));
const SETTLED_STOP = new Set('about after again also always being every from have into just more most never only other over same should since some than that their them then there these they this those very what when where which while will with would your'.split(' '));

export const searchText = v => (v || '').normalize('NFC').toLowerCase();
const stemOf = w => (w.length > 3 ? w.replace(/(?:ing|ed|es|s|e)$/, '') : w);
const topicTokens = text => { const s = String(text || ''); return (/[^\x00-\x7f]/.test(s) ? searchText(s).match(/\d+(?:\.\d+)+|[\p{L}\p{N}$]{2,}/gu) : s.toLowerCase().match(/\d+(?:\.\d+)+|[a-z0-9$]{2,}/g)) || []; };
export const textStems = text => new Set(topicTokens(text).map(stemOf));
export const settledKeys = text => [...new Set(String(text || '').toLowerCase().match(/[a-z][a-z0-9-]{3,}/g) || [])].filter(w => !SETTLED_STOP.has(w)).map(w => w.slice(0, 6));
export const touches = (keys, have) => { const shared = keys.filter(k => have.has(k)); return keys.length > 0 && (shared.length >= Math.min(2, keys.length) || shared.some(k => k.length >= 6)); };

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

export {knownItemLines} from './known.mjs';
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

export const decisionsShown = [];
function noteShownLater(root, cfg, ids) { if (ids.length) for (const f of decisionsShown) try { f(root, cfg, ids); } catch {} }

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
  out.sort((a, b) => Number(b.totalHits >= 2) - Number(a.totalHits >= 2) || Number(hasRareGroup && b.rareHits > 0) - Number(hasRareGroup && a.rareHits > 0) || Number(b.headHits >= 1) - Number(a.headHits >= 1) || Number(b.cited) - Number(a.cited) || b.score - a.score || b.headHits - a.headHits || compareDecisionsNewestFirst(a.d, b.d, byCite, cfg));
  return withMeta ? out : out.map(x => x.d);
}

function printDecided(root, cfg, text, {limit = 8, all = false, skip = [], decisions = null, wordsByCite = null, showMore = true, head = "DECIDED (the person's live decisions on this, best match first. State them as facts and never re-ask)"} = {}) {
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


function matchRecord(c, terms, phrase) {
  const title = searchText(c.title), labels = searchText([c.id, c.when, ...c.tags].join(' ')), body = searchText(c.body);
  let matched = 0, score = 0;
  for (const m of terms) { if (m(title)) score += 4; else if (m(labels)) score += 3; else if (m(body)) score += 1; else continue; matched++; }
  if (matched) {
    if (title === phrase || c.when?.split(',').some(h => searchText(h.trim()) === phrase)) score += 5;
    else if (title.includes(phrase) || labels.includes(phrase)) score += 3;
  }
  return {candidate: c, matched, score, exactProcedure: matched === terms.length && c.kind === 'procedure'};
}

export function cmdBrief(root, cfg, flags, pos, hooks) {
  const query = pos.join(' ').trim(), phrase = searchText(query), terms = searchTerms(phrase);
  if (!terms.length) fail('usage: recollector brief <words...>');
  const includeAll = Boolean(flags.all), full = Boolean(flags.full), limit = flags.limit === undefined ? 24 : Number(flags.limit);
  if (!Number.isInteger(limit) || limit < 1) fail('--limit must be a positive integer');
  const now = nowInZone(cfg), wordsData = loadWords(root, cfg), candidates = [];
  for (const p of loadProcedures(root, cfg).items) candidates.push({...p, kind: 'procedure', label: 'PROCEDURE', date: p.updated.slice(0, 10)});
  for (const w of loadWork(root, cfg).items) if (includeAll || isLiveWork(w, cfg)) candidates.push({...w, kind: 'work', label: `WORK ${w.status}`, tags: [...w.tags, w.area, w.holder, w.status], rawBody: w.body, body: [w.where, w.next, w.question, ...(w.options || []), w.agent_note, w.done_when, w.body].filter(Boolean).join('\n'), date: w.updated.slice(0, 10)});
  for (const w of wordsData.allEntries) if (includeAll || (!w.supersededBy && w.source !== 'relay')) candidates.push({...w, id: w.cite, kind: 'words', title: w.note, label: w.source === 'relay' ? 'RELAY' : 'WORDS', body: [w.context, w.quote].join('\n')});
  candidates.push(...(hooks?.extraBrief?.(root, cfg, {includeAll, now}) || []));
  const matches = [];
  for (const c of candidates) { const m = matchRecord(c, terms, phrase); if (!m.matched) continue; c.date ||= extractLatestDateFromText(c.body, now.year, now.dateStr); matches.push(m); }
  const exactCount = matches.filter(m => m.matched === terms.length).length;
  const multiCount = !exactCount && terms.length >= 2 ? matches.filter(m => m.matched >= 2).length : 0;
  const ranked = (exactCount ? matches.filter(m => m.matched === terms.length) : multiCount ? matches.filter(m => m.matched >= 2) : matches)
    .sort((a, b) => Number(b.exactProcedure) - Number(a.exactProcedure) || b.matched - a.matched || b.score - a.score || (b.candidate.date || '').localeCompare(a.candidate.date || '') || (b.candidate.updated || b.candidate.time || '').localeCompare(a.candidate.updated || a.candidate.time || '') || a.candidate.id.localeCompare(b.candidate.id));
  const shown = ranked.slice(0, limit).map(m => m.candidate), firstProc = shown.find(c => c.kind === 'procedure');
  const briefCtx = hooks?.prepareBrief?.(root, cfg, {query, matches, ranked, shown, now, wordsData}) || null;
  hooks?.beforeDecided?.(briefCtx); for (const l of ownWordsOn(matches, full)) console.log(l);
  printDecided(root, cfg, query, {limit: full ? 24 : 8, all: includeAll, wordsByCite: wordsData.byCite});
  console.log(`brief "${query}" (${ranked.length} ${includeAll ? 'all' : 'live'} matches${!exactCount && ranked.length ? ' (partial)' : ''}; showing ${shown.length})`);
  for (const c of shown) {
    if (c.kind === 'work' && hooks?.formatWork) { hooks.formatWork(c, {full, ctx: briefCtx}); continue; }
    const {kind, label, id, date, title, when, file, body, quote, holder, next} = c, heading = `[${label}] ${id}${date ? ` (${date})` : ''}`;
    let summary = c.summary || title;
    if (kind === 'words') summary = `"${clip(quote.replace(/\s+/g, ' '), title ? 80 : 110)}"${title ? ` (note: ${clip(title, 50)})` : ''}`;
    if (kind === 'procedure' && when) summary += ` — when: ${clip(when, 65)}`;
    if (kind === 'work') summary += `${holder ? ` [${holder}]` : ''}${next ? ` — next: ${clip(next, 55)}` : ''}`;
    if (full) { console.log(`\n${heading} — ${file}`); if (when) console.log(`  when: ${when}`); console.log(`  ${summary}`); }
    else console.log(clip(`${heading}: ${summary}`, 142));
    if (kind === 'procedure' && oneTool(c)) console.log('  ' + oneTool(c));
    if (kind === 'procedure' && c.spec && (full || c === firstProc)) {
      const {rules, tagged} = specLines(root, cfg, c.spec, {wordsData});
      console.log('  ' + [...rules, ...tagged].join('\n').split('\n').slice(0, full ? undefined : 24).join('\n  '));
      console.log(`  (all of it: recollector spec ${c.spec})`);
    } else if ((full || c === firstProc) && body.trim() && body.trim() !== summary) console.log('  ' + body.trim().split('\n').join('\n  '));
    if (kind === 'procedure') for (const line of behindLines(body, wordsData)) console.log(line);
  }
  hooks?.afterBrief?.(briefCtx);
}


export function cmdDecide(root, cfg, flags, pos, opts = {}) {
  rejectInventedTimeFlags(flags);
  if (flags.chose !== undefined || flags.not !== undefined || flags.open !== undefined || flags.question !== undefined) return cmdDecideChoice(root, cfg, flags, pos, cmdDecide);
  const now = nowInZone(cfg), title = pos.join(' ').replace(/\s+/g, ' ').trim(), name = optionText(flags.name);
  if (!title && !name) fail('usage: recollector decide "<the decision in one line>" --words CITES [--into PROCEDURE[:STEP] | --into charter] [--topics a,b] [--area AREA] [--supersedes ID] [--beside [ID]] [--pin] [--once WORK] [--name ID] [--body -]');
  const id = slugify(name || title), dir = join(root, cfg.recordsDir, 'decisions'), file = join(dir, `${id}.md`);
  const prev = existsSync(file) ? parseFrontMatter(readFileSync(file, 'utf8')) : null;
  if (!prev && !title) fail(`decision not found: ${id}`);
  const cites = parseList(optionText(flags.words)), byCite = citedWords(root, cfg, cites), wordsMap = cites.length ? byCite : null, personCites = [];
  for (const c of cites) { if (byCite.get(c)?.source === 'relay') { console.warn(`Warning: ${c} is a relay (source: relay), not the person's words — not quoted`); continue; } personCites.push(c); }
  const known = existsSync(dir) ? readdirSync(dir).filter(f => f.endsWith('.md')).map(f => f.slice(0, -3)) : [];
  const resolveId = o => { if (known.includes(o)) return o; const hits = known.filter(k => k.startsWith(o)); if (hits.length === 1) return hits[0]; fail(`--supersedes ${o}: ${hits.length ? `starts ${hits.length} decisions (${hits.slice(0, 3).join(', ')})` : 'names no decision'}`); };
  const old = parseList(optionText(flags.supersedes)).map(o => resolveId(slugify(o))).filter(o => o !== id);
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
  const into = optionText(flags.into), homeCite = personCites[0] || parseList(meta.words)[0] || '', extraFigs = personCites.length ? unquotedFigures(meta.title, personCites.map(c => byCite.get(c)?.quote || '')) : [];
  if (extraFigs.length) console.warn(`Warning: title includes figure(s) not in the cited words (${extraFigs.join(', ')}) — verify this figure is the person's, or write it as the lead's target`);
  void into; void homeCite;
  for (const o of old) {
    const p = join(dir, `${o}.md`), gone = existsSync(p) ? parseFrontMatter(readFileSync(p, 'utf8')) : null;
    if (!gone) { console.warn(`Warning: no decision ${o} to supersede`); continue; }
    writeFileAtomic(p, serializeFrontMatter({...gone.meta, status: 'superseded', superseded_by: id, updated: now.stamp}, gone.body, DECISION_KEY_ORDER));
  }
  writeFileAtomic(file, serializeFrontMatter(meta, body, DECISION_KEY_ORDER));
  const rels = [...(old.length ? [`supersedes ${old.join(', ')}`] : []), ...(besideIds.length ? [`beside ${besideIds.join(', ')}`] : [])], savedBeside = parseList(meta.beside);
  if (meta.title.length > 140) console.warn('Warning: say the decision in under 140 characters. The quotes carry the rest.');
  if (sameTopicBefore.length) {
    const settled = sameTopicBefore.every(d => savedBeside.includes(d.id) || d.beside.includes(id) || savedBeside.includes('true') || d.beside.includes('true'));
    const shared = [...new Set(sameTopicBefore.flatMap(d => d.topics.filter(t => topicSet.has(t.toLowerCase()))))].join(', ');
    console.log(settled ? `SAME TOPIC (live beside ${id} on ${shared}):` : `SAME TOPIC (still live on ${shared}; settle with: recollector decide --name ${id} --supersedes <id> or --beside <id>):`);
    for (const d of sameTopicBefore) console.log(`- ${d.title} [${d.id}${decisionDate(d) ? `, ${decisionDate(d)}` : ''}]`);
  }
  printDecided(root, cfg, meta.title, {limit: 5, skip: [id, ...old, ...sameTopicBefore.map(d => d.id)], wordsByCite: wordsMap, showMore: false, head: `NEAR (still live. If ${id} replaces one: recollector decide --name ${id} --supersedes <id>)`});
  if (meta.spec && !meta.test) console.log(`OWED: a rule of ${meta.spec} that no test checks yet. Make it true, write the test that checks it, then: recollector decide --name ${id} --test <the test that checks it>`);
  console.log(`decided ${id}${rels.length ? ` (${rels.join('; ')})` : ''} (${now.stamp})`);
}


export const laneLogFile = (root, cfg) => join(root, cfg.recordsDir, 'lanes', 'landed.tsv');
function appendRow(file, cells, cites = []) {
  const clean = s => String(s || '').replace(/[\t\r\n]+/g, ' ').trim();
  mkdirSync(dirname(file), {recursive: true}); appendFileSync(file, `${cells.map(clean).join('\t')}${cites.length ? `\t${clean(cites.join(', '))}` : ''}\n`);
}
const appendLanded = (root, cfg, lane, stamp, title, outcome, proof = '', cites = []) => appendRow(laneLogFile(root, cfg), [stamp, lane, title, outcome, proof], cites);

export function checkProofs(root, cfg, proofs) {
  if (!proofs.length) fail('--proof needs commit:<sha>@<branch>, run:<log file> or mail:<commit>');
  const git = (...a) => spawnSync('git', ['-C', root, ...a], {encoding: 'utf8', timeout: 90000}), out = [];
  for (const p of proofs) {
    const [kind, ...rp] = p.split(':'), rest = rp.join(':');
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
      const text = readFileSync(path, 'utf8'), bad = /^not ok\b|^# fail [1-9]|\bFAULT\b|\bFAILED\b|\*\* (?:BUILD|TEST) FAILED|exit(?:ed)?(?: code)?[ :=]+[1-9]/m.exec(text);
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

export function writeItem(root, cfg, op, opts = {}) {
  const c = cfg || loadConfig(root), now = nowInZone(c);
  if (op === 'open' || op === 'add' || op === 'new' || op === 'idea-open') {
    const title = String(opts.title || '').trim();
    if (!title) fail('--title is required');
    const area = String(opts.area || '').trim() || c.areas[0] || 'general', status = op === 'idea-open' ? 'idea' : (normalizeStatus(opts.status, c) || 'open');
    const holder = String(opts.holder || '').trim(), dir = join(root, c.recordsDir, 'work'), slug = recordSlug(dir, String(opts.name || '').trim(), title), filePath = join(dir, `${slug}.md`);
    if (existsSync(filePath)) fail(`work item already exists: ${slug} (use recollector item move ${slug} ...)`);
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
    const body = /^## Log\b/m.test(into.body.trim()) ? `${into.body.trim()}\n${moved.join('\n')}` : `${into.body.trim()}\n\n## Log\n\n${moved.join('\n')}`;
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
  const outcome = opts.outcome ? String(opts.outcome).trim() : '', note = opts.note ? String(opts.note).trim() : '';
  if (newStatus === 'done' && !outcome && !note) fail(`item done ${id} needs --outcome "<what it did>": the LANDED log keeps it`);
  if (!(changes.length && !outcome && !note && changes.every(ch => /^(priority|tags|section|view|lane|order) /.test(ch)))) { noteClock(now, c, entry.meta.updated, id); entry.meta.updated = now.stamp; }
  delete entry.meta.status_inferred; const updateCites = [...addedWords, ...extractCitedWordIds(note), ...extractCitedWordIds(outcome)];
  if (CLOSED_STATUSES.has(newStatus)) {
    const retDir = join(root, c.recordsDir, 'returns'), itemFile = readFileSync(entry.absPath, 'utf8'), rets = existsSync(retDir) ? readdirSync(retDir).filter(f => f.endsWith('.md')).map(f => f.slice(0, -3)).filter(r => itemFile.includes(r)) : [], closedText = `${outcome || note}${rets.length ? ` (returns: ${rets.join(', ')})` : ''}`;
    if (newStatus === 'done') appendLanded(root, c, entry.meta.lane || '', now.stamp, entry.meta.title, closedText, proof, [...new Set([...parseList(entry.meta.words), ...updateCites])]); else appendRow(join(root, c.recordsDir, 'archive', 'closed.tsv'), [now.stamp, id, entry.meta.title, newStatus, closedText], [...new Set([...parseList(entry.meta.words), ...updateCites])]);
    opts.onClose?.(root, c, [readFileSync(entry.absPath, 'utf8')]);
    unlinkSync(entry.absPath);
    return {op, id, prevStatus, newStatus, prevTags, removedTags, changes, outcome, note, proof, updateCites, cites: parseList(entry.meta.words), stamp: now.stamp, closed: true};
  }
  const logLine = `- ${now.stamp}: ${[...(changes.length ? [changes.join('; ')] : []), ...(outcome ? [`outcome: ${outcome}`] : []), ...(note ? [note] : [])].join(' — ') || 'updated'}`;
  const rawBody = opts.body !== undefined ? String(opts.body).trim() : entry.body.trim();
  writeFileAtomic(entry.absPath, serializeFrontMatter(entry.meta, /^## Log\b/m.test(rawBody) ? `${rawBody}\n${logLine}` : `${rawBody}\n\n## Log\n\n${logLine}`, WORK_KEY_ORDER));
  return {op, id, prevStatus, newStatus, newHolder, prevTags, removedTags, changes, outcome, note, proof, updateCites, cites: parseList(entry.meta.words), stamp: now.stamp, closed: false, parkRejected, agentNote};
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
    hooks?.onOpen?.(root, cfg, `${title}\n${optionText(flags.next)}\n${optionText(flags.note)}`, res.wordCites);
    return;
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
export const laneGroup = w => { const s = (w.status || '').toLowerCase(); return s === 'parked' ? 'parked' : s === 'idea' ? 'idea' : s === 'queued' ? 'next' : /waiting|blocked|held/.test(s) ? 'waiting' : 'flight'; };

const BOARD_LEVELS = [
  {title: 80, holder: 20, next: 70, flight: 10, words: 3, wordLen: 180, goalLen: 260, landed: 4, activity: 5, other: 4, act: 140},
  {title: 64, holder: 16, next: 56, flight: 8, words: 3, wordLen: 140, goalLen: 200, landed: 3, activity: 4, other: 3, act: 110},
  {title: 52, holder: 0, next: 44, flight: 7, words: 2, wordLen: 110, goalLen: 150, landed: 2, activity: 3, other: 2, act: 90},
  {title: 44, holder: 0, next: 0, flight: 6, words: 2, wordLen: 90, goalLen: 110, landed: 2, activity: 2, other: 2, act: 80},
];

export function yourMoves(workItems, cfg, nowZ, lane = null) {
  const dueMs = w => parseTimestamp(w.due || '', nowZ.offsetMs, cfg.timezone)?.epochMs ?? Infinity;
  const prio = w => ({P0: 0, P1: 1, P2: 2}[w.priority] ?? 3);
  return workItems
    .filter(w => !CLOSED_STATUSES.has(w.status) && !['parked', 'idea'].includes(w.status) && w.tags.some(t => t.toLowerCase() === 'owner') && (!lane || !w.meta.lane || w.meta.lane === lane.id))
    .sort((a, b) => dueMs(a) - dueMs(b) || prio(a) - prio(b) || (a.minutes ?? Infinity) - (b.minutes ?? Infinity) || stampMs(b.updated, cfg, nowZ) - stampMs(a.updated, cfg, nowZ) || a.id.localeCompare(b.id));
}

function formatYourMove(w, cfg, nowZ, L = null) {
  const parts = [`${clip(w.title, L ? L.title : 120)}${w.minutes ? ` (${w.minutes} min)` : ''}`];
  if (w.next) parts.push(`next: ${clip(w.next, L ? (L.next || 40) : 110)}`);
  if (w.due) { const dueTs = parseTimestamp(w.due, nowZ.offsetMs, cfg.timezone); parts.push(`due ${shortStamp(w.due)}${dueTs && dueTs.epochMs < nowZ.epochMs ? ' OVERDUE' : ''}`); }
  return `- ${parts.join(' | ')} [${w.id.slice(0, 40)}]`;
}

export function proofsOnBranch(root, cfg, items) {
  const hits = new Map();
  if (!items.length || !existsSync(join(root, '.git'))) return hits;
  const git = (...a) => spawnSync('git', ['-C', root, ...a], {encoding: 'utf8', maxBuffer: 32 << 20, timeout: 15000});
  const refSet = new Set((git('for-each-ref', '--format=%(refname)', 'refs/heads', 'refs/remotes').stdout || '').split('\n').filter(Boolean));
  const refCache = new Map(), logCache = new Map(), cfgMains = Array.isArray(cfg.raw?.mainBranches) && cfg.raw.mainBranches.length ? cfg.raw.mainBranches : ['main', 'master'];
  const resolveRef = br => {
    if (refCache.has(br)) return refCache.get(br);
    const clean = String(br || '').replace(/^refs\/(?:remotes\/origin\/|heads\/)/, '').replace(/^origin\//, '');
    const ref = [`refs/remotes/origin/${clean}`, `refs/heads/${clean}`].find(r => refSet.has(r)) || '';
    return (refCache.set(br, ref), ref);
  };
  const nowZ = nowInZone(cfg), minPkt = items.reduce((m, w) => (CLOSED_STATUSES.has(w.status) || w.status === 'parked' || w.status === 'idea' || !(/^(?:[A-Za-z]+\s+)?[Pp]acket\s+/.test(w.title || '') || (w.tags || []).some(t => t.toLowerCase() === 'packet')) ? m : Math.min(m, stampMs(w.updated, cfg, nowZ) || Infinity)), Infinity);
  const logSince = Number.isFinite(minPkt) && minPkt > 0 ? [`--since=${Math.floor(Math.max(0, minPkt - 3600000) / 1000)}`] : [];
  const branchLog = br => {
    if (logCache.has(br)) return logCache.get(br);
    const ref = resolveRef(br), out = ref ? git('log', '-n', '2500', ...logSince, '--format=%h\x1f%ct\x1f%s\x1f%b\x1e', ref).stdout || '' : '';
    return (logCache.set(br, out ? out.split('\x1e').filter(Boolean).map(c => { const [sha, ct = '0', subj = '', body = ''] = c.split('\x1f'); return {sha: sha.trim(), ms: Number(ct) * 1000, subj, body}; }) : []), logCache.get(br));
  };
  for (const w of items) {
    if (CLOSED_STATUSES.has(w.status) || w.status === 'parked' || w.status === 'idea') continue;
    for (const p of [...(w.proof || parseList(w.meta?.proof)), ...[...(w.next || '').matchAll(/\bcommit:([0-9a-f]{7,40})@([^\s,)]+)/gi)].map(m => m[0])]) {
      const m = /^commit:([0-9a-f]{7,40})@([^\s,)]+)$/i.exec(p.trim()), ref = m ? resolveRef(m[2]) : '';
      if (ref && git('merge-base', '--is-ancestor', `${m[1]}^{commit}`, ref).status === 0) { hits.set(w.id, {sha: m[1].slice(0, 12), branch: m[2]}); break; }
    }
    if (hits.has(w.id)) continue;
    const pkt = /^(?:Carbon\s+)?[Pp]acket\s+([A-Z0-9][A-Z0-9_-]{2,})\b/.exec(w.title || '')?.[1] || ((w.tags || []).some(t => t.toLowerCase() === 'packet') ? (w.tags || []).find(t => t.toLowerCase() !== 'packet' && t.length >= 3) : '');
    if (!pkt) continue;
    const tok = `(?:^|[^A-Za-z0-9_-]|(?<=[0-9a-f]{6,12})-)${escRegex(pkt)}(?=$|[^A-Za-z0-9_-]|-(?:return|patch|port|zip)\\b)`;
    const reSubj = new RegExp(tok, 'i'), reRet = new RegExp(`^Return:[^\\n]*${tok}`, 'im');
    const rePort = new RegExp(`\\b(?:port(?:ed|s|ing)?|merge(?:d)?|from\\s+(?:carbon|packet)|land(?:ed|s|ing)?)\\b[^\\n]*${tok}|${tok}[^\\n]*\\b(?:port(?:ed|s|ing)?|land(?:ed|s|ing)?)\\b`, 'im');
    for (const br of new Set([...(w.meta?.home ? [w.meta.home] : []), ...cfgMains.filter(b => (w.title || '').includes(b)), ...cfgMains])) {
      const seen = stampMs(w.updated, cfg, nowZ), hit = branchLog(br).find(c => c.ms > seen && (reRet.test(c.body) || reSubj.test(c.subj) || rePort.test(c.body)));
      if (hit) { hits.set(w.id, {sha: hit.sha, branch: br}); break; }
    }
  }
  return hits;
}

export function laneLine(w, cfg, nowZ, compact = false, L = compact ? BOARD_LEVELS[0] : null, proofHit = null) {
  const ms = stampMs(w.updated, cfg, nowZ), age = ms ? nowZ.epochMs - ms : 0, group = laneGroup(w);
  const dueTs = w.due ? parseTimestamp(w.due, nowZ.offsetMs, cfg.timezone) : null, pastDue = Boolean(dueTs && dueTs.epochMs < nowZ.epochMs && !['parked', 'idea'].includes(group));
  const stale = (pastDue || (ms && (group === 'flight' || group === 'waiting') && age > (group === 'waiting' ? LANE_STALE_HOURS.waiting : LANE_STALE_HOURS.flight) * 3600000)) ? ' STALE' : '';
  const waitNext = w.status !== 'parked' && group !== 'waiting' && !w.agent_note && !(w.words || []).length && /(?:^|[.;]\s*)waits?\s+(?:after|until)\b/i.test(w.next || ''), noteText = w.agent_note || (waitNext ? w.next : '');
  const parts = [clip(w.title, L ? L.title : 120), ...(w.holder && (!L || L.holder) ? [clip(w.holder, L ? L.holder : 40)] : []), ...(w.next && !waitNext && (!L || L.next) ? [`next: ${clip(w.next, L ? L.next : 110)}`] : []), ...(noteText && (!L || L.next) ? [`NOTE (the agent's, not the person's): ${clip(noteText, L ? L.next : 110)}`] : []), ...(w.due ? [`due ${shortStamp(w.due)}`] : []), ...(proofHit ? [compact ? 'PROOF ON BRANCH: close it' : `PROOF ON BRANCH: close it (${proofHit.sha} on ${proofHit.branch})`] : [])];
  return `- ${parts.join(' | ')} (${ms ? formatAge(age) : 'no time'} ago${stale}) [${w.id.slice(0, 40)}]`;
}

export function laneBoard(root, cfg, lane, {compact = false, level = 0, hooks = null, proofHits = null, recordLeftOpen = true, pre = null} = {}) {
  const L = compact ? BOARD_LEVELS[level] : null, nowZ = nowInZone(cfg), out = [];
  const wordsData = pre?.wordsData || loadWords(root, cfg), {byCite, allEntries} = wordsData, work = pre?.work || loadWork(root, cfg).items, decisions = pre?.decisions || loadDecisions(root, cfg).items;
  if (hooks?.boardIdleLines) out.push(...hooks.boardIdleLines(root, cfg, {lane, compact, cache: pre?.topCache || null}));
  out.push(lane ? `BOARD: ${lane.name} (lane ${lane.id}, ${lane.holder || 'the lead'}), ${nowZ.stamp}` : `BOARD: project overview, ${nowZ.stamp}`);
  if (hooks?.boardHeadLines) out.push(...hooks.boardHeadLines(root, cfg, {lane, compact, cache: pre?.topCache || null}));
  const moves = yourMoves(work, cfg, nowZ, lane), moveIds = new Set(moves.map(w => w.id));
  if (moves.length) {
    const maxM = L ? Math.max(L.other, 4) : Infinity;
    out.push(`YOUR MOVES (${moves.length}):`);
    for (const w of moves.slice(0, maxM)) out.push(formatYourMove(w, cfg, nowZ, L));
    if (moves.length > maxM) out.push(`  + ${moves.length - maxM} more: recollector board${lane ? ` ${lane.id}` : ''}`);
  } else out.push('YOUR MOVES (0): none');
  if (lane) {
    const goal = laneGoals(lane).map(g => ({...g, w: byCite.get(g.cite)})).filter(g => g.w);
    if (goal.length) {
      out.push("THE OWNER'S GOAL WORDS (verbatim. Anything not in their words is our call, never theirs):");
      for (const {w, excerpt} of goal) out.push(`- ${shortStamp(w.time || w.date)}: "${clip(excerpt ? `...${excerpt}...` : w.quote.replace(/\s+/g, ' '), L ? L.goalLen : 420)}"`);
    }
    const re = laneWordsMatch(lane), goalSet = new Set(laneGoals(lane).map(g => g.cite)), cutDay = nowInZone(cfg, new Date(nowZ.epochMs - 48 * 3600000)).dateStr;
    const recent = allEntries.filter(w => (!w.date || w.date >= cutDay) && w.source !== 'relay' && (!w.lane || w.lane === lane.id) && !isRelayPrompt(w.quote) && !/^\S+ return\b|^I've (?:packaged|completed|finished)\b/i.test(w.quote) && !goalSet.has(w.cite) && re && re.test(w.quote))
      .map(w => ({w, ms: stampMs(w.time || w.date, cfg, nowZ)})).filter(x => x.ms && nowZ.epochMs - x.ms < 36 * 3600000).sort((a, b) => b.ms - a.ms).slice(0, L ? L.words : 5);
    let cited = pre?.cited;
    if (!cited) { cited = new Set(); for (const r of [...work, ...decisions, ...(pre?.procs || loadProcedures(root, cfg).items)]) for (const c of extractCitedWordIds(r.rawText || `${Object.values(r.meta || {}).join('\n')}\n${r.body || ''}`)) cited.add(c); if (pre) pre.cited = cited; }
    if (recent.length) {
      out.push("THE OWNER'S NEWEST WORDS ON THIS LANE (36h, verbatim):");
      for (const {w} of recent) out.push(`- ${shortStamp(w.time || w.date)}: "${clip(w.quote.replace(/\s+/g, ' '), L ? L.wordLen : 260)}"${w.note || cited.has(w.cite) ? '' : ` [ON NO ITEM: item open or update --note ${w.cite}, or decide --words ${w.cite}]`}`);
    }
  }
  const choice = choiceBoardLines(root, cfg, work, wordsData, decisions, lane, nowZ, compact, L, recordLeftOpen);
  const re = lane ? laneWordsMatch(lane) : null;
  const touching = lane && re ? work.filter(w => w.meta.lane && w.meta.lane !== lane.id && !CLOSED_STATUSES.has(w.status) && laneGroup(w) !== 'parked' && !moveIds.has(w.id) && re.test(`${w.title} ${w.next || ''}`) && nowZ.epochMs - stampMs(w.updated, cfg, nowZ) < 48 * 3600000).sort((a, b) => stampMs(b.updated, cfg, nowZ) - stampMs(a.updated, cfg, nowZ)) : [];
  const items = work.filter(w => (!lane || !w.meta.lane || w.meta.lane === lane.id) && !CLOSED_STATUSES.has(w.status) && !moveIds.has(w.id) && !choice.askedIds.has(w.id));
  const groups = {flight: [], waiting: [], next: [], idea: [], parked: []};
  for (const w of items) groups[laneGroup(w)].push(w);
  const byRecent = (a, b) => stampMs(b.updated, cfg, nowZ) - stampMs(a.updated, cfg, nowZ), byOldest = (a, b) => stampMs(a.updated, cfg, nowZ) - stampMs(b.updated, cfg, nowZ) || a.id.localeCompare(b.id);
  groups.flight.sort(byOldest); groups.waiting.sort(byOldest); groups.next.sort((a, b) => a.order - b.order || byRecent(a, b));
  const proofs = proofHits || proofsOnBranch(root, cfg, [...items, ...touching]);
  const section = (label, list, max = Infinity) => {
    if (!list.length) return;
    out.push(`${label} (${list.length}):`);
    for (const w of list.slice(0, max)) out.push(laneLine(w, cfg, nowZ, compact, L, proofs.get(w.id)));
    if (list.length > max) out.push(`  + ${list.length - max} more: recollector board${lane ? ` ${lane.id}` : ''}`);
  };
  if (hooks?.boardTopLines) out.push(...hooks.boardTopLines(root, cfg, {compact, level, lane, nowZ, wordsData, work, cache: pre?.topCache || null}));
  if (choice.lines.length) out.push(...choice.lines);
  const byJob = jobBoardLines({work, items, moveIds, askedIds: choice.askedIds, compact, level, L, line: w => laneLine(w, cfg, nowZ, compact, L, proofs.get(w.id)), byOldest});
  if (byJob) out.push(...byJob); else { section('IN FLIGHT', groups.flight, L ? L.flight : Infinity); section('WAITING', groups.waiting, compact ? 4 : Infinity); section('NEXT, in order', groups.next, compact ? 4 : Infinity); }
  section("OTHER LANES' WORK THAT TOUCHES THIS LANE (48h, take your part onto an item of this lane)", touching, L ? L.other : 12);
  if (lane && !items.length && !moves.length) out.push(`No items carry lane ${lane.id}. Put the live work on the board: recollector item update <id> --lane ${lane.id}`);
  const file = laneLogFile(root, cfg);
  if (existsSync(file)) {
    const landed = readFileSync(file, 'utf8').split('\n').filter(Boolean).map(l => l.split('\t')).filter(([st, id]) => (!lane || id === lane.id) && nowZ.epochMs - stampMs(st, cfg, nowZ) < 48 * 3600000).reverse();
    if (landed.length) {
      out.push(`LANDED (48h, ${landed.length}):`);
      for (const [st, , title, outcome] of landed.slice(0, L ? L.landed : 8)) out.push(`- ${shortStamp(st)}: ${clip(title, L ? L.title : 100)}${outcome && (!L || L.next) ? `: ${clip(outcome, L ? L.next : 120)}` : ''}`);
    }
  }
  const activity = hooks?.boardActivity?.(root, cfg, lane, 12, L ? L.activity : 10) || [];
  if (activity.length) {
    out.push('ACTIVITY (logged by the hook as it happened, 12h):');
    for (const [st, , what] of activity) out.push(`- ${shortStamp(st)}: ${clip(what, L ? L.act : 140)}`);
  }
  const rest = [groups.idea.length && `${groups.idea.length} ideas`, groups.parked.length && `${groups.parked.length} parked`].filter(Boolean);
  if (rest.length) out.push(`Also on the lane: ${rest.join(', ')} (recollector board${lane ? ` ${lane.id}` : ''} --all).`);
  out.push(`Keep it true the turn things change: item update <id> --next/--status --note, item done <id> --outcome --proof <commit:sha@branch|run:log|mail:commit> (logs LANDED), item open${lane ? ` --lane ${lane.id}` : ''}.`);
  return out;
}

export function laneBoardFit(root, cfg, lane, budget = BOARD_BUDGET_BYTES, hooks = null, pre = null) {
  const data = {wordsData: pre?.wordsData || loadWords(root, cfg), work: pre?.work || loadWork(root, cfg).items, decisions: pre?.decisions || loadDecisions(root, cfg).items, procs: pre?.procs || loadProcedures(root, cfg).items, cited: pre?.cited || null, topCache: pre?.topCache || {}};
  const proofHits = pre?.proofHits || proofsOnBranch(root, cfg, data.work.filter(w => !CLOSED_STATUSES.has(w.status) && (!lane || !w.meta.lane || w.meta.lane === lane.id)));
  let lines = [];
  for (let level = 0; level < BOARD_LEVELS.length; level++) {
    lines = laneBoard(root, cfg, lane, {compact: true, level, hooks, proofHits, recordLeftOpen: false, pre: data});
    if (Buffer.byteLength(lines.join('\n')) <= budget) break;
  }
  markLeftOpenShown(root, cfg, data.work, data.decisions, lane);
  return lines;
}

export function cmdBoard(root, cfg, flags, pos, hooks = null) {
  const hasLanes = Object.keys(cfg.raw?.lanes || {}).length > 0, lane = laneConfig(cfg, pos[0] || flags.lane, root);
  if (!lane && hasLanes) fail('usage: recollector board <lane>, or name this machine\'s lane once: recollector lane <id> --mine');
  for (const l of flags.compact ? laneBoardFit(root, cfg, lane, BOARD_BUDGET_BYTES, hooks) : laneBoard(root, cfg, lane, {hooks})) console.log(l);
  if (flags.all) for (const w of laneItems(root, cfg, lane).filter(w => ['idea', 'parked'].includes(laneGroup(w)))) console.log(`${laneGroup(w).toUpperCase()} ${laneLine(w, cfg, nowInZone(cfg))}`);
}


const BEFORE_HIT = 5.5;
const DRAFT_KINDS = new Set(['message', 'owner', 'mail', 'packet', 'brief', 'public', 'general']);
export const RULE_STOP = new Set('a about above after again against all almost alone along already also although always am among an and another any anybody anyone anything anywhere are around as at back be became because become becomes been before being below beside besides between both but by can cannot cant could couldnt did didnt do does doesnt doing done dont down during each either else enough etc even ever every everybody everyone everything everywhere far few first for from further get gets getting got gotten had hadnt has hasnt have havent having he her here hers herself him himself his how however i id if ill im in inside into is isnt it its itself just keep keeps last least less let lets like likely make makes making many may maybe me might mine more most mostly much must mustnt my myself near nearly need needed needing needs neither never next no nobody none noone nor not nothing now nowhere of off often ok okay on once one ones only onto or other others otherwise our ours ourselves out outside over own owner part per person please plus rather really right said same saw say saying says see seeing seen several shall she should shouldnt since so some somebody someone something sometime sometimes somewhere still such take taken takes taking tell telling tells than that the their theirs them themselves then there therefore these they thing things think thinks this those though through throughout thus to today together tonight too toward towards under unless until up upon us use used uses using user users usually very via want wanted wants was wasnt way ways we well were werent what whatever when whenever where wherever whether which while who whoever whole whom whose why will with within without wont would wouldnt yes yet you your yours yourself yourselves'.split(' '));
export const RULE_WORD_RE = /\b(?:never|nothing|only|alone|must\s+not|do\s+not|don't|cannot|can't|nobody|no)\b/i;
export const DATE_PAREN_RE = /\((?:~?\d{1,2}\s+(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)\b|20\d{2}-\d{2}-\d{2}|(?:his|her|their)\s+words?\b|the\s+owner\b|decision\b)[^)]*\)/gi;
const CLAUSE_NEG_RE = /\b(?:never|not|no|nothing|nobody|none|neither|nor|without|cannot|can't|won't|don't|doesn't|didn't|isn't|aren't|wasn't|weren't|haven't|hasn't|hadn't|shouldn't|wouldn't|couldn't|mustn't|refus(?:e|es|ed|ing)|blocks?|blocked|den(?:y|ies|ied)|forbids?|forbidden|prevents?|prevented|rejects?|rejected|disallows?|disallowed|prohibits?|prohibited|avoids?|avoided)\b/i;
const META_RULE_RE = /\b(?:forbids?|forbidden|prohibits?|prohibited|breaks?\s+(?:the\s+|a\s+)?[\w-]*\s*(?:rule|procedure)|against\s+(?:the\s+|our\s+)?(?:rule|procedure)|would\s+have\s+been\s+stopped|hard\s+checks?|real\s+breaks?|wrong\s+stops?|false\s+stops?|describing\s+those\s+rules)\b/i;
const RESTRICTIVE_CLAUSE_RE = /^only\s+(?:the\s+|our\s+|his\s+|her\s+|their\s+|a\s+|an\s+)?[\p{L}\p{N}_-]+/iu;
const HISTORICAL_ACTOR_RE = /^(?:the\s+)?(?:old|previous|former|earlier)\s+(?:lead|agent|session|worker|version|script|run)\b/i;
const SEMICOLON_RULE_RE = /\b(?:no|never\s+(?:use|write))\s+semicolons?\b/i;
const KEY_RULE_RE = /\b(?:never\s+(?:print|paste|send|commit|include|share)\b[^.\n]*\bkeys?\b|no\s+keys?\s+in\s+(?:chat|mail|records|repo))\b/i;
const THEIRS_ALONE_LINE = 'Ask the person only about what is theirs alone, and name which in the question: what a release contains, what comes first or waits, what they made or chose and what people see, or what bills them. Everything else is ours to decide, do and tell them after.';
export const UNBUILT_RE = /[^.\n]*\b(?:not built(?: yet)?|worth (?:doing|building|exploring|trying)|could (?:also )?(?:add|build|try)|nice to have|left for later|for a later (?:version|release))\b[^.\n]*/gi;
const UNBUILT_LINE = 'Every idea the draft names as not built or worth doing is built now or opened as an item this turn (item open, or item idea for what needs their yes). Open each, then rerun with --ok "held: <item ids>".';
const THEIRS_ALONE = {
  release: ['release', 'releases', 'released', 'ship', 'ships', 'shipped', 'shipping', 'version', 'scope', 'launch', 'live', 'store', 'submit', 'submission', 'publish', 'deploy'],
  order: ['first', 'later', 'wait', 'waits', 'park', 'parked', 'priority', 'order', 'mission', 'focus', 'next'],
  made: ['logo', 'logos', 'icon', 'icons', 'wording', 'words', 'name', 'screen', 'screens', 'picture', 'pictures', 'design', 'color', 'colour', 'yours', 'you made', 'you chose', 'your word'],
  bills: ['bill', 'bills', 'billing', 'cost', 'costs', 'pay', 'paid', 'price', 'pricing', 'spend', 'subscription', 'money', 'charge', 'card', '$'],
};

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

function compileLiteralRegex(lit, bare = false) {
  const clean = String(lit || '').trim();
  if (!clean) return null;
  const fm = /^([a-z][a-z0-9._-]+)\s+-([a-zA-Z])$/.exec(clean);
  if (fm) return new RegExp(`\\b${escRegex(fm[1])}\\b[^\\n;|&\`"']*\\s-[a-zA-Z]*${escRegex(fm[2])}\\b`, 'i');
  const pre = /^[a-z0-9]/i.test(clean) ? '\\b' : '';
  const suf = bare ? '(?=\\s*(?:$|[;&|\\n`"\'.,)]|(?:to|and|or|then|first|before|after)\\b))' : (/[a-z0-9]$/i.test(clean) ? '\\b' : '');
  return new RegExp(`${pre}${escRegex(clean).replace(/\\\s+| +/g, '\\s+')}${suf}`, 'i');
}

function extractLiteralForbids(stepText, scopes) {
  const out = [], seen = new Set();
  const add = (lit, bare = false) => {
    const clean = String(lit || '').trim();
    if (clean.length < 4 || /<[^>]+>/.test(clean) || /^https?:\/\//i.test(clean) || (!/[\s/]| -[a-zA-Z]/.test(clean) && !/^[a-z0-9._-]+\.[a-z]{2,5}$/i.test(clean))) return;
    const key = `${bare ? 'b:' : ''}${clean.toLowerCase()}`;
    if (!seen.has(key)) { seen.add(key); const re = compileLiteralRegex(clean, bare); if (re) out.push({literal: clean, re, scopes}); }
  };
  const addQuoted = (phrase, extra = {}) => {
    const p = phrase.trim(), key = `q:${p.toLowerCase()}`;
    if (!seen.has(key)) { seen.add(key); out.push({literal: p, re: new RegExp(`\\b${escRegex(p).replace(/\\ /g, '\\s+')}\\b`, 'i'), scopes, ...extra}); }
  };
  for (const sent of splitProseSentences(stepText.replace(DATE_PAREN_RE, ' '))) {
    const before = out.length, sentPaths = [...sent.matchAll(/`([^`\s]*\/[^`\s]*)`/g)].map(m => m[1].replace(/\/+$/, ''));
    for (const clause of sent.split(/\s*(?:;|(?<!https?):\s+|,\s+(?:and\s+)?(?=(?:(?:it|they|we|you)\s+)?(?:never|must\s+not|do\s+not|don't)\b))\s*/i)) {
      if (/\b(?:unless|without|before|after|until|except)\b/i.test(clause)) continue;
      for (const rm of clause.matchAll(/\b(?:never|must\s+not|do\s+not|don't|no)\b((?:\s+(?:use|run|call|send|push|fetch|to|for|with|a|an|the|wide|bare|even|any|form|in|or|and)|,|\s*`[^`\n]{4,60}`)+)/gi)) {
        if (!rm[1].includes('`')) continue;
        const isBare = /\bbare\b/i.test(rm[1]);
        for (const m of rm[1].matchAll(/`([^`\n]{4,60})`/g)) add(m[1], isBare);
      }
      for (const sm of clause.matchAll(/\b(?:never|must\s+not|do\s+not|don't)\b([^.;:]*?)\bsuch\s+as\s+((?:"[^"\n]{4,80}"(?:\s*(?:,|or|and)\s*)?)+)/gi)) {
        for (const m of sm[2].matchAll(/"([^"\n]{4,80})"/g)) addQuoted(m[1], {fromSuchAs: true, rawCat: sm[1]});
      }
      if (scopes && scopes.size === 1 && scopes.has('public')) {
        for (const qm of clause.matchAll(/\b(?:never\s+(?:write|use|say)|no)\b((?:\s+(?:or|and)|,|\s*"[^"\n]{4,60}")+)/gi)) {
          for (const m of qm[1].matchAll(/"([^"\n]{4,60})"/g)) addQuoted(m[1]);
        }
      }
    }
    const forbidden = new Set(out.slice(before).map(lf => lf.literal.replace(/\/+$/, '')));
    const context = sentPaths.filter(t => !forbidden.has(t));
    if (context.length) for (const lf of out.slice(before)) lf.context = context;
  }
  return out;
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

function stripOwnerQuoteLines(body) {
  const out = [];
  let inWords = false;
  for (const line of String(body).split(/\r?\n/)) {
    const t = line.trim();
    if (/^#{1,6}\s+/.test(t)) { inWords = /^#{1,6}\s+(?:his|her|their|owner(?:'s)?|user(?:'s)?)\s+words?\b/i.test(t); out.push(line); continue; }
    if (inWords && /^[-*]\s+/.test(t)) continue;
    out.push(line.replace(/((?:his|her|their|the\s+owner(?:'s)?|owner(?:'s)?|the\s+user(?:'s)?)\s+(?:words?|goal|quote|point)[^"\n]{0,60}:\s*)"[^"\n]+"/gi, '$1""')
      .replace(/(\(\d{1,2}\s+(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)\b[^)\n]{0,30}\)\s*:\s*)"[^"\n]+"/gi, '$1""'));
  }
  return out.join('\n');
}

function splitDraftClauses(body, {stripCodeBlocks = true} = {}) {
  const src = stripCodeBlocks ? String(body).replace(/```[\s\S]*?```/g, '\n') : String(body), blocks = [];
  for (const line of src.split(/\r?\n/).filter(l => !l.trim().startsWith('>'))) {
    const t = line.trim();
    if (!t) { blocks.push(''); continue; }
    if (!blocks.length || !blocks.at(-1) || /^(?:[-*+]|\d+[.)])\s+/.test(t) || /^(?:From|To|Time|Subject):/i.test(t)) blocks.push(t);
    else blocks.push(blocks.pop() + ' ' + t);
  }
  const sentences = [];
  for (const block of blocks.filter(Boolean)) {
    for (const sent of splitProseSentences(block)) {
      if (META_RULE_RE.test(sent)) continue;
      const sub = [], outer = sent.replace(/\(([^)]*)\)/g, (_, inner) => (sub.push(inner), ' '));
      const pieces = [outer, ...sub].flatMap(s => s.split(/\s*(?:;|—|–|(?<!https?):\s+|,\s+(?:and|but|so|while|though|although|whereas|since|because|unless|until|or)\b|,\s+(?=(?:not|i|i'm|i'll|i've|we|we're|we'll|he|she|they|it|you|there|nothing|nobody|never)\b))\s*/i));
      const pos = [], neg = [];
      for (const raw of pieces) {
        const c = raw.trim();
        if (!c || /^ignore\b/i.test(c) || RESTRICTIVE_CLAUSE_RE.test(c) || HISTORICAL_ACTOR_RE.test(c)) continue;
        const wIdx = c.search(/\bwithout\b/i);
        if (wIdx > 0 && !CLAUSE_NEG_RE.test(c.slice(0, wIdx))) { pos.push(c.slice(0, wIdx).trim()); neg.push(c.slice(wIdx).trim()); continue; }
        if (CLAUSE_NEG_RE.test(c)) neg.push(c); else pos.push(c);
      }
      if (pos.length) sentences.push({sent, pos, neg});
    }
  }
  return sentences;
}

export const beforeStampFile = root => gitStateFile(root, 'recollector-before.tsv');
export function isStamped(root, text, hours = 24) {
  const file = beforeStampFile(root);
  if (!String(text).trim() || !existsSync(file)) return false;
  const hash = draftHash(text), since = Date.now() - hours * 3600e3;
  return readFileSync(file, 'utf8').split('\n').some(row => { const [h, t] = row.split('\t'); return h === hash && Date.parse(t) >= since; });
}
export const stampDraft = (root, text, note = '') => appendFileSync(beforeStampFile(root), `${draftHash(text)}\t${new Date().toISOString()}\t${String(note).replace(/\s+/g, ' ')}\n`);
export const logStop = (root, rules) => { try { appendFileSync(beforeStampFile(root), `stop\t${new Date().toISOString()}\t${[...new Set(rules.map(h => h.p.id))].join(',')}\n`); } catch {} };

export function beforeReport(root, cfg, text, opts = {}) {
  const rawText = String(text || ''), draftKind = detectDraftKind(rawText, opts.paths || [], opts.kind || ''), hooks = opts.hooks || null;
  const procs = loadProcedures(root, cfg).items, decisions = loadDecisions(root, cfg).items;
  const wordsData = decisions.length ? loadWords(root, cfg) : null, wordsByCite = wordsData ? wordsData.byCite : new Map();
  const standing = decisions.length ? standingWords(root, cfg, decisions, wordsData) : [];
  const own = [...standing.map(f => f.title.slice(0, 48)).filter(t => t.length > 20), ...loadFundamentals(root, cfg).map(f => f.slice(0, 48)).filter(t => t.length > 16)];
  const body = rawText.split('\n').filter(line => !own.some(t => line.includes(t))).join('\n'), proseBody = stripOwnerQuoteLines(body);
  const stems = s => new Set(topicTokens(s).filter(w => w.length >= 4 && !COMMON.has(w) && !QUERY_FILLER.has(w) && !/^\d+$/.test(w)).map(stemOf).filter(w => w.length >= 4));
  const chunks = proseBody.split(/\n\s*\n/).flatMap(par => (par.length > 600 ? par.split(/(?<=[.!?:])\s+/) : [par])).map(stems).filter(c => c.size);
  const sentences = splitDraftClauses(proseBody), literalSentences = proseBody.includes('```') ? splitDraftClauses(proseBody, {stripCodeBlocks: false}) : sentences;
  const df = new Map();
  for (const p of procs) for (const s of stems(`${p.title} ${p.when} ${p.body}`)) df.set(s, (df.get(s) || 0) + 1);
  const weight = s => Math.log(Math.max(procs.length + 1, 16) / (df.get(s) || 1));
  const proseCtx = hooks?.prepareProse?.({procs, proseBody, sentences, draftKind}) || null;
  const hits = [], perProc = new Map();

  SECRET_SHAPE_RE.lastIndex = 0;
  const sm = SECRET_SHAPE_RE.exec(rawText), secretKind = sm ? (sm[0].startsWith('-----BEGIN') ? 'private-key' : 'api-key') : ([].concat(cfg?.raw?.secretPatterns || []).some(pat => new RegExp(pat).test(rawText)) ? 'secret-pattern' : '');
  if (secretKind) {
    let keyProc = {id: 'secrets', file: ''}, keyLine = 'Never include API keys, tokens or private keys in outgoing text.';
    outerKey: for (const p of procs) for (const step of unwrapProcedureSteps(p.body)) if (KEY_RULE_RE.test(step)) { keyProc = p; keyLine = splitProseSentences(step).find(s => KEY_RULE_RE.test(s)) || step; break outerKey; }
    hits.push({p: keyProc, line: keyLine, distinct: [secretKind], rule: true, score: 20, hard: true});
  }
  for (const h of hooks?.extraRules?.({root, cfg, rawText, draftKind, procs}) || []) hits.push(h);
  for (const entry of [].concat(cfg?.raw?.before?.forbid || [])) {
    if (!entry?.pattern) continue;
    const kinds = Array.isArray(entry.kinds) && entry.kinds.length ? new Set(entry.kinds.map(k => String(k).toLowerCase())) : null;
    if (kinds && !kinds.has(draftKind)) continue;
    const re = new RegExp(entry.pattern, entry.flags || 'i');
    if (entry.raw ? re.test(rawText) : literalSentences.some(s => s.pos.some(c => re.test(c)))) hits.push({p: {id: entry.id || 'config', file: 'records/config.json'}, line: entry.rule || `Forbidden pattern: ${entry.pattern}`, distinct: [entry.label || entry.pattern], rule: true, score: 20, hard: true});
  }
  if (draftKind === 'public') {
    let semiProc = null, semiLine = '';
    outerSemi: for (const p of procs) for (const step of unwrapProcedureSteps(p.body)) if (SEMICOLON_RULE_RE.test(step)) { semiProc = p; semiLine = step; break outerSemi; }
    if (!semiProc && existsSync(join(root, 'AGENTS.md'))) for (const l of readFileSync(join(root, 'AGENTS.md'), 'utf8').split(/\r?\n/)) if (SEMICOLON_RULE_RE.test(l)) { semiProc = {id: 'public-words', file: 'AGENTS.md'}; semiLine = l.trim(); break; }
    if (semiProc && body.replace(/```[\s\S]*?```/g, ' ').replace(/`[^`]*`/g, ' ').replace(/https?:\/\/\S+/g, ' ').replace(/&(?:#\d+|#x[0-9a-f]+|[a-z]+);/gi, ' ').includes(';')) hits.push({p: semiProc, line: semiLine, distinct: ['semicolon'], rule: true, score: 20, hard: true});
  }
  const answeredDecisions = hooks?.beforeQuestions?.({proseBody, draftKind, decisions, wordsByCite, cfg, procs, hits}) || [];
  if (draftKind === 'message' || draftKind === 'owner' || draftKind === 'general') {
    const topics = Object.entries(cfg?.raw?.before?.theirs || THEIRS_ALONE).map(([, words]) => new RegExp([].concat(words).map(w => (/^\w/.test(w) ? `\\b${escRegex(w)}\\b` : escRegex(w))).join('|'), 'i'));
    const bare = draftQuestions(proseBody).filter(q => !topics.some(re => re.test(q.context)));
    if (bare.length) hits.push({p: {id: 'theirs-alone', file: ''}, line: THEIRS_ALONE_LINE, distinct: bare.slice(0, 2).map(q => clip(q.text, 90)), rule: true, score: 19, hard: true});
    const unbuilt = proseBody.match(UNBUILT_RE) || [];
    if (unbuilt.length) hits.push({p: {id: 'unbuilt-ideas', file: ''}, line: UNBUILT_LINE, distinct: unbuilt.slice(0, 2).map(t => clip(t.trim(), 90)), rule: true, score: 18});
    for (const r of cfg?.raw?.before?.never || []) {
      const said = (proseBody.match(new RegExp(`[^.\\n]*(?:${r.match})[^.\\n]*`, 'gi')) || []).filter(s => !r.except || !new RegExp(r.except, 'i').test(s));
      if (said.length) hits.push({p: {id: r.id, file: ''}, line: r.line, distinct: said.slice(0, 2).map(t => clip(t.trim(), 90)), rule: true, score: 19});
    }
  }

  for (const p of procs) {
    const scopes = procedureScopes(p), inScope = !scopes || scopes.has(draftKind);
    for (const line of unwrapProcedureSteps(p.body)) {
      if (line.length < 12) continue;
      const lineStems = [...stems(line)], litForbids = RULE_WORD_RE.test(line) ? extractLiteralForbids(line, scopes) : [];
      let shared = [], score = 0, broken = null;
      for (const chunk of chunks) { const here = lineStems.filter(s => chunk.has(s)), sum = here.reduce((a, s) => a + weight(s), 0); if (sum > score) { score = sum; shared = here.sort((a, b) => weight(b) - weight(a)); } }
      if (inScope && litForbids.length) { const matched = litForbids.filter(lf => (!lf.scopes || lf.scopes.has(draftKind)) && (!lf.context || lf.context.some(t => rawText.includes(t))) && literalSentences.some(s => s.pos.some(c => lf.re.test(c)))).map(lf => lf.literal); if (matched.length) broken = {score: 16, distinct: matched.slice(0, 4), literal: true}; }
      if (!broken && inScope && RULE_WORD_RE.test(line) && proseCtx) broken = proseCtx.matchStep(p, line, litForbids);
      const rule = Boolean(broken?.literal);
      if (!broken && (shared.length < 2 || score < BEFORE_HIT)) continue;
      const hit = {p, line, distinct: broken ? broken.distinct : shared.slice(0, 4), rule, score: broken ? Math.max(score, broken.score) : score, reminder: !rule && RULE_WORD_RE.test(line) && inScope, likely: Boolean(broken) && !rule};
      hits.push(hit); perProc.set(p, (perProc.get(p) || 0) + hit.score);
    }
  }
  const ACTION_RE = /\b(?:launch|start|begin|kick\s+off|resume|work\s+on|build|ship|submit|post|publish|packet|send)\w*/i, wordRe = t => new RegExp(`(^|[^\\p{L}\\p{N}])${escRegex(t)}([^\\p{L}\\p{N}]|$)`, 'iu');
  const allWork = loadWork(root, cfg).items.filter(w => isLiveWork(w, cfg)), tagCounts = new Map(), titleStemDf = new Map();
  for (const w of allWork) { for (const t of w.tags || []) tagCounts.set(t.toLowerCase(), (tagCounts.get(t.toLowerCase()) || 0) + 1); for (const k of stems(w.title)) titleStemDf.set(k, (titleStemDf.get(k) || 0) + 1); }
  for (const p of procs) for (const k of stems(`${p.title} ${p.when}`)) titleStemDf.set(k, (titleStemDf.get(k) || 0) + 1);
  const genericTagSet = new Set(['promise', 'parked', 'idea', 'running', 'queued', 'blocked', 'done', 'declined', ...(cfg.areas || []).map(a => a.toLowerCase()), ...(cfg.statuses || []).map(s => s.toLowerCase())]);
  for (const w of allWork.filter(w => w.status === 'parked')) {
    const uniqueNames = (w.tags || []).filter(t => { const l = String(t || '').toLowerCase(); return l && !genericTagSet.has(l) && (tagCounts.get(l) || 0) <= 1 && (/[-/]/.test(l) || l.length >= 8); });
    const coreTitle = w.title.split(/\s*[:(]\s*/)[0] || w.title, codeIds = coreTitle.match(/\b[A-Z]{2,}(?:-[A-Z0-9]+)+\b/g) || [];
    const allUniqueNames = [...new Set([...uniqueNames, ...codeIds])], keys = codeIds.length ? [] : [...stems(coreTitle)].filter(k => k.length >= 4 && !RULE_STOP.has(k));
    if (!allUniqueNames.length && keys.length < 2) continue;
    const needStems = keys.length >= 5 ? 3 : Math.min(2, keys.length), minDf = keys.length ? Math.min(...keys.map(k => titleStemDf.get(k) || 1)) : 1, rarest = keys.filter(k => (titleStemDf.get(k) || 1) <= minDf + 1);
    for (const s of sentences) {
      let matched = null;
      for (const c of s.pos) {
        const verb = ACTION_RE.exec(c); if (!verb) continue;
        const after = c.slice(verb.index), byName = allUniqueNames.filter(t => wordRe(t).test(after));
        if (byName.length) { matched = byName; break; }
        if (keys.length >= 2) { const have = stems(after), byStem = keys.filter(k => have.has(k)); if (byStem.length >= needStems && byStem.length / keys.length >= 0.50 && rarest.some(k => have.has(k))) { matched = byStem; break; } }
      }
      if (matched) { hits.push({p: {id: `parked:${w.id}`, file: w.file || ''}, line: `PARKED: ${w.title} waits: ${w.next || 'for what the person put before it'}.`, distinct: matched, rule: false, score: 10}); break; }
    }
  }
  const {stops: citeStops, paraphrases} = checkDraftCites(root, cfg, rawText, {kind: draftKind, date: opts.date || '', wordsData});
  for (const s of citeStops) hits.push({p: {id: 'cite', file: ''}, line: s.message, distinct: [s.cite || s.span || s.kind], rule: true, score: 25, hard: true, noOk: true});
  hits.sort((a, b) => Number(b.rule) - Number(a.rule) || b.score - a.score);
  const rules = hits.filter(h => h.rule), softRules = rules.filter(h => !h.noOk), reminders = hits.filter(h => h.reminder).sort((a, b) => Number(Boolean(b.likely)) - Number(Boolean(a.likely)) || b.score - a.score).slice(0, 3);
  const out = [], read = [...perProc].sort((a, b) => b[1] - a[1]).slice(0, 3).map(([p]) => p.file);
  if (hits.length) {
    out.push(`HOW WE DO IT (kind: ${draftKind}; procedure lines this draft touches; read whole: ${read.join(', ')}):`);
    for (const h of hits.slice(0, 12)) out.push(`  ${h.rule ? 'RULE ' : ''}[${h.p.id}] ${clip(h.line, 300)}   (on: ${h.distinct.join(', ')}; ${h.score.toFixed(1)})`);
    if (hits.length > 12) out.push(`  + ${hits.length - 12} more lines in those procedures`);
  } else out.push('HOW WE DO IT: no procedure line touches this draft. If it does something the project does often, the procedure is missing: write it.');
  const decidedMeta = decisions.length ? findDecisions(root, cfg, proseBody, {decisions, wordsByCite, narrow: true, narrowLimit: 6, withMeta: true}) : [], decided = decidedMeta.map(x => x.d);
  noteShownLater(root, cfg, decided.slice(0, 6).map(d => d.id));
  if (decided.length) {
    out.push("DECIDED (the person's live decisions it touches: the draft must agree with each):");
    for (const d of decided.slice(0, 6)) {
      const q = /^> ?(.+)$/m.exec(d.body)?.[1] || '';
      out.push(`- ${d.title} [${[d.id, ...[attribution(d, wordsByCite)].filter(Boolean), ...(decisionDate(d) ? [decisionDate(d)] : [])].join(', ')}]${q ? `\n    ${clip(q, 180)}` : ''}`);
    }
  }
  const settled = [];
  if (standing.length) {
    const facts = standing.map(f => ({f, keys: settledKeys(f.title)}));
    for (const line of rawText.split('\n')) { const have = new Set(settledKeys(line)); for (const {f, keys} of facts) if (touches(keys, have) && !settled.includes(f.title)) settled.push(f.title); }
  }
  if (settled.length) out.push('SETTLED (state as fact, never doubt):', ...settled.slice(0, 5).map(t => `- ${t}`));
  const read3 = [...new Set(softRules.map(h => h.p.file).filter(Boolean))].join(', '), ruleOut = [...citeStops.map(s => s.message), ...hits.filter(h => h.noOk && h.p.id !== 'cite').map(h => `  RULE [${h.p.id}] ${clip(h.line, 300)}`)];
  if (softRules.length) {
    ruleOut.push(`RULES BROKEN${read3 ? ` (read whole: ${read3})` : ''}:`);
    for (const h of softRules.slice(0, 8)) ruleOut.push(`  RULE [${h.p.id}] ${clip(h.line, 300)}   (on: ${h.distinct.join(', ')}; ${h.score.toFixed(1)})`);
    const contradicted = [...answeredDecisions], seenC = new Set(contradicted.map(d => d.id));
    if (proseCtx) for (const d of decided) if (!seenC.has(d.id) && proseCtx.matchStep({title: d.title, when: ''}, d.title, [])) { seenC.add(d.id); contradicted.push(d); }
    if (contradicted.length) ruleOut.push('DECISIONS CONTRADICTED:', ...contradicted.slice(0, 3).map(d => `- ${clip(d.title, 220)} [${d.id}]`));
  }
  const reminderOut = opts.hooks?.formatReminders ? opts.hooks.formatReminders({root, cfg, rawText, draftKind, procs, reminders, decidedMeta, wordsByCite}) : reminders.map(h => `  ${h.likely ? 'MAY BREAK ' : ''}[${h.p.id}] ${clip(h.line, h.likely ? 300 : 160)}${h.likely ? `   (on: ${h.distinct.join(', ')})` : ''}`);
  const parkedOut = hits.filter(h => String(h.p.id).startsWith('parked:')).slice(0, 3).map(h => `  ${clip(h.line, 220)}`);
  return {out, rules, hits, decided, ruleOut, reminderOut, parkedOut, draftKind, citeStops, paraphrases, askReminders: unrecordedAskReminders(allWork, proseBody, draftKind), noDecidedOut: formatNoDecided(decided)};
}

function readDraftWithPaths(root, rest) {
  if (!rest.length || (rest.length === 1 && rest[0] === '-')) return {text: process.stdin.isTTY ? '' : readFileSync(0, 'utf8'), paths: []};
  const paths = rest.map(a => [resolve(process.cwd(), a), resolve(root, a)].find(p => existsSync(p) && statSync(p).isFile()));
  return paths.every(Boolean) ? {text: paths.map(p => readFileSync(p, 'utf8')).join('\n'), paths} : {text: rest.join(' '), paths: []};
}
const readDraft = (root, rest) => readDraftWithPaths(root, rest).text;

export function cmdBefore(root, cfg, flags, rest, hooks = null) {
  if (flags.stamped !== undefined) {
    const text = readDraft(root, flags.stamped === true ? rest : [flags.stamped, ...rest]);
    if (isStamped(root, text)) { console.log('checked'); return; }
    console.log('not checked: run `recollector before <this file>` and obey what it prints, then send it'); process.exitCode = 4; return;
  }
  for (const l of hooks?.beforeTopLines?.(root, cfg) || []) console.log(l);
  const {text, paths} = readDraftWithPaths(root, rest);
  if (!text.trim()) fail('usage: recollector before <draft file...|-|text> [--kind KIND] [--ok "<why it obeys the rules it prints>"] [--show]');
  const {out, rules, ruleOut, reminderOut, parkedOut, citeStops, paraphrases, askReminders, noDecidedOut} = beforeReport(root, cfg, text, {paths, kind: optionText(flags.kind), hooks});
  const hardRules = rules.filter(r => r.noOk), softRules = rules.filter(r => !r.noOk);
  for (const p of proceduresOn(root, cfg, text)) console.log(printProcedure(p, root, cfg) + '\n');
  if (flags.show) { console.log(out.join('\n')); for (const s of citeStops) console.log(s.message); if (flags.ok === undefined) for (const l of [...paraphrases, ...askReminders]) console.log(l); }
  else {
    if (flags.ok === undefined && ruleOut.length) console.log(ruleOut.join('\n')); else if (hardRules.length) console.log(ruleOut.filter(l => citeStops.some(s => s.message === l) || l.startsWith('  RULE [') && hardRules.some(h => l.includes(`[${h.p.id}]`))).join('\n'));
    if (flags.ok === undefined) for (const l of [...paraphrases, ...askReminders]) console.log(l);
    if (noDecidedOut.length) console.log(noDecidedOut.join('\n'));
    if (reminderOut.length && (!rules.length || flags.ok !== undefined)) console.log(`REMINDERS (non-blocking):\n${reminderOut.join('\n')}`);
    if (parkedOut.length) console.log(`PARKED (this draft starts work that waits):\n${parkedOut.join('\n')}`);
  }
  if (hardRules.length) { logStop(root, rules); console.log(`STOP: fix the ${hardRules.length} stop(s) above (--ok does not clear them).`); process.exitCode = 3; return; }
  if (softRules.length && flags.ok === undefined) { logStop(root, softRules); console.log(`STOP: the draft breaks ${softRules.length} RULE line(s) above. Change the draft to obey each one. If it already obeys them, rerun with --ok "<why>".`); process.exitCode = 3; return; }
  const waived = flags.ok !== undefined && softRules.length ? ` [rules: ${[...new Set(softRules.map(h => h.p.id))].join(',')}]` : '';
  stampDraft(root, text, flags.ok === undefined ? '' : `ok: ${flags.ok}${waived}`);
  console.log(`PASS (stamped ${draftHash(text).slice(0, 10)}): send it as checked. Anything you change after this goes through before again.`);
}
