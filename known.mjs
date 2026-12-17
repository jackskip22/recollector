import {clip, isLiveWork, latestItemTimestamp, loadWork, nowInZone, parseTimestamp, stampMs, textStems, topicGroups} from './core.mjs';

const KNOWN_RECENT_MS = 72 * 3600e3, KNOWN_LOG_LINES = 6;
const SHORT_STOP = new Set(['am', 'as', 'at', 'be', 'by', 'do', 'go', 'he', 'if', 'it', 'me', 'my', 'no', 'or', 'so', 'up', 'us', 'we']);
const bookkeeping = note => /^(?:question set|question answered|words -> [^—]*)$/i.test(note.trim());

export function matchLiveItems(items, text, cfg, {textOf = w => w.title, groups: explicitGroups = null, now = null} = {}) {
  const groups = (explicitGroups || topicGroups(text, cfg)).filter(g => g.some(s => !SHORT_STOP.has(s)));
  if (!groups.length) return [];
  const live = items.filter(w => isLiveWork(w, cfg));
  if (!live.length) return [];
  const entries = live.map(w => ({w, stems: textStems(textOf(w))}));
  const df = groups.map(g => entries.filter(x => g.some(s => x.stems.has(s))).length);
  const scored = [];
  for (const x of entries) {
    let score = 0, hits = 0;
    groups.forEach((g, i) => {
      if (!df[i] || !g.some(s => x.stems.has(s))) return;
      const idf = Math.log2((entries.length + 2) / (df[i] + 1));
      score += 1 + idf * 1.5;
      hits++;
    });
    if (hits > 0) scored.push({w: x.w, score, hits});
  }
  if (!scored.length) return [];
  const maxScore = Math.max(...scored.map(x => x.score)), maxHits = Math.max(...scored.map(x => x.hits));
  if (groups.length >= 2 && maxHits < 2) return [];
  const cut = maxHits >= 2 ? maxScore * 0.65 : maxScore * 0.5;
  const nowZ = now || nowInZone(cfg, new Date(Number(Date.parse(process.env.RECOLLECTOR_NOW || '')) || Date.now()));
  const touched = w => stampMs(w.updated, cfg, nowZ) || latestItemTimestamp(w, nowZ, cfg)?.epochMs || 0;
  return scored.filter(x => x.score >= cut).map(x => x.w).sort((a, b) => touched(a) - touched(b) || a.id.localeCompare(b.id));
}

export function knownItemLines(root, cfg, text, {items = null, limit = 3} = {}) {
  const groups = topicGroups(text, cfg);
  if (groups.length < 2) return [];
  const nowMs = Number(Date.parse(process.env.RECOLLECTOR_NOW || '')) || Date.now(), nowZ = nowInZone(cfg, new Date(nowMs));
  const logOf = w => (w.body?.split(/^## Log\b.*$/m)[1] || '').split('\n').map(l => /^- (\d{4}-\d{2}-\d{2} \d{2}:\d{2})[^:]*: (.*)$/.exec(l)).filter(Boolean)
    .map(m => ({ts: parseTimestamp(m[1], nowZ.offsetMs, cfg.timezone)?.epochMs || 0, hm: m[1].slice(11), note: m[2]})).filter(e => e.ts && e.ts <= nowMs);
  const pool = (items || loadWork(root, cfg).items).filter(w => isLiveWork(w, cfg) ||
    (w.status === 'done' && nowMs - (latestItemTimestamp(w, nowZ, cfg)?.epochMs || 0) <= KNOWN_RECENT_MS));
  const stems = pool.map(w => { const log = logOf(w); return {w, log, head: textStems(w.title), body: textStems(`${w.status} ${w.next} ${log.map(e => e.note).join(' ')}`)}; });
  const df = groups.map(g => stems.filter(x => g.some(s => x.head.has(s) || x.body.has(s))).length);
  const scored = [];
  for (const x of stems) {
    let score = 0, headHits = 0, hits = 0;
    groups.forEach((g, i) => {
      const idf = Math.log2((stems.length + 2) / (df[i] + 1));
      if (g.some(s => x.head.has(s))) { score += 1 + idf * 1.5; headHits++; hits++; }
      else if (g.some(s => x.body.has(s))) { score += 0.5 + idf * 0.5; hits++; }
    });
    if (headHits >= 1 && hits >= 3) scored.push({...x, score});
  }
  scored.sort((a, b) => b.score - a.score);
  const top = scored.slice(0, limit).filter((x, i, all) => x.score >= all[0].score / 2);
  if (!top.length) return [];
  const out = ['KNOWN ON THIS (what the records already hold: read it before you answer):'];
  for (const {w, log} of top) {
    out.push(`- ${clip(w.title, 160)} [${clip(w.status, 90)}] (${w.id})`);
    for (const e of log.filter(e => !bookkeeping(e.note)).slice(-KNOWN_LOG_LINES)) out.push(`    ${e.hm}: ${clip(e.note.replace(/^words -> [^—]*— /, ''), 200)}`);
  }
  return out;
}
