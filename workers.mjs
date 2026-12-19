import {appendFileSync, existsSync, mkdirSync, readFileSync} from 'node:fs';
import {dirname, join} from 'node:path';
import {clip, fail, nowInZone, readMyLane} from './core.mjs';
import {listMailEntries} from './watch.mjs';

const IDLE_MS = 2 * 3600e3;
const rosterFile = (root, cfg) => join(root, cfg.recordsDir, 'workers.json');
const logFile = (root, cfg) => join(root, cfg.recordsDir, 'lanes', 'workers.tsv');

export function loadRoster(root, cfg) {
  const file = rosterFile(root, cfg);
  if (!existsSync(file)) return {lane: '', workers: [], others: []};
  try {
    const raw = JSON.parse(readFileSync(file, 'utf8'));
    const workers = (raw.workers || []).filter(w => w && w.id).map(w => ({id: String(w.id), session: String(w.session || ''), slots: (w.slots || []).map(String),
      mail: [String(w.mail || w.id).toLowerCase()]}));
    return {lane: String(raw.lane || ''), workers, others: (raw.others || []).map(s => String(s).toLowerCase())};
  } catch { return {lane: '', workers: [], others: []}; }
}

export function logWorker(root, cfg, id, kind, note = '') {
  const nowZ = nowInZone(cfg), file = logFile(root, cfg);
  mkdirSync(dirname(file), {recursive: true});
  appendFileSync(file, `${nowZ.stamp}\t${nowZ.epochMs}\t${id}\t${kind}\t${clip(String(note).replace(/[\t\r\n]+/g, ' '), 120)}\n`);
}

export function noteWorkerJob(root, cfg, input) {
  if (!/send_message$/.test(String(input?.tool_name || ''))) return;
  const session = String(input.tool_input?.session_id || ''), w = session && loadRoster(root, cfg).workers.find(x => x.session === session);
  if (w) logWorker(root, cfg, w.id, 'job', input.tool_input?.message || '');
}

export function noteWorkerWord(root, cfg, text) {
  const roster = loadRoster(root, cfg).workers;
  for (const m of String(text || '').matchAll(/<cross-session-message\s+from-session="([^"]+)"/g)) {
    const w = roster.find(x => x.session === m[1]);
    if (w) logWorker(root, cfg, w.id, 'word', 'relayed message');
  }
}

export function cmdWorker(root, cfg, pos) {
  const [id, kind, ...note] = pos, want = String(id || '').toLowerCase(), {workers} = loadRoster(root, cfg);
  const name = workers.find(x => x.id.toLowerCase() === want)?.id || workers.flatMap(x => x.slots).find(s => s.toLowerCase() === want);
  if (!name || !['job', 'word'].includes(kind)) fail(`usage: recollector worker <id or slot on ${cfg.recordsDir}/workers.json> job|word [note]`);
  logWorker(root, cfg, name, kind, note.join(' '));
  console.log(`${name}: ${kind} recorded`);
}

export function workerStates(root, cfg, {cache = null} = {}) {
  const {workers} = loadRoster(root, cfg);
  if (!workers.length) return [];
  const units = workers.flatMap(w => [{...w, slot: false},
    ...w.slots.map(s => ({id: s, session: '', slots: [], mail: [s.toLowerCase()], parent: w.id, slot: true}))]);
  const last = new Map(units.map(u => [u.id, {job: 0, word: 0}]));
  if (existsSync(logFile(root, cfg))) for (const line of readFileSync(logFile(root, cfg), 'utf8').split('\n')) {
    const [, ms, id, kind] = line.split('\t'), s = last.get(id);
    if (s && (kind === 'job' || kind === 'word')) s[kind] = Math.max(s[kind], Number(ms) || 0);
  }
  const entries = cache?.mailEntries ?? listMailEntries(root, cfg);
  for (const e of entries) {
    const to = String(e.path || '').split('/').slice(-2)[0].toLowerCase(), base = String(e.base || '').toLowerCase();
    for (const u of units) {
      const from = u.mail.some(id => new RegExp(`^\\d{8}t\\d{4,6}z-${id}-`).test(base));
      const s = last.get(u.id);
      if (from) s.word = Math.max(s.word, e.epochMs || 0);
      else if (u.mail.includes(to)) s.job = Math.max(s.job, e.epochMs || 0);
    }
  }
  return units.map(u => ({...u, ...last.get(u.id)}));
}

const lastBusy = u => u.slot ? Math.max(u.job, u.word) : u.job;
const counts = u => u.slot || !u.slots.length;
const ago = (ms, now) => `${Math.max(1, Math.round((now - ms) / 3600e3))}h ago`;
export function idleWorkers(root, cfg, {cache = null, olderThanMs = IDLE_MS} = {}) {
  const now = nowInZone(cfg).epochMs;
  return workerStates(root, cfg, {cache}).filter(u => counts(u) && now - lastBusy(u) > olderThanMs);
}
const hours = (u, now) => `${Math.max(1, Math.round((now - lastBusy(u)) / 3600e3))}h`;
const unitName = u => u.slot ? `${u.id} (${u.parent})` : u.id;

export function idleTopLines(root, cfg, {lane = null, cache = null} = {}) {
  const roster = loadRoster(root, cfg);
  if (!roster.workers.length || (lane && roster.lane && roster.lane !== lane.id)) return [];
  const now = nowInZone(cfg).epochMs, idle = idleWorkers(root, cfg, {cache});
  if (!idle.length) return [];
  return [`IDLE (${idle.length} with no job from the lead for over ${IDLE_MS / 3600e3}h: give ${idle.length === 1 ? 'it' : 'each'} a job now, then recollector worker <id> job):`,
    ...idle.map(u => `- IDLE ${unitName(u)}: ${lastBusy(u) ? `no ${u.slot ? 'mail' : 'job'} for ${hours(u, now)}` : `no ${u.slot ? 'mail' : 'job'} on record`}`)];
}

export function idleHookLines(root, cfg) {
  const roster = loadRoster(root, cfg), mine = readMyLane(root);
  if (!roster.workers.length || !mine || (roster.lane && roster.lane !== mine)) return [];
  return idleTopLines(root, cfg);
}

export function teamBlock(root, cfg, {cache = null} = {}) {
  const roster = loadRoster(root, cfg);
  if (!roster.workers.length) return null;
  const now = nowInZone(cfg).epochMs, entries = cache?.mailEntries ?? listMailEntries(root, cfg);
  const states = workerStates(root, cfg, {cache: {mailEntries: entries}}), idle = states.filter(u => counts(u) && now - lastBusy(u) > IDLE_MS);
  const lines = [`TEAM (${roster.workers.length} on ${cfg.recordsDir}/workers.json${idle.length ? `, ${idle.length} idle over ${IDLE_MS / 3600e3}h: give ${idle.length === 1 ? 'it' : 'each'} a job now` : ''}):`,
    ...idle.map(w => `- IDLE ${idleLine(w, now)}`), ...states.filter(w => !idle.includes(w)).map(w => `- ${idleLine(w, now)}`)];
  const un = unlistedSenders(cfg, roster, entries, now);
  if (un.length) lines.push(`- NOT ON THE ROSTER: ${un.join(', ')} ${un.length === 1 ? 'mails' : 'mail'} the team (last 48h). Add ${un.length === 1 ? 'it' : 'each'} to ${cfg.recordsDir}/workers.json, or to its others list`);
  return lines;
}

function unlistedSenders(cfg, roster, entries, now) {
  const known = new Set([...roster.workers.flatMap(w => [w.id.toLowerCase(), ...w.mail, ...w.slots.map(s => s.toLowerCase())]), ...roster.others, 'all',
    String(cfg.raw?.mail?.inbox || 'lead').toLowerCase(), ...Object.keys(cfg.raw?.lanes || {}).map(l => l.toLowerCase())]);
  const out = new Set();
  for (const e of entries) {
    if (now - (e.epochMs || 0) > 48 * 3600e3 || !String(e.base || '').toLowerCase().endsWith('.md')) continue;
    const from = /^\d{8}t\d{4,6}z-([a-z0-9]+)-/.exec(String(e.base || '').toLowerCase())?.[1];
    if (from && !known.has(from)) out.add(from);
  }
  return [...out].sort();
}

export function teamBoardLines(root, cfg, {lane = null, cache = null} = {}) {
  const roster = loadRoster(root, cfg);
  if (!roster.workers.length || (lane && roster.lane && roster.lane !== lane.id)) return [];
  return teamBlock(root, cfg, {cache}) || [];
}

export function idleLine(w, now) {
  return `${w.slot ? `${w.id} (${w.parent})` : `${w.id}${w.slots.length ? ` (${w.slots.join(', ')})` : ''}`}: ${w.job ? `last job ${ago(w.job, now)}` : 'no job on record'}, ${w.word ? `last word ${ago(w.word, now)}` : 'no word on record'}`;
}


