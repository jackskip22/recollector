import {createHash} from 'node:crypto';
import {closeSync, existsSync, openSync, readFileSync, readSync, realpathSync, statSync} from 'node:fs';
import {homedir, tmpdir} from 'node:os';
import {basename, join, resolve} from 'node:path';
import {
  BOARD_BUDGET_BYTES, activeMission, appendRowAtomic, attribution, captureTranscriptWords, clip,
  cmdWord, containsCredential, decisionsShown, fail, findDecisions, gitStateFile, isCorrection,
  isHarnessText, isLiveWork, isPersonWords, isRelayPrompt, laneConfig, laneWordsMatch,
  normQuoteText, nowInZone, oneTool, optionText, pageBody, parseTimestamp, proceduresOn, readMyLane,
  readRecords, redactKeys, shortStamp, typedWithUpload, withRecordsLock, writeFileAtomic,
} from '../core.mjs';
import {beforeReport, isStamped, logStop, stampDraft} from '../before.mjs';
import {knownItemLines, proceduresFor} from '../brief.mjs';
import {
  commandShape, hookTool, laneActivity, laneBoard, laneBoardFit, noteRepeats, repeatName,
  repeatedUnnamed, scriptsRun,
} from '../board.mjs';

export {
  commandShape, hookTool, isCorrection, laneActivity, proceduresFor, repeatName, repeatedUnnamed,
  scriptsRun,
};

const HOOK_DECISION_SCORE = 6;
const HOOK_BUDGET = 9000;
const STATUS_ASK = /\b(how(?:'s| is| are)\b.*\b(going|shaping|looking|doing)|status|progress|where (?:are|do) we|what(?:'s| is) left|plan|goals?|priorit|today|on track)\b/i;
const PRE_REPEAT_MS = 10 * 60 * 1000;
const IDLE_PRE_MS = 30 * 60 * 1000;
const TRANSCRIPT_CHUNK = 4 * 1024 * 1024;
const ENQUEUE_DEDUP_MS = 4 * 3600000;
const MAX_PENDING = 64;

export const CLAUDE_SEND_TOOLS = 'SendUserFile|mcp__claude-code-remote__send_message|mcp__claude-code-remote__create_session';

export function toolCallText(input) {
  const ti = input?.tool_input || {}, body = typeof ti.command === 'string' ? ti.command : JSON.stringify(ti);
  return `${input?.tool_name || ''} ${String(body).slice(0, 20000)}`;
}

export function sessionCanCapture(cfg, input = {}) {
  if (process.env.RECOLLECTOR_NO_CAPTURE === '1') return false;
  const holders = Object.values(cfg?.raw?.lanes || {}).map(l => String(l?.holder || '')).filter(Boolean).join(' ');
  const holderIds = [...holders.matchAll(/\bsession_([A-Za-z0-9_-]+)/g)].map(m => m[1]);
  if (!holderIds.length) return true;
  const candidates = [
    String(process.env.CLAUDE_CODE_REMOTE_SESSION_ID || '').trim(),
    String(input?.session_id || '').trim(),
  ].filter(Boolean);
  if (!candidates.length) return false;
  return candidates.some(id => {
    const tail = id.includes('_') ? id.slice(id.indexOf('_') + 1) : id;
    return holderIds.some(h => h === id || h === tail || `session_${h}` === id);
  });
}

export function transcriptStatePath(path) {
  let canon = resolve(String(path));
  try { canon = realpathSync(canon); } catch {}
  const hash = createHash('sha256').update(canon).digest('hex').slice(0, 24);
  return join(tmpdir(), `recollector-transcript-${hash}.json`);
}

const textDigest = text => createHash('sha256').update(normQuoteText(text)).digest('hex').slice(0, 16);

function loadTranscriptState(file) {
  try {
    const raw = JSON.parse(readFileSync(file, 'utf8'));
    if (raw && typeof raw === 'object') {
      return {
        offset: Number.isInteger(raw.offset) && raw.offset >= 0 ? raw.offset : 0,
        lastAssistant: typeof raw.lastAssistant === 'string' ? raw.lastAssistant : '',
        enqueued: Array.isArray(raw.enqueued) ? raw.enqueued.filter(x => x && typeof x.h === 'string').slice(-MAX_PENDING) : [],
        promptPending: Array.isArray(raw.promptPending) ? raw.promptPending.filter(x => x && typeof x.h === 'string').slice(-MAX_PENDING) : [],
      };
    }
  } catch {}
  return {offset: 0, lastAssistant: '', enqueued: [], promptPending: []};
}

function saveTranscriptState(file, state) {
  try {
    const trimmedAssistant = String(state.lastAssistant || '').slice(-800);
    writeFileAtomic(file, JSON.stringify({
      offset: state.offset,
      lastAssistant: trimmedAssistant,
      enqueued: state.enqueued.slice(-MAX_PENDING),
      promptPending: state.promptPending.slice(-MAX_PENDING),
    }));
  } catch {}
}

function extractTextFromContent(content) {
  if (typeof content === 'string') return content.trim();
  if (Array.isArray(content)) {
    if (content.some(p => p?.type === 'tool_result')) return null;
    const texts = content
      .filter(p => p?.type === 'text' && typeof p.text === 'string')
      .map(p => p.text.trim())
      .filter(Boolean);
    return texts.length ? texts.join('\n') : '';
  }
  return '';
}

function entryTimeMs(entry) {
  const rawTime = entry.timestamp ?? entry.createdAt ?? entry.time ?? null;
  if (typeof rawTime === 'number' && Number.isFinite(rawTime)) return rawTime > 1e12 ? rawTime : rawTime * 1000;
  if (typeof rawTime === 'string' && rawTime.trim()) return Date.parse(rawTime);
  return NaN;
}

function consumeMatchingPending(list, digest, atMs) {
  for (let i = 0; i < list.length; i++) {
    const item = list[i];
    if (item.h !== digest) continue;
    const within = (Number.isFinite(atMs) && Number.isFinite(item.atMs))
      ? Math.abs(atMs - item.atMs) <= ENQUEUE_DEDUP_MS
      : true;
    if (within) {
      list.splice(i, 1);
      return true;
    }
  }
  return false;
}

function processTranscriptEntry(entry, state, messages) {
  if (!entry || typeof entry !== 'object') return;
  if (entry.type === 'assistant') {
    const content = entry.message?.content;
    if (typeof content === 'string' && content.trim()) state.lastAssistant = redactKeys(content);
    else if (Array.isArray(content)) {
      for (const p of content) if (p?.type === 'text' && String(p.text || '').trim()) state.lastAssistant = redactKeys(p.text);
    }
    return;
  }
  if (entry.type !== 'user' && entry.type !== 'queue-operation') return;
  if (entry.type === 'queue-operation' && entry.operation !== 'enqueue') return;
  if (entry.isCompactSummary || entry.isVisibleInTranscriptOnly || entry.isMeta) return;
  if (Object.prototype.hasOwnProperty.call(entry, 'toolUseResult') && entry.toolUseResult !== undefined) return;
  const content = entry.type === 'queue-operation' ? (entry.content ?? entry.message?.content) : entry.message?.content;
  const text = extractTextFromContent(content);
  if (!text || isHarnessText(text)) return;

  const timeMs = entryTimeMs(entry);
  const hasTime = Number.isFinite(timeMs) && timeMs > 0;
  const digest = textDigest(text);
  if (entry.type === 'queue-operation') {
    const alreadyQueued = state.enqueued.some(x => x.h === digest && (!hasTime || !Number.isFinite(x.atMs) || Math.abs(timeMs - x.atMs) <= 60000));
    if (alreadyQueued) return;
    state.enqueued.push({h: digest, atMs: hasTime ? timeMs : null});
    state.promptPending.push({h: digest, atMs: Date.now()});
    if (state.enqueued.length > MAX_PENDING) state.enqueued.splice(0, state.enqueued.length - MAX_PENDING);
    if (state.promptPending.length > MAX_PENDING) state.promptPending.splice(0, state.promptPending.length - MAX_PENDING);
  } else if (consumeMatchingPending(state.enqueued, digest, hasTime ? timeMs : NaN)) {
    return;
  }

  const flat = String(state.lastAssistant || '').replace(/\S*#[wW]-\S*/g, '').replace(/\s+/g, ' ').trim();
  const context = flat ? `answering: ${flat.length > 700 ? `...${flat.slice(-700)}` : flat}` : '';
  messages.push({
    text,
    ...(hasTime ? {timeMs} : {}),
    ...(context ? {context} : {}),
  });
}

function scanLinesFromOffset(path, startOffset, maxEnd, onLine) {
  const fd = openSync(path, 'r');
  let pos = startOffset, consumed = 0, readBytes = 0;
  let carry = Buffer.alloc(0);
  try {
    while (pos < maxEnd) {
      const want = Math.min(TRANSCRIPT_CHUNK, maxEnd - pos);
      const buf = Buffer.allocUnsafe(want);
      const n = readSync(fd, buf, 0, want, pos);
      if (n <= 0) break;
      pos += n;
      readBytes += n;
      const view = n === want ? buf : buf.subarray(0, n);
      const combined = carry.length ? Buffer.concat([carry, view]) : view;
      let lineStart = 0;
      for (;;) {
        const nl = combined.indexOf(0x0a, lineStart);
        if (nl < 0) break;
        if (nl > lineStart) onLine(combined.subarray(lineStart, nl).toString('utf8'));
        consumed += (nl + 1 - lineStart);
        lineStart = nl + 1;
      }
      carry = lineStart < combined.length ? Buffer.from(combined.subarray(lineStart)) : Buffer.alloc(0);
    }
  } finally {
    closeSync(fd);
  }
  if (carry.length) {
    const tail = carry.toString('utf8');
    if (!tail.trim()) {
      consumed += carry.length;
    } else {
      try {
        JSON.parse(tail);
        onLine(tail);
        consumed += carry.length;
      } catch {
      }
    }
  }
  return {readBytes, consumed, nextOffset: startOffset + consumed};
}

export function readClaudeTranscript(path, {statePath = '', commit = true} = {}) {
  const cursorFile = statePath || (path ? transcriptStatePath(path) : '');
  if (!path || !existsSync(path)) {
    return {messages: [], offset: 0, prevOffset: 0, bytesRead: 0, reset: false, statePath: cursorFile, commit: () => {}, consumePromptPending: () => false};
  }
  const size = statSync(path).size;
  const state = loadTranscriptState(cursorFile);
  const prevOffset = state.offset;
  let reset = false;
  if (size < state.offset) {
    state.offset = 0;
    state.lastAssistant = '';
    state.enqueued = [];
    state.promptPending = [];
    reset = true;
  }
  const messages = [];
  let bytesRead = 0;
  let dirty = reset;
  if (size > state.offset) {
    const res = scanLinesFromOffset(path, state.offset, size, row => {
      if (!row.trim()) return;
      let entry;
      try { entry = JSON.parse(row); } catch { return; }
      processTranscriptEntry(entry, state, messages);
    });
    bytesRead = res.readBytes;
    if (res.nextOffset !== state.offset) {
      state.offset = res.nextOffset;
      dirty = true;
    }
  }
  const doCommit = () => { if (dirty) { saveTranscriptState(cursorFile, state); dirty = false; } };
  if (commit) doCommit();
  const consumePromptPending = text => {
    if (!text) return false;
    const hit = consumeMatchingPending(state.promptPending, textDigest(text), Date.now());
    if (hit) saveTranscriptState(cursorFile, state);
    return hit;
  };
  return {messages, offset: state.offset, prevOffset, bytesRead, reset, statePath: cursorFile, commit: doCommit, consumePromptPending};
}

export function parseClaudeTranscript(path, {offset = 0, incremental = false, statePath = ''} = {}) {
  if (!path || !existsSync(path)) return [];
  if (incremental) return readClaudeTranscript(path, {statePath, commit: true}).messages;
  const size = statSync(path).size;
  const start = Number.isInteger(offset) && offset >= 0 && offset <= size ? offset : 0;
  const state = {offset: start, lastAssistant: '', enqueued: [], promptPending: []};
  const messages = [];
  if (size > start) {
    scanLinesFromOffset(path, start, size, row => {
      if (!row.trim()) return;
      let entry;
      try { entry = JSON.parse(row); } catch { return; }
      processTranscriptEntry(entry, state, messages);
    });
  }
  return messages;
}

function syncTranscript(root, cfg, input, lane) {
  if (!sessionCanCapture(cfg, input)) return null;
  const path = input?.transcript_path;
  if (!path || !existsSync(path)) return null;
  try {
    const delta = readClaudeTranscript(path, {commit: false});
    if (delta.messages.length) captureTranscriptWords(root, cfg, delta.messages, {lane: lane?.id || ''});
    delta.commit();
    return delta;
  } catch {
    return null;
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
const writeBoardShown = root => { try { writeFileAtomic(gitStateFile(root, 'recollector-board.json'), JSON.stringify({at: Date.now()})); } catch {} };

function messageDecisions(root, cfg, input) {
  const msg = /send_message$/.test(String(input.tool_name || '')) ? String(input.tool_input?.message || '') : '';
  if (!msg) return '';
  try {
    const {out = [], citeStops = []} = beforeReport(root, cfg, msg), i = out.findIndex(l => l.startsWith('DECIDED')), rows = [];
    if (i >= 0) for (const l of out.slice(i + 1)) { if (!/^(- |    )/.test(l)) break; rows.push(l); }
    return [
      citeStops.length ? 'WRONG CITE IN THIS MESSAGE (if it has gone, send the worker the right cite now):\n' + citeStops.map(s => s.message).join('\n') : '',
      rows.length ? "DECISIONS ON RECORD THIS MESSAGE TOUCHES (the agent's own notes, not the owner's approval: their newest words win, and a note that contradicts them is rewritten or deleted this turn, never quoted back to them):\n" + rows.join('\n') : '',
    ].filter(Boolean).join('\n\n');
  } catch { return ''; }
}

function throttledLines(root, fileName, intervalMs, getLines) {
  const lines = getLines() || [];
  if (!lines.length) return '';
  const file = gitStateFile(root, fileName);
  let at = 0;
  try { at = JSON.parse(readFileSync(file, 'utf8')).at || 0; } catch {}
  if (Date.now() - at < intervalMs) return '';
  try { writeFileAtomic(file, JSON.stringify({at: Date.now()})); } catch {}
  return lines.join('\n');
}

export function hookPre(root, cfg, input, lane = null, opts = {}) {
  syncTranscript(root, cfg, input, lane);
  if (/^(?:Write|Edit|MultiEdit)$/.test(input.tool_name || '')) {
    const history = opts.historyFor?.(root, cfg, input);
    if (history) console.log(JSON.stringify({hookSpecificOutput: {hookEventName: 'PreToolUse', additionalContext: history.slice(0, HOOK_BUDGET)}}));
    return;
  }
  if (input.tool_name === 'Read') { opts.historyFor?.(root, cfg, input); return; }
  opts.workerJob?.(root, cfg, input);
  const hits = proceduresOn(root, cfg, toolCallText(input));
  const gap = input.tool_name === 'Bash' && !hits.length ? opts.jobGap?.(root, cfg, lane, input.tool_input?.command || '') || '' : '';
  const repeats = [
    opts.historyFor?.(root, cfg, input),
    throttledLines(root, 'recollector-idle-shown.json', IDLE_PRE_MS, () => opts.idleLines?.(root, cfg)),
    throttledLines(root, 'recollector-failure-shown.json', PRE_REPEAT_MS, () => opts.sameFailure?.(root)),
    noteRepeats(root, cfg, input),
    messageDecisions(root, cfg, input),
    gap,
  ].filter(Boolean).join('\n\n');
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

export function hookSend(root, cfg, input, {beforeHooks = null, historyFor = null, lane = null} = {}) {
  syncTranscript(root, cfg, input, lane);
  const history = historyFor?.(root, cfg, input) || '';
  const denied = checkSend(root, cfg, input, beforeHooks);
  if (denied) console.log(JSON.stringify({hookSpecificOutput: {hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: [denied, history].filter(Boolean).join('\n\n').slice(0, HOOK_BUDGET)}}));
  else if (history) console.log(JSON.stringify({hookSpecificOutput: {hookEventName: 'PreToolUse', additionalContext: history.slice(0, HOOK_BUDGET)}}));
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
  try { appendRowAtomic(gitStateFile(root, 'recollector-hooks.tsv'), `${sub}\t${new Date().toISOString()}`); } catch {}
  if (sub === 'tool') {
    syncTranscript(root, cfg, input, lane);
    opts.noteFailure?.(root, input);
    return hookTool(root, cfg, lane, input);
  }
  if (sub === 'pre') return hookPre(root, cfg, input, lane, opts);
  if (sub === 'history') {
    syncTranscript(root, cfg, input, lane);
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
      if (sub === 'start') for (const l of opts.sessionStartLines?.(root, cfg, {lane: ''}) || []) console.log(l);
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
    if (sub === 'start') for (const l of opts.sessionStartLines?.(root, cfg, {lane: lane.id}) || []) console.log(l);
    if (source === 'startup') for (const p of startProcs()) console.log(`\nA fresh session: run \`recollector brief ${p.id}\` and do every step (${p.file}). Other lanes and promises: recollector now.`);
    else console.log(`\n(${source}: the board above is where the lane stands. Other lanes, loose ends and promises: recollector now. Before a task: recollector brief <task>.)`);
    return;
  }
  if (sub === 'prompt') {
    const canCapture = sessionCanCapture(cfg, input);
    const sync = canCapture ? syncTranscript(root, cfg, input, lane) : null;
    const rawPrompt = String(input.prompt ?? '').trim();
    let text = redactKeys(rawPrompt);
    opts.workerWord?.(root, cfg, text);
    for (const l of opts.idleLines?.(root, cfg) || []) console.log(l);
    for (const l of opts.topLines?.(root, cfg) || []) console.log(l);
    if (!rawPrompt || isHarnessText(rawPrompt) || [].concat(cfg.raw.hookSkip || []).some(pat => new RegExp(pat, 'i').test(rawPrompt))) return;
    const upload = isRelayPrompt(rawPrompt), typed = upload ? (opts.typedWithUpload || typedWithUpload)(rawPrompt) || '' : '', relay = upload && !typed;
    const hasCredential = containsCredential(rawPrompt, cfg);
    const toLane = process.env.RECOLLECTOR_LANE || readMyLane(root), answered = answeredReply(input.transcript_path);
    const to = {...(toLane ? {lane: toLane} : {}), ...(answered ? {context: answered} : {})}, tag = t => (isCorrection(t) ? {tags: 'correction'} : {});
    const recorder = opts.recordWord || cmdWord;
    let cite = '';
    if (canCapture && !hasCredential) {
      const wasEnqueued = Boolean(sync?.consumePromptPending?.(rawPrompt));
      const recOpts = {quiet: true, matchAnyTime: wasEnqueued, windowMs: 30 * 60 * 1000};
      cite = withRecordsLock(root, () => {
        const all = recorder(root, cfg, {source: upload ? 'relay' : 'prompt', ...to, ...tag(text)}, [text], recOpts);
        return typed && !containsCredential(typed, cfg)
          ? recorder(root, cfg, {source: 'prompt', ...to, ...tag(typed)}, [typed], recOpts)
          : all;
      });
    }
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
        const w = (d.words || []).map(c => wordsByCite.get(c)).find(isPersonWords);
        const attr = attribution(d, wordsByCite);
        const note = attr === "agent's rule" ? " (an agent's rule: no owner words back it, so it can be challenged)" : attr ? ` (${attr})` : '';
        console.log(`- ${clip(d.title, 140)}${d.archived ? ' (back from the archive: their words match this)' : ''}${note}`);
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
    }
    if (!relay && cite) console.log(`Decides something? recollector decide "<one line>" --words ${cite}`);
    return;
  }
  if (sub === 'send') return hookSend(root, cfg, input, {...opts, lane});
  if (sub !== 'stop') fail('usage: recollector hook start|compact|prompt|send|stop|pre|tool');
  syncTranscript(root, cfg, input, lane);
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
