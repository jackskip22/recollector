import {spawnSync} from 'node:child_process';
import {existsSync, readFileSync, readdirSync} from 'node:fs';
import {join} from 'node:path';
import {CLOSED_STATUSES, clip, formatAge, loadWork, nowInZone, stampMs} from './core.mjs';
import {incoming, unrecorded} from './incoming.mjs';
import {readCache} from './reconcile.mjs';

const DAY = 24 * 3600e3;
export const LIMITS = {noHolder: 0, loose: 20, backlog: 0, pastDue: 10, staleDays: 7};
const WAITS_ON_HIM = /\b(?:him|his (?:yes|word|ok|answer|call)|he (?:approves|decides|sends|answers|accepts|places|signs|picks)|the owner)\b/i;

export const newestWordDate = w => (w.words || []).map(x => /^(\d{4}-\d{2}-\d{2})/.exec(String(x).trim())?.[1] || '').sort().at(-1) || '';
export const waitsOnHim = w => w.status === 'waiting on the owner' || WAITS_ON_HIM.test(w.next || '');


const git = (root, args) => { const r = spawnSync('git', ['-C', root, ...args], {encoding: 'utf8', maxBuffer: 1 << 28, timeout: 8000}); return r.status === 0 ? r.stdout : ''; };
export function vanishedWork(root, cfg, {nowMs = Date.now(), days = 2} = {}) {
  const dir = cfg.recordsDir || 'records', log = git(root, ['log', `--since=${new Date(nowMs - days * DAY).toISOString()}`, '--diff-filter=D', '--format=%x00%H', '--name-only', '--', `${dir}/work`]);
  const gone = new Map();
  for (const chunk of log.split('\0').filter(Boolean)) {
    const [sha, ...paths] = chunk.split('\n').map(l => l.trim()).filter(Boolean);
    for (const p of paths) if (p.endsWith('.md') && !gone.has(p) && !existsSync(join(root, p))) gone.set(p, sha);
  }
  if (!gone.size) return [];
  const read = f => { try { return readFileSync(f, 'utf8'); } catch { return ''; } };
  const parts = [read(join(root, dir, 'lanes', 'landed.tsv')), read(join(root, 'handover', 'dispositions.tsv'))];
  for (const sub of ['work', 'archive']) { const d = join(root, dir, sub); if (existsSync(d)) for (const f of readdirSync(d)) if (/\.(md|tsv)$/.test(f)) parts.push(read(join(d, f))); }
  const named = parts.join('\n'), out = [];
  for (const [p, sha] of gone) {
    const id = p.split('/').pop().replace(/\.md$/, ''), title = (/^title: (.*)$/m.exec(git(root, ['show', `${sha}^:${p}`])) || [])[1] || '';
    if (named.includes(id) || (title && named.includes(title.slice(0, 60)))) continue;
    out.push({id, title, sha: sha.slice(0, 12)});
  }
  return out;
}

export function recordHealth(root, cfg, {now = null, items = null, rec, loose, vanished} = {}) {
  const nowZ = now || nowInZone(cfg, new Date(Number(Date.parse(process.env.RECOLLECTOR_NOW || '')) || Date.now()));
  const limits = {...LIMITS, ...(cfg.raw?.health || {})};
  const open = (items || loadWork(root, cfg).items).filter(w => !CLOSED_STATUSES.has(w.status));
  const cache = loose !== undefined ? null : rec !== undefined ? rec : readCache(root);
  const backlogFile = join(root, cfg.recordsDir || 'records', 'backlog.md');
  const backlog = existsSync(backlogFile) ? readFileSync(backlogFile, 'utf8').split('\n').filter(l => l.startsWith('- ')).length : 0;
  const staleBefore = nowZ.epochMs - limits.staleDays * DAY;
  const stale = open.filter(w => { const d = newestWordDate(w); return d && Date.parse(`${d}T23:59:59Z`) < staleBefore; })
    .map(w => ({w, date: newestWordDate(w), him: waitsOnHim(w)}))
    .sort((a, b) => Number(b.him) - Number(a.him) || a.date.localeCompare(b.date) || a.w.id.localeCompare(b.w.id));
  const counts = {
    open: open.length,
    noHolder: open.filter(w => !String(w.holder || '').trim()).length,
    loose: loose !== undefined ? loose : (cache?.unfolded || []).filter(x => !(x.holders || []).length).length,
    backlog,
    pastDue: open.filter(w => { const due = stampMs(w.due, cfg, nowZ); return due && due < nowZ.epochMs; }).length,
  };
  const gone = vanished !== undefined ? vanished : vanishedWork(root, cfg, {nowMs: nowZ.epochMs});
  const over = ['noHolder', 'loose', 'backlog', 'pastDue'].filter(k => counts[k] > limits[k]);
  return {counts, over, stale, limits, nowZ, gone};
}

const LABEL = {noHolder: n => `${n} open with no holder`, loose: n => `${n} branches no record holds`,
  backlog: n => `${n} in the backlog`, pastDue: n => `${n} past due`};

export function healthLines(root, cfg, opts = {}) {
  const {counts, over, stale, limits, nowZ, gone} = recordHealth(root, cfg, opts);
  const out = [];
  if (gone.length) {
    out.push(`WORK THAT VANISHED (${gone.length}): deleted from the records in the last two days with no landing, fate or other item naming it.`,
      '  Put each back (git checkout <commit>^ -- records/work/<id>.md), then close it with `recollector item done` or `item decline`, which leave a line.',
      ...gone.slice(0, 8).map(g => `- ${g.id} (deleted in ${g.sha}): ${clip(g.title, 100)}`), ...(gone.length > 8 ? [`  + ${gone.length - 8} more`] : []));
  }
  if (over.length) {
    out.push(`RECORD OUT OF HAND: ${over.map(k => LABEL[k](counts[k].toLocaleString('en-US'))).join(', ')} (${counts.open} open).`,
      '  Fix: send an integrator now (Opus medium; Sonnet medium if it is not urgent) with the brief from `recollector integrator`,',
      '  and tell him in your next message that you did. Building waits on nothing; the integrator works beside it.');
  } else out.push(`RECORD HEALTHY: ${counts.open} open, ${counts.noHolder} with no holder, ${counts.loose} loose branches, ${counts.backlog} in the backlog.`);
  if (stale.length) {
    out.push(`HIS WORDS OLDER THAN ${limits.staleDays} DAYS (${stale.length}): newer words or the live product may have overtaken these. Before you act on one or pass`,
      '  it on, read his newer words on it. Where they or the live product contradict it, the newer one wins: rewrite it citing them.',
      '  Finding no newer words is not a contradiction: it stands. Never put an overtaken record to him as a question.');
    for (const {w, date, him} of stale.slice(0, 5)) {
      const age = formatAge(Math.max(0, nowZ.epochMs - Date.parse(`${date}T12:00:00Z`))).replace(/ \d+h$/, '');
      out.push(`- ${w.id}: his last word ${date} (${age} ago)${him ? ', and it waits on him' : ''} | next: ${clip(w.next || 'none', 90)}`);
    }
    if (stale.length > 5) out.push(`  + ${stale.length - 5} more: recollector integrator`);
  }
  return out;
}

export function integratorBrief(root, cfg, opts = {}) {
  const {counts, stale, limits} = recordHealth(root, cfg, opts);
  return [
    'You are the lead\'s integrator on Rapier. You keep the record true so no work is lost. You build no features.',
    '',
    `Now: ${counts.open} open items, ${counts.noHolder} with no holder, ${counts.loose} branches no record holds, ${counts.backlog} in the backlog, ${counts.pastDue} past due, ${stale.length} citing only his words from more than ${limits.staleDays} days ago.`,
    '',
    'Your work, in this order:',
    '1. Land procedure and Recollector fixes the lead approved within the hour; a procedure fix never waits.',
    '2. Give every open item a holder, and every branch a record or a line in handover/dispositions.tsv.',
    '3. Sort the backlog to zero: each line ends done (with proof it is in the app), dropped for a reason, or open under a job with an owner.',
    '4. Check each item that cites only old words against his newer words (records/words) and the live product. Where they',
    '   contradict it, the newer one wins: rewrite it yourself, citing the words that overtook it. Never put an overtaken record',
    '   to him as a question. Only two recent statements of his that disagree, with nothing newer to settle them, go to the lead.',
    '5. Not finding his words is never a reason to archive, close or rewrite anything: it stands until something newer contradicts it.',
    '   Archive a decision one at a time with `recollector burn --archive <id> --because "<the contradiction>"`.',
    '6. Never delete a record file by hand. Close an item only with `recollector item done` (what it was for is done in the app and',
    '   cannot be taken back; a merge alone is not done) or `item decline` (dropped by his word, named), so its fate stays on the record.',
    '7. A rule of his about how a job is done is a step of that job\'s one procedure, ending with its cites (`recollector decide',
    '   --into <procedure>`). Folding decisions or rewriting a procedure keeps every rule: a step his words back stays until his',
    '   newer words replace it. `recollector procedures --lost` names each that fell out: put it back, or name the words that replaced it.',
    '',
    'Run `recollector today` at the start of each turn. Report to the lead by team mail when its top line reads RECORD HEALTHY.',
    ...(stale.length ? ['', 'Oldest first, the ones that wait on him leading:', ...stale.slice(0, 40).map(({w, date, him}) => `- ${w.id} (his last word ${date}${him ? ', waits on him' : ''})`)] : []),
  ];
}

export function cmdIntegrator(root, cfg) {
  let loose;
  try { const mailed = incoming(root, cfg); const named = new Set(mailed.map(n => n.branch)); loose = mailed.length + unrecorded(root, cfg).filter(b => !named.has(b.branch)).length; } catch { loose = undefined; }
  for (const l of integratorBrief(root, cfg, {loose})) console.log(l);
}
