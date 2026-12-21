import {existsSync, mkdirSync, readFileSync, readdirSync, renameSync} from 'node:fs';
import {join} from 'node:path';
import {
  archiveDecisions, carriedWhole, clip, decisionCitedMs, decisionsShown, decisionUpdatedMs,
  findDecisions, hasPersonCite, isPersonWords, loadDecisions, loadFundamentals, loadProcedures,
  loadWords, nowInZone, productContract, rulingsLogs, saysIt, withRecordsLock, writeFileAtomic,
} from './core.mjs';

export {archiveDecisions, carriedWhole, productContract, rulingsLogs, saysIt};

const ONE_OFF = /\b(?:tonight|today|this (?:morning|evening|afternoon|week)|tomorrow(?: night| morning)?|right now)\b/i;
const RESTRICT = /\b(never|always|must|do not|don't|refuse[sd]?|forbid\w*)\b/i;
const STORY = /\b\d{1,2} (?:Nov|Dec|Jan)\b|\b\d{1,2}:\d{2}\b|"[^"]{12,}"/;
const STOP = new Set(('the and for with that this are was its into from they them their each when then than there what which while will would '
  + 'have has had not but any one it a an of to in on at by or as be is if so do no all every never always must only you your our we '
  + 'lead item step steps job jobs run runs file files tool tools use used make made say says said gets goes keep kept stays stay').split(' '));
const SUBJECT_SKIP = new Set('about after agent agents always before every never other their there these which while with without would'.split(' '));
const wordsOf = s => new Set(String(s || '').toLowerCase().replace(/[^a-z0-9 ]/g, ' ').split(/\s+/).filter(w => w.length >= 4 && !STOP.has(w)));
const sentences = text => String(text || '').split(/(?<=[.!?])\s+(?=[A-Z`(])/).map(s => s.trim()).filter(Boolean);


export const SIZE_DEFAULTS = {decisions: 150};

export function recordsSize(root, cfg) {
  const lim = {...SIZE_DEFAULTS, ...(cfg.raw?.size || {})};
  const live = (loadDecisions(root, cfg).items || []).filter(d => d.status === 'live');
  const procs = (loadProcedures(root, cfg).items || []).filter(p => !/^Retired:/i.test(p.title || ''));
  const inSteps = carriedWhole(live, procs).length;
  return {lim, decisions: live.length, leadCalls: live.filter(d => !d.words?.length).length, inSteps, procedures: procs.length};
}

export function sizeLines(root, cfg) {
  try {
    const s = recordsSize(root, cfg);
    if (s.decisions <= s.lim.decisions) return [];
    return [`RECORDS TOO BIG: ${s.decisions} live decisions (keep under ${s.lim.decisions}: ${s.leadCalls} have no words of the person, ${s.inSteps} are already carried whole by procedure steps). Burn those first: recollector burn --full names each. A new rule replaces an old one.`];
  } catch { return []; }
}


function grounds(root, cfg) {
  const decided = (loadDecisions(root, cfg).items || []).filter(d => d.status === 'live' && d.words?.length)
    .map(d => ({id: d.id, w: wordsOf(`${d.title} ${d.body || ''}`.slice(0, 1200))}));
  return [...decided, ...loadFundamentals(root, cfg).map((f, i) => ({id: `fundamental-${i + 1}`, w: wordsOf(f)}))];
}
function covered(rule, ground) {
  const w = wordsOf(rule);
  if (w.size < 3) return true;
  for (const g of ground) { let n = 0; for (const x of w) if (g.w.has(x)) n++; if (n / w.size >= 0.35) return true; }
  return false;
}
function procedureRules(root, cfg) {
  const dir = join(root, cfg.recordsDir || 'records', 'procedures'), out = [];
  if (!existsSync(dir)) return out;
  for (const f of readdirSync(dir).filter(f => f.endsWith('.md')).sort()) {
    const text = readFileSync(join(dir, f), 'utf8');
    if (/^title:\s*"?Retired:/m.test(text)) continue;
    for (const m of text.matchAll(/^(\d+)\.\s+(.+)$/gm)) out.push({where: `records/procedures/${f} step ${m[1]}`, text: m[2], step: true});
  }
  return out;
}
function fileRules(root, paths) {
  const out = [];
  for (const p of paths || []) {
    const abs = join(root, p);
    if (!existsSync(abs)) continue;
    readFileSync(abs, 'utf8').split('\n').forEach((l, i) => {
      for (const s of sentences(l.replace(/^\s*[-*]\s+/, ''))) if (RESTRICT.test(s)) out.push({where: `${p}:${i + 1}`, text: s});
    });
  }
  return out;
}

export function subjectWords(d, byCite) {
  if (!byCite) return null;
  for (const c of d.words || []) { const w = byCite.get(c); if (w && !w.source && w.quote) return {cite: c, quote: w.quote}; }
  const toks = [...new Set(String(d.title || '').toLowerCase().match(/[a-z0-9.]{4,}/g) || [])].filter(x => !SUBJECT_SKIP.has(x));
  if (toks.length < 2) return null;
  const need = Math.max(2, Math.ceil(toks.length * 0.6));
  for (const [c, w] of byCite) {
    if (!w?.quote || w.source === 'relay' || !(isPersonWords(w) || !w.source)) continue;
    const q = w.quote.toLowerCase();
    if (toks.filter(x => q.includes(x)).length >= need) return {cite: c, quote: w.quote};
  }
  return null;
}

export function burn(root, cfg) {
  const ground = grounds(root, cfg), found = [];
  let byCite = null;
  try { byCite = loadWords(root, cfg).byCite; } catch {}
  const cites = t => [...String(t).matchAll(/\d{4}-\d{2}-\d{2}#w-[\w-]+/g)].map(m => m[0]);
  const ownWords = t => Boolean(byCite && cites(t).some(c => isPersonWords(byCite.get(c))));
  const saidBy = (sentence, t) => {
    const q = cites(t).map(c => byCite?.get(c)).filter(w => isPersonWords(w) && w.quote).map(w => w.quote.toLowerCase()).join(' ');
    const plain = sentence.replace(/\d{4}-\d{2}-\d{2}#w-[\w-]+/g, ' ').toLowerCase();
    const toks = [...new Set((plain.match(/[a-z][a-z0-9.]{3,}/g) || []).map(x => x.replace(/\.+$/, '')))].filter(x => x.length > 3 && !SUBJECT_SKIP.has(x));
    return toks.length < 2 || toks.filter(x => q.includes(x.slice(0, 5))).length >= Math.max(2, Math.ceil(toks.length * 0.3));
  };
  for (const r of procedureRules(root, cfg)) {
    const why = [], prose = r.text.replace(/`[^`]*`/g, '');
    if (STORY.test(prose)) why.push('tells a story (a date, a time or a quote) instead of how the job is done');
    const restricting = sentences(prose).filter(s => RESTRICT.test(s) && !covered(s, ground));
    const own = ownWords(r.text), bare = own ? restricting.filter(x => !saidBy(x, r.text)) : restricting;
    if (bare.length) why.push(own ? `its cited words do not say this: "${clip(bare[0], 110)}"` : `restricts with nothing of the person's behind it: "${clip(bare[0], 110)}"`);
    if (why.length) found.push({...r, why});
  }
  for (const r of fileRules(root, cfg.raw?.burn?.paths)) if (!covered(r.text, ground)) found.push({...r, why: ["restricts with nothing of the person's behind it"]});
  const rulings = rulingsLogs(cfg), nowMs = nowInZone(cfg).epochMs, allDecisions = loadDecisions(root, cfg).items || [];
  for (const d of allDecisions) {
    if (d.status !== 'live' || productContract(d, rulings)) continue;
    const where = `records/decisions/${d.id}.md`;
    if (!hasPersonCite(d, byCite)) {
      const seen = subjectWords(d, byCite);
      const why = seen ? `may rest on their words: read ${seen.cite} ("${clip(seen.quote, 80)}"); it stands unless newer words or the live product contradict it`
        : `no cite of their words found${RESTRICT.test(d.title) ? ' for a rule that restricts' : ''}: find their words for it and add the cite; it stands unless newer words or the live product contradict it`;
      found.push({where, id: d.id, text: d.title, decision: true, why: [why]});
    } else if (ONE_OFF.test(d.title) && nowMs - Date.parse(String(d.updated || '').slice(0, 10)) > 2 * 86400e3) {
      found.push({where, id: d.id, text: d.title, decision: true, why: ['about a moment that has passed']});
    }
  }
  const live = allDecisions.filter(d => d.status === 'live' && !productContract(d, rulings));
  const procs = (loadProcedures(root, cfg).items || []).filter(p => !/^Retired:/i.test(p.title || ''));
  for (const c of carriedWhole(live, procs)) {
    const why = `its words are carried by ${c.procs.join(', ')}: once that step says what it decides, archive it --because "carried by ${c.procs[0]}"`;
    const f = found.find(x => x.id === c.id);
    if (f) { f.carried = c.procs; f.why.push(why); } else found.push({where: `records/decisions/${c.id}.md`, id: c.id, text: c.title, decision: true, carried: c.procs, why: [why]});
  }
  const kept = cfg.raw?.burn?.kept || {};
  return {at: nowInZone(cfg).stamp, found: found.filter(f => !String(kept[f.where] || '').trim())};
}

export function burnLines(r, {full = false} = {}) {
  if (!r.found.length) return ['RULE BURNER: nothing to burn.'];
  const out = [`RULE BURNER (${r.found.length}, ${r.at}): rules nothing of the person's stands behind. Delete each that does not serve their words, or say in one line why it stays. Fewer rules, deliberately.`];
  for (const f of r.found.slice(0, full ? undefined : 12)) out.push(f.decision ? `- ${f.id}: ${f.why.join('; ')}` : `- ${f.where}: ${f.why.join('; ')}${f.step ? '' : `\n    "${clip(f.text, 140)}"`}`);
  if (!full && r.found.length > 12) out.push(`  + ${r.found.length - 12} more: recollector burn --full`);
  if (r.found.some(f => f.decision)) out.push('No cite found is not a reason to archive. Archive a decision only on a contradiction you can name, one at a time: recollector burn --archive <id> --because "<their newer word or what the live product shows>"');
  return out;
}

export function cmdBurn(root, cfg, flags) {
  if (flags.archive) {
    const ids = String(flags.archive === true ? '' : flags.archive).split(/[\s,]+/).filter(Boolean);
    const because = flags.because && flags.because !== true ? String(flags.because) : '';
    if (ids.length !== 1 || !because.trim()) {
      console.log('Nothing archived. Archive one decision at a time, with the contradiction that overtook it:');
      console.log('  recollector burn --archive <decision id> --because "<their newer word (date#w-id) or what the live product shows>"');
      console.log('No cite of their words found is not a contradiction: find their words, or leave the decision live.');
      return 1;
    }
    const done = archiveDecisions(root, cfg, ids, because);
    console.log(`Archived ${done.length} decision${done.length === 1 ? '' : 's'} to records/archive/decisions. Commit them with the records.`);
    return 0;
  }
  const r = burn(root, cfg);
  for (const l of burnLines(r, {full: Boolean(flags.full)})) console.log(l);
  return 0;
}

export function burnBoardLine(root, cfg) {
  try { const r = burn(root, cfg); return r.found.length ? `RULE BURNER (${r.at}): ${r.found.length} rules to burn (recollector burn).` : ''; } catch { return ''; }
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
  if (moved.length) out.push(`SHELF: moved ${moved.length} decisions to the archive (${moved[0].why}${moved.length > 1 ? ', oldest first' : ''}). Nothing is lost: recollector brief --all finds them, and the hooks bring one back when their words match the work.${plan.waiting ? ` ${plan.waiting} more go next time.` : ''}`);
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
