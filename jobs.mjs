import {spawnSync} from 'node:child_process';
import {readFileSync} from 'node:fs';
import {join} from 'node:path';
import {CLOSED_STATUSES, clip, fail, findRecord, loadWork, parseList, writeItem} from './core.mjs';
import {isJobItem, jobOf} from './jobs-view.mjs';
import {homesHolding, landedSince, names} from './incoming.mjs';

export {jobOf};
const isJob = isJobItem;
const open = w => !CLOSED_STATUSES.has(w.status);
const git = (root, args) => { const r = spawnSync('git', ['-C', root, ...args], {encoding: 'utf8', maxBuffer: 1 << 26, timeout: 4000}); return r.status === 0 ? r.stdout : ''; };

function droppedByName(root) {
  let text = '';
  try { text = readFileSync(join(root, 'handover', 'dispositions.tsv'), 'utf8'); } catch { text = git(root, ['show', 'HEAD:handover/dispositions.tsv']); }
  return names(text);
}

export function stillOpen(root, cfg, item, items, {nowMs = Date.now()} = {}) {
  const pieces = items.filter(w => w.id !== item.id && open(w) && jobOf(w) === item.id);
  const own = parseList(item.meta?.branches ?? item.branches).map(b => b.replace(/^(?:refs\/remotes\/)?origin\//, ''));
  if (!own.length) return {pieces, branches: []};
  const tips = new Map(git(root, ['for-each-ref', '--format=%(refname:strip=3)%09%(contents:subject)', ...own.map(b => `refs/remotes/origin/${b}`)])
    .split('\n').filter(Boolean).map(l => l.split('\t')));
  const home = homesHolding(root, cfg, own.map(branch => ({branch, subject: tips.get(branch) || ''})), landedSince(cfg, nowMs)), gone = droppedByName(root);
  return {pieces, branches: own.filter(b => !home.has(b) && !gone.has(b)).map(b => (tips.has(b) ? b : `${b} (no such branch)`))};
}

export const landingOnly = (outcome, proof) => /^\s*Landed on /i.test(String(outcome || ''))
  || (Boolean(proof) && proof !== true && parseList(proof).every(p => /^commit:/i.test(String(p).trim())));

export function keepOpen(root, cfg, id, {outcome = '', proof = '', seen = '', done = true, nowMs = Date.now()} = {}) {
  const entry = id ? findRecord(root, cfg, 'work', id, loadWork) : null;
  if (!entry) return null;
  const items = loadWork(root, cfg).items, item = items.find(w => w.id === (entry.meta.id || id));
  if (!item) return null;
  const {pieces, branches} = stillOpen(root, cfg, item, items, {nowMs});
  if (!pieces.length && !branches.length && done && outcome && !String(seen || '').trim() && landingOnly(outcome, proof)) {
    writeItem(root, cfg, 'update', {id: item.id, status: 'landed, not done', note: `Close asked on a landing alone${outcome ? ` (${clip(outcome, 200)})` : ''}; landed is not done, so it stays open`});
    return [`kept open ${item.id}: landed is not done. It stays open until what its next names is in the app.`,
      `- still to do: ${clip(item.next || 'its next is empty: write what is left', 300)}`,
      'It closes when a person can see it done in the app: recollector item done <id> --outcome "<what shipped>" --seen "<where a person sees it, e.g. Watercolor for iOS 2.4 on the App Store>"'];
  }
  if (!pieces.length && !branches.length) return null;
  const waits = [...pieces.map(p => `piece ${p.id} (${p.holder || 'no owner'})`), ...branches.map(b => `branch ${b} not landed`)];
  writeItem(root, cfg, 'update', {id: item.id, status: 'closing', note: `Close asked${outcome ? ` (${clip(outcome, 200)})` : ''}; open until each lands or is dropped by name: ${waits.join(', ')}`});
  return [`kept open ${item.id} as closing: ${waits.length} still open under it`, ...waits.map(w => `- ${w}`),
    ...(item.next ? [`- still to do: ${clip(item.next, 300)}`] : []),
    'It closes when each is done in the app or dropped by name: a piece with recollector item done or item decline <id> --note "<why>", a branch with a line in handover/dispositions.tsv.'];
}

export function jobLines(root, cfg, {limit = 8} = {}) {
  let items = [];
  try { items = loadWork(root, cfg).items.filter(open); } catch { return []; }
  const jobs = items.filter(w => isJob(w, items)).sort((a, b) => (a.order ?? 999999) - (b.order ?? 999999) || a.title.localeCompare(b.title)), ids = new Set(items.map(w => w.id));
  const orphans = items.filter(w => jobOf(w) && !ids.has(jobOf(w))), loose = items.filter(w => !jobOf(w) && !jobs.includes(w));
  if (!jobs.length && !orphans.length) return loose.length ? [`NOT UNDER A JOB: all ${loose.length} open items. Make each job an item tagged job, and put the work started for it under it (recollector item update <id> --tags job:<job-id>); recollector jobs lists them.`] : [];
  const line = j => { const ps = items.filter(p => jobOf(p) === j.id), owner = ps.filter(p => !p.holder).length; return `- ${clip(j.title.replace(/^Job:\s*/i, ''), 90)} [${j.holder || 'NO OWNER'}]: ${ps.length ? `${ps.length} open${owner ? `, ${owner} with no owner` : ''}: ${ps.slice(0, 2).map(p => `${clip(p.title, 40)} (${p.holder || 'no owner'})`).join('; ')}${ps.length > 2 ? `; +${ps.length - 2} more` : ''}` : 'no pieces open'}${j.status === 'closing' ? ', closing' : ''} [${j.id.slice(0, 40)}]`; };
  return [`JOBS (${jobs.length}; each stays open until every piece under it has landed or been dropped by name):`, ...jobs.slice(0, limit).map(line),
    ...(jobs.length > limit ? [`- and ${jobs.length - limit} more (recollector jobs)`] : []),
    ...(orphans.length ? [`PIECES WHOSE JOB IS NOT OPEN (${orphans.length}): ${orphans.slice(0, 5).map(w => `${w.id.slice(0, 40)} -> ${jobOf(w)}`).join(', ')}`] : []),
    ...(loose.length ? [`NOT UNDER A JOB (${loose.length}): put each under its job (recollector item update <id> --tags job:<job-id>) or tag it job; recollector jobs lists them.`] : [])];
}

export function requireJob(root, cfg, flags) {
  const tags = parseList(flags.tags).map(t => String(t).trim());
  if (tags.some(t => t.toLowerCase() === 'job')) return;
  const items = loadWork(root, cfg).items.filter(open), jobs = items.filter(w => isJob(w, items));
  const named = tags.map(t => /^job:(.+)$/i.exec(t)?.[1]?.trim()).find(Boolean);
  if (named ? jobs.some(j => j.id === named) : !jobs.length) return;
  fail([named ? `no open job ${named}.` : 'new work opens under a job: add --job <job-id>, or open it as a job with --tags job.',
    ...(jobs.length ? ['Open jobs:', ...jobs.map(j => `  ${j.id}: ${clip(j.title, 100)} [${j.holder || 'no owner'}]`)] : ['No job is open: open one with recollector job open "<title>" --holder <who>.'])].join('\n'));
}

export function jobOpenFlags(flags, pos) {
  const title = (flags.title && flags.title !== true ? String(flags.title) : pos.join(' ')).trim();
  if (!title) fail('usage: recollector job open "<title>" --holder <who> [--words <cites>]');
  return {...flags, title: /^job:/i.test(title) ? title : `Job: ${title}`, tags: [...parseList(flags.tags), 'job'].join(', ')};
}

export function cmdJob(root, cfg, id) {
  const items = loadWork(root, cfg).items.filter(open), job = items.find(w => w.id === id) || items.find(w => w.id.startsWith(id) && isJob(w, items));
  if (!job) fail(`no open job ${id} (recollector jobs lists them)`);
  const pieces = items.filter(w => jobOf(w) === job.id);
  console.log(`JOB ${job.title} [${job.holder || 'NO OWNER'}] (${job.status}) [${job.id}]`);
  if (job.next) console.log(`  next: ${job.next}`);
  for (const w of pieces) console.log(`  - ${w.status} | ${clip(w.title, 110)} | ${w.holder || 'no owner'}${w.next ? ` | next: ${clip(w.next, 120)}` : ''} [${w.id}]`);
  if (!pieces.length) console.log('  no pieces open: when its work is done, recollector item done ' + job.id + ' --outcome "<what shipped>" --seen "<where a person sees it in the app>"');
}

export function cmdJobs(root, cfg) {
  const lines = jobLines(root, cfg, {limit: Infinity}), items = loadWork(root, cfg).items.filter(open);
  const loose = items.filter(w => !jobOf(w) && !isJob(w, items));
  for (const l of lines.length ? lines : ['jobs: no open work']) console.log(l);
  for (const w of loose) console.log(`  - ${w.id}: ${clip(w.title, 100)} [${w.holder || 'no owner'}]`);
}
