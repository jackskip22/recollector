import {loadDecisions, loadProcedures} from './core.mjs';

export const SIZE_DEFAULTS = {decisions: 150, procedureKB: 60, procedureSteps: 12};

export function recordsSize(root, cfg) {
  const lim = {...SIZE_DEFAULTS, ...(cfg.raw?.size || {})};
  const live = (loadDecisions(root, cfg).items || []).filter(d => d.status === 'live');
  const procs = (loadProcedures(root, cfg).items || []).filter(p => !/^Retired:/i.test(p.title || ''));
  const procKB = Math.round(procs.reduce((n, p) => n + Buffer.byteLength(p.rawText || p.body || ''), 0) / 1024);
  const longProcs = procs.filter(p => (String(p.body || '').match(/^\d+\.\s/gm) || []).length > lim.procedureSteps).map(p => p.id);
  return {lim, decisions: live.length, leadCalls: live.filter(d => !d.words?.length).length, procedures: procs.length, procKB, longProcs};
}

export function sizeLines(root, cfg) {
  try {
    const s = recordsSize(root, cfg), over = [];
    if (s.decisions > s.lim.decisions) over.push(`${s.decisions} live decisions (keep under ${s.lim.decisions}; ${s.leadCalls} are the lead's calls with none of his words)`);
    if (s.procKB > s.lim.procedureKB) over.push(`procedures ${s.procKB} KB (keep under ${s.lim.procedureKB} KB)`);
    if (s.longProcs.length) over.push(`${s.longProcs.length} procedure${s.longProcs.length === 1 ? '' : 's'} over ${s.lim.procedureSteps} steps (${s.longProcs.slice(0, 3).join(', ')})`);
    if (!over.length) return [];
    return [`RECORDS TOO BIG: ${over.join(', ')}. Burn before you add: recollector burn. A new rule replaces an old one; a lesson rewrites a step, never adds one.`];
  } catch { return []; }
}
