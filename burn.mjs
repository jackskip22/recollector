import {existsSync, mkdirSync, readFileSync, readdirSync, renameSync, statSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {clip, hasPersonCite, isHisWords, loadDecisions, loadFundamentals, loadProcedures, loadWords, nowInZone} from './core.mjs';
import {carriedWhole} from './size.mjs';

const ONE_OFF = /\b(?:tonight|today|this (?:morning|evening|afternoon|week)|tomorrow(?: night| morning)?|right now)\b/i;
const RESTRICT = /\b(never|always|must|do not|don't|refuse[sd]?|forbid\w*)\b/i;
const STORY = /\b\d{1,2} (?:Nov|Dec|Jan)\b|\b\d{1,2}:\d{2}\b|"[^"]{12,}"/;
const STOP = new Set(('the and for with that this are was his its into from they them their each when then than there what which while will would '
  + 'have has had not but any one its it a an of to in on at by or as be is if so do no all every never always must only you your our we he him '
  + 'lead item step steps job jobs run runs file files tool tools use used make made say says said gets goes keep kept stays stay').split(' '));
const words = s => new Set(String(s || '').toLowerCase().replace(/[^a-z0-9 ]/g, ' ').split(/\s+/).filter(w => w.length >= 4 && !STOP.has(w)));

function sentences(text) { return String(text || '').split(/(?<=[.!?])\s+(?=[A-Z`(])/).map(s => s.trim()).filter(Boolean); }

function grounds(root, cfg) {
  const decided = (loadDecisions(root, cfg).items || []).filter(d => d.status === 'live' && d.words?.length).map(d => ({id: d.id, w: words(`${d.title} ${d.body || ''}`.slice(0, 1200))}));
  return [...decided, ...loadFundamentals(root, cfg).map((f, i) => ({id: `fundamental-${i + 1}`, w: words(f)}))];
}
function covered(rule, ground) {
  const w = words(rule); if (w.size < 3) return true;
  let best = 0;
  for (const g of ground) { let n = 0; for (const x of w) if (g.w.has(x)) n++; best = Math.max(best, n / w.size); if (best >= 0.35) return true; }
  return best >= 0.35;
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
    const abs = join(root, p); if (!existsSync(abs)) continue;
    const lines = readFileSync(abs, 'utf8').split('\n');
    lines.forEach((l, i) => { for (const s of sentences(l.replace(/^\s*[-*]\s+/, ''))) if (RESTRICT.test(s)) out.push({where: `${p}:${i + 1}`, text: s}); });
  }
  return out;
}

export const rulingsLogs = cfg => (cfg.logs || cfg.raw?.logs || []).filter(l => l?.format === 'numbered' && l.path).map(l => l.path);
export function productContract(d, rulings) {
  if (d.test) return true;
  const src = String(d.meta?.source || '').split(/[,;]/).map(s => s.trim().replace(/#.*$/, '')).filter(Boolean);
  return src.length > 0 && src.every(s => rulings.includes(s));
}

const SUBJECT_SKIP = new Set('about after agent agents always before every never other their there these which while with without would rapier'.split(' '));
export function subjectWords(d, byCite) {
  if (!byCite) return null;
  for (const c of d.words || []) { const w = byCite.get(c); if (w && !w.source && w.quote) return {cite: c, quote: w.quote}; }
  const toks = [...new Set(String(d.title || '').toLowerCase().match(/[a-z0-9.]{4,}/g) || [])].filter(x => !SUBJECT_SKIP.has(x));
  if (toks.length < 2) return null;
  const need = Math.max(2, Math.ceil(toks.length * 0.6));
  for (const [c, w] of byCite) {
    if (!w?.quote || w.source === 'relay' || !(isHisWords(w) || !w.source)) continue;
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
  const ownWords = t => !!byCite && cites(t).some(c => isHisWords(byCite.get(c)));
  const saidBy = (sentence, t) => {
    const q = cites(t).map(c => byCite?.get(c)).filter(w => isHisWords(w) && w.quote).map(w => w.quote.toLowerCase()).join(' ');
    const plain = sentence.replace(/\d{4}-\d{2}-\d{2}#w-[\w-]+/g, ' ').toLowerCase();
    const toks = [...new Set((plain.match(/[a-z][a-z0-9.]{3,}/g) || []).map(x => x.replace(/\.+$/, '')))].filter(x => x.length > 3 && !SUBJECT_SKIP.has(x));
    return toks.length < 2 || toks.filter(x => q.includes(x.slice(0, 5))).length >= Math.max(2, Math.ceil(toks.length * 0.3));
  };
  for (const r of procedureRules(root, cfg)) {
    const why = [];
    const prose = r.text.replace(/`[^`]*`/g, '');
    if (STORY.test(prose)) why.push('tells a story (a date, a time or a quote) instead of how the job is done');
    const restricting = sentences(prose).filter(s => RESTRICT.test(s) && !covered(s, ground));
    const own = ownWords(r.text), bare = own ? restricting.filter(x => !saidBy(x, r.text)) : restricting;
    if (bare.length) why.push(own ? `its cited words do not say this: "${clip(bare[0], 110)}"` : `restricts with nothing of his behind it: "${clip(bare[0], 110)}"`);
    if (why.length) found.push({...r, why});
  }
  for (const r of fileRules(root, cfg.raw?.burn?.paths)) if (!covered(r.text, ground)) found.push({...r, why: ['restricts with nothing of his behind it']});
  const rulings = rulingsLogs(cfg);
  const nowMs = nowInZone(cfg).epochMs;
  for (const d of loadDecisions(root, cfg).items || []) {
    if (d.status !== 'live' || productContract(d, rulings)) continue;
    const where = `records/decisions/${d.id}.md`;
    if (!hasPersonCite(d, byCite)) {
      const seen = subjectWords(d, byCite);
      const why = seen ? `may rest on his words: read ${seen.cite} ("${clip(seen.quote, 80)}"); it stands unless newer words or the live product contradict it`
        : `no cite of his found${RESTRICT.test(d.title) ? ' for a rule that restricts' : ''}: find his words for it and add the cite; it stands unless newer words or the live product contradict it`;
      found.push({where, id: d.id, text: d.title, decision: true, why: [why]});
    }
    else if (ONE_OFF.test(d.title) && nowMs - Date.parse(String(d.updated || '').slice(0, 10)) > 2 * 86400e3) found.push({where, id: d.id, text: d.title, decision: true, why: ['about a moment that has passed']});
  }
  const live = (loadDecisions(root, cfg).items || []).filter(d => d.status === 'live' && !productContract(d, rulings));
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
  const out = [`RULE BURNER (${r.found.length}, ${r.at}): rules nothing of his stands behind. Delete each that does not serve his words, or say in one line why it stays. Fewer rules, deliberately.`];
  for (const f of r.found.slice(0, full ? undefined : 12)) out.push(f.decision ? `- ${f.id}: ${f.why.join('; ')}` : `- ${f.where}: ${f.why.join('; ')}${f.step ? '' : `\n    "${clip(f.text, 140)}"`}`);
  if (!full && r.found.length > 12) out.push(`  + ${r.found.length - 12} more: recollector burn --full`);
  if (r.found.some(f => f.decision)) out.push('No cite found is not a reason to archive. Archive a decision only on a contradiction you can name, one at a time: recollector burn --archive <id> --because "<his newer word or what the live product shows>"');
  return out;
}

export function archiveDecisions(root, cfg, ids, because = '') {
  const from = join(root, cfg.recordsDir || 'records', 'decisions'), to = join(root, cfg.recordsDir || 'records', 'archive', 'decisions'), done = [];
  mkdirSync(to, {recursive: true});
  const stamp = nowInZone(cfg).stamp, reason = String(because).replace(/\s+/g, ' ').trim();
  for (const id of ids) {
    const src = join(from, `${id}.md`);
    if (!existsSync(src) || !statSync(src).isFile()) { console.log(`no live decision ${id}`); continue; }
    if (reason) {
      const text = readFileSync(src, 'utf8');
      if (text.startsWith('---\n')) writeFileSync(src, `---\narchived: ${stamp}\narchived_because: ${reason}\n${text.slice(4)}`);
    }
    renameSync(src, join(to, `${id}.md`)); done.push(id);
  }
  return done;
}

export function cmdBurn(root, cfg, flags) {
  if (flags.archive) {
    const ids = String(flags.archive === true ? '' : flags.archive).split(/[\s,]+/).filter(Boolean);
    const because = flags.because && flags.because !== true ? String(flags.because) : '';
    if (ids.length !== 1 || !because.trim()) {
      console.log('Nothing archived. Archive one decision at a time, with the contradiction that overtook it:');
      console.log('  recollector burn --archive <decision id> --because "<his newer word (date#w-id) or what the live product shows>"');
      console.log('No cite of his found is not a contradiction: find his words, or leave the decision live.');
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
