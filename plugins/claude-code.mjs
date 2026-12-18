import {appendFileSync, existsSync, mkdirSync, readFileSync, statSync, writeFileSync} from 'node:fs';
import {homedir} from 'node:os';
import {basename, dirname, join, resolve} from 'node:path';
import {
  BOARD_BUDGET_BYTES, activeMission, attribution, beforeReport, clip, decisionsShown, escRegex, isHisWords, fail, findDecisions,
  gitStateFile, isLiveWork, isRelayPrompt, isStamped, knownItemLines, laneBoard, laneBoardFit, laneConfig,
  laneWordsMatch, logStop, nowInZone, oneTool,
  optionText, pageBody, parseTimestamp, printProcedure, proceduresOn, readMyLane, readRecords,
  redactKeys, shortStamp, stampDraft, stampMs, withRecordsLock, writeFileAtomic,
} from '../core.mjs';
const HARNESS_NOTICE = /^(?:This session's worker process was restarted|\[SYSTEM NOTIFICATION|<task-notification>)/;

const CORRECTION_RE = /\b(?:why\s+(?:is|are|did|didn't|does|doesn't|do|would|isn't|aren't|wasn't|haven't|hasn't)|you\s+(?:didn't|did\s+not|forgot|keep|still|said|missed|broke|made|never)|still\s+(?:not|isn't|doesn't|broken|wrong)|not\s+what\s+i\s+asked|wrong|broken|failure|mistakes?|should\s+have|shouldn't\s+have|told\s+you|how\s+many\s+times|stop\s+(?:doing|saying)|don't\s+say|f+u+c+k\w*|shit|garbage)\b/i;
const CORRECTION_OPEN_RE = /^(?:no|nope|nah)\b(?![,.!]?\s+(?:rush|worries|problem|need)\b)|^i\s+mean(?:t)?\b|\bi\s+said\b|\b(?:avoid|prevent)\s+this\b|\bever\s+again\b|\bhappening\s+ever\b|\bthat'?s\s+not\s+(?:what|how|it)\b/i;
const HOOK_DECISION_SCORE = 6;
const HOOK_BUDGET = 9000;
const STATUS_ASK = /\b(how(?:'s| is| are)\b.*\b(going|shaping|looking|doing)|status|progress|where (?:are|do) we|what(?:'s| is) left|plan|goals?|priorit|today|on track)\b/i;
const AT_CMD = String.raw`(?:^|[\n;&|(]\s*)(?:[A-Za-z_]\w*=\S*\s+)*(?:(?:bash|nohup|timeout\s+\S+)\s+)*`;
const PRE_REPEAT_MS = 10 * 60 * 1000;
const REPEAT_RUNS = 3;
const REPEAT_HOURS = 24;
const REPEAT_SHAPE = 'shape:';
const INTERPRETERS = new Set(['bash', 'sh', 'node', 'python', 'python3', 'bun', 'deno']);
const WRAPPERS = new Set(['timeout', 'nohup', 'env', 'time', 'exec', 'setsid', 'nice']);
export const CLAUDE_SEND_TOOLS = 'SendUserFile|mcp__claude-code-remote__send_message|mcp__claude-code-remote__create_session';

export function isCorrection(text) {
  const t = String(text || '').trim();
  if (!t || isRelayPrompt(t)) return false;
  return CORRECTION_RE.test(t.slice(0, 2000)) || CORRECTION_OPEN_RE.test(t.slice(0, 2000));
}

export function proceduresFor(root, cfg, text, limit = 2) {
  const t = ` ${String(text).toLowerCase().replace(/\s+/g, ' ')} `, scored = [];
  for (const p of readRecords(root, cfg, 'procedures').items) {
    let score = 0;
    for (const tr of String(p.when || '').split(',').map(x => x.trim().toLowerCase()).filter(x => x.length >= 3)) {
      if (new RegExp(`\\b${escRegex(tr)}\\b`).test(t)) score += tr.split(' ').length + (tr.length > 8 ? 1 : 0);
    }
    if (score >= 2) scored.push({p, score});
  }
  return scored.sort((a, b) => b.score - a.score || a.p.id.localeCompare(b.p.id)).slice(0, limit).map(x => x.p);
}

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
  const nowZ = nowInZone(cfg);
  for (const [re, say] of journalEvents(cfg)) {
    const m = re.exec(command);
    if (!m) continue;
    const file = journalFile(root, cfg), what = say(m).replace(/[\t\r\n]+/g, ' ').slice(0, 200);
    mkdirSync(dirname(file), {recursive: true});
    const recent = existsSync(file) ? readFileSync(file, 'utf8').split('\n').slice(-30) : [];
    if (recent.some(l => { const [st, id, w] = l.split('\t'); return id === lane.id && w === what && nowZ.epochMs - stampMs(st, cfg, nowZ) < 3600000; })) continue;
    appendFileSync(file, `${nowZ.stamp}\t${lane.id}\t${what}\n`);
  }
}

function withinBudget(lines, budget, lane) {
  const out = [];
  let used = 0;
  for (const l of lines) {
    if (used + l.length + 1 > budget - 80) { out.push(`(board cut to fit the hook: recollector board ${lane.id} prints all of it)`); break; }
    out.push(l); used += l.length + 1;
  }
  return out;
}

const boardShownAgoMs = root => { try { return Date.now() - JSON.parse(readFileSync(gitStateFile(root, 'recollector-board.json'), 'utf8')).at; } catch { return Infinity; } };
const writeBoardShown = root => { try { writeFileSync(gitStateFile(root, 'recollector-board.json'), JSON.stringify({at: Date.now()})); } catch {} };

export function toolCallText(input) {
  const ti = input?.tool_input || {}, body = typeof ti.command === 'string' ? ti.command : JSON.stringify(ti);
  return `${input?.tool_name || ''} ${String(body).slice(0, 20000)}`;
}

export function scriptsRun(command) {
  const out = new Set(), text = String(command);
  if (/\s--test\b/.test(text)) return [];
  for (const seg of text.split(/&&|\|\||[;&|\n()]/)) {
    const tokens = seg.trim().split(/\s+/).filter(Boolean);
    while (tokens.length && (/^[A-Za-z_]\w*=/.test(tokens[0]) || WRAPPERS.has(tokens[0]) || /^\d+[smh]?$/.test(tokens[0]))) tokens.shift();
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

function noteRepeats(root, cfg, input) {
  const cmd = input.tool_input?.command || '', shape = commandShape(cmd), keys = [...scriptsRun(cmd), ...(shape ? [REPEAT_SHAPE + shape] : [])];
  if (!keys.length) return '';
  try { appendFileSync(gitStateFile(root, 'recollector-commands.tsv'), keys.map(p => `${new Date().toISOString()}\t${p}`).join('\n') + '\n'); } catch { return ''; }
  return repeatedUnnamed(root, cfg).filter(r => keys.includes(r.path) && r.n === REPEAT_RUNS)
    .map(r => `REPEATED WORK: ${repeatName(r.path)} ran ${r.n} times in ${REPEAT_HOURS} hours and no playbook's tool covers it. Recollector: work done often becomes the job's one tool, that turn. Make it now (in the tools folder, named on its playbook's tool: line), or use the tool its playbook already names.`).join('\n');
}

function messageDecisions(root, cfg, input) {
  const msg = /send_message$/.test(String(input.tool_name || '')) ? String(input.tool_input?.message || '') : '';
  if (!msg) return '';
  try {
    const {out = [], citeStops = []} = beforeReport(root, cfg, msg), i = out.findIndex(l => l.startsWith('DECIDED')), rows = [];
    if (i >= 0) for (const l of out.slice(i + 1)) { if (!/^(- |    )/.test(l)) break; rows.push(l); }
    return [
      citeStops.length ? 'WRONG CITE IN THIS MESSAGE (if it has gone, send the worker the right cite now):\n' + citeStops.map(s => s.message).join('\n') : '',
      rows.length ? "DECISIONS ON RECORD THIS MESSAGE TOUCHES (the lead's own notes, not his blessing: his newest words win, and a note that contradicts them or what he wants now is rewritten or deleted this turn, never quoted back to him):\n" + rows.join('\n') : '',
    ].filter(Boolean).join('\n\n');
  } catch { return ''; }
}

const IDLE_PRE_MS = 30 * 60 * 1000;
function idleForPre(root, cfg, opts) {
  const lines = opts.idleLines?.(root, cfg) || [];
  if (!lines.length) return '';
  const file = gitStateFile(root, 'recollector-idle-shown.json');
  let at = 0;
  try { at = JSON.parse(readFileSync(file, 'utf8')).at || 0; } catch {}
  if (Date.now() - at < IDLE_PRE_MS) return '';
  try { writeFileSync(file, JSON.stringify({at: Date.now()})); } catch {}
  return lines.join('\n');
}

function failureForPre(root, opts) {
  const lines = opts.sameFailure?.(root) || [];
  if (!lines.length) return '';
  const file = gitStateFile(root, 'recollector-failure-shown.json');
  let at = 0;
  try { at = JSON.parse(readFileSync(file, 'utf8')).at || 0; } catch {}
  if (Date.now() - at < PRE_REPEAT_MS) return '';
  try { writeFileSync(file, JSON.stringify({at: Date.now()})); } catch {}
  return lines.join('\n');
}

export function hookPre(root, cfg, input, lane = null, opts = {}) {
  if (/^(?:Write|Edit|MultiEdit)$/.test(input.tool_name || '')) {
    const history = opts.historyFor?.(root, cfg, input);
    if (history) console.log(JSON.stringify({hookSpecificOutput: {hookEventName: 'PreToolUse', additionalContext: history.slice(0, HOOK_BUDGET)}}));
    return;
  }
  if (input.tool_name === 'Read') { opts.historyFor?.(root, cfg, input); return; }
  opts.workerJob?.(root, cfg, input);
  const hits = proceduresOn(root, cfg, toolCallText(input)), gap = input.tool_name === 'Bash' && !hits.length ? opts.jobGap?.(root, cfg, lane, input.tool_input?.command || '') || '' : '';
  const repeats = [opts.historyFor?.(root, cfg, input), idleForPre(root, cfg, opts), failureForPre(root, opts), noteRepeats(root, cfg, input), messageDecisions(root, cfg, input), gap].filter(Boolean).join('\n\n');
  if (repeats) console.log(JSON.stringify({hookSpecificOutput: {hookEventName: 'PreToolUse', additionalContext: repeats.slice(0, HOOK_BUDGET)}}));
}

function sendPieces(input) {
  const ti = input.tool_input || {}, base = input.cwd || process.cwd(), pieces = [];
  for (const f of [].concat(ti.files || [], ti.file_path || [])) {
    const path = resolve(base, String(f));
    pieces.push(`(file ${basename(path)})`);
    try { if (statSync(path).size > 1 << 20) continue; const buf = readFileSync(path); if (!buf.subarray(0, 8192).includes(0)) pieces.push(buf.toString('utf8')); } catch {}
  }
  for (const key of ['caption', 'message', 'prompt', 'append_system_prompt', 'text', 'body', 'content']) if (typeof ti[key] === 'string' && ti[key].trim()) pieces.push(ti[key]);
  return pieces;
}

export function hookSend(root, cfg, input, {beforeHooks = null, historyFor = null} = {}) {
  const history = historyFor?.(root, cfg, input) || '';
  const denied = checkSend(root, cfg, input, beforeHooks);
  if (denied) console.log(JSON.stringify({hookSpecificOutput: {hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: [denied, history].filter(Boolean).join('\n\n').slice(0, HOOK_BUDGET)}}));
  else if (history) console.log(JSON.stringify({hookSpecificOutput: {hookEventName: 'PreToolUse', additionalContext: history.slice(0, HOOK_BUDGET)}}));
}

function checkSend(root, cfg, input, beforeHooks) {
  const ti = input.tool_input || {}, base = input.cwd || process.cwd();
  const filePaths = [].concat(ti.files || [], ti.file_path || []).map(f => resolve(base, String(f)));
  const pieces = sendPieces(input).filter(p => !/^\(file [^)]*\)$/.test(p));
  if (!pieces.length || isStamped(root, pieces.join('\n\n'))) return '';
  const unchecked = pieces.filter(p => !isStamped(root, p));
  if (!unchecked.length) return '';
  const draft = unchecked.join('\n\n'), {ruleOut, rules} = beforeReport(root, cfg, draft, {paths: filePaths, hooks: beforeHooks});
  if (!rules.length) { stampDraft(root, draft, 'hook send: no rule broken'); return ''; }
  logStop(root, rules);
  return `Not sent: it breaks RULE lines in the procedures. Change it to obey them, or if it already does, run recollector before <the text or file> --ok "<why>" and send again.\n${ruleOut.join('\n')}`;
}

export function writeClaudeHooks(root, {settingsPath = '', command = 'npx recollector', includeAll = false} = {}) {
  const path = settingsPath || join(root, '.claude', 'settings.json');
  let settings = {};
  try { if (existsSync(path)) settings = JSON.parse(readFileSync(path, 'utf8')); } catch { return 'kept existing (not JSON)'; }
  let added = 0;
  const add = (event, sub, matcher) => {
    const list = ((settings.hooks ??= {})[event] ??= []);
    const had = list.find(h => JSON.stringify(h).includes(`recollector hook ${sub}`));
    if (had) { if (matcher && had.matcher !== matcher) { had.matcher = matcher; added++; } return; }
    list.push({...(matcher ? {matcher} : {}), hooks: [{type: 'command', command: `${command} hook ${sub}`}]});
    added++;
  };
  add('SessionStart', 'start');
  add('UserPromptSubmit', 'prompt');
  add('PreToolUse', 'send', CLAUDE_SEND_TOOLS);
  add('Stop', 'stop');
  if (includeAll) {
    add('PreToolUse', 'pre', 'Bash|Read|Write|Edit|MultiEdit|mcp__.*');
    add('PostToolUse', 'tool', 'Bash');
  }
  if (added) writeFileAtomic(path, JSON.stringify(settings, null, 2) + '\n');
  return added ? `${added} hook(s) written` : 'kept existing';
}

export function cmdInstallHooks(root, cfg, flags, pos, opts = {}) {
  const userMode = Boolean(flags.user);
  const settingsPath = optionText(flags.settings)
    ? resolve(root, optionText(flags.settings))
    : userMode ? join(homedir(), '.claude', 'settings.json') : join(root, '.claude', 'settings.json');
  const command = userMode ? `npx recollector --root ${JSON.stringify(root)}` : 'npx recollector';
  const status = writeClaudeHooks(root, {settingsPath, command, includeAll: Boolean(flags.all)});
  console.log(`${settingsPath}: ${status}`);
  if (opts.installBillingGuard && !flags['no-billing-guard']) {
    console.log(`billing-guard: ${opts.installBillingGuard(root, {settingsPath})}`);
  }
}

export async function cmdHook(root, cfg, sub, flags = {}, opts = {}) {
  let input = {};
  if (!process.stdin.isTTY) {
    const raw = readFileSync(0, 'utf8');
    try { input = JSON.parse(raw); } catch { input = {prompt: raw}; }
    if (!input || typeof input !== 'object') input = {prompt: raw};
  }
  const lane = laneConfig(cfg, flags.lane, root);
  try { appendFileSync(gitStateFile(root, 'recollector-hooks.tsv'), `${sub}\t${new Date().toISOString()}\n`); } catch {}
  if (sub === 'tool') { opts.noteFailure?.(root, input); return hookTool(root, cfg, lane, input); }
  if (sub === 'pre') return hookPre(root, cfg, input, lane, opts);
  if (sub === 'history') {
    const history = opts.historyFor?.(root, cfg, input) || '';
    if (history && typeof input.prompt === 'string') console.log(history.slice(0, HOOK_BUDGET));
    else if (history) console.log(JSON.stringify({hookSpecificOutput: {hookEventName: 'PreToolUse', additionalContext: history.slice(0, HOOK_BUDGET)}}));
    return;
  }
  const getBoardHooks = () => opts.boardHooks?.() || {boardActivity: laneActivity};
  if (sub === 'start' || sub === 'compact') {
    opts.forgetReads?.(root);
    for (const l of opts.idleLines?.(root, cfg) || []) console.log(l);
    const source = sub === 'compact' ? 'compact' : String(input.source || 'startup');
    const startProcs = () => readRecords(root, cfg, 'procedures').items.filter(p => /\bsession start\b/i.test(p.when));
    if (!lane) {
      if (opts.runNow) await opts.runNow(root, cfg, {hook: true});
      else for (const l of laneBoard(root, cfg, null, {hooks: getBoardHooks()})) console.log(l);
      if (sub === 'start') for (const l of opts.sessionStartLines?.(root, cfg) || []) console.log(l);
      for (const p of startProcs()) console.log(`\nSTART PROCEDURE (${p.file}, do every step now):\n${p.body.trim()}`);
      return;
    }
    const head = readRecords(root, cfg, 'fundamentals').map((l, i) => `${i + 1}. ${l}`);
    const mission = activeMission(readRecords(root, cfg, 'decisions').items, readRecords(root, cfg, 'words').byCite, cfg);
    const rules = opts.ruleLines ? opts.ruleLines() : [];
    const top = [...(opts.topLines?.(root, cfg) || []), ...rules, 'FUNDAMENTALS (this project):', ...head, ...(mission ? [clip(mission.title.replace(/^MISSION:?\s*/i, 'MISSION: '), 400)] : []), ''];
    const used = top.join('\n').length + 400;
    for (const l of [...top, ...withinBudget(laneBoardFit(root, cfg, lane, Math.min(BOARD_BUDGET_BYTES, HOOK_BUDGET - used), getBoardHooks()), HOOK_BUDGET - used, lane)]) console.log(l);
    writeBoardShown(root);
    const rec = opts.reconcileLine?.(root, cfg); if (rec) console.log(rec);
    const burnt = opts.burnLine?.(root, cfg); if (burnt) console.log(burnt);
    if (sub === 'start') for (const l of opts.sessionStartLines?.(root, cfg) || []) console.log(l);
    if (source === 'startup') for (const p of startProcs()) console.log(`\nA fresh session: run \`recollector brief ${p.id}\` and do every step (${p.file}). Other lanes and promises: recollector now.`);
    else console.log(`\n(${source}: the board above is where the lane stands. Other lanes, loose ends and promises: recollector now. Before a task: recollector brief <task>.)`);
    return;
  }
  if (sub === 'prompt') {
    let text = redactKeys(String(input.prompt ?? '').trim());
    opts.workerWord?.(root, cfg, text);
    for (const l of opts.idleLines?.(root, cfg) || []) console.log(l);
    for (const l of opts.topLines?.(root, cfg) || []) console.log(l);
    if (!text || text.startsWith('/') || HARNESS_NOTICE.test(text) || [].concat(cfg.raw.hookSkip || []).some(pat => new RegExp(pat, 'i').test(text))) return;
    const upload = isRelayPrompt(text), typed = upload ? opts.typedWithUpload?.(text) || '' : '', relay = upload && !typed;
    const toLane = process.env.RECOLLECTOR_LANE || readMyLane(root), answered = answeredReply(input.transcript_path), to = {...(toLane ? {lane: toLane} : {}), ...(answered ? {context: answered} : {})}, tag = t => (isCorrection(t) ? {tags: 'correction'} : {});
    if (!opts.recordWord) fail('hook prompt requires a word recorder');
    const cite = withRecordsLock(root, () => {
      const all = opts.recordWord(root, cfg, {source: upload ? 'relay' : 'prompt', ...to, ...tag(text)}, [text], true);
      return typed ? opts.recordWord(root, cfg, {source: 'prompt', ...to, ...tag(typed)}, [typed], true) : all;
    });
    if (typed) text = typed;
    const allDecs = readRecords(root, cfg, 'decisions').items, wordsData = readRecords(root, cfg, 'words'), wordsByCite = wordsData.byCite, workItems = readRecords(root, cfg, 'work').items;
    const mission = activeMission(allDecs, wordsByCite, cfg);
    if (!relay) for (const l of opts.statusLines?.(root, cfg, text, {workItems}) || []) console.log(l);
    if (!lane) {
      if (opts.printFundamentals) opts.printFundamentals(root, cfg);
      else {
        const fund = readRecords(root, cfg, 'fundamentals');
        if (fund.length) { console.log('FUNDAMENTALS (this project):'); fund.forEach((l, i) => console.log(`${i + 1}. ${l}`)); }
      }
    }
    if (mission) console.log(clip(mission.title.replace(/^MISSION:?\s*/i, 'MISSION: '), 160));
    if (!relay) for (const l of knownItemLines(root, cfg, text, {items: workItems})) console.log(l);
    if (lane) {
      const re = laneWordsMatch(lane);
      if (!relay && (STATUS_ASK.test(text) || (re && re.test(text)) || boardShownAgoMs(root) > 2 * 3600000)) {
        for (const l of withinBudget(laneBoardFit(root, cfg, lane, Math.min(BOARD_BUDGET_BYTES, HOOK_BUDGET - 1500), getBoardHooks()), HOOK_BUDGET - 1500, lane)) console.log(l);
        writeBoardShown(root);
      }
    }
    if (!relay) for (const l of opts.unmovedLines?.(root, cfg, {items: workItems}) || []) console.log(l);
    const nowZ = nowInZone(cfg);
    if (!relay && opts.matchingOrders) {
      const unheld = opts.matchingOrders(root, cfg, text, {wordsData, items: workItems, decisions: allDecs, now: nowZ, limit: 2, excludeCite: cite});
      if (unheld.length) {
        console.log('ORDERS NOBODY HOLDS ON THIS (hold with item open|update --words <cite>, decide --words <cite>, or note <cite>):');
        for (const w of unheld) console.log(opts.orderLine ? opts.orderLine(w) : `- ${shortStamp(w.time || w.date)}: "${clip(w.quote.replace(/\s+/g, ' '), 110)}" (${w.cite})`);
      }
    }
    const found = findDecisions(root, cfg, text, {decisions: allDecs, wordsByCite, minScore: HOOK_DECISION_SCORE - 1, narrow: true, withMeta: true})
      .filter(x => x.d.id !== mission?.id && (x.score >= HOOK_DECISION_SCORE || (text.length <= 160 && x.headHits >= 1 && x.rareHits >= 1)))
      .slice(0, lane ? 2 : 3)
      .map(x => x.d);
    if (!relay && !found.length && opts.fromArchive) found.push(...await opts.fromArchive(root, cfg, text, {byCite: wordsByCite, minScore: HOOK_DECISION_SCORE, limit: lane ? 1 : 2}));
    if (found.length) {
      for (const f of decisionsShown) try { f(root, cfg, found.map(d => d.id)); } catch {}
      console.log("RECORDED DECISIONS (the line is ours, the quote is the owner's):");
      for (const d of found) {
        const w = (d.words || []).map(c => wordsByCite.get(c)).find(isHisWords);
        console.log(`- ${clip(d.title, 140)}${d.archived ? ' (back from the archive: his words match this)' : ''}${(l => (l === "agent's rule" ? " (an agent's rule: no words of his back it, so it can be challenged)" : l ? ` (${l})` : ''))(attribution(d, wordsByCite))}`);
        if (w) console.log(`  their words ${shortStamp(w.time || w.date)}: "${clip(w.quote.replace(/\s+/g, ' '), 200)}"`);
      }
    }
    const owed = workItems.filter(w => isLiveWork(w, cfg) && (w.tags.includes('promise') || (lane && w.meta.lane === lane.id)) && w.due && (!lane || w.meta.lane === lane.id)).filter(w => {
      const due = parseTimestamp(w.due, nowZ.offsetMs, cfg.timezone);
      return due && due.epochMs - nowZ.epochMs <= 6 * 3600000;
    });
    if (owed.length) {
      console.log('PROMISED (overdue or due within 6h):');
      for (const w of owed.slice(0, 2)) console.log(`- ${clip(w.title, 80)} due ${w.due.slice(5, 16)}`);
      if (owed.length > 2) console.log(`  + ${owed.length - 2} more: recollector now`);
    }
    if (isCorrection(text)) {
      const touched = proceduresFor(root, cfg, text, lane ? 1 : 2);
      for (const p of touched) {
        if (oneTool(p)) console.log(oneTool(p));
        console.log(`HOW WE DO IT (${p.file}: follow every step before you act on this message):\n  ${pageBody(root, cfg, p).split('\n').map(l => clip(l, 320)).join('\n  ')}`);
      }
      console.log('CORRECTION: fix what they objected to. If it changes how a job is done, rewrite that procedure step so it stays a concise summary.');
      const rewrite = opts.openRewrite?.(root, cfg, lane, cite, touched.map(p => p.id)); if (rewrite) console.log(rewrite);
    }
    if (!relay) console.log(`Decides something? recollector decide "<one line>" --words ${cite}`);
    return;
  }
  if (sub === 'send') return hookSend(root, cfg, input, opts);
  if (sub !== 'stop') fail('usage: recollector hook start|compact|prompt|send|stop|pre|tool');
  if (input.stop_hook_active || !input.transcript_path || !existsSync(input.transcript_path)) return;
  let last = '', checked = false;
  for (const row of readFileSync(input.transcript_path, 'utf8').split('\n')) {
    if (!row.trim()) continue;
    let entry;
    try { entry = JSON.parse(row); } catch { continue; }
    const parts = Array.isArray(entry.message?.content) ? entry.message.content : [];
    if (entry.type === 'user' && !entry.isMeta && (typeof entry.message?.content === 'string' || parts.some(p => p.type === 'text'))) { last = ''; checked = false; }
    else if (entry.type === 'assistant') {
      if (typeof entry.message?.content === 'string' && entry.message.content.trim()) last = entry.message.content;
      for (const part of parts) {
        if (part.type === 'text' && part.text.trim()) last = part.text;
        if (part.type === 'tool_use' && /recollector(?:\.mjs)?\b[^\n]*\bbefore\b/.test(JSON.stringify(part.input || {}))) checked = true;
      }
    }
  }
  if (!last.trim() || checked || isStamped(root, last)) return;
  const {ruleOut, rules} = beforeReport(root, cfg, last, {kind: 'message', hooks: opts.beforeHooks || null});
  if (!rules.length) return;
  stampDraft(root, last, 'stop hook shown');
  console.log(JSON.stringify({decision: 'block', reason: `This reply breaks a RULE line in the procedures and did not go through \`recollector before\` this turn. The records say:\n${ruleOut.join('\n')}\nIf it breaks one of these lines, send the corrected reply. If it does not, end the turn without another message.`}));
}

export function answeredReply(path, max = 700) {
  if (!path || !existsSync(path)) return '';
  let text = '', final = '';
  for (const row of readFileSync(path, 'utf8').split('\n')) {
    let entry;
    try { entry = JSON.parse(row); } catch { continue; }
    if (entry.type === 'assistant') for (const part of Array.isArray(entry.message?.content) ? entry.message.content : []) if (part.type === 'text' && part.text.trim()) text = part.text;
    if (entry.type === 'system' && entry.subtype === 'stop_hook_summary') final = text;
  }
  const flat = (final || text).replace(/\S*#[wW]-\S*/g, '').replace(/\s+/g, ' ').trim();
  return flat ? `answering: ${flat.length > max ? `...${flat.slice(-max)}` : flat}` : '';
}

export const plugin = {
  name: 'claude-code',
  commands: {hook: cmdHook, 'install-hooks': cmdInstallHooks},
};
