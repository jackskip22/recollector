#!/usr/bin/env node
// recollector.mjs: minimal zero-dependency intent and open-work record tool for agent leads (Node 22, MIT).
//
// Commands:
//   recollector init [--mail]
//   recollector brief [--all] [--limit N] [--full] <words...>
//   recollector now [--days N] [--full]
//   recollector word [--tags a,b] [--context "..."] <verbatim text...>
//   recollector decide --area <area> --title "..." [--name slug] [--words cite,...] [--supersedes id,...] [--kind decision|declined] [--tags a,b] [--body "..."]
//   recollector decide --expire <area/name> [--reason "..."]
//   recollector item open --title "..." --area <area> --holder "..." [--status ...] [--where "..."] [--next "..."] [--done-when "..."]
//   recollector item move|update|done|close|decline <id> [--status ...] [--holder "..."] [--where "..."] [--next "..."] [--done-when "..."] [--note "..."] [--outcome "..."]
//   recollector check [--strict]
//   recollector render [--check]
//   recollector mail <send|list|read|done> ...   (optional add-on; enabled with recollector init --mail)

import {existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync} from 'node:fs';
import {dirname, join, resolve} from 'node:path';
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
const ACTIVE_STATUSES = new Set(['running', 'waiting on the owner', 'blocked', 'queued']);
const CLOSED_STATUSES = new Set(['done', 'declined']);
const DECISION_KINDS = new Set(['decision', 'declined']);
const DECISION_STATUSES = new Set(['live', 'superseded', 'expired']);

const STATUS_ALIASES = new Map([
  ['waiting', 'waiting on the owner'],
  ['waiting-owner', 'waiting on the owner'],
  ['waiting_owner', 'waiting on the owner'],
  ['waiting-on-the-owner', 'waiting on the owner'],
  ['waiting on owner', 'waiting on the owner'],
  ['closed', 'done'],
]);

export const DECISION_KEY_ORDER = [
  'id', 'title', 'area', 'kind', 'status', 'since', 'updated',
  'owner_decision', 'status_inferred', 'words', 'supersedes', 'superseded_by',
  'tags', 'view', 'section', 'order',
];

export const WORK_KEY_ORDER = [
  'id', 'title', 'area', 'status', 'holder', 'where', 'next', 'done_when',
  'updated', 'status_inferred', 'tags', 'view', 'section', 'order',
];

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
  if (existsSync(configPath)) {
    try { raw = JSON.parse(readFileSync(configPath, 'utf8')); }
    catch (err) { fail(`invalid JSON in ${configPath}: ${err.message}`); }
  }
  const timezone = raw.timezone || systemTimezone();
  const areas = Array.isArray(raw.areas) && raw.areas.length ? raw.areas : ['general'];
  const statuses = Array.isArray(raw.statuses) && raw.statuses.length ? raw.statuses : DEFAULT_STATUSES;
  const views = Array.isArray(raw.views) ? raw.views : [
    {id: 'decisions', type: 'decisions', path: 'docs/decisions.md', title: 'Decisions', intro: 'Standing live decisions.', sections: []},
    {id: 'work', type: 'work', path: 'docs/open-work.md', title: 'Open work', intro: 'Live work items.', sections: []},
  ];
  return {
    recordsDir: raw.recordsDir || 'records',
    timezone,
    tzLabel: raw.tzLabel || defaultTzLabel(timezone),
    areas,
    areaSet: new Set(areas),
    statuses,
    statusSet: new Set(statuses),
    views,
    mail: raw.mail || null,
    raw,
    configPath: existsSync(configPath) ? configPath : null,
  };
}

// ── Clock helpers (system clock in configured IANA timezone) ─────────────────

function getClockParts(date, timeZone) {
  const parts = {};
  for (const p of new Intl.DateTimeFormat('en-GB', {
    timeZone,
    year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit',
    hour12: false,
  }).formatToParts(date)) {
    if (p.type !== 'literal') parts[p.type] = p.value;
  }
  if (parts.hour === '24') parts.hour = '00';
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

export function parseTimestamp(s, offsetMs = 0) {
  if (!s) return null;
  const m = /^(\d{4}-\d{2}-\d{2})(?: (\d{2}):(\d{2})(?: [A-Za-z0-9/_+-]+)?)?$/.exec(String(s).trim());
  if (!m || !isValidYmd(m[1])) return null;
  const [y, mo, d] = m[1].split('-').map(Number);
  if (m[2] !== undefined) {
    const hh = Number(m[2]), mm = Number(m[3]);
    if (hh > 23 || mm > 59) return null;
    return {dateStr: m[1], hasTime: true, epochMs: Date.UTC(y, mo - 1, d, hh, mm, 0) - offsetMs};
  }
  return {dateStr: m[1], hasTime: false, epochMs: Date.UTC(y, mo - 1, d, 23, 59, 59) - offsetMs};
}

export function slugify(text, maxLen = 64) {
  const s = String(text || '')
    .toLowerCase()
    .replace(/['"`]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, maxLen)
    .replace(/-+$/g, '');
  return s || 'record';
}

// ── Front matter parser and serializer (zero dependency) ─────────────────────

export function parseFrontMatter(text) {
  const norm = text.replace(/\r\n/g, '\n');
  if (!norm.startsWith('---\n')) {
    return {meta: {}, body: norm, error: 'missing opening front matter delimiter (---)'};
  }
  const endIdx = norm.indexOf('\n---', 4);
  if (endIdx < 0) {
    return {meta: {}, body: norm, error: 'missing closing front matter delimiter (---)'};
  }
  const afterEnd = norm.slice(endIdx + 4);
  if (afterEnd.length > 0 && !afterEnd.startsWith('\n')) {
    return {meta: {}, body: norm, error: 'closing front matter delimiter must be alone on its line'};
  }
  const header = norm.slice(4, endIdx);
  const body = afterEnd.replace(/^\n+/, '');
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
  if (!raw) return '';
  const low = String(raw).trim().toLowerCase();
  const mapped = STATUS_ALIASES.get(low) || low;
  if (cfg && !cfg.statusSet.has(mapped)) {
    const exact = cfg.statuses.find(s => s.toLowerCase() === low);
    if (exact) return exact;
  }
  return mapped;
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

export function loadWords(root, cfg) {
  const dir = join(root, cfg.recordsDir, 'words');
  const byDay = new Map();
  const byCite = new Map();
  const allEntries = [];
  const parseErrors = [];

  for (const file of listMarkdownFiles(dir)) {
    const rel = file.slice(root.length + 1);
    const base = rel.split('/').pop().replace(/\.md$/, '');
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
      if (!cur) continue;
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

export function loadDecisions(root, cfg) {
  const dir = join(root, cfg.recordsDir, 'decisions');
  const items = [];
  const byId = new Map();
  const parseErrors = [];
  const prefixParts = cfg.recordsDir.split('/').filter(Boolean).length + 1;

  for (const file of listMarkdownFiles(dir)) {
    const rel = file.slice(root.length + 1);
    const parts = rel.split('/');
    const expectedArea = parts[prefixParts];
    const expectedSlug = parts.slice(prefixParts + 1).join('/').replace(/\.md$/, '');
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
      kind: meta.kind || 'decision',
      status: meta.status || '',
      since: meta.since || '',
      updated: meta.updated || '',
      owner_decision: meta.owner_decision || '',
      status_inferred: meta.status_inferred === 'true',
      words: parseList(meta.words),
      supersedes: parseList(meta.supersedes),
      superseded_by: meta.superseded_by || '',
      tags: parseList(meta.tags),
      view: meta.view || 'none',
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
    const rel = file.slice(root.length + 1);
    const expectedId = rel.split('/').pop().replace(/\.md$/, '');
    const {meta, body, error} = parseFrontMatter(readFileSync(file, 'utf8'));
    if (error) { parseErrors.push({file: rel, error}); continue; }
    const entry = {
      file: rel,
      absPath: file,
      expectedId,
      id: meta.id || expectedId,
      title: meta.title || '',
      area: meta.area || '',
      status: meta.status || '',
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

function defaultDecisionViewId(cfg) {
  const v = cfg.views.find(x => x.type === 'decisions');
  return v ? v.id : 'decisions';
}

function defaultWorkViewId(cfg) {
  const v = cfg.views.find(x => x.type === 'work');
  return v ? v.id : 'work';
}

function isLiveWork(w, cfg) {
  if (CLOSED_STATUSES.has(w.status)) return false;
  const workViewIds = new Set(cfg.views.filter(v => v.type === 'work').map(v => v.id));
  if (workViewIds.size > 0 && w.view && !workViewIds.has(w.view)) return false;
  return true;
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

function parseCli(argv) {
  const flags = {};
  const pos = [];
  const boolFlags = new Set(['all', 'full', 'strict', 'check', 'update', 'help', 'mail']);
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--') { pos.push(...argv.slice(i + 1)); break; }
    if (a.startsWith('--')) {
      const eq = a.indexOf('=');
      if (eq > 0) flags[a.slice(2, eq)] = a.slice(eq + 1);
      else {
        const key = a.slice(2);
        if (boolFlags.has(key) || i + 1 >= argv.length || argv[i + 1].startsWith('--')) flags[key] = true;
        else flags[key] = argv[++i];
      }
    } else {
      pos.push(a);
    }
  }
  return {flags, pos};
}

function rejectInventedTimeFlags(flags) {
  for (const forbidden of ['time', 'date', 'updated', 'timestamp', 'at']) {
    if (flags[forbidden] !== undefined) {
      fail(`Refused: --${forbidden} is not allowed. Times come from the system clock and are never invented.`);
    }
  }
}

export function fail(msg) {
  console.error(`recollector: ${msg}`);
  process.exit(1);
}

export function clip(str, max = 120) {
  const clean = String(str || '').replace(/\s+/g, ' ').trim();
  return clean.length > max ? clean.slice(0, max - 3) + '...' : clean;
}

// ── Command: init ────────────────────────────────────────────────────────────

const AGENTS_SECTION_START = '<!-- recollector:start -->';
const AGENTS_SECTION_END = '<!-- recollector:end -->';

function buildAgentsSection(withMail) {
  const lines = [
    AGENTS_SECTION_START,
    '## Records',
    '',
    'Use `recollector` for standing decisions, owner words, and open work:',
    '- Before planning any work, run `recollector brief <topic words>` and read what it prints.',
    '- After a restart or compaction, run `recollector now`.',
    '- Record the owner\'s words verbatim in the same turn with `recollector word "<words>"`, then link them with `recollector decide`.',
    '- Track work items with `recollector item`, validate with `recollector check`, and regenerate live views with `recollector render`.',
  ];
  if (withMail) {
    lines.push('- Coordinate with other agents on the mail branch via `recollector mail list <name>`, `send`, `read`, and `done`.');
  }
  lines.push(AGENTS_SECTION_END);
  return lines.join('\n');
}

function cmdInit(root, flags) {
  const withMail = Boolean(flags.mail);
  const recDir = join(root, 'records');
  mkdirSync(join(recDir, 'words'), {recursive: true});
  mkdirSync(join(recDir, 'decisions', 'general'), {recursive: true});
  mkdirSync(join(recDir, 'work'), {recursive: true});

  const cfgPath = join(recDir, 'config.json');
  let cfgData;
  let cfgStatus;
  if (existsSync(cfgPath)) {
    cfgData = JSON.parse(readFileSync(cfgPath, 'utf8'));
    cfgStatus = 'kept existing';
    if (withMail && !cfgData.mail) {
      cfgData.mail = {enabled: true, branch: 'mail', remote: 'origin', folder: 'mail'};
      writeFileSync(cfgPath, JSON.stringify(cfgData, null, 2) + '\n');
      cfgStatus = 'updated with mail add-on';
    }
  } else {
    cfgData = {
      areas: ['general'],
      timezone: systemTimezone(),
    };
    if (withMail) {
      cfgData.mail = {enabled: true, branch: 'mail', remote: 'origin', folder: 'mail'};
    }
    writeFileSync(cfgPath, JSON.stringify(cfgData, null, 2) + '\n');
    cfgStatus = 'created';
  }

  const agentsPath = join(root, 'AGENTS.md');
  const section = buildAgentsSection(Boolean(cfgData.mail?.enabled));
  let agentsStatus;
  if (!existsSync(agentsPath)) {
    writeFileSync(agentsPath, section + '\n');
    agentsStatus = 'created';
  } else {
    const prev = readFileSync(agentsPath, 'utf8');
    if (prev.includes(AGENTS_SECTION_START) && prev.includes(AGENTS_SECTION_END)) {
      const next = prev.replace(
        new RegExp(`${AGENTS_SECTION_START}[\\s\\S]*?${AGENTS_SECTION_END}`),
        section,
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
      const sep = prev.endsWith('\n\n') ? '' : (prev.endsWith('\n') ? '\n' : '\n\n');
      writeFileSync(agentsPath, prev + sep + section + '\n');
      agentsStatus = 'appended Records section';
    }
  }

  console.log(`initialized recollector in ${root}`);
  console.log(`  records/config.json: ${cfgStatus} (timezone: ${cfgData.timezone || systemTimezone()}, areas: ${(cfgData.areas || ['general']).join(', ')})`);
  console.log(`  AGENTS.md: ${agentsStatus}`);
}

// ── Command: brief ───────────────────────────────────────────────────────────

function tokenizeQuery(words) {
  const raw = words.join(' ').trim();
  if (!raw) return {phrase: '', terms: []};
  const terms = raw.toLowerCase()
    .split(/\s+/)
    .map(t => t.replace(/^[^a-z0-9/@.#_-]+|[^a-z0-9/@.#_-]+$/g, ''))
    .filter(Boolean);
  return {phrase: raw.toLowerCase(), terms: [...new Set(terms)]};
}

function escapeRe(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function scoreCandidate(cand, query, todayMs) {
  const titleL = (cand.title || '').toLowerCase();
  const idL = (cand.id || '').toLowerCase();
  const tagsL = (cand.tags || []).map(t => t.toLowerCase());
  const tagsJoin = tagsL.join(' ');
  const bodyL = (cand.body || '').toLowerCase();
  const allText = `${titleL} ${idL} ${tagsJoin} ${bodyL}`;

  let matchedTerms = 0;
  let titleTagHits = 0;
  let score = 0;

  for (const term of query.terms) {
    if (!allText.includes(term)) continue;
    matchedTerms++;
    const wbRe = new RegExp(`(?:^|[^a-z0-9])${escapeRe(term)}(?:$|[^a-z0-9])`);
    const inTagExact = tagsL.includes(term);
    const inTagSub = !inTagExact && tagsL.some(t => t.includes(term));
    const inTitle = titleL.includes(term);
    const inId = idL.includes(term);
    const inBody = bodyL.includes(term);

    if (inTagExact) { score += 75; titleTagHits++; }
    else if (inTagSub) { score += 45; titleTagHits++; }

    if (inTitle) { score += wbRe.test(titleL) ? 65 : 45; titleTagHits++; }
    else if (inId) { score += wbRe.test(idL) ? 55 : 38; titleTagHits++; }

    if (inBody && !inTitle && !inId && !inTagExact && !inTagSub) {
      score += wbRe.test(bodyL) ? 14 : 9;
    } else if (inBody) {
      score += 4;
    }
  }

  if (matchedTerms === 0) return null;
  const allMatched = matchedTerms === query.terms.length;
  if (!allMatched) return {allMatched: false, matchedTerms, score};

  if (query.terms.length > 1) {
    if (titleL.includes(query.phrase) || idL.includes(query.phrase)) score += 90;
    else if (bodyL.includes(query.phrase)) score += 20;
  }
  if (titleTagHits >= query.terms.length) score += 40;

  const dateStr = cand.date || '';
  if (dateStr && isValidYmd(dateStr)) {
    const dtMs = Date.parse(`${dateStr}T12:00:00Z`);
    const ageDays = Math.max(0, (todayMs - dtMs) / 86400000);
    score += Math.max(0, 32 - Math.min(ageDays, 64) * 0.5);
  }

  score += cand.typeBonus || 0;
  return {allMatched: true, matchedTerms, score};
}

function cmdBrief(root, cfg, flags, pos, hooks) {
  const query = tokenizeQuery(pos);
  if (!query.terms.length) fail('usage: recollector brief [--all] [--limit N] [--full] <words...>');
  const includeAll = Boolean(flags.all);
  const full = Boolean(flags.full);
  const limit = flags.limit !== undefined ? Math.max(1, Number(flags.limit)) : 24;
  if (Number.isNaN(limit)) fail('invalid --limit value');

  const now = nowInZone(cfg);
  const todayMs = Date.parse(`${now.dateStr}T12:00:00Z`);
  const candidates = [];

  for (const d of loadDecisions(root, cfg).items) {
    if (!includeAll && d.status !== 'live') continue;
    const isDeclined = d.kind === 'declined';
    const label = isDeclined
      ? (d.status === 'live' ? 'DECLINED' : `DECLINED ${d.status}`)
      : `DECISION ${d.status}`;
    const date = d.since || (d.updated ? d.updated.slice(0, 10) : '') || extractLatestDateFromText(d.body, now.year, now.dateStr);
    candidates.push({
      label,
      id: d.id,
      title: d.title,
      tags: [...d.tags, d.area, ...(isDeclined ? ['declined'] : [])],
      body: d.body,
      date,
      file: d.file,
      typeBonus: d.status === 'live' ? (isDeclined ? 38 : 42) : -12,
      summary: d.title || clip(d.body, 90),
    });
  }

  for (const w of loadWork(root, cfg).items) {
    const live = isLiveWork(w, cfg);
    if (!includeAll && !live) continue;
    const date = (w.updated ? w.updated.slice(0, 10) : '') || extractLatestDateFromText(`${w.where} ${w.next} ${w.body}`, now.year, now.dateStr);
    candidates.push({
      label: `WORK ${w.status}`,
      id: w.id,
      title: w.title,
      tags: [...w.tags, w.area, w.status, ...(w.holder ? [w.holder] : [])],
      body: `${w.holder} ${w.where} ${w.next} ${w.done_when} ${w.body}`,
      date,
      file: w.file,
      typeBonus: live ? (w.status === 'parked' ? 28 : 36) : -14,
      summary: `${w.title}${w.holder ? ` [${w.holder}]` : ''}${w.next ? ` — next: ${clip(w.next, 55)}` : ''}`,
    });
  }

  for (const w of loadWords(root, cfg).allEntries) {
    candidates.push({
      label: 'WORDS',
      id: w.cite,
      title: w.date,
      tags: w.tags,
      body: `${w.context ? w.context + ': ' : ''}${w.quote}`,
      date: w.date,
      file: w.file,
      typeBonus: 16,
      summary: `"${clip(w.quote, 95)}"`,
    });
  }

  if (hooks?.extraBrief) {
    candidates.push(...hooks.extraBrief(root, cfg, {includeAll, now}));
  }

  const exact = [];
  const partial = [];
  for (const c of candidates) {
    const res = scoreCandidate(c, query, todayMs);
    if (!res) continue;
    if (res.allMatched) exact.push({cand: c, score: res.score});
    else partial.push({cand: c, score: res.score, matchedTerms: res.matchedTerms});
  }

  const cmp = (a, b) =>
    b.score - a.score ||
    (b.cand.date || '').localeCompare(a.cand.date || '') ||
    a.cand.id.localeCompare(b.cand.id);

  exact.sort(cmp);
  const usingPartial = exact.length === 0 && partial.length > 0;
  const list = usingPartial
    ? partial.sort((a, b) => b.matchedTerms - a.matchedTerms || cmp(a, b))
    : exact;

  const shown = list.slice(0, limit);
  const scope = includeAll ? 'all' : 'live';
  const hdrNote = usingPartial
    ? `0 all-word matches; showing ${shown.length}/${list.length} partial`
    : `${list.length} ${scope} matches; showing ${shown.length}${!includeAll ? ' (--all for archive)' : ''}`;
  console.log(`brief "${pos.join(' ')}" (${hdrNote})`);

  for (const {cand} of shown) {
    const datePart = cand.date ? ` (${cand.date})` : '';
    if (full) {
      console.log(`\n[${cand.label}] ${cand.id}${datePart} — ${cand.file}`);
      console.log(`  ${cand.summary}`);
      const cleanBody = cand.body.trim();
      if (cleanBody && cleanBody !== cand.summary) console.log('  ' + cleanBody.split('\n').join('\n  '));
    } else {
      console.log(clip(`[${cand.label}] ${cand.id}${datePart}: ${cand.summary}`, 142));
    }
  }
}

// ── Command: now ─────────────────────────────────────────────────────────────

function primaryHolder(holder) {
  const first = String(holder || '').trim().split(/[;,(]/)[0].trim();
  return clip(first, 24) || 'unassigned';
}

function cmdNow(root, cfg, flags) {
  const now = nowInZone(cfg);
  const full = Boolean(flags.full);
  const days = flags.days !== undefined ? Math.max(1, Number(flags.days)) : 2;
  if (Number.isNaN(days)) fail('invalid --days value');

  const liveWork = loadWork(root, cfg).items.filter(w => isLiveWork(w, cfg));
  const waiting = liveWork.filter(w => w.status === 'waiting on the owner');
  const blocked = liveWork.filter(w => w.status === 'blocked');
  const running = liveWork.filter(w => w.status === 'running');
  const queued = liveWork.filter(w => w.status === 'queued');
  const parked = liveWork.filter(w => w.status === 'parked');

  const {byDay} = loadWords(root, cfg);
  const recentDates = [...byDay.keys()].sort().reverse().slice(0, days);
  const recentWords = [];
  for (const d of recentDates) {
    const dayObj = byDay.get(d);
    if (!dayObj) continue;
    for (let i = dayObj.entries.length - 1; i >= 0; i--) recentWords.push(dayObj.entries[i]);
  }

  const byHolder = new Map();
  for (const w of running) {
    const key = primaryHolder(w.holder);
    if (!byHolder.has(key)) byHolder.set(key, []);
    byHolder.get(key).push(w);
  }
  const holderGroups = [...byHolder.entries()].sort((a, b) => b[1].length - a[1].length || a[0].localeCompare(b[0]));

  console.log(`recollector now — ${now.stamp} | waiting: ${waiting.length} | blocked: ${blocked.length} | running: ${running.length} | queued: ${queued.length} | parked: ${parked.length}`);

  const waitCap = full ? waiting.length : 5;
  console.log(`WAITING ON THE OWNER (${waiting.length}):`);
  if (!waiting.length) console.log('  (none)');
  else {
    for (const w of waiting.slice(0, waitCap)) console.log(clip(`  - ${w.id}: ${w.title}${w.next ? ` -> ${w.next}` : ''}`, 120));
    if (waiting.length > waitCap) console.log(`  ... (+${waiting.length - waitCap} more; recollector now --full)`);
  }

  const blockCap = full ? blocked.length : 4;
  console.log(`BLOCKED (${blocked.length}):`);
  if (!blocked.length) console.log('  (none)');
  else {
    for (const w of blocked.slice(0, blockCap)) console.log(clip(`  - ${w.id} [${primaryHolder(w.holder)}]: ${w.title}${w.next ? ` -> ${w.next}` : ''}`, 120));
    if (blocked.length > blockCap) console.log(`  ... (+${blocked.length - blockCap} more; recollector now --full)`);
  }

  console.log(`RUNNING BY HOLDER (${running.length} across ${holderGroups.length} holders):`);
  if (!holderGroups.length) console.log('  (none)');
  else if (full) {
    for (const [h, list] of holderGroups) {
      console.log(`  ${h} (${list.length}):`);
      for (const w of list) console.log(clip(`    - ${w.id}: ${w.title}${w.next ? ` -> ${w.next}` : ''}`, 120));
    }
  } else {
    const holderCap = 10;
    for (const [h, list] of holderGroups.slice(0, holderCap)) {
      const names = list.slice(0, 3).map(w => clip(w.title, 28)).join('; ');
      const extra = list.length > 3 ? ` (+${list.length - 3})` : '';
      console.log(clip(`  - ${h} (${list.length}): ${names}${extra}`, 120));
    }
    if (holderGroups.length > holderCap) {
      const restCount = holderGroups.slice(holderCap).reduce((s, [, l]) => s + l.length, 0);
      const restHolders = holderGroups.slice(holderCap).map(([h, l]) => `${h}(${l.length})`).join(', ');
      console.log(clip(`  - others (${restCount}): ${restHolders}`, 120));
    }
  }

  const wordCap = full ? recentWords.length : 8;
  console.log(`OWNER WORDS (${recentDates.join(', ') || 'none'} — ${recentWords.length} recorded):`);
  if (!recentWords.length) console.log('  (none)');
  else {
    for (const w of recentWords.slice(0, wordCap)) {
      const stamp = w.time || w.date;
      const tagStr = w.tags.length ? ` [${w.tags.slice(0, 3).join(', ')}]` : '';
      console.log(clip(`  - ${stamp}${tagStr}: "${w.quote}"`, 120));
    }
    if (recentWords.length > wordCap) console.log(`  ... (+${recentWords.length - wordCap} more; recollector now --full)`);
  }
}

// ── Command: word ────────────────────────────────────────────────────────────

function cmdWord(root, cfg, flags, pos) {
  rejectInventedTimeFlags(flags);
  let text = pos.join(' ').trim();
  if ((!text || text === '-') && !process.stdin.isTTY) text = readFileSync(0, 'utf8').trim();
  if (!text) fail('usage: recollector word [--tags a,b] [--context "..."] <verbatim text>');

  const now = nowInZone(cfg);
  const dir = join(root, cfg.recordsDir, 'words');
  mkdirSync(dir, {recursive: true});
  const file = join(dir, `${now.dateStr}.md`);

  const existing = existsSync(file)
    ? readFileSync(file, 'utf8')
    : `---\ndate: ${now.dateStr}\n---\n\n# Owner words, ${now.dateStr}\n`;

  const idRe = new RegExp(`^## w-${now.compactDate}-(\\d+)`, 'gm');
  let maxSeq = 0, m;
  while ((m = idRe.exec(existing))) maxSeq = Math.max(maxSeq, Number(m[1]));
  const id = `w-${now.compactDate}-${String(maxSeq + 1).padStart(2, '0')}`;
  const cite = `${now.dateStr}#${id}`;

  const tags = formatList(parseList(flags.tags));
  const blockLines = [`\n## ${id}`, `time: ${now.stamp}`];
  if (tags) blockLines.push(`tags: ${tags}`);
  if (flags.context) blockLines.push(`context: ${String(flags.context).replace(/[\r\n]+/g, ' ').trim()}`);
  if (flags.source) blockLines.push(`source: ${String(flags.source).replace(/[\r\n]+/g, ' ').trim()}`);
  blockLines.push('');
  for (const line of text.replace(/\r\n/g, '\n').split('\n')) blockLines.push(line ? `> ${line}` : '>');
  blockLines.push('');

  writeFileSync(file, existing.replace(/\n*$/, '\n') + blockLines.join('\n'));
  console.log(`recorded ${cite} in ${cfg.recordsDir}/words/${now.dateStr}.md (${now.stamp})`);
}

// ── Command: decide ──────────────────────────────────────────────────────────

function cmdDecide(root, cfg, flags, hooks) {
  rejectInventedTimeFlags(flags);
  const now = nowInZone(cfg);

  if (flags.expire) {
    const targetId = String(flags.expire).trim();
    const entry = loadDecisions(root, cfg).byId.get(targetId);
    if (!entry) fail(`decision not found: ${targetId}`);
    entry.meta.status = 'expired';
    entry.meta.updated = now.stamp;
    delete entry.meta.status_inferred;
    let body = entry.body;
    if (flags.reason) body = `${body.trim()}\n\nExpired (${now.stamp}): ${flags.reason}\n`;
    writeFileSync(entry.absPath, serializeFrontMatter(entry.meta, body, DECISION_KEY_ORDER));
    console.log(`expired ${targetId} (${now.stamp})`);
    return;
  }

  const area = String(flags.area || cfg.areas[0]).trim().toLowerCase();
  if (!cfg.areaSet.has(area)) fail(`--area must be one of: ${cfg.areas.join(', ')}`);
  const title = String(flags.title || '').trim();
  if (!title) fail('--title is required');
  const kind = String(flags.kind || 'decision').trim().toLowerCase();
  if (!DECISION_KINDS.has(kind)) fail('--kind must be decision or declined');

  const since = flags.since ? String(flags.since).trim() : now.dateStr;
  if (!isValidYmd(since)) fail(`invalid --since date (expected YYYY-MM-DD): ${since}`);
  if (since > now.dateStr) fail(`Refused: --since ${since} is ahead of the clock (${now.dateStr}).`);

  const wordCites = parseList(flags.words);
  const {byCite} = loadWords(root, cfg);
  for (const c of wordCites) {
    if (!byCite.has(c)) fail(`Refused: cited words entry does not exist: ${c} (record it first with recollector word)`);
  }

  const supersedes = parseList(flags.supersedes);
  const {byId: existingDecisions} = loadDecisions(root, cfg);
  for (const oldId of supersedes) {
    if (!existingDecisions.has(oldId)) fail(`Refused: --supersedes target does not exist: ${oldId}`);
  }

  const slug = flags.name ? slugify(flags.name) : slugify(title);
  const id = `${area}/${slug}`;
  const dir = join(root, cfg.recordsDir, 'decisions', area);
  const filePath = join(dir, `${slug}.md`);

  if (existsSync(filePath) && !flags.update) {
    fail(`decision already exists: ${id} (pass --update to modify, or choose a new --name and --supersedes ${id})`);
  }

  const defaultPlacement = hooks?.decisionPlacement?.(area, kind, cfg) || {
    view: defaultDecisionViewId(cfg),
    section: area,
  };
  const view = flags.view ? String(flags.view).trim() : defaultPlacement.view;
  const section = flags.section ? String(flags.section).trim() : defaultPlacement.section;
  const ownerDecision = flags['owner-decision'] !== undefined
    ? String(flags['owner-decision'])
    : (wordCites.length > 0 ? 'true' : (kind === 'declined' ? 'false' : 'true'));

  const meta = {
    id,
    title,
    area,
    kind,
    status: 'live',
    since,
    updated: now.stamp,
    owner_decision: ownerDecision,
    words: formatList(wordCites),
    supersedes: formatList(supersedes),
    tags: formatList([...parseList(flags.tags), area]),
    view,
    section,
  };

  let body = flags.body ? String(flags.body).trim() : `- **${title}** (${since}).`;
  if (wordCites.length && !flags.body) {
    const quotes = wordCites.map(c => `> "${byCite.get(c).quote}" (${c})`).join('\n\n');
    body = `${body}\n\n${quotes}`;
  }

  mkdirSync(dir, {recursive: true});
  writeFileSync(filePath, serializeFrontMatter(meta, body, DECISION_KEY_ORDER));

  for (const oldId of supersedes) {
    const oldRec = existingDecisions.get(oldId);
    oldRec.meta.status = 'superseded';
    oldRec.meta.superseded_by = id;
    oldRec.meta.updated = now.stamp;
    delete oldRec.meta.status_inferred;
    writeFileSync(oldRec.absPath, serializeFrontMatter(oldRec.meta, oldRec.body, DECISION_KEY_ORDER));
  }

  console.log(`decided ${id} (${kind}, status: live, ${now.stamp})${supersedes.length ? ` — superseded: ${supersedes.join(', ')}` : ''}`);
}

// ── Command: item ────────────────────────────────────────────────────────────

function cmdItem(root, cfg, flags, pos) {
  rejectInventedTimeFlags(flags);
  const now = nowInZone(cfg);
  const sub = pos[0];
  if (!sub) fail('usage: recollector item <open|move|update|done|close|decline> ...');

  if (sub === 'open' || sub === 'add' || sub === 'new') {
    const title = String(flags.title || pos.slice(1).join(' ') || '').trim();
    if (!title) fail('--title is required');
    const area = String(flags.area || cfg.areas[0]).trim().toLowerCase();
    if (!cfg.areaSet.has(area)) fail(`--area must be one of: ${cfg.areas.join(', ')}`);
    const status = normalizeStatus(flags.status || 'running', cfg);
    if (!cfg.statusSet.has(status)) fail(`--status must be one of: ${cfg.statuses.join(', ')}`);
    const holder = String(flags.holder || '').trim();
    if (ACTIVE_STATUSES.has(status) && (!holder || /^(none|unassigned|tbd)$/i.test(holder))) {
      fail(`Refused: active work item (${status}) requires a --holder`);
    }
    const slug = flags.name ? slugify(flags.name) : slugify(title);
    const dir = join(root, cfg.recordsDir, 'work');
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
      tags: formatList([...parseList(flags.tags), area]),
      view,
      section: String(flags.section || defaultSection).trim(),
    };

    const note = flags.note ? String(flags.note).trim() : `Opened (${status}, holder: ${holder || 'none'})`;
    const bodyParts = [];
    if (flags.body) bodyParts.push(String(flags.body).trim(), '');
    bodyParts.push('## Log', '', `- ${now.stamp}: ${note}`);
    mkdirSync(dir, {recursive: true});
    writeFileSync(filePath, serializeFrontMatter(meta, bodyParts.join('\n'), WORK_KEY_ORDER));
    console.log(`opened work item ${slug} (${status}, holder: ${holder || 'none'}, ${now.stamp})`);
    return;
  }

  const isActionWord = ['move', 'update', 'done', 'close', 'decline'].includes(sub);
  const id = isActionWord ? pos[1] : sub;
  if (!id) fail(`usage: recollector item ${sub} <id> [options]`);
  const entry = loadWork(root, cfg).byId.get(id);
  if (!entry) fail(`work item not found: ${id}`);

  const prevStatus = entry.meta.status || '';
  const prevHolder = entry.meta.holder || '';
  let newStatus = prevStatus;
  if (sub === 'done' || sub === 'close') newStatus = 'done';
  else if (sub === 'decline') newStatus = 'declined';
  else if (flags.status !== undefined) newStatus = normalizeStatus(flags.status, cfg);

  if (!cfg.statusSet.has(newStatus)) fail(`--status must be one of: ${cfg.statuses.join(', ')}`);
  const newHolder = flags.holder !== undefined ? String(flags.holder).trim() : prevHolder;
  if (ACTIVE_STATUSES.has(newStatus) && (!newHolder || /^(none|unassigned|tbd)$/i.test(newHolder))) {
    fail(`Refused: active work item (${newStatus}) requires a --holder`);
  }

  const changes = [];
  if (newStatus !== prevStatus) { entry.meta.status = newStatus; changes.push(`status ${prevStatus} -> ${newStatus}`); }
  if (newHolder !== prevHolder) { entry.meta.holder = newHolder; changes.push(`holder -> ${newHolder}`); }
  if (flags.area !== undefined) {
    const area = String(flags.area).trim().toLowerCase();
    if (!cfg.areaSet.has(area)) fail(`--area must be one of: ${cfg.areas.join(', ')}`);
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
  if (flags.section !== undefined) { entry.meta.section = String(flags.section).trim(); changes.push(`section -> ${entry.meta.section}`); }

  const outcome = flags.outcome ? String(flags.outcome).trim() : '';
  const note = flags.note ? String(flags.note).trim() : '';
  if (CLOSED_STATUSES.has(newStatus) && !outcome && !note) {
    fail(`Refused: marking an item ${newStatus} requires --outcome "..." or --note "..."`);
  }

  entry.meta.updated = now.stamp;
  delete entry.meta.status_inferred;

  const logParts = [];
  if (changes.length) logParts.push(changes.join('; '));
  if (outcome) logParts.push(`outcome: ${outcome}`);
  if (note) logParts.push(note);
  const logLine = `- ${now.stamp}: ${logParts.join(' — ') || 'updated'}`;

  let body = entry.body.trim();
  body = /^## Log\b/m.test(body) ? `${body}\n${logLine}` : `${body}\n\n## Log\n\n${logLine}`;
  writeFileSync(entry.absPath, serializeFrontMatter(entry.meta, body, WORK_KEY_ORDER));
  console.log(`updated work item ${id} (${newStatus}, holder: ${newHolder || 'none'}, ${now.stamp})`);
}

// ── Command: check ───────────────────────────────────────────────────────────

function cmdCheck(root, cfg, flags, hooks) {
  const t0 = Date.now();
  const now = nowInZone(cfg);
  const strict = Boolean(flags.strict);

  const errors = [];
  const warnings = [];
  let inferredCount = 0;

  const words = loadWords(root, cfg);
  for (const e of words.parseErrors) errors.push(`words parse (${e.file}): ${e.error}`);
  for (const [date, day] of words.byDay) {
    if (isValidYmd(date) && date > now.dateStr) errors.push(`words future date (${day.file}): ${date} > ${now.dateStr}`);
    const seenIds = new Set();
    for (const ent of day.entries) {
      if (seenIds.has(ent.id)) errors.push(`duplicate words id (${day.file}): ${ent.id}`);
      seenIds.add(ent.id);
      if (!ent.quote) errors.push(`empty words quote (${day.file}): ${ent.id}`);
    }
  }

  const decisions = loadDecisions(root, cfg);
  for (const e of decisions.parseErrors) errors.push(`decision parse (${e.file}): ${e.error}`);
  const missingWordsDecisions = [];
  for (const d of decisions.items) {
    if (!d.title) errors.push(`decision missing title: ${d.file}`);
    if (!cfg.areaSet.has(d.area)) errors.push(`decision invalid area "${d.area}": ${d.file}`);
    if (d.area !== d.expectedArea) errors.push(`decision area "${d.area}" mismatches directory "${d.expectedArea}": ${d.file}`);
    if (d.id !== d.expectedId) errors.push(`decision id "${d.id}" mismatches path "${d.expectedId}": ${d.file}`);
    if (!DECISION_KINDS.has(d.kind)) errors.push(`decision invalid kind "${d.kind}": ${d.file}`);
    if (!DECISION_STATUSES.has(d.status)) errors.push(`decision invalid status "${d.status}": ${d.file}`);
    if (d.since) {
      if (!isValidYmd(d.since)) errors.push(`decision invalid since "${d.since}": ${d.file}`);
      else if (d.since > now.dateStr) errors.push(`decision future since "${d.since}": ${d.file}`);
    }
    if (d.updated) {
      const p = parseTimestamp(d.updated, now.offsetMs);
      if (!p) errors.push(`decision invalid updated "${d.updated}": ${d.file}`);
      else if (p.dateStr > now.dateStr) errors.push(`decision future updated "${d.updated}": ${d.file}`);
    }
    for (const cite of d.words) if (!words.byCite.has(cite)) errors.push(`decision broken words citation "${cite}": ${d.file}`);
    for (const sup of d.supersedes) if (!decisions.byId.has(sup)) errors.push(`decision broken supersedes "${sup}": ${d.file}`);
    if (d.superseded_by && !decisions.byId.has(d.superseded_by)) errors.push(`decision broken superseded_by "${d.superseded_by}": ${d.file}`);
    if (d.status_inferred) inferredCount++;
    if (d.status === 'live' && d.kind === 'decision' && d.owner_decision !== 'false' && d.words.length === 0) {
      missingWordsDecisions.push(d.id);
    }
  }
  if (missingWordsDecisions.length) {
    warnings.push(`${missingWordsDecisions.length} live decision(s) have no words citation (first 10: ${missingWordsDecisions.slice(0, 10).join(', ')})`);
  }

  const work = loadWork(root, cfg);
  for (const e of work.parseErrors) errors.push(`work parse (${e.file}): ${e.error}`);
  const silentRunning = [];
  const noHolderQueued = [];
  const silentMs = 24 * 3600 * 1000;
  const todayStartLocalUtc = Date.UTC(now.year, now.month - 1, now.day, 0, 0, 0) - now.offsetMs;
  const silentDateCutoffMs = todayStartLocalUtc - silentMs;

  for (const w of work.items) {
    if (!w.title) errors.push(`work missing title: ${w.file}`);
    if (!cfg.areaSet.has(w.area)) errors.push(`work invalid area "${w.area}": ${w.file}`);
    if (w.id !== w.expectedId) errors.push(`work id "${w.id}" mismatches filename "${w.expectedId}": ${w.file}`);
    if (!cfg.statusSet.has(w.status)) errors.push(`work invalid status "${w.status}": ${w.file}`);
    if (w.status_inferred) inferredCount++;

    const live = isLiveWork(w, cfg);
    const noHolder = !w.holder || /^(none|unassigned|tbd)$/i.test(w.holder);
    if (live && noHolder) {
      if (w.status === 'running' || w.status === 'blocked' || w.status === 'waiting on the owner') {
        errors.push(`active work item (${w.status}) has no holder: ${w.file}`);
      } else if (w.status === 'queued') {
        noHolderQueued.push(w.id);
      }
    }

    if (w.updated) {
      const p = parseTimestamp(w.updated, now.offsetMs);
      if (!p) errors.push(`work invalid updated "${w.updated}": ${w.file}`);
      else if (p.dateStr > now.dateStr) errors.push(`work future updated "${w.updated}": ${w.file}`);
      else if (live && w.status === 'running') {
        const silent = p.hasTime ? (now.epochMs - p.epochMs > silentMs) : (p.epochMs < silentDateCutoffMs);
        if (silent) silentRunning.push(`${w.id} (${w.updated})`);
      }
    } else if (live && w.status === 'running') {
      silentRunning.push(`${w.id} (no updated date)`);
    }
  }
  if (noHolderQueued.length) {
    warnings.push(`${noHolderQueued.length} queued item(s) have no holder (first 10: ${noHolderQueued.slice(0, 10).join(', ')})`);
  }
  if (silentRunning.length) {
    warnings.push(`${silentRunning.length} running item(s) silent for over 24h (first 10: ${silentRunning.slice(0, 10).join(', ')})`);
  }

  if (hooks?.extraCheck) {
    const extra = hooks.extraCheck(root, cfg, {words, decisions, work, flags, now});
    if (extra?.errors) errors.push(...extra.errors);
    if (extra?.warnings) warnings.push(...extra.warnings);
  }

  const elapsedMs = Date.now() - t0;
  console.log(`recollector check: ${words.allEntries.length} words (${words.byDay.size} days), ${decisions.items.length} decisions, ${work.items.length} work items — ${errors.length} error(s), ${warnings.length} warning(s) (${elapsedMs} ms)`);
  if (inferredCount) console.log(`  INFO: ${inferredCount} migrated record(s) marked status_inferred: true awaiting confirmation`);
  for (const err of errors) console.log(`  ERROR: ${err}`);
  for (const warn of warnings) console.log(`  WARN:  ${warn}`);

  if (errors.length > 0 || (strict && warnings.length > 0)) process.exit(1);
}

// ── Command: render ──────────────────────────────────────────────────────────

const GENERATED_COMMENT = '<!-- Generated by recollector render — do not edit by hand; edit records via recollector (word, decide, item) and re-run recollector render. -->';

function renderDecisionEntry(d) {
  const body = d.body.trim();
  if (body.startsWith('- ')) return body;
  return `- **${d.title}**${d.since ? ` (${d.since})` : ''}: ${body}`;
}

function renderDecisionsView(decisions, viewCfg) {
  const canonicalSections = viewCfg.sections || [];
  const live = decisions.filter(d => d.status === 'live' && d.view === viewCfg.id);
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
    `> Generated view of live records (${live.length} live entries). Do not edit by hand: edit with \`recollector decide\` and run \`recollector render\`.`,
    '',
  ];
  if (viewCfg.intro) lines.push(viewCfg.intro, '');

  const topKey = canonicalSections[0] === viewCfg.title ? viewCfg.title : null;
  if (topKey && bySection.has(topKey)) {
    for (const d of bySection.get(topKey)) lines.push(renderDecisionEntry(d));
    lines.push('');
    bySection.delete(topKey);
  }

  const orderedSections = [
    ...canonicalSections.filter(s => s !== topKey && bySection.has(s)),
    ...[...bySection.keys()].filter(s => !canonicalSections.includes(s)).sort(),
  ];
  for (const sec of orderedSections) {
    lines.push(`## ${sec}`, '');
    for (const d of bySection.get(sec)) lines.push(renderDecisionEntry(d));
    lines.push('');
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
  const {items: decisions} = loadDecisions(root, cfg);
  const {items: work} = loadWork(root, cfg);
  const out = {};
  for (const viewCfg of cfg.views) {
    if (viewCfg.type === 'decisions') out[viewCfg.path] = renderDecisionsView(decisions, viewCfg);
    else if (viewCfg.type === 'work') out[viewCfg.path] = renderWorkView(work, viewCfg, hooks);
  }
  return out;
}

function cmdRender(root, cfg, flags, hooks) {
  const views = renderAllViews(root, cfg, hooks);
  const checkOnly = Boolean(flags.check);
  let stale = 0;
  for (const [rel, content] of Object.entries(views)) {
    const abs = join(root, rel);
    const prev = existsSync(abs) ? readFileSync(abs, 'utf8') : '';
    if (checkOnly) {
      if (prev !== content) { console.error(`STALE: ${rel} differs from rendered records`); stale++; }
      else console.log(`ok: ${rel} (${Buffer.byteLength(content)} B)`);
    } else {
      mkdirSync(dirname(abs), {recursive: true});
      writeFileSync(abs, content);
      console.log(`rendered ${rel} (${Buffer.byteLength(content)} B)`);
    }
  }
  if (checkOnly && stale > 0) process.exit(1);
}

// ── Usage and entrypoint ─────────────────────────────────────────────────────

function usage(cfg) {
  console.log(`recollector — minimal intent and open-work record tool (Node 22, zero dependencies)

Usage:
  recollector init [--mail]
  recollector brief [--all] [--limit N] [--full] <words...>
  recollector now [--days N] [--full]
  recollector word [--tags a,b] [--context "..."] <verbatim text...>
  recollector decide --area <area> --title "..." [--name slug] [--words cite,...] [--supersedes id,...] [--kind decision|declined] [--tags a,b] [--body "..."]
  recollector decide --expire <area/name> [--reason "..."]
  recollector item open --title "..." --area <area> --holder "..." [--status ...] [--where "..."] [--next "..."] [--done-when "..."]
  recollector item move|update|done|close|decline <id> [--status ...] [--holder "..."] [--where "..."] [--next "..."] [--done-when "..."] [--note "..."] [--outcome "..."]
  recollector check [--strict]
  recollector render [--check]
  recollector mail <send|list|read|done> ...    (optional add-on; enable with recollector init --mail)

Config: ${cfg.configPath || '(built-in defaults)'}
Areas: ${cfg.areas.join(', ')}
Statuses: ${cfg.statuses.join(', ')}`);
}

export async function main(argv = process.argv.slice(2), opts = {}) {
  const {flags, pos} = parseCli(argv);
  const defaultRoot = opts.root || process.cwd();
  const root = flags.root
    ? resolve(String(flags.root))
    : (process.env.RECOLLECTOR_ROOT ? resolve(process.env.RECOLLECTOR_ROOT) : resolve(defaultRoot));
  const hooks = opts.hooks || null;
  const cmd = pos[0];
  if (cmd === 'init') { cmdInit(root, flags); return; }

  const cfg = loadConfig(root);
  if (!cmd || cmd === 'help' || flags.help) { usage(cfg); return; }
  const rest = pos.slice(1);

  switch (cmd) {
    case 'brief': return cmdBrief(root, cfg, flags, rest, hooks);
    case 'now': return cmdNow(root, cfg, flags);
    case 'word': return cmdWord(root, cfg, flags, rest);
    case 'decide': return cmdDecide(root, cfg, flags, hooks);
    case 'item': return cmdItem(root, cfg, flags, rest);
    case 'check': return cmdCheck(root, cfg, flags, hooks);
    case 'render': return cmdRender(root, cfg, flags, hooks);
    case 'mail': {
      if (!cfg.mail || cfg.mail.enabled !== true) {
        fail('mail add-on is not enabled in records/config.json (enable with: recollector init --mail)');
      }
      const mailIdx = argv.indexOf('mail');
      const rawMailArgs = mailIdx >= 0 ? argv.slice(mailIdx + 1) : rest;
      const {runMail} = await import('./mail.mjs');
      return runMail(root, cfg.mail, rawMailArgs);
    }
    default: fail(`unknown command "${cmd}" (run with --help)`);
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await main();
}
