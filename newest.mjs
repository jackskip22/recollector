import {clip, isHisWords, isLiveWork, loadProcedures, loadWork, loadWords, shortStamp} from './core.mjs';

const GENERIC = new Set(['video', 'videos', 'converter', 'converters', 'app', 'apps', 'the', 'for', 'and', 'jpeg', 'xl', 'jxl', 'image', 'images', 'sync', 'plugin', 'plugins', 'android', 'windows', 'ios', 'web']);
export const isStatus = q => String(q || '').length <= 200 && STATUS_RE.test(q);
export const STATUS_RE = /\b(?:submitted|submit(?:ted)? to|released|published|shipped|is live|are live|went live|now live|live now|approved|rejected|awaiting review|in review|done|finished|cancel(?:l)?ed|dropped|declined)\b/i;
const PLATFORMS = [[/\b(?:play|android|google)\b/i, /\b(?:android|play)\b/i], [/\b(?:windows|microsoft|msix)\b/i, /\b(?:windows|microsoft|msix)\b/i], [/\b(?:ios|iphone|ipad|app store|apple|testflight)\b/i, /\b(?:ios|iphone|ipad|apple|app store)\b/i], [/\b(?:website|site|web)\b/i, /\b(?:website|site|web|page)\b/i]];
const esc = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

export function products(root, cfg, procedures = null) {
  const out = new Map();
  for (const p of procedures || loadProcedures(root, cfg).items) {
    if (!p.spec) continue;
    const names = [...new Set([...(out.get(p.spec)?.names || []), ...p.names, p.spec.replace(/-/g, ' ')].filter(Boolean))];
    out.set(p.spec, {spec: p.spec, names});
  }
  for (const prod of out.values()) {
    const words = prod.names.flatMap(n => n.toLowerCase().split(/[^a-z0-9.]+/)).filter(t => t.length >= 4 && !GENERIC.has(t) && !/^\d/.test(t));
    const alts = [...prod.names.map(n => esc(n.toLowerCase()).replace(/\s+/g, '\\s*')), ...new Set(words.map(esc))];
    prod.re = new RegExp(`(^|[^a-z0-9])(${alts.join('|')})(?![a-z0-9])`, 'i');
  }
  return [...out.values()];
}

export const named = (prods, text) => prods.filter(p => p.re.test(String(text || '')));

export function newestOn(prod, wordsData, {limit = 4, nowMs = Date.now()} = {}) {
  const ms = w => Date.parse(String(w.time || w.date || '').replace(' AWST', '+08:00').replace(' UTC', 'Z').replace(' ', 'T')) || Date.parse(w.date || '') || 0;
  const recent = w => isStatus(w.quote) && nowMs - ms(w) < 14 * 864e5;
  return wordsData.allEntries.filter(w => isHisWords(w) && !w.supersededBy && prod.re.test(w.quote))
    .sort((a, b) => Number(recent(b)) - Number(recent(a)) || ms(b) - ms(a)).slice(0, limit);
}

export function newestLines(root, cfg, query, {wordsData = null, procedures = null} = {}) {
  const prods = named(products(root, cfg, procedures), query);
  if (!prods.length) return [];
  const data = wordsData || loadWords(root, cfg), out = [];
  for (const prod of prods) {
    const found = newestOn(prod, data);
    if (!found.length) continue;
    out.push(`HIS NEWEST WORDS ON ${prod.names[0].toUpperCase()} (newest first, status first; they outrank anything older below):`);
    for (const w of found) out.push(`- ${shortStamp(w.time || w.date)}${isStatus(w.quote) ? ' STATUS' : ''}: "${clip(w.quote.replace(/\s+/g, ' '), 150)}" (${w.cite})`);
  }
  return out;
}

export function statusLines(root, cfg, text, {workItems = null, procedures = null} = {}) {
  if (!isStatus(text)) return [];
  const prods = named(products(root, cfg, procedures), text);
  if (!prods.length) return [];
  const plat = PLATFORMS.filter(([said]) => said.test(text)).map(([, item]) => item);
  const items = (workItems || loadWork(root, cfg).items).filter(w => isLiveWork(w, cfg) && (!plat.length || plat.some(re => re.test(w.title)))), out = [];
  for (const prod of prods) {
    const open = items.filter(w => prod.re.test(w.title));
    if (!open.length) continue;
    out.push(`HE GAVE A STATUS FOR ${prod.names[0].toUpperCase()}: close or update its open items this turn, so nobody keeps working past his word:`);
    for (const w of open.slice(0, 4)) out.push(`- ${w.id}: ${clip(w.title, 100)}${w.next ? ` (next: ${clip(w.next, 60)})` : ''}`);
    if (open.length > 4) out.push(`- and ${open.length - 4} more (recollector brief ${prod.spec})`);
  }
  return out;
}
