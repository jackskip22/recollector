#!/usr/bin/env node
// recollector.mjs: minimal zero-dependency record tool for agent leads (Node 22, MIT).
// Three structured docs read in pieces (intent, open work, procedures), one short HANDOFF.md
// read whole outside the tool, plus an optional Git-plumbing team mail add-on.
//
import {execFileSync} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, rmdirSync, statSync, unlinkSync, writeFileSync} from 'node:fs';
import {basename, dirname, join, relative, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';

export const DEFAULT_STATUSES = [
  'running',
  'waiting on the owner',
  'blocked',
  'queued',
  'done',
  'declined',
  'parked',
];
const CLOSED_STATUSES = new Set(['done', 'declined', 'superseded']);
const INACTIVE_INTENT = new Set(['superseded', 'expired']);
const CLOCK_GRACE_MS = 5 * 60 * 1000;

const STATUS_ALIASES = new Map([
  ['waiting', 'waiting on the owner'],
  ['waiting-owner', 'waiting on the owner'],
  ['waiting_owner', 'waiting on the owner'],
  ['waiting-on-the-owner', 'waiting on the owner'],
  ['waiting on owner', 'waiting on the owner'],
  ['closed', 'done'],
]);

export const INTENT_KEY_ORDER = [
  'id', 'title', 'area', 'kind', 'status', 'since', 'updated',
  'owner_decision', 'status_inferred', 'words', 'supersedes', 'superseded_by',
  'tags', 'view', 'section', 'order',
];

export const WORK_KEY_ORDER = [
  'id', 'title', 'area', 'status', 'holder', 'where', 'next', 'done_when',
  'updated', 'status_inferred', 'tags', 'view', 'section', 'order', 'branches',
];

export const PROCEDURE_KEY_ORDER = [
  'id', 'title', 'when', 'updated', 'words', 'tags', 'section', 'order',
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

export function loadConfig(root) {
  const configPath = join(root, 'records', 'config.json');
  let raw = {};
  const hasConfig = existsSync(configPath);
  if (hasConfig) {
    try { raw = JSON.parse(readFileSync(configPath, 'utf8').replace(/^\uFEFF/, '')); }
    catch (err) { fail(`invalid JSON in ${configPath}: ${err.message}`); }
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) fail('records/config.json must be a JSON object');
  }
  const timezone = raw.timezone || systemTimezone();
  try { new Intl.DateTimeFormat('en', {timeZone: timezone}); }
  catch { fail(`invalid IANA timezone: ${timezone}`); }
  const areas = Array.isArray(raw.areas) && raw.areas.length ? raw.areas : ['general'];
  const statuses = Array.isArray(raw.statuses) && raw.statuses.length ? raw.statuses : DEFAULT_STATUSES;
  const views = Array.isArray(raw.views) ? raw.views : [
    {id: 'intent', type: 'intent', path: 'docs/intent.md', title: 'Intent', intro: 'Standing intent: verbatim quotes with minimal notes.', sections: []},
    {id: 'open-work', type: 'work', path: 'docs/open-work.md', title: 'Open work', intro: 'Live work items.', sections: []},
    {id: 'procedures', type: 'procedures', path: 'docs/procedures.md', title: 'Procedures', intro: 'Step-by-step recipes followed before an action.', sections: []},
  ];
  const logs = Array.isArray(raw.logs) ? raw.logs : [];
  const mail = raw.mail && raw.mail.enabled === true
    ? {
        enabled: true,
        branch: 'mail',
        remote: 'origin',
        folder: 'mail',
        alarmFraction: 0.25,
        alarmMaxFiles: 20,
        ...raw.mail,
      }
    : (raw.mail || null);
  return {
    recordsDir: repoPath(raw.recordsDir || 'records'),
    timezone,
    tzLabel: raw.tzLabel || defaultTzLabel(timezone),
    areas,
    statuses,
    views: views.map(view => ({...view, path: repoPath(view.path)})),
    logs: logs.map(log => log?.path ? {...log, path: repoPath(log.path)} : log),
    mail,
    handoff: repoPath(raw.handoff || 'HANDOFF.md'),
    mainBranches: Array.isArray(raw.mainBranches) ? raw.mainBranches.map(String) : [],
    looseAfterHours: Number.isFinite(Number(raw.looseAfterHours)) ? Number(raw.looseAfterHours) : 24,
    inputs: Array.isArray(raw.inputs) ? raw.inputs.filter(i => i && (typeof i === 'string' || i.dir)) : [],
    inputsWithinDays: Number.isFinite(Number(raw.inputsWithinDays)) ? Number(raw.inputsWithinDays) : 3,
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

function getTzOffsetMs(timeZone, refDate = new Date()) {
  const p = getClockParts(refDate, timeZone);
  const asUtc = Date.UTC(
    Number(p.year), Number(p.month) - 1, Number(p.day),
    Number(p.hour), Number(p.minute), Number(p.second),
  );
  return asUtc - Math.floor(refDate.getTime() / 1000) * 1000;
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

export function slugify(text, maxLen = 64) {
  const s = Array.from(String(text || '').normalize('NFC')
    .toLowerCase()
    .replace(/['"`’]/g, '')
    .replace(/[^\p{L}\p{M}\p{N}]+/gu, '-')
    .replace(/^-+|-+$/g, ''))
    .slice(0, maxLen).join('').replace(/-+$/g, '');
  return s || 'record';
}

// ── Front matter parser and serializer (zero dependency) ─────────────────────

export function parseFrontMatter(text) {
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
  return STATUS_ALIASES.get(lower) || cfg?.statuses.find(s => s.toLowerCase() === lower) || text;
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
        cur = {id: line.slice(3).trim(), date, time: '', tags: [], source: '', context: '', quoteLines: [], quote: '', file: rel, line: i + 1};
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
        if (line.startsWith('context:')) { cur.context = line.slice(8).trim(); continue; }
        if (!line.trim()) continue;
      }
      if (line.startsWith('>')) cur.quoteLines.push(line.replace(/^> ?/, ''));
      else if (cur.quoteLines.length > 0 && line.trim()) cur.quoteLines.push(line);
    }
    flush();
    byDay.set(date, {date, file: rel, meta, entries});
  }
  return {byDay, byCite, allEntries, parseErrors};
}

export function loadIntent(root, cfg) {
  const dir = join(root, cfg.recordsDir, 'intent');
  const items = [];
  const byId = new Map();
  const parseErrors = [];
  const prefixParts = cfg.recordsDir.split('/').filter(Boolean).length + 1;
  const defView = defaultIntentViewId(cfg);

  for (const file of listMarkdownFiles(dir)) {
    const rel = posix(relative(root, file));
    const parts = rel.split('/');
    const expectedArea = parts.length > prefixParts + 1 ? parts[prefixParts] : 'general';
    const expectedSlug = (parts.slice(prefixParts + 1).join('/') || basename(file)).replace(/\.md$/, '');
    const expectedId = `${expectedArea}/${expectedSlug}`;
    const {meta, body, error} = parseFrontMatter(readFileSync(file, 'utf8'));
    if (error) { parseErrors.push({file: rel, error}); continue; }
    const entry = {
      file: rel,
      absPath: file,
      expectedArea,
      expectedId,
      id: meta.id || expectedId,
      title: meta.title || '',
      area: meta.area || expectedArea,
      kind: meta.kind || 'intent',
      status: meta.status || 'live',
      since: meta.since || '',
      updated: meta.updated || '',
      owner_decision: meta.owner_decision || '',
      status_inferred: meta.status_inferred === 'true',
      words: parseList(meta.words),
      supersedes: parseList(meta.supersedes),
      superseded_by: meta.superseded_by || '',
      tags: parseList(meta.tags),
      view: meta.view || defView,
      section: meta.section || '',
      order: meta.order !== undefined ? Number(meta.order) : 999999,
      meta,
      body,
    };
    items.push(entry);
    byId.set(entry.id, entry);
  }
  return {items, byId, parseErrors};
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
    const {meta, body, error} = parseFrontMatter(readFileSync(file, 'utf8'));
    if (error) { parseErrors.push({file: rel, error}); continue; }
    const entry = {
      file: rel,
      absPath: file,
      expectedId,
      id: meta.id || expectedId,
      title: meta.title || '',
      area: meta.area || cfg.areas[0] || 'general',
      status: meta.status || 'running',
      holder: meta.holder || '',
      where: meta.where || '',
      next: meta.next || '',
      done_when: meta.done_when || '',
      updated: meta.updated || '',
      status_inferred: meta.status_inferred === 'true',
      tags: parseList(meta.tags),
      view: meta.view || defView,
      section: meta.section || '',
      order: meta.order !== undefined ? Number(meta.order) : 999999,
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
    const {meta, body, error} = parseFrontMatter(readFileSync(file, 'utf8'));
    if (error) { parseErrors.push({file: rel, error}); continue; }
    const entry = {
      file: rel,
      absPath: file,
      expectedId,
      id: meta.id || expectedId,
      title: meta.title || '',
      when: meta.when || '',
      updated: meta.updated || '',
      words: parseList(meta.words),
      tags: parseList(meta.tags),
      section: meta.section || '',
      order: meta.order !== undefined ? Number(meta.order) : 999999,
      meta,
      body,
    };
    items.push(entry);
    byId.set(entry.id, entry);
  }
  return {items, byId, parseErrors};
}

function defaultIntentViewId(cfg) {
  const v = cfg.views.find(x => x.type === 'intent');
  return v ? v.id : 'intent';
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
const WORD_FLAGS = new Set(['tags', 'context', 'source', 'help', 'root', ...TIME_FLAGS]);
const BRIEF_FLAGS = new Set(['all', 'limit', 'full', 'help', 'root']);
const BOOL_FLAGS = new Set(['all', 'full', 'strict', 'check', 'update', 'help', 'mail', 'config']);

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
- Records: \`records/\` (\`words/\`, \`intent/\`, \`work/\`, \`procedures/\`)
- Rendered docs: \`docs/intent.md\`, \`docs/open-work.md\`, \`docs/procedures.md\`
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
    "- Before a task, run `recollector brief <the task>` and follow what it prints. Before you ask the user anything, run `recollector ask <your question>`, and if they already answered, use that answer.",
    "- When the user says something that matters, record their exact words (`word`), what it decides (`intent`) and anything to do (`item`, with who does it and when it is done). Treat ideas and findings from anywhere, other agents and reports included, the same way: work, a note, or a recorded decision not to, with the reason.",
    "- When something goes wrong, fix the how-to it came from (`procedure`) so it does not happen again.",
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
  mkdirSync(join(recDir, 'intent', 'general'), {recursive: true});
  mkdirSync(join(recDir, 'work'), {recursive: true});
  mkdirSync(join(recDir, 'procedures'), {recursive: true});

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
  const claudePath = join(root, 'CLAUDE.md');
  if (!existsSync(claudePath)) { writeFileSync(claudePath, '@AGENTS.md\n'); console.log('  CLAUDE.md: created (imports AGENTS.md)'); }
  else console.log('  CLAUDE.md: kept existing');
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

function isLiveIntent(record) {
  return !INACTIVE_INTENT.has(record.status);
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
  const candidates = [];

  for (const p of loadProcedures(root, cfg).items) {
    candidates.push({...p, kind: 'procedure', label: 'PROCEDURE', date: p.updated.slice(0, 10)});
  }
  for (const d of loadIntent(root, cfg).items) {
    const live = isLiveIntent(d);
    if (!includeAll && !live) continue;
    const kind = d.kind === 'principle' ? 'PRINCIPLE' : d.kind === 'declined' ? 'DECLINED' : 'INTENT';
    candidates.push({
      ...d,
      kind: 'intent',
      label: kind === 'DECLINED' && live ? kind : `${kind} ${d.status}`,
      tags: [...d.tags, d.area, d.kind],
      date: d.since || d.updated.slice(0, 10),
    });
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
  for (const w of loadWords(root, cfg).allEntries) {
    candidates.push({...w, id: w.cite, kind: 'words', label: 'WORDS', body: [w.context, w.quote].join('\n')});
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
  const ranked = exactCount ? matches.filter(match => match.matched === terms.length) : matches;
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
    if (kind === 'words') summary = `"${clip(quote, 95)}"`;
    if (kind === 'procedure' && when) summary += ` — when: ${clip(when, 65)}`;
    if (kind === 'work') summary += `${holder ? ` [${holder}]` : ''}${next ? ` — next: ${clip(next, 55)}` : ''}`;

    if (full) {
      console.log(`\n${heading} — ${file}`);
      if (when) console.log(`  when: ${when}`);
      console.log(`  ${summary}`);
    } else {
      console.log(clip(`${heading}: ${summary}`, 142));
    }
    if ((full || candidate === firstProcedure) && body.trim() && body.trim() !== summary) {
      console.log('  ' + body.trim().split('\n').join('\n  '));
    }
  }
}

// ── Command: now ─────────────────────────────────────────────────────────────

function primaryHolder(holder) {
  const first = String(holder || '').trim().split(/[;,(]/)[0].trim();
  return clip(first, 24) || 'unassigned';
}

// Loose ends: the work that gets left behind. Running work nobody touched for `looseAfterHours`, a branch named on an
// item that no main branch contains, and the owner's words of the last day that no record cites. Each is a line to act
// on the same turn: move the work, merge the branch, or record what the words decide. Nothing refuses.
export function looseEnds(root, cfg, now, items, words) {
  const ends = [];
  const hours = Number(cfg.looseAfterHours ?? 24);
  for (const w of items) {
    if (!['running', 'blocked', 'open'].includes(w.status)) continue;
    const at = parseTimestamp(w.updated, now.offsetMs, cfg.timezone);
    if (!at?.hasTime) continue;
    const idle = Math.floor((now.epochMs - at.epochMs) / 3600000);
    if (idle >= hours) ends.push({kind: 'untouched', idle, text: `untouched ${idle}h: ${w.id} [${primaryHolder(w.holder) || 'no holder'}]`});
  }
  ends.sort((a, b) => b.idle - a.idle);
  const mains = Array.isArray(cfg.mainBranches) ? cfg.mainBranches : [];
  if (mains.length) {
    const git = args => { try { return execFileSync('git', ['-C', root, ...args], {encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore']}).trim(); } catch { return null; } };
    const tip = name => git(['rev-parse', '--verify', '-q', `refs/remotes/origin/${name}^{commit}`]) || git(['rev-parse', '--verify', '-q', `refs/heads/${name}^{commit}`]);
    const mainTips = mains.map(tip).filter(Boolean);
    if (mainTips.length < mains.length) ends.push({kind: 'unmerged', text: `not checked: main branch missing here (git fetch origin ${mains.join(' ')})`});
    const seen = new Set();
    const missing = [];
    for (const w of items) {
      if (CLOSED_STATUSES.has(w.status) || w.status === 'parked') continue;
      for (const branch of parseList(w.meta?.branches)) {
        if (seen.has(branch)) continue;
        seen.add(branch);
        const sha = tip(branch);
        if (!mainTips.length) continue;
        if (!sha) { missing.push(branch); continue; }
        const merged = mainTips.some(m => git(['merge-base', '--is-ancestor', sha, m]) !== null);
        if (!merged) ends.push({kind: 'unmerged', text: `unmerged: ${branch} (${w.id}, ${w.status})`});
      }
    }
    if (missing.length) ends.push({kind: 'unmerged', text: `not checked: ${missing.length} named branch${missing.length === 1 ? '' : 'es'} not fetched here (git fetch origin <branch> for each, e.g. ${missing[0]})`});
  }
  const cited = new Set();
  const scan = dir => { if (existsSync(dir)) for (const f of listMarkdownFiles(dir)) for (const m of readFileSync(f, 'utf8').matchAll(/\d{4}-\d{2}-\d{2}#w-[0-9a-z-]+/g)) cited.add(m[0]); };
  for (const sub of ['work', 'intent', 'procedures']) scan(join(root, cfg.recordsDir, sub));
  const lastDay = words.length ? words[0].date : '';
  const uncited = words.filter(w => w.date === lastDay && !cited.has(w.cite));
  for (const w of uncited) ends.push({kind: 'uncited', text: `uncited word ${w.time || w.date}: "${w.quote}"`});
  // Inputs nobody assessed: a return or report filed in the last `inputsWithinDays` days (its folder name ends in the
  // date, YYYYMMDD) that no work item or intent record names. Its ideas become work, a note on an item, or a decline with
  // its reason. Folders are listed from git as well, so a sparse checkout still sees them.
  const inputs = Array.isArray(cfg.inputs) ? cfg.inputs : [];
  if (inputs.length) {
    const days = Number(cfg.inputsWithinDays ?? 3);
    let records = '';
    for (const sub of ['work', 'intent']) {
      const dir = join(root, cfg.recordsDir, sub);
      if (existsSync(dir)) for (const f of listMarkdownFiles(dir)) records += readFileSync(f, 'utf8') + '\n';
    }
    const dayNumber = s => Date.UTC(Number(s.slice(0, 4)), Number(s.slice(4, 6)) - 1, Number(s.slice(6, 8))) / 86400000;
    const today = dayNumber(now.compactDate);
    for (const input of inputs) {
      const dir = String(input.dir || input).replace(/\/+$/, '');
      const label = input.label || 'input';
      const names = new Set();
      if (existsSync(join(root, dir))) for (const d of readdirSync(join(root, dir), {withFileTypes: true})) if (d.isDirectory()) names.add(d.name);
      try {
        const listed = execFileSync('git', ['-C', root, 'ls-tree', '--name-only', 'HEAD', `${dir}/`], {encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore']});
        for (const line of listed.split('\n')) if (line.trim()) names.add(line.trim().split('/').pop());
      } catch {}
      for (const name of [...names].sort()) {
        const m = /(20\d{6})(?!.*20\d{6})/.exec(name);
        if (!m || today - dayNumber(m[1]) > days || records.includes(name)) continue;
        ends.push({kind: 'unassessed', text: `unassessed ${label}: ${dir}/${name} (no work item or intent names it: make its ideas work, a note or a decline)`});
      }
    }
  }
  // Parked without the user's word: a parked item whose record cites none of the user's words. Only the user's parks are deliberate.
  const parked = items.filter(w => w.status === 'parked' && !/\d{4}-\d{2}-\d{2}#w-|\bw-\d{8}-\d+/.test(`${w.body || ''}\n${Object.values(w.meta || {}).join('\n')}`));
  if (parked.length) ends.push({kind: 'parked', text: `parked without the user's word: ${parked.length} item${parked.length === 1 ? '' : 's'} (bring each back, or cite the word that parked it), e.g. ${parked.slice(0, 3).map(w => w.id).join(', ')}`});
  return ends;
}

// ask: before asking the user anything, print what they already said about it. Every word that holds all the terms,
// newest first, then the live intent that names them. If this prints the answer, use it and don't ask.
function cmdAsk(root, cfg, flags, rest) {
  const terms = rest.join(' ').toLowerCase().split(/\s+/).filter(Boolean);
  if (!terms.length) fail('ask needs words: recollector ask <what you would ask the user>');
  const {allEntries} = loadWords(root, cfg);
  const hit = s => { const l = String(s || '').toLowerCase(); return terms.every(t => l.includes(t)); };
  const words = allEntries.filter(w => hit(`${w.quote}\n${w.context}`)).sort((a, b) => `${b.date} ${b.time}`.localeCompare(`${a.date} ${a.time}`));
  const limit = Number(flags.limit) || 12;
  console.log(`THE USER'S WORDS holding "${terms.join(' ')}" (${words.length}):`);
  if (!words.length) console.log('  (none: the user has not said it, so asking is fine)');
  for (const w of words.slice(0, limit)) console.log(`- ${w.cite} ${w.time || w.date}: "${clip(w.quote.replace(/\s+/g, ' '), 220)}"`);
  const dir = join(root, cfg.recordsDir, 'intent');
  const intents = [];
  if (existsSync(dir)) for (const f of listMarkdownFiles(dir)) { const s = readFileSync(f, 'utf8'); if (/^status: live$/m.test(s) && hit(s)) intents.push(posix(relative(root, f))); }
  console.log(`LIVE INTENT naming it (${intents.length}):`);
  for (const f of intents.slice(0, limit)) console.log(`- ${f}`);
}

async function cmdNow(root, cfg, flags) {
  const now = nowInZone(cfg);
  const full = Boolean(flags.full);
  const days = flags.days === undefined ? 2 : Number(flags.days);
  if (!Number.isInteger(days) || days < 1) fail('--days must be a positive integer');

  if (cfg.mail?.enabled) {
    try {
      const {checkMailAlerts, formatMailAlerts} = await import('./mail.mjs');
      const {alerts} = checkMailAlerts(root, cfg.mail, {fetch: true});
      for (const line of formatMailAlerts(alerts)) console.log(line);
    } catch { /* The record view is available even when the mail branch is offline. */ }
  }

  const principles = loadIntent(root, cfg).items.filter(d => isLiveIntent(d) && d.kind === 'principle')
    .sort((a, b) => a.order - b.order || a.id.localeCompare(b.id));
  const byStatus = Map.groupBy(loadWork(root, cfg).items.filter(w => isLiveWork(w, cfg)), w => w.status);
  const waiting = byStatus.get('waiting on the owner') || [];
  const blocked = byStatus.get('blocked') || [];
  const running = byStatus.get('running') || [];
  const byHolder = [...Map.groupBy(running, w => primaryHolder(w.holder))]
    .sort((a, b) => b[1].length - a[1].length || a[0].localeCompare(b[0]));

  const {byDay} = loadWords(root, cfg);
  const recentDates = [...byDay.keys()].sort().reverse().slice(0, days);
  const recentWords = recentDates.flatMap(date => byDay.get(date).entries.toReversed());
  const printList = (title, items, cap, format) => {
    console.log(`${title} (${items.length}):`);
    if (!items.length) console.log('  (none)');
    for (const item of items.slice(0, full ? items.length : cap)) console.log(clip(format(item), 120));
    if (!full && items.length > cap) console.log(`  ... (+${items.length - cap} more, recollector now --full)`);
  };
  const task = w => `${w.title}${w.next ? ` -> ${w.next}` : ''}`;

  console.log(`recollector now — ${now.stamp}`);
  // The handoff first: after a compaction this one command gives the state and the live list (config `handoff`).
  const handoffPath = join(root, cfg.handoff);
  if (existsSync(handoffPath)) {
    const lines = readFileSync(handoffPath, 'utf8').trimEnd().split('\n');
    console.log(`HANDOFF (${cfg.handoff}, read whole):`);
    for (const line of lines.slice(0, 150)) console.log(`  ${line}`);
    if (lines.length > 150) console.log(`  ... (${lines.length - 150} more lines in ${cfg.handoff})`);
  }
  if (principles.length) printList('PRINCIPLES', principles, 2, p => `- ${p.id}: ${p.title}`);
  printList('WAITING ON THE OWNER', waiting, 2, w => `- ${w.id}: ${task(w)}`);
  printList('BLOCKED', blocked, 2, w => `- ${w.id} [${primaryHolder(w.holder)}]: ${task(w)}`);
  const ends = looseEnds(root, cfg, now, loadWork(root, cfg).items, recentWords);
  // Every kind shows its first few, so a long list of one kind never hides another.
  const order = {uncited: 0, unassessed: 1, parked: 2, unmerged: 3, untouched: 4};
  ends.sort((a, b) => order[a.kind] - order[b.kind]);
  if (ends.length) {
    const each = full ? Infinity : 1;
    console.log(`LOOSE ENDS (move, merge or record each one this turn) (${ends.length}):`);
    for (const kind of Object.keys(order)) {
      const mine = ends.filter(e => e.kind === kind);
      for (const e of mine.slice(0, each)) console.log(`- ${e.text}`);
      if (mine.length > each) console.log(`  ... (+${mine.length - each} more ${kind}, recollector now --full)`);
    }
  }

  if (full) {
    console.log(`RUNNING BY HOLDER (${running.length} across ${byHolder.length} holders):`);
    if (!byHolder.length) console.log('  (none)');
    for (const [holder, tasks] of byHolder) printList(holder, tasks, tasks.length, w => `- ${w.id}: ${task(w)}`);
  } else {
    printList('RUNNING BY HOLDER', byHolder, 5, ([holder, tasks]) => {
      const titles = tasks.slice(0, 3).map(w => clip(w.title, 28)).join(' / ');
      return `- ${holder} (${tasks.length}): ${titles}${tasks.length > 3 ? ` (+${tasks.length - 3})` : ''}`;
    });
  }

  for (const status of ['waiting on the owner', 'blocked', 'running']) byStatus.delete(status);
  if (full) {
    for (const [status, tasks] of byStatus) printList(status, tasks, tasks.length, w => `- ${w.id}: ${task(w)}`);
  } else if (byStatus.size) {
    printList('OTHER WORK', [...byStatus], 3, ([status, tasks]) =>
      `- ${status} (${tasks.length}): ${tasks.slice(0, 3).map(w => clip(w.title, 28)).join(' / ')}`);
  }
  printList(`OWNER WORDS (${recentDates.join(', ') || 'none'})`, recentWords, 3, w =>
    `- ${w.time || w.date}${w.tags.length ? ` [${w.tags.slice(0, 3).join(', ')}]` : ''}: "${w.quote}"`);
}

// ── Command: word ────────────────────────────────────────────────────────────

function cmdWord(root, cfg, flags, pos) {
  rejectInventedTimeFlags(flags);
  let text = pos.join(' ').trim();
  if ((!text || text === '-') && !process.stdin.isTTY) text = readFileSync(0, 'utf8').trim();
  if (!text) fail('usage: recollector word <quote>');

  const now = nowInZone(cfg);
  const dir = join(root, cfg.recordsDir, 'words');
  mkdirSync(dir, {recursive: true});
  const file = join(dir, `${now.dateStr}.md`);

  const existing = existsSync(file)
    ? readFileSync(file, 'utf8').replace(/\r\n/g, '\n')
    : `---\ndate: ${now.dateStr}\n---\n\n# Owner words, ${now.dateStr}\n`;

  const idRe = new RegExp(`^## w-${now.compactDate}-(\\d+)`, 'gm');
  let maxSeq = 0, m;
  while ((m = idRe.exec(existing))) maxSeq = Math.max(maxSeq, Number(m[1]));
  const id = `w-${now.compactDate}-${String(maxSeq + 1).padStart(2, '0')}`;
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
  blockLines.push('');
  for (const line of text.replace(/\r\n/g, '\n').split('\n')) blockLines.push(line ? `> ${line}` : '>');
  blockLines.push('');

  writeFileAtomic(file, existing.replace(/\n*$/, '\n') + blockLines.join('\n'));
  console.log(`recorded ${cite} in ${cfg.recordsDir}/words/${now.dateStr}.md (${now.stamp})`);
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
    if (!byCite.has(id)) console.warn(`Warning: cited words entry does not exist: ${id}`);
  }
  return byCite;
}

function cmdIntent(root, cfg, flags, hooks) {
  rejectInventedTimeFlags(flags);
  const now = nowInZone(cfg);

  if (flags.expire) {
    const targetId = String(flags.expire).trim();
    const entry = loadIntent(root, cfg).byId.get(targetId);
    if (!entry) fail(`intent entry not found: ${targetId}`);
    noteClock(now, cfg, entry.updated, targetId);
    entry.meta.status = 'expired';
    entry.meta.updated = now.stamp;
    delete entry.meta.status_inferred;
    let body = entry.body;
    if (flags.reason) body = `${body.trim()}\n\nExpired (${now.stamp}): ${flags.reason}\n`;
    writeFileAtomic(entry.absPath, serializeFrontMatter(entry.meta, body, INTENT_KEY_ORDER));
    console.log(`expired intent ${targetId} (${now.stamp})`);
    return;
  }

  const requestedName = optionText(flags.name);
  const fullId = flags.update && requestedName.includes('/') ? requestedName : '';
  const existing = fullId ? loadIntent(root, cfg).byId.get(fullId) : null;
  if (fullId && !existing) fail(`intent entry not found: ${fullId}`);
  const area = optionText(flags.area) || existing?.area || cfg.areas[0] || 'general';
  const areaPath = slugify(area);
  const dir = join(root, cfg.recordsDir, 'intent', areaPath);
  const requestedTitle = optionText(flags.title);
  if (!requestedTitle && !(flags.update && requestedName)) fail('--title is required');
  const slug = recordSlug(dir, requestedName, requestedTitle, flags.update);
  const id = existing?.id || `${areaPath}/${slug}`;
  const filePath = existing?.absPath || join(dir, `${slug}.md`);
  let entry = existing;
  if (!entry && existsSync(filePath)) {
    if (!flags.update) fail(`intent entry already exists: ${id} (use --update to edit it)`);
    entry = parseFrontMatter(readFileSync(filePath, 'utf8'));
    if (entry.error) fail(`${id}: ${entry.error}`);
  }
  const title = requestedTitle || entry?.meta.title;
  if (!title) fail('--title is required');
  const kind = optionText(flags.kind) || entry?.meta.kind || 'intent';
  const status = optionText(flags.status) || entry?.meta.status || 'live';
  const since = optionText(flags.since) || (entry ? entry.meta.since || '' : now.dateStr);
  if (flags.since !== undefined && (!isValidYmd(since) || since > now.dateStr)) {
    fail(`Refused: --since is invalid or ahead of the clock (${now.dateStr})`);
  }
  const wordCites = parseList(flags.words);
  const byCite = citedWords(root, cfg, wordCites);
  const supersedes = parseList(flags.supersedes);
  const oldEntries = supersedes.length ? loadIntent(root, cfg).byId : new Map();
  const oldIds = parseList(entry?.meta.supersedes);
  const replacements = [];
  for (const oldId of supersedes) {
    const old = oldEntries.get(oldId);
    if (oldId === id || INACTIVE_INTENT.has(status) || (old && (INACTIVE_INTENT.has(old.status) || old.superseded_by))) {
      if (!oldIds.includes(oldId)) console.warn(`Warning: cannot supersede ${oldId}${old?.superseded_by ? ` (superseded by ${old.superseded_by})` : ''}`);
      continue;
    }
    oldIds.push(oldId);
    if (old) replacements.push(old);
    else console.warn(`Warning: --supersedes target does not exist: ${oldId}`);
  }
  const defaultPlacement = hooks?.intentPlacement?.(area, kind, cfg) || {
    view: defaultIntentViewId(cfg),
    section: area,
  };
  noteClock(now, cfg, entry?.meta.updated, id);
  const meta = {
    ...entry?.meta,
    id,
    title,
    area: optionText(flags.area) || entry?.meta.area || area,
    kind,
    status,
    since,
    updated: now.stamp,
    owner_decision: flags['owner-decision'] ?? entry?.meta.owner_decision ?? (wordCites.length ? 'true' : ''),
    words: formatList([...parseList(entry?.meta.words), ...wordCites]),
    supersedes: formatList(oldIds),
    tags: formatList([...parseList(entry?.meta.tags), ...parseList(flags.tags)]),
    view: flags.view ?? entry?.meta.view ?? defaultPlacement.view,
    section: flags.section ?? entry?.meta.section ?? defaultPlacement.section,
  };
  let body = flags.body !== undefined ? optionBody(flags.body) : (entry?.body ?? `- **${title}** (${since}).`);
  if (!entry && flags.body === undefined) {
    for (const c of wordCites) {
      if (byCite.has(c)) body += `\n\n> "${byCite.get(c).quote}" (${c})`;
    }
  }
  writeFileAtomic(filePath, serializeFrontMatter(meta, body, INTENT_KEY_ORDER));
  for (const oldEntry of replacements) {
    oldEntry.meta.status = 'superseded';
    oldEntry.meta.superseded_by = id;
    oldEntry.meta.updated = now.stamp;
    delete oldEntry.meta.status_inferred;
    writeFileAtomic(oldEntry.absPath, serializeFrontMatter(oldEntry.meta, oldEntry.body, INTENT_KEY_ORDER));
  }
  console.log(`${entry ? 'updated' : 'recorded'} intent ${id} (${kind}, status: ${status}, ${now.stamp})`);
}

// ── Command: item ────────────────────────────────────────────────────────────

function findRecord(root, cfg, folder, id, load) {
  const file = join(root, cfg.recordsDir, folder, `${id}.md`);
  if (!/[\\/]/.test(id) && existsSync(file)) {
    const parsed = parseFrontMatter(readFileSync(file, 'utf8'));
    if (parsed.error) fail(`${id}: ${parsed.error}`);
    if (!parsed.meta.id || parsed.meta.id === id) return {...parsed, absPath: file};
  }
  return load(root, cfg).byId.get(id);
}

function cmdItem(root, cfg, flags, pos) {
  rejectInventedTimeFlags(flags);
  const now = nowInZone(cfg);
  const sub = pos[0] || (flags.title ? 'open' : '');
  if (!sub) fail('usage: recollector item <open|move|update|done|close|decline> ...');

  if (sub === 'open' || sub === 'add' || sub === 'new') {
    const title = optionText(flags.title) || pos.slice(1).join(' ').trim();
    if (!title) fail('--title is required');
    const area = optionText(flags.area) || cfg.areas[0] || 'general';
    const status = normalizeStatus(flags.status, cfg) || 'open';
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
      holder,
      where: String(flags.where || '').trim(),
      next: String(flags.next || '').trim(),
      done_when: String(flags['done-when'] || flags.done_when || '').trim(),
      updated: now.stamp,
      tags: formatList(parseList(flags.tags)),
      view,
      section: String(flags.section || defaultSection).trim(),
    };
    if (flags.branch !== undefined) meta.branches = formatList(parseList(flags.branch));

    const note = flags.note ? String(flags.note).trim() : `Opened (${status}, holder: ${holder || 'none'})`;
    const bodyParts = [];
    if (flags.body) bodyParts.push(optionBody(flags.body), '');
    bodyParts.push('## Log', '', `- ${now.stamp}: ${note}`);
    writeFileAtomic(filePath, serializeFrontMatter(meta, bodyParts.join('\n'), WORK_KEY_ORDER));
    console.log(`opened work item ${slug} (${status}, holder: ${holder || 'none'}, ${now.stamp})`);
    return;
  }

  const isActionWord = ['move', 'update', 'done', 'close', 'decline', 'declined'].includes(sub);
  const id = isActionWord ? pos[1] : sub;
  if (!id) fail(`usage: recollector item ${sub} <id> [options]`);
  const entry = findRecord(root, cfg, 'work', id, loadWork);
  if (!entry) fail(`work item not found: ${id}`);

  const prevStatus = entry.meta.status || 'running';
  const prevHolder = entry.meta.holder || '';
  let newStatus = prevStatus;
  if (sub === 'done' || sub === 'close') newStatus = 'done';
  else if (sub === 'decline' || sub === 'declined') newStatus = 'declined';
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
  if (flags.title !== undefined) { entry.meta.title = String(flags.title).trim(); changes.push('title updated'); }
  if (flags.where !== undefined) { entry.meta.where = String(flags.where).trim(); changes.push('where updated'); }
  if (flags.next !== undefined) { entry.meta.next = String(flags.next).trim(); changes.push(`next -> ${entry.meta.next}`); }
  if (flags['done-when'] !== undefined || flags.done_when !== undefined) {
    entry.meta.done_when = String(flags['done-when'] ?? flags.done_when).trim();
    changes.push('done_when updated');
  }
  if (flags.tags !== undefined) {
    entry.meta.tags = formatList([...parseList(entry.meta.tags), ...parseList(flags.tags)]);
    changes.push('tags updated');
  }
  if (flags.view !== undefined) { entry.meta.view = String(flags.view).trim(); changes.push(`view -> ${entry.meta.view}`); }
  if (flags.branch !== undefined) {
    entry.meta.branches = formatList([...parseList(entry.meta.branches), ...parseList(flags.branch)]);
    changes.push(`branches -> ${entry.meta.branches}`);
  }
  if (flags.section !== undefined) { entry.meta.section = String(flags.section).trim(); changes.push(`section -> ${entry.meta.section}`); }

  const outcome = flags.outcome ? String(flags.outcome).trim() : '';
  const note = flags.note ? String(flags.note).trim() : '';
  noteClock(now, cfg, entry.meta.updated, id);
  entry.meta.updated = now.stamp;
  delete entry.meta.status_inferred;

  const logParts = [];
  if (changes.length) logParts.push(changes.join('; '));
  if (outcome) logParts.push(`outcome: ${outcome}`);
  if (note) logParts.push(note);
  const logLine = `- ${now.stamp}: ${logParts.join(' — ') || 'updated'}`;

  let body = entry.body.trim();
  body = /^## Log\b/m.test(body) ? `${body}\n${logLine}` : `${body}\n\n## Log\n\n${logLine}`;
  writeFileAtomic(entry.absPath, serializeFrontMatter(entry.meta, body, WORK_KEY_ORDER));
  console.log(`updated work item ${id} (${newStatus}, holder: ${newHolder || 'none'}, ${now.stamp})`);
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
  const intent = loadIntent(root, cfg);
  const work = loadWork(root, cfg);
  const procedures = loadProcedures(root, cfg);
  const warnings = words.parseErrors.map(({file, error}) => `${file}: ${error}`);
  for (const records of [intent, work, procedures]) warnings.push(...recordProblems(records));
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
    }
    checkSequence(day.entries.map(item => item.time), day.file, true);
  }

  for (const record of [...intent.items, ...work.items, ...procedures.items]) {
    if (!record.title) warnings.push(`missing title: ${record.file}`);
    if (record.id !== record.expectedId) warnings.push(`id "${record.id}" mismatches path "${record.expectedId}": ${record.file}`);
    checkTime(record.updated, record.file);
    if (record.words) checkCites(record);
  }
  const claims = new Map();
  const missingCites = [];
  for (const record of intent.items) {
    checkTime(record.since, record.file);
    if (record.owner_decision === 'true' && isLiveIntent(record) && !record.words.length) {
      missingCites.push(record.id);
    }
    for (const target of record.supersedes) {
      const old = intent.byId.get(target);
      if (!old) warnings.push(`broken supersedes "${target}": ${record.file}`);
      else if (old.superseded_by !== record.id) warnings.push(`supersession disagrees with "${target}": ${record.file}`);
      if (claims.has(target)) warnings.push(`multiple successors for ${target}: ${claims.get(target)}, ${record.id}`);
      claims.set(target, record.id);
    }
    const seen = new Set();
    let cursor = record;
    while (cursor?.superseded_by) {
      if (seen.has(cursor.id)) { warnings.push(`supersession cycle: ${record.id}`); break; }
      seen.add(cursor.id);
      const successor = intent.byId.get(cursor.superseded_by);
      if (!successor) warnings.push(`broken superseded_by "${cursor.superseded_by}": ${cursor.file}`);
      cursor = successor;
    }
  }
  if (missingCites.length) warnings.push(`${missingCites.length} live owner intent entries have no citation (first 10: ${missingCites.slice(0, 10).join(', ')})`);
  const silent = [];
  for (const item of work.items) {
    const log = item.body.split(/^## Log\b/m)[1] || '';
    checkSequence([...log.matchAll(/^- (\d{4}-\d{2}-\d{2}[^\n]*?): /gm)].map(match => match[1]), item.file);
    if (item.status !== 'running' || !isLiveWork(item, cfg)) continue;
    const time = parseTimestamp(item.updated, now.offsetMs, cfg.timezone);
    if (!item.updated || (time && now.epochMs - time.epochMs > 86400000)) silent.push(item.id);
  }
  if (silent.length) warnings.push(`${silent.length} running item(s) silent for over 24h (first 10: ${silent.slice(0, 10).join(', ')})`);
  const extra = hooks?.extraCheck?.(root, cfg, {words, intent, work, procedures, flags, now});
  warnings.push(...(extra?.errors || []), ...(extra?.warnings || []));

  console.log(`recollector check: ${words.allEntries.length} words, ${intent.items.length} intent, ${work.items.length} work items, ${procedures.items.length} procedures — ${warnings.length} warning(s) (${Date.now() - started} ms)`);
  for (const warning of warnings) console.log(`  WARN: ${warning}`);
}

// ── Command: render ──────────────────────────────────────────────────────────

const GENERATED_COMMENT = '<!-- Generated by recollector render — do not edit by hand; edit records via recollector (word, intent, item, procedure) and re-run recollector render. -->';

function renderIntentEntry(d) {
  const body = d.body.trim();
  if (body.startsWith('- ')) return body;
  return `- **${d.title}**${d.since ? ` (${d.since})` : ''}: ${body}`;
}

function renderIntentView(intentItems, viewCfg) {
  const canonicalSections = viewCfg.sections || [];
  const live = intentItems.filter(d => isLiveIntent(d) && d.view === viewCfg.id);
  const bySection = new Map();
  for (const d of live) {
    const sec = d.section || canonicalSections[0] || d.area || 'General';
    if (!bySection.has(sec)) bySection.set(sec, []);
    bySection.get(sec).push(d);
  }
  for (const list of bySection.values()) list.sort((a, b) => a.order - b.order || a.id.localeCompare(b.id));

  const lines = [
    GENERATED_COMMENT,
    `# ${viewCfg.title}`,
    '',
    `> Generated view of live intent records (${live.length} live entries). Do not edit by hand: edit under \`records/intent/\` (or via \`recollector intent\`) and run \`recollector render\`.`,
    '',
  ];
  if (viewCfg.intro) lines.push(viewCfg.intro, '');

  const topKey = canonicalSections[0] === viewCfg.title ? viewCfg.title : null;
  if (topKey && bySection.has(topKey)) {
    for (const d of bySection.get(topKey)) lines.push(renderIntentEntry(d));
    lines.push('');
    bySection.delete(topKey);
  }

  const orderedSections = [
    ...canonicalSections.filter(s => s !== topKey && bySection.has(s)),
    ...[...bySection.keys()].filter(s => !canonicalSections.includes(s)).sort(),
  ];
  for (const sec of orderedSections) {
    lines.push(`## ${sec}`, '');
    for (const d of bySection.get(sec)) lines.push(renderIntentEntry(d));
    lines.push('');
  }
  return lines.join('\n').replace(/\n+$/, '\n');
}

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
  const intent = loadIntent(root, cfg);
  const work = loadWork(root, cfg);
  const procedures = loadProcedures(root, cfg);
  const problems = [intent, work, procedures].flatMap(recordProblems);
  if (problems.length) fail(`Cannot render until record problems are resolved. ${problems[0]}`);
  const out = {};
  for (const viewCfg of cfg.views) {
    if (viewCfg.type === 'intent') out[viewCfg.path] = renderIntentView(intent.items, viewCfg);
    else if (viewCfg.type === 'work') out[viewCfg.path] = renderWorkView(work.items, viewCfg, hooks);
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

function cmdSync(root, cfg, flags, hooks) {
  const git = (...args) => execFileSync('git', ['-C', root, ...args], {
    encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 32 * 1024 * 1024,
  });
  const probe = (status, ...args) => {
    try { return git(...args).trim(); }
    catch (err) { if (err.status === status) return null; throw err; }
  };
  const branch = probe(1, 'symbolic-ref', '--quiet', '--short', 'HEAD');
  if (!branch) fail('Check out a Git branch before syncing.');
  if (probe(1, 'rev-parse', '--verify', '--quiet', 'MERGE_HEAD')) fail('Finish the Git merge before syncing.');
  const remote = optionText(flags.remote) || probe(1, 'config', '--get', `branch.${branch}.remote`) || 'origin';
  const target = optionText(flags.branch) || probe(1, 'config', '--get', `branch.${branch}.merge`) || branch;
  const ref = target.startsWith('refs/heads/') ? target : `refs/heads/${target}`;
  git('check-ref-format', ref);
  const prefix = git('rev-parse', '--show-prefix').trimEnd();
  const withoutLock = ':(exclude,glob)**/.recollector-lock/**';
  const literal = path => `:(literal)${path}`;

  function fetchTip() {
    if (!git('ls-remote', '--heads', '--', remote, ref).trim()) return null;
    git('fetch', '--no-tags', '--no-recurse-submodules', '--', remote, ref);
    return git('rev-parse', 'FETCH_HEAD').trim();
  }

  let tip = fetchTip();
  const views = cmdRender(root, cfg, {}, hooks);
  const paths = [cfg.recordsDir, 'records/config.json', ...views].filter(path =>
    existsSync(join(root, path)) || git('ls-files', '--', literal(path)).trim()).map(literal);
  if (paths.length) {
    git('add', '-A', '--', ...paths, withoutLock);
    if (probe(1, 'diff', '--cached', '--quiet', '--', ...paths, withoutLock) === null) {
      git('commit', '--only', '-m', 'Update Recollector records', '--', ...paths, withoutLock);
    }
  }

  for (let attempt = 0; attempt < 8; attempt++) {
    if (tip && probe(1, 'merge-base', '--is-ancestor', tip, 'HEAD') === null) {
      const localViews = new Set(cfg.views.map(view => prefix + view.path));
      try { git('merge', '--no-ff', '--no-commit', '--no-edit', tip); }
      catch (err) {
        if (!probe(1, 'rev-parse', '--verify', '--quiet', 'MERGE_HEAD')) throw err;
      }
      const conflicts = git('diff', '--name-only', '--diff-filter=U', '-z').split('\0').filter(Boolean);
      const viewConflicts = conflicts.filter(path => localViews.has(path));
      if (viewConflicts.length) {
        git('restore', '--source=HEAD', '--staged', '--worktree', '--', ...viewConflicts.map(path => `:(top,literal)${path}`));
      }
      const sourceConflicts = conflicts.filter(path => !localViews.has(path));
      if (sourceConflicts.length) fail(`Resolve Git conflicts at ${sourceConflicts.join(', ')} and finish the merge. Then run sync again.`);

      try {
        cfg = loadConfig(root);
        const mergedViews = cmdRender(root, cfg, {}, hooks);
        if (mergedViews.length) git('add', '-A', '--', ...mergedViews.map(literal));
        git('commit', '-m', 'Merge Recollector records');
      } catch (err) {
        git('merge', '--abort');
        throw err;
      }
    }
    try {
      git('push', '--', remote, `HEAD:${ref}`);
      console.log(`synced ${remote}/${ref.slice('refs/heads/'.length)}`);
      return;
    } catch (err) {
      const latest = fetchTip();
      if (latest === tip) throw err;
      tip = latest;
    }
  }
  fail('The remote kept changing. Run sync again to push the local commits.');
}

// ── Usage and entrypoint ─────────────────────────────────────────────────────

function usage(command) {
  const word = 'word [--tags a,b] [--context TEXT] <quote>';
  if (command === 'word') {
    console.log(`recollector ${word}\n\nKeep the exact words you need and use ... where you cut text. Use -- before a quote that starts with a flag.`);
    return;
  }
  console.log(`recollector — plain Markdown records in Git

  init [--config] [--mail]
  ${word}
  intent --title TEXT [--words CITES] [--supersedes IDS] [--body TEXT]
  intent --expire <id> [--reason TEXT]
  item open <title> [--status TEXT] [--holder TEXT]
  item update|done|decline <id> [--note TEXT] [--outcome TEXT]
  procedure --title TEXT --body TEXT [--when TEXT]
  procedure update <id> [--title TEXT] [--body TEXT]
  brief [--all] [--limit N] [--full] <words...>
  ask [--limit N] <words...>   (the user's past words and live intent on it: run before asking the user anything)
  now [--days N] [--full]
  check
  render [--check]
  sync [--remote NAME] [--branch NAME]
  mail <send|list|read|done|clean|check|restore>

Use --root PATH to select the project directory. Use --body - to read Markdown from stdin.`);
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
      case 'ask': return cmdAsk(root, config(), flags, rest);
      case 'now': return await cmdNow(root, config(), flags);
      case 'word': return locked(cfg => cmdWord(root, cfg, flags, rest));
      case 'intent': return locked(cfg => cmdIntent(root, cfg, flags, hooks));
      case 'item': return locked(cfg => cmdItem(root, cfg, flags, rest));
      case 'procedure': return locked(cfg => cmdProcedure(root, cfg, flags, rest));
      case 'check': return cmdCheck(root, config(), flags, hooks);
      case 'render': return flags.check ? cmdRender(root, config(), flags, hooks) : locked(cfg => cmdRender(root, cfg, flags, hooks));
      case 'sync': return locked(cfg => cmdSync(root, cfg, flags, hooks));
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

if (isDirectEntry()) await main();
