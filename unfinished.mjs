import {existsSync, readFileSync, readdirSync, statSync, writeFileSync} from 'node:fs';
import {basename, join} from 'node:path';
import {
  CLOSED_STATUSES, appendRowAtomic, clip, dispositionsPath, extractCitedWordIds, formatAge, gitOut, gitStateFile, isPersonWords,
  laneGroup, loadDecisions, loadProcedures, loadWords, loadWork, nowInZone, resolveBranchRef, shortStamp, stampMs, withRecordsLock,
} from './core.mjs';
import {isProject} from './projects.mjs';
import {progressMs} from './brief.mjs';
import {askTokens, questionsIn} from './choice.mjs';
import {unheldOrders} from './health.mjs';
import {jobLife} from './jobs.mjs';

const HOUR = 3600e3, DAY = 24 * HOUR;
const BRANCH = /(?<![\w./-])([a-z0-9][a-z0-9_.-]*\/[A-Za-z0-9._-]+(?:\/[A-Za-z0-9._-]+)*)(?![\w/-])/g;
const age = ms => formatAge(Math.max(0, ms));
const settings = cfg => ({quiet: Number(cfg.raw?.unfinished?.quietHours ?? 6) * HOUR, days: Number(cfg.raw?.unfinished?.days ?? 3) * DAY});


const namesIn = w => [...new Set([...`${w.meta?.branches || ''}\n${w.title}\n${w.status}\n${w.next}\n${w.body}`.matchAll(BRANCH)].map(m => m[1].replace(/[.,;:]+$/, '')))];
function builtBranches(root, cfg, items, since) {
  const homes = [...new Set([...(cfg.raw?.homeBranches || []), ...(cfg.mainBranches?.length ? cfg.mainBranches : ['main', 'master'])])];
  const refs = [...new Set(homes.map(b => resolveBranchRef(root, b)).filter(Boolean))], named = new Set(items.flatMap(namesIn)), at = new Map();
  if (!refs.length || !named.size) return at;
  const list = args => gitOut(root, ['for-each-ref', '--format=%(refname)%09%(committerdate:unix)', ...args], 20000).split('\n').filter(Boolean).map(l => l.split('\t'));
  const short = r => r.replace(/^refs\/(?:remotes\/origin|heads)\//, '');
  const young = list(['refs/remotes/origin', 'refs/heads']).filter(([r, t]) => Number(t) * 1000 >= since && named.has(short(r)) && !homes.includes(short(r))).map(([r]) => r);
  if (young.length) for (const [r, t] of list([...refs.map(r => `--no-merged=${r}`), ...young])) at.set(short(r), Number(t) * 1000);
  return at;
}
function notHere(root, cfg, items, since, nowZ) {
  const has = new Set(gitOut(root, ['for-each-ref', '--format=%(refname)', 'refs/remotes/origin', 'refs/heads'], 20000).split('\n').map(r => r.replace(/^refs\/(?:remotes\/origin|heads)\//, '')));
  const names = [...new Set(items.filter(w => progressMs(w, cfg, nowZ) >= since).flatMap(namesIn))].filter(b => !has.has(b) && !existsSync(join(root, b)));
  if (!names.length || !gitOut(root, ['config', 'remote.origin.url'], 5000).trim()) return [];
  const file = gitStateFile(root, 'origin-heads'), kept = existsSync(file) && nowZ.epochMs - statSync(file).mtimeMs < HOUR;
  const heads = kept ? readFileSync(file, 'utf8') : gitOut(root, ['ls-remote', '--heads', 'origin'], 5000);
  if (!kept && heads) writeFileSync(file, heads);
  const there = new Set(heads.split('\n').map(l => l.split('\trefs/heads/')[1]));
  return names.filter(b => there.has(b));
}
const newestOf = (w, built) => namesIn(w).filter(n => built.has(n)).map(name => ({name, at: built.get(name)})).sort((a, b) => b.at - a.at)[0] || null;
const isOpen = (w, items) => !CLOSED_STATUSES.has(w.status) && !['parked', 'idea', 'waiting on the owner'].includes(w.status) && !['parked', 'idea'].includes(laneGroup(w)) && !w.tags.some(t => t.toLowerCase() === 'owner') && !isProject(w, items);

export function stillOpen(root, cfg, {wordsData = null, work = null, decisions = null, procedures = null, now = null} = {}) {
  const nowZ = now || nowInZone(cfg), {quiet, days} = settings(cfg), words = wordsData || loadWords(root, cfg), items = work || loadWork(root, cfg).items;
  const at = w => stampMs(w.time || w.date, cfg, nowZ), out = [];
  const open = items.filter(x => isOpen(x, items)), ours = [], built = builtBranches(root, cfg, open, nowZ.epochMs - days);
  const lives = jobLife(root);
  for (const w of open) {
    const moved = Math.max(progressMs(w, cfg, nowZ), lives.get(w.id) || 0), on = newestOf(w, built);
    const said = [...new Set([...(w.words || []), ...extractCitedWordIds(`${w.title}\n${w.body}`)])].map(c => words.byCite.get(c)).filter(x => x && isPersonWords(x)).sort((a, b) => at(b) - at(a));
    if (said.length && nowZ.epochMs - at(said[0]) <= days) {
      const still = nowZ.epochMs - Math.max(moved, at(said[0]));
      if (still >= quiet) out.push({item: w, asked: at(said[0]), still, built: on});
    } else if (on) {
      const still = nowZ.epochMs - Math.max(moved, on.at);
      if (still >= DAY) ours.push({item: w, asked: 0, still, built: on});
    }
  }
  for (const w of unheldOrders(root, cfg, {wordsData: words, items, decisions, procedures, now: nowZ})) {
    const still = nowZ.epochMs - at(w);
    if (still <= days) out.push({words: w, asked: at(w), still, built: null});
  }
  const order = list => list.sort((a, b) => Number(Boolean(b.built)) - Number(Boolean(a.built)) || b.asked - a.asked || a.still - b.still);
  return {asked: order(out), ours: order(ours), away: notHere(root, cfg, open, nowZ.epochMs - days, nowZ)};
}

const askedLine = (x, cfg) => (x.words
  ? `- NOBODY HOLDS IT, ${age(x.still)}: "${clip(x.words.quote.replace(/\s+/g, ' '), 110)}" [${x.words.cite}]`
  : `- ${x.built ? `BUILT, NOT OUT, ${age(x.still)} still` : `${age(x.still)} still`}: ${clip(x.item.title, 90)} | asked ${shortStamp(nowInZone(cfg, new Date(x.asked)).stamp)}${x.built ? ` | on ${x.built.name}` : ''} | ${clip(x.item.holder || 'NO HOLDER', 30)} [${x.item.id.slice(0, 48)}]`);

export function askedLines({asked: list, ours}, cfg, {max = 5} = {}) {
  const left = !ours.length ? [] : [`BUILT, NOT OUT (${ours.length}), still for a day and on no home branch. Land each, or say on its item what stops it:`,
    ...ours.slice(0, max < 1e9 ? 3 : ours.length).map(x => `- ${clip(x.item.title, 90)} | on ${x.built.name}, ${age(x.still)} still [${x.item.id.slice(0, 48)}]`), ...(ours.length > 3 && max < 1e9 ? [`  + ${ours.length - 3} more: recollector board --full`] : [])];
  if (!list.length) return left;
  const top = list.slice(0, Math.max(1, max - 2)), old = list.filter(x => !top.includes(x)).sort((a, b) => b.still - a.still).slice(0, max - top.length);
  return [`THEY ASKED, STILL OPEN (${list.length}). Finish one before new work, or say on its item what stops it:`,
    ...[...top, ...old].map(x => askedLine(x, cfg)), ...([...top, ...old].some(x => x.words) ? ['  (NOBODY HOLDS IT: item open "<what>" --words <cite>, or if it is done or needs nothing, save --note <cite> "<why>")'] : []), ...(list.length > top.length + old.length ? [`  + ${list.length - top.length - old.length} more: recollector board --full`] : []), ...left];
}


const shippedFile = (root, cfg) => join(root, cfg.recordsDir, 'shipped.tsv');
export const PERSON = 'the person';

export function recordHanded(root, cfg, what) {
  const nowZ = nowInZone(cfg), file = shippedFile(root, cfg), text = String(what).replace(/\s+/g, ' ').trim().slice(0, 300);
  withRecordsLock(root, () => {
    if (!existsSync(file)) writeFileSync(file, '# stamp\twhat shipped\tcommit\thome branch\tsaved stamp (written when the commit is on its home)\n');
    if (handed(root, cfg, {days: 1}).some(h => h.what === text)) return;
    appendRowAtomic(file, [nowZ.stamp, text, '-', PERSON, nowZ.stamp].join('\t'));
  });
  return text;
}

export function handed(root, cfg, {days = 7, now = null} = {}) {
  const file = shippedFile(root, cfg), nowZ = now || nowInZone(cfg);
  if (!existsSync(file)) return [];
  return readFileSync(file, 'utf8').split('\n').map(l => l.split('\t')).filter(f => f[3] === PERSON)
    .map(([stamp, what]) => ({stamp, what, at: stampMs(stamp, cfg, nowZ)})).filter(h => h.at && nowZ.epochMs - h.at < days * DAY).reverse();
}

export const handedLines = (list, {max = 4} = {}) => (!list.length ? [] : [`WITH THE PERSON (${list.length} in 7 days). Take each as sent, installed or done unless they say otherwise. Never ask:`,
  ...list.slice(0, max).map(h => `- ${shortStamp(h.stamp)}: ${clip(h.what, 130)}`), ...(list.length > max ? [`  + ${list.length - max} more: recollector ship --list`] : [])]);

const DID_THEY = /\b(?:did|have|has|had|are|were|was|is|can|could|when|will)\b.*\b(?:sent|send|submit(?:ted)?|upload(?:ed)?|install(?:ed)?|publish(?:ed)?|press(?:ed)?|fill(?:ed)?|post(?:ed)?|done|did|open(?:ed)?|tr(?:y|ied)|test(?:ed)?|receiv(?:e|ed)|get|got|arrive[ds]?)\b/i;

export function handedAlready(root, cfg, text) {
  const list = handed(root, cfg);
  if (!list.length) return [];
  return questionsIn(text).filter(q => DID_THEY.test(q)).map(q => {
    const have = new Set(askTokens(q)), hit = list.find(h => askTokens(h.what).filter(t => have.has(t)).length >= 2);
    return hit && `ALREADY WITH THEM since ${hit.stamp}: "${clip(hit.what, 160)}". Take it as sent or done, leave the question out: "${q.slice(-140)}"`;
  }).filter(Boolean);
}


const SENT_FILE = /[^\s"'`(<]*(?:uploads?|attachments?)\/[^\s"'`)>]+|(?<=@")[^"]+(?=")/gi, PICTURE = /\.(?:png|jpe?g|gif|webp|heic|svg|bmp|tiff?|mov|mp4)$/i;
const plainName = name => basename(name).replace(/^[0-9a-f]{8}-/, '').replace(/\.[a-z0-9]{1,5}$/i, '').replace(/-return(?:-\d+)?$/i, '').toLowerCase();

export function sentFiles(root, cfg, {wordsData = null, now = null} = {}) {
  const nowZ = now || nowInZone(cfg), {days} = settings(cfg), found = new Map();
  for (const w of (wordsData || loadWords(root, cfg)).allEntries) {
    const at = stampMs(w.time || w.date, cfg, nowZ);
    if (!at || nowZ.epochMs - at > days || nowZ.epochMs - at < HOUR / 2) continue;
    for (const [path] of w.quote.matchAll(SENT_FILE)) if (/\.[a-z0-9]{1,5}$/i.test(path) && !PICTURE.test(path)) found.set(plainName(path), {name: basename(path), at, cite: w.cite});
  }
  if (!found.size) return [];
  const dir = join(root, cfg.recordsDir), read = f => { try { return readFileSync(f, 'utf8'); } catch { return ''; } }, list = d => { try { return readdirSync(d); } catch { return []; } };
  const taken = [...list(join(dir, 'work')).map(f => read(join(dir, 'work', f))), ...['lanes/landed.tsv', 'archive/closed.tsv'].map(f => read(join(dir, f))), read(join(root, dispositionsPath(cfg))), list(join(dir, 'returns')).join('\n')].join('\n').toLowerCase();
  return [...found].filter(([name]) => name.length >= 4 && !taken.includes(name)).map(([, f]) => f).sort((a, b) => b.at - a.at);
}

export const sentLines = (list, now) => (!list.length ? [] : [`THEY SENT A FILE NO RECORD NAMES (${list.length}). Read it now, and name it on the item it belongs to:`,
  ...list.slice(0, 4).map(f => `- ${f.name}, ${age(now.epochMs - f.at)} ago [${f.cite}]`)]);


export function onlyHere(root, {nowMs = Date.now(), minutes = 30} = {}) {
  if (!gitOut(root, ['remote'], 5000).trim()) return [];
  const heads = gitOut(root, ['worktree', 'list', '--porcelain'], 5000).split('\n').filter(l => l.startsWith('HEAD ')).map(l => l.slice(5));
  const rows = new Map();
  for (const l of gitOut(root, ['log', '--source', '--format=%S%x09%ct', '--branches', ...heads, '--not', '--remotes'], 15000).split('\n')) {
    const [from, ct] = l.split('\t');
    if (!ct) continue;
    const name = from.replace(/^refs\/heads\//, ''), r = rows.get(name) || {name, commits: 0, oldest: Infinity};
    r.commits++; r.oldest = Math.min(r.oldest, Number(ct) * 1000); rows.set(name, r);
  }
  return [...rows.values()].filter(r => nowMs - r.oldest >= minutes * 60000).sort((a, b) => a.oldest - b.oldest);
}

export const onlyHereLines = (list, nowMs = Date.now()) => (!list.length ? [] : [`ONLY ON THIS MACHINE (${list.length}). Push each, or it goes when the machine does:`,
  ...list.slice(0, 4).map(r => `- ${/^[0-9a-f]{40}$/.test(r.name) ? r.name.slice(0, 12) : r.name}: ${r.commits} commit${r.commits === 1 ? '' : 's'}, the oldest ${age(nowMs - r.oldest)} old`), ...(list.length > 4 ? [`  + ${list.length - 4} more`] : [])]);


export function unfinishedLines(root, cfg, {wordsData = null, work = null, now = null, lane = null, max = 5} = {}) {
  const nowZ = now || nowInZone(cfg), words = wordsData || loadWords(root, cfg);
  const open = stillOpen(root, cfg, {wordsData: words, work, decisions: loadDecisions(root, cfg).items, procedures: loadProcedures(root, cfg).items, now: nowZ});
  const others = lane ? open.asked.filter(x => x.words?.lane && x.words.lane !== lane.id).map(x => x.words.lane) : [];
  if (lane) open.asked = open.asked.filter(x => !x.words?.lane || x.words.lane === lane.id);
  const byLane = [...new Set(others)].sort().map(id => `${others.filter(o => o === id).length} on ${id}`).join(', ');
  return [...askedLines(open, cfg, {max}), ...(open.away?.length ? [`NOT ON THIS MACHINE (${open.away.length}), so the board cannot tell what is built there: git fetch origin ${open.away.slice(0, 3).join(' ')}${open.away.length > 3 ? ' ...' : ''}`] : []), ...(others.length ? [`THEY ASKED ON OTHER LANES, STILL OPEN: ${byLane}. All of them: recollector board all`] : []), ...sentLines(sentFiles(root, cfg, {wordsData: words, now: nowZ}), nowZ), ...onlyHereLines(onlyHere(root, {nowMs: nowZ.epochMs}), nowZ.epochMs), ...handedLines(handed(root, cfg, {now: nowZ}))];
}

export function nudge(root, cfg) {
  const file = gitStateFile(root, 'recollector-nudge.json'), now = Date.now();
  let last = {};
  try { last = JSON.parse(readFileSync(file, 'utf8')); } catch {}
  if (now - (last.at || 0) < 3 * HOUR) return '';
  const key = x => x.words?.cite || x.item.id, said = Object.fromEntries(Object.entries(last.said || {}).filter(([, t]) => now - t < DAY));
  const next = stillOpen(root, cfg).asked.find(x => x.still >= HOUR && !said[key(x)]);
  writeFileSync(file, JSON.stringify({at: now, said: next ? {...said, [key(next)]: now} : said}));
  return next ? `THEY ASKED FOR THIS AND IT IS STILL OPEN:\n${askedLine(next, cfg)}` : '';
}
