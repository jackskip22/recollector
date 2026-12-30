import {existsSync, readFileSync, writeFileSync} from 'node:fs';
import {askRemote, localRef, tryGit} from './branch.mjs';
import {gitOut, gitStateFile, hasGitRemote} from './core.mjs';

const REMOTE = 'origin';
export const lines = got => (got.ok ? got.out.split('\n').filter(Boolean) : []);
export const has = (root, ref, sha) => tryGit(root, ['merge-base', '--is-ancestor', sha, ref]).ok;
export const known = (root, sha) => tryGit(root, ['cat-file', '-e', `${sha}^{commit}`]).ok;
const full = (root, ref) => gitOut(root, ['rev-parse', '-q', '--verify', `${ref}^{commit}`]).trim();

export function homeNames(root, cfg) {
  const named = [...(cfg.raw?.homeBranches || []), ...(cfg.mainBranches || [])];
  if (named.length) return [...new Set(named)];
  const file = gitStateFile(root, 'recollector-home'), first = gitOut(root, ['symbolic-ref', '-q', '--short', `refs/remotes/${REMOTE}/HEAD`]).trim().replace(`${REMOTE}/`, '') || (existsSync(file) ? readFileSync(file, 'utf8').trim() : '');
  return first ? [first] : ['main', 'master', 'trunk'].filter(b => localRef(root, REMOTE, b)).slice(0, 1);
}
const elsewhere = (root, name) => (gitOut(root, ['rev-parse', '-q', '--verify', `refs/remotes/upstream/${name}`]).trim() ? [{name: `upstream/${name}`, ref: `refs/remotes/upstream/${name}`}] : []);
export const homesOf = (root, cfg) => homeNames(root, cfg).flatMap(name => [{name, ref: localRef(root, REMOTE, name)}, ...elsewhere(root, name)]).filter(x => x.ref);

export function headsOf(root) {
  if (!hasGitRemote(root, REMOTE)) return null;
  const asked = askRemote(root, ['ls-remote', '--symref', REMOTE, 'HEAD', 'refs/heads/*']), first = /^ref: refs\/heads\/(\S+)\tHEAD$/m.exec(asked.out || '')?.[1];
  if (!asked.ok) return null;
  if (first) writeFileSync(gitStateFile(root, 'recollector-home'), `${first}\n`);
  return new Map(lines(asked).map(l => l.split('\trefs/heads/')).filter(x => x[1]).map(([sha, b]) => [b, sha]));
}

const tree = (root, ref) => gitOut(root, ['rev-parse', '-q', '--verify', `${ref}^{tree}`]).trim(), blob = (root, ref, f) => gitOut(root, ['rev-parse', '-q', '--verify', `${ref}:${f}`]).trim();
const changed = (root, from, to) => new Set(lines(tryGit(root, ['diff', '--name-only', '--no-renames', from, to], {timeout: 20000})));
const added = (root, from, to, ...only) => (tryGit(root, ['diff', '--no-ext-diff', '--no-color', from, to, ...only], {timeout: 20000}).out || '').split('\n').filter(l => /^\+(?!\+{2} )/.test(l)).map(l => l.slice(1).trim()).filter(Boolean);

function landing(root, ref, sha) {
  const line = lines(tryGit(root, ['rev-list', '--first-parent', '--reverse', '-n', '5000', `${sha}..${ref}`], {timeout: 20000}));
  let lo = 0, hi = line.length;
  while (lo < hi) { const mid = (lo + hi) >> 1; if (has(root, line[mid], sha)) hi = mid; else lo = mid + 1; }
  return line[lo] && !has(root, sha, `${line[lo]}^`) ? line[lo] : '';
}
function again(root, ref, sha, base, own) {
  const got = tryGit(root, ['merge-tree', '--write-tree', '--name-only', '--no-messages', `--merge-base=${base}`, ref, sha], {timeout: 30000}), [whole, ...clash] = got.out.split('\n').filter(Boolean);
  if (!whole) return {clean: false, clash: [], left: []};
  const left = whole === tree(root, ref) ? [] : lines(tryGit(root, ['diff', '--raw', '--no-abbrev', '--no-renames', ref, whole], {timeout: 20000})).map(l => /^:\d+ \d+ ([0-9a-f]+) ([0-9a-f]+) (\S)\t(.+)$/.exec(l)).filter(m => m && !clash.includes(m[4]) && (!own || own.has(m[4]))).map(m => ({file: m[4], blob: m[2]}));
  return {clean: got.ok && !left.length, whole, clash: own ? clash.filter(f => own.has(f)) : clash, left};
}
const besides = (root, ref, whole, f) => {
  const there = new Set((tryGit(root, ['show', `${ref}:${f}`]).out || '').split('\n').map(l => l.trim())), out = [];
  let side = false;
  for (const l of (tryGit(root, ['show', `${whole}:${f}`]).out || '').split('\n')) { if (/^<{7}( |$)/.test(l)) side = true; else if (/^>{7}( |$)/.test(l)) side = false; else if (!side && l.trim() && !there.has(l.trim())) out.push(l.trim()); }
  return out;
};
export function carries(root, ref, sha) {
  const at = full(root, ref), work = full(root, sha);
  if (!at || !work) return false;
  return has(root, at, work) || keep(root, `carries ${at} ${work}`, () => {
    const base = gitOut(root, ['merge-base', work, at]).trim(), got = base && again(root, at, work, base, changed(root, base, work));
    return Boolean(got && got.whole) && !got.left.length && !got.clash.some(f => !blob(root, at, f) || besides(root, at, got.whole, f).length);
  });
}
function look(root, ref, sha, start, from, own, before) {
  const inside = has(root, ref, sha), first = inside ? landing(root, ref, sha) : '';
  const base = (from && has(root, sha, from) ? from : '') || (!inside || first ? gitOut(root, ['merge-base', sha, first ? `${first}^` : ref]).trim() : '') || (start && has(root, sha, start) && start !== sha ? start : gitOut(root, ['rev-parse', '-q', '--verify', `${sha}^`]).trim());
  if (!base || tree(root, base) === tree(root, sha)) return inside ? {commit: sha, back: false} : null;
  const now = again(root, ref, sha, base, own), files = own ? [...own] : [...changed(root, base, sha)], only = files.length <= 200 ? ['--', ...files] : [];
  let there = inside ? first || sha : now.clean ? gitOut(root, ['log', '-1', '--format=%H', `${base}..${ref}`, ...only]).trim() || ref : '';
  if (now.clean) return {commit: there, back: false};
  if (!there) there = lines(tryGit(root, ['rev-list', '--first-parent', '--reverse', '-n', '200', `${base}..${ref}`, ...only], {timeout: 20000})).find(c => before(`${c} ${sha} ${base}`, () => again(root, c, sha, base, own).clean)) || '';
  if (!there) return null;
  const steps = lines(tryGit(root, ['rev-list', '--first-parent', '-n', '60', `${base}..${sha}^`])), undone = f => {
    const good = new Set([blob(root, sha, f), blob(root, there, f)]), old = new Set([base, `${there}^`, ...steps].map(c => blob(root, c, f)).filter(b => !good.has(b)));
    for (const c of [ref, ...lines(tryGit(root, ['rev-list', '-n', '200', `${there}..${ref}`, '--', f], {timeout: 20000}))]) { const b = blob(root, c, f); if (good.has(b)) return false; if (old.has(b)) return true; }
    return false;
  };
  if (now.clash.some(f => undone(f) || besides(root, ref, now.whole, f).join('').length >= 30)) return {commit: there, back: true};
  const all = now.left.length ? new Set(lines(tryGit(root, ['ls-tree', '-r', '--format=%(objectname)', ref], {timeout: 20000}))) : null, gone = now.left.filter(x => !all.has(x.blob));
  if (!gone.length) return {commit: there, back: false};
  const missing = added(root, ref, now.whole, '--', ...gone.map(x => x.file)), gained = new Set(added(root, base, ref, '--no-renames'));
  return {commit: there, back: missing.join('').length < 30 || missing.some(l => !gained.has(l))};
}

let kept = null, file = '', fresh = false;
function memory(root) {
  if (!kept) {
    file = gitStateFile(root, 'recollector-out.json');
    try { kept = new Map(JSON.parse(readFileSync(file, 'utf8'))); } catch { kept = new Map(); }
    process.on('exit', () => { if (fresh) try { writeFileSync(file, JSON.stringify([...kept].slice(-4000))); } catch {} });
  }
  return kept;
}
const keep = (root, key, ask) => { const all = memory(root); if (!all.has(key)) { all.set(key, ask()); fresh = true; } return all.get(key); };
export function outOn(root, ref, sha, {start = '', parts = []} = {}) {
  const at = full(root, ref), work = full(root, sha);
  if (!at || !work) return null;
  const own = parts.filter(p => p.base && known(root, p.base) && known(root, p.commit) && has(root, work, p.commit) && has(root, p.commit, p.base)), from = own.length && own.some(p => full(root, p.commit) === work) ? own.map(p => full(root, p.base)).reduce((a, b) => (has(root, a, b) ? b : a)) : '';
  return keep(root, `${at} ${work} ${start} ${from} ${own.map(p => p.commit).join()}`, () => look(root, at, work, start && known(root, start) ? full(root, start) : '', from, from ? new Set(own.flatMap(p => [...changed(root, p.base, p.commit)])) : null, (key, ask) => keep(root, key, ask)));
}
