import {spawnSync} from 'node:child_process';
import {appendFileSync, existsSync, readFileSync, readdirSync} from 'node:fs';
import {join} from 'node:path';
import {clip, nowInZone, shortStamp} from './core.mjs';

const DAY = 24 * 3600e3;
const git = (root, args) => { const r = spawnSync('git', ['-C', root, ...args], {encoding: 'utf8', maxBuffer: 1 << 28, timeout: 4000}); return r.status === 0 ? r.stdout : ''; };
const BRANCH = /(?<![\w./-])([a-z0-9][a-z0-9_.-]*\/[A-Za-z0-9._-]+(?:\/[A-Za-z0-9._-]+)*)(?![\w/-])/g;
const STAMP = /^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})(\d{2})?Z|-(\d{2})(\d{2}))-(.+?)(?:\.md)?$/i;

function recordText(root, cfg) {
  const dir = join(root, cfg.recordsDir || 'records'), parts = [];
  const read = f => { try { parts.push(readFileSync(f, 'utf8')); } catch { parts.push(git(root, ['show', `HEAD:${f.slice(root.length + 1)}`])); } };
  for (const sub of ['work', 'archive/work']) { const d = join(dir, sub); if (existsSync(d)) for (const f of readdirSync(d)) if (f.endsWith('.md')) read(join(d, f)); }
  for (const f of [join(dir, 'lanes', 'landed.tsv'), join(dir, 'shipped.tsv')]) read(f);
  const disp = join(root, 'handover', 'dispositions.tsv'), before = parts.length; read(disp);
  const rows = parts.splice(before).join('\n').split('\n'), last = new Map();
  for (const r of rows) { const c = r.split('\t'); if (c.length >= 3) last.set(c[0], c[2]); }
  parts.push(rows.filter(r => last.get(r.split('\t')[0]) !== 'held').join('\n'));
  return parts.join('\n');
}

export const landedSince = (cfg, nowMs) => Math.floor((nowMs - Number(cfg.raw?.incoming?.branchDays ?? 30) * DAY) / 3600e3) * 3600e3;
const homeList = cfg => [...new Set([...(cfg.raw?.homeBranches || []), ...(cfg.mainBranches || [])])];

export function names(text) {
  const set = new Set();
  for (const m of String(text).matchAll(BRANCH)) { const b = m[1].replace(/[.,;:]+$/, ''); set.add(b); set.add(b.replace(/^(?:refs\/remotes\/origin|refs\/heads|origin)\//, '')); }
  for (const m of String(text).matchAll(/^([A-Za-z0-9][A-Za-z0-9._\/-]*)\t/gm)) set.add(m[1].replace(/^origin\//, ''));
  return set;
}

const memo = new Map();
export function homesHolding(root, cfg, branches, sinceMs) {
  const homeRefs = homeList(cfg).map(h => `refs/remotes/origin/${h}`).filter(hr => git(root, ['rev-parse', '-q', '--verify', hr]).trim());
  const key = `${root}\0${homeRefs.join(' ')}\0${sinceMs}`;
  if (!memo.has(key)) {
    const merged = new Set(homeRefs.length ? git(root, ['for-each-ref', ...homeRefs.map(hr => `--merged=${hr}`), '--format=%(refname:strip=3)', 'refs/remotes/origin/']).split('\n').filter(Boolean) : []);
    const homeLog = homeRefs.length ? git(root, ['log', `--since=${new Date(sinceMs).toISOString()}`, '--format=%s', ...homeRefs]) : '';
    memo.set(key, {merged, subjects: new Set(homeLog.split('\n')), named: names(homeLog)});
  }
  const {merged, subjects, named} = memo.get(key), home = new Set();
  for (const {branch, subject} of branches) if (merged.has(branch) || (subject && subjects.has(subject)) || named.has(branch)) home.add(branch);
  return home;
}

export function incoming(root, cfg, {nowMs = Date.now()} = {}) {
  const mail = cfg.mail || cfg.raw?.mail || {}, folder = String(mail.folder || 'mail').replace(/^\/+|\/+$/g, '');
  const boxes = [...new Set([mail.inbox || 'lead', ...Object.values(cfg.raw?.lanes || {}).map(l => l?.inbox)].filter(Boolean))];
  const offsetMs = nowInZone(cfg, new Date(nowMs)).offsetMs || 0;
  const days = Number(mail.openDays ?? cfg.raw?.reconcile?.days ?? 10), since = nowMs - days * DAY;
  const ref = [`refs/remotes/${mail.remote || 'origin'}/${mail.branch || 'team/mail'}`, `refs/heads/${mail.branch || 'team/mail'}`].find(r => git(root, ['rev-parse', '-q', '--verify', r]).trim());
  if (!ref) return [];
  const files = git(root, ['ls-tree', '-r', ref, '--', ...boxes.map(b => `${folder}/${b}/`)]).split('\n')
    .map(l => { const [meta, p = ''] = l.split('\t'); return {p, oid: meta.split(' ')[2], m: STAMP.exec(p.split('/').pop() || '')}; })
    .filter(({p, m}) => m && !p.includes('/done/'))
    .map(({p, oid, m}) => ({p, oid, epochMs: m[4] ? Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +(m[6] || 0)) : Date.UTC(+m[1], +m[2] - 1, +m[3], +m[7], +m[8]) - offsetMs, from: m[9].split('-')[0]}))
    .filter(f => f.epochMs >= since && f.epochMs <= nowMs + DAY && f.from !== 'lead');
  if (!files.length) return [];
  const r = spawnSync('git', ['-C', root, 'cat-file', '--batch'], {input: files.map(f => f.oid).join('\n') + '\n', maxBuffer: 1 << 28, timeout: 4000});
  const out = r.status === 0 ? r.stdout : Buffer.alloc(0), bodies = [];
  for (let i = 0, at = 0; i < files.length && at < out.length; i++) {
    const nl = out.indexOf(10, at), head = out.subarray(at, nl).toString().split(' ');
    if (head[1] !== 'blob') { bodies.push(''); at = nl + 1; continue; }
    const size = Number(head[2]); bodies.push(out.subarray(nl + 1, nl + 1 + size).toString('utf8')); at = nl + 1 + size + 1;
  }
  const skip = [...(cfg.raw?.reconcile?.ignore || []), ...homeList(cfg)];
  const ignore = cfg.raw?.incoming?.ignorePrefixes || ['ci/', 'briefs/'];
  const named = files.flatMap((f, i) => [...new Set([...(bodies[i] || '').matchAll(BRANCH)].map(m => m[1].replace(/[.,;:]+$/, '')))]
    .filter(b => !skip.includes(b) && !ignore.some(p => b.startsWith(p))).map(branch => ({branch, mail: f.p, epochMs: f.epochMs, from: f.from})));
  const tips = new Map(git(root, ['for-each-ref', '--format=%(refname:strip=3)%09%(contents:subject)', ...[...new Set(named.map(n => `refs/remotes/origin/${n.branch}`))]]).split('\n').filter(Boolean).map(l => l.split('\t')));
  const exists = new Set(tips.keys());
  const live = named.filter(n => exists.has(n.branch));
  if (!live.length) return [];
  const home = homesHolding(root, cfg, [...tips].map(([branch, subject]) => ({branch, subject})), landedSince(cfg, nowMs));
  const text = recordText(root, cfg), inRecord = names(text), held = b => home.has(b) || inRecord.has(b), seen = new Set();
  return live.filter(n => !held(n.branch) && !text.includes(n.mail) && !text.includes(n.mail.split('/').pop().replace(/\.md$/, '')))
    .sort((a, b) => a.epochMs - b.epochMs).filter(n => !seen.has(n.branch) && seen.add(n.branch));
}

const NOT_WORK_PREFIXES = ['ci/', 'build/', 'deploy/', 'briefs/', 'evidence/', 'proof/', 'claims/', 'job/', 'team/'];
const NOT_WORK = /^(?:Merge |Receipts?\b)|\breceipts\b|\(run \d+\)/i;

export function unrecorded(root, cfg, {nowMs = Date.now()} = {}) {
  const opts = cfg.raw?.incoming || {}, days = Number(opts.branchDays ?? 30), since = nowMs - days * DAY;
  const skip = new Set([...(cfg.raw?.reconcile?.ignore || []), ...homeList(cfg), 'HEAD']), not = opts.notWorkPrefixes || NOT_WORK_PREFIXES;
  const recent = git(root, ['for-each-ref', '--sort=-committerdate', '--format=%(refname:strip=3)%09%(committerdate:unix)%09%(contents:subject)', 'refs/remotes/origin/'])
    .split('\n').filter(Boolean).map(l => { const [branch, t, subject = ''] = l.split('\t'); return {branch, epochMs: Number(t) * 1000, subject}; })
    .filter(b => b.epochMs >= since && b.epochMs <= nowMs + DAY && !skip.has(b.branch) && !not.some(p => b.branch.startsWith(p)) && !NOT_WORK.test(b.branch) && !NOT_WORK.test(b.subject));
  if (!recent.length) return [];
  const home = homesHolding(root, cfg, recent, landedSince(cfg, nowMs)), named = names(recordText(root, cfg));
  return recent.filter(b => !home.has(b.branch) && !named.has(b.branch)).sort((a, b) => a.epochMs - b.epochMs);
}

function backlogLines(root, cfg) {
  const f = join(root, cfg.recordsDir || 'records', 'backlog.md');
  let text = '';
  try { text = readFileSync(f, 'utf8'); } catch { text = git(root, ['show', `HEAD:${f.slice(root.length + 1)}`]); }
  const items = text.split('\n').filter(l => /^- [^:]+:/.test(l)), kept = items.filter(l => /kept for later|his word/i.test(l)).length;
  if (!items.length) return [];
  return [`OFF THE BOARD: ${items.length} items in ${cfg.recordsDir || 'records'}/backlog.md, moved there unfinished by tidy (${kept} kept for later on his word). Bring one back under its job (recollector item open "<title>" --job <job-id>), or record its fate.`];
}

const at = (cfg, ms) => shortStamp(nowInZone(cfg, new Date(ms)).stamp);
const pick = (list, limit) => { const oldN = list.length > limit ? Math.floor(limit / 2) : 0; return {oldN, shown: [...list.slice(-(limit - oldN)).reverse(), ...list.slice(0, oldN)]}; };
const byPrefix = list => Object.entries(list.reduce((c, b) => ({...c, [b.branch.split('/')[0]]: (c[b.branch.split('/')[0]] || 0) + 1}), {})).sort((a, b) => b[1] - a[1]).slice(0, 6).map(([p, n]) => `${p} ${n}`).join(', ');

export function incomingLines(root, cfg, {nowMs = Date.now(), limit = 5, counts = null} = {}) {
  const out = [];
  let open = [], loose = [];
  try { open = incoming(root, cfg, {nowMs}); } catch { open = []; }
  if (open.length) {
    const {oldN, shown} = pick(open, limit);
    out.push(`INCOMING WORK NOT ON THE BOARD (${open.length}: sent to the lead, no home holds it, no item or disposition names it; newest first${oldN ? ', then the longest waiting' : ''}):`,
      ...shown.map(n => `- ${n.branch}: from ${n.from}, ${at(cfg, n.epochMs)} (${n.mail})`), ...(open.length > shown.length ? [`- and ${open.length - shown.length} more (recollector incoming)`] : []),
      'Each stays here until it lands, a work item under its job names it (recollector item open "<title>" --job <job-id> --note "from <mail>"), or handover/dispositions.tsv records its fate.');
  }
  try { const mailed = new Set(open.map(n => n.branch)); loose = unrecorded(root, cfg, {nowMs}).filter(b => !mailed.has(b.branch)); } catch { loose = []; }
  if (loose.length) {
    const {oldN, shown} = pick(loose, limit), days = Number(cfg.raw?.incoming?.branchDays ?? 30);
    out.push(`STARTED WORK NO RECORD HOLDS (${loose.length} branch${loose.length === 1 ? '' : 'es'} with commits in ${days} days, any prefix: ${byPrefix(loose)}; no home holds them, no item, landing or disposition names them; newest first${oldN ? ', then the longest waiting' : ''}):`,
      ...shown.map(b => `- ${b.branch}: ${at(cfg, b.epochMs)} "${clip(b.subject, 90)}"`), ...(loose.length > shown.length ? [`- and ${loose.length - shown.length} more (recollector incoming)`] : []),
      'Each stays here until it lands, a work item names it, or handover/dispositions.tsv records its fate (fold, superseded, evidence, declined, held, out).');
  }
  if (counts) Object.assign(counts, {incoming: open.length, loose: loose.length});
  out.push(...backlogLines(root, cfg));
  return out;
}

export function contentHome(root, cfg, branch) {
  for (const h of homeList(cfg)) {
    const ref = `refs/remotes/origin/${h}`, tree = git(root, ['rev-parse', '-q', '--verify', `${ref}^{tree}`]).trim();
    if (!tree) continue;
    const r = spawnSync('git', ['-C', root, 'merge-tree', '--write-tree', '--no-messages', ref, `refs/remotes/origin/${branch}`], {encoding: 'utf8', timeout: 60000});
    if (r.status === 0 && r.stdout.split('\n')[0].trim() === tree) return h;
  }
  return '';
}

export function sortIncoming(root, cfg, {nowMs = Date.now(), log = console.log} = {}) {
  const file = join(root, 'handover', 'dispositions.tsv'), day = new Date(nowMs).toISOString().slice(0, 10);
  let folded = 0, left = 0;
  for (const b of unrecorded(root, cfg, {nowMs})) {
    const home = contentHome(root, cfg, b.branch);
    if (!home) { left++; continue; }
    const tip = git(root, ['rev-parse', '--short=12', `refs/remotes/origin/${b.branch}`]).trim();
    appendFileSync(file, `${b.branch}\t${tip}\tfolded\tits changes are already on ${home}: merging it there changes nothing (${day})\n`);
    folded++;
  }
  log(`incoming --sort: ${folded} branches folded by content (named in handover/dispositions.tsv), ${left} hold work no home has: put each under its job or drop it by name`);
  return {folded, left};
}

export function cmdIncoming(root, cfg, flags = {}) {
  if (flags.sort) return void sortIncoming(root, cfg);
  const lines = incomingLines(root, cfg, {limit: Infinity});
  for (const l of lines.length ? lines : ['incoming: every branch started or sent to the lead is home, on the board or has a recorded fate']) console.log(l);
}
