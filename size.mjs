import {loadDecisions, loadProcedures} from './core.mjs';

export const SIZE_DEFAULTS = {decisions: 150};

export function recordsSize(root, cfg) {
  const lim = {...SIZE_DEFAULTS, ...(cfg.raw?.size || {})};
  const live = (loadDecisions(root, cfg).items || []).filter(d => d.status === 'live');
  const procs = (loadProcedures(root, cfg).items || []).filter(p => !/^Retired:/i.test(p.title || ''));
  const carried = new Set(procs.flatMap(p => String(p.body || '').match(/\d{4}-\d{2}-\d{2}#w-[\w-]+/g) || []));
  const inSteps = live.filter(d => d.words?.length && d.words.every(c => carried.has(c))).length;
  return {lim, decisions: live.length, leadCalls: live.filter(d => !d.words?.length).length, inSteps, procedures: procs.length};
}

export function sizeLines(root, cfg) {
  try {
    const s = recordsSize(root, cfg), over = [];
    if (s.decisions <= s.lim.decisions) return [];
    return [`RECORDS TOO BIG: ${s.decisions} live decisions (keep under ${s.lim.decisions}: ${s.leadCalls} have no words of the person, ${s.inSteps} are already carried whole by procedure steps). Burn those first: recollector burn. A new rule replaces an old one.`];
  } catch { return []; }
}
