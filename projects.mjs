import {existsSync, readFileSync} from 'node:fs';
import {join, relative} from 'node:path';
import {CLOSED_STATUSES, COMMON, clip, escRegex, fail, isPersonWords, laneGroup, laneLogFile, laneWordsMatch, loadDecisions, loadProcedures, loadWords, loadWork, matchesHolder, optionText, parseList, textStems, writeItem} from './core.mjs';

const PIECE_TAG = /^(?:project|job):(.+)$/i, PROJECT_TAG = /^(?:project|job)$/i, OLD_NAME = /^Job:\s*/i;
const tagsOf = w => (w.tags || parseList(w.meta?.tags)).map(String);
export const projectOf = w => {
  const in2 = tagsOf(w).map(t => PIECE_TAG.exec(t)?.[1]?.trim()).filter(Boolean);
  return in2.length < 2 ? in2[0] || '' : [...String(w.body || '').matchAll(/^- (\d{4}-\d\d-\d\d \d\d:\d\d)[^\n]*?(?:project|job):([\w-]+)[^\n]*$/gm)].sort((a, b) => a[1].localeCompare(b[1])).map(m => m[2]).findLast(id => in2.includes(id)) || in2.at(-1);
};
const holders = new WeakMap(), idsNamed = items => holders.get(items) || holders.set(items, new Set(items.filter(w => projectOf(w) !== w.id).map(projectOf))).get(items);
export const isProject = (w, items) => tagsOf(w).some(t => PROJECT_TAG.test(t)) || idsNamed(items).has(w.id);
const isOpenItem = w => !CLOSED_STATUSES.has(w.status), later = w => ['idea', 'parked'].includes(laneGroup(w));
const name = p => p.title.replace(OLD_NAME, ''), one = s => String(s ?? '').replace(/\s+/g, ' ').trim();
const inOrder = (a, b) => (a.order ?? 999999) - (b.order ?? 999999) || a.title.localeCompare(b.title);
const openItems = (root, cfg) => loadWork(root, cfg).items.filter(isOpenItem);
const projectsIn = items => items.filter(w => isProject(w, items)).sort(inOrder);

const plainText = t => String(t ?? '').normalize('NFC').toLowerCase().replace(/[\u2018\u2019]/g, "'");
function namesOf(p, procedures = []) {
  const plain = p.id.replace(/^job-/, ''), own = [...parseList(p.meta?.names), ...procedures.filter(x => x.spec === p.id || x.spec === plain).flatMap(x => x.names)];
  return [...new Set([plain, plain.replace(/-/g, ' '), ...(name(p).split(/\s+/).length <= 4 ? [name(p)] : []), ...own].map(n => plainText(n).trim()).filter(n => n.length > 1))];
}
function namesIn(text, projects, procedures) {
  const t = plainText(text), spans = projects.flatMap(p => namesOf(p, procedures).flatMap(n => {
    const words = escRegex(n).replace(/[\s-]+/g, '[\\s-]*'), re = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u.test(n) ? new RegExp(words, 'gu') : new RegExp(`(?<![\\p{L}\\p{N}])${words}(?![\\p{L}\\p{N}])`, 'gu');
    return [...t.matchAll(re)].map(m => ({p, from: m.index, to: m.index + m[0].length}));
  }));
  return projects.filter(p => spans.some(a => a.p === p && !spans.some(b => b.p !== p && b.from <= a.from && b.to >= a.to && b.to - b.from > a.to - a.from)));
}
function findProject(root, cfg, id, items = openItems(root, cfg)) {
  const all = projectsIn(items), want = one(id).toLowerCase();
  return all.find(p => p.id === want || p.id === `job-${want}`) || all.find(p => namesOf(p, loadProcedures(root, cfg).items).includes(plainText(want)))
    || (all.filter(p => p.id.startsWith(want)).length === 1 && all.find(p => p.id.startsWith(want))) || null;
}

export function underProject(root, cfg, flags, text = '') {
  const tags = parseList(flags.tags).map(t => t.trim()), asked = optionText(flags.project) || tags.map(t => PIECE_TAG.exec(t)?.[1]?.trim()).find(Boolean) || '';
  if (!asked && tags.some(t => PROJECT_TAG.test(t))) return '';
  const items = openItems(root, cfg), projects = projectsIn(items);
  if (!asked && !projects.length) return '';
  const named = asked ? [findProject(root, cfg, asked, items)].filter(Boolean) : namesIn(text, projects, loadProcedures(root, cfg).items);
  if (asked && !named.length) fail([`no open project ${asked}.`, ...(projects.length ? ['Open projects:', ...projects.map(x => `  ${x.id}: ${clip(name(x), 100)}`)] : []), 'A new one: recollector project start "<what it is called>" [--name ID]'].join('\n'));
  if (named.length !== 1) return `IN NO PROJECT${named.length ? `, its words name ${named.map(p => p.id).join(' and ')}` : ''}: recollector item update <id> --project <id>`;
  flags.tags = [...tags.filter(t => !PIECE_TAG.test(t)), `project:${named[0].id}`].join(', ');
  return asked ? '' : `It is in the project ${named[0].id}`;
}
export function nextLater(root, cfg, flags) {
  const id = PIECE_TAG.exec(parseList(flags.tags).find(t => PIECE_TAG.test(t)) || '')?.[1]?.trim();
  if (id) flags.order = String(1 + Math.max(0, ...openItems(root, cfg).filter(w => projectOf(w) === id && later(w)).map(w => (w.order < 999999 ? Number(w.order) || 0 : 0))));
}
export function moveToProject(root, cfg, flags, id) {
  const items = openItems(root, cfg), item = items.find(w => w.id === id), p = findProject(root, cfg, optionText(flags.project), items);
  if (!p) fail(`no open project ${optionText(flags.project)} (recollector projects lists them)`);
  if (item && isProject(item, items)) fail(`${id} is a project itself`);
  const old = item ? tagsOf(item).filter(t => PIECE_TAG.test(t) && PIECE_TAG.exec(t)[1].trim() !== p.id) : [];
  flags.tags = [...parseList(flags.tags), `project:${p.id}`].join(', ');
  if (old.length) flags.untag = [...parseList(flags.untag), ...old].join(', ');
}
export function takeIn(root, cfg, id) {
  const items = openItems(root, cfg), projects = projectsIn(items), procedures = loadProcedures(root, cfg).items;
  const own = items.filter(w => !projectOf(w) && !projects.includes(w) && namesIn(w.title, projects, procedures).map(p => p.id).join() === id).sort(inOrder);
  let order = 0;
  for (const w of own) writeItem(root, cfg, 'update', {id: w.id, tags: `project:${id}`, ...(later(w) ? {order: String(++order)} : {})});
  if (own.length) console.log([`TAKEN IN, since they name it (${own.length}):`, ...own.map(w => `- ${clip(w.title, 110)} [${w.id}]`), 'One that does not belong: recollector item update <id> --project <another>'].join('\n'));
}
export function startFlags(flags, pos) {
  const title = (optionText(flags.title) || pos.join(' ')).trim();
  if (!title) fail('usage: recollector project start "<what it is called>" [--name ID] [--names "<what else it is called>"] [--words CITES] [--holder WHO] [--body TEXT]');
  if (/^start$/i.test(optionText(flags.name) || title)) fail('recollector project start begins one, so none can have that name: add --name <id>');
  if (!flags.name && title.split(/\s+/).length > 5) fail('give it a short name that stays: --name <id>, like --name bird-atlas');
  return {...flags, title, tags: [...parseList(flags.tags), 'project'].join(', ')};
}


const itemLine = w => `- ${clip(w.title, 110)} | ${w.holder || 'nobody'}${w.status === 'running' || w.status === 'open' ? '' : ` | ${w.status}`}${w.next ? ` | next: ${clip(one(w.next), 120)}` : ''} [${w.id}]`;
const rows = file => (existsSync(file) ? readFileSync(file, 'utf8').split('\n').map(l => l.split('\t')) : []);
export function cmdProject(root, cfg, flags, [id]) {
  const items = openItems(root, cfg), p = findProject(root, cfg, id, items);
  if (!p) fail(`no open project ${id} (recollector projects lists them)`);
  const plain = p.id.replace(/^job-/, ''), all = Boolean(flags.full), procedures = loadProcedures(root, cfg).items, names = namesOf(p, procedures), all2 = projectsIn(items), re = {test: t => namesIn(t, all2, procedures).includes(p)}, words = loadWords(root, cfg);
  const pieces = items.filter(w => projectOf(w) === p.id).sort(inOrder), now = pieces.filter(w => !later(w)), wait = pieces.filter(later), most = all ? Infinity : 12;
  const cited = new Set([p, ...pieces].flatMap(w => w.words || [])), said = words.allEntries.filter(w => isPersonWords(w) && (cited.has(w.cite) || re.test(w.quote)))
    .sort((a, b) => `${b.date} ${b.time}`.localeCompare(`${a.date} ${a.time}`));
  const rules = loadDecisions(root, cfg).items.filter(d => d.status === 'live' && d.specs.some(x => x === p.id || x === plain)).length, pages = procedures.filter(x => [p.id, plain].includes(x.spec) || re.test(x.title || ''));
  const what = one((p.body || '').split(/^## Log\b/m)[0]), out = [...rows(laneLogFile(root, cfg)).map(r => [r[0], r[2]]), ...rows(join(root, cfg.recordsDir, 'shipped.tsv')).map(r => [r[0], r[1]])].filter(r => r[1] && re.test(r[1])).sort((a, b) => b[0].localeCompare(a[0]));
  const list = (head, ls, more) => (ls.length ? [`${head}:`, ...ls.slice(0, more), ...(ls.length > more ? [`  + ${ls.length - more} more: recollector project ${p.id} --full`] : [])] : []);
  console.log([`${name(p)} [${p.id}]${p.holder ? ` | ${p.holder}` : ''}${p.next ? ` | next: ${clip(one(p.next), 200)}` : ''}`, ...(what ? [clip(what, all ? 4000 : 600)] : []),
    ...list(`OPEN (${now.length})`, now.map(itemLine), most),
    ...list(`LATER (${wait.length}), in this order. Nobody begins one before the person says so`, wait.map((w, i) => { const w1 = (w.words || []).map(c => words.byCite.get(c)).find(isPersonWords); return `${i + 1}. ${clip(w.title, 110)}${w1 ? ` | "${clip(one(w1.quote), 140)}"` : ''} [${w.id}]`; }), most),
    ...list(`WHAT THEY SAID ABOUT IT (${said.length}, newest first)`, said.map(w => `- ${w.time || w.date}: "${clip(one(w.quote), all ? 1000 : 260)}" (${w.cite})`), all ? Infinity : 5),
    ...list('OUT', out.map(r => `- ${r[0]}: ${clip(one(r[1]), 120)}`), all ? Infinity : 3),
    ...(pages.length ? [`HOW IT IS DONE: ${pages.map(x => relative(root, x.absPath || join(root, x.file || ''))).join(', ')}`] : []), ...(rules ? [`RULES: ${rules}, recollector about --spec ${plain}`] : []),
    `(It is found by: ${names.join(', ')}. More names: recollector item update ${p.id} --names "a, b")`].join('\n'));
}
export function cmdProjects(root, cfg) {
  const ls = projectLines(root, cfg, {limit: Infinity});
  console.log((ls.length ? ls : ['no project yet: recollector project start "<what it is called>"']).join('\n'));
  const items = openItems(root, cfg);
  if (projectsIn(items).length) for (const w of items.filter(x => !projectOf(x) && !isProject(x, items))) console.log(`  - ${w.id}: ${clip(w.title, 100)} [${w.holder || 'nobody'}]`);
}
export function projectLines(root, cfg, {limit = 8} = {}) {
  let items = [];
  try { items = openItems(root, cfg); } catch { return []; }
  const projects = projectsIn(items), ids = new Set(items.map(w => w.id)), orphans = items.filter(w => projectOf(w) && !ids.has(projectOf(w))), loose = items.filter(w => !projectOf(w) && !projects.includes(w));
  if (!projects.length) return [];
  const line = p => { const ps = items.filter(w => projectOf(w) === p.id), now = ps.filter(w => !later(w)), free = now.filter(w => !w.holder).length; return `- ${clip(name(p), 90)} [${p.id}]${p.holder ? ` | ${p.holder}` : ''}: ${now.length} open${free ? `, ${free} with nobody` : ''}${ps.length > now.length ? `, ${ps.length - now.length} later` : ''}${p.status === 'closing' ? ', closing' : ''}`; };
  return [`PROJECTS (${projects.length}; one whole: recollector project <id>):`, ...projects.slice(0, limit).map(line), ...(projects.length > limit ? [`- and ${projects.length - limit} more (recollector projects)`] : []),
    ...(orphans.length ? [`THEIR PROJECT IS NOT OPEN (${orphans.length}): ${orphans.slice(0, 5).map(w => `${w.id} -> ${projectOf(w)}`).join(', ')}`] : []),
    ...(loose.length ? [`IN NO PROJECT (${loose.length}): recollector item update <id> --project <id>`] : [])];
}
export function projectHint(root, cfg, text, items) {
  const open = items.filter(isOpenItem), projects = projectsIn(open);
  if (!projects.length || !text) return [];
  const procedures = loadProcedures(root, cfg).items;
  return namesIn(text, projects, procedures).slice(0, 3).map(p => { const ps = open.filter(w => projectOf(w) === p.id), wait = ps.filter(later).length; return `PROJECT ${p.id}: ${ps.length - wait} open${wait ? `, ${wait} for later` : ''}. All of it: recollector project ${p.id}`; });
}

export function laterLines(root, cfg, title) {
  let items = [];
  try { items = openItems(root, cfg).filter(later); } catch { return []; }
  const stems = t => [...textStems(t)].filter(x => x.length > 3 && !COMMON.has(x)), own = new Set(stems(title)), byCite = items.length ? loadWords(root, cfg).byCite : new Map();
  return items.filter(w => { const n = stems(w.title).filter(t => own.has(t)).length; return n >= 2 || (n === 1 && stems(w.title).length === 1); }).slice(0, 2)
    .map(w => { const said = (w.words || []).map(c => byCite.get(c)).find(isPersonWords); return `THIS IS KEPT FOR LATER: ${clip(w.title, 100)}${said ? `, they said "${clip(one(said.quote), 160)}"` : ''} [${w.id}]`; });
}


export function projectBoardLines({work, items, lane = null, holder = '', moveIds = new Set(), askedIds = new Set(), compact = false, level = 0, L = null, line, byOldest}) {
  const open = work.filter(isOpenItem), ids = new Set(projectsIn(open).map(w => w.id));
  if (!ids.size) return null;
  const rank = {flight: 0, waiting: 1, next: 2}, order = (a, b) => rank[laneGroup(a)] - rank[laneGroup(b)] || (laneGroup(a) === 'next' ? a.order - b.order : 0) || byOldest(a, b);
  const live = open.filter(w => !ids.has(w.id) && w.status !== 'closing' && rank[laneGroup(w)] !== undefined && !moveIds.has(w.id) && !askedIds.has(w.id)).sort(order);
  const loose = live.filter(w => !ids.has(projectOf(w)) && items.includes(w)), all = projectsIn(open), laneRe = lane ? laneWordsMatch(lane) : null, out = [];
  const isMine = p => {
    const pieces = live.filter(w => projectOf(w) === p.id);
    if (holder) return matchesHolder(p, holder) || pieces.some(w => matchesHolder(w, holder));
    if (!lane) return true;
    if (p.meta?.lane) return p.meta.lane === lane.id;
    if (pieces.some(w => w.meta?.lane === lane.id)) return true;
    if (laneRe && laneRe.test(`${p.title} ${p.id} ${(p.tags || []).join(' ')}`)) return true;
    return !pieces.some(w => w.meta?.lane && w.meta.lane !== lane.id) && !laneRe;
  };
  const mine = all.filter(isMine), others = all.filter(p => !isMine(p));
  if (loose.length) {
    out.push(`IN NO PROJECT (${loose.length}; item update <id> --project <id> puts one there):`, ...loose.slice(0, compact ? 6 : Infinity).map(line));
    if (compact && loose.length > 6) out.push(`  + ${loose.length - 6} more: recollector projects`);
  }
  if (mine.length) {
    out.push(`PROJECTS (${mine.length}; recollector project <id> shows one whole):`);
    const most = compact ? [3, 2, 2, 1][level] ?? 1 : Infinity;
    for (const p of mine) {
      const pieces = live.filter(w => projectOf(w) === p.id), here = holder ? pieces.filter(w => matchesHolder(w, holder)) : lane ? pieces.filter(w => !w.meta?.lane || w.meta.lane === lane.id) : pieces;
      const away = pieces.length - here.length, wait = open.filter(w => projectOf(w) === p.id && later(w)).length;
      out.push(`PROJECT ${clip(name(p), L ? L.title + 20 : 140)} [${p.holder || 'NO OWNER'}]: ${here.length} open${away ? `, ${away} on other lanes` : ''}${wait ? `, ${wait} later` : ''}${p.status === 'closing' ? ', closing' : ''} [${p.id}]`, ...here.slice(0, most).map(w => `  ${line(w)}`));
      if (here.length > most) out.push(`    + ${here.length - most} more: recollector project ${p.id}`);
    }
  }
  if (others.length) { const n = others.reduce((sum, p) => sum + live.filter(w => projectOf(w) === p.id).length, 0); out.push(`Other ${holder ? 'holders' : 'lanes'}: ${others.length} project${others.length === 1 ? '' : 's'}, ${n} open item${n === 1 ? '' : 's'} (recollector projects).`); }
  return out;
}
