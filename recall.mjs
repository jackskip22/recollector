import {execFileSync} from 'node:child_process';
import {existsSync, readFileSync} from 'node:fs';
import {join} from 'node:path';
import {CLOSED_STATUSES, clip, formatAge, laneGroup, parseTimestamp, shortStamp, stampMs} from './core.mjs';
import {isJobItem, jobOf} from './jobs-view.mjs';

const DAY = 24 * 3600000, STILL = 6 * 3600000;
const READY = /\b(?:returned|filed|proved|ready to (?:land|push|merge)|in review|reviewed|PR \d+ (?:open|green|ready))\b/i;
const quiet = w => ['idea', 'parked'].includes(laneGroup(w)) || ['parked', 'idea'].includes(w.status);
const unowned = w => !w.holder || /^(?:the )?lead\b/i.test(w.holder);

export function progressMs(w, cfg, now) {
  const lines = String(w.body || '').split('\n');
  for (let i = lines.length - 1; i >= 0; i--) {
    const m = /^- (\d{4}-\d{2}-\d{2} \d{2}:\d{2}(?: [A-Za-z]+)?): (.*)$/.exec(lines[i]);
    if (!m || (/^holder\b/.test(m[2]) && !/;\s*(?:next|status|outcome)\b/.test(m[2]))) continue;
    return stampMs(m[1], cfg, now) || 0;
  }
  return stampMs(w.updated, cfg, now) || 0;
}

export function heldBranches(root, cfg) {
  const file = join(root, cfg.raw?.dispositions || 'handover/dispositions.tsv');
  if (!existsSync(file)) return [];
  const last = new Map();
  for (const row of readFileSync(file, 'utf8').split('\n')) { const c = row.split('\t'); if (c.length >= 3 && /^[^\s]+$/.test(c[0])) last.set(c[0], {branch: c[0], kind: c[2], why: c[3] || '', when: c[1] || ''}); }
  return [...last.values()].filter(d => d.kind === 'held');
}

export function briefJobs(matches, items) {
  const open = items.filter(w => !CLOSED_STATUSES.has(w.status)), count = new Map();
  for (const m of matches) {
    const c = m.candidate; if (c.kind !== 'work') continue;
    const j = isJobItem(c, open) ? c.id : jobOf(c); if (j) count.set(j, (count.get(j) || 0) + m.matched * m.matched * (j === c.id ? 4 : 1));
  }
  return [...count.entries()].sort((a, b) => b[1] - a[1]).map(([id]) => open.find(w => w.id === id)).filter(Boolean);
}

export function recallLines(root, cfg, {matches, items, terms, now, match, max = 6}) {
  const out = [], open = items.filter(w => !CLOSED_STATUSES.has(w.status)), age = w => now.epochMs - (progressMs(w, cfg, now) || now.epochMs);
  const jobs = briefJobs(matches, items).slice(0, 2);
  for (const j of jobs) {
    const pieces = open.filter(w => jobOf(w) === j.id && !quiet(w) && (unowned(w) || age(w) > DAY)).sort((a, b) => age(b) - age(a));
    if (!pieces.length) continue;
    out.push(`UNFINISHED ON ${clip(j.title.replace(/^Job:\s*/i, ''), 70)} (${pieces.length} with no owner or unmoved a day, oldest first; move or hand on each before new work):`);
    for (const w of pieces.slice(0, max)) out.push(`- ${clip(w.title, 100)} [${w.holder || 'NO OWNER'}] (${formatAge(age(w))} ago) [${w.id.slice(0, 40)}]`);
    if (pieces.length > max) out.push(`  + ${pieces.length - max} more: recollector jobs ${j.id}`);
  }
  const held = heldBranches(root, cfg).map(d => ({d, m: match({id: d.branch, title: d.branch, body: d.why, tags: []}, terms)})).filter(x => x.m.matched >= Math.min(2, terms.length));
  if (held.length) {
    out.push(`HELD BRANCHES ON THIS (${held.length}; held is no fate: each needs an open item with an owner, or lands, or is dropped by name):`);
    for (const {d} of held.slice(0, max)) out.push(`- ${d.branch}: ${clip(d.why, 110)}`);
  }
  const top = jobs[0];
  if (top) {
    const above = open.filter(w => isJobItem(w, open) && w.order < top.order).sort((a, b) => a.order - b.order).map(j => ({j, n: open.filter(w => jobOf(w) === j.id && !quiet(w) && (unowned(w) || age(w) > STILL)).length})).filter(x => x.n);
    if (above.length) out.unshift(`HIGHER-RANKED WORK WAITS: ${above.map(({j, n}) => `${j.id} (${n} with no owner or unmoved 6 hours)`).join(', ')}. Do it first unless the person's newest words ask for this.`);
  }
  return out;
}

export function landedIds(root) {
  try {
    const dir = execFileSync('git', ['-C', root, 'rev-parse', '--git-common-dir'], {encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 5000}).trim();
    const r = JSON.parse(readFileSync(join(dir.startsWith('/') ? dir : join(root, dir), 'recollector-reconcile.json'), 'utf8'));
    return new Set((r.done || []).map(d => d.id));
  } catch { return new Set(); }
}
export function leadStillLines(work, cfg, now, L = null, landed = new Set()) {
  const lead = new RegExp(`^(?:the )?${cfg.raw?.lead || 'lead'}\\b`, 'i'), age = w => now.epochMs - (progressMs(w, cfg, now) || now.epochMs);
  const still = work.filter(w => !w.id.startsWith('job-') && !CLOSED_STATUSES.has(w.status) && !quiet(w) && lead.test(w.holder || '') && age(w) > STILL).sort((a, b) => age(b) - age(a));
  const n = L ? 4 : 10, out = [];
  const ready = work.filter(w => !w.id.startsWith('job-') && !CLOSED_STATUSES.has(w.status) && !quiet(w) && !landed.has(w.id) && READY.test(`${w.status} ${w.next}`) && age(w) > DAY).sort((a, b) => age(b) - age(a));
  if (ready.length) out.push(`READY BUT NOT LANDED ${ready.length} (no real progress for a day; land it or say what stops it; oldest first): ${ready.slice(0, n).map(w => `${w.id.slice(0, 40)} [${clip(w.holder || 'NO OWNER', 12)}] (${formatAge(age(w))})`).join(', ')}${ready.length > n ? `, + ${ready.length - n} more` : ''}`);
  if (!still.length) return out;
  return [...out, `THE LEAD HOLDS ${still.length} ITEMS UNMOVED 6 HOURS (move, hand on or drop each; oldest first): ${still.slice(0, n).map(w => `${w.id.slice(0, 40)} (${formatAge(age(w))})`).join(', ')}${still.length > n ? `, + ${still.length - n} more` : ''}`];
}

export function yourMoves(workItems, cfg, nowZ, lane = null) {
  const dueMs = w => parseTimestamp(w.due || '', nowZ.offsetMs, cfg.timezone)?.epochMs ?? Infinity;
  const prio = w => ({P0: 0, P1: 1, P2: 2}[w.priority] ?? 3);
  return workItems
    .filter(w => !CLOSED_STATUSES.has(w.status) && !['parked', 'idea'].includes(w.status) && w.tags.some(t => t.toLowerCase() === 'owner') && (!lane || !w.meta.lane || w.meta.lane === lane.id))
    .sort((a, b) => dueMs(a) - dueMs(b) || prio(a) - prio(b) || (a.minutes ?? Infinity) - (b.minutes ?? Infinity) || stampMs(b.updated, cfg, nowZ) - stampMs(a.updated, cfg, nowZ) || a.id.localeCompare(b.id));
}

export function formatYourMove(w, cfg, nowZ, L = null) {
  const parts = [`${clip(w.title, L ? L.title : 120)}${w.minutes ? ` (${w.minutes} min)` : ''}`];
  if (w.next) parts.push(`next: ${clip(w.next, L ? (L.next || 40) : 110)}`);
  if (w.due) { const dueTs = parseTimestamp(w.due, nowZ.offsetMs, cfg.timezone); parts.push(`due ${shortStamp(w.due)}${dueTs && dueTs.epochMs < nowZ.epochMs ? ' OVERDUE' : ''}`); }
  return `- ${parts.join(' | ')} [${w.id.slice(0, 40)}]`;
}

export function unpushedLines(root, cfg, nowMs = Date.now()) {
  const git = (...a) => execFileSync('git', ['-C', root, ...a], {encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 5000}).trim();
  let up;
  try { up = git('rev-parse', '--abbrev-ref', '@{u}'); } catch {
    try { const b = git('rev-parse', '--abbrev-ref', 'HEAD'); git('rev-parse', '--verify', `origin/${b}`); up = `origin/${b}`; } catch { return []; }
  }
  let times;
  try { times = git('log', '--format=%ct', `${up}..HEAD`).split('\n').filter(Boolean).map(Number); } catch { return []; }
  if (!times.length) return [];
  const oldest = Math.min(...times) * 1000, minutes = Math.round((nowMs - oldest) / 60000);
  if (minutes < (cfg.raw?.unpushedMinutes ?? 30)) return [];
  const how = cfg.raw?.recordsPush ? `: ${cfg.raw.recordsPush}` : '';
  return [`RECORDS NOT PUSHED: ${times.length} commit${times.length === 1 ? '' : 's'} here that ${up} lacks, the oldest ${minutes} minutes old. No other session sees them until they are pushed${how}`];
}

export function orphanLines(root, cfg, work, L = null) {
  let raw;
  try { raw = JSON.parse(readFileSync(join(root, cfg.recordsDir || 'records', 'workers.json'), 'utf8')); } catch { return []; }
  const r = {workers: (raw.workers || []).filter(w => w && w.id), others: (raw.others || []).map(o => String(o).toLowerCase())};
  if (!r.workers.length) return [];
  const known = new Set([...r.workers.flatMap(w => [w.id, ...(w.slots || [])]).map(x => String(x).toLowerCase()), ...r.others]);
  const gone = (work || []).filter(w => !/^(done|closed|declined|archived)/i.test(String(w.status || ''))).filter(w => {
    const id = String(w.holder || '').trim().split(/[\s(]/)[0];
    const low = id.toLowerCase();
    return /^[A-Z]{1,5}\d+$/.test(id) && !known.has(low) && !r.others.some(o => o.endsWith('*') && low.startsWith(o.slice(0, -1)));
  });
  if (!gone.length) return [];
  const show = gone.slice(0, 8).map(w => `${w.id} [${String(w.holder).split(/[\s(]/)[0]}]`).join(', ');
  return [`HELD BY GONE WORKERS ${gone.length} (not on ${cfg.recordsDir}/workers.json; move each now): ${show}${gone.length > 8 ? `, + ${gone.length - 8} more` : ''}`];
}
