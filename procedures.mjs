import {spawnSync} from 'node:child_process';
import {join} from 'node:path';
import {escRegex, fail, findRecord, formatList, loadDecisions, loadProcedures, nowInZone, onMatchers, parseList, PROCEDURE_KEY_ORDER, serializeFrontMatter, writeFileAtomic} from './core.mjs';

export const PAGE_LINES = 40, PAGE_CHARS = 4000;
export const CITE_RE = /\d{4}-\d\d-\d\d#w-[\w-]+/g;
const citesIn = text => [...new Set(String(text || '').match(CITE_RE) || [])];
const stepRe = /^(\d+)\. /;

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
  const page = p => String(p.body || '').trim(), long = jobs.filter(p => page(p).split('\n').length > PAGE_LINES || page(p).length > PAGE_CHARS);
  return {overlaps, noOwner: jobs.filter(p => !p.owner), long};
}

export function putStep(root, cfg, id, rule, cites, {at = 0, replacing = [], replacingTitles = []} = {}) {
  const entry = findRecord(root, cfg, 'procedures', id, loadProcedures);
  if (!entry) fail(`procedure not found: ${id} (recollector procedure --title "<the job>" --when "<its words>" --owner "<who>" makes it)`);
  const meta = entry.meta, lines = entry.body.trim().split('\n'), steps = lines.map((l, i) => [i, stepRe.exec(l)]).filter(([, m]) => m);
  const holding = cite => steps.find(([i]) => citesIn(lines[i]).includes(cite));
  const said = title => steps.find(([i]) => lines[i].replace(stepRe, '').replace(/\s*\([^)]*#w-[^)]*\)\s*$/, '').replace(/\.$/, '').trim() === String(title).trim().replace(/\.$/, ''));
  const restated = () => steps.find(([i]) => { const c = citesIn(lines[i]); return c.length && cites.length > c.length && c.every(x => cites.includes(x)); });
  const target = at ? steps.find(([, m]) => Number(m[1]) === Number(at)) : [...replacing.map(holding), ...replacingTitles.map(said), said(rule), restated()].find(Boolean);
  if (at && !target) fail(`procedure ${id} has no step ${at}`);
  const text = `${String(rule).trim().replace(/\.?$/, '.')}${cites.length ? ` (${cites.join(', ')})` : ''}`;
  let step, gone = [];
  if (target) {
    const [i, m] = target;
    gone = citesIn(lines[i]).filter(c => !cites.includes(c));
    step = Number(m[1]); lines[i] = `${step}. ${text}`;
  } else {
    step = (steps.length ? Number(steps.at(-1)[1][1]) : 0) + 1;
    lines.push(`${step}. ${text}`);
  }
  const keep = new Set(citesIn(lines.join('\n'))), replaced = gone.filter(c => !keep.has(c));
  const words = formatList([...new Set([...parseList(meta.words).filter(c => !replaced.includes(c)), ...cites])]);
  const out = {...meta, words, replaced: formatList([...new Set([...parseList(meta.replaced), ...replaced])]), updated: nowInZone(cfg).stamp};
  writeFileAtomic(entry.absPath, serializeFrontMatter(out, lines.join('\n'), PROCEDURE_KEY_ORDER));
  return {id: meta.id || id, step, replaced};
}

export function lostCites(root, cfg, procedures = loadProcedures(root, cfg).items) {
  const dir = join(cfg.recordsDir, 'procedures');
  const log = spawnSync('git', ['-C', root, 'log', '--format=', '-p', '--no-color', '--', dir], {encoding: 'utf8', maxBuffer: 1 << 28, timeout: 30000});
  if (log.status !== 0) return [];
  const ever = new Map(), file = /^\+\+\+ b\/.*\/procedures\/(.+)\.md$/;
  let at = '';
  for (const line of log.stdout.split('\n')) {
    const m = file.exec(line);
    if (m) { at = m[1]; continue; }
    if (line.startsWith('+') && !line.startsWith('+++')) for (const c of citesIn(line)) if (!ever.has(c)) ever.set(c, at);
  }
  const specs = new Set(procedures.filter(p => p.spec).map(p => p.id)), now = new Set(), gone = new Set();
  for (const d of loadDecisions(root, cfg).items) if (d.status === 'live' && d.specs?.length) for (const c of d.words) now.add(c);
  for (const p of procedures) {
    for (const c of citesIn(`${p.meta?.words || ''}\n${p.body}`)) now.add(c);
    for (const c of parseList(p.meta?.replaced)) gone.add(c);
  }
  return [...ever].filter(([c, id]) => !now.has(c) && !gone.has(c) && !specs.has(id) && !id.startsWith('product-')).map(([cite, id]) => ({cite, id}));
}
export function procedureFaultLines(procedures, {root = '', cfg = null} = {}) {
  const {overlaps, noOwner, long} = procedureFaults(procedures), out = [];
  const lost = root && cfg ? lostCites(root, cfg, procedures) : [];
  if (lost.length) out.push(`RULES LOST FROM PROCEDURES (${lost.length}; the person's words a procedure carried and none carries now: put each back as a step of its procedure with recollector decide --into, or name the newer words that replaced it with recollector procedure update <id> --replaced <cite>):`,
    ...lost.slice(0, 5).map(x => `- ${x.cite} (was in ${x.id})`), ...(lost.length > 5 ? [`  + ${lost.length - 5} more: recollector procedures --lost`] : []));
  if (long.length) out.push(`PROCEDURES LONGER THAN A PAGE (${long.length}; ${PAGE_LINES} lines or ${PAGE_CHARS} characters: move what a tool can do into it): ${long.map(p => p.id).join(', ')}`);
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
