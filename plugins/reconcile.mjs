import {spawnSync} from 'node:child_process';
import {existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, statfsSync, writeFileSync} from 'node:fs';
import {dirname, join} from 'node:path';
import {tmpdir} from 'node:os';
import {
  CLOSED_STATUSES, appendRowAtomic, clip, findRecord, gitOut, gitTry, hasGitRemote, isMissionDecision,
  loadDecisions, loadWork, nowInZone, parseList, parseTimestamp, shortStamp, withRecordsLock,
  writeFileAtomic, writeItem,
  cachePath, dispositionsPath, readCache,
} from '../core.mjs';
import {projectOf} from '../projects.mjs';

const HOUR = 3600000, DAY = 24 * HOUR, SAVED_LIMIT_MS = 4 * 60000;
const git = (root, args, timeout = 120000) => gitOut(root, args, timeout);
const BRANCH = /(?<![\w./-])([a-z0-9][a-z0-9_.-]*\/[A-Za-z0-9._-]+(?:\/[A-Za-z0-9._-]+)*)(?![\w/-])/g;
const STAMP = /^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})(\d{2})?Z|-(\d{2})(\d{2}))-(.+?)(?:\.md)?$/i;
const STOP = new Set(('the and for with that this are was its into from they them their every each only never once when then than there what which while will would have has had not but all any one two our out who how can may also more most own same just now new old off per via over under after before still stays stay goes get gets make made makes '
  + 'lead lane item packet return run runs ran test tests file files commit branch').split(' '));
const NOT_WORK_PREFIXES = ['ci/', 'build/', 'deploy/', 'briefs/', 'evidence/', 'proof/', 'claims/', 'job/', 'team/'];
const NOT_WORK = /^(?:Merge |Receipts?\b)|\breceipts\b|\(run \d+\)/i;

const tokens = s => String(s || '').toLowerCase().replace(/[^a-z0-9.\- ]/g, ' ').split(/\s+/).map(w => w.replace(/^[.\-]+|[.\-]+$/g, '')).filter(w => w.length >= 3 && !STOP.has(w));
const homeList = cfg => [...new Set([...(cfg.raw?.homeBranches || []), ...(cfg.mainBranches || [])])];

function refScope(root) {
  const hasOriginRefs = Boolean(git(root, ['for-each-ref', '--count=1', '--format=%(refname)', 'refs/remotes/origin'], 5000).trim());
  return hasOriginRefs ? {prefix: 'refs/remotes/origin', strip: 3} : {prefix: 'refs/heads', strip: 2};
}

function homes(root, cfg) {
  const out = [];
  for (const name of homeList(cfg)) {
    const ref = [`refs/remotes/origin/${name}`, `refs/heads/${name}`].find(r => gitTry(root, ['rev-parse', '-q', '--verify', r], 5000).ok);
    if (ref) out.push({name, ref});
  }
  return out;
}

function homeIndex(root, hs) {
  const subjects = new Set(), text = [], spine = new Set(), merged = new Set();
  const scope = refScope(root);
  for (const h of hs) for (const sha of git(root, ['rev-list', '--first-parent', '--since=45.days', h.ref]).split('\n')) if (sha) spine.add(sha);
  for (const h of hs) for (const rec of git(root, ['log', '--since=45.days', '--format=%s%x1f%b%x1e', h.ref]).split('\x1e')) {
    const [s, b = ''] = rec.split('\x1f'); if (!s.trim()) continue;
    subjects.add(s.trim()); text.push(`${s}\n${b}`);
  }
  for (const h of hs) for (const n of git(root, ['for-each-ref', `--format=%(refname:strip=${scope.strip})`, `--merged=${h.ref}`, scope.prefix]).split('\n')) if (n) merged.add(n);
  return {subjects, text: text.join('\n'), spine, merged};
}

function branchState(root, hs, idx, ref, name, paths, refs) {
  const r = refs.get(name);
  if (!r) return null;
  const {tip, last} = r;
  if (idx.merged.has(name)) {
    const cut = idx.spine.has(tip) && !idx.text.includes(name);
    return {tip, own: [], left: [], named: idx.text.includes(name), copied: false, last, cut, home: !cut, beyond: 0};
  }
  const own = [], all = git(root, ['log', '--no-merges', '--name-only', '--max-count=300', '--format=%x1e%H%x1f%s%x1f%ct', ref, '--not', ...hs.map(h => h.ref)]).split('\x1e').filter(Boolean);
  for (const rec of all) {
    const [head, ...files] = rec.split('\n'), [sha, s, ct] = head.split('\x1f');
    const mine = files.filter(f => f && (!paths.length || paths.some(p => f.startsWith(p))));
    if (mine.length) own.push({sha, s, ct: Number(ct) * 1000, files: mine});
  }
  const lastOwn = all.length ? all[0].split('\x1f')[0] : '';
  const named = idx.text.includes(name) || [tip, lastOwn].some(sha => sha && idx.text.includes(sha.slice(0, 11)));
  const left = own.filter(c => !idx.subjects.has(c.s.trim())), cut = !named && !own.length;
  return {tip, own, left, named, copied: false, last, cut, home: !cut && (named || (own.length > 0 && !left.length)), beyond: all.length};
}

const homeTrees = new Map(), indexes = new Map();
function treeOf(root, ref, files) {
  const out = new Map();
  for (let i = 0; i < files.length; i += 200) {
    for (const l of git(root, ['ls-tree', '-r', ref, '--', ...files.slice(i, i + 200)]).split('\n')) {
      const m = /^\S+ \S+ (\S+)\t(.*)$/.exec(l); if (m) out.set(m[2], m[1]);
    }
  }
  return out;
}
function sameFiles(root, hs, s, ref) {
  const files = [...new Set(s.left.flatMap(c => c.files || []))];
  if (!files.length || files.length > 2000) return false;
  const mine = treeOf(root, ref, files);
  return hs.some(h => {
    const key = `${h.ref}\0${files.join('\0')}`;
    const theirs = homeTrees.get(key) || treeOf(root, h.ref, files);
    homeTrees.set(key, theirs);
    return files.every(f => mine.get(f) === theirs.get(f));
  });
}
function cherryHome(root, hs, ref) {
  return hs.some(h => { const lines = git(root, ['cherry', h.ref, ref]).split('\n').filter(Boolean); return lines.length > 0 && lines.every(l => l.startsWith('- ')); });
}
function newestHome(root, hs, ref) {
  let best = null;
  for (const h of hs) {
    const mb = git(root, ['merge-base', h.ref, ref]).trim();
    const t = mb ? Number(git(root, ['log', '-1', '--format=%ct', mb]).trim()) : 0;
    if (!best || t > best.t) best = {h, t};
  }
  return best?.h;
}
function diffAppliedToHome(root, h, ref, paths) {
  if (!h) return false;
  const mb = git(root, ['merge-base', h.ref, ref]).trim();
  if (!mb) return false;
  const diff = git(root, ['diff', '--binary', mb, ref, '--', ...(paths.length ? paths : ['.'])]);
  if (!diff || diff.length > 8e6) return false;
  if (!indexes.has(h.ref)) {
    const f = join(tmpdir(), `reconcile-${process.pid}-${indexes.size}.index`);
    git(root, ['read-tree', `--index-output=${f}`, h.ref]);
    indexes.set(h.ref, f);
  }
  const r = spawnSync('git', ['-C', root, 'apply', '--cached', '--reverse', '--check'], {input: diff, encoding: 'utf8', env: {...process.env, GIT_INDEX_FILE: indexes.get(h.ref)}, maxBuffer: 1 << 28});
  return r.status === 0;
}
function settle(root, hs, s, ref, paths) {
  if (!s || s.home || s.cut || s.checked) return s;
  s.checked = true;
  if (sameFiles(root, hs, s, ref) || cherryHome(root, hs, ref) || diffAppliedToHome(root, newestHome(root, hs, ref), ref, paths)) { s.copied = true; s.home = true; }
  return s;
}

export const shortName = name => name.split('/').pop().replace(/^neon-/, '').replace(/-return(?=-|$)/, '').replace(/(?:-\d{8})(?:-\d+)?$/, '').toLowerCase();
const namesIn = (text, branches) => { const t = text.toLowerCase(); return branches.filter(b => { const s = shortName(b); return t.includes(b.toLowerCase()) || (s.length >= 6 && s.includes('-') && new RegExp(`(^|[^a-z0-9-])${s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}($|[^a-z0-9-])`).test(t)); }); };
const itemText = w => `${w.title}\n${w.next}\n${w.body || ''}\n${Object.values(w.meta || {}).join('\n')}`;
const holdsText = w => `${w.title}\n${w.next}\n${w.meta?.branches || ''}`;
const openedMs = (w, cfg) => { const m = /^- (\d{4}-\d{2}-\d{2} \d{2}:\d{2}[^:]*): Opened/m.exec(w.body || ''); return m ? parseTimestamp(m[1], 0, cfg.timezone || '')?.epochMs || 0 : 0; };

function landing(root, hs, name, s) {
  const on = (sha, h) => gitTry(root, ['merge-base', '--is-ancestor', sha, h.ref], 10000).ok;
  const pick = (h, args) => { const [sha, subject] = git(root, ['log', '-1', '--format=%H%x1f%s', ...args]).trim().split('\x1f'); return sha ? {sha: sha.slice(0, 12), home: h.name, subject} : null; };
  for (const h of hs) if (on(s.tip, h)) return pick(h, [s.tip]);
  const subject = s.own[0]?.s, files = [...new Set(s.own.flatMap(c => c.files || []))];
  for (const h of hs) {
    const hit = pick(h, ['--since=45.days', '-F', `--grep=${name}`, h.ref]) || pick(h, ['--since=45.days', '-F', `--grep=${s.tip.slice(0, 11)}`, h.ref])
      || (subject && pick(h, ['--since=45.days', '-F', `--grep=${subject}`, h.ref])) || (files.length && files.length <= 200 && pick(h, [h.ref, '--', ...files]));
    if (hit) return hit;
  }
  return null;
}

const shellQuote = s => `'${String(s).replace(/'/g, `'\\''`)}'`;
function closeCommand(id, landings) {
  if (!landings.length || landings.some(l => !l)) return '';
  const outcome = [...new Set(landings.map(l => `Landed on ${l.home}: ${l.subject}`))].join(' and ');
  return `recollector item done ${id} --outcome ${shellQuote(clip(outcome, 300))} --proof ${[...new Set(landings.map(l => `commit:${l.sha}@${l.home}`))].join(',')}`;
}

function dispositions(root, cfg) {
  const p = cfg.raw?.reconcile?.dispositions ? join(root, cfg.raw.reconcile.dispositions) : null, set = new Set();
  if (p && existsSync(p)) for (const l of readFileSync(p, 'utf8').split('\n')) { const [b, , st] = l.split('\t'); if (b && /^(folded|superseded|declined|out|evidence)$/.test(st || '')) set.add(b.replace(/^origin\//, '')); }
  return set;
}

export function returnIdeas(text) {
  const out = [];
  let on = false;
  for (const line of text.split('\n')) {
    const h = /^#{1,4}\s+(.*)/.exec(line) || /^\s*\**(worth sharing:?)\**\s*$/i.exec(line);
    if (h) { on = /\bideas?\b(?!-)|next steps?|follow[- ]?ups?|remaining work|recommend|future work|worth sharing|deferred/i.test(h[1]) && !/not run|could not|not checked|unchecked/i.test(h[1]); continue; }
    const b = /^\s*(?:[-*]|\d+[.)])\s+(.*)/.exec(line);
    if (on && b && b[1].length > 30 && !/\b(?:not run|not proven|passed|PASS|FAIL)\b|^`?(?:node|npm|bash|cd|xcodebuild|\.\/gradlew)\s/.test(b[1])) out.push(b[1].replace(/\*\*/g, '').replace(/`/g, ''));
  }
  return out;
}

export function reconcile(root, cfg, opts = {}) {
  const now = opts.now || nowInZone(cfg), days = Number(cfg.raw?.reconcile?.days) || 14;
  const lah = Number(cfg.raw?.looseAfterHours ?? cfg.looseAfterHours), idleMs = (Number.isFinite(lah) ? lah : 12) * HOUR;
  const items = opts.items || loadWork(root, cfg).items, decisions = opts.decisions || loadDecisions(root, cfg).items;
  const open = items.filter(w => !CLOSED_STATUSES.has(w.status) && w.status !== 'parked' && w.status !== 'idea');
  const out = {done: [], unfolded: [], ideas: [], replaced: [], links: [], at: now.stamp, atMs: now.epochMs, homes: []};
  const stuckHours = Number(cfg.raw?.reconcile?.stuckHours) || 24;
  const unmoved = w => now.epochMs - (parseTimestamp(w.updated || '', 0, cfg.timezone || '')?.epochMs || 0) >= stuckHours * HOUR;
  const deadline = opts.limitMs ? Date.now() + opts.limitMs : Infinity, late = () => Date.now() > deadline && (out.partial = true);
  const hs = homes(root, cfg);
  out.homes = hs.map(h => h.name);
  const never = new Set([...(cfg.raw?.reconcile?.ignore || []), 'HEAD', ...hs.map(h => h.name)]);
  const scope = refScope(root), idx = hs.length ? homeIndex(root, hs) : null, states = new Map();
  const paths = cfg.raw?.reconcile?.paths || [], since = now.epochMs - days * DAY, recentBranches = [], refs = new Map();
  const only = cfg.raw?.reconcile?.prefixes || [], skip = cfg.raw?.reconcile?.ignorePrefixes || [];
  for (const line of git(root, ['for-each-ref', `--format=%(refname:strip=${scope.strip})\x1f%(committerdate:unix)\x1f%(objectname)`, scope.prefix]).split('\n')) {
    const [name, ct, tip] = line.split('\x1f');
    if (!name) continue;
    refs.set(name, {tip, last: Number(ct) * 1000});
    if (!never.has(name) && Number(ct) * 1000 >= since && (!only.length || only.some(p => name.startsWith(p))) && !skip.some(p => name.startsWith(p))) recentBranches.push(name);
  }
  const state = (name, deep = false) => {
    const ref = `${scope.prefix}/${name}`;
    if (!states.has(name)) states.set(name, idx ? branchState(root, hs, idx, ref, name, paths, refs) : null);
    return deep ? settle(root, hs, states.get(name), ref, paths) : states.get(name);
  };
  try {
    for (const w of open) {
      if (late()) break;
      const text = holdsText(w);
      const mentioned = [...text.matchAll(BRANCH)].map(m => m[1].replace(/[.,;:]+$/, '')).filter(b => refs.has(b));
      const candidates = [...new Set([...parseList(w.meta?.branches), ...mentioned, ...namesIn(text, recentBranches)])].filter(n => !never.has(n) && !skip.some(p => n.startsWith(p)));
      const live = candidates.map(n => ({n, s: state(n, true)})).filter(x => x.s && !x.s.cut && (x.s.own.length || x.s.named || x.s.last > openedMs(w, cfg)));
      if (live.length && live.every(x => x.s.home)) {
        out.done.push({
          id: w.id, title: w.title, next: w.next || '',
          branches: live.map(x => `${x.n}${x.s.named ? ' (named in a home commit)' : x.s.copied ? ' (its changes are in a home)' : x.s.own.length ? ' (its commits are home by subject)' : ' (tip is home)'}`),
          close: closeCommand(w.id, live.map(x => landing(root, hs, x.n, x.s))),
        });
      }
    }
    if (idx) {
      const done = dispositions(root, cfg), lastMs = new Map();
      recentBranches.sort((a, b) => refs.get(b).last - refs.get(a).last);
      for (const name of recentBranches) {
        if (done.has(name)) continue;
        if (late()) break;
        let s = state(name);
        if (!s || s.home || s.cut || now.epochMs - s.last < idleMs) continue;
        s = state(name, true);
        if (s.home) continue;
        const by = open.filter(w => namesIn(holdsText(w), [name]).length), holders = by.map(w => w.id), stuck = by.filter(unmoved).map(w => w.id);
        lastMs.set(name, s.last);
        out.unfolded.push({branch: name, commits: s.left.length, last: new Date(s.last).toISOString().slice(0, 16).replace('T', ' ') + 'Z', subject: s.left[0]?.s || '', holders, stuck});
      }
      const moving = x => x.holders.length > x.stuck.length;
      out.unfolded.sort((a, b) => Number(moving(a)) - Number(moving(b)) || (lastMs.get(b.branch) || 0) - (lastMs.get(a.branch) || 0) || a.branch.localeCompare(b.branch));
    }
    const inputs = join(root, cfg.recordsDir, 'returns');
    if (existsSync(inputs)) {
      const closedRows = ['archive/closed.tsv', 'lanes/landed.tsv'].map(f => join(root, cfg.recordsDir, f)).filter(existsSync).map(f => readFileSync(f, 'utf8')).join('\n');
      const recordTexts = [...items.map(itemText), ...decisions.map(d => `${d.title}\n${d.body || ''}`)].map(t => new Set(tokens(t)));
      const allText = [...items.map(itemText), ...decisions.map(d => d.body || ''), closedRows].join('\n');
      for (const f of readdirSync(inputs).filter(f => f.endsWith('.md'))) {
        const p = join(inputs, f), day = /^(\d{4})(\d{2})(\d{2})-/.exec(f), filed = day ? Date.parse(`${day[1]}-${day[2]}-${day[3]}T00:00:00Z`) : statSync(p).mtimeMs;
        const ret = f.replace(/\.md$/, '');
        if (now.epochMs - filed > days * DAY || allText.includes(ret)) continue;
        const left = returnIdeas(readFileSync(p, 'utf8')).filter(idea => { const t = [...new Set(tokens(idea))]; return t.length >= 4 && Math.max(0, ...recordTexts.map(set => t.filter(x => set.has(x)).length / t.length)) < 0.6; });
        if (left.length) out.ideas.push({ret, count: left.length, idea: clip(left[0], 160)});
      }
    }
    const live = decisions.filter(d => d.status === 'live' && d.id !== 'charter' && !isMissionDecision(d)), df = new Map();
    for (const d of live) for (const x of new Set(tokens(d.title))) df.set(x, (df.get(x) || 0) + 1);
    const vec = d => { const v = new Map(); for (const x of tokens(d.title)) v.set(x, (v.get(x) || 0) + Math.log(live.length / (df.get(x) || 1))); const n = Math.hypot(...v.values()) || 1; for (const [k, x] of v) v.set(k, x / n); return v; };
    const vs = new Map(live.map(d => [d.id, vec(d)])), cos = (a, b) => { let s = 0; for (const [k, x] of vs.get(a.id)) s += x * (vs.get(b.id).get(k) || 0); return s; };
    const at = d => parseTimestamp(d.updated || '', 0, cfg.timezone || '')?.epochMs || 0;
    const recent = live.filter(d => now.epochMs - (at(d) || 0) < (Number(cfg.raw?.reconcile?.decisionDays) || 3) * DAY);
    const topicUse = new Map();
    for (const d of live) for (const t of d.topics) topicUse.set(t, (topicUse.get(t) || 0) + 1);
    const topicBonus = (a, b) => Math.max(0, ...a.topics.filter(t => b.topics.includes(t)).map(t => (topicUse.get(t) <= 5 ? 0.45 : 0.1)));
    const linked = (a, b) => a.supersedes.includes(b.id) || b.supersedes.includes(a.id) || a.beside.includes(b.id) || b.beside.includes(a.id) || a.beside.includes('true');
    const seen = new Set();
    for (const d of recent) {
      let best = null;
      for (const o of live) { if (o === d || at(o) > at(d)) continue; const s = cos(d, o) + topicBonus(d, o); if (!best || s > best.s) best = {o, s}; }
      const key = best ? [d.id, best.o.id].sort().join('\0') : '';
      if (best && best.s >= 0.45 && !linked(d, best.o) && !seen.has(key) && seen.add(key)) out.replaced.push({newer: d.id, older: best.o.id, olderTitle: clip(best.o.title, 120), score: Number(best.s.toFixed(2))});
    }
    out.replaced.sort((a, b) => b.score - a.score);
    const archived = join(root, cfg.recordsDir, 'archive', 'decisions');
    const ids = new Set([...decisions.map(d => d.id), ...(existsSync(archived) ? readdirSync(archived).map(f => f.replace(/\.md$/, '')) : [])]);
    for (const d of decisions) for (const o of [...d.supersedes, ...d.beside.filter(b => b !== 'true')]) if (!ids.has(o)) out.links.push({id: d.id, missing: o});
    return out;
  } finally {
    for (const f of indexes.values()) try { rmSync(f, {force: true}); } catch {}
    indexes.clear();
    homeTrees.clear();
  }
}

export const reconcileCount = r => (r ? r.done.length + r.unfolded.length + r.ideas.length + r.replaced.length + r.links.length : 0);
const unfoldedMoving = x => (x.holders?.length || 0) > (x.stuck?.length || 0);
const sortUnfolded = list => [...(list || [])].sort((a, b) => Number(unfoldedMoving(a)) - Number(unfoldedMoving(b)) || (b.last || '').localeCompare(a.last || '') || String(a.branch || '').localeCompare(String(b.branch || '')));

export const ownsAll = x => x.branches.map(b => String(b).split(' ')[0].replace(/^[^/]+\//, '').replace(/(-return)?(-\d{8})?(-\d+)?$/, '').replace(/-return$/, '')).every(n => n.length >= 4 && new RegExp(`(^|-)${n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(-|$)`).test(x.id));
export const sharedBranches = done => { const n = new Map(); for (const x of done || []) for (const b of x.branches) { const k = String(b).split(' ')[0]; n.set(k, (n.get(k) || 0) + 1); } return new Set([...n].filter(([, c]) => c > 1).map(([k]) => k)); };

export function reconcileLines(r, {full = false, cap = full ? Infinity : 6} = {}) {
  const lines = [], more = n => (n > cap ? [`  + ${n - cap} more: recollector reconcile --full`] : []), n = reconcileCount(r);
  lines.push(`RECONCILE (${n}, ${r.at}, ${r.homes.length ? `homes: ${r.homes.join(', ')}` : 'no main branch to compare with yet'}${r.partial ? ', newest branches only: the time ran out' : ''}):`);
  const shared = sharedBranches(r.done), isBatch = x => x.branches.some(b => shared.has(String(b).split(' ')[0]));
  const closes = r.done.filter(x => !isBatch(x)), batch = r.done.filter(isBatch);
  const doneLine = x => [`- ${x.id}: ${x.branches.join(', ')}`, `  still to do: ${clip(x.next || 'its next is empty: write what is left, or what a person now sees in the app', 200)}`];
  if (closes.length) { lines.push(`LANDED (${closes.length}): every branch each names is home, so the next saved run closes it`); for (const x of closes.slice(0, cap)) lines.push(...doneLine(x)); lines.push(...more(closes.length)); }
  if (batch.length) { lines.push(`A SHARED BRANCH IS HOME (${batch.length}): several items name it (a return covering many lines, most of them plans), so landing it closes none. Close each whose still to do is done (item done --proof), leave the rest`); for (const x of batch.slice(0, cap)) lines.push(...doneLine(x)); lines.push(...more(batch.length)); }
  if (r.unfolded.length) { lines.push(`UNFOLDED (${r.unfolded.length}): finished work no home holds; fold it, or record why not`); for (const x of sortUnfolded(r.unfolded).slice(0, cap)) lines.push(`- ${x.branch}: ${x.commits} commit${x.commits === 1 ? '' : 's'}, last ${x.last}, "${clip(x.subject, 90)}"; ${x.holders.length ? `held by ${x.holders.map(h => (x.stuck || []).includes(h) ? `${h} (unmoved a day or more)` : h).join(', ')}` : 'held by nobody'}`); lines.push(...more(r.unfolded.length)); }
  if (r.ideas.length) { lines.push(`IDEAS NOBODY HOLDS (${r.ideas.length} returns): write each idea's action (taken, merged or declined) on an item that names the return`); for (const x of r.ideas.slice(0, cap)) lines.push(`- ${x.ret} (${x.count}): ${x.idea}`); lines.push(...more(r.ideas.length)); }
  if (r.replaced.length) { lines.push(`MAY BE REPLACED (${r.replaced.length}): recollector decide --name <newer> --supersedes <older> or --beside <older>`); for (const x of r.replaced.slice(0, cap)) lines.push(`- ${x.newer} vs older ${x.older} (${x.score}): "${x.olderTitle}"`); lines.push(...more(r.replaced.length)); }
  if (r.links.length) { lines.push(`LINKS TO NO DECISION (${r.links.length}):`); for (const x of r.links.slice(0, cap)) lines.push(`- ${x.id} names ${x.missing}`); lines.push(...more(r.links.length)); }
  if (!n) lines.push('- nothing slipped');
  return lines;
}

function save(root, r) {
  const p = cachePath(root);
  if (!p) return;
  writeFileAtomic(p, JSON.stringify(r));
}

const NAMED_FETCH_LIMIT = 40, FETCH_FREE_GB = 10;
export function fetchNamed(root, cfg, items, {freeGb = null} = {}) {
  const common = git(root, ['rev-parse', '--path-format=absolute', '--git-common-dir'], 5000).trim() || join(root, '.git');
  let free = freeGb ?? 0;
  if (freeGb === null) try { const f = statfsSync(common); free = f.bavail * f.bsize / 2 ** 30; } catch { return []; }
  if (free < FETCH_FREE_GB) return [];
  const tips = new Map();
  for (const l of git(root, ['ls-remote', '--heads', 'origin'], 60000).split('\n')) { const m = /^(\S+)\trefs\/heads\/(.+)$/.exec(l); if (m) tips.set(m[2], m[1]); }
  const skip = cfg.raw?.reconcile?.ignorePrefixes || [], at = w => parseTimestamp(w.updated || '', 0, cfg.timezone || '')?.epochMs || 0;
  const open = items.filter(w => !CLOSED_STATUSES.has(w.status) && w.status !== 'parked' && w.status !== 'idea').sort((a, b) => at(b) - at(a));
  const named = open.flatMap(w => [...parseList(w.meta?.branches), ...[...holdsText(w).matchAll(BRANCH)].map(m => m[1].replace(/[.,;:]+$/, ''))])
    .map(n => n.replace(/^origin\//, '')).filter(n => !skip.some(p => n.startsWith(p)));
  const names = [...new Set([...homeList(cfg), ...named])].filter(n => tips.has(n)).slice(0, NAMED_FETCH_LIMIT);
  const moved = names.filter(n => git(root, ['rev-parse', '-q', '--verify', `refs/remotes/origin/${n}`], 5000).trim() !== tips.get(n));
  if (moved.length) gitTry(root, ['fetch', '-q', '--no-tags', 'origin', ...moved.map(n => `+refs/heads/${n}:refs/remotes/origin/${n}`)], 120000, {killSignal: 'SIGKILL'});
  return moved;
}

export function settleItems(root, cfg, r, {items = null} = {}) {
  return withRecordsLock(root, () => {
    const work = items || loadWork(root, cfg).items, byId = new Map(work.map(w => [w.id, w])), out = {done: []}, shared = sharedBranches(r.done);
    for (const x of r.done || []) {
      if (x.branches.some(b => shared.has(String(b).split(' ')[0]))) continue;
      const w = byId.get(x.id), landings = [...String(x.close || '').matchAll(/commit:([0-9a-f]{7,40})@(\S+)/g)].map(m => ({sha: m[1], home: m[2]}));
      if (!w || CLOSED_STATUSES.has(w.status) || !landings.length || !ownsAll(x)) continue;
      writeItem(root, cfg, 'done', {id: w.id, outcome: `Landed on ${[...new Set(landings.map(l => l.home))].join(', ')}: ${x.branches.join(', ')} (closed by reconcile when its work reached home)`, proof: landings.map(l => `commit:${l.sha}@${l.home}`).join(',')});
      out.done.push(w.id);
    }
    return out;
  });
}

function takeLock(root) {
  const p = cachePath(root);
  if (!p) return () => {};
  const lock = `${p}.running`, mine = String(process.pid);
  mkdirSync(dirname(p), {recursive: true});
  for (let again = 0; again < 2; again++) {
    try { writeFileSync(lock, mine, {flag: 'wx'}); return () => { try { if (readFileSync(lock, 'utf8') === mine) rmSync(lock, {force: true}); } catch {} }; }
    catch (error) { if (error.code !== 'EEXIST') throw error; }
    let holder = 0;
    try { holder = Number(readFileSync(lock, 'utf8')); } catch { continue; }
    let alive = false;
    try { if (holder > 0) { process.kill(holder, 0); alive = true; } } catch (error) { alive = error.code === 'EPERM'; }
    if (alive) return null;
    rmSync(lock, {force: true});
  }
  return null;
}

export function cmdReconcile(root, cfg, flags) {
  if (!flags.write) return runReconcile(root, cfg, flags);
  const free = takeLock(root);
  if (!free) { if (!flags.quiet) console.log('another saved reconcile is still running here; this one did nothing'); return; }
  try { return runReconcile(root, cfg, flags); } finally { free(); }
}

function runReconcile(root, cfg, flags) {
  if (flags.fetch && hasGitRemote(root, 'origin')) fetchNamed(root, cfg, loadWork(root, cfg).items);
  const r = reconcile(root, cfg, flags.write ? {limitMs: SAVED_LIMIT_MS} : {});
  if (flags.write || flags.settle) { const s = settleItems(root, cfg, r); if (!flags.quiet) console.log(`closed as landed: ${s.done.length}`); }
  if (flags.write) save(root, r);
  if (flags.quiet) return;
  if (flags.json) { console.log(JSON.stringify(r, null, 2)); return; }
  for (const l of reconcileLines(r, {full: Boolean(flags.full)})) console.log(l);
}

export function freshReconcile(root, cfg, {background = false} = {}) {
  const r = readCache(root);
  if (r || background) return r;
  const fresh = reconcile(root, cfg, {limitMs: SAVED_LIMIT_MS});
  save(root, fresh);
  return fresh;
}


function recordText(root, cfg) {
  const dir = join(root, cfg.recordsDir || 'records'), parts = [];
  const read = f => { try { parts.push(readFileSync(f, 'utf8')); } catch { parts.push(git(root, ['show', `HEAD:${f.slice(root.length + 1)}`], 4000)); } };
  for (const sub of ['work', 'archive/work']) { const d = join(dir, sub); if (existsSync(d)) for (const f of readdirSync(d)) if (f.endsWith('.md')) read(join(d, f)); }
  for (const f of [join(dir, 'lanes', 'landed.tsv'), join(dir, 'shipped.tsv')]) read(f);
  const disp = join(root, dispositionsPath(cfg)), before = parts.length;
  read(disp);
  const rows = parts.splice(before).join('\n').split('\n'), last = new Map();
  for (const r of rows) { const c = r.split('\t'); if (c.length >= 3) last.set(c[0], c); }
  parts.push(rows.filter(r => { const [, , st, why] = last.get(r.split('\t')[0]) || []; return !(st === 'fold' || (st === 'held' && !why?.trim())); }).join('\n'));
  return parts.join('\n');
}

export const landedSince = (cfg, nowMs) => Math.floor((nowMs - Number(cfg.raw?.incoming?.branchDays ?? 30) * DAY) / HOUR) * HOUR;

export function names(text) {
  const set = new Set();
  for (const m of String(text).matchAll(BRANCH)) { const b = m[1].replace(/[.,;:]+$/, ''); set.add(b); set.add(b.replace(/^(?:refs\/remotes\/origin|refs\/heads|origin)\//, '')); }
  for (const m of String(text).matchAll(/^([A-Za-z0-9][A-Za-z0-9._/-]*)\t/gm)) set.add(m[1].replace(/^origin\//, ''));
  return set;
}

const memo = new Map();
export function homesHolding(root, cfg, branches, sinceMs) {
  const scope = refScope(root);
  const homeRefs = homes(root, cfg).map(h => h.ref);
  const key = `${root}\0${scope.prefix}\0${homeRefs.join(' ')}\0${sinceMs}`;
  if (!memo.has(key)) {
    const merged = new Set(homeRefs.length ? git(root, ['for-each-ref', ...homeRefs.map(hr => `--merged=${hr}`), `--format=%(refname:strip=${scope.strip})`, `${scope.prefix}/`], 4000).split('\n').filter(Boolean) : []);
    const homeLog = homeRefs.length ? git(root, ['log', `--since=${new Date(sinceMs).toISOString()}`, '--format=%s', ...homeRefs], 4000) : '';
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
  const branchName = mail.branch || 'team/mail';
  const ref = [`refs/remotes/${mail.remote || 'origin'}/${branchName}`, `refs/heads/${branchName}`].find(r => gitTry(root, ['rev-parse', '-q', '--verify', r], 4000).ok);
  if (!ref) return [];
  const files = git(root, ['ls-tree', '-r', ref, '--', ...boxes.map(b => `${folder}/${b}/`)], 4000).split('\n')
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
    const size = Number(head[2]);
    bodies.push(out.subarray(nl + 1, nl + 1 + size).toString('utf8'));
    at = nl + 1 + size + 1;
  }
  const skip = [...(cfg.raw?.reconcile?.ignore || []), ...homeList(cfg)];
  const ignore = cfg.raw?.incoming?.ignorePrefixes || ['ci/', 'briefs/'];
  const named = files.flatMap((f, i) => [...new Set([...(bodies[i] || '').matchAll(BRANCH)].map(m => m[1].replace(/[.,;:]+$/, '')))]
    .filter(b => !skip.includes(b) && !ignore.some(p => b.startsWith(p))).map(branch => ({branch, mail: f.p, epochMs: f.epochMs, from: f.from})));
  const scope = refScope(root);
  const tips = new Map(git(root, ['for-each-ref', `--format=%(refname:strip=${scope.strip})%09%(contents:subject)`, ...[...new Set(named.map(n => `${scope.prefix}/${n.branch}`))]], 4000).split('\n').filter(Boolean).map(l => l.split('\t')));
  const live = named.filter(n => tips.has(n.branch));
  if (!live.length) return [];
  const home = homesHolding(root, cfg, [...tips].map(([branch, subject]) => ({branch, subject})), landedSince(cfg, nowMs));
  const text = recordText(root, cfg), inRecord = names(text), held = b => home.has(b) || inRecord.has(b), seen = new Set();
  return live.filter(n => !held(n.branch) && !text.includes(n.mail) && !text.includes(n.mail.split('/').pop().replace(/\.md$/, '')))
    .sort((a, b) => a.epochMs - b.epochMs).filter(n => !seen.has(n.branch) && seen.add(n.branch));
}

export function unrecorded(root, cfg, {nowMs = Date.now()} = {}) {
  const opts = cfg.raw?.incoming || {}, days = Number(opts.branchDays ?? 30), since = nowMs - days * DAY;
  const skip = new Set([...(cfg.raw?.reconcile?.ignore || []), ...homeList(cfg), 'HEAD']), not = opts.notWorkPrefixes || NOT_WORK_PREFIXES;
  const scope = refScope(root);
  const recent = git(root, ['for-each-ref', '--sort=-committerdate', `--format=%(refname:strip=${scope.strip})%09%(committerdate:unix)%09%(contents:subject)`, `${scope.prefix}/`], 4000)
    .split('\n').filter(Boolean).map(l => { const [branch, t, subject = ''] = l.split('\t'); return {branch, epochMs: Number(t) * 1000, subject}; })
    .filter(b => b.epochMs >= since && b.epochMs <= nowMs + DAY && !skip.has(b.branch) && !not.some(p => b.branch.startsWith(p)) && !NOT_WORK.test(b.branch) && !NOT_WORK.test(b.subject));
  if (!recent.length) return [];
  const home = homesHolding(root, cfg, recent, landedSince(cfg, nowMs)), named = names(recordText(root, cfg));
  return recent.filter(b => !home.has(b.branch) && !named.has(b.branch)).sort((a, b) => a.epochMs - b.epochMs);
}

function backlogLines(root, cfg) {
  const f = join(root, cfg.recordsDir || 'records', 'backlog.md');
  let text = '';
  try { text = readFileSync(f, 'utf8'); } catch { text = git(root, ['show', `HEAD:${f.slice(root.length + 1)}`], 4000); }
  const items = text.split('\n').filter(l => /^- [^:]+:/.test(l)), kept = items.filter(l => /kept for later|(?:his|her|their) words?/i.test(l)).length;
  return items.length ? [`OFF THE BOARD: ${items.length} items in ${cfg.recordsDir || 'records'}/backlog.md, moved there unfinished by tidy (${kept} kept for later on the person's words). Bring one back under its job (recollector item open "<title>" --job <job-id>), or record its fate.`] : [];
}

const atStamp = (cfg, ms) => shortStamp(nowInZone(cfg, new Date(ms)).stamp);
const pick = (list, limit) => { const oldN = list.length > limit ? Math.floor(limit / 2) : 0; return {oldN, shown: [...list.slice(-(limit - oldN)).reverse(), ...list.slice(0, oldN)]}; };
const byPrefix = list => Object.entries(list.reduce((c, b) => ({...c, [b.branch.split('/')[0]]: (c[b.branch.split('/')[0]] || 0) + 1}), {})).sort((a, b) => b[1] - a[1]).slice(0, 6).map(([p, n]) => `${p} ${n}`).join(', ');

export function incomingLines(root, cfg, {nowMs = Date.now(), limit = 5, counts = null} = {}) {
  const out = [];
  let open = [], loose = [];
  try { open = incoming(root, cfg, {nowMs}); } catch {}
  if (open.length) {
    const {oldN, shown} = pick(open, limit);
    out.push(`INCOMING WORK NOT ON THE BOARD (${open.length}: sent to the lead, no home holds it, no item or disposition names it; newest first${oldN ? ', then the longest waiting' : ''}):`,
      ...shown.map(n => `- ${n.branch}: from ${n.from}, ${atStamp(cfg, n.epochMs)} (${n.mail})`), ...(open.length > shown.length ? [`- and ${open.length - shown.length} more (recollector incoming)`] : []),
      `Each stays here until it lands, a work item names it (recollector item open "<title>" --project <id> --note "from <mail>"), or ${dispositionsPath(cfg)} records its fate.`);
  }
  try { const mailed = new Set(open.map(n => n.branch)); loose = unrecorded(root, cfg, {nowMs}).filter(b => !mailed.has(b.branch)); } catch {}
  if (loose.length) {
    const {oldN, shown} = pick(loose, limit), days = Number(cfg.raw?.incoming?.branchDays ?? 30);
    out.push(`STARTED WORK NO RECORD HOLDS (${loose.length} branch${loose.length === 1 ? '' : 'es'} with commits in ${days} days, any prefix: ${byPrefix(loose)}; no home holds them, no item, landing or disposition names them; newest first${oldN ? ', then the longest waiting' : ''}):`,
      ...shown.map(b => `- ${b.branch}: ${atStamp(cfg, b.epochMs)} "${clip(b.subject, 90)}"`), ...(loose.length > shown.length ? [`- and ${loose.length - shown.length} more (recollector incoming)`] : []),
      `Each stays here until it lands, a work item names it, or ${dispositionsPath(cfg)} records its fate (fold, superseded, evidence, declined, held, out).`);
  }
  if (counts) Object.assign(counts, {incoming: open.length, loose: loose.length});
  out.push(...backlogLines(root, cfg));
  return out;
}

export function contentHome(root, cfg, branch) {
  const scope = refScope(root);
  for (const h of homes(root, cfg)) {
    const tree = git(root, ['rev-parse', '-q', '--verify', `${h.ref}^{tree}`], 4000).trim();
    if (!tree) continue;
    const r = spawnSync('git', ['-C', root, 'merge-tree', '--write-tree', '--no-messages', h.ref, `${scope.prefix}/${branch}`], {encoding: 'utf8', timeout: 60000});
    if (r.status === 0 && r.stdout.split('\n')[0].trim() === tree) return h.name;
  }
  return '';
}

export function sortIncoming(root, cfg, {nowMs = Date.now(), log = console.log} = {}) {
  const file = join(root, dispositionsPath(cfg)), day = new Date(nowMs).toISOString().slice(0, 10), scope = refScope(root);
  let folded = 0, left = 0;
  withRecordsLock(root, () => {
    for (const b of unrecorded(root, cfg, {nowMs})) {
      const home = contentHome(root, cfg, b.branch);
      if (!home) { left++; continue; }
      const tip = git(root, ['rev-parse', '--short=12', `${scope.prefix}/${b.branch}`], 4000).trim();
      appendRowAtomic(file, `${b.branch}\t${tip}\tfolded\tits changes are already on ${home}: merging it there changes nothing (${day})`);
      folded++;
    }
  });
  log(`incoming --sort: ${folded} branches folded by content (named in ${dispositionsPath(cfg)}), ${left} hold work no home has: put each under its job or drop it by name`);
  return {folded, left};
}

export function cmdIncoming(root, cfg, flags = {}) {
  if (flags.sort) return void sortIncoming(root, cfg);
  const lines = incomingLines(root, cfg, {limit: Infinity});
  for (const l of lines.length ? lines : ['incoming: every branch started or sent to the lead is home, on the board or has a recorded fate']) console.log(l);
}

function droppedByName(root, cfg) {
  let text = '';
  try { text = readFileSync(join(root, dispositionsPath(cfg)), 'utf8'); } catch { text = git(root, ['show', `HEAD:${dispositionsPath(cfg)}`], 4000); }
  return names(text);
}

export function stillOpen(root, cfg, item, items, {nowMs = Date.now()} = {}) {
  const pieces = items.filter(w => w.id !== item.id && !CLOSED_STATUSES.has(w.status) && projectOf(w) === item.id);
  const own = parseList(item.meta?.branches ?? item.branches).map(b => b.replace(/^(?:refs\/remotes\/)?origin\//, ''));
  if (!own.length) return {pieces, branches: []};
  const scope = refScope(root);
  const tips = new Map(git(root, ['for-each-ref', `--format=%(refname:strip=${scope.strip})%09%(contents:subject)`, ...own.map(b => `${scope.prefix}/${b}`)], 4000).split('\n').filter(Boolean).map(l => l.split('\t')));
  const home = homesHolding(root, cfg, own.map(branch => ({branch, subject: tips.get(branch) || ''})), landedSince(cfg, nowMs)), gone = droppedByName(root, cfg);
  return {pieces, branches: own.filter(b => !home.has(b) && !gone.has(b)).map(b => (tips.has(b) ? b : `${b} (no such branch)`))};
}

export function keepOpen(root, cfg, id, {outcome = '', nowMs = Date.now()} = {}) {
  const entry = id ? findRecord(root, cfg, 'work', id, loadWork) : null;
  if (!entry) return null;
  const items = loadWork(root, cfg).items, item = items.find(w => w.id === (entry.meta.id || id));
  if (!item) return null;
  const {pieces, branches} = stillOpen(root, cfg, item, items, {nowMs});
  if (!pieces.length && !branches.length) return null;
  const waits = [...pieces.map(p => `piece ${p.id} (${p.holder || 'no owner'})`), ...branches.map(b => `branch ${b} not landed`)];
  writeItem(root, cfg, 'update', {id: item.id, status: 'closing', note: `Close asked${outcome ? ` (${clip(outcome, 200)})` : ''}; open until each lands or is dropped by name: ${waits.join(', ')}`});
  return [`kept open ${item.id} as closing: ${waits.length} still open under it`, ...waits.map(w => `- ${w}`),
    ...(item.next ? [`- still to do: ${clip(item.next, 300)}`] : []),
    `It closes when each is done in the app or dropped by name: a piece with recollector item done or item decline <id> --note "<why>", a branch with a line in ${dispositionsPath(cfg)}.`];
}

export function branchLines(root) {
  const names = (readCache(root)?.unfolded || []).map(x => x.branch);
  return names.length ? [`BRANCHES NOBODY MERGED OR ANSWERED (${names.length}): ${names.slice(0, 3).join(', ')}${names.length > 3 ? ` +${names.length - 3}` : ''}. recollector reconcile`] : [];
}
