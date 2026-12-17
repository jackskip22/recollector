import {CLOSED_STATUSES, clip, laneGroup, parseList} from './core.mjs';

const PIECE_TAG = /^job:(.+)$/i;
export const jobOf = w => (w.tags || parseList(w.meta?.tags)).map(t => PIECE_TAG.exec(String(t))?.[1]?.trim()).find(Boolean) || '';
export const isJobItem = (w, items) => (w.tags || parseList(w.meta?.tags)).some(t => String(t).toLowerCase() === 'job') || items.some(p => p !== w && jobOf(p) === w.id);

export function jobBoardLines({work, items, moveIds = new Set(), askedIds = new Set(), compact = false, level = 0, L = null, line, byOldest}) {
  const open = work.filter(w => !CLOSED_STATUSES.has(w.status)), jobIds = new Set(open.filter(w => isJobItem(w, open)).map(w => w.id));
  if (!jobIds.size) return null;
  const rank = {flight: 0, waiting: 1, next: 2}, order = (a, b) => rank[laneGroup(a)] - rank[laneGroup(b)] || (laneGroup(a) === 'next' ? a.order - b.order : 0) || byOldest(a, b);
  const live = open.filter(w => !jobIds.has(w.id) && w.status !== 'closing' && rank[laneGroup(w)] !== undefined && !moveIds.has(w.id) && !askedIds.has(w.id)).sort(order);
  const loose = live.filter(w => !jobIds.has(jobOf(w)) && items.includes(w)), out = [];
  const jobs = open.filter(w => jobIds.has(w.id)).sort((a, b) => a.order - b.order || a.title.localeCompare(b.title));
  if (loose.length) {
    out.push(`NOT UNDER A JOB (${loose.length}; put each under its job: item update <id> --job <job-id>, or make it a job: --tags job):`);
    for (const w of loose.slice(0, compact ? 6 : Infinity)) out.push(line(w));
    if (compact && loose.length > 6) out.push(`  + ${loose.length - 6} more: recollector jobs`);
  }
  out.push(`JOBS (${jobs.length}; each stays open until every piece under it has landed or been dropped by name; recollector jobs <id> shows one whole):`);
  const perJob = compact ? [3, 2, 2, 1][level] ?? 1 : Infinity;
  for (const j of jobs) {
    const pieces = live.filter(w => jobOf(w) === j.id), quiet = open.filter(w => jobOf(w) === j.id && ['idea', 'parked'].includes(laneGroup(w))).length;
    out.push(`JOB ${clip(j.title.replace(/^Job:\s*/i, ''), L ? L.title + 20 : 140)} [${j.holder || 'NO OWNER'}]: ${pieces.length} open${quiet ? `, ${quiet} idea or parked` : ''}${j.status === 'closing' ? ', closing' : ''} [${j.id}]`);
    for (const w of pieces.slice(0, perJob)) out.push(`  ${line(w)}`);
    if (pieces.length > perJob) out.push(`    + ${pieces.length - perJob} more: recollector jobs ${j.id}`);
  }
  return out;
}
