import {existsSync, readFileSync} from 'node:fs';
import {join} from 'node:path';
import {
  CLOSED_STATUSES, COMMON, behindLines, briefParkLines, cleanBranchRef, clip, escRegex,
  extractLatestDateFromText, fail, findDecisions, formatAge, gitOut, gitStateFile, gitTry,
  isJobItem, isLiveWork, isPersonWords, jobOf, laneGroup, laneLogFile, latestItemTimestamp,
  loadProcedures, loadWords, loadWork, matchesHolder, nowInZone, oneTool, parseList,
  parseTimestamp, printDecided, printProcedure, procedureMatches, saysTerm, searchTerms,
  searchText, shortStamp, specLines, stampMs, textStems, topicGroups, writeFileAtomic,
} from './core.mjs';
import {ownWordsOn} from './cite.mjs';
import {loadRuns} from './watch.mjs';
import {matchingOrders, orderLine} from './health.mjs';
import {readCache} from './reconcile.mjs';

const DAY = 24 * 3600000, STILL = 6 * 3600000, BRIEF_STALE_MS = 6 * 3600000;
const SHOWN_MS = 10 * 60 * 1000, READ_MS = 2 * 60 * 60 * 1000, OPEN_CAP = 5, SPEC_PROC_BUDGET = 4500;
const KNOWN_RECENT_MS = 72 * 3600e3, KNOWN_LOG_LINES = 6;


const GENERIC_PROD = new Set(['video', 'videos', 'converter', 'converters', 'app', 'apps', 'the', 'for', 'and', 'jpeg', 'xl', 'image', 'images', 'sync', 'plugin', 'plugins', 'android', 'windows', 'ios', 'web']);
export const STATUS_RE = /\b(?:submitted|submit(?:ted)? to|released|published|shipped|is live|are live|went live|now live|live now|approved|rejected|awaiting review|in review|done|finished|cancel(?:l)?ed|dropped|declined)\b/i;
export const isStatus = q => String(q || '').length <= 200 && STATUS_RE.test(q);
const STATUS_PLATFORMS = [[/\b(?:play|android|google)\b/i, /\b(?:android|play)\b/i], [/\b(?:windows|microsoft|msix)\b/i, /\b(?:windows|microsoft|msix)\b/i], [/\b(?:ios|iphone|ipad|app store|apple)\b/i, /\b(?:ios|iphone|ipad|app store|apple)\b/i], [/\b(?:website|site|web)\b/i, /\b(?:website|site|web|page)\b/i]];

export function products(root, cfg, procedures = null) {
  const out = new Map();
  for (const p of procedures || loadProcedures(root, cfg).items) {
    if (!p.spec) continue;
    const names = [...new Set([...(out.get(p.spec)?.names || []), ...p.names, p.spec.replace(/-/g, ' ')].filter(Boolean))];
    out.set(p.spec, {spec: p.spec, names});
  }
  for (const prod of out.values()) {
    const words = prod.names.flatMap(n => n.toLowerCase().split(/[^a-z0-9.]+/)).filter(t => t.length >= 4 && !GENERIC_PROD.has(t) && !/^\d/.test(t));
    const alts = [...prod.names.map(n => escRegex(n.toLowerCase()).replace(/\s+/g, '\\s*')), ...new Set(words.map(escRegex))];
    prod.re = new RegExp(`(^|[^a-z0-9])(${alts.join('|')})(?![a-z0-9])`, 'i');
  }
  return [...out.values()];
}

export const named = (prods, text) => prods.filter(p => p.re.test(String(text || '')));

export function newestOn(prod, wordsData, {limit = 4, nowMs = Date.now()} = {}) {
  const ms = w => Date.parse(String(w.time || w.date || '').replace(' AWST', '+08:00').replace(' UTC', 'Z').replace(' ', 'T')) || Date.parse(w.date || '') || 0;
  const recent = w => isStatus(w.quote) && nowMs - ms(w) < 14 * DAY;
  return wordsData.allEntries.filter(w => isPersonWords(w) && !w.supersededBy && prod.re.test(w.quote))
    .sort((a, b) => Number(recent(b)) - Number(recent(a)) || ms(b) - ms(a)).slice(0, limit);
}

export function newestLines(root, cfg, query, {wordsData = null, procedures = null} = {}) {
  const prods = named(products(root, cfg, procedures), query);
  if (!prods.length) return [];
  const data = wordsData || loadWords(root, cfg), out = [];
  for (const prod of prods) {
    const found = newestOn(prod, data);
    if (!found.length) continue;
    out.push(`OWNER NEWEST WORDS ON ${prod.names[0].toUpperCase()} (newest first, status first; they outrank anything older below):`);
    for (const w of found) out.push(`- ${shortStamp(w.time || w.date)}${isStatus(w.quote) ? ' STATUS' : ''}: "${clip(w.quote.replace(/\s+/g, ' '), 150)}" (${w.cite})`);
  }
  return out;
}

export function statusLines(root, cfg, text, {workItems = null, procedures = null} = {}) {
  if (!isStatus(text)) return [];
  const prods = named(products(root, cfg, procedures), text);
  if (!prods.length) return [];
  const plat = STATUS_PLATFORMS.filter(([said]) => said.test(text)).map(([, item]) => item);
  const items = (workItems || loadWork(root, cfg).items).filter(w => isLiveWork(w, cfg) && (!plat.length || plat.some(re => re.test(w.title)))), out = [];
  for (const prod of prods) {
    const open = items.filter(w => prod.re.test(w.title));
    if (!open.length) continue;
    out.push(`OWNER GAVE A STATUS FOR ${prod.names[0].toUpperCase()}: close or update its open items this turn, so nobody keeps working past their words:`);
    for (const w of open.slice(0, 4)) out.push(`- ${w.id}: ${clip(w.title, 100)}${w.next ? ` (next: ${clip(w.next, 60)})` : ''}`);
    if (open.length > 4) out.push(`- and ${open.length - 4} more (recollector brief ${prod.spec})`);
  }
  return out;
}


const SHORT_STOP = new Set(['am', 'as', 'at', 'be', 'by', 'do', 'go', 'he', 'if', 'it', 'me', 'my', 'no', 'or', 'so', 'up', 'us', 'we']);
const bookkeeping = note => /^(?:question set|question answered|words -> [^—]*)$/i.test(note.trim());

export function matchLiveItems(items, text, cfg, {textOf = w => w.title, groups: explicitGroups = null, now = null} = {}) {
  const groups = (explicitGroups || topicGroups(text, cfg)).filter(g => g.some(s => !SHORT_STOP.has(s)));
  if (!groups.length) return [];
  const live = items.filter(w => isLiveWork(w, cfg));
  if (!live.length) return [];
  const entries = live.map(w => ({w, stems: textStems(textOf(w))}));
  const df = groups.map(g => entries.filter(x => g.some(s => x.stems.has(s))).length), scored = [];
  for (const x of entries) {
    let score = 0, hits = 0;
    groups.forEach((g, i) => { if (!df[i] || !g.some(s => x.stems.has(s))) return; score += 1 + Math.log2((entries.length + 2) / (df[i] + 1)) * 1.5; hits++; });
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
  const pool = (items || loadWork(root, cfg).items).filter(w => isLiveWork(w, cfg) || (w.status === 'done' && nowMs - (latestItemTimestamp(w, nowZ, cfg)?.epochMs || 0) <= KNOWN_RECENT_MS));
  const stems = pool.map(w => { const log = logOf(w); return {w, log, head: textStems(w.title), body: textStems(`${w.status} ${w.next} ${log.map(e => e.note).join(' ')}`)}; });
  const df = groups.map(g => stems.filter(x => g.some(s => x.head.has(s) || x.body.has(s))).length), scored = [];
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


const JOB_PATH = /(?:^|[\s"'/=])(?:briefs?|packets?)\/|\bpacket\.sh\b|\bmail\/(?!lead\/|recollector\/|owner\/|claude-duet\/)[\w.-]+\//i;
export const PLATFORMS = [
  {spec: 'ios', names: ['iOS apps'], re: /(^|[^a-z0-9])(ios|iphones?|ipads?|app store)(?![a-z0-9])/i, stems: ['ios', 'iphon', 'ipad']},
  {spec: 'android', names: ['Android apps'], re: /(^|[^a-z0-9])(android|google play|play store|play console)(?![a-z0-9])/i, stems: ['android', 'play']},
  {spec: 'windows', names: ['Windows apps'], re: /(^|[^a-z0-9])(windows|msix|microsoft store)(?![a-z0-9])/i, stems: ['window', 'msix']},
];
const PROBLEM = /\b(?:fail(?:ed|s|ure)?|did not|didn't|not open|timed out|hang|stall(?:ed)?|crash(?:ed|es)?|broken|rejected|lost|covers? it)\b/i;
export const about = w => [w.title, ...(w.tags || []), w.where || ''].join(' ');
export const topics = (root, cfg, procedures = null) => [...products(root, cfg, procedures), ...PLATFORMS];
export const runOnly = command => command.replace(/<<-?\s*(['"]?)(\w+)\1[^\n]*\n[^]*?\n\s*\2(?=\s|$)/g, '<<$2');

export function jobText(input) {
  const name = String(input?.tool_name || ''), ti = input?.tool_input || {};
  if (/send_message$|create_session$/.test(name)) return [ti.message, ti.prompt, ti.title].filter(x => typeof x === 'string').join('\n');
  if (name === 'Bash') return JOB_PATH.test(String(ti.command || '')) ? String(ti.command) : '';
  if (/^(?:Write|Edit|MultiEdit)$/.test(name) && JOB_PATH.test(String(ti.file_path || ''))) {
    return [ti.file_path, ti.content, ti.new_string, ...(Array.isArray(ti.edits) ? ti.edits.map(e => e?.new_string) : [])].filter(x => typeof x === 'string').join('\n');
  }
  return '';
}

function tsvRows(path, cols) {
  if (!existsSync(path)) return [];
  return readFileSync(path, 'utf8').split('\n').filter(l => l.trim() && !l.startsWith('#')).map(l => Object.fromEntries(l.split('\t').map((v, i) => [cols[i] || `c${i}`, v])));
}

function topicProcedures(t, text, procedures) {
  const said = term => saysTerm(text, term);
  return procedures.map(p => ({p, terms: parseList(p.when).filter(w => t.re.test(` ${w} `))})).filter(x => x.terms.length)
    .map(x => ({...x, hits: parseList(x.p.when).filter(said).length})).sort((a, b) => b.hits - a.hits || b.terms.length - a.terms.length).map(x => x.p);
}

export function proceduresFor(root, cfg, text, limit = 2) {
  const t = ` ${String(text).toLowerCase().replace(/\s+/g, ' ')} `, scored = [];
  for (const p of loadProcedures(root, cfg).items) {
    let score = 0;
    for (const tr of String(p.when || '').split(',').map(x => x.trim().toLowerCase()).filter(x => x.length >= 3)) {
      if (new RegExp(`\\b${escRegex(tr)}\\b`).test(t)) score += tr.split(' ').length + (tr.length > 8 ? 1 : 0);
    }
    if (score >= 2) scored.push({p, score});
  }
  return scored.sort((a, b) => b.score - a.score || a.p.id.localeCompare(b.p.id)).slice(0, limit).map(x => x.p);
}

function openForTopic(work, t, text, plats, cfg, nowZ) {
  const touched = w => stampMs(w.updated, cfg, nowZ) || latestItemTimestamp(w, nowZ, cfg)?.epochMs || 0;
  let open;
  if (t.stems) open = matchLiveItems(work, '', cfg, {textOf: about, groups: [t.stems], now: nowZ});
  else {
    const low = String(text || '').toLowerCase(), matched = t.names.filter(n => low.includes(n.toLowerCase())), seen = new Map();
    for (const q of matched.length ? matched : t.names) for (const w of matchLiveItems(work, q, cfg, {textOf: about, now: nowZ})) seen.set(w.id, w);
    open = [...seen.values()].sort((a, b) => touched(a) - touched(b) || a.id.localeCompare(b.id));
  }
  if (plats.length && !plats.includes(t)) open = open.filter(w => { const st = textStems(about(w)); return plats.some(p => p.stems.some(s => st.has(s))); });
  return open;
}

function formatOpenWork(open, label, topicArg, full) {
  if (!open.length) return [];
  const shown = open.slice(0, full ? Infinity : OPEN_CAP), lines = [`OPEN WORK ON ${label.toUpperCase()} (${open.length}, oldest first):`];
  shown.forEach((w, i) => {
    lines.push(`- open ${w.id} (${clip(w.status, 40)}, ${w.holder || 'nobody'}${w.updated ? `, ${shortStamp(w.updated)}` : ''}): ${clip(w.title, 110)}${w.next ? `, next: ${clip(w.next, 70)}` : ''}`);
    const problem = i < 3 && w.body.split('\n').filter(l => /^- \d{4}-\d\d-\d\d/.test(l) && PROBLEM.test(l)).at(-1);
    if (problem) lines.push(`  newest problem in its log: ${clip(problem.slice(2), 280)}`);
  });
  if (open.length > shown.length) lines.push(`  + ${open.length - shown.length} more: recollector history ${topicArg}`);
  return lines;
}

export function historyLines(root, cfg, text, {nowMs = Date.now(), only = null, full = false} = {}) {
  const procedures = loadProcedures(root, cfg).items, found = named(topics(root, cfg, procedures), text).filter(t => !only || only.has(t.spec));
  const work = loadWork(root, cfg).items, nowZ = nowInZone(cfg, new Date(nowMs));
  if (!found.length) {
    if (only) return [];
    const open = matchLiveItems(work, text, cfg, {textOf: about, now: nowZ});
    if (!open.length) return [];
    const clean = String(text || '').replace(/\s+/g, ' ').trim();
    const topicArg = clean.length <= 40 ? clean : topicGroups(clean, cfg).map(g => g[0]).slice(0, 4).join(' ');
    return formatOpenWork(open, clip(clean, 60), topicArg, full);
  }
  const words = loadWords(root, cfg), rec = join(root, cfg.recordsDir);
  const landed = tsvRows(join(rec, 'lanes', 'landed.tsv'), ['stamp', 'lane', 'what', 'result']);
  const shipped = tsvRows(join(rec, 'shipped.tsv'), ['stamp', 'what', 'commit', 'home']);
  const printed = new Set(), plats = PLATFORMS.filter(p => found.includes(p)), out = [];
  for (const t of found) {
    const all = newestOn(t, words, {limit: 12, nowMs}), said = [...all.filter(w => isStatus(w.quote)).slice(0, 1), ...all.filter(w => !isStatus(w.quote)).slice(0, 2)];
    const procs = topicProcedures(t, text, procedures).filter(p => !printed.has(p.id));
    const done = landed.filter(r => t.re.test(r.what)).slice(-3), out2 = shipped.filter(r => t.re.test(r.what)).slice(-2);
    const open = openForTopic(work, t, text, plats, cfg, nowZ);
    if (!procs.length && !said.length && !done.length && !out2.length && !open.length) continue;
    if (procs.length) {
      let procText = printProcedure(procs[0], root, cfg);
      if (!full && procs[0].spec && procText.length > SPEC_PROC_BUDGET) {
        const kept = [];
        let used = 0;
        for (const l of procText.split('\n')) { if (used + l.length + 1 > SPEC_PROC_BUDGET) break; kept.push(l); used += l.length + 1; }
        procText = `${kept.join('\n')}\n(all of it: recollector spec ${procs[0].spec})`;
      }
      out.push(`HOW ${t.names[0].toUpperCase()} WORK IS DONE: ${procText}`);
      if (procs.length > 1) out.push(`Also for ${t.names[0]}: ${procs.slice(1, 4).map(p => `${p.title} (records/procedures/${p.id}.md)`).join('; ')}`);
      printed.add(procs[0].id);
    }
    out.push(`HISTORY OF ${t.names[0].toUpperCase()} BEFORE THIS WORK (facts: read them before you decide what to do):`);
    for (const w of said) out.push(`- owner said ${shortStamp(w.time || w.date)}${isStatus(w.quote) ? ' (STATUS)' : ''}: "${clip(w.quote.replace(/\s+/g, ' '), 140)}" (${w.cite})`);
    for (const r of done) out.push(`- landed ${r.stamp}: ${clip(r.what, 110)}${r.result ? ` (${clip(r.result, 60)})` : ''}`);
    for (const r of out2) out.push(`- shipped ${r.stamp}: ${clip(r.what, 110)}`);
    out.push(...formatOpenWork(open, t.names[0], t.spec, full));
  }
  return out;
}

function readsOf(root, cfg, input) {
  const ti = input?.tool_input || {}, name = String(input?.tool_name || ''), keys = [];
  const said = name === 'Read' ? String(ti.file_path || '') : name === 'Bash' ? String(ti.command || '') : '';
  for (const m of said.matchAll(/procedures\/([\w.-]+)\.md\b/g)) keys.push(`proc:${m[1]}`);
  const run = name === 'Bash' && /\brecollector(?:\.mjs)?\s+(?:brief|history|spec)\s+([^\n|;&>]*)/.exec(said);
  if (run) {
    for (const x of procedureMatches(loadProcedures(root, cfg).items.filter(p => !p.spec), {text: run[1]}).slice(0, 1)) keys.push(`proc:${x.p.id}`);
    for (const t of named(topics(root, cfg), run[1])) keys.push(`spec:${t.spec}`);
  }
  return keys;
}

export function forgetReads(root) {
  try { writeFileAtomic(gitStateFile(root, 'recollector-history-shown.json'), '{}'); } catch {}
}

function reminderLines(root, cfg, {text, command}, {nowMs, shown}) {
  const quiet = key => nowMs - (shown[`read:${key}`] || 0) < READ_MS || nowMs - (shown[`named:${key}`] || 0) < SHOWN_MS;
  const procs = procedureMatches(loadProcedures(root, cfg).items.filter(p => !p.spec), {text, command}).filter(x => text || x.on).map(x => x.p).filter(p => !quiet(`proc:${p.id}`)).slice(0, 3);
  const prods = text ? named(topics(root, cfg), text).filter(t => !quiet(`spec:${t.spec}`)).slice(0, 3) : [];
  for (const p of procs) shown[`named:proc:${p.id}`] = nowMs;
  for (const t of prods) shown[`named:spec:${t.spec}`] = nowMs;
  return [
    ...(procs.length ? [`PROCEDURE FOR THIS (read it before the work unless you have this session): ${procs.map(p => `${p.title} (records/procedures/${p.id}.md${p.owner ? `, owner ${p.owner}` : ''})`).join('; ')}`] : []),
    ...(prods.length ? [`PRODUCT RULES AND HISTORY FOR THIS (read before the work unless you have this session): ${prods.map(t => `recollector history ${t.spec}`).join('; ')}`] : []),
  ];
}

export function saidBeforeLines(root, cfg, text, {nowMs = Date.now(), shown = {}} = {}) {
  const today = nowInZone(cfg, new Date(nowMs)).dateStr, days = d => d.words.map(c => String(c).slice(0, 10)).filter(x => /^\d{4}-\d\d-\d\d$/.test(x)).sort();
  const found = findDecisions(root, cfg, text, {narrow: true, narrowLimit: 5, withMeta: true})
    .filter(x => x.d.status === 'live' && x.headHits >= 5 && days(x.d).some(day => day < today))
    .filter(x => !(nowMs - (shown[`said:${x.d.id}`] || 0) < SHOWN_MS)).slice(0, 2);
  if (!found.length) return [];
  for (const x of found) shown[`said:${x.d.id}`] = nowMs;
  return ['SAID BEFORE (the record holds it: find why it did not reach this work, and fix that path in the tool or procedure that should have shown it, the turn you answer them):',
    ...found.map(({d}) => { const ds = days(d); return `- ${clip(d.title, 160)} [${d.id}, owner words ${ds.length} time${ds.length === 1 ? '' : 's'}, ${ds[0]} to ${ds.at(-1)}]`; })];
}

export function decidedBeforeLines(root, cfg, text, {nowMs = Date.now(), shown = {}} = {}) {
  if (!text) return [];
  const found = findDecisions(root, cfg, text, {narrow: true, narrowLimit: 5, withMeta: true})
    .filter(x => x.d.status === 'live' && x.headHits >= 5)
    .filter(x => !(nowMs - (shown[`decided:${x.d.id}`] || 0) < SHOWN_MS)).slice(0, 2);
  if (!found.length) return [];
  for (const x of found) shown[`decided:${x.d.id}`] = nowMs;
  return ['DECIDED BEFORE (read it before this goes: a settled question is not raised again):',
    ...found.map(({d}) => `- ${clip(d.title, 160)} [${d.id}]`)];
}

export function historyFor(root, cfg, input, {nowMs = Date.now()} = {}) {
  const isPrompt = typeof input?.prompt === 'string', file = gitStateFile(root, 'recollector-history-shown.json');
  let shown = {};
  try { shown = JSON.parse(readFileSync(file, 'utf8')); } catch {}
  const reads = isPrompt ? [] : readsOf(root, cfg, input);
  for (const key of reads) shown[`read:${key}`] = nowMs;
  const save = () => { try { writeFileAtomic(file, JSON.stringify(shown)); } catch {} };
  const text = isPrompt ? input.prompt : jobText(input);
  const command = !isPrompt && input?.tool_name === 'Bash' ? runOnly(String(input?.tool_input?.command || '')) : '';
  if ((!text && !command) || (isPrompt && /^\s*<task-notification>/.test(text))) { if (reads.length) save(); return ''; }
  const upload = isPrompt && /^\s*@"/.test(text);
  const lines = upload ? [] : [...(isPrompt ? saidBeforeLines(root, cfg, text, {nowMs, shown}) : decidedBeforeLines(root, cfg, text, {nowMs, shown})), ...reminderLines(root, cfg, {text, command}, {nowMs, shown})];
  if (lines.length || reads.length) save();
  return lines.join('\n');
}
export const historyForPre = historyFor;

export function cmdHistory(root, cfg, flags, rest) {
  const text = rest.join(' ').trim();
  if (!text) { console.log('usage: recollector history <product, platform or the work you are about to start>'); return; }
  const lines = historyLines(root, cfg, text, {full: true});
  console.log(lines.length ? lines.join('\n') : `"${clip(text, 60)}" matches no product, platform or open work: recollector spec lists the products`);
}


const READY_RE = /\b(?:returned|filed|proved|ready|landing|in review|reviewed|PR \d+)\b/i;
const quietItem = w => ['idea', 'parked'].includes(laneGroup(w)) || ['parked', 'idea'].includes(w.status);
const unownedItem = w => !w.holder || /^(?:the )?lead\b/i.test(w.holder);

export function progressMs(w, cfg, now) {
  const lines = String(w.body || '').split('\n');
  for (let i = lines.length - 1; i >= 0; i--) {
    const m = /^- (\d{4}-\d{2}-\d{2} \d{2}:\d{2}(?: [A-Za-z]+)?): (.*)$/.exec(lines[i]);
    if (!m || (/^holder\b/.test(m[2]) && !/;\s*(?:next|status|outcome)\b/.test(m[2]))) continue;
    return stampMs(m[1], cfg, now) || 0;
  }
  return stampMs(w.updated, cfg, now) || 0;
}

export function heldBranches(root, cfg) {
  const file = join(root, cfg.raw?.dispositions || 'handover/dispositions.tsv');
  if (!existsSync(file)) return [];
  const last = new Map();
  for (const row of readFileSync(file, 'utf8').split('\n')) { const c = row.split('\t'); if (c.length >= 3 && /^[^\s]+$/.test(c[0])) last.set(c[0], {branch: c[0], kind: c[2], why: c[3] || '', when: c[1] || ''}); }
  return [...last.values()].filter(d => d.kind === 'held');
}

export function briefJobs(matches, items) {
  const open = items.filter(w => !CLOSED_STATUSES.has(w.status)), count = new Map();
  for (const m of matches) {
    const c = m.candidate;
    if (c.kind !== 'work') continue;
    const j = isJobItem(c, open) ? c.id : jobOf(c);
    if (j) count.set(j, (count.get(j) || 0) + m.matched * m.matched * (j === c.id ? 4 : 1));
  }
  return [...count.entries()].sort((a, b) => b[1] - a[1]).map(([id]) => open.find(w => w.id === id)).filter(Boolean);
}

export function recallLines(root, cfg, {matches, items, terms, now, match, max = 6}) {
  const out = [], open = items.filter(w => !CLOSED_STATUSES.has(w.status)), age = w => now.epochMs - (progressMs(w, cfg, now) || now.epochMs);
  const jobs = briefJobs(matches, items).slice(0, 2);
  for (const j of jobs) {
    const pieces = open.filter(w => jobOf(w) === j.id && !quietItem(w) && (unownedItem(w) || age(w) > DAY)).sort((a, b) => age(b) - age(a));
    if (!pieces.length) continue;
    out.push(`UNFINISHED ON ${clip(j.title.replace(/^Job:\s*/i, ''), 70)} (${pieces.length} with no owner or unmoved a day, oldest first; move or hand on each before new work):`);
    for (const w of pieces.slice(0, max)) out.push(`- ${clip(w.title, 100)} [${w.holder || 'NO OWNER'}] (${formatAge(age(w))} ago) [${w.id.slice(0, 40)}]`);
    if (pieces.length > max) out.push(`  + ${pieces.length - max} more: recollector jobs ${j.id}`);
  }
  const held = heldBranches(root, cfg).map(d => ({d, m: match({id: d.branch, title: d.branch, body: d.why, tags: []}, terms)})).filter(x => x.m.matched >= Math.min(2, terms.length));
  if (held.length) {
    out.push(`HELD BRANCHES ON THIS (${held.length}; held is no fate: each needs an open item with an owner, or lands, or is dropped by name):`);
    for (const {d} of held.slice(0, max)) out.push(`- ${d.branch}: ${clip(d.why, 110)}`);
  }
  const top = jobs[0];
  if (top) {
    const above = open.filter(w => isJobItem(w, open) && w.order < top.order).sort((a, b) => a.order - b.order).map(j => ({j, n: open.filter(w => jobOf(w) === j.id && !quietItem(w) && (unownedItem(w) || age(w) > STILL)).length})).filter(x => x.n);
    if (above.length) out.unshift(`HIGHER-RANKED WORK WAITS: ${above.map(({j, n}) => `${j.id} (${n} with no owner or unmoved 6 hours)`).join(', ')}. Do it first unless the person's newest words ask for this.`);
  }
  return out;
}

export function landedIds(root) {
  const r = readCache(root);
  return new Set((r?.done || []).map(d => d.id));
}

export function leadStillLines(work, cfg, now, L = null, landed = new Set(), {lane = null, holder = ''} = {}) {
  const lead = new RegExp(`^(?:the )?${cfg.raw?.lead || 'lead'}\\b`, 'i'), age = w => now.epochMs - (progressMs(w, cfg, now) || now.epochMs);
  const inScope = w => (!lane || (w.meta?.lane || '') === lane.id) && (!holder || matchesHolder(w, holder));
  const allReady = work.filter(w => !w.id.startsWith('job-') && !CLOSED_STATUSES.has(w.status) && !quietItem(w) && !landed.has(w.id) && READY_RE.test(`${w.status} ${w.next}`) && age(w) > DAY).sort((a, b) => age(b) - age(a));
  const allStill = work.filter(w => !w.id.startsWith('job-') && !CLOSED_STATUSES.has(w.status) && !quietItem(w) && lead.test(w.holder || '') && age(w) > STILL).sort((a, b) => age(b) - age(a));
  const ready = [...allReady.filter(inScope), ...allReady.filter(w => !inScope(w))];
  const still = lane || holder ? allStill.filter(inScope) : allStill;
  const n = L ? 4 : 10, out = [];
  if (ready.length) out.push(`READY BUT NOT LANDED ${ready.length} (every lane, finished and not parked, no real progress for a day; land it or say what stops it; this lane first): ${ready.slice(0, n).map(w => `${w.id.slice(0, 40)} [${clip(w.holder || 'NO OWNER', 12)}] (${formatAge(age(w))})`).join(', ')}${ready.length > n ? `, + ${ready.length - n} more` : ''}`);
  if (still.length) out.push(`THE LEAD HOLDS ${still.length} ITEMS UNMOVED 6 HOURS (move, hand on or drop each; oldest first): ${still.slice(0, n).map(w => `${w.id.slice(0, 40)} (${formatAge(age(w))})`).join(', ')}${still.length > n ? `, + ${still.length - n} more` : ''}`);
  return out;
}

export function yourMoves(workItems, cfg, nowZ, lane = null) {
  const dueMs = w => parseTimestamp(w.due || '', nowZ.offsetMs, cfg.timezone)?.epochMs ?? Infinity;
  const prio = w => ({P0: 0, P1: 1, P2: 2}[w.priority] ?? 3);
  return workItems
    .filter(w => !CLOSED_STATUSES.has(w.status) && !['parked', 'idea'].includes(w.status) && w.tags.some(t => t.toLowerCase() === 'owner') && (!lane || !w.meta?.lane || w.meta.lane === lane.id))
    .sort((a, b) => dueMs(a) - dueMs(b) || prio(a) - prio(b) || (a.minutes ?? Infinity) - (b.minutes ?? Infinity) || stampMs(b.updated, cfg, nowZ) - stampMs(a.updated, cfg, nowZ) || a.id.localeCompare(b.id));
}

export function formatYourMove(w, cfg, nowZ, L = null) {
  const parts = [`${clip(w.title, L ? L.title : 120)}${w.minutes ? ` (${w.minutes} min)` : ''}`];
  if (w.next) parts.push(`next: ${clip(w.next, L ? (L.next || 40) : 110)}`);
  if (w.due) { const dueTs = parseTimestamp(w.due, nowZ.offsetMs, cfg.timezone); parts.push(`due ${shortStamp(w.due)}${dueTs && dueTs.epochMs < nowZ.epochMs ? ' OVERDUE' : ''}`); }
  return `- ${parts.join(' | ')} [${w.id.slice(0, 40)}]`;
}

export function unpushedLines(root, cfg, nowMs = Date.now()) {
  let up = gitOut(root, ['rev-parse', '--abbrev-ref', '@{u}'], 5000).trim();
  if (!up) {
    const b = gitOut(root, ['rev-parse', '--abbrev-ref', 'HEAD'], 5000).trim();
    if (!b || !gitTry(root, ['rev-parse', '--verify', `origin/${b}`], 5000).ok) return [];
    up = `origin/${b}`;
  }
  const times = gitOut(root, ['log', '--format=%ct', `${up}..HEAD`], 5000).split('\n').filter(Boolean).map(Number);
  if (!times.length) return [];
  const minutes = Math.round((nowMs - Math.min(...times) * 1000) / 60000);
  if (minutes < (cfg.raw?.unpushedMinutes ?? 30)) return [];
  const how = cfg.raw?.recordsPush ? `: ${cfg.raw.recordsPush}` : '';
  return [`RECORDS NOT PUSHED: ${times.length} commit${times.length === 1 ? '' : 's'} here that ${up} lacks, the oldest ${minutes} minutes old. No other session sees them until they are pushed${how}`];
}

export function orphanLines(root, cfg, work, L = null, {lane = null} = {}) {
  let raw;
  try { raw = JSON.parse(readFileSync(join(root, cfg.recordsDir || 'records', 'workers.json'), 'utf8')); } catch { return []; }
  const r = {workers: (raw.workers || []).filter(w => w && w.id), others: (raw.others || []).map(o => String(o).toLowerCase())};
  if (!r.workers.length) return [];
  const known = new Set([...r.workers.flatMap(w => [w.id, ...(w.slots || [])]).map(x => String(x).toLowerCase()), ...r.others]);
  const gone = (work || []).filter(w => (!lane || (w.meta?.lane || '') === lane.id) && !/^(done|closed|declined|archived)/i.test(String(w.status || ''))).filter(w => {
    const id = String(w.holder || '').trim().split(/[\s(]/)[0], low = id.toLowerCase();
    return /^[A-Z]{1,5}\d+$/.test(id) && !known.has(low) && !r.others.some(o => o.endsWith('*') && low.startsWith(o.slice(0, -1)));
  });
  if (!gone.length) return [];
  const show = gone.slice(0, 8).map(w => `${w.id} [${String(w.holder).split(/[\s(]/)[0]}]`).join(', ');
  return [`HELD BY GONE WORKERS ${gone.length} (not on ${cfg.recordsDir}/workers.json; move each now): ${show}${gone.length > 8 ? `, + ${gone.length - 8} more` : ''}`];
}


const FILE_EXT_RE = /\.(?:mjs|cjs|js|ts|tsx|jsx|json|md|txt|sh|py|html|css|yml|yaml|toml|xml|svg|png|jpg|jpeg|webp|zip|tgz|gz|pdf|kt|kts|swift|java|c|cpp|h|rs|go|lock|log|tsv|jsonl)$/i;
const GENERIC_UPPER = new Set([
  'UTC', 'AWST', 'AEST', 'AEDT', 'NZST', 'GMT', 'BST', 'IST', 'JST', 'KST', 'EST', 'EDT', 'CST', 'CDT', 'MST', 'MDT', 'PST', 'PDT', 'CET', 'CEST', 'EET', 'SGT', 'HKT',
  'HTTP', 'HTTPS', 'HTML', 'JSON', 'YAML', 'XML', 'CSS', 'SQL', 'TSV', 'CSV', 'SVG', 'PNG', 'JPG', 'JPEG', 'WEBP', 'AVIF', 'GIF', 'PDF', 'MP4', 'MSIX', 'APK', 'IPA', 'WASM', 'WGSL', 'CPU', 'GPU', 'DOM',
  'MCP', 'UI', 'UX', 'CI', 'CD', 'OS', 'IOS', 'HDR', 'RGB', 'SRGB', 'ICC', 'EXIF', 'MIT', 'BSD', 'NPM', 'SDK', 'PID', 'RSS', 'RAM', 'API', 'CLI', 'UUID', 'SHA', 'URL', 'VIP', 'BPP',
  'TODO', 'WIP', 'NOTE', 'NEXT', 'PASS', 'FAIL', 'FAULT', 'STALE', 'HEAD', 'README', 'CHANGELOG', 'REPORT', 'OVERDUE', 'OPEN', 'DONE', 'OK', 'NO', 'YES', 'FINISHED', 'LANDED', 'ACTIVITY', 'WAITING', 'BLOCKED',
  'RUNNING', 'QUEUED', 'PARKED', 'DRAFT', 'SENT', 'FILED', 'MERGED', 'PUSHED', 'GREEN', 'RED', 'NONE', 'TRUE', 'FALSE', 'NULL', 'BASE', 'ROOT', 'MAIN', 'TIP', 'FIX', 'LANE', 'LANES', 'PACKET', 'BRIEF',
  'BUILD', 'TEST', 'TESTS', 'MISSION', 'BOARD', 'RETURN', 'RELEASE', 'PRO',
]);
const GENERIC_HYPHEN = new Set(['follow-up', 'end-to-end', 'step-by-step', 'self-check', 're-run', 'non-blocking', 'well-known', 'built-in', 'one-line', 'two-way', 'dry-run', 'read-only', 'real-time', 'up-to-date', 'check-in', 'sign-off', 'hand-off', 'roll-back', 'work-tree', 'out-of-date', 'in-flight', 'short-term', 'long-term']);
const GENERIC_SERIES_SLUG_RE = /^(?:return|step|part|round|row|item|wave|phase|pass|check|test|stage|tier|attempt|try|run|batch|copy|draft|v|r)-\d+$/i;
const WAIT_FILLER = new Set(['this', 'that', 'it', 'its', 'the', 'our', 'their', 'his', 'her', 'him', 'them', 'he', 'she', 'they', 'my', 'your', 'we', 'person', 'owner', 'user', 'review', 'approval', 'testing', 'checking', 'building', 'merging', 'landing', 'shipping', 'next', 'done', 'all', 'any', 'both', 'each', 'some', 'more', 'final', 'first', 'new', 'old', 'current', 'latest', 'upstream', 'signed', 'signing', 'everything', 'nothing', 'branch', 'tip', 'tips', 'only', 'pictures', 'picture', 'words', 'word', 'time', 'now', 'then', 'night', 'today', 'tomorrow', 'tonight', 'week', 'day', 'days', 'hours', 'minutes', 'return', 'returns', 'launch', 'send', 'sent', 'candidate', 'candidates']);

export function formatEventTime(stamp, nowZ) {
  const s = String(stamp || '').trim();
  if (!s) return 'unknown time';
  const m = /^(\d{4}-\d{2}-\d{2})\s+~?(\d{2}:\d{2})/.exec(s);
  return m && nowZ?.dateStr && m[1] === nowZ.dateStr ? m[2] : (shortStamp(s) || s);
}

export function loadConfiguredLogs(root, cfg, {includeAll, now}) {
  const out = [];
  for (const logCfg of cfg.logs || []) {
    if (!logCfg?.path || (logCfg.archiveOnly && !includeAll)) continue;
    const abs = join(root, logCfg.path);
    if (!existsSync(abs)) continue;
    const lines = readFileSync(abs, 'utf8').split(/\r?\n/), labelBase = logCfg.label || 'LOG', baseTag = logCfg.tag || 'log';
    if (logCfg.format === 'numbered') {
      let cur = null;
      const flush = () => {
        if (!cur) return;
        const bold = /\*\*(.+?)\*\*/.exec(cur.text), title = bold ? bold[1] : clip(cur.text, 90);
        out.push({kind: 'log', label: `${labelBase} #${cur.num}`, id: `${baseTag}-${cur.num}`, title, tags: [baseTag, String(cur.num), `${baseTag} ${cur.num}`], body: cur.text, date: extractLatestDateFromText(cur.text, now.year, now.dateStr), file: `${logCfg.path}#L${cur.line}`, summary: clip(title, 95)});
        cur = null;
      };
      for (let i = 0; i < lines.length; i++) {
        const line = lines[i], m = /^(\d+)\.\s+(.*)/.exec(line);
        if (m) { flush(); cur = {num: Number(m[1]), line: i + 1, text: m[2]}; continue; }
        if (cur && (/^\s+\S/.test(line) || (line.trim() && !line.startsWith('#')))) { cur.text += ' ' + line.trim(); continue; }
        flush();
      }
      flush();
    } else {
      const rows = [], latest = new Map();
      for (let i = 0; i < lines.length; i++) {
        const line = lines[i];
        if (!line.trim() || line.startsWith('#')) continue;
        const cols = line.split('\t'), row = {key: cols[0] || `L${i + 1}`, cols, line: i + 1, raw: line};
        rows.push(row); latest.set(row.key, row);
      }
      for (const r of (logCfg.latestOnly && !includeAll) ? [...latest.values()] : rows) {
        const col2 = r.cols[2] || '', tail = r.cols.slice(3).join(' ');
        const label = logCfg.stateColumn !== undefined && r.cols[logCfg.stateColumn] ? `${labelBase}:${r.cols[logCfg.stateColumn]}` : labelBase;
        out.push({kind: 'log', label, id: r.key, title: r.key, tags: [baseTag, ...(col2 ? [col2] : [])], body: r.raw, date: extractLatestDateFromText(r.raw, now.year, now.dateStr), file: `${logCfg.path}#L${r.line}`, summary: tail ? `${r.key} (${clip(col2, 24)}): ${clip(tail, 68)}` : clip(r.raw.replace(/\t+/g, ' | '), 100)});
      }
    }
  }
  return out;
}

export function loadBriefLogs(root, cfg, nowZ) {
  const landed = [], landedPath = laneLogFile(root, cfg);
  if (existsSync(landedPath)) {
    for (const line of readFileSync(landedPath, 'utf8').split('\n')) {
      if (!line.trim()) continue;
      const [stamp = '', lane = '', title = '', outcome = '', proof = ''] = line.split('\t');
      landed.push({stamp, lane, title, outcome, proof, text: `${title} ${outcome} ${proof}`, epochMs: stampMs(stamp, cfg, nowZ)});
    }
    landed.sort((a, b) => b.epochMs - a.epochMs);
  }
  const activity = [], journalPath = join(root, cfg.recordsDir, 'lanes', 'journal.tsv');
  if (existsSync(journalPath)) {
    for (const line of readFileSync(journalPath, 'utf8').split('\n')) {
      if (!line.trim()) continue;
      const [stamp = '', lane = '', what = ''] = line.split('\t');
      activity.push({stamp, lane, what, text: what, verb: /\b(?:landed|merged|pushed)\b/i.test(what) ? 'landed' : 'happened', epochMs: stampMs(stamp, cfg, nowZ)});
    }
  }
  for (const r of loadRuns(root, cfg, {days: 14})) {
    if (!r.end || r.exit !== 0) continue;
    activity.push({stamp: r.end || r.start || '', lane: r.lane || '', what: r.name, text: `${r.name} ${r.id} ${r.command || ''} ${(r.branches || []).join(' ')} ${(r.commits || []).join(' ')} ${r.lastLine || ''}`, verb: /\b(?:landed|merged|pushed)\b/i.test(`${r.name} ${r.command || ''}`) ? 'landed' : 'finished', epochMs: r.endMs || r.startMs || 0});
  }
  activity.sort((a, b) => b.epochMs - a.epochMs);
  return {landed, activity};
}

export function extractNextTargets(nextText, cfg = null) {
  const raw = String(nextText || '').replace(/https?:\/\/\S+/g, ' ').replace(/\b\d{4}-\d{2}-\d{2}#w-[0-9a-z-]+\b/gi, ' ');
  if (!raw.trim()) return [];
  const mainSet = new Set(['main', 'master', ...(Array.isArray(cfg?.raw?.mainBranches) ? cfg.raw.mainBranches : [])].map(b => cleanBranchRef(b).toLowerCase()));
  const out = [], seen = new Set();
  const add = (tok, kind) => {
    const clean = String(tok || '').trim().replace(/^[`'"]+|[`'",.;:!?)]+$/g, ''), low = clean.toLowerCase();
    if (!clean || clean.length < 3 || seen.has(low) || mainSet.has(low) || FILE_EXT_RE.test(clean)) return;
    seen.add(low);
    out.push({token: clean, kind});
  };
  for (const m of raw.matchAll(/(?<![A-Za-z0-9_#-])([0-9a-f]{7,40})(?![A-Za-z0-9_-])/g)) {
    const t = m[1];
    if (/^\d{8}$/.test(t)) continue;
    const before = raw.slice(Math.max(0, m.index - 28), m.index), after = raw.slice(m.index + t.length, m.index + t.length + 16);
    if (/\b(?:(?:on|at|in)\s+(?:[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+|main|master|root)|base|from|built\s+on)\s+$/i.test(before) || /^\s+carries\b/i.test(after)) continue;
    if (t.length >= 12 || (/[0-9]/.test(t) && /[a-f]/.test(t))) add(t, 'commit');
  }
  for (const m of raw.matchAll(/(?<![A-Za-z0-9_/.:-])([A-Za-z0-9][A-Za-z0-9._-]*(?:\/[A-Za-z0-9._-]+)+)(?![A-Za-z0-9_/-])/g)) add(m[1], 'branch');
  for (const m of raw.matchAll(/\bbranch\s+[`'"]?([A-Za-z0-9][A-Za-z0-9._/-]{1,})[`'"]?/gi)) if (!WAIT_FILLER.has(m[1].toLowerCase())) add(m[1], 'branch');
  for (const m of raw.matchAll(/(?<!\bbefore\s+and\s+)\b(?:after|once|when|until|wait(?:s|ing)?\s+(?:for|on)|blocked\s+(?:by|on)|depends?\s+on)\s+(?:the\s+)?(?:(branch|packet|lane|pr|commit|run)\s+)?[`'"]?([A-Za-z0-9][A-Za-z0-9._/-]{1,})[`'"]?/gi)) {
    const t = m[2].replace(/[.,;:!?)]+$/, ''), low = t.toLowerCase();
    if (WAIT_FILLER.has(low) || /^v?\d+(?:\.\d+)+$/i.test(t) || (!m[1] && !/[A-Z0-9/_-]/.test(t)) || (COMMON.has(low) && !/[0-9/_-]|^[A-Z]{2,}|[a-z][A-Z]/.test(t))) continue;
    add(t, 'name');
  }
  for (const m of raw.matchAll(/\b([A-Z][A-Z0-9]{2,}(?:-[A-Z0-9]+)*|[A-Z]{2,}\d[A-Z0-9-]*)\b/g)) if (!GENERIC_UPPER.has(m[1]) && !/^[A-Z]{2}\d$/.test(m[1])) add(m[1], 'code');
  for (const m of raw.matchAll(/\b([A-Za-z0-9]+(?:-[A-Za-z0-9]+)+)\b/g)) if (!/^\d{4}-\d{2}-\d{2}$/.test(m[1]) && !GENERIC_HYPHEN.has(m[1].toLowerCase()) && !GENERIC_SERIES_SLUG_RE.test(m[1])) add(m[1], 'slug');
  for (const m of raw.matchAll(/`([A-Za-z0-9][A-Za-z0-9._/-]{2,})`/g)) if (!WAIT_FILLER.has(m[1].toLowerCase())) add(m[1], 'name');
  return out;
}

function textMatchesTarget(text, target) {
  const s = String(text || '');
  if (!s) return false;
  if (target.kind === 'commit') {
    const needle = target.token.toLowerCase();
    for (const m of s.matchAll(/\b[0-9a-f]{7,40}\b/gi)) {
      const h = m[0].toLowerCase();
      if ((h.startsWith(needle) || needle.startsWith(h)) && !/\bbase\s+$/i.test(s.slice(Math.max(0, m.index - 10), m.index))) return true;
    }
    return false;
  }
  return new RegExp(`(?:^|[^A-Za-z0-9])${escRegex(target.token)}(?=$|[^A-Za-z0-9])`, 'i').test(s);
}

export function findNextDoneEvent(w, cfg, nowZ, logs) {
  if (!w?.next || CLOSED_STATUSES.has(w.status)) return null;
  const targets = extractNextTargets(w.next, cfg);
  if (!targets.length) return null;
  const itemMs = latestItemTimestamp(w, nowZ, cfg)?.epochMs || 0;
  for (const row of logs.landed) {
    if (itemMs && row.epochMs && row.epochMs <= itemMs) continue;
    for (const target of targets) if (textMatchesTarget(target.kind === 'slug' ? `${row.title} ${row.proof}` : row.text, target)) return {token: target.token, verb: 'landed', when: formatEventTime(row.stamp, nowZ), source: 'LANDED log', stamp: row.stamp};
  }
  for (const ev of logs.activity) {
    if (itemMs && ev.epochMs && ev.epochMs <= itemMs) continue;
    for (const target of targets) if (textMatchesTarget(ev.text, target)) return {token: target.token, verb: ev.verb, when: formatEventTime(ev.stamp, nowZ), source: 'ACTIVITY log', stamp: ev.stamp};
  }
  return null;
}

export function newestItemNote(w) {
  const [beforeLog = '', logPart = ''] = String(w.rawBody ?? w.body ?? '').replace(/\r\n/g, '\n').split(/^## Log\b.*$/m);
  const logEntries = [];
  for (const line of logPart.split('\n')) {
    if (/^- /.test(line)) logEntries.push(line.slice(2).trim());
    else if (logEntries.length && /^\s+\S/.test(line)) logEntries[logEntries.length - 1] += ' ' + line.trim();
  }
  const prose = beforeLog.replace(/\s+/g, ' ').trim();
  let note = logEntries.length ? logEntries.at(-1).replace(/\s+/g, ' ').trim() : prose;
  if (logEntries.length === 1 && /^\d{4}-\d{2}-\d{2}[^:]*:\s*Opened\s*\(/i.test(note) && prose) note = prose;
  if (w.agent_note && !note.includes(w.agent_note)) note = note ? `${note} | agent note: ${w.agent_note}` : `agent note: ${w.agent_note}`;
  return note;
}

export function isWaitingOnPerson(w, cfg = null) {
  if (!w || CLOSED_STATUSES.has(w.status)) return false;
  const group = laneGroup(w);
  if (group === 'parked' || group === 'idea') return false;
  if (w.question) return true;
  const st = String(w.status || '').trim().toLowerCase();
  if (st === 'waiting on the owner' || st === 'waiting on the person' || (w.tags || []).some(t => String(t).toLowerCase() === 'owner')) return true;
  const people = new Set(['owner', 'the owner', 'person', 'the person', ...(Array.isArray(cfg?.raw?.holders?.people) ? cfg.raw.holders.people : []), ...(cfg?.person?.name ? [cfg.person.name] : [])].map(s => String(s).trim().toLowerCase()));
  return Boolean((w.holder && people.has(String(w.holder).trim().toLowerCase())) || /\bwait(?:s|ing)?\s+(?:on|for)\s+(?:the\s+)?(?:person|owner)\b/i.test(w.next || ''));
}

export function workItemAgeState(w, cfg, nowZ) {
  const ts = latestItemTimestamp(w, nowZ, cfg), ageMs = ts ? Math.max(0, nowZ.epochMs - ts.epochMs) : null;
  const group = laneGroup(w), active = !CLOSED_STATUSES.has(w.status) && group !== 'parked' && group !== 'idea';
  const dueTs = w.due ? parseTimestamp(w.due, nowZ.offsetMs, cfg.timezone) : null, pastDue = Boolean(active && dueTs && dueTs.epochMs < nowZ.epochMs);
  return {ts, ageMs, ageStr: ageMs !== null ? `${formatAge(ageMs)} ago` : 'no time', pastDue, stale: Boolean(active && (pastDue || (ageMs !== null && ageMs > BRIEF_STALE_MS)))};
}

export function prepareBriefWork(root, cfg, {query = '', matches = null, ranked, shown, now, wordsData = null}) {
  if (Array.isArray(shown) && Array.isArray(matches) && !shown.some(c => c.kind === 'work')) {
    const rescued = matches.filter(m => m.candidate.kind === 'work' && !CLOSED_STATUSES.has(m.candidate.status) && (m.matched >= 2 || m.score >= 4))
      .sort((a, b) => b.matched - a.matched || b.score - a.score || (b.candidate.updated || '').localeCompare(a.candidate.updated || '')).slice(0, 5).map(m => m.candidate);
    for (const w of rescued) if (!shown.some(c => c.kind === 'work' && c.id === w.id)) shown.push(w);
  }
  const pool = shown || (ranked || []).map(m => m.candidate), workCandidates = pool.filter(c => c.kind === 'work');
  const logs = workCandidates.length ? loadBriefLogs(root, cfg, now) : {landed: [], activity: []}, doneHits = new Map();
  for (const w of workCandidates) { const hit = findNextDoneEvent(w, cfg, now, logs); if (hit) doneHits.set(w.id, hit); }
  const waiting = workCandidates.filter(w => isWaitingOnPerson(w, cfg)).sort((a, b) => (stampMs(a.asked || a.updated, cfg, now) || Infinity) - (stampMs(b.asked || b.updated, cfg, now) || Infinity) || a.id.localeCompare(b.id));
  const actionable = workCandidates.filter(w => !CLOSED_STATUSES.has(w.status) && !['parked', 'idea'].includes(laneGroup(w)) && !isWaitingOnPerson(w, cfg) && !(String(w.status || '').toLowerCase() === 'blocked' && !doneHits.has(w.id)))
    .sort((a, b) => (latestItemTimestamp(a, now, cfg)?.epochMs ?? Infinity) - (latestItemTimestamp(b, now, cfg)?.epochMs ?? Infinity) || a.id.localeCompare(b.id));
  return {cfg, now, workCandidates, doneHits, waiting, unheld: query ? matchingOrders(root, cfg, query, {wordsData, now, limit: 3}) : [], doNext: actionable[0] || null};
}

export const formatUnheldOrderLines = ctx => (ctx?.unheld?.length ? [`ORDERS NOBODY HOLDS ON THIS (${ctx.unheld.length}; hold with item open|update --words <cite>, decide --words <cite>, or note <cite>):`, ...ctx.unheld.map(orderLine)] : []);
export function formatWaitingLines(ctx) {
  if (!ctx?.waiting?.length) return [];
  const {now, waiting} = ctx;
  return [`WAITING ON THE PERSON (${waiting.length}):`, ...waiting.map(w => (w.question ? `- ${w.question}${w.options?.length ? ` [options: ${w.options.join(' | ')}]` : ''} (asked ${formatEventTime(w.asked || w.updated, now)}) [${w.id}]` : `- ${w.title}${w.next ? ` — ${w.next}` : ''} (waiting since ${formatEventTime(w.updated, now)}) [${w.id}]`))];
}
export function formatBriefWorkLines(w, {full = false, ctx}) {
  const {cfg, now, doneHits} = ctx, {ageStr, pastDue, stale} = workItemAgeState(w, cfg, now), doneHit = doneHits.get(w.id);
  const duePart = w.due ? `, due ${shortStamp(w.due)}${pastDue ? ' OVERDUE' : ''}` : '';
  const lines = [
    `[${w.label}] ${w.id}${w.date ? ` (${w.date})` : ''}: ${w.title}${w.holder ? ` [${w.holder}]` : ''}${full && w.file ? ` — ${w.file}` : ''}`,
    `  next: ${w.next || '(none)'}${doneHit ? ` — next names ${doneHit.token}, which ${doneHit.verb} ${doneHit.when} (${doneHit.source}): this item's next is done` : ''}`,
    `  note: ${newestItemNote(w) || '(none)'} | ${ageStr}${duePart}${stale ? ' STALE' : ''}`,
  ];
  if (full && w.rawBody?.trim()) lines.push(...w.rawBody.trim().split('\n').map(l => `  ${l}`));
  return lines;
}
export function formatDoNextLine(ctx) {
  const w = ctx?.doNext;
  if (!w) return '';
  const {cfg, now, doneHits} = ctx, {ageStr, stale} = workItemAgeState(w, cfg, now), doneHit = doneHits.get(w.id);
  return `DO NEXT: ${w.id} — ${w.title}${w.next ? ` | next: ${w.next}` : ''}${doneHit ? ` (next done: ${doneHit.token} ${doneHit.verb} ${doneHit.when})` : ''} (${ageStr}${stale ? ' STALE' : ''})`;
}

export function briefWorkHooks() {
  return {
    prepareBrief: (root, cfg, info) => prepareBriefWork(root, cfg, info),
    beforeDecided: ctx => { for (const line of [...formatUnheldOrderLines(ctx), ...formatWaitingLines(ctx)]) console.log(line); },
    formatWork: (w, opts) => { for (const line of formatBriefWorkLines(w, opts)) console.log(line); },
    afterBrief: ctx => { const line = formatDoNextLine(ctx); if (line) console.log(line); },
  };
}

function matchRecord(c, terms, phrase) {
  const title = searchText(c.title), labels = searchText([c.id, c.when, ...c.tags].join(' ')), body = searchText(c.body);
  let matched = 0, score = 0;
  for (const m of terms) { if (m(title)) score += 4; else if (m(labels)) score += 3; else if (m(body)) score += 1; else continue; matched++; }
  if (matched) {
    if (title === phrase || c.when?.split(',').some(h => searchText(h.trim()) === phrase)) score += 5;
    else if (title.includes(phrase) || labels.includes(phrase)) score += 3;
  }
  return {candidate: c, matched, score, exactProcedure: matched === terms.length && c.kind === 'procedure'};
}

export function cmdBrief(root, cfg, flags, pos, hooks = briefWorkHooks()) {
  const query = pos.join(' ').trim(), phrase = searchText(query), terms = searchTerms(phrase);
  if (!terms.length) fail('usage: recollector brief <words...>');
  const includeAll = Boolean(flags.all), full = Boolean(flags.full), limit = flags.limit === undefined ? 24 : Number(flags.limit);
  if (!Number.isInteger(limit) || limit < 1) fail('--limit must be a positive integer');
  for (const l of briefParkLines(root, cfg, query)) console.log(l);
  const now = nowInZone(cfg), wordsData = loadWords(root, cfg), procs = loadProcedures(root, cfg).items, allWork = loadWork(root, cfg).items, candidates = [];
  for (const l of newestLines(root, cfg, query, {wordsData, procedures: procs})) console.log(l);
  for (const p of procs) candidates.push({...p, kind: 'procedure', label: 'PROCEDURE', date: p.updated.slice(0, 10)});
  for (const w of allWork) if (includeAll || isLiveWork(w, cfg)) candidates.push({...w, kind: 'work', label: `WORK ${w.status}`, tags: [...w.tags, w.area, w.holder, w.status], rawBody: w.body, body: [w.where, w.next, w.question, ...(w.options || []), w.agent_note, w.done_when, w.body].filter(Boolean).join('\n'), date: w.updated.slice(0, 10)});
  for (const w of wordsData.allEntries) if (includeAll || (!w.supersededBy && w.source !== 'relay')) candidates.push({...w, id: w.cite, kind: 'words', title: w.note, label: w.source === 'relay' ? 'RELAY' : 'WORDS', body: [w.context, w.quote].join('\n')});
  candidates.push(...(hooks?.extraBrief?.(root, cfg, {includeAll, now}) || []));
  const matches = [];
  for (const c of candidates) { const m = matchRecord(c, terms, phrase); if (!m.matched) continue; c.date ||= extractLatestDateFromText(c.body, now.year, now.dateStr); matches.push(m); }
  const exactCount = matches.filter(m => m.matched === terms.length).length;
  const multiCount = !exactCount && terms.length >= 2 ? matches.filter(m => m.matched >= 2).length : 0;
  const ranked = (exactCount ? matches.filter(m => m.matched === terms.length) : multiCount ? matches.filter(m => m.matched >= 2) : matches)
    .sort((a, b) => Number(b.exactProcedure) - Number(a.exactProcedure) || b.matched - a.matched || b.score - a.score || (b.candidate.date || '').localeCompare(a.candidate.date || '') || (b.candidate.updated || b.candidate.time || '').localeCompare(a.candidate.updated || a.candidate.time || '') || a.candidate.id.localeCompare(b.candidate.id));
  const shown = ranked.slice(0, limit).map(m => m.candidate), firstProc = shown.find(c => c.kind === 'procedure');
  const briefCtx = hooks?.prepareBrief?.(root, cfg, {query, matches, ranked, shown, now, wordsData}) || null;
  hooks?.beforeDecided?.(briefCtx);
  for (const l of ownWordsOn(matches, full)) console.log(l);
  printDecided(root, cfg, query, {limit: full ? 24 : 8, all: includeAll, wordsByCite: wordsData.byCite});
  for (const l of unpushedLines(root, cfg)) console.log(l);
  for (const l of recallLines(root, cfg, {matches, items: allWork, terms, now, match: (c, t) => matchRecord(c, t, phrase), max: full ? 20 : 6})) console.log(l);
  console.log(`brief "${query}" (${ranked.length} ${includeAll ? 'all' : 'live'} matches${!exactCount && ranked.length ? ' (partial)' : ''}; showing ${shown.length})`);
  for (const c of shown) {
    if (c.kind === 'work' && hooks?.formatWork) { hooks.formatWork(c, {full, ctx: briefCtx}); continue; }
    const {kind, label, id, date, title, when, file, body, quote, holder, next} = c, heading = `[${label}] ${id}${date ? ` (${date})` : ''}`;
    let summary = c.summary || title;
    if (kind === 'words') summary = `"${clip(quote.replace(/\s+/g, ' '), title ? 80 : 110)}"${title ? ` (note: ${clip(title, 50)})` : ''}`;
    if (kind === 'procedure' && when) summary += ` — when: ${clip(when, 65)}`;
    if (kind === 'work') summary += `${holder ? ` [${holder}]` : ''}${next ? ` — next: ${clip(next, 55)}` : ''}`;
    if (full) { console.log(`\n${heading} — ${file}`); if (when) console.log(`  when: ${when}`); console.log(`  ${summary}`); }
    else console.log(clip(`${heading}: ${summary}`, 142));
    if (kind === 'procedure' && oneTool(c)) console.log('  ' + oneTool(c));
    if (kind === 'procedure' && c.spec && (full || c === firstProc)) {
      const {rules, tagged} = specLines(root, cfg, c.spec, {wordsData});
      console.log('  ' + [...rules, ...tagged].join('\n').split('\n').slice(0, full ? undefined : 24).join('\n  '));
      console.log(`  (all of it: recollector spec ${c.spec})`);
    } else if ((full || c === firstProc) && body.trim() && body.trim() !== summary) console.log('  ' + body.trim().split('\n').join('\n  '));
    if (kind === 'procedure') for (const line of behindLines(body, wordsData)) console.log(line);
  }
  hooks?.afterBrief?.(briefCtx);
}
