import {existsSync, readFileSync} from 'node:fs';
import {basename, join} from 'node:path';
import {BOARD_BUDGET_BYTES, CLOSED_STATUSES, COMMON, appendRowAtomic, clip, extractCitedWordIds, fail, formatAge, gitStateFile, isLiveWork, isPersonWords, isRelayPrompt, laneConfig, laneGoals, laneGroup, laneItems, laneLogFile, laneWordsMatch, latestItemTimestamp, loadDecisions, loadProcedures, loadWords, loadWork, matchesHolder, nowInZone, optionText, parkedTopicsLine, parseList, parseTimestamp, proofsOnBranch, readRecords, shortStamp, stampMs, withRecordsLock, writeItem, fetchProofs, activeMission, readCache} from './core.mjs';
import {projectBoardLines} from './projects.mjs';
import {choiceBoardLines, markLeftOpenShown} from './choice.mjs';
import {
  buildTagCounts, cleanBranchRef, compileTokenMatcher, formatRunOneLine, itemMatchTokens,
  listMailEntries, listReturnEntries, loadRuns, scanGitRefs,
} from './watch.mjs';
import {formatYourMove, unpushedLines, yourMoves} from './brief.mjs';

const DAY = 24 * 3600e3;
const LANE_STALE_HOURS = {flight: 6, waiting: 24};
const BOARD_LEVELS = [
  {title: 80, holder: 20, next: 70, flight: 10, words: 3, wordLen: 180, goalLen: 260, landed: 4, activity: 5, other: 4, act: 140},
  {title: 64, holder: 16, next: 56, flight: 8, words: 3, wordLen: 140, goalLen: 200, landed: 3, activity: 4, other: 3, act: 110},
  {title: 52, holder: 0, next: 44, flight: 7, words: 2, wordLen: 110, goalLen: 150, landed: 2, activity: 3, other: 2, act: 90},
  {title: 44, holder: 0, next: 0, flight: 6, words: 2, wordLen: 90, goalLen: 110, landed: 2, activity: 2, other: 2, act: 80},
  {title: 38, holder: 0, next: 0, flight: 4, words: 1, wordLen: 80, goalLen: 90, landed: 1, activity: 1, other: 1, act: 70},
];


const AT_CMD = String.raw`(?:^|[\n;&|(]\s*)(?:[A-Za-z_]\w*=\S*\s+)*(?:(?:bash|nohup|timeout\s+\S+)\s+)*`;
const REPEAT_RUNS = 3, REPEAT_HOURS = 24, REPEAT_SHAPE = 'shape:';
const INTERPRETERS = new Set(['bash', 'sh', 'node', 'python', 'python3', 'bun', 'deno']);
const CMD_WRAPPERS = new Set(['timeout', 'nohup', 'env', 'time', 'exec', 'setsid', 'nice']);
const journalFile = (root, cfg) => join(root, cfg.recordsDir, 'lanes', 'journal.tsv');

function journalEvents(cfg) {
  const entries = Array.isArray(cfg.journal) ? cfg.journal : (Array.isArray(cfg.raw?.journal) ? cfg.raw.journal : []);
  return entries.filter(e => e && typeof e.match === 'string' && typeof e.say === 'string').flatMap(e => {
    try { return [[new RegExp(AT_CMD + e.match), m => e.say.replace(/\$(\d)/g, (_, i) => m[Number(i)] || '')]]; } catch { return []; }
  });
}

export function laneActivity(root, cfg, lane, hours = 12, limit = 10) {
  const file = journalFile(root, cfg);
  if (!existsSync(file)) return [];
  const nowZ = nowInZone(cfg);
  return readFileSync(file, 'utf8').split('\n').filter(Boolean).map(l => l.split('\t'))
    .filter(([st, id]) => (!lane || id === lane.id) && nowZ.epochMs - stampMs(st, cfg, nowZ) < hours * 3600000)
    .slice(-limit).reverse();
}

export function hookTool(root, cfg, lane, input) {
  if (!lane) return;
  const command = String(input.tool_input?.command || '');
  if (!command) return;
  const nowZ = nowInZone(cfg), file = journalFile(root, cfg);
  for (const [re, say] of journalEvents(cfg)) {
    const m = re.exec(command);
    if (!m) continue;
    const what = say(m).replace(/[\t\r\n]+/g, ' ').slice(0, 200);
    withRecordsLock(root, () => {
      const recent = existsSync(file) ? readFileSync(file, 'utf8').split('\n').slice(-30) : [];
      if (recent.some(l => { const [st, id, w] = l.split('\t'); return id === lane.id && w === what && nowZ.epochMs - stampMs(st, cfg, nowZ) < 3600000; })) return;
      appendRowAtomic(file, `${nowZ.stamp}\t${lane.id}\t${what}`);
    });
  }
}

export function scriptsRun(command) {
  const out = new Set(), text = String(command);
  if (/\s--test\b/.test(text)) return [];
  for (const seg of text.split(/&&|\|\||[;&|\n()]/)) {
    const tokens = seg.trim().split(/\s+/).filter(Boolean);
    while (tokens.length && (/^[A-Za-z_]\w*=/.test(tokens[0]) || CMD_WRAPPERS.has(tokens[0]) || /^\d+[smh]?$/.test(tokens[0]))) tokens.shift();
    if (!tokens.length) continue;
    let p = INTERPRETERS.has(tokens[0].replace(/^.*\//, '')) ? (tokens.slice(1).find(t => !t.startsWith('-')) || '') : /\//.test(tokens[0]) ? tokens[0] : '';
    p = p.replace(/^["']|["']$/g, '');
    if (!/\.(?:sh|mjs|cjs|js|py)$/.test(p) || /node_modules|\.test\.(?:mjs|js)$|\brecollector\.mjs$/.test(p)) continue;
    out.add(p.replace(/^\.\//, ''));
  }
  return [...out];
}

export function commandShape(command) {
  let text = String(command).trim();
  if (/<</.test(text)) text = text.split('\n')[0];
  if (/\s--test\b|\brecollector\.mjs\b/.test(text) || text.length < 120 || text.split(/&&|\|\||[;|\n]/).filter(x => x.trim()).length < 3) return null;
  return text.replace(/'[^']*'|"(?:[^"\\]|\\.)*"/g, 'Q').replace(/\b[0-9a-f]{7,40}\b/g, 'H').replace(/\d+/g, 'N').replace(/\s+/g, ' ').slice(0, 300);
}

export function repeatedUnnamed(root, cfg, procText = null) {
  const file = gitStateFile(root, 'recollector-commands.tsv');
  if (!existsSync(file)) return [];
  const since = Date.now() - REPEAT_HOURS * 3600e3, counts = new Map();
  for (const line of readFileSync(file, 'utf8').split('\n')) { const [at, p] = line.split('\t'); if (p && Date.parse(at) >= since) counts.set(p, (counts.get(p) || 0) + 1); }
  const text = procText ?? readRecords(root, cfg, 'procedures').items.map(p => p.rawText || `${JSON.stringify(p.meta || {})}\n${p.body || ''}`).join('\n');
  const covered = p => (!p.startsWith(REPEAT_SHAPE) ? text.includes(basename(p)) : (() => { const sc = scriptsRun(p.slice(REPEAT_SHAPE.length)); return sc.length > 0 && sc.every(s => text.includes(basename(s))); })());
  return [...counts].filter(([p, n]) => n >= REPEAT_RUNS && !covered(p)).map(([path, n]) => ({path, n}));
}

export const repeatName = p => (p.startsWith(REPEAT_SHAPE) ? `the command \`${clip(p.slice(REPEAT_SHAPE.length), 110)}\`` : p);

export function noteRepeats(root, cfg, input) {
  const cmd = input.tool_input?.command || '', shape = commandShape(cmd), keys = [...scriptsRun(cmd), ...(shape ? [REPEAT_SHAPE + shape] : [])];
  if (!keys.length) return '';
  const stamp = new Date().toISOString();
  try { appendRowAtomic(gitStateFile(root, 'recollector-commands.tsv'), keys.map(p => `${stamp}\t${p}`).join('\n')); } catch { return ''; }
  return repeatedUnnamed(root, cfg).filter(r => keys.includes(r.path) && r.n === REPEAT_RUNS)
    .map(r => `REPEATED WORK: ${repeatName(r.path)} ran ${r.n} times in ${REPEAT_HOURS} hours and no playbook's tool covers it. Recollector: work done often becomes the job's one tool, that turn. Make it now (in the tools folder, named on its playbook's tool: line), or use the tool its playbook already names.`).join('\n');
}


export function laneLine(w, cfg, nowZ, compact = false, L = compact ? BOARD_LEVELS[0] : null, proofHit = null) {
  const ms = stampMs(w.updated, cfg, nowZ), age = ms ? nowZ.epochMs - ms : 0, group = laneGroup(w);
  const dueTs = w.due ? parseTimestamp(w.due, nowZ.offsetMs, cfg.timezone) : null, pastDue = Boolean(dueTs && dueTs.epochMs < nowZ.epochMs && !['parked', 'idea'].includes(group));
  const stale = (pastDue || (ms && (group === 'flight' || group === 'waiting') && age > (group === 'waiting' ? LANE_STALE_HOURS.waiting : LANE_STALE_HOURS.flight) * 3600000)) ? ' STALE' : '';
  const waitNext = w.status !== 'parked' && group !== 'waiting' && !w.agent_note && !(w.words || []).length && /(?:^|[.;]\s*)waits?\s+(?:after|until)\b/i.test(w.next || ''), noteText = w.agent_note || (waitNext ? w.next : '');
  const parts = [
    clip(w.title, L ? L.title : 120),
    ...(w.holder && (!L || L.holder) ? [clip(w.holder, L ? L.holder : 40)] : []),
    ...(w.next && !waitNext && (!L || L.next) ? [`next: ${clip(w.next, L ? L.next : 110)}`] : []),
    ...(noteText && (!L || L.next) ? [`NOTE (the agent's, not the person's): ${clip(noteText, L ? L.next : 110)}`] : []),
    ...(w.due ? [`due ${shortStamp(w.due)}`] : []),
    ...(proofHit ? [compact ? 'PROOF ON BRANCH: close it' : `PROOF ON BRANCH: close it (${proofHit.sha} on ${proofHit.branch})`] : []),
  ];
  return `- ${parts.join(' | ')} (${ms ? `${w.due ? 'moved ' : ''}${formatAge(age)}` : 'no time'} ago${stale}) [${w.id.slice(0, 40)}]`;
}

export function laneBoard(root, cfg, lane, {compact = false, level = 0, holder = '', hooks = null, proofHits = null, recordLeftOpen = true, pre = null} = {}) {
  const L = compact ? BOARD_LEVELS[level] : null, nowZ = nowInZone(cfg), out = [];
  const wordsData = pre?.wordsData || loadWords(root, cfg), {byCite, allEntries} = wordsData;
  const work = pre?.work || loadWork(root, cfg).items, decisions = pre?.decisions || loadDecisions(root, cfg).items;
  const scopeTitle = holder ? `holder ${holder}` : lane ? `lane ${lane.id}, ${clip((lane.holder || 'the lead').replace(/\s*[(;][\s\S]*$/, ''), 60)}` : 'project overview';
  out.push(lane ? `BOARD: ${lane.name} (${scopeTitle}), ${nowZ.stamp}` : `BOARD: ${scopeTitle}, ${nowZ.stamp}`);
  if (hooks?.boardHeadLines) out.push(...hooks.boardHeadLines(root, cfg, {full: !compact, wordsData, work, lane}));
  const moves = yourMoves(work, cfg, nowZ, lane), moveIds = new Set(moves.map(w => w.id));
  if (moves.length) {
    const maxM = L ? Math.max(L.other, 4) : Infinity;
    out.push(`YOUR MOVES (${moves.length}):`);
    for (const w of moves.slice(0, maxM)) out.push(formatYourMove(w, cfg, nowZ, L));
    if (moves.length > maxM) out.push(`  + ${moves.length - maxM} more: recollector board${lane ? ` ${lane.id}` : ''}`);
  }
  out.push(...unpushedLines(root, cfg));
  if (lane) {
    const goal = laneGoals(lane).map(g => ({...g, w: byCite.get(g.cite)})).filter(g => g.w);
    if (goal.length) {
      out.push("THE OWNER'S GOAL WORDS (verbatim. Anything not in their words is our call, never theirs):");
      for (const {w, excerpt} of goal) out.push(`- ${shortStamp(w.time || w.date)}: "${clip(excerpt ? `...${excerpt}...` : w.quote.replace(/\s+/g, ' '), L ? L.goalLen : 420)}"`);
    }
    const re = laneWordsMatch(lane), goalSet = new Set(laneGoals(lane).map(g => g.cite)), cutDay = nowInZone(cfg, new Date(nowZ.epochMs - 48 * 3600000)).dateStr;
    const recent = allEntries.filter(w => (!w.date || w.date >= cutDay) && w.source !== 'relay' && (!w.lane || w.lane === lane.id) && !isRelayPrompt(w.quote) && !/^\S+ return\b|^I've (?:packaged|completed|finished)\b/i.test(w.quote) && !goalSet.has(w.cite) && re && re.test(w.quote))
      .map(w => ({w, ms: stampMs(w.time || w.date, cfg, nowZ)})).filter(x => x.ms && nowZ.epochMs - x.ms < 36 * 3600000).sort((a, b) => b.ms - a.ms).slice(0, L ? L.words : 5);
    let cited = pre?.cited;
    if (!cited) { cited = new Set(); for (const r of [...work, ...decisions, ...(pre?.procs || loadProcedures(root, cfg).items)]) for (const c of extractCitedWordIds(r.rawText || `${Object.values(r.meta || {}).join('\n')}\n${r.body || ''}`)) cited.add(c); if (pre) pre.cited = cited; }
    if (recent.length) {
      out.push("THE OWNER'S NEWEST WORDS ON THIS LANE (36h, verbatim):");
      for (const {w} of recent) out.push(`- ${shortStamp(w.time || w.date)}: "${clip(w.quote.replace(/\s+/g, ' '), L ? L.wordLen : 260)}"${w.note || cited.has(w.cite) ? '' : ` [ON NO ITEM: item open or update --note ${w.cite}, or decide --words ${w.cite}]`}`);
    }
  }
  const corrupt = wordsData.parseErrors.length + loadWork(root, cfg).parseErrors.length + loadDecisions(root, cfg).parseErrors.length;
  if (corrupt) out.push(`CORRUPT RECORDS (${corrupt}): run \`recollector check\` to see and fix them.`);
  const parkedTopics = parkedTopicsLine(root, cfg, loadWork(root, cfg).items);
  if (!lane && parkedTopics) out.push(parkedTopics);
  if (!lane) {
    const fund = readRecords(root, cfg, 'fundamentals'), mission = activeMission(decisions, byCite, cfg);
    if (fund.length) out.push('FUNDAMENTALS (this project):', ...fund.map((l, i) => `${i + 1}. ${l}`));
    if (mission) out.push(clip(mission.title.replace(/^MISSION:?\s*/i, 'MISSION: '), 300));
    const newest = allEntries.filter(w => isPersonWords(w)).sort((a, b) => stampMs(b.time, cfg, nowZ) - stampMs(a.time, cfg, nowZ)).slice(0, 8);
    if (newest.length) out.push("THE PERSON'S NEWEST WORDS:", ...newest.map(w => `- ${shortStamp(w.time || w.date)}: "${clip(w.quote.replace(/\s+/g, ' '), 200)}"`));
  }
  const sent = tsv(join(root, cfg.recordsDir, 'shipped.tsv')).filter(([st, , , home]) => home !== 'the person' && nowZ.epochMs - stampMs(st, cfg, nowZ) < 24 * 3600000);
  if (sent.length) out.push(`SHIPPED (24h, ${sent.length}):`, ...sent.slice(-6).map(([st, what]) => `- ${shortStamp(st)} ${clip(what, L ? L.title : 110)}`));
  const choice = choiceBoardLines(root, cfg, work, wordsData, decisions, lane, nowZ, compact, L, recordLeftOpen);
  const re = lane ? laneWordsMatch(lane) : null;
  const touching = lane && re ? work.filter(w => w.meta.lane && w.meta.lane !== lane.id && !CLOSED_STATUSES.has(w.status) && laneGroup(w) !== 'parked' && !moveIds.has(w.id) && re.test(`${w.title} ${w.next || ''}`) && nowZ.epochMs - stampMs(w.updated, cfg, nowZ) < 48 * 3600000).sort((a, b) => stampMs(b.updated, cfg, nowZ) - stampMs(a.updated, cfg, nowZ)) : [];
  const ownScope = w => (!lane || !w.meta.lane || w.meta.lane === lane.id) && (!holder || matchesHolder(w, holder));
  const allOpen = work.filter(w => !CLOSED_STATUSES.has(w.status) && !moveIds.has(w.id) && !choice.askedIds.has(w.id));
  const items = allOpen.filter(ownScope);
  const otherOpen = allOpen.filter(w => !ownScope(w) && !['parked', 'idea'].includes(laneGroup(w)));
  const groups = {flight: [], waiting: [], next: [], idea: [], parked: []};
  for (const w of items) groups[laneGroup(w)].push(w);
  const byRecent = (a, b) => stampMs(b.updated, cfg, nowZ) - stampMs(a.updated, cfg, nowZ);
  const byOldest = (a, b) => stampMs(a.updated, cfg, nowZ) - stampMs(b.updated, cfg, nowZ) || a.id.localeCompare(b.id);
  const byBoardOrder = lane && compact ? (a, b) => Number(b.meta.lane === lane.id) - Number(a.meta.lane === lane.id) || byOldest(a, b) : byOldest;
  groups.flight.sort(byBoardOrder); groups.waiting.sort(byBoardOrder); groups.next.sort((a, b) => a.order - b.order || byRecent(a, b));
  const proofs = proofHits || proofsOnBranch(root, cfg, [...items, ...touching]);
  const section = (label, list, max = Infinity) => {
    if (!list.length) return;
    out.push(`${label} (${list.length}):`);
    for (const w of list.slice(0, max)) out.push(laneLine(w, cfg, nowZ, compact, L, proofs.get(w.id)));
    if (list.length > max) out.push(`  + ${list.length - max} more: recollector board${lane ? ` ${lane.id}` : ''}`);
  };
  if (hooks?.boardTopLines) out.push(...hooks.boardTopLines(root, cfg, {compact, level, lane, holder, nowZ, wordsData, work, cache: pre?.topCache || null}));
  if (choice.lines.length) out.push(...choice.lines);
  const byGroup = projectBoardLines({work, items, lane, holder, moveIds, askedIds: choice.askedIds, compact, level, L, line: w => laneLine(w, cfg, nowZ, compact, L, proofs.get(w.id)), byOldest});
  if (byGroup) out.push(...byGroup);
  else {
    section('IN FLIGHT', groups.flight, L ? L.flight : Infinity);
    section('WAITING', groups.waiting, compact ? 4 : Infinity);
    section('NEXT, in order', groups.next, compact ? 4 : Infinity);
    if (otherOpen.length && (lane || holder)) out.push(`Other ${holder ? 'holders' : 'lanes'}: ${otherOpen.length} open item${otherOpen.length === 1 ? '' : 's'} (recollector board).`);
  }
  if (!compact || level < 3) section("OTHER LANES' WORK THAT TOUCHES THIS LANE (48h, take your part onto an item of this lane)", touching, L ? L.other : 12);
  else if (touching.length) out.push(`Other lanes touching ${lane.id} (48h): ${touching.length} (recollector board ${lane.id}).`);
  if (lane && !items.length && !moves.length) out.push(`No items carry lane ${lane.id}. Put the live work on the board: recollector item update <id> --lane ${lane.id}`);
  const file = laneLogFile(root, cfg);
  if (existsSync(file)) {
    const landed = readFileSync(file, 'utf8').split('\n').filter(Boolean).map(l => l.split('\t')).filter(([st, id]) => (!lane || id === lane.id) && nowZ.epochMs - stampMs(st, cfg, nowZ) < 48 * 3600000).reverse();
    if (landed.length) {
      out.push(`LANDED (48h, ${landed.length}):`);
      for (const [st, , title, outcome] of landed.slice(0, L ? L.landed : 8)) out.push(`- ${shortStamp(st)}: ${clip(title, L ? L.title : 100)}${outcome && (!L || L.next) ? `: ${clip(outcome, L ? L.next : 120)}` : ''}`);
    }
  }
  const activity = hooks?.boardActivity?.(root, cfg, lane, 12, L ? L.activity : 10) || [];
  if (activity.length) {
    out.push('ACTIVITY (logged by the hook as it happened, 12h):');
    for (const [st, , what] of activity) out.push(`- ${shortStamp(st)}: ${clip(what, L ? L.act : 140)}`);
  }
  const rest = [groups.idea.length && `${groups.idea.length} ideas`, groups.parked.length && `${groups.parked.length} parked`].filter(Boolean);
  if (rest.length) out.push(`Also on the lane: ${rest.join(', ')} (recollector board${lane ? ` ${lane.id}` : ''} --all).`);
  out.push(`Keep it true the turn things change: item update <id> --next/--status --note, item done <id> --outcome --proof <commit:sha@branch|run:log|mail:commit> (logs LANDED), item open${lane ? ` --lane ${lane.id}` : ''}.`);
  return out;
}

export function laneBoardFit(root, cfg, lane, budget = BOARD_BUDGET_BYTES, hooks = null, pre = null, holder = '') {
  const data = {wordsData: pre?.wordsData || loadWords(root, cfg), work: pre?.work || loadWork(root, cfg).items, decisions: pre?.decisions || loadDecisions(root, cfg).items, procs: pre?.procs || loadProcedures(root, cfg).items, cited: pre?.cited || null, topCache: pre?.topCache || {}};
  const proofHits = pre?.proofHits || proofsOnBranch(root, cfg, data.work.filter(w => !CLOSED_STATUSES.has(w.status) && (!lane || !w.meta.lane || w.meta.lane === lane.id)));
  let lines = [];
  for (let level = 0; level < BOARD_LEVELS.length; level++) {
    lines = laneBoard(root, cfg, lane, {compact: true, level, holder, hooks, proofHits, recordLeftOpen: false, pre: data});
    if (Buffer.byteLength(lines.join('\n')) <= budget) break;
  }
  if (Buffer.byteLength(lines.join('\n')) > budget) {
    const trimmed = [], tail = `(trimmed to fit ${budget} B: recollector board${lane ? ` ${lane.id}` : ''})`;
    let used = Buffer.byteLength(tail) + 2;
    for (const l of lines) { const b = Buffer.byteLength(l) + 1; if (used + b > budget) break; trimmed.push(l); used += b; }
    trimmed.push(tail);
    lines = trimmed;
  }
  markLeftOpenShown(root, cfg, data.work, data.decisions, lane);
  return lines;
}

export function cmdBoard(root, cfg, flags, pos, hooks = null) {
  const lane = laneConfig(cfg, pos[0] || flags.lane, root), holder = optionText(flags.holder);
  for (const l of !flags.full ? laneBoardFit(root, cfg, lane, BOARD_BUDGET_BYTES, hooks, null, holder) : laneBoard(root, cfg, lane, {holder, hooks})) console.log(l);
  if (flags.all) for (const w of laneItems(root, cfg, lane).filter(w => ['idea', 'parked'].includes(laneGroup(w)))) console.log(`${laneGroup(w).toUpperCase()} ${laneLine(w, cfg, nowInZone(cfg))}`);
}


const STALE_FLIGHT_MS = 6 * 3600000, STALE_WAITING_MS = 24 * 3600000;
const EVENT_PRIORITY = {landed: 0, return: 1, run: 2, branch: 3, mail: 4};
const GENERIC_TITLE_WORDS = new Set(['lane', 'effort', 'matched', 'look', 'larger', 'smaller', 'never', 'every', 'test', 'tests', 'root', 'base', 'build', 'built', 'check', 'checks', 'return', 'returns', 'land', 'landed', 'commit', 'branch', 'file', 'files', 'work', 'item', 'items', 'pass', 'passes', 'fixed', 'ruling', 'word', 'words', 'open', 'close', 'closed', 'done', 'ready', 'move', 'moved', 'other', 'account', 'host', 'hosts', 'lead', 'sync', 'plan', 'code', 'package']);

export function staleStatus(w, cfg, nowZ) {
  const ms = stampMs(w.updated, cfg, nowZ), ageMs = ms ? Math.max(0, nowZ.epochMs - ms) : 0, group = laneGroup(w);
  const dueTs = w.due ? parseTimestamp(w.due, nowZ.offsetMs, cfg.timezone) : null;
  const pastDue = Boolean(dueTs && dueTs.epochMs < nowZ.epochMs && !['parked', 'idea'].includes(group));
  return {stale: pastDue || Boolean(ms && (group === 'flight' || group === 'waiting') && ageMs > (group === 'waiting' ? STALE_WAITING_MS : STALE_FLIGHT_MS)), pastDue, updatedMs: ms, ageMs, group};
}

const titleWords = title => [...new Set((String(title || '').toLowerCase().match(/[a-z0-9][a-z0-9_-]{3,}/g) || []).filter(w => !COMMON.has(w) && !GENERIC_TITLE_WORDS.has(w)))];

function buildItemMatcher(w, cfg, tagCounts = null) {
  const tokens = itemMatchTokens(w, cfg, {includeHolder: false, tagCounts}), matchToken = compileTokenMatcher(tokens);
  const fallbackWords = tokens.filter(t => t !== w.id).length === 0 ? titleWords(w.title) : [];
  return text => {
    if (matchToken(text)) return true;
    if (fallbackWords.length >= 3) { const low = String(text || '').toLowerCase(), hits = fallbackWords.filter(word => low.includes(word)).length; if (hits >= 3 && hits / fallbackWords.length >= 0.6) return true; }
    return false;
  };
}

const extractCommitProof = text => { const m = /\bcommit:([0-9a-f]{7,40})@([^\s,)]+)/i.exec(String(text || '')); return m ? {proof: `commit:${m[1].toLowerCase()}@${m[2]}`, commit: m[1].toLowerCase(), branch: m[2]} : null; };

export function nextRemainder(oldNext) {
  const raw = String(oldNext || '').trim();
  if (!raw) return '';
  const waitThen = /^(?:(?:re-?)?sent\b[^,;-]*|wait(?:ing)?\b[^,;-]*|pending\b[^,;-]*|running\b[^,;-]*)(?:,\s*then\s+|;\s*then\s+|\s+then\s+|\s*->\s*)(.+)$/i.exec(raw);
  if (waitThen) return waitThen[1].trim();
  return /^(?:(?:re-?)?sent\b[^;.]*[;.]\s*)?wait(?:ing)?(?:\s+for\s+(?:return|reply|result|run|build))?\.?$/i.test(raw) ? '' : raw;
}

export function collectStaleProposals(root, cfg, lane = null) {
  const nowZ = nowInZone(cfg), work = loadWork(root, cfg).items, moveIds = new Set(yourMoves(work, cfg, nowZ, lane).map(w => w.id));
  const staleRows = [];
  for (const w of work) {
    if ((lane && (w.meta?.lane || '') !== lane.id) || CLOSED_STATUSES.has(w.status) || moveIds.has(w.id)) continue;
    const st = staleStatus(w, cfg, nowZ);
    if (st.stale && !['parked', 'idea'].includes(st.group)) staleRows.push({item: w, ...st});
  }
  if (!staleRows.length) return [];
  const minSinceMs = Math.min(...staleRows.map(r => r.updatedMs || 0));
  const landedFile = laneLogFile(root, cfg);
  const landedRows = existsSync(landedFile) ? readFileSync(landedFile, 'utf8').split('\n').filter(Boolean).map(line => { const [stamp = '', l = '', title = '', outcome = '', proof = ''] = line.split('\t'); return {stamp, lane: l, title, outcome, proof, epochMs: stampMs(stamp, cfg, nowZ)}; }) : [];
  const branchProofs = proofsOnBranch(root, cfg, staleRows.map(r => r.item)), gitRefs = scanGitRefs(root);
  const returnEntries = listReturnEntries(root, cfg, gitRefs), mailEntries = listMailEntries(root, cfg, {includeDone: true, gitRefs}), runs = loadRuns(root, cfg, {days: 7});
  const mainBranches = new Set((Array.isArray(cfg.raw?.mainBranches) && cfg.raw.mainBranches.length ? cfg.raw.mainBranches : ['main', 'master']).map(b => cleanBranchRef(b).toLowerCase()));
  const mailBranch = cleanBranchRef(cfg.raw?.mail?.branch || cfg.mail?.branch || 'mail').toLowerCase(), tagCounts = buildTagCounts(work);
  for (const m of mailEntries) if (m.epochMs > minSinceMs && m._subject === undefined) m._subject = m.readSubject();
  return staleRows.sort((a, b) => b.ageMs - a.ageMs || a.item.id.localeCompare(b.item.id)).map(row => {
    const w = row.item, sinceMs = row.updatedMs || 0, matches = buildItemMatcher(w, cfg, tagCounts), events = [];
    const explicitBranches = new Set(parseList(w.meta?.branches).map(b => cleanBranchRef(b).toLowerCase())), landedCommits = new Set();
    for (const r of landedRows) {
      if (!(r.epochMs > sinceMs) || !matches(`${r.title} ${r.outcome} ${r.proof}`)) continue;
      const cp = extractCommitProof(r.proof) || extractCommitProof(r.outcome) || extractCommitProof(r.title);
      if (cp) landedCommits.add(cp.commit.slice(0, 12));
      events.push({kind: 'landed', epochMs: r.epochMs, stamp: r.stamp, summary: [r.title, r.outcome].filter(Boolean).join(': ') || 'landed', proof: cp?.proof || (r.proof || '').trim(), commit: cp?.commit || '', branch: cp?.branch || ''});
    }
    const bp = branchProofs.get(w.id);
    if (bp && !landedCommits.has(bp.sha.slice(0, 12))) events.push({kind: 'landed', epochMs: nowZ.epochMs, stamp: nowZ.stamp, summary: `landed on ${bp.branch} (${bp.sha})`, proof: `commit:${bp.sha}@${bp.branch}`, commit: bp.sha, branch: bp.branch});
    for (const ret of returnEntries) if (ret.epochMs > sinceMs && matches(`${ret.name} ${ret.path} ${ret.summary}`)) events.push({kind: 'return', epochMs: ret.epochMs, stamp: ret.stamp || (ret.epochMs ? nowInZone(cfg, new Date(ret.epochMs)).stamp : ''), summary: `return filed (${ret.name})`});
    for (const r of runs) { const rMs = r.endMs || r.startMs || 0; if (rMs > sinceMs && matches(`${r.name} ${r.id} ${r.command || ''} ${(r.branches || []).join(' ')} ${r.lastLine || ''}`)) events.push({kind: 'run', epochMs: rMs, stamp: r.end || r.start, summary: formatRunOneLine(r)}); }
    const seenBranches = new Set();
    for (const ref of gitRefs) {
      const low = ref.shortBranch.toLowerCase();
      if (!(ref.epochMs > sinceMs) || mainBranches.has(low) || low === mailBranch || /(?:^|[/-])return(?:[/-]|$)/i.test(low) || seenBranches.has(low)) continue;
      if (!explicitBranches.has(low) && !matches(`${ref.shortBranch} ${ref.subject}`)) continue;
      seenBranches.add(low);
      events.push({kind: 'branch', epochMs: ref.epochMs, stamp: nowInZone(cfg, new Date(ref.epochMs)).stamp, summary: `branch ${ref.shortBranch} at ${ref.sha.slice(0, 7)}${ref.subject ? ` (${clip(ref.subject, 50)})` : ''}`});
    }
    for (const m of mailEntries) { const subj = m._subject || ''; if (m.epochMs > sinceMs && matches(`${m.base} ${m.path} ${subj}`)) events.push({kind: 'mail', epochMs: m.epochMs, stamp: nowInZone(cfg, new Date(m.epochMs)).stamp, summary: subj ? `mail: ${clip(subj, 70)}` : `mail: ${m.base}`}); }
    events.sort((a, b) => (b.epochMs - a.epochMs) || (EVENT_PRIORITY[a.kind] - EVENT_PRIORITY[b.kind]));
    let proposal = null;
    if (events.length) {
      const landed = events.find(e => e.kind === 'landed');
      if (landed) {
        const outcome = clip(landed.summary, 140), proof = landed.proof || (landed.commit && landed.branch ? `commit:${landed.commit}@${landed.branch}` : '');
        proposal = {op: 'done', id: w.id, outcome, proof, command: `recollector item done ${w.id} --outcome ${JSON.stringify(outcome)}${proof ? ` --proof ${proof}` : ''}`};
      } else {
        const top = events[0], rem = nextRemainder(w.next), nextText = clip(rem ? `${top.summary}, then ${rem}` : top.summary, 180);
        proposal = {op: 'update', id: w.id, next: nextText, clearDue: row.pastDue, note: `board sync --fix: ${top.summary}`, command: `recollector item update ${w.id} --next ${JSON.stringify(nextText)}${row.pastDue ? ' --due none' : ''}`};
      }
    }
    return {...row, events, proposal};
  });
}

function resolveLaneForSync(root, cfg, flags, pos) {
  const lanes = cfg.raw?.lanes || {}, first = pos[0] || '';
  if (first === 'sync') { const second = pos[1] || optionText(flags.lane); return second ? laneConfig(cfg, second, root) : (laneConfig(cfg, '', root) || (lanes.sync ? laneConfig(cfg, 'sync', root) : null)); }
  return laneConfig(cfg, first || optionText(flags.lane), root);
}

export function cmdBoardSync(root, cfg, flags, pos, opts = {}) {
  const lane = resolveLaneForSync(root, cfg, flags, pos), rows = collectStaleProposals(root, cfg, lane);
  if (flags.apply !== undefined) {
    if (flags.apply === true || !optionText(flags.apply)) fail('--apply requires one or more item ids: recollector board sync --fix --apply <id>[,<id>]');
    const selected = [], seen = new Set();
    for (const req of parseList(optionText(flags.apply))) {
      let match = rows.find(r => r.item.id === req);
      if (!match && req.length >= 6) { const hits = rows.filter(r => r.item.id.startsWith(req)); if (hits.length > 1) fail(`ambiguous id prefix "${req}": ${hits.map(h => h.item.id).join(', ')}`); match = hits[0]; }
      if (!match) fail(`no STALE item matching "${req}"`);
      if (!match.proposal) fail(`${match.item.id} has NO NEWS and no proposal to apply`);
      if (!seen.has(match.item.id)) { seen.add(match.item.id); selected.push(match); }
    }
    fetchProofs(root, selected.flatMap(row => parseList(row.proposal.proof)));
    withRecordsLock(root, () => {
      for (const row of selected) {
        const p = row.proposal, kept = p.op === 'done' ? opts.keepOpen?.(root, cfg, p.id, {outcome: p.outcome}) : null;
        if (kept) { for (const l of kept) console.log(l); continue; }
        if (p.op === 'done') { writeItem(root, cfg, 'done', {id: p.id, outcome: p.outcome, ...(p.proof ? {proof: p.proof} : {}), onClose: opts.onClose}); console.log(`applied done ${p.id}: ${p.outcome}${p.proof ? ` (${p.proof})` : ''}`); }
        else { writeItem(root, cfg, 'update', {id: p.id, next: p.next, ...(p.clearDue ? {due: 'none'} : {}), note: p.note}); console.log(`applied update ${p.id}: next -> ${p.next}`); }
      }
    });
    console.log(`board sync: applied ${selected.length}, ${collectStaleProposals(root, cfg, lane).length} STALE remaining.`);
    return;
  }
  if (!rows.length) { console.log(`BOARD SYNC${lane ? ` (${lane.id})` : ''}: 0 STALE items.`); return; }
  console.log(`BOARD SYNC${lane ? ` (${lane.id})` : ''}: ${rows.length} STALE item(s):`);
  for (const row of rows) {
    const w = row.item;
    console.log(`\nSTALE ${w.id}: ${clip(w.title, 90)} (${formatAge(row.ageMs)} ago${w.holder ? `, holder: ${w.holder}` : ''})`);
    if (!row.events.length) { console.log(`  NO NEWS: ask its holder${w.holder ? ` (${w.holder})` : ''}`); continue; }
    for (const ev of row.events.slice(0, 5)) console.log(`  - [${ev.kind.toUpperCase()}] ${shortStamp(ev.stamp)}: ${ev.summary}`);
    if (flags.fix && row.proposal) console.log(`  PROPOSE: ${row.proposal.command}`);
  }
  if (flags.fix && rows.some(r => r.proposal)) console.log('\nApply named proposals after reading them: recollector board sync --fix --apply <id>[,<id>]');
}


const INACTIVE = new Set(['parked', 'idea', 'queued', 'landed, not done']);
const tsv = file => (existsSync(file) ? readFileSync(file, 'utf8').split('\n').filter(l => l && !l.startsWith('#')).map(l => l.split('\t')) : []);
const branchMs = x => Date.parse(String(x?.last || '').replace(' ', 'T')) || 0;

export function unmovedLines(root, cfg, {now = null, items = null, rec} = {}) {
  const nowZ = now || nowInZone(cfg, new Date(Number(Date.parse(process.env.RECOLLECTOR_NOW || '')) || Date.now()));
  const work = items || loadWork(root, cfg).items, byId = new Map(work.map(w => [w.id, w])), cache = rec !== undefined ? rec : readCache(root);
  const branches = [...(cache?.unfolded || [])].sort((a, b) => branchMs(b) - branchMs(a) || String(a.branch || '').localeCompare(String(b.branch || ''))).slice(0, 2);
  const touched = w => stampMs(w.updated, cfg, nowZ) || latestItemTimestamp(w, nowZ, cfg)?.epochMs || 0;
  const active = work.filter(w => isLiveWork(w, cfg) && !INACTIVE.has(String(w.status || '').trim().toLowerCase())).sort((a, b) => touched(a) - touched(b) || a.id.localeCompare(b.id)).slice(0, 3);
  if (!branches.length && !active.length) return [];
  const lines = [`UNMOVED (${Object.keys(cfg.raw?.lanes || {}).length ? 'every lane and unlaned — ' : ''}each leaves only when landed, moved or closed):`];
  for (const x of branches) {
    const ms = branchMs(x), age = ms ? `${formatAge(Math.max(0, nowZ.epochMs - ms))} ago` : (x.last || 'no time');
    const held = (x.holders || []).map(id => byId.get(id)).filter(Boolean);
    const holder = held.length ? `${clip(held[0].holder || 'nobody', 30)} (${held[0].id})` : (x.holders?.length ? x.holders.join(', ') : 'nobody');
    const next = held[0]?.next ? clip(held[0].next, 90) : (x.subject ? `fold or record why not ("${clip(x.subject, 65)}")` : 'fold or record why not');
    lines.push(`- ${x.branch} (${age}, ${holder}) | next: ${next}`);
  }
  for (const w of active) {
    const ms = touched(w), age = ms ? `${formatAge(Math.max(0, nowZ.epochMs - ms))} ago` : 'no time';
    lines.push(`- ${w.id} (${age}, ${w.holder ? clip(w.holder, 30) : 'nobody'}) | next: ${w.next ? clip(w.next, 90) : 'none'}`);
  }
  return lines;
}

