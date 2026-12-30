import {spawn} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {existsSync, mkdirSync, openSync, readFileSync, readdirSync, rmSync, writeFileSync} from 'node:fs';
import {dirname, join, resolve} from 'node:path';
import {askRemote, commitToBranch, fetchRef, git, localRef, putFile, tryGit} from './branch.mjs';
import {carries, has, headsOf, homeNames, homesOf, known, lines, outOn} from './out.mjs';
import {laterLines, underProject} from './projects.mjs';
import {CLOSED_STATUSES, COMMON, clip, fail, formatAge, gitOut, gitStateFile, hasGitRemote, isPersonWords, loadWords, loadWork, nowInZone, optionText, parseDue, parseList, rejectInventedTimeFlags, stampMs, textStems, writeItem, wholeSlug, handedIn} from './core.mjs';

export const JOBS_BRANCH = 'recollector-jobs';
const REMOTE = 'origin', MIN = 60000, HOUR = 60 * MIN;
const NOT_TAKEN = 5 * MIN, NOT_SEEN = 20 * MIN, QUIET = 2 * HOUR;
const pagePath = (id, closed = false) => `jobs/${closed ? 'closed/' : ''}${id}.md`;


const HEAD = ['title', 'given by', 'to', 'account', 'wake', 'start', 'branch', 'by', 'after', 'item', 'words'];
const FACTS = ['commit', 'base', 'beside', 'replaces', 'until', 'reads', 'to', 'read'];
const SAID = ['says', 'waits', 'needs', 'done'], OWN = ['taken', 'seen', ...SAID], TOLD = ['told', 'answer', 'no', 'paused', 'resumed'];
const isTold = e => TOLD.includes(e.kind) || (e.kind === 'yes' && Boolean(e.text)), BEFORE = ' had this job before', isFormer = e => e.kind === 'told' && e.text.startsWith(`(${e.who}${BEFORE}`);
const ENTRY = /^### (\d{4}-\d\d-\d\d \d\d:\d\d:\d\d) UTC, (.+): (given|taken|seen|says|waits|needs|done|told|answer|yes|no|paused|resumed|closed)$/;
const FACT = new RegExp(`^(${FACTS.join('|')}): (.+)$`);
const utc = (d = new Date()) => d.toISOString().slice(0, 19).replace('T', ' ');
const one = s => String(s ?? '').replace(/\s+/g, ' ').trim();
const same = (a, b) => one(a).toLowerCase() === one(b).toLowerCase();
const last = (log, ...kinds) => log.findLast(e => kinds.includes(e.kind));
const quoted = s => String(s ?? '').replace(/\r\n/g, '\n').trim().split('\n').map(l => (ENTRY.test(l) || FACT.test(l) || /^(?:---|## Log)$/.test(l) ? ` ${l}` : l)).join('\n');

function readPage(id, text, closed = false) {
  const lines = text.split('\n'), end = lines.indexOf('---', 1), meta = {}, log = [], brief = [];
  for (const l of lines.slice(1, end)) { const m = /^([a-z ]+): (.*)$/.exec(l); if (m) meta[m[1]] = m[2]; }
  for (const l of lines.slice(end + 1)) {
    const m = ENTRY.exec(l);
    if (m) log.push({stamp: m[1], at: Date.parse(`${m[1].replace(' ', 'T')}Z`), who: m[2], kind: m[3], lines: []});
    else (log.length ? log.at(-1).lines : brief).push(l);
  }
  for (const e of log) {
    for (let m; (m = FACT.exec(e.lines[0] || '')); e.lines.shift()) {
      if (m[1] !== 'commit') { e[m[1]] = m[2]; continue; }
      const [branch, commit, ...more] = m[2].split(' ');
      Object.assign(e, commit ? {branch, commit, unpushed: more.length > 0} : {none: true});
    }
    e.text = e.lines.join('\n').trim();
  }
  return {id, closed, text, meta, brief: brief.join('\n').replace(/\n## Log\s*$/, '\n').trim(), log};
}
const writeHead = meta => ['---', ...HEAD.filter(k => meta[k]).map(k => `${k}: ${one(meta[k])}`), '---'].join('\n');
function entry(who, kind, text = '', facts = {}, stamp = utc()) {
  const c = facts.commit, commit = c === 'none' ? 'none' : c?.sha ? `${c.branch || '-'} ${c.sha}${c.pushed ? '' : ' not pushed'}` : '', all = {...facts, commit, base: c?.base || '', beside: c?.beside || ''};
  return [`### ${stamp} UTC, ${one(who)}: ${kind}`, ...FACTS.filter(k => all[k]).map(k => `${k}: ${all[k]}`), ...(text ? [quoted(text)] : []), ''].join('\n');
}

function readPages(root, ref) {
  if (!ref) return [];
  const files = tryGit(root, ['ls-tree', '-r', '--full-tree', ref, '--', 'jobs']).out.split('\n').map(l => /^\d+ blob ([0-9a-f]+)\tjobs\/(closed\/)?([^/]+)\.md$/.exec(l)).filter(Boolean);
  if (!files.length) return [];
  const all = git(root, ['cat-file', '--batch'], {input: Buffer.from(files.map(f => `${f[1]}\n`).join('')), encoding: 'buffer'}), pages = [];
  let at = 0;
  for (const f of files) {
    const nl = all.indexOf(10, at), size = Number(all.toString('utf8', at, nl).split(' ')[2]);
    pages.push(readPage(f[3], all.toString('utf8', nl + 1, nl + 1 + size), Boolean(f[2])));
    at = nl + 2 + size;
  }
  return pages;
}
function loadJobs(root, {fetch = true, timeout = 60000} = {}) {
  let old = '';
  const ref = fetch ? fetchRef(root, REMOTE, JOBS_BRANCH, timeout, () => { old = 'nothing of it is known here'; }) : localRef(root, REMOTE, JOBS_BRANCH);
  if (old && ref) old = `this is how it stood ${formatAge(Date.now() - Number(gitOut(root, ['log', '-1', '--format=%ct', ref])) * 1000)} ago or later`;
  return Object.assign(readPages(root, ref), {old});
}
const oldLine = jobs => (jobs.old ? [`ORIGIN DOES NOT ANSWER: ${jobs.old}.`] : []);

function changePage(root, id, message, who, change) {
  return commitToBranch(root, REMOTE, JOBS_BRANCH, message, ({env, parentSha}) => {
    const shown = parentSha ? [false, true].map(c => ({closed: c, got: tryGit(root, ['show', `${parentSha}:${pagePath(id, c)}`])})).find(x => x.got.ok) : null;
    const res = change(shown ? readPage(id, shown.got.out, shown.closed) : null);
    if (res.skip) return res;
    if (shown && shown.closed !== Boolean(res.closed)) git(root, ['update-index', '--force-remove', '--', pagePath(id, shown.closed)], {env});
    putFile(root, env, pagePath(id, Boolean(res.closed)), res.text.replace(/\n*$/, '\n'));
    return res.value;
  }, {author: who}).result;
}
function add(root, id, who, kind, text = '', facts = {}, {meta = {}, ask = () => {}, stamp = '', late = false, took = -1} = {}) {
  return changePage(root, id, `${id}: ${kind} by ${who}`, who, page => {
    if (!page) fail(`no job ${id}`);
    const s = standing(page), at = stamp || utc(), opens = kind === 'given', moved = SAID.includes(kind) && s.worker && (!same(who, s.worker) || (took >= 0 && page.log.findLastIndex(e => e.kind === 'taken') > took));
    if (page.closed && !opens && !['closed', ...SAID, 'yes', 'no', 'seen'].includes(kind)) fail(`${id} is closed${whyClosed(page)}. Nothing was written. To begin it again: recollector job give ${id} --to <who>`);
    ask(page);
    if (stamp && page.log.some(e => e.stamp === stamp && same(e.who, who) && one(e.text).endsWith(one(text)) && (e.kind === kind || isFormer(e)))) return {skip: true, value: {news: s.news, at, page, moved: '', closed: page.closed}};
    const body = page.text.replace(/\n*$/, '\n\n'), changed = Object.keys(meta).length ? writeHead({...page.meta, ...meta}) + body.slice(body.indexOf('\n---', 3) + 4) : body;
    const line = moved && !page.closed ? entry(who, 'told', `(${who}${BEFORE}${same(who, s.worker) ? ', in another checkout' : ''}.) ${text}${facts.commit?.sha ? `\nTheir work: ${facts.commit.branch} ${facts.commit.sha}${facts.commit.pushed ? '' : ', not pushed'}` : ''}`, {}, at)
      : entry(who, kind, text, {...facts, ...(OWN.includes(kind) && !late && facts.read === undefined ? {read: page.log.length} : {})}, at);
    return {text: changed + line, closed: kind === 'closed' || (page.closed && !opens), value: {news: s.news, at, page, moved: moved && !page.closed ? s.worker : '', closed: page.closed}};
  });
}
const whyClosed = page => { const e = last(page.log, 'closed'); return e && one(e.text) ? `: ${one(e.text)}` : ''; };

const unsentDir = root => gitStateFile(root, 'recollector-job-unsent'), readJson = (file, or) => { try { return JSON.parse(readFileSync(file, 'utf8')); } catch { return or; } };
const alive = pid => { try { process.kill(pid, 0); return true; } catch (err) { return err.code === 'EPERM'; } };
const unsent = root => (existsSync(unsentDir(root)) ? readdirSync(unsentDir(root)).filter(f => f.endsWith('.json')).sort().map(f => ({...readJson(join(unsentDir(root), f), {}), file: join(unsentDir(root), f), by: Number(f.split('-')[1])})).filter(k => k.id && (k.by === process.pid || !alive(k.by))) : []);
function send(root, id, who, kind, text, facts, options = {}) {
  const stamp = utc(), file = join(unsentDir(root), `${Date.now()}-${process.pid}-${randomUUID().slice(0, 8)}.json`);
  mkdirSync(unsentDir(root), {recursive: true});
  writeFileSync(file, JSON.stringify({id, who, kind, text, facts, stamp, took: options.took ?? -1, meta: options.meta || {}}));
  try { const res = add(root, id, who, kind, text, facts, {...options, stamp}); rmSync(file, {force: true}); return res; } catch (err) {
    if (!err.unreached) { rmSync(file, {force: true}); throw err; }
    const why = /denied|declined|protected|not allowed|forbidden|40[13]|read.only/i.exec(err.message);
    console.log(`NOT SENT YET: origin ${why ? `refused it (${clip(one(err.message), 200)})` : 'does not answer'}. It is kept here and goes out with the next job command that reaches it.`);
    process.exitCode = 1;
    return null;
  }
}
function sendKept(root) {
  for (const k of unsent(root)) {
    try { add(root, k.id, k.who, k.kind, k.text, k.facts, {stamp: k.stamp, took: k.took, meta: k.meta, late: true}); console.log(`sent what was kept: ${k.kind} on ${k.id}, "${clip(k.text, 80)}"`); } catch (err) {
      if (err.unreached) return;
      console.log(`NOT TAKEN by ${k.id}: ${err.message}\n  It said: ${k.text}`);
    }
    rmSync(k.file, {force: true});
  }
}
const unsentLine = root => { const kept = unsent(root); return kept.length ? [`NOT SENT YET (${kept.length}): ${kept.map(k => `${k.kind} on ${k.id}, "${clip(k.text, 60)}"`).join('; ')}`] : []; };


export function standing(job) {
  const given = last(job.log, 'given'), since = job.log.slice(job.log.indexOf(given) + 1), worker = last(since, 'taken')?.who || job.meta.to || '';
  const own = since.slice(since.findLastIndex(e => e.kind === 'taken' && !same(e.who, worker)) + 1).filter(e => OWN.includes(e.kind) && same(e.who, worker));
  const read = Math.max(0, ...own.map(e => Number(e.read) || 0)), news = job.log.filter((e, i) => i >= read && i > job.log.indexOf(given) && isTold(e));
  const asked = job.log.filter((e, i) => e.kind === 'needs' && !same(e.text, 'none') && !job.log.slice(i + 1).some(x => (x.kind === 'answer' && i < (Number(x.read) || Infinity)) || (x.kind === 'needs' && same(x.text, 'none') && same(x.who, e.who))));
  const done = last(own, 'done') || null, spoke = own.findLast(e => SAID.includes(e.kind)), paused = last(since, 'paused', 'resumed'), reported = job.log.findLast(e => e.commit) || null;
  const commit = done?.commit ? done : reported && (!done || reported.at >= (given?.at || 0)) ? reported : null, sameWork = (a, b) => Boolean(a && b) && (a.startsWith(b) || b.startsWith(a));
  const no = job.log.findLast((e, i) => e.kind === 'no' && !job.log.slice(i + 1).some(x => (x.kind === 'yes' && sameWork(x.reads, e.reads) && same(x.who, e.who)) || (SAID.includes(x.kind) && x.commit && !sameWork(x.commit, e.reads)))) || null;
  const heard = done ? job.log.findLastIndex(e => e.kind === 'answer' || (e.kind === 'told' && !isFormer(e))) : 0, after = done ? job.log.slice(Math.max(job.log.indexOf(done), heard) + 1).filter(e => e.text && !same(e.text, 'none') && (SAID.includes(e.kind) || e.kind === 'yes' || isFormer(e))) : [];
  return {
    after, given, worker, taken: own.length > 0, news, spoke, commit, asked, done, no, yes: job.log.filter(e => e.kind === 'yes' && commit && sameWork(e.reads, commit.commit)),
    waits: !done && spoke?.kind === 'waits' ? spoke : null, paused: paused?.kind === 'paused' ? paused : null,
    branch: job.log.findLast(e => e.branch && e.branch !== '-')?.branch || job.meta.branch || '', start: one(job.meta.start).split(' ').at(-1),
  };
}
const outHere = (root, h, job, sha) => outOn(root, h.ref, sha, {start: standing(job).start, parts: job.log.filter(e => e.commit).map(e => ({commit: e.commit, base: e.base || ''}))});
function workBefore(job, who, all = false) {
  const dead = c => job.log.some(e => (e.kind === 'no' && (c.startsWith(e.reads) || e.reads?.startsWith(c))) || parseList(e.replaces).some(x => c.startsWith(x) || x.startsWith(c)));
  const newest = job.log.findLastIndex(e => e.kind === 'given' || e.kind === 'taken'), turns = new Map();
  job.log.forEach((e, i) => { if (SAID.includes(e.kind) && e.commit && (all || i < newest || !same(e.who, who))) turns.set(`${job.log.slice(0, i).findLastIndex(x => x.kind === 'given' || x.kind === 'taken')} ${one(e.who).toLowerCase()}`, e); });
  return [...new Map([...turns.values()].map(e => [e.commit, e])).values()].filter(e => !dead(e.commit));
}
function notOut(root, cfg, job, jobs, before, now = null) {
  const held = (e, by) => Boolean(by) && by !== e && (by.commit === e.commit || (known(root, by.commit) && known(root, e.commit) && carries(root, by.commit, e.commit)));
  return before.filter((e, i) => !held(e, now) && !before.slice(i + 1).some(x => held(e, x)) && !whoHolds(root, cfg, job, e.commit, jobs)?.home.length);
}
const leftBehind = (root, es) => es.map(e => `${e.branch} ${e.commit}, which ${e.who} made for it before, ${known(root, e.commit) ? 'is not out' : 'was never here, so nobody can tell whether it is out'}`).join('. ');
function whoHolds(root, cfg, job, sha, jobs) {
  if (!known(root, sha)) return null;
  const own = standing(job).branch, names = new Set(homeNames(root, cfg)), homes = homesOf(root, cfg).map(h => ({...h, has: outHere(root, h, job, sha)})).filter(h => h.has), out = homes.filter(h => !h.has.back);
  const others = out.length ? [] : [...new Set(jobs.filter(j => !j.closed && j.id !== job.id && !standing(j).done).map(j => standing(j).branch).filter(b => b && b !== own && !names.has(b)))].map(name => ({name, ref: localRef(root, REMOTE, name)})).filter(x => x.ref);
  return {home: out.map(h => h.name), at: out[0]?.has.commit || '', back: homes.filter(h => h.has.back).map(h => h.name), others: others.filter(o => { const x = outHere(root, o, job, sha); return x && !x.back; }).map(o => o.name)};
}
function replacedIn(root, cfg, job) {
  for (const e of job.log.filter(x => x.replaces)) {
    for (const old of parseList(e.replaces).filter(o => known(root, o))) {
      const still = homesOf(root, cfg).filter(h => { const x = has(root, h.ref, old) && outOn(root, h.ref, old); return x && !x.back && !(e.commit && known(root, e.commit) && outOn(root, h.ref, e.commit)); }).map(h => h.name);
      if (still.length) return {at: e.at, old, on: still.join(', '), commit: e.commit};
    }
  }
  return null;
}
const jobsOwn = id => new RegExp(`(?:^|/)${id}$`), branchOf = (job, heads) => standing(job).branch || (heads && [...heads.keys()].find(b => jobsOwn(job.id).test(b))) || '';

function fetchBranches(root, cfg, jobs) {
  const heads = headsOf(root);
  if (!heads) return null;
  const want = [...new Set([...jobs.filter(j => !j.closed).flatMap(j => [branchOf(j, heads), ...workBefore(j, standing(j).worker).map(e => e.branch)]), ...homeNames(root, cfg)])].filter(b => heads.has(b) && gitOut(root, ['rev-parse', '-q', '--verify', `refs/remotes/${REMOTE}/${b}`]).trim() !== heads.get(b));
  for (const h of homesOf(root, cfg)) { const [, , remote] = h.ref.split('/'); if (h.ref.startsWith('refs/remotes/') && remote !== REMOTE) askRemote(root, ['fetch', '-q', remote, `+refs/heads/${h.name.slice(remote.length + 1)}:${h.ref}`], 10000); }
  if (want.length) tryGit(root, ['fetch', '-q', REMOTE, ...want.map(b => `+refs/heads/${b}:refs/remotes/${REMOTE}/${b}`)], {timeout: 180000});
  return heads;
}

const saidSince = job => job.log.slice(job.log.indexOf(last(job.log, 'closed')) + 1).filter(e => SAID.includes(e.kind) || e.kind === 'no' || (e.kind === 'yes' && e.text));
const RANK = ['NOT TAKEN', 'NEEDS YOU', 'REPLACED, STILL IN A RELEASE', 'TOLD, NOT SEEN', 'LOOK NOW', 'LATE', 'A NO STANDS', 'SAID AFTER CLOSING', 'SAID AFTER DONE', 'DONE, NOBODY READ IT', 'DONE, NOT LANDED', 'QUIET', 'CAN GO ON', 'DONE', 'GIVEN', 'AT WORK', 'WAITS', 'PAUSED', 'OUT'];
const YOURS = new Set(RANK.slice(0, 11));
export function jobStates(root, cfg, jobs, {now = Date.now(), heads = null} = {}) {
  const nowZ = nowInZone(cfg), byId = new Map(jobs.map(j => [j.id, j])), until = e => (e.until ? stampMs(e.until, cfg, nowZ) : 0);
  const over = id => { const j = byId.get(id); return !j ? 1 : standing(j).done?.at || (j.closed ? last(j.log, 'closed')?.at || 1 : 0); };
  const afterClosing = jobs.filter(j => j.closed).map(job => ({job, s: standing(job), es: saidSince(job)})).filter(x => x.es.length)
    .map(({job, s, es}) => ({job, s: {...s, worker: es.at(-1).who}, life: es.at(-1).at, state: 'SAID AFTER CLOSING', since: es.at(-1).at, more: `${es.map(e => clip(one(e.text), 140)).join(' / ')}${es.at(-1).commit && es.at(-1).commit !== s.commit?.commit ? ` | ${es.at(-1).branch} ${es.at(-1).commit}` : ''}. recollector jobs close ${job.id} puts it away`}));
  return [...afterClosing, ...jobs.filter(j => !j.closed).map(job => {
    const s = standing(job), branch = branchOf(job, heads), ref = branch && localRef(root, REMOTE, branch), pushed = ref ? Number(gitOut(root, ['log', '-1', '--format=%ct', ref])) * 1000 : 0;
    const life = Math.max(s.given?.at || 0, ...job.log.filter(e => OWN.includes(e.kind) && same(e.who, s.worker)).map(e => e.at), s.taken && pushed <= now ? pushed : 0), quiet = now - life, reply = s.spoke?.kind === 'needs' && !same(s.spoke.text, 'none') && last(job.log, 'answer'), said = reply ? `you answered${s.news.includes(reply) ? ', not heard yet' : ', they heard it'}: ${clip(one(reply.text.replace(/^(?:You asked: [^\n]*\n)+/, '')), 100)}` : clip(one(s.spoke?.text), 120);
    const after = parseList(job.meta.after), waits = after.filter(id => !over(id)), free = Math.max(s.given?.at || 0, ...(waits.length ? [] : after.map(over))), by = job.meta.by ? stampMs(job.meta.by, cfg, nowZ) : 0, wake = job.meta.wake ? `wake it: ${job.meta.wake}` : '';
    const dropped = after.filter(id => byId.get(id)?.closed && !standing(byId.get(id)).done), went = `${after.join(', ')} ${dropped.length ? `closed without being done (${dropped.join(', ')}${whyClosed(byId.get(dropped[0]))})` : 'done'}`;
    const is = (state, since, more = '') => ({job, s, life, state, since, more}), gone = replacedIn(root, cfg, job);
    if (s.asked.length) return is('NEEDS YOU', s.asked[0].at, s.asked.map(e => clip(one(e.text), 160)).join(' / '));
    if (gone) return is('REPLACED, STILL IN A RELEASE', gone.at, `${gone.old} is on ${gone.on}, ${gone.commit ? `take ${gone.commit}` : 'see its page'}`);
    if (s.no) return is('A NO STANDS', s.no.at, `to ${s.no.reads} from ${s.no.who}: ${clip(one(s.no.text), 140)}`);
    if (s.done) {
      const words = s.after.map(e => `${same(e.who, s.worker) ? '' : `${e.who}${e.kind === 'yes' ? ' says yes' : ''}: `}${clip(one(isFormer(e) ? e.text.replace(/^\([^)]*\) /, '') : e.text), 160)}`).join(' / ');
      const where = s.commit ? whoHolds(root, cfg, job, s.commit.commit, jobs) : null, behind = where?.home.length || !s.commit ? notOut(root, cfg, job, jobs, workBefore(job, s.worker), s.commit) : [], what = `${s.commit ? `${s.commit.branch} ${s.commit.commit}${s.commit.beside ? `, not in it: ${s.commit.beside}` : ''}` : 'nothing was to be committed'}${words ? `, since then: ${words}` : ''}`;
      if (behind.length) return is('DONE, NOT LANDED', s.done.at, `${leftBehind(root, behind)}. When ${s.commit ? s.commit.commit : 'the job'} takes its place, close it with a why${words ? `. Since then: ${words}` : ''}`);
      if (words && (where?.home.length || !s.commit)) return is('SAID AFTER DONE', s.after.at(-1).at, `${words}. ${where ? `It is on ${where.home.join(', ')}. ` : ''}recollector job tell answers it, jobs close ${job.id} "<why>" puts it away`);
      if (where?.home.length) return is('OUT', s.done.at, `on ${where.home.join(', ')}`);
      if (cfg.raw?.jobs?.reader === true && s.commit && !s.yes.length) return is('DONE, NOBODY READ IT', s.done.at, what);
      if (where?.others.length) return is('DONE', s.done.at, `on ${where.others.join(', ')}, which is still at work`);
      if (!s.commit) return is('DONE', s.done.at, what);
      const lost = where?.back.length ? `, not all of it is on ${where.back.join(', ')} any more` : !where && !heads ? ', not looked up here yet (recollector jobs does)' : heads && !heads.has(branch) ? (where ? ', its branch is gone from origin' : ', its branch is gone from origin and its commit was never here, so nobody can tell whether it is out') : ref && !(where && has(root, ref, s.commit.commit)) ? ', and its branch was pushed anew without it' : '';
      return is('DONE, NOT LANDED', s.done.at, `${what}${lost}`);
    }
    if (s.paused) return until(s.paused) && now > until(s.paused) ? is('CAN GO ON', until(s.paused), 'its pause is over: recollector jobs resume') : is('PAUSED', s.paused.at, s.paused.until ? `until ${s.paused.until}` : '');
    if (!s.taken && waits.length) return is('WAITS', s.given?.at, `for ${waits.join(', ')}`);
    if (!s.taken && now - free >= NOT_TAKEN) return is('NOT TAKEN', free, `${after.length ? `${went}. ` : ''}${wake || 'start it again, or give it to another'}`);
    if (s.news.length && now - s.news[0].at >= NOT_SEEN && quiet >= NOT_SEEN) return is('TOLD, NOT SEEN', s.news[0].at, wake || clip(one(s.news[0].text), 100));
    if (s.waits && until(s.waits) && now > until(s.waits)) return is('LOOK NOW', until(s.waits), `it waited for: ${clip(one(s.waits.text), 120)}`);
    if (by && now > by) return is('LATE', by, said);
    if (s.taken && waits.length) return is('WAITS', life, `for ${waits.join(', ')}`);
    if (s.waits && (s.waits.until || quiet < 12 * QUIET)) return is('WAITS', s.waits.at, `for ${clip(one(s.waits.text), 110)}${s.waits.until ? ` until ${s.waits.until}` : ''}`);
    if (!s.taken) return after.length ? is('CAN GO ON', free, went) : is('GIVEN', s.given?.at, 'not taken yet');
    return quiet >= QUIET ? is('QUIET', life, `${said}${branch ? '' : `${said ? ', ' : ''}no branch is known for it, so what it pushes is not seen`}`) : is('AT WORK', life, said || 'taken');
  })].sort((a, b) => RANK.indexOf(a.state) - RANK.indexOf(b.state) || a.since - b.since);
}
const jobLine = (x, now) => `- ${x.state}, ${formatAge(now - x.since)}: ${x.s.worker || 'nobody'} | ${clip(x.job.meta.title, 80)}${x.job.meta.by ? ` | by ${x.job.meta.by}` : ''}${x.more ? ` | ${x.more}` : ''} [${x.job.id}]`;
const needs = n => `${n} need${n === 1 ? 's' : ''} you`;

export function jobBoardTop(root, cfg, {max = 5} = {}) {
  if (!localRef(root, REMOTE, JOBS_BRANCH)) return [];
  const jobs = loadJobs(root, {timeout: 4000}), open = jobs.filter(j => !j.closed);
  if (!open.length) return [];
  const now = Date.now(), yours = jobStates(root, cfg, jobs, {now}).filter(x => YOURS.has(x.state));
  return yours.length ? [`JOBS THAT NEED YOU (${yours.length} of ${open.length} open: recollector jobs):`, ...yours.slice(0, max).map(x => jobLine(x, now)), ...(yours.length > max ? [`  + ${yours.length - max} more`] : [])] : [`JOBS: ${open.length} open, none needs you (recollector jobs)`];
}
export function jobLife(root) {
  const at = new Map();
  for (const j of loadJobs(root, {fetch: false})) if (!j.closed && j.meta.item && standing(j).taken) at.set(j.meta.item, Math.max(at.get(j.meta.item) || 0, j.log.at(-1).at));
  return at;
}


const mineFile = root => gitStateFile(root, 'recollector-job');
const allMine = root => { const m = readJson(mineFile(root), null); return m?.jobs ? m : {id: '', jobs: {}}; };
const readMine = (root, id = '') => { const m = allMine(root), e = m.jobs[id || m.id]; return e ? {id: id || m.id, ...e} : null; };
function writeMine(root, id, change) {
  const m = allMine(root);
  mkdirSync(dirname(mineFile(root)), {recursive: true});
  writeFileSync(mineFile(root), `${JSON.stringify({id, jobs: {...m.jobs, [id]: {...m.jobs[id], ...change}}})}\n`);
}
const toldText = e => (['yes', 'no'].includes(e.kind) ? [`A ${e.kind.toUpperCase()} to ${e.reads} from ${e.who}:`, e.text] : e.kind === 'resumed' ? [`GO ON where you were, says ${e.who}.`] : e.kind === 'paused' ? [`PAUSED by ${e.who}${e.until ? ` until ${e.until}` : ''}. Push what you have now, and stop.`]
  : [`${e.kind === 'answer' ? 'ANSWERED' : 'TOLD YOU'} ${e.stamp.slice(11, 16)} UTC, by ${e.who}:`, e.text]).filter(Boolean).join('\n');
const showTold = news => news.map(toldText);
const ownAddress = () => process.env.RECOLLECTOR_WAKE || process.env.CLAUDE_CODE_REMOTE_SESSION_ID || process.env.CODEX_SESSION_ID || '';
const whoAmI = (root, cfg, flags) => one(optionText(flags.as) || process.env.RECOLLECTOR_WHO || cfg.raw?.jobs?.lead || gitOut(root, ['config', 'user.name']).trim() || 'the lead');
const ANEW = 'you, given anew';
function wentTo(job, mine) {
  const i = mine ? mine.n : -1;
  const next = i < 0 ? null : job.log.slice(i + 1).findLast(e => e.kind === 'taken' || e.kind === 'given');
  return !next ? '' : next.kind === 'given' && same(job.meta.to, mine.who) ? ANEW : next.kind === 'taken' && same(next.who, mine.who) ? `${next.who} on another machine` : job.meta.to;
}
const movedText = (job, other) => (other === ANEW ? `${job.id} WAS GIVEN TO YOU ANEW. Read it: recollector job take ${job.id}` : `${job.id} WENT TO ${other} after you took it. Push what you have, say it once with recollector job say, and stop.`);

function findJob(jobs, name) {
  const open = jobs.filter(j => !j.closed), id = one(name), hit = open.find(j => j.id === id) || jobs.find(j => j.id === id);
  if (hit) return hit;
  const near = open.filter(j => j.id.startsWith(id) || same(j.meta.to, id)), now = near.filter(j => { const s = standing(j); return s.taken && !s.done && !s.paused; });
  if (id && (near.length === 1 || now.length === 1)) return now[0] || near[0];
  return fail(id && near.length ? `"${id}" fits ${near.length} jobs: ${near.map(j => j.id).join(', ')}` : `${oldLine(jobs).map(l => `${l} `).join('')}no open job "${id}": recollector jobs lists them`);
}
function when(flag, value, cfg) {
  const now = nowInZone(cfg);
  let due = '';
  try { due = parseDue(optionText(value), now, cfg); } catch (err) { fail(err.message.replace('--due', `--${flag}`)); }
  if (!due || stampMs(due, cfg, now) > now.epochMs) return due;
  if (/^\d{1,2}:\d{2}$/.test(optionText(value))) return nowInZone(cfg, new Date(stampMs(due, cfg, now) + 24 * HOUR)).stamp;
  return fail(`--${flag} ${value} is over already`);
}

const MADE = /^(?:commit|cherry-pick|am|revert)\b|\((?:pick|continue|squash|fixup|reword|edit)\)|Merge made by/;
function commitHere(root, cfg, flags, job, mine, jobs = [], note = () => {}) {
  const wanted = optionText(flags.commit), full = ref => gitOut(root, ['rev-parse', '-q', '--verify', `${ref}^{commit}`]).trim();
  if (wanted === 'none') return 'none';
  if (wanted && !full(wanted)) fail(`no commit ${wanted} here`);
  const homes = homeNames(root, cfg), head = full('HEAD'), current = gitOut(root, ['rev-parse', '--abbrev-ref', 'HEAD']).trim().replace(/^HEAD$/, '');
  const holding = sha => gitOut(root, ['for-each-ref', '--contains', sha, '--format=%(refname:short)', 'refs/heads', `refs/remotes/${REMOTE}`]).split('\n').filter(b => b && b !== REMOTE && b !== `${REMOTE}/HEAD`);
  let sha = wanted ? full(wanted) : '';
  const since = Math.floor((mine?.since || 0) / 1000) * 1000, out = h => homesOf(root, cfg).some(x => has(root, x.ref, h)), named = h => `${h.slice(0, 12)} (${holding(h)[0] || 'on no branch'})`;
  let made = [], reported = [];
  if (mine) {
    const top = gitOut(root, ['rev-parse', '--show-toplevel']).trim(), trees = lines(tryGit(root, ['worktree', 'list', '--porcelain'])).filter(l => l.startsWith('worktree ')).map(l => l.slice(9)).filter(dir => { const own = dir === top ? null : allMine(dir).jobs; return !own || !Object.keys(own).length || same(own[job.id]?.who, mine.who); }), all = [];
    for (const dir of trees.length ? trees : [root]) for (const l of lines(tryGit(dir, ['log', '-g', '-n', '300', '--date=unix', '--format=%H%x09%gd%x09%gs', 'HEAD']))) { const [h, at, how] = l.split('\t'), ms = Number(/\{(\d+)\}/.exec(at)?.[1]) * 1000; if (MADE.test(how || '') && ms >= since) all.push({h, ms}); }
    const others = Object.keys(allMine(root).jobs).filter(id => id !== job.id).map(jobsOwn);
    reported = jobs.filter(j => j.id !== job.id).flatMap(j => j.log.filter(e => e.commit && SAID.includes(e.kind)).map(e => e.commit)).filter(c => known(root, c));
    made = [...new Set(all.sort((a, b) => b.ms - a.ms).map(x => x.h))].filter(h => !reported.some(c => has(root, c, h))).filter(h => { const on = holding(h); return on.length ? !on.every(b => others.some(o => o.test(b))) : h === head; });
  }
  const here = made.find(h => has(root, head, h));
  if (!sha && here) sha = homes.includes(current) ? here : head;
  else if (!sha && made.length) sha = made[0];
  const apart = sha ? made.filter(h => h !== sha && !has(root, h, sha) && !carries(root, sha, h) && !reported.some(c => carries(root, c, h)) && !homesOf(root, cfg).some(x => { const o = outOn(root, x.ref, h); return o && !o.back; })) : [], tips = apart.filter(h => !apart.some(x => x !== h && has(root, x, h)));
  if (tips.length && !wanted && flags.done !== undefined) fail(`not reported as done: there is new work on more than one branch, ${[sha, ...tips].map(named).join(' and ')}. Say which: --commit <sha>. What is not in it: bring it in, or say it is not needed`);
  if (tips.length && !wanted && !here) { note(`NO COMMIT IS ON THIS REPORT: there is new work on more than one branch, ${[sha, ...tips].map(named).join(' and ')}. Name one: --commit <sha>`); return 'none'; }
  if (tips.length && wanted) note(`NOT IN IT: new work of yours in ${tips.map(named).join(' and ')}. When it belongs to the job, bring it in and say it again.`);
  if (!sha && head && current && !homes.includes(current) && (current === standing(job).branch || jobsOwn(job.id).test(current)) && Number(gitOut(root, ['log', '-1', '--format=%ct', head])) * 1000 >= since && !homesOf(root, cfg).some(h => has(root, h.ref, head))) sha = head;
  if (!sha) return 'none';
  const local = holding(sha), branch = optionText(flags.branch) || (current && has(root, 'HEAD', sha) ? current : '') || local.find(b => !b.startsWith(`${REMOTE}/`) && !homes.includes(b)) || local[0]?.replace(`${REMOTE}/`, '') || '';
  const heads = hasGitRemote(root, REMOTE) ? headsOf(root) : new Map([[branch, sha]]);
  const holds = heads ? [...heads].filter(([b, h]) => h === sha || (known(root, h) && (b === branch || local.includes(`${REMOTE}/${b}`)) && has(root, h, sha))).map(([b]) => b) : [], outBranch = optionText(flags.branch) || holds.includes(branch) || !holds.length ? branch : holds.find(b => jobsOwn(job.id).test(b)) || holds.find(b => !homes.includes(b)) || holds[0];
  const elsewhere = lines(tryGit(root, ['for-each-ref', '--contains', sha, '--format=%(refname)', 'refs/remotes'])).some(x => !x.startsWith(`refs/remotes/${REMOTE}/`));
  const pushed = elsewhere || (heads ? holds.length > 0 : local.some(b => b.startsWith(`${REMOTE}/`)));
  const home = homesOf(root, cfg)[0], own = made.filter(h => has(root, sha, h)), base = !home ? '' : !out(sha) ? gitOut(root, ['merge-base', home.ref, sha]) : own.length ? gitOut(root, ['rev-parse', '-q', '--verify', `${own.reduce((a, b) => (has(root, a, b) ? b : a))}^`]) : '';
  return {sha: sha.slice(0, 12), branch: outBranch, pushed, base: base.trim().slice(0, 12), beside: wanted ? tips.map(named).join(', ') : ''};
}
function leftHere(root, since) {
  const all = lines(tryGit(root, ['status', '--porcelain'])), names = l => l.map(x => x.slice(3)).slice(0, 3).join(', ') + (l.length > 3 ? `, ${l.length - 3} more` : ''), stray = all.filter(l => l.startsWith('??')), stash = lines(tryGit(root, ['stash', 'list', '--date=unix'])).filter(l => Number(/\{(\d+)\}/.exec(l)?.[1]) * 1000 >= since);
  return {open: all.filter(l => !l.startsWith('??')), names, stray, stash};
}

const report = id => [
  `REPORT after each finished piece, in one line. Your newest commit is added by itself, and each report shows you what you were told since.${process.env.npm_command === 'exec' ? ' Here `recollector` is `npx recollector`:' : ''}`,
  '  recollector job say "<what stands now>"',
  '  recollector job say --needs "<the question only the lead can answer>"',
  '  recollector job say --waits "<a run, a build>" --until 21:50            when a machine works and you do not',
  '  recollector job say --done "<what it does now, and how you know>"      once everything is pushed. --replaces <commit> names the one it takes the place of',
  `  recollector job                                                        your job and what is new (${id})`,
];
const factsOf = e => `${e.commit ? ` | ${e.branch} ${e.commit}${e.unpushed ? ' not pushed' : ''}` : ''}${e.reads ? ` | to ${e.reads}` : ''}${e.beside ? ` | not in it: ${e.beside}` : ''}${e.replaces ? ` | in place of ${e.replaces}` : ''}${e.until ? ` | until ${e.until}` : ''}`;
const logLine = e => `${e.stamp.slice(0, 16)} UTC | ${e.who} | ${e.kind}${factsOf(e)}${e.text ? ` | ${e.text}` : ''}`;
function showJob(job, {whole = true} = {}) {
  const m = job.meta, out = [`YOUR JOB: ${m.title} [${job.id}]`, `Given by ${m['given by']}${m.by ? `. By ${m.by}` : ''}${m.after ? `. After ${m.after}` : ''}`];
  if (!whole) return out;
  if (m.start) out.push(`Start from: ${m.start}, on a branch ${m.branch || `task/${job.id}, or any other that ends in /${job.id}, so that what you push is seen`}`);
  const {no} = standing(job), said = job.log.filter(e => SAID.includes(e.kind)), told = job.log.filter(e => isTold(e) && (e.kind !== 'no' || e === no)), more = Math.max(said.length, told.length) > 10;
  const anew = job.log.filter(e => e.kind === 'given').slice(1).map(e => [`GIVEN ANEW ${e.stamp.slice(0, 16)} UTC by ${e.who}, ${e.text}`, '']).flat();
  return [...out, '', job.brief, '', ...anew, ...(more ? [`(The last ten of each. All of them: recollector jobs ${job.id})`] : []), ...(said.length ? ['SO FAR:', ...said.slice(-10).map(logLine), ''] : []), ...showTold(told.slice(-10))];
}

function cmdTake(root, cfg, flags, [name]) {
  if (!name) fail('usage: recollector job take <job>');
  const jobs = loadJobs(root), job = findJob(jobs, name), mine = readMine(root, job.id), wake = optionText(flags.wake) || ownAddress(), who = one(optionText(flags.as) || job.meta.to || 'an agent');
  const {at, page} = add(root, job.id, who, 'taken', '', {}, {meta: {...(wake ? {wake} : {}), ...(optionText(flags.as) ? {to: who} : {})}, ask: now => {
    if (now.closed) fail(`${job.id} is closed${whyClosed(now)}`);
    const by = last(now.log.slice(now.log.indexOf(last(now.log, 'given'))), 'taken'), heard = Date.now() - Math.max(...now.log.map(e => (OWN.includes(e.kind) ? e.at : 0)));
    if (!by || flags.over === true || heard >= QUIET || (mine && mine.n === now.log.indexOf(by))) return;
    fail(`${job.id} was taken by ${by.who}${now.meta.wake ? ` at ${now.meta.wake}` : ''}, last heard ${formatAge(heard)} ago. Two on one job write over each other. If that one is gone, or it is you on a new machine: recollector job take ${job.id} --over`);
  }});
  writeMine(root, job.id, {who, at, n: page.log.length, since: mine && same(mine.who, who) && page.log.findLastIndex(e => e.kind === 'given') <= mine.n ? mine.since : Date.now(), gone: ''});
  const before = notOut(root, cfg, page, jobs, workBefore(page, who, !(mine && mine.n === page.log.findLastIndex(e => e.kind === 'taken'))));
  console.log([...showJob(page), ...before.map(e => `DONE ON IT BEFORE, by ${e.who}: ${e.branch} ${e.commit}. Begin from it. When yours takes its place, say so with --replaces ${e.commit}`), '', ...report(job.id)].join('\n'));
}

function cmdSay(root, cfg, flags, words) {
  const verdict = ['yes', 'no'].find(k => flags[k] !== undefined), kinds = ['done', 'needs', 'waits'].filter(k => flags[k] !== undefined), jobs = loadJobs(root);
  const parts = [optionText(flags[verdict || kinds[0]]), ...words].filter(Boolean), spot = flags.job === undefined && parts.length === (verdict === 'no' ? 3 : 2) ? parts.findIndex(p => jobs.some(j => !j.closed && j.id === p)) : -1, named = spot < 0 ? '' : parts.splice(spot, 1)[0];
  if (verdict) return sayVerdict(root, cfg, {...flags, [verdict]: parts[0] || true, ...(named ? {job: named} : {})}, jobs, verdict, readMine(root), parts.slice(1));
  if (kinds.length > 1) fail(`one at a time: ${kinds.map(k => `recollector job say --${k} "..."`).join(', then ')}`);
  const name = optionText(flags.job) || named || readMine(root)?.id, kind = kinds[0] || 'says';
  if (!name) fail('no job was taken here: recollector job take <job>, or name it with --job <job>');
  const text = parts.join(' ').trim();
  if (!text || jobs.some(j => !j.closed && j.id === text)) fail(`say it in one line: recollector job say ${kind === 'says' ? '' : `--${kind} `}"<text>"${text ? ` --job ${text}` : ''}`);
  const job = findJob(jobs, name), mine = readMine(root, job.id), who = one(optionText(flags.as) || mine?.who || readMine(root)?.who);
  if (!who) fail(`who says it? Take the job first (recollector job take ${job.id}), or add --as <name>`);
  if (kind === 'done' && mine && !optionText(flags.as) && !job.closed && wentTo(job, mine) === ANEW) fail(`not reported as done: ${movedText(job, ANEW)}`);
  const notes = [], commit = commitHere(root, cfg, flags, job, mine, jobs, l => notes.push(l)), at = commit === 'none' ? null : commit, left = kind === 'done' && !optionText(flags.commit) ? leftHere(root, mine?.since || 0) : null;
  if (kind === 'done' && !job.closed && same(who, standing(job).worker)) {
    if (!at && optionText(flags.commit) !== 'none') fail('not reported as done: no commit of yours is seen here since the job was given. Commit and push, or name it with --commit <sha>. When nothing was to be committed: --commit none');
    if (at && !at.pushed) fail(`not reported as done: ${at.branch || 'the commit'} ${at.sha} is only on this machine. Push it, then say it again (or --commit none, when nothing was to be committed).`);
    const inner = at && lines(tryGit(root, ['diff', '--raw', '--no-abbrev', standing(job).start || `${at.sha}^`, at.sha])).map(l => /^:\d+ 160000 \S+ ([0-9a-f]{40,64}) \S\t(.+)$/.exec(l)).filter(Boolean).find(([, sub, path]) => existsSync(join(root, path, '.git')) && tryGit(join(root, path), ['cat-file', '-e', sub]).ok && !gitOut(join(root, path), ['branch', '-r', '--contains', sub]).trim());
    if (inner) fail(`not reported as done: the submodule ${inner[2]} stands at ${inner[1].slice(0, 12)}, which is only on this machine. Push it, then say it again.`);
    if (left?.open.length) fail(`not reported as done: ${left.open.length} changed file${left.open.length === 1 ? ' is' : 's are'} in no commit (${left.names(left.open)}). Commit and push, then say it again. When they do not belong to it, name the commit: --commit ${at.sha}`);
  }
  const sent = send(root, job.id, who, kind, text, {commit, until: flags.until !== undefined ? when('until', flags.until, cfg) : '', replaces: parseList(optionText(flags.replaces)).join(', ')}, {took: optionText(flags.as) ? -1 : mine?.n ?? -1});
  if (!sent) return;
  if (sent.moved) return console.log(`${job.id} WENT TO ${sent.moved}. What you said is on its page for them. Push what you have, and stop.`);
  if (sent.closed) return console.log(`${job.id} WAS CLOSED${whyClosed(sent.page)}. What you said is on its page and the lead sees it. Stop here.`);
  console.log(`${kind === 'done' ? 'done' : 'noted'} on ${job.id}${at ? ` with ${at.branch || 'commit'} ${at.sha}${at.pushed ? '' : ', NOT PUSHED: it is only on this machine'}` : kind === 'done' ? ', with no commit of its own' : ''}`);
  for (const l of notes) console.log(l);
  if (left?.stray.length) console.log(`NOT IN GIT: ${left.names(left.stray)}. What belongs to it: commit, push and say done again.`);
  if (left?.stash.length) console.log(`A STASH HOLDS WORK made since you took it (git stash list). What belongs to it: commit, push and say done again.`);
  const asked = kind === 'needs' ? [] : standing(sent.page).asked;
  if (asked.length) console.log(`Your question still stands: ${asked.map(e => `"${clip(one(e.text), 140)}"`).join(', ')} (recollector job say --needs none takes it back)`);
  const anew = mine && sent.page.log.filter((e, i) => e.kind === 'given' && i > mine.n);
  if (anew?.length) console.log([...anew.map(e => `GIVEN ANEW ${e.stamp.slice(0, 16)} UTC by ${e.who}, ${e.text}`), `Take it again so it counts as begun: recollector job take ${job.id}`].join('\n'));
  if (sent.news.length) console.log(showTold(sent.news).join('\n'));
  const over = id => { const j = jobs.find(x => x.id === id); return !j || j.closed || j.id === job.id || Boolean(standing(j).done); };
  const next = kind === 'done' && jobs.filter(j => !j.closed && j.id !== job.id && same(j.meta.to, who) && !standing(j).taken && !standing(j).paused && parseList(j.meta.after).every(over)).sort((a, b) => standing(a).given.at - standing(b).given.at)[0];
  if (next) console.log(`YOUR NEXT JOB: ${next.meta.title}. Take it now: recollector job take ${next.id}`);
}
function sayVerdict(root, cfg, flags, jobs, verdict, mine, words) {
  const sha = one(optionText(flags[verdict])), text = words.join(' ').trim(), who = one(optionText(flags.as) || mine?.who || whoAmI(root, cfg, flags));
  if (!/^[0-9a-f]{7,40}$/.test(sha)) fail(`which commit? recollector job say --${verdict} <commit>${verdict === 'no' ? ' "<why>"' : ''}`);
  if (verdict === 'no' && !text) fail(`a no needs its reason: recollector job say --no ${sha} "<why>"`);
  const job = optionText(flags.job) ? findJob(jobs, optionText(flags.job)) : [...jobs].sort((a, b) => b.closed - a.closed).findLast(j => j.log.some(e => e.commit && (e.commit.startsWith(sha) || sha.startsWith(e.commit))));
  if (!job) fail(`no job reported ${sha}. Name the job it belongs to: --job <job>`);
  if (job.log.some(e => SAID.includes(e.kind) && e.commit && (e.commit.startsWith(sha) || sha.startsWith(e.commit)) && same(e.who, who))) fail(`${who} made ${sha}: a yes or no comes from somebody who did not write it`);
  if (send(root, job.id, who, verdict, text, {reads: sha})) console.log(`${verdict} to ${sha} is on ${job.id} (${job.meta.to})${verdict === 'no' && job.meta.wake ? `. To wake them now: ${job.meta.wake}` : ''}`);
}
function cmdMine(root) {
  const mine = readMine(root);
  if (!mine) fail('usage: recollector job start "<what>" --to <who> | take <job> | tell <job> "<words>" | say "<line>". All open ones: recollector jobs');
  const jobs = loadJobs(root), job = findJob(jobs, mine.id), other = wentTo(job, mine), {news} = standing(job), held = unsentLine(root);
  if (job.closed) return console.log([`YOUR JOB ${job.id} WAS CLOSED${whyClosed(job)}`, ...held].join('\n'));
  if (other) return console.log([movedText(job, other), ...held].join('\n'));
  console.log([...oldLine(jobs), ...held, ...showJob(job, {whole: false}), ...(news.length ? showTold(news) : [jobs.old ? 'Nothing new is known here.' : 'Nothing new.']), '', ...report(job.id)].join('\n'));
  if (news.length && !jobs.old) add(root, job.id, mine.who, 'seen', '', {read: job.log.length});
}

const HOOK_CHARS = 3000;
export function jobHook(root, moment) {
  const mine = readMine(root);
  if (!mine || mine.gone) return [];
  const stamp = gitStateFile(root, 'recollector-job-asked'), asked = Number(readJson(stamp, 0));
  if (moment === 'result' && Date.now() - asked < 2 * MIN) return [];
  writeFileSync(stamp, String(Date.now()));
  const jobs = loadJobs(root, {timeout: 6000}), job = jobs.find(j => j.id === mine.id), other = job && !job.closed ? wentTo(job, mine) : '';
  if (jobs.old && !job) return [];
  if (!job || job.closed || other) {
    writeMine(root, mine.id, {gone: 'yes'});
    return [!job ? `YOUR JOB ${mine.id} IS NO LONGER THERE` : other ? `YOUR JOB ${movedText(job, other)}` : `YOUR JOB ${job.id} WAS CLOSED${whyClosed(job)}. A last word on it: recollector job say`];
  }
  const {news} = standing(job), shown = [];
  let room = HOOK_CHARS, all = true;
  for (const e of news) {
    const t = toldText(e);
    if (t.length > room) { all = false; shown.push(`${t.slice(0, Math.max(0, room - 200))}\n... NOT ALL OF IT. Read the rest now: recollector job`); break; }
    shown.push(t); room -= t.length;
  }
  const upTo = all ? job.log.length : job.log.indexOf(news[shown.length - 1]);
  if (shown.length > (all ? 0 : 1) && !jobs.old) try { add(root, job.id, mine.who, 'seen', '', {read: upTo}); } catch { return []; }
  return moment === 'start' ? [`YOUR JOB: ${job.meta.title} [${job.id}]. The whole of it: recollector job take ${job.id}`, ...shown] : shown;
}


const nearby = (title, jobs) => {
  const own = new Set([...textStems(title)].filter(t => t.length > 3 && !COMMON.has(t)));
  return jobs.filter(j => { const o = [...textStems(j.meta.title)].filter(t => own.has(t)); return o.length >= 2 && o.length >= Math.min(own.size, 6) / 2; });
};
const jobId = text => { const id = wholeSlug(text, 40); return !id || /^(?:pause|resume|close|all|none)$|^[0-9a-f]{7,40}$/.test(id) ? `job-${id || '1'}` : id; };

function briefOf(root, cfg, flags) {
  const cites = parseList(optionText(flags.words)), said = cites.length ? loadWords(root, cfg) : null, quotes = cites.map(c => said.byCite.get(c) || fail(`no words ${c}`)).filter(w => isPersonWords(w)), body = flags.body === '-' ? handedIn() : optionText(flags.body);
  return {cites, body, text: [...quotes.map(w => `> ${w.quote.replace(/\n/g, '\n> ')}\n\n(their words, ${w.cite})\n`), ...(body ? [quoted(body), ''] : []), ...(optionText(flags['done-when']) ? ['**Done when:**', '', quoted(flags['done-when']), ''] : [])]};
}
function startAt(root, flags) {
  const from = optionText(flags.from), name = from || gitOut(root, ['rev-parse', '--abbrev-ref', 'HEAD']).trim().replace(/^HEAD$/, ''), sha = gitOut(root, ['rev-parse', '--short=12', from ? (localRef(root, REMOTE, from) || from) : 'HEAD']).trim();
  if (from && !sha) fail(`no branch or commit ${from} here`);
  const alone = sha && hasGitRemote(root, REMOTE) && !gitOut(root, ['for-each-ref', '--contains', sha, `refs/remotes/${REMOTE}`]).trim();
  return {start: sha ? one(`${name} ${sha}`) : '', warn: alone ? [`NOT PUSHED: ${sha}, where they are to begin, is only on this machine. Push it before you hand this over.`] : []};
}
function comesAfter(jobs, flags, id = '') {
  const after = parseList(optionText(flags.after)).map(a => findJob(jobs, a).id), byId = new Map(jobs.map(j => [j.id, j])), leads = (x, seen = new Set()) => x === id || (!seen.has(x) && parseList(byId.get(seen.add(x) && x)?.meta.after).some(y => leads(y, seen)));
  const round = id && after.find(a => leads(a));
  if (round) fail(`${id} would wait for itself: ${round} comes after it`);
  return after.join(', ');
}
const threeLines = (root, id) => { const url = gitOut(root, ['remote', 'get-url', REMOTE]).trim().replace(/\/\/[^/@]*@/, '//'); return [`Repository: ${url || root}`, `In it, run: npx recollector job take ${id}`, 'It prints your job. Do what it says.']; };

function cmdStart(root, cfg, flags, words) {
  const to = one(optionText(flags.to)), what = words.join(' ').trim(), who = whoAmI(root, cfg, flags);
  if (!what || !to) fail('usage: recollector job start "<what>" --to <who> [--body <text>|-] [--words <cite>] [--by HH:MM] [--after <job>] [--from <ref>] [--branch <name>]');
  const jobs = loadJobs(root), by = flags.by !== undefined ? when('by', flags.by, cfg) : '', after = comesAfter(jobs, flags), {cites, body, text} = briefOf(root, cfg, flags), {start, warn} = startAt(root, flags);
  const rules = optionText(cfg.raw?.jobs?.brief);
  if (rules && !existsSync(resolve(root, rules))) fail(`records/config.json names jobs.brief ${rules}, and there is no such file`);
  const records = existsSync(join(root, cfg.recordsDir || 'records')), known = records ? loadWork(root, cfg).byId : new Map(), base = jobId(optionText(flags.name) || what), items = n => (records ? (known.has(n) ? `${n}-job` : n) : '');
  let item = optionText(flags.item), id = '', loose = '';
  if (item && !known.has(item)) fail(`no item ${item}`);
  const place = {project: flags.project};
  if (records && !item) loose = underProject(root, cfg, place, `${what} ${body}`);
  for (let n = 1; !id; n++) {
    const name = n === 1 ? base : `${base}-${n}`, meta = {title: what, 'given by': who, to, account: optionText(flags.account), wake: optionText(flags.wake), start, branch: optionText(flags.branch), by, after, item: item || items(name), words: cites.join(', ')};
    const page = [writeHead(meta), '', `# ${one(what)}`, '', ...text, ...(rules ? ['## How we work', '', quoted(readFileSync(resolve(root, rules), 'utf8')), ''] : []), '## Log', '', entry(who, 'given', `to ${to}`)].join('\n');
    if (changePage(root, name, `${name}: given to ${to}`, who, there => (there ? {skip: true, value: false} : {text: page, value: true}))) id = name;
  }
  if (records && !item) { item = items(id); writeItem(root, cfg, 'open', {name: item, title: what, holder: to, status: 'running', words: cites.join(', '), next: `job ${id}`, tags: place.tags || '', ...(by ? {due: by} : {})}); }
  const twin = id !== base && jobs.find(j => j.id === base && !j.closed), near = nearby(what, jobs.filter(j => !j.closed && j.id !== id && j !== twin));
  console.log([`started ${id} for ${to}. It counts as begun when they take it.`, ...warn, ...(loose ? [loose.replace('<id>', item)] : []), ...laterLines(root, cfg, what),
    ...(twin ? [`THE NAME WAS TAKEN: ${twin.meta.to} | ${clip(twin.meta.title, 100)} [${twin.id}]. To give that one to somebody else: recollector job give ${twin.id} --to <who>`] : []),
    ...near.map(j => `ALREADY AT WORK NEARBY: ${j.meta.to} | ${clip(j.meta.title, 100)} [${j.id}]`), 'HAND THIS OVER AS IT IS, to any agent on any account:', '', ...threeLines(root, id)].join('\n'));
  if (flags.with !== undefined) launch(root, cfg, id, one(optionText(flags.with)), threeLines(root, id).join('\n'));
}
function cmdGive(root, cfg, flags, [name]) {
  const to = one(optionText(flags.to));
  if (!name || !to) fail('usage: recollector job give <job> --to <who> [--body <text>|-] [--words <cite>] [--done-when <text>] [--by HH:MM] [--after <job>] [--from <ref>] [--branch <name>]');
  const jobs = loadJobs(root), job = findJob(jobs, name), who = whoAmI(root, cfg, flags), {cites, text} = briefOf(root, cfg, flags), at = flags.from !== undefined ? startAt(root, flags) : null;
  const meta = {to, wake: optionText(flags.wake), ...(flags.account !== undefined ? {account: optionText(flags.account)} : {}), ...(flags.by !== undefined ? {by: when('by', flags.by, cfg)} : {}), ...(flags.after !== undefined ? {after: comesAfter(jobs, flags, job.id)} : {}),
    ...(at ? {start: at.start} : {}), ...(flags.branch !== undefined ? {branch: optionText(flags.branch)} : {}), ...(cites.length ? {words: [...new Set([...parseList(job.meta.words), ...cites])].join(', ')} : {})};
  add(root, job.id, who, 'given', [`to ${to}`, ...text].join('\n\n').trim(), {}, {meta});
  const before = notOut(root, cfg, job, jobs, workBefore(job, to, true)), item = job.meta.item && existsSync(join(root, cfg.recordsDir || 'records')) && loadWork(root, cfg).byId.get(job.meta.item);
  if (item && !CLOSED_STATUSES.has(item.status)) writeItem(root, cfg, 'update', {id: item.id, holder: to});
  else if (job.closed && job.meta.item && !item && existsSync(join(root, cfg.recordsDir || 'records'))) writeItem(root, cfg, 'open', {name: job.meta.item, title: job.meta.title, holder: to, status: 'running', words: job.meta.words, next: `job ${job.id}`});
  console.log([`gave ${job.id} to ${to}. It counts as begun when they take it.`, ...(at?.warn || []), ...before.map(e => `NOT OUT YET: ${e.branch} ${e.commit} of ${e.who}. ${to} is told to begin from it, and the job is not out before it is.`), 'HAND THIS OVER AS IT IS, to any agent on any account:', '', ...threeLines(root, job.id)].join('\n'));
  if (flags.with !== undefined) launch(root, cfg, job.id, one(optionText(flags.with)), threeLines(root, job.id).join('\n'));
}
function launch(root, cfg, id, name, hand) {
  const command = cfg.raw?.jobs?.start?.[name];
  if (!Array.isArray(command) || !command.length) fail(`${id} is started, but records/config.json has no jobs.start.${name}, like ["codex", "exec"]`);
  const log = gitStateFile(root, `recollector-job-${id}.log`), out = openSync(log, 'a'), child = spawn(command[0], [...command.slice(1), hand], {cwd: root, detached: true, stdio: ['ignore', out, out]});
  child.on('error', err => { console.error(`${name} did not start: ${err.message}`); process.exitCode = 1; });
  child.unref();
  console.log(`\n${name} started${child.pid ? ` (process ${child.pid})` : ''}, its output is in ${log}`);
}

const heard = job => `It counts as heard when their tool has shown it${job.meta.wake ? `. To wake them now: ${job.meta.wake}` : ''}`;
function cmdTell(root, cfg, flags, [names, ...words]) {
  const text = words.join(' ').trim() || (flags.body === '-' ? handedIn().trim() : optionText(flags.body));
  if (!names || !text) fail('usage: recollector job tell <job>[,<job>]|all "<words>"');
  const jobs = loadJobs(root), who = whoAmI(root, cfg, flags), all = names === 'all', by = flags.by !== undefined ? {by: when('by', flags.by, cfg)} : {};
  for (const job of all ? jobs.filter(j => !j.closed) : [...new Set(parseList(names).map(n => findJob(jobs, n)))]) {
    const s = standing(job);
    if (!send(root, job.id, who, 'told', text, all ? {to: 'all'} : {}, {meta: by})) continue;
    console.log(`told ${s.worker} on ${job.id}. ${heard(job)}`);
    if (s.asked.length && !all) console.log(`  STILL ASKED: ${s.asked.map(e => `"${clip(one(e.text), 140)}"`).join(', ')}. To answer: recollector job answer ${job.id} "<words>"`);
    if (s.done && !all) console.log(`  It is done and stays so. To set them to work again: recollector job give ${job.id} --to ${JSON.stringify(s.worker)} --body "<what>"`);
  }
}
function cmdAnswer(root, cfg, flags, [name, ...words]) {
  const text = words.join(' ').trim() || (flags.body === '-' ? handedIn().trim() : optionText(flags.body));
  if (!name || !text) fail('usage: recollector job answer <job> "<words>"');
  const job = findJob(loadJobs(root), name), {asked} = standing(job);
  if (!asked.length) return cmdTell(root, cfg, flags, [job.id, ...words]);
  if (send(root, job.id, whoAmI(root, cfg, flags), 'answer', `${asked.map(e => `You asked: ${one(e.text)}`).join('\n')}\n${text}`, {read: job.log.length})) console.log(`answered on ${job.id}: ${asked.map(e => `"${clip(one(e.text), 140)}"`).join(' and ')}. ${heard(job)}`);
}
function cmdClose(root, cfg, flags, [name, ...words]) {
  if (!name) fail('usage: recollector jobs close <job> ["<why>"]');
  const jobs = loadJobs(root), job = findJob(jobs, name), s = standing(job), why = words.join(' ').trim(), who = whoAmI(root, cfg, flags);
  if (!job.closed) fetchBranches(root, cfg, jobs);
  const where = s.commit ? whoHolds(root, cfg, job, s.commit.commit, jobs) : null, landed = Boolean(where?.home.length);
  const since = job.closed ? saidSince(job) : s.after, behind = job.closed || !s.done ? [] : notOut(root, cfg, job, jobs, workBefore(job, s.worker), s.commit), quote = es => es.map(e => `${e.who}: "${clip(one(e.text), 300)}"`).join(', ');
  if (!job.closed && !why && (s.asked.length || s.no)) fail(`${job.id} ${s.asked.length ? `still asks: ${s.asked.map(e => `"${clip(one(e.text), 140)}"`).join(', ')}` : `has a no to ${s.no.reads} from ${s.no.who}: ${clip(one(s.no.text), 140)}`}. Close it all the same with a why: recollector jobs close ${job.id} "<why>"`);
  if (!job.closed && s.done && s.commit && !landed && !why) fail(`${job.id} is done, but ${s.commit.branch} ${s.commit.commit} is on no branch that goes out (${homesOf(root, cfg).map(h => h.name).join(', ')}). Land it first, or say why it is closed: recollector jobs close ${job.id} "<why>"`);
  if (!why && behind.length) fail(`${job.id} is done, but ${leftBehind(root, behind)}. Land it, or say why it is closed: recollector jobs close ${job.id} "<why>"`);
  if (!job.closed && !why && since.length && !readJson(shownFile(root), []).some(k => k.startsWith(`${job.id} `) && k.endsWith(` ${since.at(-1).at}`))) fail(`after it was done was said: ${quote(since)}. Close it all the same with a why: recollector jobs close ${job.id} "<why>"`);
  add(root, job.id, who, 'closed', why || (landed ? `out on ${where.home.join(', ')}` : ''));
  for (const [head, es] of [['NOT ANSWERED', job.closed ? [] : s.asked], [job.closed ? 'PUT AWAY' : 'SAID AFTER IT WAS DONE', since]]) if (es.length) console.log(`${head}: ${quote(es)}`);
  if (behind.length) console.log(`NOT OUT: ${leftBehind(root, behind)}`);
  const item = job.meta.item && existsSync(join(root, cfg.recordsDir || 'records')) && loadWork(root, cfg).byId.get(job.meta.item);
  if (!item || CLOSED_STATUSES.has(item.status)) return console.log(`closed ${job.id}${job.meta.item && !item && !job.closed ? `. Its item ${job.meta.item} is not open in this checkout. If it is in another: recollector item done ${job.meta.item} there` : ''}`);
  if (s.done && (landed || !s.commit)) {
    writeItem(root, cfg, 'done', {id: item.id, outcome: one(s.done.text) || why, ...(landed && localRef(root, REMOTE, where.home[0]) ? {proof: `commit:${where.at.slice(0, 12)}@${where.home[0]}`} : {})});
    return console.log(`closed ${job.id} and its item ${item.id}`);
  }
  writeItem(root, cfg, 'update', {id: item.id, next: why || one(s.spoke?.text) || 'its job was closed', holder: ''});
  console.log(`closed ${job.id}. Its item ${item.id} is open and nobody holds it: give it to somebody, or close it with recollector item done or decline`);
}

function cmdPause(root, cfg, flags, names) {
  if (!names.length) fail('usage: recollector jobs pause <job>...|all [--account NAME] [--until HH:MM]');
  const jobs = loadJobs(root), who = whoAmI(root, cfg, flags), until = flags.until !== undefined ? when('until', flags.until, cfg) : '';
  const list = names[0] === 'all' ? jobs.filter(j => !j.closed && !standing(j).done && (flags.account === undefined || same(j.meta.account, flags.account))) : names.flatMap(parseList).map(n => findJob(jobs, n)).filter(j => !standing(j).done || console.log(`${j.id} is done, there is nothing to pause`));
  for (const j of list) { add(root, j.id, who, 'paused', '', {until}); console.log(`paused ${j.id} (${j.meta.to})${until ? ` until ${until}` : ''}${j.meta.wake ? `. To stop them now: ${j.meta.wake}` : ''}`); }
}
function cmdResume(root, cfg, flags, names) {
  const jobs = loadJobs(root), who = whoAmI(root, cfg, flags), held = jobs.filter(j => !j.closed && standing(j).paused && !standing(j).done && (flags.account === undefined || same(j.meta.account, flags.account)));
  const list = !names.length || names[0] === 'all' ? held : names.flatMap(parseList).map(n => findJob(jobs, n)).filter(j => !standing(j).done || console.log(`${j.id} is done, it does not go on`));
  if (!list.length) return console.log('no job is paused');
  for (const j of list) { add(root, j.id, who, 'resumed'); console.log(`goes on: ${j.id} (${j.meta.to}) at "${clip(one(standing(j).spoke?.text) || 'the start', 100)}"${j.meta.wake ? `. To wake them now: ${j.meta.wake}` : ''}`); }
}
const shownFile = root => gitStateFile(root, 'recollector-jobs-shown'), key = x => `${x.job.id} ${x.state} ${x.state === 'NEEDS YOU' ? x.s.asked.at(-1).at : x.since} ${x.s.after.at(-1)?.at || ''}`;
const setShown = (root, states) => writeFileSync(shownFile(root), JSON.stringify(states.map(key)));
async function waitForJobs(root, cfg, flags) {
  const every = Math.max(1, Number(flags.every) || 60) * 1000;
  for (let n = 0, heads = null; ; n++) {
    const jobs = loadJobs(root), states = jobStates(root, cfg, jobs, {heads: heads = n % 5 === 0 ? fetchBranches(root, cfg, jobs) || heads : heads}), shown = new Set(readJson(shownFile(root), []));
    const fresh = states.filter(x => (YOURS.has(x.state) || x.state === 'DONE' || x.state === 'OUT') && !shown.has(key(x)));
    if (fresh.length) { setShown(root, states); return console.log(fresh.map(x => jobLine(x, Date.now())).join('\n')); }
    await new Promise(r => setTimeout(r, every));
  }
}

const LISTS = {pause: cmdPause, resume: cmdResume, close: cmdClose};
export function cmdJobList(root, cfg, flags, [name, ...rest]) {
  sendKept(root);
  if (Object.hasOwn(LISTS, name)) return LISTS[name](root, cfg, flags, rest);
  if (flags.wait !== undefined) return waitForJobs(root, cfg, flags);
  const jobs = loadJobs(root), now = Date.now();
  for (const l of [...oldLine(jobs), ...unsentLine(root)]) console.log(l);
  if (name && /^[0-9a-f]{7,40}$/.test(name)) return whoseCommit(root, cfg, jobs, name);
  if (name) return console.log(showWhole(findJob(jobs, name)));
  const heads = flags['no-fetch'] === true ? null : fetchBranches(root, cfg, jobs), states = jobStates(root, cfg, jobs, {now, heads}), closed = jobs.filter(j => j.closed);
  setShown(root, states);
  if (!states.length) return console.log(`no open job${closed.length ? `, ${closed.length} closed` : ''}. Start one: recollector job start "<what>" --to <who>`);
  const yours = states.filter(x => YOURS.has(x.state)), at = Map.groupBy(states.filter(x => x.job.meta.account), x => x.job.meta.account);
  console.log([`JOBS (${states.filter(x => !x.job.closed).length} open, ${yours.length ? needs(yours.length) : 'none needs you'}):`, ...states.map(x => jobLine(x, now)),
    ...(at.size ? [`BY ACCOUNT: ${[...at].map(([a, l]) => `${a} ${l.filter(x => ['AT WORK', 'QUIET', 'LATE'].includes(x.state)).length} at work of ${l.length}`).join(', ')}`] : []),
    ...(states.some(x => x.state === 'OUT') ? ['(OUT: recollector jobs close <job> closes it and its item)'] : []), ...(states.some(x => x.state === 'DONE, NOT LANDED') ? [`(DONE, NOT LANDED: bring its branch to ${homeNames(root, cfg).join(' or ') || 'the branch that goes out'} and push that)`] : [])].join('\n'));
}
const showWhole = job => [`${job.meta.title} [${job.id}]${job.closed ? ', closed' : ''}`, ...HEAD.slice(1).filter(k => job.meta[k]).map(k => `  ${k}: ${job.meta[k]}`), '', job.brief, '',
  ...(job.log.length > 40 ? [`(${job.log.length - 40} earlier: git show ${REMOTE}/${JOBS_BRANCH}:${pagePath(job.id, job.closed)})`] : []), ...job.log.slice(-40).map(logLine)].join('\n');
function whoseCommit(root, cfg, jobs, sha) {
  fetchBranches(root, cfg, jobs);
  if (!tryGit(root, ['cat-file', '-e', `${sha}^{commit}`]).ok) fail(`no commit ${sha} here`);
  const full = gitOut(root, ['rev-parse', sha]).trim(), is = x => Boolean(x) && full.startsWith(x.slice(0, 12)), said = jobs.filter(j => j.log.some(e => SAID.includes(e.kind) && is(e.commit)));
  const picked = ref => [full, ...said.concat(jobs.filter(j => { const c = standing(j).commit?.commit; return c && known(root, c) && has(root, c, full); })).map(j => standing(j).commit?.commit).filter(c => c && known(root, c) && has(root, c, full))].some(c => { const x = outOn(root, ref, c); return x && !x.back; });
  const branches = jobs.map(j => ({j, b: standing(j).branch})).filter(x => x.b && !homeNames(root, cfg).includes(x.b) && localRef(root, REMOTE, x.b)).filter(x => picked(localRef(root, REMOTE, x.b)));
  const homes = homesOf(root, cfg).filter(h => picked(h.ref)).map(h => h.name), dead = jobs.flatMap(j => j.log.map(e => ({j, e}))).findLast(({e}) => parseList(e.replaces).some(is)), read = jobs.flatMap(j => j.log).filter(e => is(e.reads));
  console.log([...(dead ? [`DEAD, use ${dead.e.commit || 'the newest'} (${dead.e.branch || '-'}) of ${dead.j.meta.to} [${dead.j.id}]`] : []), `${full.slice(0, 12)} ${gitOut(root, ['log', '-1', '--format=%s', full]).trim()}`,
    `  reported by: ${said.map(j => `${j.meta.to} [${j.id}]`).join(', ') || 'no job'}`, `  on the branches of: ${branches.map(x => `${x.j.meta.to} (${x.b})`).join(', ') || 'no job'}`,
    `  read by: ${read.map(e => `${e.who} (${e.kind})`).join(', ') || 'nobody'}`, `  out on: ${homes.join(', ') || 'no branch that goes out'}`].join('\n'));
}

export function cmdJobs(root, cfg, flags, [sub, ...rest]) {
  rejectInventedTimeFlags(flags);
  sendKept(root);
  if (!sub) return cmdMine(root);
  if (['done', 'needs', 'waits', 'yes', 'no'].includes(sub) && flags[sub] === undefined) return cmdSay(root, cfg, {...flags, [sub]: rest[0] || true}, rest.slice(1));
  if (Object.hasOwn(LISTS, sub)) return LISTS[sub](root, cfg, flags, rest);
  const run = {start: cmdStart, give: cmdGive, take: cmdTake, tell: cmdTell, answer: cmdAnswer, say: cmdSay}[sub];
  if (!run && !rest.length && loadJobs(root).some(j => j.id === sub)) return cmdJobList(root, cfg, flags, [sub]);
  if (!run) fail(`job has no "${sub}": it is start, give, take, tell, answer or say. recollector jobs lists them all, and pauses, resumes and closes them`);
  return run(root, cfg, flags, rest);
}
