import {existsSync, readFileSync} from 'node:fs';
import {join} from 'node:path';
import {clip, draftQuestions, formatAge, isHisWords, isLiveWork, laneLogFile, latestItemTimestamp, loadProcedures, loadWork, loadWords, nowInZone, readMyLane, shortStamp, splitProseSentences, stampMs} from './core.mjs';
import {procedureFaultLines} from './procedures.mjs';
import {incomingLines} from './incoming.mjs';
import {healthLines} from './record-health.mjs';
import {jobLines} from './jobs.mjs';
import {readCache} from './reconcile.mjs';

const DAY = 24 * 3600e3;
const STATUS = /\b(?:(?:re)?submitted|in review|pending (?:approval|review)|approved|rejected|(?:is|are|now|went) live|released|published|cancel+ed)\b/i;
const NOTICE = /^(?:Permission granted for this exact command|accept edits on)/i;
const INACTIVE = new Set(['parked', 'idea', 'queued']);
const tsv = file => (existsSync(file) ? readFileSync(file, 'utf8').split('\n').filter(l => l && !l.startsWith('#')).map(l => l.split('\t')) : []);
const branchMs = x => Date.parse(String(x?.last || '').replace(' ', 'T')) || 0;

export function unmovedLines(root, cfg, {now = null, items = null, rec} = {}) {
  const nowZ = now || nowInZone(cfg, new Date(Number(Date.parse(process.env.RECOLLECTOR_NOW || '')) || Date.now()));
  const work = items || loadWork(root, cfg).items;
  const byId = new Map(work.map(w => [w.id, w]));
  const cache = rec !== undefined ? rec : readCache(root);
  const branches = [...(cache?.unfolded || [])]
    .sort((a, b) => branchMs(b) - branchMs(a) || String(a.branch || '').localeCompare(String(b.branch || '')))
    .slice(0, 2);
  const touched = w => stampMs(w.updated, cfg, nowZ) || latestItemTimestamp(w, nowZ, cfg)?.epochMs || 0;
  const active = work
    .filter(w => isLiveWork(w, cfg) && !INACTIVE.has(String(w.status || '').trim().toLowerCase()))
    .sort((a, b) => touched(a) - touched(b) || a.id.localeCompare(b.id))
    .slice(0, 3);
  if (!branches.length && !active.length) return [];
  const lines = ['UNMOVED (every lane and unlaned — each leaves only when landed, moved or closed):'];
  for (const x of branches) {
    const ms = branchMs(x), age = ms ? `${formatAge(Math.max(0, nowZ.epochMs - ms))} ago` : (x.last || 'no time');
    const held = (x.holders || []).map(id => byId.get(id)).filter(Boolean);
    const holder = held.length ? `${clip(held[0].holder || 'nobody', 30)} (${held[0].id})` : (x.holders?.length ? x.holders.join(', ') : 'nobody');
    const next = held[0]?.next ? clip(held[0].next, 90) : (x.subject ? `fold or record why not ("${clip(x.subject, 65)}")` : 'fold or record why not');
    lines.push(`- ${x.branch} (${age}, ${holder}) | next: ${next}`);
  }
  for (const w of active) {
    const ms = touched(w), age = ms ? `${formatAge(Math.max(0, nowZ.epochMs - ms))} ago` : 'no time';
    const holder = w.holder ? clip(w.holder, 30) : 'nobody';
    lines.push(`- ${w.id} (${age}, ${holder}) | next: ${w.next ? clip(w.next, 90) : 'none'}`);
  }
  return lines;
}

export function todayLines(root, cfg) {
  const now = nowInZone(cfg, new Date(Number(Date.parse(process.env.RECOLLECTOR_NOW || '')) || Date.now()));
  const at = stamp => stampMs(stamp, cfg, now);
  const fresh = stamp => { const age = now.epochMs - at(stamp); return age >= 0 && age < DAY; };
  const mine = readMyLane(root), seen = new Set(), out = [];
  const his = [nowInZone(cfg, new Date(now.epochMs - DAY)).dateStr, now.dateStr].flatMap(day => loadWords(root, cfg, day).allEntries)
    .filter(w => isHisWords(w) && !NOTICE.test(w.quote) && (!mine || w.lane === mine) && fresh(w.time) && !seen.has(w.quote) && seen.add(w.quote))
    .sort((a, b) => at(a.time) - at(b.time));
  const asked = his.length ? draftQuestions(his.at(-1).quote).slice(0, 3) : [];
  if (asked.length) out.push(`HE ASKED, ${shortStamp(his.at(-1).time)} (answer these first):`, ...asked.map(q => `- ${clip(q.text, 200)}`));
  out.push(...jobLines(root, cfg), ...unmovedLines(root, cfg, {now}));
  const status = his.toReversed().flatMap(w => splitProseSentences(w.quote).filter(s => STATUS.test(s)).map(s => `- ${shortStamp(w.time)}: "${clip(s, 200)}"`)).slice(0, 5);
  if (status.length) out.push('HIS STATUS WORDS (24h):', ...status);
  const done = [...tsv(join(root, cfg.recordsDir, 'shipped.tsv')).map(r => [r[0], `shipped: ${r[1]}`]),
    ...tsv(laneLogFile(root, cfg)).map(r => [r[0], `landed: ${r[2]}${r[3] ? `: ${r[3]}` : ''}`])]
    .filter(r => fresh(r[0])).sort((a, b) => at(b[0]) - at(a[0]));
  if (done.length) out.push(`SHIPPED AND LANDED (24h, ${done.length}):`, ...done.slice(0, 8).map(r => `- ${shortStamp(r[0])} ${clip(r[1], 150)}`));
  const counts = {};
  out.push(...incomingLines(root, cfg, {nowMs: now.epochMs, counts}));
  const health = healthLines(root, cfg, {now, loose: counts.loose === undefined ? undefined : counts.loose + counts.incoming});
  out.push(...procedureFaultLines(loadProcedures(root, cfg).items, {root, cfg}));
  return ['TODAY (facts, not rules):', ...health, ...out];
}

export function cmdToday(root, cfg) { for (const l of todayLines(root, cfg)) console.log(l); }
