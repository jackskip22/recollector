import {escRegex, onMatchers, parseList} from './core.mjs';

export function procedureFaults(procedures) {
  const jobs = procedures.filter(p => !p.spec && !(p.tags || []).includes('archived'));
  const onParts = p => String(p.on || '').split(',').map(x => x.trim().toLowerCase()).filter(Boolean);
  const overlaps = [];
  for (let i = 0; i < jobs.length; i++) for (let j = i + 1; j < jobs.length; j++) {
    const a = jobs[i], b = jobs[j], shared = onParts(a).filter(x => onParts(b).includes(x));
    const wa = parseList(a.when).map(x => x.toLowerCase()), wb = parseList(b.when).map(x => x.toLowerCase());
    const both = wa.filter(x => wb.includes(x)), small = Math.min(wa.length, wb.length);
    if (shared.length) overlaps.push({a, b, why: `both own ${shared.slice(0, 2).join(', ')}`});
    else if (both.length >= 3 && small && both.length / small >= 0.5) overlaps.push({a, b, why: `share ${both.length} of ${small} terms: ${both.slice(0, 4).join(', ')}`});
  }
  return {overlaps, noOwner: jobs.filter(p => !p.owner)};
}
export function procedureFaultLines(procedures) {
  const {overlaps, noOwner} = procedureFaults(procedures), out = [];
  if (overlaps.length) out.push(`PROCEDURES WRITTEN TWICE (${overlaps.length}; one per job: merge each pair into one and keep the other's steps):`,
    ...overlaps.slice(0, 5).map(o => `- ${o.a.id} and ${o.b.id}: ${o.why}`), ...(overlaps.length > 5 ? [`  + ${overlaps.length - 5} more: recollector procedures`] : []));
  if (noOwner.length) out.push(`PROCEDURES WITH NO OWNER (${noOwner.length}; one owner each: set owner: in its file): ${noOwner.slice(0, 6).map(p => p.id).join(', ')}${noOwner.length > 6 ? ', ...' : ''}`);
  return out;
}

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
