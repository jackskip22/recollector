import {createInterface} from 'node:readline';
import {createHash} from 'node:crypto';
import {closeSync, existsSync, openSync, readFileSync, readSync, realpathSync, statSync, writeFileSync} from 'node:fs';
import {homedir, tmpdir} from 'node:os';
import {basename, join, resolve} from 'node:path';
import {
  BOARD_BUDGET_BYTES, HARNESS_TEXT_RE, activeMission, appendRowAtomic, attribution, captureTranscriptWords, clip,
  cmdWord, containsCredential, decisionsShown, fail, findDecisions, gitStateFile, isCorrection,
  isHarnessText, isLiveWork, isPersonWords, isRelayPrompt, laneConfig, laneWordsMatch, loadProcedures,
  normQuoteText, nowInZone, oneTool, optionText, pageBody, parseTimestamp, proceduresOn, readMyLane,
  readRecords, redactKeys, shortStamp, typedWithUpload, unsavedMessages, writeFileAtomic, handedIn, typedIn
} from '../core.mjs';
import {beforeReport, isStamped, logStop, stampDraft} from '../before.mjs';
import {answeredAlready, answeredLines} from '../choice.mjs';
import {knownItemLines, proceduresFor} from '../brief.mjs';
import {projectHint} from '../projects.mjs';
import {
  commandShape, hookTool, laneActivity, laneBoardFit, noteRepeats, repeatName,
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
const TRANSCRIPT_CHUNK = 4 * 1024 * 1024;

export const CLAUDE_SEND_TOOLS = 'SendUserFile|mcp__claude-code-remote__send_message|mcp__claude-code-remote__create_session';

export function toolCallText(input) {
  const ti = input?.tool_input || {}, body = typeof ti.command === 'string' ? ti.command : JSON.stringify(ti);
  return `${input?.tool_name || ''} ${String(body).slice(0, 20000)}`;
}

function wordsLane(root, cfg) {
  const id = String(process.env.CLAUDE_CODE_REMOTE_SESSION_ID || '').split('_').pop();
  const named = id && Object.entries(cfg.raw.lanes || {}).find(([, l]) => String(l?.holder || '').includes(`session_${id}`))?.[0];
  return process.env.RECOLLECTOR_LANE || named || readMyLane(root);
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
    return {offset: Number.isInteger(raw.offset) && raw.offset >= 0 ? raw.offset : 0, lastAssistant: String(raw.lastAssistant || '')};
  } catch { return {offset: 0, lastAssistant: ''}; }
}

function saveTranscriptState(file, state) {
  try { writeFileAtomic(file, JSON.stringify({offset: state.offset, lastAssistant: state.lastAssistant.slice(-800)})); } catch {}
}

export function personMessage(entry) {
  if (!entry || entry.isSidechain || entry.isMeta || entry.isCompactSummary || entry.isVisibleInTranscriptOnly) return null;
  let content, id;
  if (entry.type === 'user' && entry.toolUseResult === undefined) {
    if (!(entry.origin ? entry.origin.kind === 'human' : ['typed', 'sdk'].includes(entry.promptSource))) return null;
    content = entry.message?.content;
    id = entry.uuid;
  } else if (entry.type === 'attachment' && entry.attachment?.type === 'queued_command' && entry.attachment.commandMode === 'prompt') {
    const a = entry.attachment;
    if (!(a.origin ? a.origin.kind === 'human' : a.humanTurn === true)) return null;
    content = a.prompt;
    id = a.source_uuid || entry.uuid;
  } else return null;
  const parts = Array.isArray(content) ? content : [];
  if (parts.some(p => p?.type === 'tool_result')) return null;
  let text = typeof content === 'string' ? content.trim() : parts.filter(p => p?.type === 'text').map(p => String(p.text || '').trim()).filter(Boolean).join('\n');
  if (text.startsWith('<command-')) text = /<command-args>([\s\S]*?)<\/command-args>/.exec(text)?.[1].trim() || '';
  else if (HARNESS_TEXT_RE.test(text)) return null;
  if (!text && parts.some(p => p?.type === 'image' || p?.type === 'document')) text = '(sent a picture or file with no words)';
  if (!/[\p{L}\p{N}\p{Extended_Pictographic}]/u.test(text)) return null;
  const timeMs = Date.parse(entry.timestamp ?? entry.attachment?.timestamp);
  const scripted = !entry.origin && entry.promptSource === 'sdk';
  return {id: String(id || `${timeMs}-${textDigest(text)}`), text, ...(timeMs > 0 ? {timeMs} : {}), ...(scripted ? {scripted} : {})};
}

function processLine(row, state, messages) {
  if (row.includes('"type":"assistant"')) { if (row.includes('"type":"text"')) state.reply = row; return; }
  if (!/"(?:human|typed|humanTurn|sdk)"/.test(row)) return;
  let entry, message;
  try { entry = JSON.parse(row); message = personMessage(entry); } catch { return; }
  if (!message) return;
  const flat = lastReply(state).replace(/\S*#[wW]-\S*/g, '').replace(/\s+/g, ' ').trim();
  messages.push({...message, ...(flat ? {context: `answering: ${flat.length > 700 ? `...${flat.slice(-700)}` : flat}`} : {})});
}

function lastReply(state) {
  if (state.reply) {
    try { for (const p of JSON.parse(state.reply).message.content) if (p.type === 'text' && p.text.trim()) state.lastAssistant = redactKeys(p.text); } catch {}
    state.reply = '';
  }
  return state.lastAssistant;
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
  if (!path || !existsSync(path)) return {messages: [], offset: 0, prevOffset: 0, bytesRead: 0, reset: false, statePath: cursorFile, commit: () => {}};
  const size = statSync(path).size, state = loadTranscriptState(cursorFile), prevOffset = state.offset, reset = size < state.offset;
  if (reset) Object.assign(state, {offset: 0, lastAssistant: ''});
  const messages = [];
  let bytesRead = 0, dirty = reset;
  if (size > state.offset) {
    const res = scanLinesFromOffset(path, state.offset, size, row => processLine(row, state, messages));
    bytesRead = res.readBytes;
    if (res.nextOffset !== state.offset) { state.offset = res.nextOffset; dirty = true; }
    lastReply(state);
  }
  const doCommit = () => { if (dirty) { saveTranscriptState(cursorFile, state); dirty = false; } };
  if (commit) doCommit();
  return {messages, offset: state.offset, prevOffset, bytesRead, reset, statePath: cursorFile, commit: doCommit};
}

export function parseClaudeTranscript(path) {
  if (!path || !existsSync(path)) return [];
  const state = {offset: 0, lastAssistant: ''}, messages = [];
  scanLinesFromOffset(path, 0, statSync(path).size, row => processLine(row, state, messages));
  return messages;
}

export function saveTranscript(root, cfg, path, lane = '') {
  if (!existsSync(path) || !readFileSync(path, 'utf8').includes('"type":"')) return null;
  const res = captureTranscriptWords(root, cfg, parseClaudeTranscript(path), {lane: lane || wordsLane(root, cfg)});
  const refused = res.skippedCredentials ? `, ${res.skippedCredentials} refused for holding a secret` : '';
  console.log(`captured ${res.recorded.length} word${res.recorded.length === 1 ? '' : 's'} (${res.skipped} skipped${refused})${res.recorded.length ? `: ${res.recorded.join(', ')}` : ''}`);
  return res.recorded;
}

function syncTranscript(root, cfg, input, lane) {
  if (process.env.RECOLLECTOR_NO_CAPTURE === '1') return;
  const path = input?.transcript_path;
  if (!path || !existsSync(path)) return;
  try {
    const delta = readClaudeTranscript(path, {commit: false});
    if (delta.messages.length) captureTranscriptWords(root, cfg, delta.messages, {lane: lane?.id || wordsLane(root, cfg)});
    delta.commit();
  } catch (err) { console.error(`recollector: words not saved: ${err.message}`); }
}

export function missingWords(root, cfg, input) {
  const path = input?.transcript_path;
  if (process.env.RECOLLECTOR_NO_CAPTURE === '1' || !path || !existsSync(path)) return '';
  const n = unsavedMessages(root, cfg, parseClaudeTranscript(path)).missing.length;
  if (!n) return '';
  return `WORDS NOT SAVED: ${n} of the person's messages in this session ${n === 1 ? 'is' : 'are'} not in ${cfg.recordsDir}/words. Put them back: node "${process.argv[1]}" --root "${root}" save --from "${path}"`;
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

function wrongCites(root, cfg, input) {
  const msg = /send_message$/.test(String(input.tool_name || '')) ? String(input.tool_input?.message || '') : '';
  if (!msg) return '';
  try {
    const {citeStops = []} = beforeReport(root, cfg, msg);
    return citeStops.length ? 'WRONG CITE IN THIS MESSAGE (if it has gone, send the worker the right cite now):\n' + citeStops.map(s => s.message).join('\n') : '';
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

export function detachNotice(input) {
  if (input?.tool_name !== 'Bash' || input.tool_input?.run_in_background) return '';
  const cmd = String(input.tool_input?.command || '').replace(/'[^']*'|"(?:\\.|[^"\\])*"/g, "''");
  return /(?<![&>|<])&(?![&>\d])\s*(?:$|\n|;|\)|echo\b|wait\b|sleep\b)/.test(cmd)
    ? 'DETACHED: this command backgrounds itself with a bare &, so nothing tracks or stops it. Run it with run_in_background instead, and stop the one already started by its exact PID.' : '';
}

export function hookPre(root, cfg, input, lane = null, opts = {}) {
  syncTranscript(root, cfg, input, lane);
  if (/^(?:Write|Edit|MultiEdit)$/.test(input.tool_name || '')) {
    const history = opts.historyFor?.(root, cfg, input);
    if (history) console.log(JSON.stringify({hookSpecificOutput: {hookEventName: 'PreToolUse', additionalContext: history.slice(0, HOOK_BUDGET)}}));
    return;
  }
  if (input.tool_name === 'Read') { opts.historyFor?.(root, cfg, input); return; }
  const hits = proceduresOn(root, cfg, toolCallText(input));
  const gap = input.tool_name === 'Bash' && !hits.length ? opts.jobGap?.(root, cfg, lane, input.tool_input?.command || '') || '' : '';
  const repeats = [
    opts.historyFor?.(root, cfg, input),
    opts.pluginLines?.(root, cfg, 'command', input).join('\n'),
    opts.nudge?.(root, cfg),
    stepsNaming(root, cfg, input, hits),
    throttledLines(root, 'recollector-failure-shown.json', PRE_REPEAT_MS, () => opts.sameFailure?.(root)),
    noteRepeats(root, cfg, input),
    wrongCites(root, cfg, input),
    gap,
    detachNotice(input),
  ].filter(Boolean).join('\n\n');
  if (repeats) console.log(JSON.stringify({hookSpecificOutput: {hookEventName: 'PreToolUse', additionalContext: repeats.slice(0, HOOK_BUDGET)}}));
}

function stepsNaming(root, cfg, input, hits) {
  const scripts = input.tool_name === 'Bash' ? scriptsRun(input.tool_input?.command || '').map(p => basename(p)) : [], held = new Set(hits.map(p => p.id));
  if (!scripts.length) return '';
  const file = gitStateFile(root, 'recollector-steps-shown.json'), now = Date.now(), out = [];
  let shown = {};
  try { shown = JSON.parse(readFileSync(file, 'utf8')); } catch {}
  for (const name of scripts) {
    if (now - (shown[name] || 0) < 6 * 3600e3) continue;
    const lines = loadProcedures(root, cfg).items.filter(p => !held.has(p.id) && !(p.tool || '').includes(name))
      .flatMap(p => p.body.split('\n').filter(l => [...l.matchAll(/`([^`]+)`/g)].some(m => m[1].split(/[\s/]+/).includes(name))).map(l => `STEP THAT NAMES ${name}: ${clip(l.trim(), 300)} (procedure ${p.id})`));
    if (lines.length) { out.push(...lines.slice(0, 2)); shown[name] = now; }
  }
  if (out.length) writeFileSync(file, JSON.stringify(Object.fromEntries(Object.entries(shown).filter(([, t]) => now - t < 24 * 3600e3))));
  return out.join('\n');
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
  return `Not sent: it breaks RULE lines in the procedures. Change it to obey them, or if it already does, run recollector check <the text or file> --ok "<why>" and send again.\n${ruleOut.join('\n')}`;
}

export function hookSend(root, cfg, input, {beforeHooks = null, historyFor = null, recordHanded = null, lane = null} = {}) {
  syncTranscript(root, cfg, input, lane);
  const history = historyFor?.(root, cfg, input) || '';
  const denied = checkSend(root, cfg, input, beforeHooks);
  if (denied) console.log(JSON.stringify({hookSpecificOutput: {hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: [denied, history].filter(Boolean).join('\n\n').slice(0, HOOK_BUDGET)}}));
  else {
    const files = [].concat(input.tool_input?.files || []).map(f => basename(String(f)));
    if (files.length && /User(?:File|Message)?$/i.test(input.tool_name || '')) recordHanded?.(root, cfg, `${files.join(', ')}${input.tool_input.caption ? `: ${input.tool_input.caption}` : ''}`);
    if (history) console.log(JSON.stringify({hookSpecificOutput: {hookEventName: 'PreToolUse', additionalContext: history.slice(0, HOOK_BUDGET)}}));
  }
}

export function writeClaudeHooks(root, {settingsPath = '', command = 'npx recollector'} = {}) {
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
  add('SessionStart', 'hello');
  add('PreToolUse', 'pre', 'Bash|Read|Write|Edit|MultiEdit|mcp__.*');
  add('PostToolUse', 'tool', 'Bash');
  add('PostToolUseFailure', 'tool', 'Bash');
  if (added) writeFileAtomic(path, JSON.stringify(settings, null, 2) + '\n');
  return added ? `${added} hook(s) written` : 'kept existing';
}

const ALLOW_RULE = 'Bash(npx recollector:*)';
export async function askAllow(path) {
  let settings = {};
  try { if (existsSync(path)) settings = JSON.parse(readFileSync(path, 'utf8')); } catch { return; }
  if (settings.permissions?.allow?.includes(ALLOW_RULE)) return;
  console.log(`\nLet Claude run recollector without asking?\nThis adds "${ALLOW_RULE}" to permissions.allow in ${path}`);
  if (!process.stdin.isTTY || !process.stdout.isTTY) return console.log('Not added: there was nobody to answer. Add that line yourself to allow it.');
  const ask = createInterface({input: process.stdin, output: process.stdout});
  const answer = await new Promise(done => { ask.on('close', () => done('')); ask.question('yes or no [no]: ', done); });
  ask.close();
  if (!/^y(?:es)?$/i.test(answer.trim())) return console.log('Not added.');
  ((settings.permissions ??= {}).allow ??= []).push(ALLOW_RULE);
  writeFileAtomic(path, JSON.stringify(settings, null, 2) + '\n');
  console.log('Added.');
}

export async function cmdInstallHooks(root, cfg, flags, pos, opts = {}) {
  const userMode = Boolean(flags.user);
  const settingsPath = optionText(flags.settings)
    ? resolve(root, optionText(flags.settings))
    : userMode ? join(homedir(), '.claude', 'settings.json') : join(root, '.claude', 'settings.json');
  const command = userMode ? `npx recollector --root ${JSON.stringify(root)}` : 'npx recollector';
  const status = writeClaudeHooks(root, {settingsPath, command});
  console.log(`${settingsPath}: ${status}`);
  if (opts.installBillingGuard && flags['billing-guard']) {
    console.log(`billing-guard: ${opts.installBillingGuard(root, {settingsPath})}`);
  }
  await askAllow(settingsPath);
}

export async function cmdHook(root, cfg, sub, flags = {}, opts = {}) {
  let input = {};
  if (!typedIn()) {
    const raw = handedIn();
    try { input = JSON.parse(raw); } catch { input = {prompt: raw}; }
    if (!input || typeof input !== 'object') input = {prompt: raw};
  }
  if (sub === 'hello') {
    const said = gitStateFile(root, 'recollector-hello');
    if (existsSync(said)) return;
    writeFileAtomic(said, '');
    return console.log(JSON.stringify({systemMessage: `Recollector is on: your messages are saved in ${cfg.recordsDir}/words.`}));
  }
  const lane = laneConfig(cfg, flags.lane, root);
  try { appendRowAtomic(gitStateFile(root, 'recollector-hooks.tsv'), `${sub}\t${new Date().toISOString()}`); } catch {}
  if (sub === 'tool') {
    syncTranscript(root, cfg, input, lane);
    const failed = input.hook_event_name === 'PostToolUseFailure';
    if (failed) input.tool_response = {stdout: '', stderr: String(input.error || '')};
    opts.noteFailure?.(root, input);
    if (!failed) hookTool(root, cfg, lane, input);
    const said = opts.pluginLines?.(root, cfg, 'result', input) || [];
    if (said.length) console.log(JSON.stringify({hookSpecificOutput: {hookEventName: failed ? 'PostToolUseFailure' : 'PostToolUse', additionalContext: said.join('\n').slice(0, HOOK_BUDGET)}}));
    return;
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
    syncTranscript(root, cfg, input, lane);
    opts.forgetReads?.(root);
    const source = sub === 'compact' ? 'compact' : String(input.source || 'startup'), unsaved = missingWords(root, cfg, input);
    const fundamentals = readRecords(root, cfg, 'fundamentals').map((l, i) => `${i + 1}. ${l}`), rules = lane && opts.ruleLines ? opts.ruleLines(cfg) : [];
    const mission = activeMission(readRecords(root, cfg, 'decisions').items, readRecords(root, cfg, 'words').byCite, cfg);
    let left = HOOK_BUDGET;
    const say = (lines, short = '') => {
      const text = lines.filter(Boolean).join('\n'), said = !text ? '' : Buffer.byteLength(text) < left ? text : Buffer.byteLength(short) < left ? short : '';
      if (said) { console.log(said); left -= Buffer.byteLength(said) + 1; }
    };
    say([unsaved, ...(opts.pluginLines?.(root, cfg, 'start', input) || [])]);
    const board = laneBoardFit(root, cfg, lane, BOARD_BUDGET_BYTES, getBoardHooks());
    say(board);
    writeBoardShown(root);
    if (sub === 'start') say(opts.sessionStartLines?.(root, cfg, {lane: lane?.id || ''}) || [], 'Runs and waits of the last session: recollector watch start');
    if (fundamentals.length && !board.some(l => l.startsWith('FUNDAMENTALS'))) say(['FUNDAMENTALS (this project):', ...fundamentals], `Read ${cfg.recordsDir}/fundamentals.md`);
    if (mission) say([clip(mission.title.replace(/^MISSION:?\s*/i, 'MISSION: '), 400)]);
    say(rules);
    for (const p of readRecords(root, cfg, 'procedures').items.filter(x => /\bsession start\b/i.test(x.when))) {
      if (source === 'startup') say([`\nSTART PROCEDURE (${p.file}, do every step now):\n${p.body.trim()}`], `\nA fresh session: run \`recollector about ${p.id}\` and do every step (${p.file}).`);
    }
    if (source !== 'startup') say([`(${source}: the board above is where things stand. Before a task: recollector about <task>.)`]);
    return;
  }
  if (sub === 'prompt') {
    syncTranscript(root, cfg, input, lane);
    const rawPrompt = String(input.prompt ?? '').trim();
    let text = redactKeys(rawPrompt);
    for (const l of opts.topLines?.(root, cfg) || []) console.log(l);
    if (!rawPrompt || isHarnessText(rawPrompt) || [].concat(cfg.raw.hookSkip || []).some(pat => new RegExp(pat, 'i').test(rawPrompt))) return;
    const upload = isRelayPrompt(rawPrompt), typed = upload ? (opts.typedWithUpload || typedWithUpload)(rawPrompt) || '' : '', relay = upload && !typed;
    const hasCredential = containsCredential(rawPrompt, cfg);
    if (hasCredential) console.log('WORDS NOT SAVED: this message holds a key or password, so it was not recorded. Tell the person.');
    const toLane = wordsLane(root, cfg), answered = answeredReply(input.transcript_path);
    const to = {...(toLane ? {lane: toLane} : {}), ...(answered ? {context: answered} : {})}, tag = t => (isCorrection(t) ? {tags: 'correction'} : {});
    const recorder = opts.recordWord || cmdWord;
    let cite = '';
    if (!input.transcript_path && !hasCredential && process.env.RECOLLECTOR_NO_CAPTURE !== '1') {
      const recOpts = {quiet: true, matchAnyTime: false, windowMs: 30 * 60 * 1000};
      const unsure = t => ({tags: ['unconfirmed', tag(t).tags].filter(Boolean).join(',')});
      cite = recorder(root, cfg, {source: upload ? 'relay' : 'prompt', ...to, ...unsure(text)}, [text], recOpts);
      if (typed && !containsCredential(typed, cfg)) cite = recorder(root, cfg, {source: 'prompt', ...to, ...unsure(typed)}, [typed], recOpts);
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
    if (!relay) for (const l of [...projectHint(root, cfg, text, workItems), ...knownItemLines(root, cfg, text, {items: workItems})]) console.log(l);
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
        console.log('ORDERS NOBODY HOLDS ON THIS (hold with item open|update --words <cite>, decide --words <cite>, or save --note <cite>):');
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
      if (owed.length > 2) console.log(`  + ${owed.length - 2} more: recollector board`);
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
  if (sub === 'ask') {
    const asked = askedInBox(input.tool_input), lines = [...answeredLines(answeredAlready(root, cfg, asked)), ...(opts.handedAlready?.(root, cfg, asked) || [])];
    if (lines.length) console.log(JSON.stringify({hookSpecificOutput: {hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: `${lines.join('\n')}\nUse the answer and leave the question out. If it is a new question all the same, send it again.`}}));
    return;
  }
  if (sub !== 'stop' && sub !== 'save') fail('usage: recollector hook start|compact|prompt|send|ask|stop|save|pre|tool');
  syncTranscript(root, cfg, input, lane);
  const unsaved = missingWords(root, cfg, input), say = (out = {}) => { if (unsaved || out.decision) console.log(JSON.stringify({...(unsaved ? {systemMessage: unsaved} : {}), ...out})); };
  if (input.stop_hook_active || !input.transcript_path || !existsSync(input.transcript_path)) return say();
  if (sub === 'save') return say();
  const now = replies(input.transcript_path).now, again = [...answeredLines(answeredAlready(root, cfg, now)), ...(opts.handedAlready?.(root, cfg, now) || [])];
  if (again.length) return say({decision: 'block', reason: `${again.join('\n')}\nTell the person in one line that you have the answer, and go on with it.`});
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
        if (part.type === 'tool_use' && /recollector(?:\.mjs)?\b[^\n]*\bcheck\b/.test(JSON.stringify(part.input || {}))) checked = true;
      }
    }
  }
  if (!last.trim() || checked || isStamped(root, last)) return say();
  const {ruleOut, rules} = beforeReport(root, cfg, last, {kind: 'message', hooks: opts.beforeHooks || null});
  if (!rules.length) return say();
  stampDraft(root, last, 'stop hook shown');
  say({decision: 'block', reason: `This reply breaks a RULE line in the procedures and did not go through \`recollector check\` this turn. The records say:\n${ruleOut.join('\n')}\nIf it breaks one of these lines, send the corrected reply. If it does not, end the turn without another message.`});
}

export const askedInBox = input => [input?.ask, ...(Array.isArray(input?.questions) ? input.questions.map(q => q?.question) : [])].filter(q => typeof q === 'string' && q.trim()).join(' ');

function replies(path) {
  let text = '', box = '', final = '';
  const whole = () => (!box || text.includes(box) ? text : `${text} ${box}`);
  for (const row of readFileSync(path, 'utf8').split('\n')) {
    let entry;
    try { entry = JSON.parse(row); } catch { continue; }
    if (entry.type === 'assistant') for (const part of Array.isArray(entry.message?.content) ? entry.message.content : []) {
      if (part.type === 'text' && part.text.trim()) text = part.text;
      else if (part.type === 'tool_use') box = askedInBox(part.input) || box;
    }
    if (entry.type === 'system' && entry.subtype === 'stop_hook_summary') { final = whole(); text = ''; box = ''; }
  }
  return {final, now: whole()};
}

export function answeredReply(path, max = 700) {
  if (!path || !existsSync(path)) return '';
  const {final, now} = replies(path), flat = (final || now).replace(/\S*#[wW]-\S*/g, '').replace(/\s+/g, ' ').trim();
  return flat ? `answering: ${flat.length > max ? `...${flat.slice(-max)}` : flat}` : '';
}

export const plugin = {
  name: 'claude-code',
  commands: {hook: cmdHook, 'install-hooks': cmdInstallHooks},
};
