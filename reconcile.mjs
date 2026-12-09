// reconcile: what slipped through. Open work already done, finished branches no home holds, a return's ideas nobody
// holds, a live decision a newer one may replace, and links to decisions that do not exist. It reports and never blocks.
// `recollector reconcile` prints it, `--write` also saves it for the board, which prints its count every turn.
import {spawn, spawnSync} from 'node:child_process';
import {existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync} from 'node:fs';
import {dirname, join} from 'node:path';
import {tmpdir} from 'node:os';
import {fileURLToPath} from 'node:url';
import {CLOSED_STATUSES, clip, isMissionDecision, loadDecisions, loadWork, nowInZone, parseList, parseTimestamp} from './core.mjs';

const HOUR = 3600000, FRESH_MS = 15 * 60000;
const git = (root, args) => { const r = spawnSync('git', ['-C', root, ...args], {encoding: 'utf8', maxBuffer: 1 << 28, timeout: 120000}); return r.status === 0 ? r.stdout : ''; };
const BRANCH_RE = /\b(?:carbon|lead|land|fix|task|lane|feature|neon|app)\/[A-Za-z0-9._-]+(?:\/[A-Za-z0-9._-]+)*/g;
const STOP = new Set(('the and for with that this are was his its into from they them their every each only never once when then than there what which while will would have has had not but all any one two our out who how can may also more most own same just now new old off per via over under after before still stays stay goes get gets make made makes it\'s '
  + 'lead lane item carbon packet return neon run runs ran test tests file files commit branch').split(' '));
const tokens = s => String(s || '').toLowerCase().replace(/[^a-z0-9.\- ]/g, ' ').split(/\s+/).map(w => w.replace(/^[.\-]+|[.\-]+$/g, '')).filter(w => w.length >= 3 && !STOP.has(w));

export function cachePath(root) {
  const dir = git(root, ['rev-parse', '--git-common-dir']).trim();
  return dir ? join(dir.startsWith('/') ? dir : join(root, dir), 'recollector-reconcile.json') : null;
}
export function readCache(root) {
  const p = cachePath(root);
  try { return p && existsSync(p) ? JSON.parse(readFileSync(p, 'utf8')) : null; } catch { return null; }
}

function homes(root, cfg) {
  const names = [...new Set([...(cfg.raw?.homeBranches || []), ...(cfg.mainBranches || [])])];
  return names.map(n => ({name: n, ref: `refs/remotes/origin/${n}`})).filter(h => git(root, ['rev-parse', '-q', '--verify', h.ref]).trim());
}

// Subjects and branch or tip mentions in each home's last 45 days: a copy, a cherry-pick or a merge commit that names
// the branch counts as home even when the branch tip itself is not an ancestor.
function homeIndex(root, hs) {
  const subjects = new Set(), text = [], spine = new Set();
  // A home's own first-parent line: a branch whose tip sits on it was cut there and never worked, not merged.
  for (const h of hs) for (const sha of git(root, ['rev-list', '--first-parent', '--since=45.days', h.ref]).split('\n')) if (sha) spine.add(sha);
  for (const h of hs) for (const rec of git(root, ['log', '--since=45.days', '--format=%s%x1f%b%x1e', h.ref]).split('\x1e')) {
    const [s, b = ''] = rec.split('\x1f'); if (!s.trim()) continue;
    subjects.add(s.trim()); text.push(`${s}\n${b}`);
  }
  const merged = new Set();
  for (const h of hs) for (const n of git(root, ['for-each-ref', '--format=%(refname:strip=3)', `--merged=${h.ref}`, 'refs/remotes/origin']).split('\n')) if (n) merged.add(n);
  return {subjects, text: text.join('\n'), spine, merged};
}

// One branch's state, from facts gathered once for every ref (tips, dates, which refs a home already holds) and one log
// of its own commits. Copied-in work is checked only where it matters (contentHome), never for every branch.
function branchState(root, hs, idx, ref, name, paths, refs) {
  const r = refs.get(name); if (!r) return null;
  const {tip, last} = r;
  if (idx.merged.has(name)) {
    const cut = idx.spine.has(tip) && !idx.text.includes(name);
    return {tip, own: [], left: [], named: idx.text.includes(name), copied: false, last, cut, home: !cut, beyond: 0};
  }
  const own = [], all = git(root, ['log', '--no-merges', '--name-only', '--format=%x1e%H%x1f%s%x1f%ct', ref, '--not', ...hs.map(h => h.ref)]).split('\x1e').filter(Boolean);
  for (const rec of all) {
    const [head, ...files] = rec.split('\n'); const [sha, s, ct] = head.split('\x1f');
    const mine = files.filter(f => f && (!paths.length || paths.some(p => f.startsWith(p))));
    if (mine.length) own.push({sha, s, ct: Number(ct) * 1000, files: mine});
  }
  const lastOwn = all.length ? all[0].split('\x1f')[0] : '';
  const named = idx.text.includes(name) || [tip, lastOwn].some(sha => sha && idx.text.includes(sha.slice(0, 11)));
  const left = own.filter(c => !idx.subjects.has(c.s.trim()));
  // Commits beyond the homes but none in the product paths (a lane's brief, merges only): nothing to fold yet, not done.
  const cut = !named && !own.length;
  return {tip, own, left, named, copied: false, last, cut, home: !cut && (named || (own.length > 0 && !left.length)), beyond: all.length};
}
// Work copied into a home rather than merged keeps none of its commits: its diff reverse-applies to that home's tree.
function settle(root, hs, s, ref, paths) {
  if (!s || s.home || s.cut || s.checked) return s;
  s.checked = true;
  if (sameFiles(root, hs, s, ref) || contentHome(root, newestHome(root, hs, ref), ref, paths)) { s.copied = true; s.home = true; }
  return s;
}
// Cheap first: every file the branch's own commits touched holds, in some home, exactly the branch's version of it.
const homeTrees = new Map();
function treeOf(root, ref, files) {
  const out = new Map();
  for (let i = 0; i < files.length; i += 200) for (const l of git(root, ['ls-tree', '-r', ref, '--', ...files.slice(i, i + 200)]).split('\n')) { const m = /^\S+ \S+ (\S+)\t(.*)$/.exec(l); if (m) out.set(m[2], m[1]); }
  return out;
}
function sameFiles(root, hs, s, ref) {
  const files = [...new Set(s.left.flatMap(c => c.files || []))]; if (!files.length || files.length > 2000) return false;
  const mine = treeOf(root, ref, files);
  return hs.some(h => {
    const key = `${h.ref}\0${files.join('\0')}`;
    const theirs = homeTrees.get(key) || treeOf(root, h.ref, files); homeTrees.set(key, theirs);
    return files.every(f => mine.get(f) === theirs.get(f));
  });
}
// The home this branch left most recently is the one to try a reverse-apply against.
function newestHome(root, hs, ref) {
  let best = null;
  for (const h of hs) { const mb = git(root, ['merge-base', h.ref, ref]).trim(); const t = mb ? Number(git(root, ['log', '-1', '--format=%ct', mb]).trim()) : 0; if (!best || t > best.t) best = {h, t}; }
  return best?.h;
}

const indexes = new Map();
function contentHome(root, h, ref, paths) {
  if (!h) return false;
  const mb = git(root, ['merge-base', h.ref, ref]).trim(); if (!mb) return false;
  const diff = git(root, ['diff', '--binary', mb, ref, '--', ...(paths.length ? paths : ['.'])]);
  if (!diff || diff.length > 8e6) return false;
  if (!indexes.has(h.ref)) { const f = join(tmpdir(), `reconcile-${process.pid}-${indexes.size}.index`); git(root, ['read-tree', `--index-output=${f}`, h.ref]); indexes.set(h.ref, f); }
  const r = spawnSync('git', ['-C', root, 'apply', '--cached', '--reverse', '--check'], {input: diff, encoding: 'utf8', env: {...process.env, GIT_INDEX_FILE: indexes.get(h.ref)}, maxBuffer: 1 << 28});
  return r.status === 0;
}

export const shortName = name => name.split('/').pop().replace(/^neon-/, '').replace(/-return(?=-|$)/, '').replace(/(?:-\d{8})(?:-\d+)?$/, '').toLowerCase();
const namesIn = (text, branches) => { const t = text.toLowerCase(); return branches.filter(b => { const s = shortName(b); return t.includes(b.toLowerCase()) || (s.length >= 6 && s.includes('-') && new RegExp(`(^|[^a-z0-9-])${s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}($|[^a-z0-9-])`).test(t)); }); };

function itemText(w) { return `${w.title}\n${w.next}\n${(w.body || '')}\n${Object.values(w.meta || {}).join('\n')}`; }
// What an item holds now: its title, next and branches, never a passing mention in its log.
const holdsText = w => `${w.title}\n${w.next}\n${w.meta?.branches || ''}`;
const openedMs = (w, cfg) => { const m = /^- (\d{4}-\d{2}-\d{2} \d{2}:\d{2}[^:]*): Opened/m.exec(w.body || ''); return m ? parseTimestamp(m[1], 0, cfg.timezone || '')?.epochMs || 0 : 0; };

export function reconcile(root, cfg, opts = {}) {
  const now = opts.now || nowInZone(cfg), days = Number(cfg.raw?.reconcile?.days) || 14, lah = Number(cfg.raw?.looseAfterHours ?? cfg.looseAfterHours), idleMs = (Number.isFinite(lah) ? lah : 12) * HOUR;
  const items = opts.items || loadWork(root, cfg).items, decisions = opts.decisions || loadDecisions(root, cfg).items;
  const open = items.filter(w => !CLOSED_STATUSES.has(w.status) && w.status !== 'parked' && w.status !== 'idea');
  const out = {done: [], unfolded: [], ideas: [], replaced: [], links: [], at: now.stamp, atMs: now.epochMs, homes: []};
  const hs = homes(root, cfg); out.homes = hs.map(h => h.name);
  const never = new Set([...(cfg.raw?.reconcile?.ignore || []), 'HEAD', ...hs.map(h => h.name)]);
  const idx = hs.length ? homeIndex(root, hs) : null, states = new Map();
  const paths = cfg.raw?.reconcile?.paths || [];
  const since = now.epochMs - days * 24 * HOUR, recentBranches = [], refs = new Map();
  const only = cfg.raw?.reconcile?.prefixes || [], skip = cfg.raw?.reconcile?.ignorePrefixes || [];
  for (const line of git(root, ['for-each-ref', '--format=%(refname:strip=3)\x1f%(committerdate:unix)\x1f%(objectname)', 'refs/remotes/origin']).split('\n')) {
    const [name, ct, tip] = line.split('\x1f'); if (!name) continue;
    refs.set(name, {tip, last: Number(ct) * 1000});
    if (!never.has(name) && Number(ct) * 1000 >= since && (!only.length || only.some(p => name.startsWith(p))) && !skip.some(p => name.startsWith(p))) recentBranches.push(name);
  }
  const state = (name, deep = false) => {
    if (!states.has(name)) states.set(name, idx ? branchState(root, hs, idx, `refs/remotes/origin/${name}`, name, paths, refs) : null);
    return deep ? settle(root, hs, states.get(name), `refs/remotes/origin/${name}`, paths) : states.get(name);
  };

  // 1. Open items whose branch is already home.
  for (const w of open) {
    const text = holdsText(w), names = [...new Set([...parseList(w.meta?.branches), ...(text.match(BRANCH_RE) || []), ...namesIn(text, recentBranches)])].filter(n => !never.has(n));
    // A branch with no work of its own since the item opened is a lane not started, not a lane landed.
    const live = names.map(n => ({n, s: state(n, true)})).filter(x => x.s && !x.s.cut && (x.s.own.length || x.s.named || x.s.last > openedMs(w, cfg)));
    if (live.length && live.every(x => x.s.home)) out.done.push({id: w.id, title: w.title, branches: live.map(x => `${x.n}${x.s.named ? ' (named in a home commit)' : x.s.copied ? ' (its changes are in a home)' : x.s.own.length ? ' (its commits are home by subject)' : ' (tip is home)'}`)});
  }

  // 2. Finished branches with work no home holds, quiet for the idle window.
  if (idx) {
    const done = dispositions(root, cfg);
    for (const name of recentBranches) {
      if (done.has(name)) continue;
      let s = state(name);
      if (!s || s.home || s.cut || now.epochMs - s.last < idleMs) continue;
      s = state(name, true); if (s.home) continue;
      const holders = open.filter(w => namesIn(holdsText(w), [name]).length).map(w => w.id);
      out.unfolded.push({branch: name, commits: s.left.length, last: new Date(s.last).toISOString().slice(0, 16).replace('T', ' ') + 'Z', subject: s.left[0]?.s || '', holders});
    }
  }

  // 3. A return's ideas and unrun checks that no record names.
  const inputs = join(root, cfg.recordsDir, 'returns');
  if (existsSync(inputs)) {
    const recordTexts = [...items.map(itemText), ...decisions.map(d => `${d.title}\n${d.body || ''}`)].map(t => new Set(tokens(t))), allText = [...items.map(itemText), ...decisions.map(d => d.body || '')].join('\n');
    for (const f of readdirSync(inputs).filter(f => f.endsWith('.md'))) {
      const p = join(inputs, f), day = /^(\d{4})(\d{2})(\d{2})-/.exec(f), filed = day ? Date.parse(`${day[1]}-${day[2]}-${day[3]}T00:00:00Z`) : statSync(p).mtimeMs;
      const ret = f.replace(/\.md$/, '');
      if (now.epochMs - filed > days * 24 * HOUR || allText.includes(ret)) continue;
      const left = returnIdeas(readFileSync(p, 'utf8')).filter(idea => { const t = [...new Set(tokens(idea))]; return t.length >= 4 && Math.max(0, ...recordTexts.map(set => t.filter(x => set.has(x)).length / t.length)) < 0.6; });
      if (left.length) out.ideas.push({ret, count: left.length, idea: clip(left[0], 160)});
    }
  }

  // 4. A live decision recorded in the window whose closest older live decision it neither replaces nor sits beside.
  // A newer MISSION always wins on its own, so missions are left out.
  const live = decisions.filter(d => d.status === 'live' && d.id !== 'charter' && !isMissionDecision(d)), df = new Map();
  for (const d of live) for (const x of new Set(tokens(d.title))) df.set(x, (df.get(x) || 0) + 1);
  const vec = d => { const v = new Map(); for (const x of tokens(d.title)) v.set(x, (v.get(x) || 0) + Math.log(live.length / (df.get(x) || 1))); const n = Math.hypot(...v.values()) || 1; for (const [k, x] of v) v.set(k, x / n); return v; };
  const vs = new Map(live.map(d => [d.id, vec(d)])), cos = (a, b) => { let s = 0; for (const [k, x] of vs.get(a.id)) s += x * (vs.get(b.id).get(k) || 0); return s; };
  const at = d => parseTimestamp(d.updated || '', 0, cfg.timezone || '')?.epochMs || 0, recent = live.filter(d => now.epochMs - (at(d) || 0) < (Number(cfg.raw?.reconcile?.decisionDays) || 3) * 24 * HOUR);
  // A topic few decisions share is a strong sign two are about one thing; a common one (sync, watercolor) is weak.
  const topicUse = new Map(); for (const d of live) for (const t of d.topics) topicUse.set(t, (topicUse.get(t) || 0) + 1);
  const topicBonus = (a, b) => Math.max(0, ...a.topics.filter(t => b.topics.includes(t)).map(t => (topicUse.get(t) <= 5 ? 0.45 : 0.1)));
  const linked = (a, b) => a.supersedes.includes(b.id) || b.supersedes.includes(a.id) || a.beside.includes(b.id) || b.beside.includes(a.id) || a.beside.includes('true');
  const seen = new Set();
  for (const d of recent) {
    let best = null;
    for (const o of live) { if (o === d || at(o) > at(d) || linked(d, o)) continue; const s = cos(d, o) + topicBonus(d, o); if (!best || s > best.s) best = {o, s}; }
    const key = best ? [d.id, best.o.id].sort().join('\0') : '';
    if (best && best.s >= 0.45 && !seen.has(key) && seen.add(key)) out.replaced.push({newer: d.id, older: best.o.id, olderTitle: clip(best.o.title, 120), score: Number(best.s.toFixed(2))});
  }
  out.replaced.sort((a, b) => b.score - a.score);

  // 5. supersedes and beside that name no decision (a cut-off id leaves the old one live).
  const archived = join(root, cfg.recordsDir, 'archive', 'decisions'), ids = new Set([...decisions.map(d => d.id), ...(existsSync(archived) ? readdirSync(archived).map(f => f.replace(/\.md$/, '')) : [])]);
  for (const d of decisions) for (const o of [...d.supersedes, ...d.beside.filter(b => b !== 'true')]) if (!ids.has(o)) out.links.push({id: d.id, missing: o});
  for (const f of indexes.values()) try { rmSync(f, {force: true}); } catch {}
  indexes.clear(); homeTrees.clear();
  return out;
}

function dispositions(root, cfg) {
  const p = cfg.raw?.reconcile?.dispositions ? join(root, cfg.raw.reconcile.dispositions) : null, set = new Set();
  if (p && existsSync(p)) for (const l of readFileSync(p, 'utf8').split('\n')) { const [b, , st] = l.split('\t'); if (b && /^(folded|superseded|declined|out|evidence)$/.test(st || '')) set.add(b.replace(/^origin\//, '')); }
  return set;
}

// Bullets under a heading that names ideas, next steps, what was left or not run.
export function returnIdeas(text) {
  const out = []; let on = false;
  for (const line of text.split('\n')) {
    const h = /^#{1,4}\s+(.*)/.exec(line) || /^\s*\**(worth sharing:?)\**\s*$/i.exec(line);
    // Checks a return could not run are the lander's to run, not ideas: counted as ideas they buried the real ones (9 Dec:
    // 56 returns, most of them lines such as "jxl7-build.mjs: not run").
    if (h) { on = /\bideas?\b|next steps?|follow[- ]?ups?|remaining work|recommend|future work|worth sharing|deferred/i.test(h[1]) && !/not run|could not|not checked|unchecked/i.test(h[1]); continue; }
    const b = /^\s*(?:[-*]|\d+[.)])\s+(.*)/.exec(line);
    if (on && b && b[1].length > 30 && !/\b(?:not run|not proven|passed|PASS|FAIL)\b|^`?(?:node|npm|bash|cd|xcodebuild|\.\/gradlew)\s/.test(b[1])) out.push(b[1].replace(/\*\*/g, '').replace(/`/g, ''));
  }
  return out;
}

export const reconcileCount = r => r ? r.done.length + r.unfolded.length + r.ideas.length + r.replaced.length + r.links.length : 0;

export function reconcileLines(r, {full = false} = {}) {
  const lines = [], cap = full ? Infinity : 6, more = (n, what) => n > cap ? [`  + ${n - cap} more: recollector reconcile --full`] : [];
  const n = r.done.length + r.unfolded.length + r.ideas.length + r.replaced.length + r.links.length;
  lines.push(`RECONCILE (${n}, ${r.at}, homes: ${r.homes.join(', ') || 'none fetched'}):`);
  if (r.done.length) { lines.push(`DONE BUT OPEN (${r.done.length}): close each with its proof`); for (const x of r.done.slice(0, cap)) lines.push(`- ${x.id}: ${x.branches.join(', ')}`); lines.push(...more(r.done.length)); }
  if (r.unfolded.length) { lines.push(`UNFOLDED (${r.unfolded.length}): finished work no home holds; fold it, or record why not`); for (const x of r.unfolded.slice(0, cap)) lines.push(`- ${x.branch}: ${x.commits} commit${x.commits === 1 ? '' : 's'}, last ${x.last}, "${clip(x.subject, 90)}"; ${x.holders.length ? `held by ${x.holders.join(', ')}` : 'held by nobody'}`); lines.push(...more(r.unfolded.length)); }
  if (r.ideas.length) { lines.push(`IDEAS NOBODY HOLDS (${r.ideas.length} returns): write each idea's action (taken, merged or declined) on an item that names the return`); for (const x of r.ideas.slice(0, cap)) lines.push(`- ${x.ret} (${x.count}): ${x.idea}`); lines.push(...more(r.ideas.length)); }
  if (r.replaced.length) { lines.push(`MAY BE REPLACED (${r.replaced.length}): recollector decide --name <newer> --supersedes <older> or --beside <older>`); for (const x of r.replaced.slice(0, cap)) lines.push(`- ${x.newer} vs older ${x.older} (${x.score}): "${x.olderTitle}"`); lines.push(...more(r.replaced.length)); }
  if (r.links.length) { lines.push(`LINKS TO NO DECISION (${r.links.length}):`); for (const x of r.links.slice(0, cap)) lines.push(`- ${x.id} names ${x.missing}`); lines.push(...more(r.links.length)); }
  if (!n) lines.push('- nothing slipped');
  return lines;
}

function save(root, r) { const p = cachePath(root); if (p) { mkdirSync(dirname(p), {recursive: true}); writeFileSync(p, JSON.stringify(r)); try { rmSync(`${p}.running`, {force: true}); } catch {} } }
const hasRemote = root => Boolean(git(root, ['remote']).trim());

export function cmdReconcile(root, cfg, flags) {
  // Every branch head, whatever this clone's own refspec fetches: a narrow clone saw 351 of 6,708 branches (9 Dec).
  if (flags.fetch && hasRemote(root)) git(root, ['fetch', '-q', 'origin', '+refs/heads/*:refs/remotes/origin/*']);
  const r = reconcile(root, cfg);
  if (flags.write) save(root, r);
  if (flags.quiet) return;
  if (flags.json) { console.log(JSON.stringify(r, null, 2)); return; }
  for (const l of reconcileLines(r, {full: Boolean(flags.full)})) console.log(l);
}

// Nobody has to ask: a saved run older than 15 minutes is redone. The hook starts it in the background so the turn never
// waits; `now` (any agent, any harness) runs it in place.
export function freshReconcile(root, cfg, {background = false} = {}) {
  const r = readCache(root);
  if (r && Date.now() - (r.atMs || 0) < FRESH_MS) return r;
  if (background || r) {
    const p = cachePath(root); if (!p) return r;
    const lock = `${p}.running`;
    try { if (existsSync(lock) && Date.now() - statSync(lock).mtimeMs < FRESH_MS) return r; mkdirSync(dirname(p), {recursive: true}); writeFileSync(lock, String(process.pid)); } catch { return r; }
    const child = spawn(process.execPath, [join(dirname(fileURLToPath(import.meta.url)), 'recollector.mjs'), '--root', root, 'reconcile', '--fetch', '--write', '--quiet'], {detached: true, stdio: 'ignore'});
    child.on('exit', () => {}); child.unref();
    return r;
  }
  const fresh = reconcile(root, cfg); save(root, fresh); return fresh;
}

// One line for the board each turn, from the last saved run.
export function reconcileBoardLine(root, r = readCache(root)) {
  if (!r) return '';
  const parts = [['done but open', r.done], ['unfolded', r.unfolded], ['ideas nobody holds', r.ideas], ['may be replaced', r.replaced], ['links to no decision', r.links]].filter(([, a]) => a?.length).map(([k, a]) => `${a.length} ${k}`);
  return parts.length ? `RECONCILE (${r.at}): ${parts.join(', ')}. Act on them this turn (recollector reconcile).` : '';
}
