import {existsSync, readFileSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {clip, findDecisions, gitStateFile, latestItemTimestamp, loadProcedures, loadWork, loadWords, nowInZone, parseList, printProcedure, shortStamp, stampMs, textStems, topicGroups} from './core.mjs';
import {matchLiveItems} from './known.mjs';
import {procedureMatches, saysTerm} from './procedures.mjs';
import {isStatus, named, newestOn, products} from './newest.mjs';

const SHOWN_MS = 10 * 60 * 1000, ON_SHOWN_MS = 60 * 60 * 1000;
const OPEN_CAP = 5, SPEC_PROC_BUDGET = 4500;
const JOB_PATH = /(?:^|[\s"'/=])(?:briefs?|packets?)\/|\bpacket\.sh\b|\bmail\/(?!lead\/|recollector\/|owner\/|claude-duet\/)[\w.-]+\//i;
export const PLATFORMS = [
  {spec: 'ios', names: ['iOS apps'], re: /(^|[^a-z0-9])(ios|iphones?|ipads?|testflight|app store)(?![a-z0-9])/i, stems: ['ios', 'iphon', 'ipad', 'testflight']},
  {spec: 'android', names: ['Android apps'], re: /(^|[^a-z0-9])(android|google play|play store|play console)(?![a-z0-9])/i, stems: ['android', 'play']},
  {spec: 'windows', names: ['Windows apps'], re: /(^|[^a-z0-9])(windows|msix|microsoft store)(?![a-z0-9])/i, stems: ['window', 'msix']},
];
const PROBLEM = /\b(?:fail(?:ed|s|ure)?|did not|didn't|not open|timed out|hang|stall(?:ed)?|crash(?:ed|es)?|broken|rejected|lost|covers? it)\b/i;
export const about = w => [w.title, ...(w.tags || []), w.where || ''].join(' ');

export function jobText(input) {
  const name = String(input?.tool_name || ''), ti = input?.tool_input || {};
  if (/send_message$|create_session$/.test(name)) return [ti.message, ti.prompt, ti.title].filter(x => typeof x === 'string').join('\n');
  if (name === 'Bash') return JOB_PATH.test(String(ti.command || '')) ? String(ti.command) : '';
  if (/^(?:Write|Edit|MultiEdit)$/.test(name) && JOB_PATH.test(String(ti.file_path || ''))) {
    return [ti.file_path, ti.content, ti.new_string, ...(Array.isArray(ti.edits) ? ti.edits.map(e => e?.new_string) : [])].filter(x => typeof x === 'string').join('\n');
  }
  return '';
}

export const topics = (root, cfg, procedures = null) => [...products(root, cfg, procedures), ...PLATFORMS];

function tsvRows(path, cols) {
  if (!existsSync(path)) return [];
  return readFileSync(path, 'utf8').split('\n').filter(l => l.trim() && !l.startsWith('#'))
    .map(l => Object.fromEntries(l.split('\t').map((v, i) => [cols[i] || `c${i}`, v])));
}

export function proceduresFor(t, text, procedures) {
  const said = term => saysTerm(text, term);
  return procedures.map(p => ({p, terms: parseList(p.when).filter(w => t.re.test(` ${w} `))})).filter(x => x.terms.length)
    .map(x => ({...x, hits: parseList(x.p.when).filter(said).length})).sort((a, b) => b.hits - a.hits || b.terms.length - a.terms.length).map(x => x.p);
}

function openForTopic(work, t, text, plats, cfg, nowZ) {
  const touched = w => stampMs(w.updated, cfg, nowZ) || latestItemTimestamp(w, nowZ, cfg)?.epochMs || 0;
  let open;
  if (t.stems) {
    open = matchLiveItems(work, '', cfg, {textOf: about, groups: [t.stems], now: nowZ});
  } else {
    const low = String(text || '').toLowerCase();
    const matched = t.names.filter(n => low.includes(n.toLowerCase()));
    const queries = matched.length ? matched : t.names;
    const seen = new Map();
    for (const q of queries) for (const w of matchLiveItems(work, q, cfg, {textOf: about, now: nowZ})) seen.set(w.id, w);
    open = [...seen.values()].sort((a, b) => touched(a) - touched(b) || a.id.localeCompare(b.id));
  }
  if (plats.length && !plats.includes(t)) {
    open = open.filter(w => { const st = textStems(about(w)); return plats.some(p => p.stems.some(s => st.has(s))); });
  }
  return open;
}

function formatOpenWork(open, label, topicArg, full) {
  if (!open.length) return [];
  const cap = full ? Infinity : OPEN_CAP, shown = open.slice(0, cap), lines = [];
  lines.push(`OPEN WORK ON ${label.toUpperCase()} (${open.length}, oldest first):`);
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
  const printed = new Set();
  const plats = PLATFORMS.filter(p => found.includes(p));
  const out = [];
  for (const t of found) {
    const all = newestOn(t, words, {limit: 12, nowMs}), said = [...all.filter(w => isStatus(w.quote)).slice(0, 1), ...all.filter(w => !isStatus(w.quote)).slice(0, 2)];
    const procs = proceduresFor(t, text, procedures).filter(p => !printed.has(p.id));
    const done = landed.filter(r => t.re.test(r.what)).slice(-3), out2 = shipped.filter(r => t.re.test(r.what)).slice(-2);
    const open = openForTopic(work, t, text, plats, cfg, nowZ);
    if (!procs.length && !said.length && !done.length && !out2.length && !open.length) continue;
    if (procs.length) {
      let procText = printProcedure(procs[0], root, cfg);
      if (!full && procs[0].spec && procText.length > SPEC_PROC_BUDGET) {
        const kept = [];
        let used = 0;
        for (const l of procText.split('\n')) {
          if (used + l.length + 1 > SPEC_PROC_BUDGET) break;
          kept.push(l); used += l.length + 1;
        }
        procText = `${kept.join('\n')}\n(all of it: recollector spec ${procs[0].spec})`;
      }
      out.push(`HOW ${t.names[0].toUpperCase()} WORK IS DONE: ${procText}`);
      if (procs.length > 1) out.push(`Also for ${t.names[0]}: ${procs.slice(1, 4).map(p => `${p.title} (records/procedures/${p.id}.md)`).join('; ')}`);
      printed.add(procs[0].id);
    }
    out.push(`HISTORY OF ${t.names[0].toUpperCase()} BEFORE THIS WORK (facts: read them before you decide what to do):`);
    for (const w of said) out.push(`- he said ${shortStamp(w.time || w.date)}${isStatus(w.quote) ? ' (STATUS)' : ''}: "${clip(w.quote.replace(/\s+/g, ' '), 140)}" (${w.cite})`);
    for (const r of done) out.push(`- landed ${r.stamp}: ${clip(r.what, 110)}${r.result ? ` (${clip(r.result, 60)})` : ''}`);
    for (const r of out2) out.push(`- shipped ${r.stamp}: ${clip(r.what, 110)}`);
    out.push(...formatOpenWork(open, t.names[0], t.spec, full));
  }
  return out;
}

export const runOnly = command => command.replace(/<<-?\s*(['"]?)(\w+)\1[^\n]*\n[^]*?\n\s*\2(?=\s|$)/g, '<<$2');

const READ_MS = 2 * 60 * 60 * 1000;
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
  const file = gitStateFile(root, 'recollector-history-shown.json');
  try { writeFileSync(file, '{}'); } catch {}
}

export function historyFor(root, cfg, input, {nowMs = Date.now()} = {}) {
  const isPrompt = typeof input?.prompt === 'string';
  const file = gitStateFile(root, 'recollector-history-shown.json');
  let shown = {};
  try { shown = JSON.parse(readFileSync(file, 'utf8')); } catch {}
  const reads = isPrompt ? [] : readsOf(root, cfg, input);
  for (const key of reads) shown[`read:${key}`] = nowMs;
  const save = () => { try { writeFileSync(file, JSON.stringify(shown)); } catch {} };
  const text = isPrompt ? input.prompt : jobText(input);
  const command = !isPrompt && input?.tool_name === 'Bash' ? runOnly(String(input?.tool_input?.command || '')) : '';
  if ((!text && !command) || (isPrompt && /^\s*<task-notification>/.test(text))) { if (reads.length) save(); return ''; }
  const upload = isPrompt && /^\s*@"/.test(text);
  const lines = upload ? [] : [...(isPrompt ? saidBeforeLines(root, cfg, text, {nowMs, shown}) : []), ...reminderLines(root, cfg, {text, command}, {nowMs, shown})];
  if (lines.length || reads.length) save();
  return lines.join('\n');
}

function reminderLines(root, cfg, {text, command}, {nowMs, shown}) {
  const quiet = key => nowMs - (shown[`read:${key}`] || 0) < READ_MS || nowMs - (shown[`named:${key}`] || 0) < SHOWN_MS;
  const procs = procedureMatches(loadProcedures(root, cfg).items.filter(p => !p.spec), {text, command})
    .filter(x => text || x.on).map(x => x.p).filter(p => !quiet(`proc:${p.id}`)).slice(0, 3);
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
  return ['SAID BEFORE (the record holds it: find why it did not reach this work, and fix that path in the tool or procedure that should have shown it, the turn you answer him):',
    ...found.map(({d}) => { const ds = days(d); return `- ${clip(d.title, 160)} [${d.id}, his words ${ds.length} time${ds.length === 1 ? '' : 's'}, ${ds[0]} to ${ds.at(-1)}]`; })];
}

export const historyForPre = historyFor;

export function cmdHistory(root, cfg, flags, rest) {
  const text = rest.join(' ').trim();
  if (!text) { console.log('usage: recollector history <product, platform or the work you are about to start>'); return; }
  const lines = historyLines(root, cfg, text, {full: true});
  console.log(lines.length ? lines.join('\n') : `"${clip(text, 60)}" matches no product, platform or open work: recollector spec lists the products`);
}
