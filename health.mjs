import {existsSync, readdirSync, readFileSync, statSync} from 'node:fs';
import {homedir} from 'node:os';
import {basename, extname, join, relative, resolve} from 'node:path';
import {
  BOARD_BUDGET_BYTES, CLOSED_STATUSES, COMMON, FUNDAMENTALS_MAX, PROCEDURE_STEPS_MAX,
  appendRowAtomic, clip, extractCitedWordIds, fail, formatAge, gitOut, gitStateFile,
  isLiveWork, laneLogFile, loadDecisions, loadProcedures, loadWords, loadWork, nowInZone,
  onMatchers, posix, printProcedure, proofsOnBranch, readRecords, slugify, stampMs,
  withRecordsLock,
} from './core.mjs';
import {incoming, readCache, unrecorded} from './reconcile.mjs';

const DAY = 24 * 3600e3;


export const HEALTH_LIMITS = {
  boardBytes: BOARD_BUDGET_BYTES,
  pinned: 12,
  fundamentals: FUNDAMENTALS_MAX,
  steps: PROCEDURE_STEPS_MAX,
  uncitedHours: 24,
};

export function beforeTally(root, hours = 24) {
  const file = gitStateFile(root, 'recollector-before.tsv'), since = Date.now() - hours * 3600e3;
  const t = {passed: 0, stopped: 0, waved: 0, by: new Map(), wavedBy: new Map()};
  for (const row of existsSync(file) ? readFileSync(file, 'utf8').split('\n') : []) {
    const [h, at, note = ''] = row.split('\t');
    if (!h || !(Date.parse(at) >= since)) continue;
    if (h === 'stop') { t.stopped++; for (const id of note.split(',').filter(Boolean)) t.by.set(id, (t.by.get(id) || 0) + 1); }
    else if (note.startsWith('ok:')) {
      t.waved++;
      const rm = /\[rules:\s*([^\]]+)\]\s*$/.exec(note);
      if (rm) for (const id of rm[1].split(',').map(s => s.trim()).filter(Boolean)) t.wavedBy.set(id, (t.wavedBy.get(id) || 0) + 1);
    } else if (note !== 'stop hook shown') t.passed++;
  }
  return t;
}

export function evaluateCustomBudgets(root, cfg) {
  const entries = Array.isArray(cfg.raw?.budgets) ? cfg.raw.budgets : [], rows = [];
  for (const b of entries) {
    if (!b || typeof b !== 'object') continue;
    const name = String(b.name || b.path || b.dir || 'budget').trim(), fix = String(b.fix || '').trim();
    if (b.path && Number.isFinite(Number(b.maxBytes))) {
      const abs = resolve(root, b.path), value = existsSync(abs) ? statSync(abs).size : 0, limit = Number(b.maxBytes);
      rows.push({measure: `${name} bytes`, value, limit, fix, over: value > limit});
    } else if (b.path && Number.isFinite(Number(b.maxLines))) {
      const abs = resolve(root, b.path), value = existsSync(abs) ? readFileSync(abs, 'utf8').split('\n').length : 0, limit = Number(b.maxLines);
      rows.push({measure: `${name} lines`, value, limit, fix, over: value > limit});
    } else if (b.dir && Number.isFinite(Number(b.maxFiles))) {
      const abs = resolve(root, b.dir), value = existsSync(abs) ? readdirSync(abs).filter(f => !f.startsWith('.')).length : 0, limit = Number(b.maxFiles);
      rows.push({measure: `${name} files`, value, limit, fix, over: value > limit});
    } else if (Number.isFinite(Number(b.value)) && Number.isFinite(Number(b.limit))) {
      const value = Number(b.value), limit = Number(b.limit);
      rows.push({measure: name, value, limit, fix, over: value > limit});
    }
  }
  return rows;
}

export function healthRows(root, cfg, {fetch = false, shippedUnsaved = null, repeatedUnnamed = null, repeatName = null, boardHooks = null, laneBoardFit = null, laneLine = null, pre = null} = {}) {
  const nowZ = nowInZone(cfg), rows = [];
  const add = (measure, value, limit, fix, over = value > limit) => rows.push({measure, value, limit, fix, over});
  const allDecisions = pre?.decisions || readRecords(root, cfg, 'decisions').items;
  const decisions = allDecisions.filter(d => (d.meta?.status || d.status || 'live') === 'live');
  const procedures = pre?.procs || readRecords(root, cfg, 'procedures').items;
  const fundamentals = readRecords(root, cfg, 'fundamentals');
  const allWork = pre?.work || readRecords(root, cfg, 'work').items;
  const wordsData = pre?.wordsData || readRecords(root, cfg, 'words');
  const procText = procedures.map(p => p.rawText || `${JSON.stringify(p.meta || {})}\n${p.body || ''}`).join('\n');

  add('pinned decisions (shown to every agent at start)', decisions.filter(d => d.meta?.pin === 'true' || d.pin === true).length, HEALTH_LIMITS.pinned, 'unpin the ones every agent does not need at start');
  add('fundamentals', fundamentals.length, HEALTH_LIMITS.fundamentals, 'merge or drop one in records/fundamentals.md');

  const hookFile = gitStateFile(root, 'recollector-hooks.tsv');
  const stamps = existsSync(hookFile) ? readFileSync(hookFile, 'utf8').split('\n').filter(Boolean).map(l => l.split('\t')) : [];
  const times = stamps.map(([, at]) => Date.parse(at) || 0).filter(Boolean), nowMs = Date.now();
  const lastPrompt = Math.max(0, ...stamps.filter(([s]) => s === 'prompt').map(([, at]) => Date.parse(at) || 0));
  const missing = [...(!times.length || nowMs - Math.max(...times) > DAY ? ['every hook'] : []),
    ...(times.length && nowMs - Math.min(...times) > DAY && nowMs - lastPrompt > DAY ? ['the prompt hook'] : [])];
  add('hooks that have not run on this machine in a day', missing.length, 0, missing.length ? `install them (recollector init --claude-code, or the project's install script, claude-code.md): ${missing.join(', ')}` : '');

  if (cfg.raw.guard) {
    const re = new RegExp(cfg.raw.guard);
    const has = [join(root, '.claude', 'settings.json'), join(homedir(), '.claude', 'settings.json')].some(f => {
      try { return (JSON.parse(readFileSync(f, 'utf8')).hooks?.PreToolUse || []).some(e => re.test(e.matcher || '')); } catch { return false; }
    });
    add('the guard against what bills the owner, missing from settings', has ? 0 : 1, 0, has ? '' : `put back the PreToolUse hook whose matcher matches ${cfg.raw.guard} (.claude/settings.json)`);
  }

  const file = laneLogFile(root, cfg);
  const landed = existsSync(file) ? readFileSync(file, 'utf8').split('\n').filter(Boolean).map(l => l.split('\t')).filter(([stamp]) => nowZ.epochMs - stampMs(stamp, cfg, nowZ) < DAY) : [];
  const bare = landed.filter(r => !r[4]);
  add('work done in a day with no proof the tool checked', bare.length, 0, bare.length ? `close with item done <id> --proof commit:<sha>@<branch>|run:<log>|mail:<commit>: ${bare.slice(-3).map(r => clip(r[2], 50)).join(', ')}` : '');

  const longSteps = procedures.filter(p => !p.id.startsWith('product-') && !/^Retired:/.test(p.title || '') && [...(p.body || '').matchAll(/^\d+\. /gm)].length > HEALTH_LIMITS.steps).map(p => p.id);
  add('playbooks over twelve steps', longSteps.length, 0, longSteps.length ? `move mechanical steps into the tool: ${longSteps.join(', ')}` : '');

  const toolDirs = cfg.raw?.health?.toolDirs || [], orphans = [];
  for (const dir of toolDirs) {
    const abs = join(root, dir);
    if (!existsSync(abs)) continue;
    for (const f of readdirSync(abs)) if (/\.(sh|mjs|js|py)$/.test(f) && !/\.test\./.test(f) && !procText.includes(f)) orphans.push(`${dir}/${f}`);
  }
  if (toolDirs.length) add('tools no playbook names (a second way to do a job)', orphans.length, 0, orphans.length ? `name it on its playbook's tool: line, or delete it: ${orphans.slice(0, 6).join(', ')}${orphans.length > 6 ? ' ...' : ''}` : '');

  const work = allWork.filter(w => isLiveWork(w, cfg));
  const noOwner = allWork.filter(w => !CLOSED_STATUSES.has(w.status) && !String(w.holder || '').trim()).map(w => w.id);
  add('open items with no owner', noOwner.length, 0, noOwner.length ? `give each an owner with recollector item update <id> --holder <who>: ${noOwner.slice(0, 6).join(', ')}${noOwner.length > 6 ? ' ...' : ''}` : '');

  const unsaved = pre?.unsaved ?? (shippedUnsaved ? shippedUnsaved(root, cfg, {fetch}) : []);
  const lanes = Object.keys(cfg.raw?.lanes || {});
  if (lanes.length && laneBoardFit && laneLine) {
    const citedAll = new Set();
    for (const r of [...allWork, ...allDecisions, ...procedures]) for (const c of extractCitedWordIds(r.rawText || `${Object.values(r.meta || {}).join('\n')}\n${r.body || ''}`)) citedAll.add(c);
    const boardPre = {wordsData, work: allWork, decisions: allDecisions, procs: procedures, cited: citedAll, topCache: {unsaved}, proofHits: proofsOnBranch(root, cfg, allWork.filter(w => !CLOSED_STATUSES.has(w.status)))};
    for (const id of lanes) {
      const lane = {id, ...cfg.raw.lanes[id]};
      const bytes = Buffer.byteLength(laneBoardFit(root, cfg, lane, HEALTH_LIMITS.boardBytes, boardHooks, boardPre).join('\n'));
      add(`board ${id} bytes`, bytes, HEALTH_LIMITS.boardBytes, 'close finished items, merge duplicates, shorten next lines');
      const stale = allWork.filter(w => (w.meta.lane || '') === lane.id && !CLOSED_STATUSES.has(w.status) && / STALE/.test(laneLine(w, cfg, nowZ))).length;
      add(`board ${id} stale items`, stale, 0, `recollector board ${id}: update or close each STALE line`);
    }
  }

  const cited = new Set();
  for (const r of [...work, ...decisions, ...procedures]) for (const c of extractCitedWordIds(r.rawText || `${Object.values(r.meta || {}).join('\n')}\n${r.body || ''}`)) cited.add(c);
  const backlogPath = join(root, cfg.recordsDir, 'backlog.md');
  if (existsSync(backlogPath)) for (const c of extractCitedWordIds(readFileSync(backlogPath, 'utf8'))) cited.add(c);
  const old = wordsData.allEntries.filter(w => !w.note && !cited.has(w.cite) && w.source !== 'relay' && w.source !== 'prompt'
    && nowZ.epochMs - (stampMs(w.time || w.date, cfg, nowZ) || nowZ.epochMs) > HEALTH_LIMITS.uncitedHours * 3600e3
    && nowZ.epochMs - (stampMs(w.time || w.date, cfg, nowZ) || 0) < 7 * DAY);
  add("the person's words no record cites (last 7 days, older than a day)", old.length, 0, old.length ? `item update <id> --note ${old[0].cite}, or decide --words ${old[0].cite}` : '');
  add('NOT SAVED (shipped, not on its home branch)', unsaved.length, 0, 'recollector shipped --list, then merge each into its home today');

  const rep = repeatedUnnamed ? repeatedUnnamed(root, cfg, procText) : [], fmtRep = repeatName || (p => p);
  add("work run three times in a day that no playbook's tool covers", rep.length, 0, rep.length ? `make each the job's one tool and name it on its playbook: ${rep.slice(0, 5).map(r => `${fmtRep(r.path)} (${r.n})`).join(', ')}` : '');

  const t = beforeTally(root);
  add('before waivers against stops (24h)', t.waved, Math.max(t.stopped, 1), 'a rule waved through twice is rewritten to stop only on what it can check', t.waved > t.stopped);
  rows.push(...evaluateCustomBudgets(root, cfg));
  return rows;
}

export function cmdHealth(root, cfg, flags, opts = {}) {
  const rows = healthRows(root, cfg, {fetch: !flags.quick, ...opts});
  for (const r of rows) console.log(`${r.over ? 'OVER' : 'ok  '}  ${r.measure}: ${r.value} (limit ${r.limit})${r.over && r.fix ? `\n      -> ${r.fix}` : ''}`);
  const over = rows.filter(r => r.over).length;
  console.log(over ? `health: ${over} of ${rows.length} over their limit` : `health: all ${rows.length} within their limits`);
}


export const LIMITS = {noHolder: 0, loose: 20, backlog: 0, pastDue: 10, staleDays: 7};
const WAITS_ON_OWNER = /\b(?:him|his (?:yes|word|ok|answer|call)|he (?:approves|decides|sends|answers|accepts|places|signs|picks)|her|their (?:yes|word|ok|answer|call)|the owner|the person)\b/i;

export const newestWordDate = w => (w.words || []).map(x => /^(\d{4}-\d{2}-\d{2})/.exec(String(x).trim())?.[1] || '').sort().at(-1) || '';
export const waitsOnOwner = w => w.status === 'waiting on the owner' || WAITS_ON_OWNER.test(w.next || '');
export const waitsOnHim = waitsOnOwner;

export function vanishedWork(root, cfg, {nowMs = Date.now(), days = 2} = {}) {
  const dir = cfg.recordsDir || 'records';
  const log = gitOut(root, ['log', `--since=${new Date(nowMs - days * DAY).toISOString()}`, '--diff-filter=D', '--format=%x00%H', '--name-only', '--', `${dir}/work`], 8000);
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
    const id = p.split('/').pop().replace(/\.md$/, ''), title = (/^title: (.*)$/m.exec(gitOut(root, ['show', `${sha}^:${p}`], 5000)) || [])[1] || '';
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
    .map(w => ({w, date: newestWordDate(w), owner: waitsOnOwner(w)}))
    .sort((a, b) => Number(b.owner) - Number(a.owner) || a.date.localeCompare(b.date) || a.w.id.localeCompare(b.w.id));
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

const LABEL = {noHolder: n => `${n} open with no holder`, loose: n => `${n} branches no record holds`, backlog: n => `${n} in the backlog`, pastDue: n => `${n} past due`};

export function healthLines(root, cfg, opts = {}) {
  const {counts, over, stale, limits, nowZ, gone} = recordHealth(root, cfg, opts), out = [];
  if (gone.length) {
    out.push(`WORK THAT VANISHED (${gone.length}): deleted from the records in the last two days with no landing, fate or other item naming it.`,
      '  Put each back (git checkout <commit>^ -- records/work/<id>.md), then close it with `recollector item done` or `item decline`, which leave a line.',
      ...gone.slice(0, 8).map(g => `- ${g.id} (deleted in ${g.sha}): ${clip(g.title, 100)}`), ...(gone.length > 8 ? [`  + ${gone.length - 8} more`] : []));
  }
  if (over.length) {
    out.push(`RECORD OUT OF HAND: ${over.map(k => LABEL[k](counts[k].toLocaleString('en-US'))).join(', ')} (${counts.open} open).`,
      '  Fix: start an integrator session now with the brief from `recollector integrator`,',
      '  and tell the owner in your next message that you did. Building waits on nothing; the integrator works beside it.');
  } else out.push(`RECORD HEALTHY: ${counts.open} open, ${counts.noHolder} with no holder, ${counts.loose} loose branches, ${counts.backlog} in the backlog.`);
  if (stale.length) {
    out.push(`OWNER WORDS OLDER THAN ${limits.staleDays} DAYS (${stale.length}): newer words or the live product may have overtaken these. Before you act on one or pass`,
      '  it on, read their newer words on it. Where they or the live product contradict it, the newer one wins: rewrite it citing them.',
      '  Finding no newer words is not a contradiction: it stands. Never put an overtaken record to the owner as a question.');
    for (const {w, date, owner} of stale.slice(0, 5)) {
      const age = formatAge(Math.max(0, nowZ.epochMs - Date.parse(`${date}T12:00:00Z`))).replace(/ \d+h$/, '');
      out.push(`- ${w.id}: last word ${date} (${age} ago)${owner ? ', and it waits on the owner' : ''} | next: ${clip(w.next || 'none', 90)}`);
    }
    if (stale.length > 5) out.push(`  + ${stale.length - 5} more: recollector integrator`);
  }
  return out;
}

export function integratorBrief(root, cfg, opts = {}) {
  const {counts, stale, limits} = recordHealth(root, cfg, opts);
  const project = String(cfg.raw?.name || cfg.raw?.project || 'this project').trim();
  return [
    `You are the lead's integrator on ${project}. You keep the record true so no work is lost. You build no features.`,
    '',
    `Now: ${counts.open} open items, ${counts.noHolder} with no holder, ${counts.loose} branches no record holds, ${counts.backlog} in the backlog, ${counts.pastDue} past due, ${stale.length} citing only words from more than ${limits.staleDays} days ago.`,
    '',
    'Your work, in this order:',
    '1. Land procedure and Recollector fixes the lead approved within the hour; a procedure fix never waits.',
    '2. Give every open item a holder, and every branch a record or a line in handover/dispositions.tsv.',
    '3. Sort the backlog to zero: each line ends done (with proof it is in the app), dropped for a reason, or open under a job with an owner.',
    '4. Check each item that cites only old words against newer words (records/words) and the live product. Where they',
    '   contradict it, the newer one wins: rewrite it yourself, citing the words that overtook it. Never put an overtaken record',
    '   to the owner as a question. Only two recent statements that disagree, with nothing newer to settle them, go to the lead.',
    '5. Not finding words is never a reason to archive, close or rewrite anything: it stands until something newer contradicts it.',
    '   Archive a decision one at a time with `recollector burn --archive <id> --because "<the contradiction>"`.',
    '6. Never delete a record file by hand. Close an item only with `recollector item done` (what it was for is done in the app and',
    '   cannot be taken back; a merge alone is not done) or `item decline` (dropped by the owner\'s words, named), so its fate stays on the record.',
    '7. A rule about how a job is done is a step of that job\'s one procedure, ending with its cites (`recollector decide',
    '   --into <procedure>`). Folding decisions or rewriting a procedure keeps every rule: a step backed by owner words stays until',
    '   newer words replace it. `recollector procedures --lost` names each that fell out: put it back, or name the words that replaced it.',
    '',
    'Run `recollector today` at the start of each turn. Report to the lead by team mail when its top line reads RECORD HEALTHY.',
    ...(stale.length ? ['', 'Oldest first, the ones that wait on the owner leading:', ...stale.slice(0, 40).map(({w, date, owner}) => `- ${w.id} (last word ${date}${owner ? ', waits on the owner' : ''})`)] : []),
  ];
}

export function cmdIntegrator(root, cfg) {
  let loose;
  try { const mailed = incoming(root, cfg), named = new Set(mailed.map(n => n.branch)); loose = mailed.length + unrecorded(root, cfg).filter(b => !named.has(b.branch)).length; } catch {}
  for (const l of integratorBrief(root, cfg, {loose})) console.log(l);
}


const FILLER = String.raw`(?:(?:ok(?:ay|ie dokie)?|yes|yeah|yep|so|cool|boom|alright|right|well|now|please|pls|plz|and|also|btw|oh|hey|great|nice|sweet|perfect|sure|dude|bro|bruh)[\s,.!]+)*`;
const OPENERS = String.raw`(?:(?:let'?s|can you|could you|will you|would you|please|pls|plz|just|we should|we need to)\s+){0,2}(?:also\s+|pls\s+|plz\s+|please\s+|just\s+)?`;
const VERBS = ['make', 'finalise', 'finalize', 'publish', 'ship', 'build', 'fix', 'add', 'remove', 'put', 'send', 'launch', 'get',
  'run', 'use', 'update', 'change', 'create', 'write', 'check', 'double check', 'test', 'deploy', 'release', 'land', 'merge', 'start', 'stop',
  'delete', 'move', 'keep', 'give', 'show', 'set', 'work on', 'finish', 'redo', 'rebuild', 'turn', 'bring', 'drop', 'cut',
  'switch', 'install', 'redesign', 'rename', 'replace', 'find', 'enable', 'disable', 'link', 'upgrade'];
const NEED = /\b(?:needs? to (?:have|be|include|show|say|mention|use|go|get)|must (?:have|be))\b/i;
const ARCH_SOURCE_RE = /\.(?:md|txt|tsv)(?:#L\d+)?$/i;
const NON_ORDER_CODE_RE = /\{\s*(?:\/\/|"[^"]+"\s*:)|(?:^|\s)[\w-]+\.(?:jsonc?|toml|ya?ml)\b[\s\S]*\{/i;
const NON_ORDER_HEADER_RE = /^(?:his|her|their)\s+words,\s+dictated\b/i;
const NON_ORDER_STATUS_RE = /^(?:test|tests|build|check|deploy|run|merge|push)\s+(?:done|passed|failed|ok|finished|green|complete|ready)[.!]?$/i;
const NON_ORDER_IDIOM_RE = /^get\s+a\s+grip\b/i;
const INTERROGATIVE_RE = /^(?:why|how|what|who|where|when|is|are|was|were|did|does|do)\b/i;
const POLITE_ASK_RE = /^(?:can|could|will|would)\s+you\b/i;
const EPISTEMIC_MUST_RE = /\b(?:you|it|he|she|they|that|this)\s+must\s+be\s+\w+ing\b|\bwhatever\s+must\s+be\b/i;
const ORDER_QUERY_STOP = new Set([...COMMON, 'version', 'versions', 'item', 'items', 'thing', 'things', 'stuff', 'make', 'build', 'work', 'start', 'send', 'give', 'need', 'needs', 'also', 'well', 'then']);

export function isOrder(quote, extraVerbs = []) {
  const text = String(quote || '').trim();
  if (!text || /^@["/]/.test(text) || NON_ORDER_CODE_RE.test(text) || NON_ORDER_HEADER_RE.test(text) || NON_ORDER_STATUS_RE.test(text) || NON_ORDER_IDIOM_RE.test(text)) return false;
  const lead = text.replace(/^(?:(?:dude|bro|bruh|man|wait|hey|oh|so|but|and|no|nope|nah|what the fuck)[\s,.!?]+)+/i, '');
  if (INTERROGATIVE_RE.test(lead) && !POLITE_ASK_RE.test(lead)) return false;
  const verbs = [...VERBS, ...extraVerbs].map(v => v.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s+/g, '\\s+')).join('|');
  return new RegExp(`^${FILLER}${OPENERS}(?:${verbs})\\b`, 'i').test(text) || (NEED.test(text.slice(0, 180)) && !EPISTEMIC_MUST_RE.test(text));
}

function heldCites(root, cfg, items, decisions, procedures) {
  const cited = new Set(), addText = txt => { for (const c of extractCitedWordIds(txt)) cited.add(c); };
  for (const r of [...items, ...decisions, ...procedures]) addText(r.rawText || `${Object.values(r.meta || {}).join('\n')}\n${r.body || ''}`);
  if (root && cfg) {
    for (const p of [join(root, cfg.recordsDir, 'backlog.md'), laneLogFile(root, cfg)]) if (existsSync(p)) try { addText(readFileSync(p, 'utf8')); } catch {}
    const walkArch = dir => {
      if (!existsSync(dir)) return;
      for (const d of readdirSync(dir, {withFileTypes: true})) {
        const p = join(dir, d.name);
        if (d.isDirectory()) walkArch(p);
        else if (/\.(?:md|tsv)$/.test(d.name)) try { addText(readFileSync(p, 'utf8')); } catch {}
      }
    };
    walkArch(join(root, cfg.recordsDir, 'archive'));
  }
  return cited;
}

export function unheldOrders(root, cfg, {wordsData = null, items = null, decisions = null, procedures = null, now = null} = {}) {
  const words = wordsData || loadWords(root, cfg);
  const cited = heldCites(root, cfg, items || loadWork(root, cfg).items, decisions || loadDecisions(root, cfg).items, procedures || loadProcedures(root, cfg).items);
  const days = Number(cfg.orders?.days ?? 7), extra = Array.isArray(cfg.orders?.verbs) ? cfg.orders.verbs : [];
  const today = (now?.stamp || new Date().toISOString()).slice(0, 10);
  const since = new Date(Date.parse(`${today}T00:00:00Z`) - Math.max(0, days - 1) * DAY).toISOString().slice(0, 10);
  return words.allEntries
    .filter(w => w.date >= since && !w.note && w.source !== 'relay' && !ARCH_SOURCE_RE.test(String(w.source || '')) && !w.supersededBy && !cited.has(w.cite) && isOrder(w.quote, extra))
    .sort((a, b) => `${a.date} ${a.time}`.localeCompare(`${b.date} ${b.time}`));
}

function orderTokens(text) {
  const out = new Set();
  for (const raw of String(text || '').toLowerCase().replace(/[^a-z0-9.\-]+/g, ' ').split(/\s+/)) {
    const tok = raw.replace(/^[.\-]+|[.\-]+$/g, '');
    if (tok.length < 3 || ORDER_QUERY_STOP.has(tok)) continue;
    out.add(tok);
    if (tok.length > 5 && /(?:ing|ed|es|s)$/.test(tok)) out.add(tok.replace(/(?:ing|ed|es|s)$/, ''));
  }
  return [...out];
}

export function matchingOrders(root, cfg, query, {wordsData = null, items = null, decisions = null, procedures = null, now = null, limit = 3, excludeCite = ''} = {}) {
  const qToks = orderTokens(query);
  if (!qToks.length) return [];
  const orders = unheldOrders(root, cfg, {wordsData, items, decisions, procedures, now}), minHits = qToks.length >= 2 ? 2 : 1, scored = [];
  for (const w of orders) {
    if (excludeCite && w.cite === excludeCite) continue;
    const hay = ` ${String(w.quote || '').toLowerCase().replace(/[^a-z0-9.\-]+/g, ' ')} `;
    let hits = 0, rareHits = 0;
    for (const tok of qToks) if (hay.includes(` ${tok}`) || (tok.length >= 5 && hay.includes(tok))) { hits++; if (tok.length >= 6) rareHits++; }
    if (hits >= minHits || (qToks.length <= 3 && rareHits >= 1)) scored.push({w, hits, rareHits});
  }
  return scored.sort((a, b) => b.hits - a.hits || b.rareHits - a.rareHits || `${b.w.date} ${b.w.time}`.localeCompare(`${a.w.date} ${a.w.time}`)).slice(0, limit).map(x => x.w);
}

const holdHow = '(hold each: item open|update --words <cite>, decide --words <cite>, or note <cite> "<why it needs nothing>")';
export const orderLine = w => `- ${String(w.time || w.date).slice(0, 16)}: "${clip(w.quote.replace(/\s+/g, ' '), 110)}" (${w.cite})`;
export function orderLines(orders, {max = 10} = {}) {
  if (!orders.length) return [];
  const head = Math.min(2, Math.floor(max / 3)), tail = max - head;
  const show = orders.length > max ? [...orders.slice(0, head), ...orders.slice(-tail)] : orders;
  return [`ORDERS NOBODY HOLDS (${orders.length}, oldest first ${holdHow}):`, ...show.map(orderLine),
    ...(orders.length > show.length ? [`  + ${orders.length - show.length} more between them: recollector orders`] : [])];
}
export function cmdOrders(root, cfg) {
  const orders = unheldOrders(root, cfg);
  if (!orders.length) { console.log('Every order of the person in the window is held by an item, a decision or a note.'); return; }
  console.log(`ORDERS NOBODY HOLDS (${orders.length}, oldest first ${holdHow}):`);
  for (const w of orders) console.log(orderLine(w));
}

export function owedRules(decisions, product = '') {
  const id = product ? slugify(product) : '';
  return decisions.filter(d => d.status === 'live' && d.specs.length && !d.test && (!id || d.specs.includes(id)))
    .sort((a, b) => String(a.updated || '').localeCompare(String(b.updated || '')));
}
export const owedHow = id => `recollector decide --name ${id} --test <the test that checks it>`;
const owedRow = d => `- ${String(d.updated || '').slice(0, 10)} ${d.specs.join(',')}: ${d.title}`;
export function owedLines(decisions, {max = 3} = {}) {
  const owed = owedRules(decisions);
  return owed.length ? [`OWED (${owed.length} product rules no test checks yet, oldest first: recollector owed):`, ...owed.slice(0, max).map(d => clip(owedRow(d), 160))] : [];
}
export function cmdOwed(root, cfg, flags, rest) {
  const product = rest.join(' ').trim(), owed = owedRules(loadDecisions(root, cfg).items, product);
  if (!owed.length) { console.log(`No product rule is owed${product ? ` on ${slugify(product)}` : ''}: a test checks every one.`); return; }
  console.log(`OWED (${owed.length} product rules no test checks yet, oldest first. Make each true, write the test that checks it, then: ${owedHow('<id>')}):`);
  const cap = flags.full ? owed.length : 20;
  for (const d of owed.slice(0, cap)) console.log(`${clip(owedRow(d), 200)} [${d.id}]`);
  if (owed.length > cap) console.log(`  + ${owed.length - cap} more: recollector owed${product ? ` ${product}` : ''} --full`);
}


const FAIL_WINDOW_MS = 3 * 3600e3;
export const FAILURES = [
  ['out of disk', /\bNo space left on device\b|\bENOSPC\b|\bdisk (?:is )?full\b|\bnot enough (?:free )?disk\b/i],
  ['out of memory', /\bOut of memory\b|\bENOMEM\b|\bCannot allocate memory\b|\bJavaScript heap out of memory\b|\boom-?kill\w*\b|\bexit (?:code |status )?137\b|(?:^|\n)\s*Killed\s*(?:$|\n)|\bsignal 9\b|\bSIGKILL\b/i],
];
const failuresFile = root => gitStateFile(root, 'recollector-failures.tsv');
const QUOTED_LINE = /^\s*(?:[-*>#|]|\d+[.)]\s|\d{4}-\d\d-\d\d)|["\u201c\u201d]/;
const READS_RECORDS = /\brecords\/|\brecollector\b|\bgit (?:log|show|grep|diff)\b|\b(?:grep|rg|cat|less|head|tail|sed -n)\b[^|;&]*\.(?:md|tsv|jsonl?)\b/;

export const failureKind = output => FAILURES.find(([, re]) => re.test(String(output || '').slice(-200000)))?.[0] || '';
export const errorLines = (stdout, command = '') => (READS_RECORDS.test(String(command)) ? '' : String(stdout || '').slice(-200000).split('\n').filter(l => l.length <= 300 && !QUOTED_LINE.test(l)).join('\n'));

export function noteFailure(root, input) {
  const r = input?.tool_response || {}, command = String(input?.tool_input?.command || '');
  const out = typeof r === 'string' ? errorLines(r, command) : `${errorLines(r.stdout, command)}\n${r.stderr || ''}`;
  const kind = failureKind(out);
  if (!kind) return '';
  const cmd = String(input?.tool_input?.description || command).replace(/\s+/g, ' ');
  try { appendRowAtomic(failuresFile(root), `${new Date().toISOString()}\t${kind}\t${clip(cmd, 120)}`); } catch {}
  return kind;
}

export function sameFailureLines(root, {nowMs = Date.now()} = {}) {
  const f = failuresFile(root);
  if (!existsSync(f)) return [];
  const rows = readFileSync(f, 'utf8').split('\n').map(l => l.split('\t')).filter(r => r.length >= 3 && nowMs - Date.parse(r[0]) <= FAIL_WINDOW_MS);
  const out = [];
  for (const [kind] of FAILURES) {
    const hits = rows.filter(r => r[1] === kind);
    if (hits.length < 2) continue;
    const at = hits.slice(-3).map(r => r[0].slice(11, 16)).join(', ');
    out.push(`SAME FAILURE ${hits.length} TIMES: ${kind} (${at} UTC, last: ${hits.at(-1)[2]}). Retrying as it is fails again. Fix the cause first: measure what the job needs, free that much ${kind === 'out of disk' ? 'disk' : 'memory'} (stop other jobs, delete what you made), then run it alone.`);
  }
  return out;
}


const JOB_WORDS = new Set(['build', 'sign', 'walk', 'release', 'publish', 'assemble', 'apk', 'aab', 'bundle', 'package', 'msix', 'deploy', 'ipa', 'upload']);
const READERS = new Set(['grep', 'rg', 'cat', 'sed', 'awk', 'head', 'tail', 'ls', 'find', 'git', 'echo', 'printf', 'cd', 'test', 'wc', 'diff',
  'jq', 'less', 'sort', 'uniq', 'cut', 'tr', 'stat', 'file', 'sha256sum', 'du', 'mkdir', 'cp', 'mv', 'rm', 'touch', 'which', 'ps', 'kill',
  'true', 'false', 'unzip', 'tar', 'ln', 'chmod', 'cmp', 'xxd', 'tee', 'curl', 'gh', 'date', 'sleep', 'pgrep', 'fold']);
const WRAPPERS = new Set(['timeout', 'nohup', 'env', 'time', 'exec', 'setsid', 'nice', 'sudo', 'xargs']);
const SHELL_WORDS = new Set(['do', 'then', 'else', 'elif', 'if', 'while', 'until', '!', '{', '}', 'done', 'fi', 'esac']);
const gapsFile = (root, cfg) => join(root, cfg.recordsDir, 'lanes', 'gaps.tsv');
const oneLine = s => String(s || '').replace(/[\t\r\n]+/g, ' ').trim();
const readTsvRows = file => (existsSync(file) ? readFileSync(file, 'utf8').split('\n').filter(Boolean).map(l => l.split('\t')) : []);

export function jobWords(command) {
  const text = String(command || '').replace(/<<-?\s*['"]?(\w+)['"]?[^\n]*\n[\s\S]*?\n\s*\1\s*(?:\n|$)/g, '\n')
    .replace(/'[^']*'|"(?:[^"\\]|\\.)*"/g, ' ').replace(/\\[()]/g, ' ');
  if (/\s--test\b|\brecollector(?:\.mjs)?\b/.test(text)) return [];
  const found = new Set();
  for (const seg of text.split(/&&|\|\||[;|\n()]/)) {
    const tokens = seg.trim().split(/\s+/).filter(Boolean);
    while (tokens.length && (/^[A-Za-z_]\w*=/.test(tokens[0]) || WRAPPERS.has(tokens[0]) || SHELL_WORDS.has(tokens[0]) || /^\d+[smh]?$/.test(tokens[0]) || /^-/.test(tokens[0]))) tokens.shift();
    if (!tokens.length || READERS.has(basename(tokens[0])) || tokens[0] === 'for' || tokens[0] === 'case') continue;
    for (const token of tokens) {
      if (token.startsWith('-') || token.startsWith('$')) continue;
      for (const word of basename(token).split(/[^A-Za-z0-9]+|(?<=[a-z])(?=[A-Z])/).map(w => w.toLowerCase())) if (JOB_WORDS.has(word)) found.add(word);
    }
  }
  return [...found];
}

export function coveredBy(procs, command) {
  const scripts = [...String(command).matchAll(/[\w./-]+\.(?:sh|mjs|cjs|js|py)\b/g)].map(m => basename(m[0]));
  return procs.filter(p => onMatchers(p.on).some(m => m.test(command)) || (p.tool && scripts.some(s => p.tool.includes(s))));
}

export function noteJobGap(root, cfg, lane, command, {procs = null} = {}) {
  const words = jobWords(command);
  if (!words.length || coveredBy(procs || loadProcedures(root, cfg).items, command).length) return '';
  return withRecordsLock(root, () => {
    const nowZ = nowInZone(cfg), file = gapsFile(root, cfg), cmd = clip(oneLine(command), 300);
    if (readTsvRows(file).some(([st, , , c]) => c === cmd && nowZ.epochMs - stampMs(st, cfg, nowZ) < 10 * 60000)) return '';
    appendRowAtomic(file, `${nowZ.stamp}\t${lane?.id || ''}\t${words.join(',')}\t${cmd}`);
    return `NO PROCEDURE for this job (${words.join(', ')}): write or extend one this turn, its on: or tool: naming this command. The gap is logged and stays on the board until a procedure covers it.`;
  });
}

export function uncoveredJobs(root, cfg, {lane = null, days = 7, procs = null} = {}) {
  const nowZ = nowInZone(cfg), all = procs || loadProcedures(root, cfg).items, seen = new Set(), out = [];
  for (const [stamp, id, , command] of readTsvRows(gapsFile(root, cfg)).reverse()) {
    if (!command || seen.has(command) || (lane && id && id !== lane.id) || nowZ.epochMs - stampMs(stamp, cfg, nowZ) > days * DAY) continue;
    seen.add(command);
    const now = jobWords(command);
    if (now.length && !coveredBy(all, command).length) out.push({stamp, lane: id, words: now, command});
  }
  return out;
}

export function gapBoardLines(root, cfg, {lane = null, compact = false} = {}) {
  const max = compact ? 3 : 8, jobs = uncoveredJobs(root, cfg, {lane});
  if (!jobs.length) return [];
  return [`JOBS WITHOUT A PROCEDURE (${jobs.length}, write or extend one: its on: or tool: names the command):`,
    ...jobs.slice(0, max).map(j => `- ${j.stamp.slice(5, 16)} ${j.words.join(', ')}: ${clip(j.command, compact ? 90 : 140)}`),
    ...(jobs.length > max ? [`  + ${jobs.length - max} more in ${cfg.recordsDir}/lanes/gaps.tsv`] : [])];
}


export const DEFAULT_GATE_PATTERNS = [
  {name: 'pro', re: /\bpro\b/i},
  {name: 'unlock', re: /\bunlock(?:ed|s|ing)?\b/i},
  {name: 'price', re: /\bpric(?:e|es|ing)\b|\$\d+(?:\.\d{2})?/i},
  {name: 'trial', re: /\btrial\b/i},
  {name: 'test-limit', re: /\b(?:test\s+(?:limit|mode|clip|restriction|only)|\d+\s*(?:s|sec|seconds?)\s+(?:limit|test|cap|max))\b/i},
  {name: 'limit', re: /\b(?:limit(?:ed|s)?|paywall|upgrade|subscri(?:be|ption))\b/i},
];
const TEXT_EXTS = new Set(['.html', '.htm', '.js', '.mjs', '.cjs', '.ts', '.tsx', '.jsx', '.css', '.json', '.md', '.txt', '.svg', '.xml']);
const SKIP_DIRS = new Set(['node_modules', '.git', 'dist', '.wrangler', '.next']);

function compilePatterns(cfg) {
  const custom = cfg?.raw?.deployNotes?.gates;
  if (!Array.isArray(custom) || !custom.length) return DEFAULT_GATE_PATTERNS;
  return custom.map(e => (typeof e === 'string' ? {name: e, re: new RegExp(e, 'i')} : {name: e.name || e.pattern, re: new RegExp(e.pattern, e.flags || 'i')}));
}

function collectFiles(targetPath, out = []) {
  const st = statSync(targetPath);
  if (st.isFile()) { out.push(targetPath); return out; }
  if (!st.isDirectory()) return out;
  for (const e of readdirSync(targetPath, {withFileTypes: true})) {
    if (e.isDirectory()) { if (!SKIP_DIRS.has(e.name)) collectFiles(join(targetPath, e.name), out); }
    else if (e.isFile() && TEXT_EXTS.has(extname(e.name).toLowerCase())) out.push(join(targetPath, e.name));
  }
  return out.sort();
}

export function scanGates(targetPath, {patterns = DEFAULT_GATE_PATTERNS, maxBytes = 2 << 20} = {}) {
  if (!targetPath || !existsSync(targetPath)) fail(`deploy target not found: ${targetPath}`);
  const baseDir = statSync(targetPath).isDirectory() ? targetPath : resolve(targetPath, '..'), gates = [];
  for (const file of collectFiles(targetPath)) {
    let buf;
    try { if (statSync(file).size > maxBytes) continue; buf = readFileSync(file); } catch { continue; }
    if (buf.subarray(0, 8192).includes(0)) continue;
    const rel = posix(relative(baseDir, file)) || file, lines = buf.toString('utf8').split(/\r?\n/);
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      if (!line.trim()) continue;
      const norm = line.replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/[_-]+/g, ' ');
      for (const p of patterns) if (p.re.test(line) || p.re.test(norm)) { gates.push({file: rel, line: i + 1, gate: p.name, text: clip(line, 160)}); break; }
    }
  }
  return gates;
}

export function deployNotes(root, cfg, {product, targetPath = '', procedureId = '', full = false} = {}) {
  if (!product) fail('usage: recollector deploy-notes <product> [path]');
  const spec = readRecords(root, cfg, 'specs', {product}), procs = readRecords(root, cfg, 'procedures').items;
  const deployProc = procedureId ? procs.find(p => p.id === procedureId) : procs.find(p => /\bdeploy\b/i.test(`${p.id} ${p.title} ${p.when}`));
  const procedureText = deployProc ? printProcedure(deployProc, root, cfg) : '';
  const absTarget = targetPath ? resolve(root, targetPath) : '';
  const gates = absTarget ? scanGates(absTarget, {patterns: compilePatterns(cfg)}) : [];
  const lines = [`DEPLOY NOTES: ${spec.id}`];
  if (procedureText) lines.push('', ...(full ? procedureText.split('\n') : procedureText.split('\n').slice(0, 6)));
  lines.push('', `SPEC ${spec.id} (check every gate below against the person's words before deploying):`);
  if (spec.rules.length) lines.push('RULES AND RULINGS:', ...(full ? spec.rules : spec.rules.slice(0, 12)));
  if (spec.tagged.length) lines.push("THE PERSON'S WORDS ON IT:", ...(full ? spec.tagged : spec.tagged.slice(0, 10)));
  if (!spec.rules.length && !spec.tagged.length) lines.push(`  (no spec recorded for "${spec.id}" yet)`);
  if (absTarget) {
    lines.push('', `GATES FOUND ON ${posix(relative(root, absTarget)) || '.'} (${gates.length}):`);
    if (!gates.length) lines.push('  (none)');
    else {
      const cap = full ? gates.length : 40;
      for (const g of gates.slice(0, cap)) lines.push(`- ${g.file}:${g.line} [${g.gate}]: ${g.text}`);
      if (gates.length > cap) lines.push(`  + ${gates.length - cap} more: rerun with --full`);
      lines.push('Check every gate above against the spec. Remove any gate the owner never asked for before deploying.');
    }
  }
  return {product: spec.id, spec, procedure: deployProc || null, gates, lines};
}

export function cmdDeployNotes(root, cfg, flags, pos) {
  const product = pos[0] || '', targetPath = flags.path || pos[1] || '';
  const res = deployNotes(root, cfg, {product, targetPath, procedureId: typeof flags.procedure === 'string' ? flags.procedure : '', full: Boolean(flags.full)});
  for (const line of res.lines) console.log(line);
}
