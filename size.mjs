import {loadDecisions, loadProcedures} from './core.mjs';

export const SIZE_DEFAULTS = {decisions: 150};

export function recordsSize(root, cfg) {
  const lim = {...SIZE_DEFAULTS, ...(cfg.raw?.size || {})};
  const live = (loadDecisions(root, cfg).items || []).filter(d => d.status === 'live');
  const procs = (loadProcedures(root, cfg).items || []).filter(p => !/^Retired:/i.test(p.title || ''));
  const inSteps = carriedWhole(live, procs).length;
  return {lim, decisions: live.length, leadCalls: live.filter(d => !d.words?.length).length, inSteps, procedures: procs.length};
}

const SKIP = new Set('about after agent agents always before every never other their there these which while with without would'.split(' '));
const stems = text => [...new Set((String(text || '').toLowerCase().match(/[a-z][a-z0-9]{3,}/g) || []).filter(x => !SKIP.has(x)).map(x => x.slice(0, 5)))];
export function saysIt(title, step) {
  const want = stems(title), have = new Set(stems(step));
  return want.length >= 2 && want.filter(x => have.has(x)).length >= Math.max(2, Math.ceil(want.length * 0.4));
}
export function carriedWhole(live, procs) {
  const by = new Map();
  for (const p of procs) for (const line of String(p.body || '').split('\n').filter(l => /^\s*\d+\.\s/.test(l)))
    for (const c of line.match(/\d{4}-\d{2}-\d{2}#w-[\w-]+/g) || []) by.set(c, [...(by.get(c) || []), {id: p.id, line}]);
  const out = [];
  for (const d of live) {
    if (!d.words?.length || !d.words.every(c => by.has(c))) continue;
    const saying = [...new Set(d.words.flatMap(c => by.get(c).filter(s => saysIt(d.title, s.line)).map(s => s.id)))];
    if (saying.length) out.push({id: d.id, title: d.title, procs: saying});
  }
  return out;
}

export function sizeLines(root, cfg) {
  try {
    const s = recordsSize(root, cfg), over = [];
    if (s.decisions <= s.lim.decisions) return [];
    return [`RECORDS TOO BIG: ${s.decisions} live decisions (keep under ${s.lim.decisions}: ${s.leadCalls} have no words of the person, ${s.inSteps} are already carried whole by procedure steps). Burn those first: recollector burn --full names each. A new rule replaces an old one.`];
  } catch { return []; }
}
