#!/usr/bin/env node
import {execFileSync, spawnSync} from 'node:child_process';
import {constants, copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, renameSync, statSync, unlinkSync, writeFileSync} from 'node:fs';
import {basename, dirname, join, relative, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {
  CLOCK_GRACE_MS, CLOSED_STATUSES, COMMON, DECISION_KEY_ORDER, DEFAULT_STATUSES,
  FUNDAMENTAL_WORDS, FUNDAMENTALS_MAX, HARNESS_TEXT_RE, MERGE_DRIVER, PAGE_CHARS, PAGE_LINES,
  PROCEDURE_KEY_ORDER, PROCEDURE_STEPS_MAX, RECOLLECTOR_RULES, TIME_FLAGS, TRIAGE_STALE_HOURS,
  WORK_KEY_ORDER, activeMission, archiveCarriedInProcedure, attribution, behindLines,
  briefParkLines, captureTranscriptWords, checkProofs, citedWords, citedWordsTime, clip,
  cmdDecide, cmdItem, cmdJob, cmdJobs, cmdNote, cmdPark, cmdParked, cmdPush, cmdSpec, cmdUnpark,
  cmdWord, compareDecisionsNewestFirst, containsCredential, decisionCitedMs, decisionDate, decisionUpdatedMs,
  detectDraftKind, draftQuestions, ensureMergeDriver, escRegex, extractCitedWordIds,
  extractLatestDateFromText, extractOriginalText, fail, findDecisions, findRecord, formatAge,
  formatList, gitStateFile, gitTry, hasGitRemote, hasPersonCite, isCorrection, isHarnessText, isLiveWork,
  isMissionDecision, isRelayPrompt, isValidYmd, laneGoals, latestItemTimestamp, loadConfig,
  loadDecisions, loadFundamentals, loadParked, loadProcedures, loadWords, loadWork, lostCites,
  myLaneFile, normalizeStatus, noteClock, nowInZone, onMatchers, oneTool, optionBody, optionText,
  parseDue, parseDurationMs, parseFrontMatter, parseList, parseTimestamp, parkedTopicsLine, posix,
  printProcedure, printSaid, procedureMatches, proceduresOn, proofsOnBranch, quoteKey,
  readRecords, recollectorRuleLines, recordSlug, recordWord, redactKeys, redactSecrets,
  rejectInventedTimeFlags, requireJob, resolveBranchRef, saidAbout, searchText,
  serializeFrontMatter, slugify, specLines, stampMs, standingWords, systemTimezone, typedWithUpload,
  withRecordsLock, wordsBehind, writeFileAtomic, writeItem, jobOpenFlags,
} from './core.mjs';
import {assertCites, attributions, checkCites, quoteFound} from './cite.mjs';
import {cmdMail, ensureMailGuardWorkflow, mailAlertLines, mailConfig, teamLines} from './mail.mjs';
import {
  checkWatches, cmdRun, cmdRuns, cmdSessionStart, cmdWatch, findRun, interruptedRuns, loadRuns,
  loadWatches, loadWatchesDetailed, parseRunOutput, runActivity, sessionStartLines,
  silentBoardLines,
} from './watch.mjs';
import {
  cmdIncoming, cmdReconcile, freshReconcile, keepOpen, reconcileBoardLine, reconcileCount,
  reconcileLines,
} from './reconcile.mjs';
import {burnBoardLine, cmdBurn, fromArchive, shelfLines, sizeLines, tidyShelf} from './burn.mjs';
import {
  HEALTH_LIMITS, beforeTally, cmdDeployNotes, cmdHealth, cmdIntegrator, cmdOrders, cmdOwed,
  deployNotes, gapBoardLines, healthRows, matchingOrders, noteFailure, noteJobGap, orderLine,
  orderLines, owedLines, sameFailureLines, unheldOrders,
} from './health.mjs';
import {
  buildPacket, checkDecidedPublicLines, checkPacketInputs, cmdLand, cmdLandCheck, cmdLandPush,
  cmdPackets, cmdReturn, cmdSettled, extractExactWordingRules, extractRecordedBase,
  extractReportSections, extractTextPatches, extractZip, fileReturn, findPacketItem,
  findVerifiedCheck, hashLandSteps, inspectFindingsSection, isAllowedLandDiffPath,
  isPublicFilePath, isSharedZipOnMachine, keepAssessed, packetBoardLines, packetLaunchState,
  parseSharedSent, patchPaths, recordSharedSent, runReturnChecks, sentPacketStatuses,
  sharedZipStatuses,
} from './deliver.mjs';
import {beforeReport, cmdBefore, defaultBeforeHooks, formatFocusedReminders} from './before.mjs';
import {
  briefWorkHooks, cmdBrief, cmdHistory, extractNextTargets, findNextDoneEvent, forgetReads,
  formatBriefWorkLines, formatDoNextLine, formatWaitingLines, historyForPre, isWaitingOnPerson,
  loadConfiguredLogs, newestItemNote, newestLines, prepareBriefWork, proceduresFor, statusLines,
  yourMoves,
} from './brief.mjs';
import {
  cmdBoard, cmdBoardSync, cmdToday, cmdWorker, collectStaleProposals, commandShape, idleHookLines,
  idleTopLines, laneActivity, laneBoardFit, laneLine, loadRosterDetailed, noteWorkerJob,
  noteWorkerWord, repeatName, repeatedUnnamed, scriptsRun, teamBlock, teamBoardLines, unmovedLines,
} from './board.mjs';
import {
  BILLING_GUARD_MATCHER, billingGuardResponse, checkBillingGuard, cmdBillingGuard,
  writeBillingGuardHook,
} from './plugins/billing-guard.mjs';
import {
  cmdHook, cmdInstallHooks, parseClaudeTranscript, readClaudeTranscript, sessionCanCapture,
  toolCallText, transcriptStatePath, writeClaudeHooks,
} from './plugins/claude-code.mjs';

export {
  BILLING_GUARD_MATCHER, CLOSED_STATUSES, DECISION_KEY_ORDER, DEFAULT_STATUSES, HARNESS_TEXT_RE,
  HEALTH_LIMITS, PROCEDURE_KEY_ORDER, PROCEDURE_STEPS_MAX, RECOLLECTOR_RULES, TRIAGE_STALE_HOURS,
  WORK_KEY_ORDER, attributions, beforeReport, beforeTally, behindLines, billingGuardResponse,
  buildPacket, captureTranscriptWords, checkBillingGuard, checkCites, checkDecidedPublicLines,
  checkProofs, checkWatches, clip, cmdBillingGuard, cmdHook, cmdInstallHooks, cmdLand, cmdLandCheck,
  cmdLandPush, cmdReturn, collectStaleProposals, commandShape, containsCredential, deployNotes,
  detectDraftKind, draftQuestions, extractCitedWordIds, extractExactWordingRules,
  extractLatestDateFromText, extractOriginalText, extractRecordedBase, extractReportSections,
  extractTextPatches, extractZip, fail, fileReturn, findDecisions, findNextDoneEvent,
  findPacketItem, findRun, findVerifiedCheck, formatAge, formatBriefWorkLines, formatDoNextLine,
  formatList, formatWaitingLines, hashLandSteps, healthRows, inspectFindingsSection,
  interruptedRuns, isAllowedLandDiffPath, isCorrection, isHarnessText, isPublicFilePath,
  isRelayPrompt, isSharedZipOnMachine, isValidYmd, isWaitingOnPerson, laneBoardFit, loadConfig,
  loadDecisions, loadProcedures, loadRuns, loadWatches, loadWords, loadWork, mailConfig,
  newestItemNote, normalizeStatus, nowInZone, onMatchers, oneTool, packetBoardLines,
  packetLaunchState, parseClaudeTranscript, parseDue, parseDurationMs, parseFrontMatter, parseList,
  parseRunOutput, parseSharedSent, parseTimestamp, patchPaths, prepareBriefWork, printProcedure,
  proceduresFor, proceduresOn, proofsOnBranch, quoteFound, readClaudeTranscript, readRecords,
  recollectorRuleLines, recordSharedSent, recordWord, redactKeys, redactSecrets, repeatedUnnamed,
  runActivity, runReturnChecks, saidAbout, scriptsRun, sentPacketStatuses, serializeFrontMatter,
  sessionCanCapture, sessionStartLines, sharedZipStatuses, silentBoardLines, slugify, specLines,
  standingWords, systemTimezone, toolCallText, transcriptStatePath, wordsBehind,
  writeBillingGuardHook, writeClaudeHooks, writeItem, yourMoves, extractNextTargets,
};

function printFundamentals(root, cfg, {rules = false} = {}) {
  if (rules) for (const line of recollectorRuleLines()) console.log(line);
  const items = loadFundamentals(root, cfg);
  if (!items.length) return;
  console.log('FUNDAMENTALS (this project):');
  items.forEach((line, i) => console.log(`${i + 1}. ${line}`));
}

const globRegexCache = new Map();
function matchGlob(pattern, text) {
  const key = `i:${pattern}`;
  let re = globRegexCache.get(key);
  if (!re) {
    re = new RegExp('^' + String(pattern || '').replace(/[.+^$${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.') + '$', 'i');
    globRegexCache.set(key, re);
  }
  return re.test(String(text || ''));
}

function effectiveHolders(cfg) {
  return cfg?.holders || {agentCadenceMs: 2 * 3600000, peopleCadenceMs: 24 * 3600000, people: [], branches: ['task/{id}-*', 'task/{id}'], patterns: []};
}


const SHIPPED_FILE = 'shipped.tsv';
const shippedFile = (root, cfg) => join(root, cfg.recordsDir, SHIPPED_FILE);

function shippedRows(root, cfg) {
  const file = shippedFile(root, cfg);
  if (!existsSync(file)) return [];
  return readFileSync(file, 'utf8').split('\n').filter(l => l && !l.startsWith('#'))
    .map(l => { const [stamp, what, commit, home, saved = ''] = l.split('\t'); return {stamp, what, commit, home, saved}; });
}

function shippedState(root, r, {fetch = false} = {}) {
  if (!gitTry(root, ['cat-file', '-e', `${r.commit}^{commit}`], 20000).ok) return `not in this clone, so not on ${r.home}`;
  const ref = resolveBranchRef(root, r.home, 'origin');
  if (!ref) return `unchecked: no ${r.home} here`;
  const on = () => gitTry(root, ['merge-base', '--is-ancestor', r.commit, ref], 20000).ok;
  if (on()) return 'saved';
  if (!fetch || !hasGitRemote(root, 'origin')) return `not on ${r.home}`;
  const shallow = gitTry(root, ['rev-parse', '--is-shallow-repository'], 20000).stdout.trim();
  for (let i = 0; shallow === 'true' && i < 4; i++) {
    gitTry(root, ['fetch', '-q', '--deepen=1000', 'origin', `+refs/heads/${r.home}:refs/remotes/origin/${r.home}`], 180000);
    if (on()) return 'saved';
  }
  return `not on ${r.home}`;
}

function shippedUnsaved(root, cfg, {fetch = false} = {}) {
  const open = shippedRows(root, cfg).filter(r => !r.saved);
  if (fetch && hasGitRemote(root, 'origin')) {
    for (const h of new Set(open.map(r => r.home))) gitTry(root, ['fetch', '-q', 'origin', `+refs/heads/${h}:refs/remotes/origin/${h}`], 90000);
  }
  return open.map(r => ({...r, state: shippedState(root, r, {fetch})})).filter(r => r.state !== 'saved');
}

function shippedLines(rows, max = 8) {
  if (!rows.length) return [];
  const out = [`NOT SAVED (${rows.length}): shipped from a commit that is not on its home branch. Merge it there today:`];
  for (const r of rows.slice(0, max)) out.push(`- ${r.stamp.slice(5, 16)} ${clip(r.what, 90)}: ${r.commit.slice(0, 12)} ${r.state}`);
  if (rows.length > max) out.push(`  + ${rows.length - max} more: recollector shipped --list`);
  return out;
}

function cmdShipped(root, cfg, flags, pos) {
  rejectInventedTimeFlags(flags);
  if (flags.list) {
    const rows = shippedUnsaved(root, cfg, {fetch: true});
    for (const l of shippedLines(rows, Infinity)) console.log(l);
    if (!rows.length) console.log('Every shipped commit is on its home branch.');
    const file = shippedFile(root, cfg), open = new Set(rows.map(r => `${r.stamp}\t${r.commit}`)), stamp = nowInZone(cfg).stamp;
    if (existsSync(file)) {
      withRecordsLock(root, () => {
        writeFileAtomic(file, readFileSync(file, 'utf8').split('\n').map(l => {
          if (!l || l.startsWith('#')) return l;
          const f = l.split('\t');
          return f[4] || open.has(`${f[0]}\t${f[2]}`) ? l : [...f.slice(0, 4), stamp].join('\t');
        }).join('\n'));
      });
    }
    return;
  }
  const what = pos.join(' ').trim(), home = optionText(flags.home);
  let commit = optionText(flags.commit);
  if (!what || !commit || !home) fail('usage: recollector shipped "<what shipped>" --commit <sha> --home <branch>, or shipped --list');
  const full = gitTry(root, ['rev-parse', '--verify', '-q', `${commit}^{commit}`], 15000);
  if (full.ok) commit = full.stdout.trim();
  const file = shippedFile(root, cfg);
  if (!existsSync(file)) writeFileAtomic(file, '# stamp\twhat shipped\tcommit\thome branch\tsaved stamp (written when the commit is on its home)\n');
  const stamp = nowInZone(cfg).stamp, rows = shippedRows(root, cfg);
  const settled = new Set(shippedUnsaved(root, cfg, {fetch: true}).map(r => `${r.stamp}\t${r.commit}`));
  const head = readFileSync(file, 'utf8').split('\n').filter(l => l.startsWith('#'));
  const body = rows.map(r => [r.stamp, r.what, r.commit, r.home, r.saved || (settled.has(`${r.stamp}\t${r.commit}`) ? '' : stamp)].join('\t'));
  body.push([stamp, what.replace(/\s+/g, ' '), commit, home, ''].join('\t'));
  writeFileAtomic(file, [...head, ...body].join('\n') + '\n');
  const state = shippedState(root, {commit, home});
  console.log(state === 'saved' ? `recorded: ${what} (${commit.slice(0, 12)}) is on ${home}` : `recorded: ${what} (${commit.slice(0, 12)}) is NOT SAVED (${state}): every board shows it until it is`);
}


const RELEASE_TAG_RE = /^(?:v?\d+\.\d+(?:\.\d+)*(?:-[\w.]+)?|release[-_][\w.]+)$/i;
const matchesTagInText = (tag, text) => new RegExp(`(?:^|[^\\p{L}\\p{N}._-])${escRegex(tag)}(?=$|[^\\p{L}\\p{N}._-])`, 'iu').test(String(text || ''));

function isReleaseTag(tag, decisions) {
  if (RELEASE_TAG_RE.test(String(tag || ''))) return true;
  const low = String(tag || '').toLowerCase();
  return decisions.some(d => d.status === 'live' && d.id !== 'charter' && d.topics.some(t => t.toLowerCase() === low) && (d.topics.some(t => t.toLowerCase() === 'scope') || /\bscope\b/i.test(d.title)));
}

function releaseScopeDecisions(tag, decisions, wordsByCite = null, cfg = null) {
  const low = String(tag || '').toLowerCase();
  const matches = decisions.filter(d => d.status === 'live' && d.id !== 'charter' && (d.topics.some(t => t.toLowerCase() === low) || matchesTagInText(tag, d.title)));
  if (!matches.length) return [];
  const explicit = matches.filter(d => d.topics.some(t => t.toLowerCase() === 'scope') || /\bscope\b/i.test(d.title));
  return (explicit.length ? explicit : matches).sort((a, b) => Number(hasPersonCite(b, wordsByCite)) - Number(hasPersonCite(a, wordsByCite)) || Number(b.topics.some(t => t.toLowerCase() === low)) - Number(a.topics.some(t => t.toLowerCase() === low)) || compareDecisionsNewestFirst(a, b, wordsByCite, cfg));
}

function printReleaseScope(root, cfg, id, action, tags, updateCites) {
  const decisions = loadDecisions(root, cfg).items, relTags = tags.filter(t => isReleaseTag(t, decisions));
  if (!relTags.length) return;
  const {byCite} = loadWords(root, cfg), personUpdateWords = updateCites.map(c => byCite.get(c)).filter(w => w && w.source !== 'relay');
  for (const rel of relTags) {
    const scopes = releaseScopeDecisions(rel, decisions, byCite, cfg);
    console.log(`RELEASE SCOPE (${rel} — ${action} ${id}):`);
    if (scopes.length) {
      for (const d of scopes.slice(0, 3)) {
        console.log(`- ${d.title} [${d.id}${decisionDate(d) ? `, ${decisionDate(d)}` : ''}]`);
        const scopeWords = d.words.map(c => byCite.get(c)).filter(w => w && w.source !== 'relay');
        if (scopeWords.length) for (const w of scopeWords) console.log(`    > "${w.quote}" (${w.cite}, ${w.time || w.date})`);
        else { const q = /^> ?(.+)$/m.exec(d.body)?.[1]; console.log(q ? `    > ${q}` : '    (scope decision: no words cited)'); }
      }
    } else console.log(`- no scope decision recorded for ${rel}`);
    if (personUpdateWords.length) for (const w of personUpdateWords) console.log(`- words for ${action}: "${w.quote}" (${w.cite}, ${w.time || w.date})`);
    else console.log(`- words for ${action}: no words cited`);
  }
}


const WORD_FLAGS = new Set(['tags', 'context', 'source', 'lane', 'note', 'supersedes', 'from-transcript', 'help', 'root', ...TIME_FLAGS]);
const BRIEF_FLAGS = new Set(['all', 'limit', 'full', 'help', 'root']);
const BOOL_FLAGS = new Set([
  'all', 'full', 'strict', 'check', 'update', 'help', 'mail', 'config', 'evidence', 'show', 'stop',
  'pin', 'fetch', 'claude-code', 'starter', 'no-lesson', 'compact', 'mine', 'done', 'no-item',
  'quick', 'user', 'no-billing-guard', 'install', 'no-fetch', 'fix', 'no-push', 'force', 'no-rerun',
  'lost', 'list',
]);

function parseCli(argv) {
  const flags = Object.create(null), pos = [];
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--') { pos.push(...argv.slice(i + 1)); break; }
    const allowed = pos[0] === 'word' ? (pos.length > 1 ? TIME_FLAGS : WORD_FLAGS) : pos[0] === 'brief' ? BRIEF_FLAGS : null;
    const match = /^--([\w-]+)(?:=([\s\S]*))?$/.exec(arg);
    if (!match || (allowed && !allowed.has(match[1]))) { pos.push(arg); continue; }
    const [, key, value] = match;
    const isBool = (BOOL_FLAGS.has(key) || (pos[0] === 'watch' && key === 'once')) && !(pos[0] === 'watch' && key === 'mail');
    if (value !== undefined) flags[key] = value;
    else if (isBool || i + 1 >= argv.length || /^--(?:[\w-]+(?:=|$)|$)/.test(argv[i + 1])) flags[key] = true;
    else flags[key] = argv[++i];
  }
  return {flags, pos};
}


const AGENTS_SECTION_START = '<!-- recollector:start -->';
const AGENTS_SECTION_END = '<!-- recollector:end -->';
const BUILTIN_PLUGINS = new Set(['mail', 'budgets', 'deploy-notes', 'packets']);
const HANDOFF_TEMPLATE = `# Handoff

Keep this file short (about one page) and read it whole at every start and after every compaction. Update it directly when things change. \`recollector\` never parses, ranks, or renders it.

## Who is who

- Owner: <name and how they prefer updates>
- Lead agent: <role and active branch>
- Other agents: <names and responsibilities>

## Where things are

- Workspace branch: \`<branch>\`
- Records: \`records/\` (\`words/\`, \`work/\`, \`procedures/\`)
- Rendered docs: \`docs/open-work.md\`, \`docs/procedures.md\`
- Key files and tools: <paths>

## Three things that matter now

1. <highest-priority goal or blocker>
2. <second priority>
3. <third priority>

## How to start

1. Read this file whole at every start and after every compaction.
2. Run \`recollector now\` (or read \`docs/open-work.md\` if you have only file access).
3. Before planning or acting on any topic, run \`recollector brief <topic words>\`.
`;

function buildAgentsSection(mailOn) {
  const lines = [
    AGENTS_SECTION_START, '## Records', '',
    'Your memory for this project is plain Markdown in this repository: `HANDOFF.md` and `records/`. Read and write it with the `recollector` command or as ordinary files.',
    '- When you start, and after any reset of your context, run `recollector now` and read it whole.',
    '- Before a task, run `recollector brief <the task>` and follow what it prints. Before you ask the user anything, run `recollector brief <your question>`, and if they already answered, use that answer.',
    '- Nothing leaves you unchecked: write anything going to the user or another agent (a message, a mail, a prompt, a file) as a draft and run `recollector before <draft>`. It stops only when the draft breaks a rule (a leaked key, a forbidden command or phrase, a public-text rule, a question a live decision already answers, or a positively asserted procedure prohibition) and shows other related rules as non-blocking reminders. Change a violating draft, or rerun with `--ok "<why it obeys>"` for a real exception. Send exactly what passed. Where the harness has hooks, `recollector hook send` and `hook stop` run the same check.',
    "- The user's messages are recorded as they arrive where the hooks are installed. Otherwise record their exact words yourself (`word`). Say in one line what a word decides (`note`), and open anything to do (`item`, with who does it and when it is done). Treat ideas and findings from anywhere, other agents and reports included, the same way: work, a note, or a recorded decision not to, with the reason.",
    "- Each job has one procedure, one page long, with one owner, found by its `when` words. Read it whole before the job. Every rule the user gives for a job is a step of it ending with the cites of their words: `decide \"<the rule>\" --words <cites> --into <procedure>` writes the decision (the record of why) and the step together. A step their words back stays until their newer words replace it (`--into <procedure>:<step>`). Make or change a procedure with `procedure`, and `procedures --lost` names any rule that fell out.",
    "- A note, title or summary an agent writes is never the user's words. Quote them verbatim and never attribute to them a figure or rule they did not say.",
    "- Keep to the user's order: read the goal and the parked items every turn. Work they put after something else is an item with `--status parked` saying what it waits for, and `before` names it beside any draft that touches it.",
    '- Before you stop, act on the loose ends `now` lists and update `HANDOFF.md` to how things stand.',
    "- Only the user's own recorded words count as their approval. Keep the records short and true, and close what is done.",
  ];
  if (mailOn) lines.push('- Talk to other agents on the mail branch (`mail/<name>/`) with `recollector mail list`, `send`, `read`, `watch` and `done`, or as ordinary files.');
  lines.push(AGENTS_SECTION_END);
  return lines.join('\n');
}

function cmdInit(root, cfg, flags) {
  const requestedPlugins = parseList(optionText(flags.with));
  const withMailWorkflow = Boolean(flags.mail) || requestedPlugins.includes('mail');
  const withClaude = Boolean(flags['claude-code']) || requestedPlugins.includes('claude-code');
  const recDir = join(root, cfg.recordsDir);
  for (const sub of ['words', 'work', 'procedures']) mkdirSync(join(recDir, sub), {recursive: true});

  const attrPath = join(root, '.gitattributes');
  const attrs = existsSync(attrPath) ? readFileSync(attrPath, 'utf8') : '';
  const unionPaths = [
    `${cfg.recordsDir}/words/*.md`,
    `${cfg.recordsDir}/lanes/*.tsv`,
    `${cfg.recordsDir}/shelf.tsv`,
    `${cfg.recordsDir}/shipped.tsv`,
    ...cfg.views.map(v => v.path),
  ];
  const wanted = [...unionPaths.map(p => `${p} merge=union`), `${cfg.recordsDir}/work/*.md merge=${MERGE_DRIVER}`].filter(l => !attrs.includes(l));
  if (wanted.length) writeFileAtomic(attrPath, attrs + (attrs && !attrs.endsWith('\n') ? '\n' : '') + wanted.join('\n') + '\n');
  ensureMergeDriver(root);

  const cfgData = cfg.configPath ? {...cfg.raw} : {timezone: cfg.timezone};
  let writeCfg = Boolean(flags.config && !cfg.configPath);
  if (withMailWorkflow && cfgData.mail?.enabled !== true) { cfgData.mail = {...(typeof cfgData.mail === 'object' ? cfgData.mail : {}), enabled: true}; writeCfg = true; }
  if (requestedPlugins.length) {
    cfgData.plugins = [...new Set([...(Array.isArray(cfgData.plugins) ? cfgData.plugins : []), ...requestedPlugins])];
    writeCfg = true;
  }
  if (writeCfg) writeFileAtomic(join(root, 'records', 'config.json'), JSON.stringify(cfgData, null, 2) + '\n');

  const handoffPath = join(root, 'HANDOFF.md');
  const handoffStatus = existsSync(handoffPath) ? 'kept existing' : (writeFileAtomic(handoffPath, HANDOFF_TEMPLATE), 'created template');
  const workflowStatus = withMailWorkflow ? ensureMailGuardWorkflow(root, cfgData.mail?.branch || 'mail') : null;
  const mailOn = cfgData.mail !== false && cfgData.mail?.enabled !== false;

  const agentsPath = join(root, 'AGENTS.md'), section = buildAgentsSection(mailOn);
  let agentsStatus;
  if (!existsSync(agentsPath)) { writeFileAtomic(agentsPath, section + '\n'); agentsStatus = 'created'; }
  else {
    const prev = readFileSync(agentsPath, 'utf8'), eol = prev.includes('\r\n') ? '\r\n' : '\n', nextSection = section.replace(/\n/g, eol);
    if (prev.includes(AGENTS_SECTION_START) && prev.includes(AGENTS_SECTION_END)) {
      const next = prev.replace(new RegExp(`${AGENTS_SECTION_START}[\\s\\S]*?${AGENTS_SECTION_END}`), nextSection);
      if (next !== prev) { writeFileAtomic(agentsPath, next); agentsStatus = 'updated Records section'; } else agentsStatus = 'unchanged (already configured)';
    } else if (/^## Records\b/m.test(prev) && prev.includes('recollector brief')) agentsStatus = 'unchanged (already configured)';
    else {
      const sep = prev.endsWith(eol + eol) ? '' : (prev.endsWith(eol) ? eol : eol + eol);
      writeFileAtomic(agentsPath, prev + sep + nextSection + eol);
      agentsStatus = 'appended Records section';
    }
  }

  console.log(`initialized recollector in ${root}`);
  console.log(`  HANDOFF.md: ${handoffStatus}`);
  if (workflowStatus) console.log(`  .github/workflows/recollector-mail-guard.yml: ${workflowStatus}`);
  console.log(`  AGENTS.md: ${agentsStatus}`);
  if (requestedPlugins.length) {
    const builtIn = requestedPlugins.filter(p => BUILTIN_PLUGINS.has(p));
    console.log(`  plugins enabled: ${requestedPlugins.join(', ')}${builtIn.length ? ` (built into core: ${builtIn.join(', ')})` : ''}`);
  }
  if (flags.starter) {
    const starterDir = join(dirname(fileURLToPath(import.meta.url)), 'starter');
    for (const name of readdirSync(starterDir).filter(n => n.endsWith('.md')).sort()) {
      const target = join(recDir, 'procedures', name);
      let status = 'created';
      try { copyFileSync(join(starterDir, name), target, constants.COPYFILE_EXCL); }
      catch (err) { if (err.code !== 'EEXIST') throw err; status = 'kept existing'; }
      console.log(`  ${posix(relative(root, target))}: ${status}`);
    }
  }
  const claudePath = join(root, 'CLAUDE.md');
  if (!existsSync(claudePath)) { writeFileAtomic(claudePath, '@AGENTS.md\n'); console.log('  CLAUDE.md: created (imports AGENTS.md)'); }
  else console.log('  CLAUDE.md: kept existing');
  if (withClaude) console.log(`  .claude/settings.json: ${writeClaudeHooks(root)}`);
  else console.log('  Claude Code hooks: not written (optional: recollector init --claude-code, see claude-code.md)');
  if (flags['no-billing-guard']) console.log('  billing-guard: off (--no-billing-guard)');
  else console.log(`  billing-guard: on by default (.claude/settings.json: ${writeBillingGuardHook(root)}; refuses Fable and xhigh/max sessions; --no-billing-guard to skip)`);
}


function primaryHolder(holder, cfg = null) {
  const first = String(holder || '').trim().split(/[;,(]/)[0].trim();
  if (!first) return 'unassigned';
  for (const person of cfg?.holders?.people || []) {
    const low = person.toLowerCase();
    if (first.toLowerCase() === low || first.toLowerCase().startsWith(low + ' ')) return person;
  }
  const beforeConj = first.split(/\s+(?:then|and)\b/i)[0].trim() || first;
  const codeMatch = /^([A-Z]{2,6}\d+[A-Za-z0-9-]*)\s+/.exec(beforeConj);
  return codeMatch ? codeMatch[1] : clip(beforeConj, 24) || 'unassigned';
}

function holderCadenceMs(holderName, cfg) {
  const hCfg = effectiveHolders(cfg);
  for (const p of hCfg.patterns) if (matchGlob(p.match, holderName) || matchGlob(p.match, slugify(holderName, 48))) return p.cadenceMs;
  if (hCfg.people.some(person => person.toLowerCase() === holderName.toLowerCase())) return hCfg.peopleCadenceMs;
  return hCfg.agentCadenceMs;
}

function compileBranchMatchers(patterns, knownSlugs = []) {
  const esc = s => s.replace(/[.+^$${}()|[\]\\]/g, '\\$&'), slugAlt = knownSlugs.length ? knownSlugs.map(esc).join('|') : '', matchers = [];
  for (const pat of patterns) {
    if (!pat.includes('{id}')) continue;
    const rawParts = pat.split('{id}'), literalPrefix = rawParts[0].split(/[*?]/)[0].toLowerCase();
    const parts = rawParts.map(p => esc(p).replace(/\*/g, '.*').replace(/\?/g, '.'));
    const knownRe = slugAlt ? new RegExp('^' + parts[0] + '(' + slugAlt + ')' + parts.slice(1).join('') + '$', 'i') : null;
    const tokenRe = rawParts[1]?.startsWith('/') || !rawParts[1] ? '([^/]+)' : '([A-Za-z0-9_]+)';
    matchers.push({literalPrefix, knownRe, fallbackRe: new RegExp('^' + parts[0] + tokenRe + parts.slice(1).join('') + '$', 'i')});
  }
  return matchers;
}

function extractBranchHolderId(branch, patternsOrMatchers, knownSlugs = []) {
  const clean = String(branch || '').replace(/^refs\/(?:remotes\/[^/]+\/|heads\/)/, '').replace(/^origin\//, '');
  if (!clean) return '';
  const low = clean.toLowerCase(), matchers = patternsOrMatchers.length && typeof patternsOrMatchers[0] === 'object' ? patternsOrMatchers : compileBranchMatchers(patternsOrMatchers, knownSlugs);
  for (const {literalPrefix, knownRe, fallbackRe} of matchers) {
    if (literalPrefix && !low.startsWith(literalPrefix)) continue;
    const m = knownRe?.exec(clean) || fallbackRe.exec(clean);
    if (m) return m[1].toLowerCase();
  }
  return '';
}

function loadGitState(root) {
  const refs = new Map();
  let isRepo = false;
  if (existsSync(join(root, '.git'))) {
    try {
      const out = execFileSync('git', ['-C', root, 'for-each-ref', '--format=%(refname)\t%(objectname)\t%(committerdate:unix)', 'refs/heads', 'refs/remotes'], {encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 32 * 1024 * 1024});
      isRepo = true;
      for (const line of out.split('\n')) {
        if (!line.trim()) continue;
        const [refName, sha, unixStr] = line.split('\t');
        if (!refName || refName.endsWith('/HEAD')) continue;
        const sec = Number(unixStr);
        refs.set(refName, {sha: sha || '', epochMs: Number.isFinite(sec) && sec > 0 ? sec * 1000 : 0});
      }
    } catch {}
  }
  return {isRepo, refs, mailCache: null};
}

function listMailSignalPaths(root, cfg, gitState = null) {
  if (gitState?.mailCache) return gitState.mailCache;
  const folder = posix(cfg.mail?.folder || 'mail').replace(/^\/+|\/+$/g, ''), remote = cfg.mail?.remote || 'origin', branch = cfg.mail?.branch || 'mail', paths = new Set();
  const walkDisk = (absDir, relDir) => {
    if (!existsSync(absDir)) return;
    for (const d of readdirSync(absDir, {withFileTypes: true})) {
      if (d.isDirectory()) walkDisk(join(absDir, d.name), `${relDir}/${d.name}`);
      else if (d.isFile()) paths.add(`${relDir}/${d.name}`);
    }
  };
  walkDisk(join(root, folder), folder);
  const state = gitState || loadGitState(root);
  for (const candidate of [`refs/remotes/${remote}/${branch}`, `refs/heads/${branch}`, 'refs/remotes/origin/mail', 'refs/heads/mail'].filter(r => state.refs.has(r))) {
    try {
      const out = execFileSync('git', ['-c', 'core.quotepath=false', '-C', root, 'ls-tree', '-r', '--name-only', candidate, '--', `${folder}/`], {encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 16 * 1024 * 1024});
      for (const line of out.split('\n')) if (line.trim()) paths.add(line.trim());
      if (paths.size) break;
    } catch {}
  }
  const result = {folder, paths: [...paths]};
  if (gitState) gitState.mailCache = result;
  return result;
}

function parseMailSignal(filePath, folder, knownSlugs = []) {
  if (!filePath.startsWith(`${folder}/`)) return null;
  const base = filePath.split('/').pop() || '';
  if (!base || base === 'CLEANUPS.md' || base === 'ALERT.md') return null;
  const m = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})?Z-(.+?)(?:\.md)?$/i.exec(base);
  if (!m) return null;
  const epochMs = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4]), Number(m[5]), Number(m[6] || 0)), rest = m[7].toLowerCase();
  const sender = knownSlugs.find(slug => rest === slug || rest.startsWith(slug + '-')) || rest.split('-')[0];
  return sender ? {sender, epochMs, filePath} : null;
}

export function collectHolders(root, cfg, now, workItems, gitState = null) {
  const state = gitState || loadGitState(root), hCfg = effectiveHolders(cfg), bySlug = new Map();
  const ensure = display => {
    const clean = String(display || '').trim();
    if (!clean || clean === 'unassigned') return null;
    const key = slugify(clean, 48);
    let entry = bySlug.get(key);
    if (!entry) bySlug.set(key, entry = {key, name: clean, openItems: [], activeCount: 0, lastSeen: null, cadenceMs: holderCadenceMs(clean, cfg)});
    else if (entry.name === entry.name.toLowerCase() && clean !== clean.toLowerCase()) { entry.name = clean; entry.cadenceMs = holderCadenceMs(clean, cfg); }
    return entry;
  };
  const recordSignal = (entry, epochMs, stamp, source) => { if (entry && Number.isFinite(epochMs) && (!entry.lastSeen || epochMs > entry.lastSeen.epochMs)) entry.lastSeen = {epochMs, stamp, source}; };
  for (const w of workItems) {
    const entry = ensure(primaryHolder(w.holder, cfg));
    if (!entry) continue;
    const ts = latestItemTimestamp(w, now, cfg);
    if (ts) recordSignal(entry, ts.epochMs, ts.stamp, `item:${w.id}`);
    if (isLiveWork(w, cfg) && !['parked', 'idea'].includes(w.status)) {
      entry.openItems.push(w);
      if (!['queued', 'waiting on the owner'].includes(w.status)) entry.activeCount++;
    }
  }
  const knownSlugs = [...bySlug.keys()].sort((a, b) => b.length - a.length);
  const {folder, paths} = listMailSignalPaths(root, cfg, state);
  for (const p of paths) {
    const sig = parseMailSignal(p, folder, knownSlugs);
    if (!sig) continue;
    const entry = bySlug.get(sig.sender) || ensure(sig.sender);
    if (entry && (!entry.lastSeen || sig.epochMs > entry.lastSeen.epochMs)) recordSignal(entry, sig.epochMs, '', 'mail');
  }
  for (const entry of bySlug.values()) {
    if (entry.lastSeen && !entry.lastSeen.stamp) entry.lastSeen.stamp = nowInZone(cfg, new Date(entry.lastSeen.epochMs)).stamp;
  }
  if (hCfg.branches.length && state.refs.size) {
    const branchMatchers = compileBranchMatchers(hCfg.branches, knownSlugs);
    for (const [refName, {epochMs}] of state.refs) {
      if (!epochMs) continue;
      const shortBranch = refName.replace(/^refs\/(?:remotes\/[^/]+\/|heads\/)/, ''), id = extractBranchHolderId(shortBranch, branchMatchers, knownSlugs);
      if (!id) continue;
      recordSignal(bySlug.get(id) || ensure(id), epochMs, nowInZone(cfg, new Date(epochMs)).stamp, `branch:${shortBranch}`);
    }
  }
  for (const entry of bySlug.values()) { entry.ageMs = entry.lastSeen ? Math.max(0, now.epochMs - entry.lastSeen.epochMs) : Infinity; entry.silent = entry.activeCount > 0 && entry.ageMs >= entry.cadenceMs; }
  return bySlug;
}

function configuredMailboxes(cfg) {
  const boxes = new Set(), rawInbox = cfg.mail?.inbox ?? cfg.mail?.box;
  for (const b of [].concat(rawInbox || [])) if (b) boxes.add(String(b).trim());
  for (const inp of cfg.inputs || []) if (inp && typeof inp === 'object' && (inp.inbox || inp.mail)) boxes.add(String(inp.inbox || inp.mail).trim());
  return [...boxes].filter(Boolean);
}

const isEvidenceBranch = (branch, item, cfg) => Boolean(item?.evidence || item?.meta?.evidence === 'true') || (cfg.evidenceBranches || []).some(pat => matchGlob(pat, String(branch || '').replace(/^refs\/(?:remotes\/[^/]+\/|heads\/)/, '').replace(/^origin\//, '')));

export function looseEnds(root, cfg, now, items, words, preloaded = null) {
  const state = preloaded?.gitState || loadGitState(root), ends = [];
  if (cfg.holders) {
    const silentList = [...collectHolders(root, cfg, now, items, state).values()].filter(h => h.silent)
      .sort((a, b) => b.ageMs - a.ageMs || b.openItems.length - a.openItems.length || a.name.localeCompare(b.name));
    for (const h of silentList) ends.push({kind: 'silent', ageMs: h.ageMs, text: `${h.name} silent ${Number.isFinite(h.ageMs) ? formatAge(h.ageMs) : 'never seen'}, holds ${h.openItems.length}: reassign its items with recollector item update <id> --holder <to>`});
  }
  const hours = Number(cfg.looseAfterHours ?? 24), overdueEnds = [], untouchedEnds = [];
  for (const w of items) {
    if (!isLiveWork(w, cfg) || ['parked', 'idea'].includes(w.status)) continue;
    const hName = primaryHolder(w.holder, cfg), dueRaw = String(w.due || w.meta?.due || '').trim();
    if (dueRaw) {
      const dueTs = parseTimestamp(dueRaw, now.offsetMs, cfg.timezone);
      if (dueTs && now.epochMs > dueTs.epochMs) {
        const overdueMs = now.epochMs - dueTs.epochMs;
        overdueEnds.push({kind: 'overdue', ageMs: overdueMs, itemId: w.id, text: `overdue ${formatAge(overdueMs)}: ${w.id} [${hName}]: recollector item update ${w.id} --next "<step>" --due +2h`});
      }
      continue;
    }
    if (w.status === 'running' && cfg.holders && hName !== 'unassigned') {
      const at = latestItemTimestamp(w, now, cfg);
      if (at && now.epochMs >= at.epochMs + holderCadenceMs(hName, cfg)) {
        const overdueMs = now.epochMs - (at.epochMs + holderCadenceMs(hName, cfg));
        overdueEnds.push({kind: 'overdue', ageMs: overdueMs, itemId: w.id, text: `overdue ${formatAge(overdueMs)}: ${w.id} [${hName}]: recollector item update ${w.id} --next "<step>" --due +2h`});
      }
      continue;
    }
    if (!['running', 'blocked', 'open'].includes(w.status)) continue;
    const at = parseTimestamp(w.updated, now.offsetMs, cfg.timezone);
    if (!at?.hasTime) continue;
    const idle = Math.floor((now.epochMs - at.epochMs) / 3600000);
    if (idle >= hours) untouchedEnds.push({kind: 'untouched', ageMs: now.epochMs - at.epochMs, idle, itemId: w.id, text: `untouched ${idle}h: ${w.id} [${hName || 'no holder'}]: recollector item update ${w.id} --next "<step>" --due +2h`});
  }
  overdueEnds.sort((a, b) => b.ageMs - a.ageMs || a.itemId.localeCompare(b.itemId));
  untouchedEnds.sort((a, b) => b.idle - a.idle || a.itemId.localeCompare(b.itemId));
  ends.push(...overdueEnds, ...untouchedEnds);

  const mains = Array.isArray(cfg.mainBranches) ? cfg.mainBranches : [];
  if (mains.length) {
    const tip = name => { const clean = name.replace(/^refs\/(?:remotes\/origin\/|heads\/)/, '').replace(/^origin\//, ''); return state.refs.get(`refs/remotes/origin/${clean}`)?.sha || state.refs.get(`refs/heads/${clean}`)?.sha || null; };
    const foundMainShas = mains.map(tip).filter(Boolean), mainTips = [...new Set(foundMainShas)];
    if (foundMainShas.length < mains.length) ends.push({kind: 'unmerged', text: `not checked: main branch missing here: git fetch origin ${mains.join(' ')}`});
    const candidates = [], seen = new Set(), missing = [];
    for (const w of items) {
      if (CLOSED_STATUSES.has(w.status) || w.status === 'parked' || w.status === 'idea') continue;
      for (const branch of parseList(w.meta?.branches)) {
        if (isEvidenceBranch(branch, w, cfg) || seen.has(branch)) continue;
        seen.add(branch);
        if (!mainTips.length) continue;
        const sha = tip(branch);
        if (!sha) missing.push(branch); else candidates.push({branch, sha, w});
      }
    }
    if (candidates.length && mainTips.length) {
      const mergedShas = new Set(mainTips);
      try {
        const mergedOut = execFileSync('git', ['-C', root, 'for-each-ref', '--format=%(objectname)', ...mainTips.map(m => `--merged=${m}`), 'refs/heads', 'refs/remotes'], {encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 16 * 1024 * 1024});
        for (const line of mergedOut.split('\n')) if (line.trim()) mergedShas.add(line.trim());
      } catch {}
      for (const {branch, sha, w} of candidates) if (!mergedShas.has(sha)) ends.push({kind: 'unmerged', text: `unmerged: ${branch} (${w.id}, ${w.status}): git merge ${branch}`});
    }
    if (missing.length) ends.push({kind: 'unmerged', text: `not checked: ${missing.length} named branch${missing.length === 1 ? '' : 'es'} not fetched here (e.g. ${missing[0]}): git fetch origin ${missing[0]}`});
  }

  const procedureItems = preloaded?.procedureItems || loadProcedures(root, cfg).items;
  const decisions = preloaded?.decisions || loadDecisions(root, cfg).items;
  const workById = new Map(items.map(w => [w.id, w]));
  const lastDay = words.length ? words[0].date : '', wordDays = [...new Set(words.flatMap(w => [w.date, w.date.replaceAll('-', '')]))];
  const allRecordTexts = [], cited = new Set();
  if (lastDay || configuredMailboxes(cfg).length || (cfg.inputs && cfg.inputs.length)) {
    const collect = (record, kind) => {
      const fullText = record.rawText || `${Object.values(record.meta || {}).join('\n')}\n${record.body || ''}`;
      allRecordTexts.push({record, kind, fullText});
      if (wordDays.some(day => fullText.includes(day))) for (const c of extractCitedWordIds(fullText)) cited.add(c);
    };
    for (const w of items) collect(w, 'work');
    for (const p of procedureItems) collect(p, 'procedure');
    for (const d of decisions) collect(d, 'decision');
  }
  ends.push(...words.map((w, idx) => ({w, idx})).filter(({w}) => !w.note && !cited.has(w.cite) && w.source !== 'prompt' && w.source !== 'relay').map(({w, idx}) => {
    const ts = parseTimestamp(w.time || w.date, now.offsetMs, cfg.timezone);
    return {kind: 'uncited', epochMs: ts ? ts.epochMs : now.epochMs, seq: -idx, cite: w.cite, text: `uncited word ${w.time || w.date}: "${clip(w.quote, 76)}": recollector note ${w.cite} "<what it decides>"`};
  }).sort((a, b) => a.epochMs - b.epochMs || a.seq - b.seq || a.cite.localeCompare(b.cite)));

  const arrivalEnds = [], mailboxes = configuredMailboxes(cfg);
  const sinceDate = /^\d{4}-\d{2}-\d{2}$/.test(String(cfg.mail?.since || '')) ? Date.parse(cfg.mail.since + 'T00:00:00Z') : null;
  const withinHours = Number(cfg.mail?.withinHours ?? 24), recentMs = Number.isFinite(withinHours) && withinHours > 0 ? now.epochMs - withinHours * 3600000 : null;
  const mailSinceMs = sinceDate === null ? recentMs : recentMs === null ? sinceDate : Math.max(sinceDate, recentMs);
  if (mailboxes.length && cfg.mail?.looseEnds !== false) {
    const {folder, paths} = listMailSignalPaths(root, cfg, state), sortedPaths = paths.slice().sort();
    const hasCandidate = mailboxes.some(box => sortedPaths.some(p => p.startsWith(`${folder}/${box}/`) && !p.startsWith(`${folder}/${box}/done/`)));
    const citedMailTokens = new Set(), fallbackMailRecords = [];
    if (hasCandidate) {
      const folderSlash = `${folder}/`, pathRe = new RegExp(escRegex(folder) + "/[^\\s)\\x22'\\x60>,;:]+", 'g');
      for (const {fullText} of allRecordTexts) {
        if (fullText.includes('Z-') || fullText.includes('z-')) for (const m of fullText.matchAll(/\b20\d{6}T\d{4}(?:\d{2})?Z-[A-Za-z0-9._-]+/gi)) citedMailTokens.add(m[0].replace(/\.md$/i, ''));
        if (fullText.includes(folderSlash)) { fallbackMailRecords.push(fullText); for (const m of fullText.matchAll(pathRe)) citedMailTokens.add(m[0]); }
      }
    }
    for (const box of mailboxes) for (const p of sortedPaths) {
      if (!p.startsWith(`${folder}/${box}/`) || p.startsWith(`${folder}/${box}/done/`)) continue;
      const base = p.split('/').pop() || '';
      if (!base || base === 'ALERT.md' || base === 'CLEANUPS.md') continue;
      const stem = base.replace(/\.md$/i, '');
      if (citedMailTokens.has(p) || citedMailTokens.has(stem)) continue;
      if (!/^20\d{6}T\d{4}/i.test(stem) && (fallbackMailRecords.some(t => t.includes(p)) || (stem.length >= 12 && allRecordTexts.some(r => r.fullText.includes(stem))))) continue;
      const sig = parseMailSignal(p, folder);
      if (mailSinceMs !== null && sig && sig.epochMs < mailSinceMs) continue;
      arrivalEnds.push({kind: 'unassessed', epochMs: sig ? sig.epochMs : now.epochMs, mailPath: p, text: `unassessed mail: ${p}: ${cfg.mail?.enabled ? `recollector mail done ${p}` : `recollector item open "<title>" --note "from ${p}"`}`});
    }
  }
  arrivalEnds.push(...checkPacketInputs(root, cfg, now, allRecordTexts, workById, state));
  arrivalEnds.sort((a, b) => a.epochMs - b.epochMs || a.text.localeCompare(b.text));
  ends.push(...arrivalEnds);

  const parked = items.filter(w => w.status === 'parked' && !/\d{4}-\d{2}-\d{2}#w-|\bw-\d{8}-\d+/.test(w.rawText || `${w.body || ''}\n${Object.values(w.meta || {}).join('\n')}`));
  if (parked.length) ends.push({kind: 'parked', text: `parked without the user's word: ${parked.length} item${parked.length === 1 ? '' : 's'} (e.g. ${parked.slice(0, 3).map(w => w.id).join(', ')}): recollector item update ${parked[0].id} --words <cite>`});
  const rank = {conflict: 0, uncited: 1, silent: 2, unassessed: 3, overdue: 4, untouched: 5, unmerged: 6, parked: 7};
  return ends.sort((a, b) => (rank[a.kind] ?? 9) - (rank[b.kind] ?? 9));
}

function ownWordsLines(root, cfg, now, hours = 48) {
  const dir = join(root, cfg.recordsDir, 'words'), since = now.epochMs - hours * 3600000, out = [];
  const noise = cfg.wordsNoise ? new RegExp(cfg.wordsNoise, 'i') : null;
  if (!existsSync(dir)) return out;
  for (const f of readdirSync(dir).filter(n => /^\d{4}-\d{2}-\d{2}\.md$/.test(n)).sort().slice(-3)) {
    for (const block of readFileSync(join(dir, f), 'utf8').split(/\n## /).slice(1)) {
      if (!/^source: prompt$/m.test(block)) continue;
      const t = block.match(/^time: (\d{4}-\d{2}-\d{2}) (\d{2}:\d{2})/m); if (!t) continue;
      const ms = parseTimestamp(`${t[1]} ${t[2]}`, 0, cfg.timezone)?.epochMs ?? 0;
      const text = block.split('\n').filter(l => l.startsWith('> ')).map(l => l.slice(2)).join(' ').trim();
      if (ms >= since && text && !isRelayPrompt(text) && !(noise && noise.test(text))) out.push(`${t[1].slice(5)} ${t[2]} | ${text}`);
    }
  }
  return out.length ? [`THE PERSON'S OWN WORDS, LAST ${hours} HOURS (${out.length}, verbatim, newest first). They outrank every record below: read each one before acting.`, ...out.toReversed(), '---'] : [];
}

function loadRecentWords(root, cfg, days) {
  const dir = join(root, cfg.recordsDir, 'words');
  if (!existsSync(dir)) return {recentDates: [], recentWords: []};
  const entries = readdirSync(dir, {withFileTypes: true});
  if (entries.some(e => e.isDirectory() || (e.isFile() && e.name.endsWith('.md') && !/^\d{4}-\d{2}-\d{2}\.md$/.test(e.name)))) {
    const {byDay} = loadWords(root, cfg), recentDates = [...byDay.keys()].sort().reverse().slice(0, days);
    return {recentDates, recentWords: recentDates.flatMap(d => byDay.get(d).entries.filter(w => w.source !== 'relay').toReversed())};
  }
  const dates = entries.filter(e => e.isFile() && /^\d{4}-\d{2}-\d{2}\.md$/.test(e.name)).map(e => e.name.slice(0, 10)).sort().reverse().slice(0, days);
  const recentDates = [], recentWords = [];
  for (const d of dates) {
    const own = loadWords(root, cfg, d).byDay.get(d)?.entries.filter(w => w.source !== 'relay') || [];
    if (own.length) { recentDates.push(d); recentWords.push(...own.toReversed()); }
  }
  return {recentDates, recentWords};
}

function readLastNowMs(root, callerKey) {
  try { const val = JSON.parse(readFileSync(gitStateFile(root, 'recollector-now.json'), 'utf8'))?.[callerKey]; return Number.isFinite(val) ? val : null; } catch { return null; }
}
function writeLastNowMs(root, callerKey, epochMs) {
  try {
    const file = gitStateFile(root, 'recollector-now.json');
    let data = {};
    try { data = JSON.parse(readFileSync(file, 'utf8')) || {}; } catch {}
    data[callerKey] = epochMs;
    writeFileAtomic(file, JSON.stringify(data));
  } catch {}
}

function splitUncited(ends, now) {
  const cut = now.epochMs - HEALTH_LIMITS.uncitedHours * 3600e3, fresh = [], old = [];
  for (const e of ends) if (e.kind === 'uncited') (e.epochMs < cut ? old : fresh).push(e);
  return {fresh, old};
}
const oldUncitedLine = n => `- ${n} uncited word${n === 1 ? '' : 's'} over a day old: recollector now --full lists them`;

async function cmdNow(root, cfg, flags) {
  const now = nowInZone(cfg), full = Boolean(flags.full), days = flags.days === undefined ? 2 : Number(flags.days);
  if (!Number.isInteger(days) || days < 1) fail('--days must be a positive integer');
  const gitState = loadGitState(root);
  for (const line of await mailAlertLines(root, cfg, {
    fetch: flags.fetch === true,
    refs: gitState.refs,
    hasRemote: cfg.mail ? hasGitRemote(root, cfg.mail.remote || 'origin') : false,
  })) console.log(line);
  const workData = loadWork(root, cfg), procData = loadProcedures(root, cfg), decData = loadDecisions(root, cfg), wordsData = loadWords(root, cfg);
  const parseErrCount = workData.parseErrors.length + procData.parseErrors.length + decData.parseErrors.length + wordsData.parseErrors.length;
  const workItems = workData.items, procedureItems = procData.items, allDecisions = decData.items;
  const standing = standingWords(root, cfg, allDecisions, wordsData).filter(s => !s.isMission);
  const byStatus = Map.groupBy(workItems.filter(w => isLiveWork(w, cfg)), w => w.status);
  const waiting = byStatus.get('waiting on the owner') || [], blocked = byStatus.get('blocked') || [], running = byStatus.get('running') || [];
  const byHolder = [...Map.groupBy(running, w => primaryHolder(w.holder, cfg))].sort((a, b) => b[1].length - a[1].length || a[0].localeCompare(b[0]));
  const {recentDates, recentWords} = loadRecentWords(root, cfg, days);
  const printList = (title, items, cap, format) => {
    console.log(`${title} (${items.length}):`);
    if (!items.length) console.log('  (none)');
    for (const item of items.slice(0, full ? items.length : cap)) console.log(clip(format(item), 120));
    if (!full && items.length > cap) console.log(`  ... (+${items.length - cap} more, recollector now --full)`);
  };
  const task = w => `${w.title}${w.next ? ` -> ${w.next}` : ''}`;

  if (!full) {
    console.log(`recollector now — ${now.stamp}`);
    if (parseErrCount) console.log(`CORRUPT RECORDS (${parseErrCount}): run \`recollector check\` to see and fix them.`);
    for (const l of ownWordsLines(root, cfg, now)) console.log(l);
    const rec = freshReconcile(root, cfg, {background: Boolean(flags.hook)});
    for (const l of [...sameFailureLines(root), ...sizeLines(root, cfg), ...unmovedLines(root, cfg, {now, items: workItems, rec})]) console.log(l);
    try { const {plan, moved} = tidyShelf(root, cfg, {byCite: wordsData.byCite}); for (const l of shelfLines(plan, moved)) console.log(l); } catch {}
    printFundamentals(root, cfg, {rules: true});
    const mission = activeMission(allDecisions, wordsData.byCite, cfg);
    if (mission) console.log(clip(mission.title.replace(/^MISSION:?\s*/i, `MISSION (words ${citedWordsTime(mission, wordsData.byCite, cfg) || 'not cited'}): `), 400));
    for (const l of orderLines(unheldOrders(root, cfg, {wordsData, items: workItems, decisions: allDecisions, procedures: procedureItems, now}))) console.log(l);
    for (const l of owedLines(allDecisions)) console.log(l);
    for (const l of await teamLines(root, cfg, {fetch: flags.fetch === true, nowMs: now.epochMs, rosterLines: () => teamBlock(root, cfg)})) console.log(clip(l, 200));
    const products = procedureItems.filter(p => p.id.startsWith('product-'));
    if (products.length) {
      console.log(`PRODUCTS (${products.length}, read the page before any work on it):`);
      for (const p of products) {
        if (p.spec) { console.log(clip(`- ${p.id}: ${p.title.replace(/\s*\(read before.*\)$/, '')} — generated: recollector spec ${p.spec}`, 160)); continue; }
        const b = wordsBehind(p.body, wordsData), n = b.newer.length + b.more + b.retired.length;
        console.log(clip(`- ${p.id}: ${p.title.replace(/\s*\(read before.*\)$/, '')}${n ? ` — BEHIND THE PERSON'S WORDS: ${n} newer or retired quotes, recollector brief ${p.id.replace(/^product-/, '')}` : ''}`, 160));
      }
    }
    const parked = workItems.filter(w => isLiveWork(w, cfg) && w.status === 'parked'), topicLine = parkedTopicsLine(root, cfg, workItems);
    if (topicLine) console.log(topicLine);
    if (parked.length) {
      console.log(`WAITS (${parked.length}):`);
      for (const w of parked.slice(0, 12)) console.log(`- ${clip(w.title, 90)}`);
      if (parked.length > 12) console.log(`  + ${parked.length - 12} more: recollector now --full`);
    }
    const live = workItems.filter(w => isLiveWork(w, cfg) && !['parked', 'idea'].includes(w.status));
    const hoursSince = w => { const ts = latestItemTimestamp(w, now, cfg); return ts ? (now.epochMs - ts.epochMs) / 3600000 : Infinity; };
    const stamp = now.stamp.slice(0, 16), late = w => Boolean(w.due && w.due.slice(0, 16) < stamp);
    const promises = live.filter(w => w.tags.includes('promise'));
    if (promises.length) {
      console.log(`PROMISED (${promises.length}):`);
      for (const w of promises.slice(0, 8)) console.log(`- ${clip(w.title, 90)}${w.due ? ` due ${w.due.slice(5, 16)}` : ''}${late(w) ? ' OVERDUE' : ''}`);
      if (promises.length > 8) console.log(`  + ${promises.length - 8} more: recollector now --full`);
    }
    const unsaved = shippedUnsaved(root, cfg, {fetch: flags.fetch === true});
    for (const l of shippedLines(unsaved)) console.log(l);
    const over = healthRows(root, cfg, {...healthOpts(), pre: {wordsData, work: workItems, decisions: allDecisions, procs: procedureItems, unsaved}}).filter(r => r.over);
    if (over.length) console.log(clip(`HEALTH: ${over.length} over their limit (${over.map(r => r.measure.replace(/ \(.*$/, '')).join(', ')}): recollector health`, 300));
    const ends = looseEnds(root, cfg, now, workItems, recentWords, {procedureItems, gitState, decisions: allDecisions, wordsByCite: wordsData.byCite});
    if (ends.length) {
      console.log(`LOOSE ENDS (${ends.length}):`);
      const {fresh, old} = splitUncited(ends, now), shown = [...fresh.slice(-3), ...ends.filter(e => e.kind !== 'uncited').slice(0, 3)];
      for (const e of shown) console.log(`- ${clip(e.text, 120)}`);
      if (old.length) console.log(oldUncitedLine(old.length));
      if (ends.length > shown.length + old.length) console.log(`  + ${ends.length - shown.length - old.length} more: recollector now --full`);
    }
    if (reconcileCount(rec)) for (const l of reconcileLines(rec, {cap: 3})) console.log(l);
    const rank = w => (late(w) ? 0 : 1) + (hoursSince(w) > TRIAGE_STALE_HOURS[w.priority || 'P2'] ? 0 : 2);
    const order = [...live].sort((a, b) => String(a.priority || 'P3').localeCompare(String(b.priority || 'P3')) || rank(a) - rank(b) || hoursSince(b) - hoursSince(a));
    console.log(`OPEN (${live.length}):`);
    for (const w of order.slice(0, 20)) console.log(clip(`${w.priority || '--'}${hoursSince(w) > TRIAGE_STALE_HOURS[w.priority || 'P2'] ? ' STALE' : ''}${late(w) ? ' OVERDUE' : ''} ${w.title} [${w.holder || 'nobody'}]`, 110));
    if (live.length > 20) console.log(`  + ${live.length - 20} more: recollector now --full`);
    console.log('More: recollector now --full (decisions, hand-off, words, ideas), recollector brief <topic>.');
    return;
  }

  console.log(`recollector now — ${now.stamp}`);
  if (parseErrCount) console.log(`CORRUPT RECORDS (${parseErrCount}): run \`recollector check\` to see and fix them.`);
  printFundamentals(root, cfg, {rules: true});
  const mission = activeMission(allDecisions, wordsData.byCite, cfg);
  if (mission) {
    const wordTime = citedWordsTime(mission, wordsData.byCite, cfg), parts = [mission.id, wordTime || mission.updated || 'undated', ...(mission.words.length ? [mission.words.join(', ')] : [])];
    console.log(`MISSION (${wordTime ? `words ${wordTime}` : 'no words cited'}):`);
    console.log(`  ${mission.title} [${parts.join(', ')}]`);
  }
  const parkedItems = workItems.filter(w => isLiveWork(w, cfg) && w.status === 'parked').sort((a, b) => (latestItemTimestamp(b, now, cfg)?.epochMs ?? 0) - (latestItemTimestamp(a, now, cfg)?.epochMs ?? 0) || a.id.localeCompare(b.id));
  const topicLine = parkedTopicsLine(root, cfg, workItems);
  if (topicLine) console.log(topicLine);
  if (parkedItems.length) {
    console.log(`WAITS (${parkedItems.length} parked):`);
    for (const w of parkedItems) {
      const ts = latestItemTimestamp(w, now, cfg), date = ts ? ts.stamp.slice(0, 10) : (w.updated || '').slice(0, 10);
      console.log(`- ${date ? `${date} ` : ''}${w.title} [${w.id}]${w.next ? ` -> ${w.next}` : ''}`);
    }
  }
  {
    const releaseCounts = new Map();
    for (const w of workItems) {
      if (['declined', 'superseded'].includes(w.status)) continue;
      for (const t of w.tags) {
        if (!isReleaseTag(t, allDecisions)) continue;
        const key = t.toLowerCase(), rec = releaseCounts.get(key) || {label: t, total: 0, notDone: 0};
        rec.total++; if (w.status !== 'done') rec.notDone++; releaseCounts.set(key, rec);
      }
    }
    for (const {label, total, notDone} of [...releaseCounts.values()].sort((a, b) => b.label.localeCompare(a.label))) console.log(`${label}: ${total} in scope, ${notDone} not done`);
  }
  const tally = beforeTally(root);
  if (tally.passed + tally.stopped + tally.waved) console.log(`BEFORE (24h): ${tally.passed} passed, ${tally.stopped} stopped, ${tally.waved} waved through with --ok${tally.by.size ? `. Stops by procedure: ${[...tally.by].sort((a, b) => b[1] - a[1]).map(([id, n]) => `${id} ${n}`).join(', ')}` : ''}${tally.wavedBy.size ? `. Waved with --ok: ${[...tally.wavedBy].sort((a, b) => b[1] - a[1]).map(([id, n]) => `${id} ${n}`).join(', ')}` : ''}`);
  if (cfg.state && !flags.nostate) {
    const r = spawnSync('bash', ['-c', cfg.state], {cwd: root, encoding: 'utf8', timeout: 120000}), text = (r.stdout || '').trimEnd();
    console.log(text || `STATE: \`${cfg.state}\` printed nothing (${r.error?.message || 'exit ' + r.status}); read the sources yourself`);
  }
  {
    const live = workItems.filter(w => isLiveWork(w, cfg) && !['parked', 'idea'].includes(w.status));
    const hoursSince = w => { const ts = latestItemTimestamp(w, now, cfg); return ts ? (now.epochMs - ts.epochMs) / 3600000 : Infinity; };
    const stamp = now.stamp.slice(0, 16);
    const line = w => {
      const h = hoursSince(w), stale = h > TRIAGE_STALE_HOURS[w.priority || 'P2'];
      const age = h === Infinity ? 'never touched' : h < 1 ? `${Math.round(h * 60)}m` : `${Math.round(h)}h`, late = w.due && w.due.slice(0, 16) < stamp;
      return clip(`  ${w.priority || '--'} ${stale ? 'STALE ' : ''}${late ? 'OVERDUE ' : ''}${w.tags.includes('promise') ? 'PROMISED ' : ''}${age} | ${w.title} [${w.holder || 'nobody'}]${w.due ? ` due ${w.due.slice(5, 16)}` : ''}${w.next ? ` -> ${w.next}` : ''}`, 220);
    };
    const untriaged = live.filter(w => !w.priority), rank = w => (w.due && w.due.slice(0, 16) < stamp ? 0 : 1) + (hoursSince(w) > TRIAGE_STALE_HOURS[w.priority] ? 0 : 2);
    const p0 = live.filter(w => w.priority === 'P0').sort((a, b) => rank(a) - rank(b) || hoursSince(b) - hoursSince(a));
    const p1 = live.filter(w => w.priority === 'P1').sort((a, b) => rank(a) - rank(b) || hoursSince(b) - hoursSince(a));
    const p2 = live.filter(w => w.priority === 'P2'), p2stale = p2.filter(w => hoursSince(w) > TRIAGE_STALE_HOURS.P2);
    console.log(`QUEUE (P0 the person's goal and promises, stale after ${TRIAGE_STALE_HOURS.P0}h; P1 needed for them or the next release, after ${TRIAGE_STALE_HOURS.P1}h; P2 the rest, after ${TRIAGE_STALE_HOURS.P2}h. Touch, finish or re-triage every STALE line this turn):`);
    if (untriaged.length) {
      console.log(`  UNTRIAGED ${untriaged.length}: give each a priority, holder and due this turn (recollector item update <id> --priority P0|P1|P2):`);
      for (const w of untriaged) console.log(line(w));
    }
    for (const w of [...p0, ...p1]) console.log(line(w));
    console.log(`  P2: ${p2.length} items, ${p2stale.length} stale (each stays on the board until its holder moves or closes it)`);
  }
  const handoffPath = join(root, cfg.handoff);
  if (existsSync(handoffPath)) {
    const lines = readFileSync(handoffPath, 'utf8').trimEnd().split('\n');
    console.log(`HANDOFF (${cfg.handoff}, read whole):`);
    for (const l of lines.slice(0, 150)) console.log(`  ${l}`);
    if (lines.length > 150) console.log(`  ... (${lines.length - 150} more lines in ${cfg.handoff})`);
  }
  const nonCharter = allDecisions.filter(d => d.id !== 'charter'), liveDecisions = nonCharter.filter(d => d.status === 'live'), charter = allDecisions.find(d => d.status === 'live' && d.id === 'charter');
  if (charter) { console.log(`WHAT WE ARE BUILDING (${charter.file}, read whole):`); for (const l of charter.body.trim().split('\n').slice(0, 40)) console.log(`  ${l}`); }
  if (standing.length) printList('STANDING (the person settled these: state them as facts, never doubt or re-ask them)', standing, 25, s => `- ${s.date ? `${s.date} ` : ''}${s.title} (${s.cite})`);

  const caller = optionText(flags.holder) || optionText(flags.as) || String(process.env.RECOLLECTOR_HOLDER || cfg.raw.holder || '').trim();
  const callerKey = caller ? slugify(caller, 48) : 'default', callerLow = caller.toLowerCase(), lastNowMs = readLastNowMs(root, callerKey), sinceMs = lastNowMs ?? (now.epochMs - 24 * 3600000);
  const heldItems = workItems.filter(w => {
    if (!isLiveWork(w, cfg) || ['parked', 'idea'].includes(w.status)) return false;
    const rawH = String(w.holder || '').trim();
    if (!caller) return Boolean(rawH);
    const pH = primaryHolder(rawH, cfg);
    return rawH.toLowerCase() === callerLow || pH.toLowerCase() === callerLow || slugify(pH, 48) === callerKey;
  });
  const heldTags = new Set(heldItems.flatMap(w => w.tags.map(t => t.toLowerCase())).filter(Boolean));
  const isChangedSince = d => {
    if (isMissionDecision(d)) return false;
    const uMs = decisionUpdatedMs(d, cfg);
    if (uMs !== null) {
      const uMin = Math.floor(uMs / 60000), sMin = Math.floor(sinceMs / 60000);
      if (uMin !== sMin) return uMin > sMin;
      return lastNowMs !== null ? Number(d.mtimeNs / 1000000n) > lastNowMs : uMs >= sinceMs;
    }
    const cMs = decisionCitedMs(d, wordsData.byCite, cfg);
    return cMs !== null ? cMs >= sinceMs : lastNowMs !== null && Number(d.mtimeNs / 1000000n) > lastNowMs;
  };
  const otherLive = liveDecisions.filter(d => !isMissionDecision(d)), changedDecs = nonCharter.filter(isChangedSince), changedIds = new Set(changedDecs.map(d => d.id));
  const heldDecs = otherLive.filter(d => !changedIds.has(d.id) && [...d.topics, ...parseList(d.meta?.tags)].some(t => heldTags.has(t.toLowerCase()))), heldIds = new Set(heldDecs.map(d => d.id));
  const shownDecs = [...changedDecs, ...heldDecs].sort((a, b) => compareDecisionsNewestFirst(a, b, wordsData.byCite, cfg)), shownIds = new Set(shownDecs.map(d => d.id));
  const moreDecs = otherLive.filter(d => !shownIds.has(d.id)).length;
  if (liveDecisions.length || shownDecs.length) {
    const areas = [...Map.groupBy(liveDecisions, d => d.area || 'general')].map(([a, l]) => `${a} ${l.length}`).join(', ');
    console.log(`DECIDED (${liveDecisions.length} live${areas ? `: ${areas}` : ''}):`);
    for (const d of shownDecs) {
      const tags = [...(d.status !== 'live' ? [d.supersededBy ? `retired by ${d.supersededBy}` : d.status] : changedIds.has(d.id) ? ['new'] : []), ...(heldIds.has(d.id) ? ['held'] : []), ...[attribution(d, wordsData.byCite)].filter(Boolean)];
      console.log(`- ${decisionDate(d) ? `${decisionDate(d)} ` : ''}${d.title} [${d.id}${tags.length ? `, ${tags.join(', ')}` : ''}]`);
    }
    if (moreDecs > 0) console.log(`  + ${moreDecs} more: recollector brief <topic>`);
    else if (!shownDecs.length) console.log('  (none changed; recollector brief <topic>)');
  }
  printList('WAITING ON THE OWNER', waiting, waiting.length, w => `- ${w.id}: ${task(w)}`);
  printList('BLOCKED', blocked, blocked.length, w => `- ${w.id} [${primaryHolder(w.holder, cfg)}]: ${task(w)}`);
  const ends = looseEnds(root, cfg, now, workItems, recentWords, {procedureItems, gitState, decisions: allDecisions, wordsByCite: wordsData.byCite});
  if (ends.length) { console.log(`LOOSE ENDS (${ends.length}):`); for (const e of ends) console.log(`- ${e.text}`); }
  console.log(`RUNNING BY HOLDER (${running.length} across ${byHolder.length} holders):`);
  if (!byHolder.length) console.log('  (none)');
  for (const [holder, tasks] of byHolder) printList(holder, tasks, tasks.length, w => `- ${w.id}: ${task(w)}`);
  const ideas = byStatus.get('idea') || [];
  for (const st of ['waiting on the owner', 'blocked', 'running', 'idea', 'parked']) byStatus.delete(st);
  if (ideas.length) {
    let oldestAgeMs = 0;
    for (const w of ideas) { const ts = latestItemTimestamp(w, now, cfg); if (ts) oldestAgeMs = Math.max(oldestAgeMs, Math.max(0, now.epochMs - ts.epochMs)); }
    printList(`IDEAS (oldest ${formatAge(oldestAgeMs)})`, ideas, ideas.length, w => { const ts = latestItemTimestamp(w, now, cfg); return `- ${w.id} (${ts ? formatAge(Math.max(0, now.epochMs - ts.epochMs)) : 'undated'}): ${task(w)}`; });
  }
  for (const [st, tasks] of byStatus) printList(st, tasks, tasks.length, w => `- ${w.id}: ${task(w)}`);
  printList(`OWNER WORDS (${recentDates.join(', ') || 'none'})`, recentWords, recentWords.length, w => `- ${w.time || w.date}${w.tags.length ? ` [${w.tags.slice(0, 3).join(', ')}]` : ''}: "${w.quote}"`);
  writeLastNowMs(root, callerKey, now.epochMs);
}


export function knownNames(root, cfg, text) {
  const docs = [];
  for (const p of loadProcedures(root, cfg).items) docs.push({kind: 'procedure', id: p.id, label: p.title, raw: `${p.title}\n${p.when}\n${p.body}`, when: parseList(p.when)});
  for (const w of loadWork(root, cfg).items) docs.push({kind: 'work', id: w.id, label: w.title, raw: `${w.title}\n${w.holder}\n${w.where}\n${w.next}\n${w.body}`, updated: w.updated, status: w.status, holder: w.holder});
  const handoffPath = join(root, cfg.handoff), handoff = existsSync(handoffPath) ? readFileSync(handoffPath, 'utf8').split('\n') : [];
  const vocab = new Map(), add = (w, n = 1) => { w = w.toLowerCase(); if (w.length > 2 && !COMMON.has(w)) vocab.set(w, (vocab.get(w) || 0) + n); };
  for (const t of [...docs.map(d => d.raw), handoff.join('\n')]) for (const m of t.matchAll(/[\p{Ll}\p{N},;:)] +(\p{Lu}[\p{L}\p{N}-]{2,})/gu)) add(m[1]);
  for (const [w, n] of [...vocab]) if (n < 3) vocab.delete(w);
  for (const d of docs) { for (const w of d.when || []) for (const part of String(w).split(/\s+/)) add(part, 3); if (d.holder) add(String(d.holder).split(/[\s(,]/)[0], 3); }
  const words = [...new Set(String(text).toLowerCase().match(/[\p{L}][\p{L}\p{N}-]{2,}/gu) || [])].filter(w => vocab.has(w));
  const has = (t, w) => new RegExp(`(^|[^\\p{L}\\p{N}])${w}([^\\p{L}\\p{N}]|$)`, 'iu').test(t), names = [];
  for (const w of words) {
    const hits = docs.filter(d => has(d.raw, w)), lines = handoff.filter(l => has(l, w));
    if (!hits.length && !lines.length) continue;
    const proc = hits.filter(d => d.kind === 'procedure').sort((a, b) => Number(has(b.label + ' ' + (b.when || []).join(' '), w)) - Number(has(a.label + ' ' + (a.when || []).join(' '), w)))[0];
    const work = hits.filter(d => d.kind === 'work').sort((a, b) => String(b.updated || '').localeCompare(String(a.updated || '')))[0];
    names.push({name: w, weight: vocab.get(w), count: hits.length, procedure: proc, work, handoff: lines[0]?.trim()});
  }
  return names.sort((a, b) => b.weight - a.weight).slice(0, 5);
}

function matchingProcedures(root, cfg, text) {
  const said = ` ${String(text).toLowerCase().replace(/[^\p{L}\p{N}.-]+/gu, ' ')} `;
  const procedures = loadProcedures(root, cfg).items.map(p => ({p, terms: new Set(searchText(`${p.title}\n${p.when}\n${p.body}`).match(/[\p{L}\p{N}]{4,}/gu) || [])}));
  const rare = [...new Set(said.match(/[\p{L}\p{N}]{4,}/gu) || [])].filter(t => !COMMON.has(t)).map(term => ({term, holders: procedures.filter(e => e.terms.has(term))})).filter(({holders}) => holders.length);
  const found = [];
  for (const entry of procedures) {
    const {p} = entry, when = parseList(p.when).map(w => w.toLowerCase().trim()).filter(w => w.length > 2 && said.includes(` ${w} `));
    const shared = rare.filter(({holders}) => holders.includes(entry)), score = shared.reduce((s, {holders}) => s + 1 / holders.length, 0);
    if (when.length || score >= 1) found.push({p, hits: when.length ? when : shared.map(({term}) => term), exact: when.length, score});
  }
  return found.sort((a, b) => b.exact - a.exact || b.score - a.score);
}

function printKnown(root, cfg, text) {
  const names = knownNames(root, cfg, text), acts = matchingProcedures(root, cfg, text).slice(0, 2);
  if (!names.length && !acts.length) return;
  console.log('KNOWN (what the records already say about the names in these words; act from this, never from memory):');
  for (const n of names) {
    console.log(`- ${n.name}:`);
    if (n.procedure) console.log(`    procedure ${n.procedure.id}: ${clip(n.procedure.label, 120)}  (recollector brief ${n.name})`);
    if (n.handoff) console.log(`    hand-off: ${clip(n.handoff, 200)}`);
    if (n.work) console.log(`    newest work ${n.work.id} [${n.work.status}]: ${clip(n.work.label, 140)}`);
  }
  for (const {p, hits} of acts) {
    console.log(`- procedure ${p.id} (named by: ${hits.join(', ')}; whole: recollector brief ${p.id}):`);
    const lines = p.body.split('\n').filter(l => l.trim());
    for (const l of (lines.length <= 14 ? lines : lines.filter((l, i) => i < 3 || hits.some(h => l.toLowerCase().includes(h))).slice(0, 10))) console.log(`    ${clip(l.trim(), 240)}`);
  }
}


function cmdTidy(root, cfg) {
  const items = loadWork(root, cfg).items;
  let removed = 0;
  for (const w of items) {
    if (CLOSED_STATUSES.has(w.status)) { keepAssessed(root, cfg, [w.rawText]); unlinkSync(w.absPath); removed++; }
  }
  const named = new Set(loadWork(root, cfg).items.flatMap(w => [w.id, ...w.tags].map(x => String(x).toLowerCase()))), archived = [];
  for (const d of loadDecisions(root, cfg).items) {
    if (d.status === 'live' && !(d.once && !named.has(d.once.toLowerCase()))) continue;
    const target = join(root, cfg.recordsDir, 'archive', 'decisions', basename(d.absPath));
    mkdirSync(dirname(target), {recursive: true}); renameSync(d.absPath, target); archived.push(d.id);
  }
  console.log(`tidy: removed ${removed} closed, ${items.length - removed} live; archived ${archived.length} decisions (superseded or finished)`);
}

function cmdProcedures(root, cfg, flags) {
  if (!flags.lost) fail('usage: recollector procedures --lost');
  const lost = lostCites(root, cfg), words = loadWords(root, cfg);
  if (!lost.length) { console.log('No rule of theirs has left the procedures.'); return; }
  console.log(`RULES LOST FROM PROCEDURES (${lost.length}, newest first). Put each that still holds back as a step (recollector decide "<the rule>" --words <cite> --into <procedure>), or name the newer words that replaced it (recollector procedure update <procedure> --replaced <cite>):`);
  for (const {cite, id} of lost) { const w = words.byCite.get(cite); console.log(`- ${cite} (was in ${id})${w ? `: "${clip(w.quote, 220)}"` : ''}`); }
}

function cmdProcedure(root, cfg, flags, pos) {
  rejectInventedTimeFlags(flags);
  const now = nowInZone(cfg), [sub, target] = pos, editing = sub === 'update' || sub === 'edit', name = optionText(flags.name);
  const title = optionText(flags.title) || (editing ? '' : (['add', 'new'].includes(sub) ? pos.slice(1) : pos).join(' ').trim());
  const dir = join(root, cfg.recordsDir, 'procedures'), id = editing ? target || (name ? slugify(name) : '') : recordSlug(dir, name, title, flags.update);
  if (!id) fail('usage: recollector procedure update <id>');
  const entry = findRecord(root, cfg, 'procedures', id, loadProcedures);
  if (editing && !entry) fail(`procedure not found: ${id}`);
  if (entry && !editing && !flags.update) fail(`procedure already exists: ${id} (use recollector procedure update ${id})`);
  if (!entry && !title) fail('--title is required');
  let body = flags.body !== undefined ? optionBody(flags.body) : entry?.body.trim();
  if (!entry && flags.body === undefined && !process.stdin.isTTY) body = optionBody('-');
  if (!entry && !body) fail('--body is required. Use --body - to read it from stdin.');
  if (flags.note) body = body ? `${body}\n\n- ${flags.note}` : `- ${flags.note}`;
  const words = parseList(flags.words);
  citedWords(root, cfg, [...words, ...parseList(flags.replaced)]);
  noteClock(now, cfg, entry?.meta.updated, id);
  const meta = {...entry?.meta, id, title: title || entry?.meta.title, owner: flags.owner ?? entry?.meta.owner, when: flags.when ?? entry?.meta.when, on: flags.on ?? entry?.meta.on, tool: flags.tool ?? entry?.meta.tool, words: formatList([...parseList(entry?.meta.words), ...words]), replaced: formatList([...parseList(entry?.meta.replaced), ...parseList(flags.replaced)]), tags: formatList([...parseList(entry?.meta.tags), ...parseList(flags.tags)]), updated: now.stamp};
  writeFileAtomic(entry?.absPath || join(dir, `${id}.md`), serializeFrontMatter(meta, body, PROCEDURE_KEY_ORDER));
  console.log(`${entry ? 'updated' : 'recorded'} procedure ${id} (${now.stamp})`);
  for (const a of archiveCarriedInProcedure(root, cfg, id)) {
    console.log(`archived decision ${a.id} (carried whole by procedure ${a.proc} step ${a.step})`);
  }
}

function recordProblems(records) {
  const problems = records.parseErrors.map(({file, error}) => `${file}: ${error}`), ids = new Set();
  for (const r of records.items) {
    if (ids.has(r.id)) problems.push(`duplicate record id ${r.id}: ${r.file}`);
    ids.add(r.id);
    if (r.meta.order !== undefined && !Number.isFinite(r.order)) problems.push(`invalid order "${r.meta.order}": ${r.file}`);
  }
  return problems;
}

function cmdCheck(root, cfg, flags, hooks) {
  const started = Date.now(), now = nowInZone(cfg);
  const words = loadWords(root, cfg), work = loadWork(root, cfg), procedures = loadProcedures(root, cfg), decisions = loadDecisions(root, cfg);
  const warnings = words.parseErrors.map(({file, error}) => `${file}: ${error}`);
  for (const records of [work, procedures, decisions]) warnings.push(...recordProblems(records));
  const parkedErrors = [];
  loadParked(root, cfg, parkedErrors);
  for (const {file, error} of parkedErrors) warnings.push(`${file}: ${error}`);
  const watchRes = loadWatchesDetailed(root, cfg);
  if (watchRes.error) warnings.push(`${cfg.recordsDir}/watches.json: ${watchRes.error}`);
  const rosterRes = loadRosterDetailed(root, cfg);
  if (rosterRes.error) warnings.push(`${cfg.recordsDir}/workers.json: ${rosterRes.error}`);
  const runErrors = [];
  loadRuns(root, cfg, {parseErrors: runErrors});
  for (const {file, error} of runErrors) warnings.push(`${file}: ${error}`);

  const fundamentals = loadFundamentals(root, cfg);
  for (const p of procedures.items) {
    const nums = [...p.body.matchAll(/^(\d+)\. /gm)].map(m => Number(m[1])), dup = nums.filter((n, i) => nums.indexOf(n) !== i);
    if (dup.length && !/^Retired:/.test(p.title || '')) warnings.push(`procedure ${p.id}: step numbers repeat (${[...new Set(dup)].join(', ')}): renumber it`);
    if (!p.spec && !/^Retired:/.test(p.title || '') && (p.body.trim().split('\n').length > PAGE_LINES || p.body.trim().length > PAGE_CHARS)) warnings.push(`procedure ${p.id}: longer than a page (${PAGE_LINES} lines or ${PAGE_CHARS} characters): move the mechanical steps into its tool${p.tool ? '' : ' (it names none: give it a tool: line)'}`);
  }
  for (const r of shippedUnsaved(root, cfg, {fetch: true})) warnings.push(`NOT SAVED: ${r.what} shipped ${r.stamp.slice(0, 16)} from ${r.commit.slice(0, 12)}, ${r.state}`);
  if (fundamentals.length > FUNDAMENTALS_MAX) warnings.push(`fundamentals: ${fundamentals.length} lines, keep ${FUNDAMENTALS_MAX} or fewer`);
  for (const line of fundamentals) if (line.split(/\s+/).length > FUNDAMENTAL_WORDS) warnings.push(`fundamentals: over ${FUNDAMENTAL_WORDS} words: ${line.slice(0, 60)}`);
  const cutOff = now.epochMs + CLOCK_GRACE_MS;
  const checkTime = (stamp, subject) => {
    if (!stamp) return null;
    const time = parseTimestamp(stamp, now.offsetMs, cfg.timezone);
    if (!time) warnings.push(`invalid timestamp "${stamp}": ${subject}`);
    else if ((time.hasTime ? time.epochMs : time.epochMs - 86399000) > cutOff) warnings.push(`future timestamp "${stamp}": ${subject}`);
    return time;
  };
  const checkSequence = (times, file, allowApprox = false) => {
    let prev;
    for (const stamp of times) {
      const approx = allowApprox && /^(\d{4}-\d{2}-\d{2}) (?:~\d{2}:\d{2}|~?\d{2}:\dx)(?: [A-Za-z0-9/_+-]+)?$/.exec(stamp);
      const time = checkTime(approx ? approx[1] : stamp, file);
      if (!time?.hasTime) continue;
      if (prev && prev.epochMs - time.epochMs > CLOCK_GRACE_MS) warnings.push(`timestamps out of order at "${stamp}": ${file}`);
      prev = time;
    }
  };
  for (const day of words.byDay.values()) {
    checkTime(day.date, day.file);
    const ids = new Set(), quotes = new Map();
    for (const item of day.entries) {
      if (ids.has(item.id)) warnings.push(`duplicate words id: ${item.cite}`);
      ids.add(item.id);
      if (!item.quote) warnings.push(`empty quote: ${item.cite}`);
      const key = quoteKey(item.quote, item.context);
      if (quotes.has(key)) warnings.push(`duplicate quote: ${item.cite} also at ${quotes.get(key)}`); else quotes.set(key, item.cite);
      for (const old of item.supersedes) if (!words.byCite.has(old)) warnings.push(`broken supersedes "${old}": ${item.cite}`);
    }
    checkSequence(day.entries.map(item => item.time), day.file, true);
  }
  for (const r of [...work.items, ...procedures.items]) {
    if (!r.title) warnings.push(`missing title: ${r.file}`);
    if (r.id !== r.expectedId) warnings.push(`id "${r.id}" mismatches path "${r.expectedId}": ${r.file}`);
    checkTime(r.updated, r.file);
    if (r.due && !parseTimestamp(r.due, now.offsetMs, cfg.timezone)) warnings.push(`invalid due timestamp "${r.due}": ${r.file}`);
    if (r.words) for (const c of r.words) if (!words.byCite.has(c)) warnings.push(`broken words citation "${c}": ${r.file}`);
    const fCheck = inspectFindingsSection(r.body, work.byId);
    if (fCheck) for (const item of fCheck.items) if (item.invalidTick) warnings.push(`ticked finding needs built <where>, an item id, or declined: <reason>: ${r.file} ("${clip(item.text, 60)}")`);
  }
  for (const d of decisions.items) checkTime(d.updated, d.file);
  const silent = [];
  for (const item of work.items) {
    const log = item.body.split(/^## Log\b/m)[1] || '';
    checkSequence([...log.matchAll(/^- (\d{4}-\d{2}-\d{2}[^\n]*?): /gm)].map(m => m[1]), item.file);
    if (item.status !== 'running' || !isLiveWork(item, cfg)) continue;
    const time = parseTimestamp(item.updated, now.offsetMs, cfg.timezone);
    if (!item.updated || (time && now.epochMs - time.epochMs > 86400000)) silent.push(item.id);
  }
  if (silent.length) warnings.push(`${silent.length} running item(s) silent for over 24h (first 10: ${silent.slice(0, 10).join(', ')})`);
  const extra = hooks?.extraCheck?.(root, cfg, {words, work, procedures, decisions, flags, now});
  warnings.push(...(extra?.errors || []), ...(extra?.warnings || []));
  const attrs = existsSync(join(root, '.gitattributes')) ? readFileSync(join(root, '.gitattributes'), 'utf8') : '';
  const unmerged = [`${cfg.recordsDir}/words/*.md`, ...cfg.views.map(v => v.path)].filter(p => !attrs.includes(`${p} merge=union`));
  if (unmerged.length) warnings.push(`.gitattributes lacks merge=union for ${unmerged.join(', ')}, so merges conflict on them: recollector init adds the lines`);
  warnings.sort((a, b) => /: conflict markers at line/.test(b) - /: conflict markers at line/.test(a));
  console.log(`recollector check: ${words.allEntries.length} words, ${work.items.length} work items, ${procedures.items.length} procedures — ${warnings.length} warning(s) (${Date.now() - started} ms)`);
  for (const w of warnings) console.log(`  WARN: ${w}`);
}

const GENERATED_COMMENT = '<!-- Generated by recollector render — do not edit by hand; edit records via recollector (word, note, item, procedure) and re-run recollector render. -->';

function renderProceduresView(procedures, viewCfg) {
  const canonicalSections = viewCfg.sections || [], sorted = [...procedures].sort((a, b) => a.order - b.order || a.id.localeCompare(b.id));
  const lines = [GENERATED_COMMENT, `# ${viewCfg.title}`, '', `> Generated view of procedures (${sorted.length} procedures). Do not edit by hand: edit under \`records/procedures/\` (or via \`recollector procedure\`) and run \`recollector render\`.`, '', ...(viewCfg.intro ? [viewCfg.intro, ''] : [])];
  if (canonicalSections.length > 0 || sorted.some(p => p.section)) {
    const bySection = new Map();
    for (const p of sorted) { const sec = p.section || canonicalSections[0] || 'Procedures'; (bySection.get(sec) || bySection.set(sec, []).get(sec)).push(p); }
    for (const sec of [...canonicalSections.filter(s => bySection.has(s)), ...[...bySection.keys()].filter(s => !canonicalSections.includes(s)).sort()]) {
      lines.push(`## ${sec}`, '');
      for (const p of bySection.get(sec)) { lines.push(`### ${p.title || p.id}`, ''); if (p.when) lines.push(`> When: ${p.when}`, ''); if (p.body.trim()) lines.push(p.body.trim(), ''); }
    }
  } else for (const p of sorted) { lines.push(`## ${p.title || p.id}`, ''); if (p.when) lines.push(`> When: ${p.when}`, ''); if (p.body.trim()) lines.push(p.body.trim(), ''); }
  return lines.join('\n').replace(/\n+$/, '\n');
}

function renderWorkView(workItems, viewCfg, hooks) {
  const canonicalSections = viewCfg.sections || [], live = workItems.filter(w => w.view === viewCfg.id && !CLOSED_STATUSES.has(w.status)), bySection = new Map();
  for (const w of live) { const sec = w.section || canonicalSections[0] || w.area || 'Work'; (bySection.get(sec) || bySection.set(sec, []).get(sec)).push(w); }
  for (const list of bySection.values()) list.sort((a, b) => a.order - a.order || a.id.localeCompare(b.id));
  const lines = [GENERATED_COMMENT, `# ${viewCfg.title}`, '', `> Generated view of live work items (${live.length} live items). Do not edit by hand: edit with \`recollector item\` and run \`recollector render\`.`, '', ...(viewCfg.intro ? [viewCfg.intro, ''] : [])];
  for (const sec of [...canonicalSections.filter(s => bySection.has(s)), ...[...bySection.keys()].filter(s => !canonicalSections.includes(s)).sort()]) {
    lines.push(`## ${sec}`, '');
    const custom = hooks?.renderWorkSection?.(sec, bySection.get(sec), viewCfg);
    if (Array.isArray(custom)) lines.push(...custom);
    else for (const w of bySection.get(sec)) {
      const raw = extractOriginalText(w.body);
      if (raw && raw.startsWith('- ')) lines.push(raw);
      else if (raw) lines.push(`- ${raw}`);
      else { const tail = [w.where, w.next ? `Next: ${w.next}` : '', w.done_when ? `Done when: ${w.done_when}` : ''].filter(Boolean).join('. '); lines.push(`- **${w.title}** \`[${w.status} | ${w.holder || 'unassigned'}]\`${tail ? `: ${tail}` : ''}`); }
    }
    lines.push('');
  }
  return lines.join('\n').replace(/\n+$/, '\n');
}

export function renderAllViews(root, cfg, hooks) {
  const work = loadWork(root, cfg), procedures = loadProcedures(root, cfg);
  for (const {file, error} of [work, procedures].flatMap(r => r.parseErrors)) console.error(`skipped ${file}: ${error}`);
  const problems = [work, procedures].flatMap(r => recordProblems({...r, parseErrors: []}));
  if (problems.length) fail(`Cannot render until record problems are resolved. ${problems[0]}`);
  const out = {};
  for (const viewCfg of cfg.views) {
    if (viewCfg.type === 'work') out[viewCfg.path] = renderWorkView(work.items, viewCfg, hooks);
    else if (viewCfg.type === 'procedures') out[viewCfg.path] = renderProceduresView(procedures.items, viewCfg);
  }
  return out;
}

function cmdRender(root, cfg, flags, hooks) {
  const views = renderAllViews(root, cfg, hooks), checkOnly = Boolean(flags.check);
  let stale = 0;
  for (const [rel, content] of Object.entries(views)) {
    const abs = join(root, rel), prev = existsSync(abs) ? readFileSync(abs, 'utf8').replace(/\r\n/g, '\n') : '';
    if (checkOnly) {
      if (prev !== content) { console.error(`STALE: ${rel} differs from rendered records`); stale++; }
      else console.log(`ok: ${rel} (${Buffer.byteLength(content)} B)`);
    } else {
      if (prev !== content) writeFileAtomic(abs, content);
      console.log(`rendered ${rel} (${Buffer.byteLength(content)} B)`);
    }
  }
  if (checkOnly && stale > 0) process.exitCode = 1;
  return Object.keys(views);
}

function cmdLane(root, cfg, flags, pos) {
  const id = pos[0];
  if (!id) fail('usage: recollector lane <id> [--goal <cite>] [--drop-goal <cite>] [--name ...] [--holder ...] [--match <regex>]');
  const path = join(root, 'records', 'config.json'), raw = existsSync(path) ? JSON.parse(readFileSync(path, 'utf8').replace(/^\uFEFF/, '')) : {};
  const lane = ((raw.lanes ??= {})[id] ??= {name: id});
  if (flags.name !== undefined) { assertCites(root, cfg, optionText(flags.name)); lane.name = optionText(flags.name); }
  if (flags.holder !== undefined) lane.holder = optionText(flags.holder);
  if (flags.match !== undefined) lane.match = optionText(flags.match);
  if (flags.goal !== undefined) {
    const cite = optionText(flags.goal), w = citedWords(root, cfg, [cite]).get(cite);
    if (!w) fail(`no words entry ${cite}: a goal is the person's words, cited`);
    const norm = t => String(t || '').replace(/\s+/g, ' ').trim(), excerpt = flags.excerpt !== undefined ? norm(optionText(flags.excerpt)) : '';
    if (excerpt && !norm(w.quote).includes(excerpt)) fail(`--excerpt is not verbatim in ${cite}: copy it from their words`);
    lane.goal = laneGoals(lane).filter(g => !(g.cite === cite && (g.excerpt || '') === excerpt));
    lane.goal.push(excerpt ? {cite, excerpt} : {cite});
  }
  if (flags['drop-goal'] !== undefined) { const drop = new Set(parseList(flags['drop-goal'])); lane.goal = laneGoals(lane).filter(g => !drop.has(g.cite)); }
  writeFileAtomic(path, JSON.stringify(raw, null, 2) + '\n');
  if (flags.mine) writeFileAtomic(myLaneFile(root), `${id}\n`);
  console.log(`lane ${id}: ${lane.name}, ${lane.goal?.length || 0} goal cite(s)${flags.mine ? ", this machine's lane" : ''}`);
}


const beforeHooks = {
  ...defaultBeforeHooks,
  beforeTopLines: (root, cfg) => idleHookLines(root, cfg),
  formatReminders: ctx => formatFocusedReminders({...ctx, sharedStatusFn: sharedZipStatuses}),
};

const boardHooks = () => ({
  boardIdleLines: (root, cfg, ctx = {}) => idleTopLines(root, cfg, ctx),
  boardHeadLines: (root, cfg, ctx = {}) => teamBoardLines(root, cfg, ctx),
  boardTopLines: (root, cfg, ctx = {}) => {
    const cache = ctx.cache || null;
    const unsaved = cache?.unsaved ?? shippedUnsaved(root, cfg);
    if (cache) cache.unsaved = unsaved;
    return [
      ...shippedLines(unsaved, ctx.compact ? 4 : 8),
      ...packetBoardLines(root, cfg, ctx.lane || null, ctx),
      ...silentBoardLines(root, cfg, ctx),
      ...gapBoardLines(root, cfg, {lane: ctx.lane || null, compact: Boolean(ctx.compact)}),
    ];
  },
  boardActivity: (root, cfg, lane, hours = 12, limit = 10) => {
    const nowZ = nowInZone(cfg);
    return [...laneActivity(root, cfg, lane, hours, limit), ...runActivity(root, cfg, lane, hours, limit)]
      .sort((a, b) => stampMs(b[0], cfg, nowZ) - stampMs(a[0], cfg, nowZ))
      .slice(0, limit);
  },
});

const healthOpts = () => ({shippedUnsaved, repeatedUnnamed, repeatName, boardHooks: boardHooks(), laneBoardFit, laneLine});

const claudeHookOpts = () => ({
  idleLines: idleHookLines,
  ruleLines: recollectorRuleLines,
  printFundamentals,
  runNow: cmdNow,
  recordWord: cmdWord,
  boardHooks,
  beforeHooks,
  sessionStartLines,
  matchingOrders,
  fromArchive,
  statusLines,
  historyFor: historyForPre,
  forgetReads,
  orderLine,
  reconcileLine: (root, cfg) => reconcileBoardLine(root, freshReconcile(root, cfg, {background: true})),
  unmovedLines: (root, cfg, o = {}) => unmovedLines(root, cfg, {...o, rec: freshReconcile(root, cfg, {background: true})}),
  burnLine: (root, cfg) => burnBoardLine(root, cfg),
  topLines: (root, cfg) => [...sameFailureLines(root), ...sizeLines(root, cfg)],
  noteFailure,
  sameFailure: root => sameFailureLines(root),
  jobGap: noteJobGap,
  workerJob: noteWorkerJob,
  workerWord: noteWorkerWord,
  typedWithUpload,
});


function usage(command) {
  const word = 'word [--tags a,b] [--context TEXT] [--from-transcript FILE] <quote>';
  if (command === 'word') { console.log(`recollector ${word}\n\nKeep the exact words you need and use ... where you cut text. Use -- before a quote that starts with a flag.`); return; }
  console.log(`recollector — plain Markdown records in Git

  init [--config] [--mail] [--claude-code] [--starter] [--with PLUGINS] [--no-billing-guard]
  ${word}
  note <cite> <what it decides> [--supersedes CITE]
  decide <the decision in one line> --words CITES [--into PROCEDURE[:STEP]|charter] [--topics a,b] [--area AREA] [--supersedes ID] [--beside [ID]] [--pin] [--once WORK] [--spec PRODUCT [--test TEST]]
  decide --chose TEXT [--not "B|C"] [--open "D"] --words CITE [--question ITEM] [--done] [--into PROCEDURE[:STEP]]
  spec [<product>] [--full]
  history <product or the work you are about to start>   (owner's newest words, landed, shipped and open work on it)
  incoming [--sort]                (branches started that no home holds and no item or disposition names;
                                    --sort names each one whose content a home already holds as folded)
  orders                      (the person's orders no item, decision or note holds, oldest first)
  owed [<product>] [--full]   (product rules no test checks yet, oldest first)
  item open|idea <title> [--status TEXT] [--holder TEXT] [--words CITES] [--due WHEN] [--minutes N] [--tags a,b] [--evidence]
  item update|done|decline <id> [--next TEXT] [--ask QUESTION [--options "A|B|C"]] [--due WHEN] [--minutes N] [--note TEXT] [--outcome TEXT] [--proof commit:<sha>@<branch>|run:<log>|mail:<commit>] [--untag a,b]
  board [<lane>] [--holder WHO] [--compact] [--all]
  worker <id> job|word [note]  (a job given to or a word from a worker on records/workers.json; IDLE WORKERS on the board)
  board sync [<lane>] --fix [--apply <id>[,<id>]]
  run <name> [--lane LANE] [--branch BRANCH] [--commit SHA] [--file PATH] -- <command...>
  runs [<name>] [--date YYYY-MM-DD] [--all]
  watch [add <name> --branch B|--mail DIR|--run ID|--at HH:MM [--every 1d] --do DUTY [--lane L] [--holder H] | list [--lane L] [--holder H] [--all] | remove <name> | <name>...] [--interval DUR] [--timeout DUR] [--once]
  session-start [--lane L] [--holder H] [--all] [--no-fetch]
  brief [--all] [--limit N] [--full] <words...>
  before <draft file...|-|text> [--kind KIND] [--ok WHY] [--show]
  before --stamped <file|->
  deploy-notes <product> [path] [--procedure ID] [--full]
  return <zip|text> <name> [--base REF] [--item ID] [--worker NAME] [--branch BRANCH] [--no-push]
  land <check|push> [<tree>] [--branch BRANCH] [--remote REMOTE] [--force]
  packets <build|file|status|shared|settled> ...   (build --job <job-id>: its item opens under that job)
  budgets | health [--quick]
  settled [--check FILE|-]
  shipped "<what shipped>" --commit SHA --home BRANCH | shipped --list
  tidy | push | burn [--apply]
  job open <title> --holder <who> [--words CITES]   (a job: the work for one goal lives under it)
  jobs [<job-id>]                  (every job and what is open under it, or one job whole)
  park "<topic>" --match <regex> [--except <regex>] --words CITES | unpark <id> --words CITES | parked [<id>]
                                   (work kept on record but not done now: brief warns, views count it apart)
  item open|idea|update ... --job <job-id>   (new work opens under a job, or is a job: --tags job)
  procedure --title TEXT --body TEXT [--when TEXT] [--owner WHO] | procedure update <id> [--replaced CITES]
  procedures --lost               (the person's words procedures carried and none carries now)
  now [--days N] [--holder NAME] [--full]
  check | render [--check]
  hook start|compact|prompt|send|stop|pre|tool
  install-hooks [--settings PATH] [--user] [--all] [--no-billing-guard]
  billing-guard [check|install [--settings PATH] [--user]]
  mail <send|list|read|watch|done|clean|check|restore>

Use --root PATH to select the project directory. Use --body - to read Markdown from stdin.`);
}

export async function main(argv = process.argv.slice(2), opts = {}) {
  const {flags, pos} = parseCli(argv);
  const root = resolve(posix(flags.root || process.env.RECOLLECTOR_ROOT || opts.root || process.cwd()));
  const hooks = opts.hooks || null;
  const [command, ...rest] = pos;
  if (!command || command === 'help' || flags.help) { usage(command === 'help' ? rest[0] : command); return; }
  try {
    const config = () => loadConfig(root);
    const locked = fn => withRecordsLock(root, () => fn(config()));
    const bw = briefWorkHooks();
    const briefHooks = {
      ...bw,
      prepareBrief: (r, c, info) => { const ctx = bw.prepareBrief(r, c, info) || {}; ctx.newest = newestLines(r, c, info.query, {wordsData: info.wordsData}); return ctx; },
      beforeDecided: ctx => { for (const l of ctx?.newest || []) console.log(l); bw.beforeDecided(ctx); },
      extraBrief: (r, c, o) => [...loadConfiguredLogs(r, c, o), ...(hooks?.extraBrief?.(r, c, o) || [])],
    };
    const itemHooks = {onOpen: (r, c, text, cites) => printSaid(r, c, text, {cites}), onClose: keepAssessed, onReleaseChange: printReleaseScope};
    switch (command) {
      case 'init': return locked(cfg => cmdInit(root, cfg, flags));
      case 'brief': { const cfg = config(); for (const l of briefParkLines(root, cfg, rest.join(' '))) console.log(l); return cmdBrief(root, cfg, flags, rest, briefHooks); }
      case 'park': return locked(cfg => cmdPark(root, cfg, flags, rest));
      case 'unpark': return locked(cfg => cmdUnpark(root, cfg, flags, rest));
      case 'parked': return cmdParked(root, config(), rest);
      case 'settled': return cmdSettled(root, config(), flags, rest);
      case 'spec': return cmdSpec(root, config(), flags, rest);
      case 'history': return cmdHistory(root, config(), flags, rest);
      case 'incoming': return cmdIncoming(root, config(), flags);
      case 'orders': return cmdOrders(root, config(), flags);
      case 'owed': return cmdOwed(root, config(), flags, rest);
      case 'reconcile': return cmdReconcile(root, config(), flags);
      case 'burn': return cmdBurn(root, config(), flags);
      case 'today': return cmdToday(root, config());
      case 'integrator': return cmdIntegrator(root, config());
      case 'before': return cmdBefore(root, flags.stamped !== undefined ? null : config(), flags, rest, beforeHooks);
      case 'now': return await cmdNow(root, config(), flags);
      case 'tidy': return locked(cfg => cmdTidy(root, cfg));
      case 'word': return locked(cfg => cmdWord(root, cfg, flags, rest, {onRecorded: printKnown}));
      case 'note': return locked(cfg => cmdNote(root, cfg, flags, rest));
      case 'decide': return locked(cfg => cmdDecide(root, cfg, flags, rest));
      case 'item': return locked(cfg => {
        if (flags.job !== undefined && flags.job !== true) flags.tags = [...parseList(flags.tags), `job:${String(flags.job).trim()}`].join(', ');
        const opening = ['open', 'add', 'new'].includes(rest[0]) || (!rest[0] && flags.title) || (rest[0] === 'idea' && (Boolean(flags.title) || !findRecord(root, cfg, 'work', rest[1] || '', loadWork)));
        if (opening || (flags.job !== undefined && flags.job !== true)) requireJob(root, cfg, flags);
        const seen = flags.seen && flags.seen !== true ? optionText(flags.seen) : '';
        const kept = ['done', 'close'].includes(rest[0]) ? keepOpen(root, cfg, rest[1], {outcome: optionText(flags.outcome), proof: flags.proof, seen, done: rest[0] === 'done'}) : null;
        if (kept) { for (const l of kept) console.log(l); return; }
        if (seen && flags.outcome && flags.outcome !== true) flags.outcome = `${optionText(flags.outcome)}; seen: ${seen}`;
        return cmdItem(root, cfg, flags, rest, itemHooks);
      });
      case 'jobs': return rest[0] ? cmdJob(root, config(), rest[0]) : cmdJobs(root, config());
      case 'job': {
        if (rest[0] !== 'open') fail('usage: recollector job open "<title>" --holder <who> [--words <cites>]   (recollector jobs [<id>] lists them)');
        return locked(cfg => cmdItem(root, cfg, jobOpenFlags(flags, rest.slice(1)), ['open'], itemHooks));
      }
      case 'procedure': return locked(cfg => cmdProcedure(root, cfg, flags, rest));
      case 'procedures': return locked(cfg => cmdProcedures(root, cfg, flags));
      case 'check': return cmdCheck(root, config(), flags, hooks);
      case 'render': return flags.check ? cmdRender(root, config(), flags, hooks) : locked(cfg => cmdRender(root, cfg, flags, hooks));
      case 'push': {
        const cfg = config();
        const renderViews = () => {
          for (const [rel, content] of Object.entries(renderAllViews(root, cfg, hooks))) writeFileAtomic(join(root, rel), content);
        };
        withRecordsLock(root, renderViews);
        return cmdPush(root, cfg, flags, {renderViews});
      }
      case 'hook': return await cmdHook(root, config(), rest[0], flags, claudeHookOpts());
      case 'install-hooks': return cmdInstallHooks(root, config(), flags, rest, {installBillingGuard: writeBillingGuardHook});
      case 'billing-guard': return cmdBillingGuard(root, config(), flags, rest);
      case 'board': {
        const cfg = config();
        const isSyncFix = Boolean(flags.fix || flags.apply !== undefined || (rest[0] === 'sync' && !cfg.raw?.lanes?.sync));
        return isSyncFix ? cmdBoardSync(root, cfg, flags, rest, {onClose: keepAssessed}) : cmdBoard(root, cfg, flags, rest, boardHooks());
      }
      case 'run': return await cmdRun(root, config(), flags, rest);
      case 'runs': return cmdRuns(root, config(), flags, rest);
      case 'watch': return await cmdWatch(root, config(), flags, rest);
      case 'session-start': return cmdSessionStart(root, config(), flags);
      case 'health':
      case 'budgets': return cmdHealth(root, config(), flags, healthOpts());
      case 'deploy-notes': return cmdDeployNotes(root, config(), flags, rest);
      case 'return': return cmdReturn(root, config(), flags, rest);
      case 'land': return cmdLand(root, config(), flags, rest);
      case 'packets': return locked(cfg => {
        if (rest[0] === 'build' && flags['no-item'] !== true) requireJob(root, cfg, {tags: flags.job && flags.job !== true ? `job:${String(flags.job).trim()}` : ''});
        return cmdPackets(root, cfg, flags, rest);
      });
      case 'shipped': return flags.list ? cmdShipped(root, config(), flags, rest) : locked(cfg => cmdShipped(root, config(), flags, rest));
      case 'lane': return locked(cfg => cmdLane(root, config(), flags, rest));
      case 'worker': return locked(cfg => cmdWorker(root, config(), rest));
      case 'mail': return await cmdMail(root, config(), argv.slice(argv.indexOf('mail') + 1));
      default: fail(`unknown command "${command}" (run with --help)`);
    }
  } catch (err) {
    const message = err.stderr?.trim() || err.message;
    if (command === 'check') console.log(`  WARN: ${message}`);
    else { console.error(`recollector: ${message}`); process.exitCode = 1; }
  }
}

function isDirectEntry() {
  if (!process.argv[1]) return false;
  try { return realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url)); }
  catch { return false; }
}

if (isDirectEntry()) await main();
