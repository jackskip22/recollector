import {existsSync, mkdirSync, readFileSync, renameSync} from 'node:fs';
import {join} from 'node:path';
import {archiveDecisions, carriedWhole, decisionCitedMs, decisionsShown, decisionUpdatedMs, findDecisions, hasPersonCite, loadDecisions, loadProcedures, loadWords, nowInZone, productContract, rulingsLogs, saysIt, withRecordsLock, writeFileAtomic} from './core.mjs';

export {archiveDecisions, carriedWhole, productContract, rulingsLogs, saysIt};

const STOP = new Set(('the and for with that this are was its into from they them their each when then than there what which while will would '
  + 'have has had not but any one it a an of to in on at by or as be is if so do no all every never always must only you your our we '
  + 'lead item step steps job jobs run runs file files tool tools use used make made say says said gets goes keep kept stays stay').split(' '));
const wordsOf = s => new Set(String(s || '').toLowerCase().replace(/[^a-z0-9 ]/g, ' ').split(/\s+/).filter(w => w.length >= 4 && !STOP.has(w)));
const sentences = text => String(text || '').split(/(?<=[.!?])\s+(?=[A-Z`(])/).map(s => s.trim()).filter(Boolean);



function covered(rule, ground) {
  const w = wordsOf(rule);
  if (w.size < 3) return true;
  for (const g of ground) { let n = 0; for (const x of w) if (g.w.has(x)) n++; if (n / w.size >= 0.35) return true; }
  return false;
}


export const SHELF_DEFAULTS = {budget: 150, idleDays: 14, agentDays: 14, warmupDays: 7, perRun: 100};
const DAY = 864e5;
const settings = cfg => ({...SHELF_DEFAULTS, ...(cfg?.raw?.shelf || {})});
const dirOf = (root, cfg, ...p) => join(root, cfg?.recordsDir || 'records', ...p);
const shelfFile = (root, cfg) => dirOf(root, cfg, 'shelf.tsv');
const today = cfg => nowInZone(cfg).dateStr;
const dayMs = date => (date ? Date.parse(`${date}T00:00:00Z`) : 0);
const addDays = (date, n) => new Date(Date.parse(`${date}T00:00:00Z`) + n * DAY).toISOString().slice(0, 10);

export function readShelf(root, cfg) {
  const file = shelfFile(root, cfg), out = {since: '', shown: new Map(), agent: new Map()};
  if (!existsSync(file)) return out;
  for (const line of readFileSync(file, 'utf8').split('\n')) {
    const since = /^# since (\d{4}-\d\d-\d\d)/.exec(line);
    if (since) { out.since = since[1]; continue; }
    const [id, date, agent] = line.split('\t'), day = /^\d{4}-\d\d-\d\d$/;
    if (id && day.test(date || '')) out.shown.set(id, date);
    if (id && day.test(agent || '')) out.agent.set(id, agent);
  }
  return out;
}

function writeShelf(root, cfg, shelf) {
  const ids = [...new Set([...shelf.shown.keys(), ...shelf.agent.keys()])].sort();
  const rows = ids.map(id => [id, shelf.shown.get(id) || '-', ...(shelf.agent.has(id) ? [shelf.agent.get(id)] : [])].join('\t'));
  writeFileAtomic(shelfFile(root, cfg), `# since ${shelf.since}\n${rows.join('\n')}\n`);
}

export function noteShown(root, cfg, ids) {
  try {
    if (!existsSync(dirOf(root, cfg))) return;
    withRecordsLock(root, () => {
      const shelf = readShelf(root, cfg), day = today(cfg);
      let changed = !shelf.since;
      shelf.since ||= day;
      for (const id of ids || []) if (id && shelf.shown.get(id) !== day) { shelf.shown.set(id, day); changed = true; }
      if (changed) writeShelf(root, cfg, shelf);
    });
  } catch {}
}

decisionsShown.push((root, cfg, ids) => noteShown(root, cfg, ids));

const lastUsedMs = (d, shelf, byCite, cfg) => Math.max(dayMs(shelf.shown.get(d.id)), decisionUpdatedMs(d, cfg) || 0, decisionCitedMs(d, byCite, cfg) || 0);

export function shelfPlan(root, cfg, {byCite = null, nowMs = nowInZone(cfg).epochMs, decisions = null} = {}) {
  const s = settings(cfg), shelf = readShelf(root, cfg), day = new Date(nowMs).toISOString().slice(0, 10);
  byCite ||= loadWords(root, cfg).byCite;
  const live = (decisions || loadDecisions(root, cfg).items).filter(d => d.status === 'live');
  const personSet = new Set(live.filter(d => hasPersonCite(d, byCite)).map(d => d.id));
  const rulings = rulingsLogs(cfg || {}), contract = new Set(live.filter(d => productContract(d, rulings)).map(d => d.id));
  const movable = live.filter(d => !(d.pin && personSet.has(d.id)) && !contract.has(d.id)).map(d => ({d, used: lastUsedMs(d, shelf, byCite, cfg)})).sort((a, b) => a.used - b.used);
  const agent = new Map(live.filter(d => !personSet.has(d.id) && !contract.has(d.id)).map(d => [d.id, shelf.agent.get(d.id) || day]));
  const warm = !shelf.since || nowMs - dayMs(shelf.since) < s.warmupDays * DAY;
  const moves = [];
  for (const [id, since] of [...agent].sort((a, b) => a[1].localeCompare(b[1]))) if (nowMs - dayMs(since) > s.agentDays * DAY) moves.push({id, why: `an agent's rule, ${s.agentDays} days without the person's words`});
  const agentGone = id => moves.some(m => m.id === id);
  if (!warm) {
    for (const x of movable) if (!agentGone(x.d.id) && nowMs - x.used > s.idleDays * DAY) moves.push({id: x.d.id, why: `not shown for ${s.idleDays} days`});
    const over = movable.length - moves.length - s.budget;
    for (const x of movable.filter(x => !moves.some(m => m.id === x.d.id)).slice(0, Math.max(0, over))) moves.push({id: x.d.id, why: `over the shelf's ${s.budget}`});
  }
  const lapse = [...agent.values()].sort()[0] || '';
  return {live: live.length, kept: live.length - movable.length, movable: movable.length, budget: s.budget, warm, since: shelf.since, warmupDays: s.warmupDays, agent, agentDays: s.agentDays, firstLapse: lapse && addDays(lapse, s.agentDays + 1), moves: moves.slice(0, s.perRun), waiting: Math.max(0, moves.length - s.perRun)};
}

function moveDecisionFile(root, cfg, id, from, to) {
  const src = dirOf(root, cfg, ...from, `${id}.md`), dest = dirOf(root, cfg, ...to);
  if (!existsSync(src)) return false;
  mkdirSync(dest, {recursive: true});
  renameSync(src, join(dest, `${id}.md`));
  return true;
}

export function tidyShelf(root, cfg, opts = {}) {
  return withRecordsLock(root, () => {
    const plan = shelfPlan(root, cfg, opts);
    const moved = plan.moves.filter(m => moveDecisionFile(root, cfg, m.id, ['decisions'], ['archive', 'decisions']));
    try {
      const shelf = readShelf(root, cfg), hadSince = Boolean(shelf.since), was = [...shelf.agent].join();
      shelf.since ||= today(cfg);
      shelf.agent = new Map([...plan.agent].filter(([id]) => !moved.some(m => m.id === id)).concat([...shelf.agent].filter(([id]) => moved.some(m => m.id === id))));
      if ([...shelf.agent].join() !== was || !hadSince) writeShelf(root, cfg, shelf);
    } catch {}
    return {plan, moved};
  });
}

export function shelfLines(plan, moved = []) {
  const out = [], unpinned = plan.movable - moved.length;
  if (moved.length) out.push(`SHELF: moved ${moved.length} decisions to the archive (${moved[0].why}${moved.length > 1 ? ', oldest first' : ''}). Nothing is lost: recollector about --all finds them, and the hooks bring one back when their words match the work.${plan.waiting ? ` ${plan.waiting} more go next time.` : ''}`);
  const agents = [...(plan.agent?.keys() || [])].filter(id => !moved.some(m => m.id === id)).length;
  if (agents) out.push(`SHELF: ${agents} agent's rules carry no words that code can check are the person's. Each lapses ${plan.agentDays} days after the shelf first saw it${plan.firstLapse ? ` (first on ${plan.firstLapse})` : ''}, unless a cite to their own words is added.`);
  if (plan.warm && unpinned > plan.budget) out.push(`SHELF: ${unpinned} decisions on the shelf, budget ${plan.budget}. From ${plan.since ? addDays(plan.since, plan.warmupDays) : 'next week'} the ones no hook has shown for 14 days move to the archive by themselves.`);
  return out;
}

export function loadArchived(root, cfg) {
  const dir = dirOf(root, cfg, 'archive', 'decisions');
  if (!existsSync(dir)) return [];
  const fake = {...cfg, recordsDir: join(cfg?.recordsDir || 'records', 'archive')};
  return loadDecisions(root, fake).items.filter(d => d.status === 'live').map(d => ({...d, archived: true}));
}

export function restore(root, cfg, id) {
  return withRecordsLock(root, () => {
    const ok = moveDecisionFile(root, cfg, id, ['archive', 'decisions'], ['decisions']);
    if (ok) noteShown(root, cfg, [id]);
    return ok;
  });
}

export async function fromArchive(root, cfg, text, {byCite, minScore = 6, limit = 2} = {}) {
  const liveProcs = new Set(loadProcedures(root, cfg).items.filter(p => !/^Retired:/i.test(p.title || '')).map(p => p.id));
  const pool = loadArchived(root, cfg).filter(d => {
    if (!hasPersonCite(d, byCite)) return false;
    const carried = /^carried (?:whole )?by procedure (\S+)/i.exec(String(d.meta?.archived_because || ''));
    if (carried && liveProcs.has(carried[1])) return false;
    return true;
  });
  if (!pool.length) return [];
  const found = findDecisions(root, cfg, text, {decisions: pool, wordsByCite: byCite, minScore: minScore - 1, narrow: true, withMeta: true})
    .filter(x => x.score >= minScore && x.rareHits >= 1 && x.headHits >= 1).slice(0, limit).map(x => x.d);
  return found.filter(d => restore(root, cfg, d.id));
}
