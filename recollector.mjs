#!/usr/bin/env node
import {spawnSync} from 'node:child_process';
import {constants, copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, renameSync, unlinkSync} from 'node:fs';
import {basename, dirname, join, relative, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {CLOCK_GRACE_MS, CLOSED_STATUSES, COMMON, DECISION_KEY_ORDER, DEFAULT_STATUSES, FUNDAMENTAL_WORDS, FUNDAMENTALS_MAX, HARNESS_TEXT_RE, MERGE_DRIVER, PAGE_CHARS, PAGE_LINES, PROCEDURE_KEY_ORDER, TIME_FLAGS, WORK_KEY_ORDER, archiveCarriedInProcedure, behindLines, briefParkLines, captureTranscriptWords, checkProofs, citedWords, clip, cmdDecide, cmdItem, cmdNote, cmdPark, cmdParked, cmdPush, cmdSpec, cmdUnpark, cmdWord, compareDecisionsNewestFirst, containsCredential, decisionDate, detectDraftKind, draftQuestions, ensureMergeDriver, escRegex, extractCitedWordIds, extractLatestDateFromText, extractOriginalText, fail, findDecisions, findRecord, formatAge, formatList, gitTry, hasGitRemote, hasPersonCite, isCorrection, isHarnessText, isLiveWork, isRelayPrompt, isValidYmd, laneGoals, loadConfig, loadDecisions, loadFundamentals, loadParked, loadProcedures, loadWords, loadWork, lostCites, myLaneFile, normalizeStatus, noteClock, nowInZone, onMatchers, oneTool, optionBody, optionText, parseDue, parseDurationMs, parseFrontMatter, parseList, parseTimestamp, posix, printProcedure, printSaid, proceduresOn, proofsOnBranch, quoteKey, readRecords, recollectorRuleLines, recordSlug, recordWord, redactKeys, redactSecrets, rejectInventedTimeFlags, resolveBranchRef, saidAbout, searchText, serializeFrontMatter, slugify, specLines, stampMs, standingWords, systemTimezone, typedWithUpload, withRecordsLock, wordsBehind, writeFileAtomic, writeItem, laneConfig, cmdSettled, inspectFindingsSection, keepAssessed,
  needPlugin, mailConfig, typedIn, handedIn
} from './core.mjs';
import {cmdProject, cmdProjects, laterLines, moveToProject, nextLater, projectLines, startFlags, takeIn, underProject} from './projects.mjs';
import {assertCites, attributions, checkCites, quoteFound} from './cite.mjs';
import {cmdMail, ensureMailGuardWorkflow, mailAlertLines} from './plugins/mail.mjs';
import {
  checkWatches, cmdRun, cmdRuns, cmdSessionStart, cmdWatch, findRun, interruptedRuns, loadRuns,
  loadWatches, loadWatchesDetailed, parseRunOutput, runActivity, sessionStartLines,
} from './watch.mjs';
import {branchLines, cmdIncoming, cmdReconcile, freshReconcile, keepOpen} from './plugins/reconcile.mjs';
import {fromArchive, shelfLines, tidyShelf} from './burn.mjs';
import {cmdDeployNotes, cmdOrders, cmdOwed, deployNotes, gapBoardLines, matchingOrders, noteFailure, noteJobGap, decisionsBehind, orderBehind, orderLine, sameFailureLines} from './health.mjs';
import {buildPacket, checkDecidedPublicLines, cmdLand, cmdLandCheck, cmdLandPush, cmdPackets, cmdReturn, extractExactWordingRules, extractRecordedBase, extractReportSections, extractTextPatches, extractZip, fileReturn, findPacketItem, findVerifiedCheck, hashLandSteps, isAllowedLandDiffPath, isPublicFilePath, isSharedZipOnMachine, packetBoardLines, packetLaunchState, parseSharedSent, patchPaths, recordSharedSent, runReturnChecks, sentPacketStatuses, sharedZipStatuses} from './plugins/deliver.mjs';
import {beforeReport, cmdBefore, defaultBeforeHooks, formatFocusedReminders} from './before.mjs';
import {briefWorkHooks, cmdBrief, extractNextTargets, findNextDoneEvent, forgetReads, formatBriefWorkLines, formatDoNextLine, formatWaitingLines, historyForPre, isWaitingOnPerson, loadConfiguredLogs, newestItemNote, newestLines, prepareBriefWork, proceduresFor, statusLines, yourMoves, historyLines} from './brief.mjs';
import {cmdBoard, cmdBoardSync, collectStaleProposals, commandShape, laneActivity, laneBoardFit, repeatedUnnamed, scriptsRun, unmovedLines} from './board.mjs';
import {recordHanded, handed, handedAlready, nudge, unfinishedLines} from './unfinished.mjs';
import {loadPlugins, pluginCommand, pluginLines} from './plugin.mjs';
import {cmdJobList, cmdJobs, jobBoardTop, jobHook} from './jobs.mjs';
import {
  BILLING_GUARD_MATCHER, billingGuardResponse, checkBillingGuard, cmdBillingGuard,
  writeBillingGuardHook,
} from './plugins/billing-guard.mjs';
import {
  cmdHook, cmdInstallHooks, parseClaudeTranscript, readClaudeTranscript, saveTranscript,
  toolCallText, transcriptStatePath, writeClaudeHooks, askAllow,
} from './plugins/claude-code.mjs';

export {BILLING_GUARD_MATCHER, CLOSED_STATUSES, DECISION_KEY_ORDER, DEFAULT_STATUSES, HARNESS_TEXT_RE, PROCEDURE_KEY_ORDER, WORK_KEY_ORDER, attributions, beforeReport, behindLines, billingGuardResponse, buildPacket, captureTranscriptWords, checkBillingGuard, checkCites, checkDecidedPublicLines, checkProofs, checkWatches, clip, cmdBillingGuard, cmdHook, cmdInstallHooks, cmdLand, cmdLandCheck, cmdLandPush, cmdReturn, collectStaleProposals, commandShape, containsCredential, deployNotes, detectDraftKind, draftQuestions, extractCitedWordIds, extractExactWordingRules, extractLatestDateFromText, extractOriginalText, extractRecordedBase, extractReportSections, extractTextPatches, extractZip, fail, fileReturn, findDecisions, findNextDoneEvent, findPacketItem, findRun, findVerifiedCheck, formatAge, formatBriefWorkLines, formatDoNextLine, formatList, formatWaitingLines, hashLandSteps, inspectFindingsSection, interruptedRuns, isAllowedLandDiffPath, isCorrection, isHarnessText, isPublicFilePath, isRelayPrompt, isSharedZipOnMachine, isValidYmd, isWaitingOnPerson, laneBoardFit, loadConfig, loadDecisions, loadProcedures, loadRuns, loadWatches, loadWords, loadWork, mailConfig, newestItemNote, normalizeStatus, nowInZone, onMatchers, oneTool, packetBoardLines, packetLaunchState, parseClaudeTranscript, parseDue, parseDurationMs, parseFrontMatter, parseList, parseRunOutput, parseSharedSent, parseTimestamp, patchPaths, prepareBriefWork, printProcedure, proceduresFor, proceduresOn, proofsOnBranch, quoteFound, readClaudeTranscript, readRecords, recollectorRuleLines, recordSharedSent, recordWord, redactKeys, redactSecrets, repeatedUnnamed, runActivity, runReturnChecks, saidAbout, scriptsRun, sentPacketStatuses, serializeFrontMatter, saveTranscript, sessionStartLines, sharedZipStatuses, slugify, specLines, standingWords, systemTimezone, toolCallText, transcriptStatePath, wordsBehind, writeBillingGuardHook, writeClaudeHooks, writeItem, yourMoves, extractNextTargets};

function printFundamentals(root, cfg, {rules = false} = {}) {
  if (rules) for (const line of recollectorRuleLines(cfg)) console.log(line);
  const items = loadFundamentals(root, cfg);
  if (!items.length) return;
  console.log('FUNDAMENTALS (this project):');
  items.forEach((line, i) => console.log(`${i + 1}. ${line}`));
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
  if (fetch && githubSaysOn(root, r)) return 'saved';
  if (!gitTry(root, ['cat-file', '-e', `${r.commit}^{commit}`], 20000).ok) return `not in this clone, so not on ${r.home}`;
  const ref = resolveBranchRef(root, r.home, 'origin');
  if (!ref) return `unchecked: no ${r.home} here`;
  const on = () => gitTry(root, ['merge-base', '--is-ancestor', r.commit, ref], 20000).ok;
  if (on()) return 'saved';
  return `not on ${r.home}`;
}

function githubSaysOn(root, r) {
  const repo = /github\.com[:/]([\w.-]+\/[\w.-]+?)(?:\.git)?\/?$/.exec(gitTry(root, ['remote', 'get-url', 'origin'], 10000).stdout.trim())?.[1];
  if (!repo) return false;
  const res = spawnSync('gh', ['api', `repos/${repo}/compare/${r.home}...${r.commit}`, '--jq', '.status'], {encoding: 'utf8', timeout: 30000});
  return /^(?:behind|identical)$/.test(String(res.stdout || '').trim());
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
  if (rows.length > max) out.push(`  + ${rows.length - max} more: recollector ship --list`);
  return out;
}

function cmdShipped(root, cfg, flags, pos) {
  rejectInventedTimeFlags(flags);
  if (flags.list) {
    const rows = shippedUnsaved(root, cfg, {fetch: true});
    for (const l of shippedLines(rows, Infinity)) console.log(l);
    if (!rows.length) console.log('Every shipped commit is on its home branch.');
    for (const h of handed(root, cfg, {days: 30})) console.log(`- with the person since ${h.stamp}: ${h.what}`);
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
  const what = [...pos, typeof flags['to-person'] === 'string' ? flags['to-person'] : ''].join(' ').trim(), home = optionText(flags.home);
  if (flags['to-person'] !== undefined) {
    if (!what) fail('usage: recollector ship "<what they were handed>" --to-person');
    return console.log(`recorded: ${recordHanded(root, cfg, what)}. The board shows it as with the person, and no one asks whether they did it`);
  }
  let commit = optionText(flags.commit);
  if (!what || !commit || !home) fail('usage: recollector ship "<what shipped>" --commit <sha> --home <branch>, or shipped --list');
  const full = gitTry(root, ['rev-parse', '--verify', '-q', `${commit}^{commit}`], 15000);
  if (full.ok) commit = full.stdout.trim();
  const file = shippedFile(root, cfg);
  const key = r => `${r.stamp}\t${r.commit}`, asked = new Set(shippedRows(root, cfg).map(key));
  const open = new Set(shippedUnsaved(root, cfg, {fetch: true}).map(key));
  withRecordsLock(root, () => {
    if (!existsSync(file)) writeFileAtomic(file, '# stamp\twhat shipped\tcommit\thome branch\tsaved stamp (written when the commit is on its home)\n');
    const stamp = nowInZone(cfg).stamp;
    const head = readFileSync(file, 'utf8').split('\n').filter(l => l.startsWith('#'));
    const body = shippedRows(root, cfg).map(r => [r.stamp, r.what, r.commit, r.home, r.saved || (asked.has(key(r)) && !open.has(key(r)) ? stamp : '')].join('\t'));
    body.push([stamp, what.replace(/\s+/g, ' '), commit, home, ''].join('\t'));
    writeFileAtomic(file, [...head, ...body].join('\n') + '\n');
  });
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


const WORD_FLAGS = new Set(['tags', 'context', 'source', 'lane', 'note', 'supersedes', 'from', 'help', 'root', ...TIME_FLAGS]);
const BRIEF_FLAGS = new Set(['all', 'limit', 'full', 'help', 'root', 'spec', 'parked', 'owed', 'orders', 'lost', 'settled']);
const BOOL_FLAGS = new Set([
  'all', 'full', 'strict', 'check', 'update', 'help', 'mail', 'config', 'evidence', 'show', 'stop',
  'pin', 'fetch', 'claude-code', 'starter', 'no-lesson', 'mine', 'done', 'no-item',
  'quick', 'user', 'billing-guard', 'install', 'no-fetch', 'fix', 'no-push', 'force', 'no-rerun',
  'lost', 'list', 'tidy', 'parked', 'owed', 'orders', 'local', 'lanes', 'render', 'over', 'wait',
]);

function parseCli(argv) {
  const flags = Object.create(null), pos = [];
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--') { pos.push(...argv.slice(i + 1)); break; }
    const whole = pos.length === 2 && (/\s/.test(pos[1]) || argv.length - i <= 2);
    const allowed = pos[0] === 'save' && flags.note === undefined ? (pos.length > 1 && !whole ? TIME_FLAGS : WORD_FLAGS) : pos[0] === 'about' ? BRIEF_FLAGS : null;
    const match = /^--([\w-]+)(?:=([\s\S]*))?$/.exec(arg);
    if (!match || (allowed && !allowed.has(match[1]))) { pos.push(arg); continue; }
    const [, key, value] = match;
    const isBool = (BOOL_FLAGS.has(key) || (pos[0] === 'decide' && key === 'procedure') || (pos[0] === 'watch' && key === 'once')) && !(pos[0] === 'watch' && key === 'mail');
    if (value !== undefined) flags[key] = value;
    else if (isBool || i + 1 >= argv.length || /^--(?:[\w-]+(?:=|$)|$)/.test(argv[i + 1])) flags[key] = true;
    else flags[key] = argv[++i];
  }
  return {flags, pos};
}


const AGENTS_SECTION_START = '<!-- recollector:start -->';
const AGENTS_SECTION_END = '<!-- recollector:end -->';
const BUILTIN_PLUGINS = new Set(['budgets', 'deploy-notes']);
const HANDOFF_TEMPLATE = `# Handoff

Keep this file short (about one page) and read it whole at every start and after every compaction. The agent fills it in and keeps it true as work goes; nothing here waits for you. \`recollector\` never parses, ranks, or renders it.

## Who is who

Nothing noted yet.

## Where things are

- Records: \`records/\` (\`words/\`, \`work/\`, \`procedures/\`)
- Rendered docs: \`docs/open-work.md\`, \`docs/procedures.md\`
- Key files and tools: nothing noted yet

## Three things that matter now

Nothing noted yet.

## How to start

1. Read this file whole at every start and after every compaction.
2. Run \`npx recollector board\` (or read \`docs/open-work.md\` if you have only file access).
3. Before planning or acting on any topic, run \`npx recollector about the topic\`.
`;

function buildAgentsSection(mailOn) {
  const lines = [
    AGENTS_SECTION_START, '## Records', '',
    'Your memory for this project is plain Markdown in this repository: `HANDOFF.md` and `records/`. Read and write it with the `npx recollector` command or as ordinary files. Run each command on its own, written exactly `npx recollector ...`: a permission to run it without asking covers that form only.',
    '- When you start, and after any reset of your context, run `npx recollector board` and read it whole. Its first lines are what the user asked for and nobody finished: finish one before new work, or say on its item what stops it.',
    '- Before a task, run `npx recollector about <the task>` and follow what it prints. Before you ask the user anything, run `npx recollector about <your question>`, and if they already answered, use that answer. What the board shows as with the person is sent or done: never ask about it.',
    '- An order is an item the turn it is given: `item open "<what>" --words <cite> --next "<the next step>"`. Name the branch it is built on in the item, say what stops it when it stops, and close it with `item done <id> --proof commit:<sha>@<branch>`. Ideas and findings, from other agents and reports too, are an item, a note, or a recorded decision not to.',
    '- Work you give to another agent is a job: `job start "<what>" --to <who>` prints what to hand over. `jobs` shows where each stands, what needs you first. If you were given one, `job take <job>` is your first command, and `job say "<line>"` after each finished piece.',
    '- Push what you make within the half hour: work on one machine goes when the machine does. `npx recollector sync` shares the records.',
    '- Write down what the user is handed: `ship "<what>" --to-person`. What went out from a commit: `ship "<what>" --commit <sha> --home <branch>`.',
    '- Check what leaves you, a message, a mail, a prompt or a public text: `check <draft>`. It stops a leaked key, a broken rule and a question already answered. Fix the draft, or rerun with `--ok "<why it obeys>"` for a real exception.',
    '- Claude Code with the hooks installed saves the user\'s messages by itself: never run `save` on them there. In any other tool, save their exact words yourself with `save`. Say in one line what a word decides with `save --note`. A note, title or summary you write is never the user\'s words. Only the user\'s own recorded words count as their approval.',
    '- A job has one procedure, one page long, found by its `when` words and the commands in its `on:`. Every rule the user gives for a job is a step of it, with its cite: `decide "<the rule>" --words <cite> --into <procedure>`. Make or change one with `decide --procedure`. Their newest words win over every record.',
    '- Keep to the user\'s order. Work they put after something else is an item with `--status parked` saying what it waits for.',
    '- Before you stop, act on what `board` lists and update `HANDOFF.md` to how things stand. Keep the records short and true.',
  ];
  if (mailOn) lines.push('- Talk to other agents on the mail branch (`mail/<name>/`) with `npx recollector mail list`, `send`, `read`, `watch` and `done`, or as ordinary files.');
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
    `${cfg.recordsDir}/walls.tsv`,
    `${cfg.recordsDir}/flaky.tsv`,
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
  const mailOn = mailConfig({raw: cfgData}).enabled;

  const agentsPath = join(root, 'AGENTS.md'), section = buildAgentsSection(mailOn);
  let agentsStatus;
  if (!existsSync(agentsPath)) { writeFileAtomic(agentsPath, section + '\n'); agentsStatus = 'created'; }
  else {
    const prev = readFileSync(agentsPath, 'utf8'), eol = prev.includes('\r\n') ? '\r\n' : '\n', nextSection = section.replace(/\n/g, eol);
    if (prev.includes(AGENTS_SECTION_START) && prev.includes(AGENTS_SECTION_END)) {
      const next = prev.replace(new RegExp(`${AGENTS_SECTION_START}[\\s\\S]*?${AGENTS_SECTION_END}`), nextSection);
      if (next !== prev) { writeFileAtomic(agentsPath, next); agentsStatus = 'updated Records section'; } else agentsStatus = 'unchanged (already configured)';
    } else if (/^## Records\b/m.test(prev) && prev.includes('recollector about')) agentsStatus = 'unchanged (already configured)';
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
  if (flags['billing-guard']) console.log(`  billing-guard: .claude/settings.json: ${writeBillingGuardHook(root)} (refuses Fable and xhigh/max sessions)`);
}

function printNext(root, cfg, withClaude) {
  if (spawnSync('git', ['-C', root, 'rev-parse', '--git-dir'], {stdio: 'ignore'}).status !== 0) console.log('\nThis folder is not a Git repository. Run git init, or the records cannot be synced.');
  console.log(withClaude ? `\nNext: start Claude Code here. Your messages are saved in ${cfg.recordsDir}/words.` : `\nNext: npx recollector init --claude-code saves your messages by itself.`);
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
    if (n.procedure) console.log(`    procedure ${n.procedure.id}: ${clip(n.procedure.label, 120)}  (recollector about ${n.name})`);
    if (n.handoff) console.log(`    hand-off: ${clip(n.handoff, 200)}`);
    if (n.work) console.log(`    newest work ${n.work.id} [${n.work.status}]: ${clip(n.work.label, 140)}`);
  }
  for (const {p, hits} of acts) {
    console.log(`- procedure ${p.id} (named by: ${hits.join(', ')}; whole: recollector about ${p.id}):`);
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
  if (!flags.lost) fail('usage: recollector about --lost');
  const lost = lostCites(root, cfg), words = loadWords(root, cfg);
  if (!lost.length) { console.log('No rule of theirs has left the procedures.'); return; }
  console.log(`RULES LOST FROM PROCEDURES (${lost.length}, newest first). Put each that still holds back as a step (recollector decide "<the rule>" --words <cite> --into <procedure>), or name the newer words that replaced it (recollector decide --procedure update <procedure> --replaced <cite>):`);
  for (const {cite, id} of lost) { const w = words.byCite.get(cite); console.log(`- ${cite} (was in ${id})${w ? `: "${clip(w.quote, 220)}"` : ''}`); }
}

function cmdProcedure(root, cfg, flags, pos) {
  rejectInventedTimeFlags(flags);
  const now = nowInZone(cfg), [sub, target] = pos, editing = sub === 'update' || sub === 'edit', name = optionText(flags.name);
  const title = optionText(flags.title) || (editing ? '' : (['add', 'new'].includes(sub) ? pos.slice(1) : pos).join(' ').trim());
  const dir = join(root, cfg.recordsDir, 'procedures'), id = editing ? target || (name ? slugify(name) : '') : recordSlug(dir, name, title, flags.update);
  if (!id) fail('usage: recollector decide --procedure update <id>');
  const entry = findRecord(root, cfg, 'procedures', id, loadProcedures);
  if (editing && !entry) fail(`procedure not found: ${id}`);
  if (entry && !editing && !flags.update) fail(`procedure already exists: ${id} (use recollector decide --procedure update ${id})`);
  if (!entry && !title) fail('--title is required');
  let body = flags.body !== undefined ? optionBody(flags.body) : entry?.body.trim();
  if (!entry && flags.body === undefined && !typedIn()) body = handedIn().trim();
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
  warnings.push(...decisionsBehind(root, cfg));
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

const GENERATED_COMMENT = '<!-- Generated by recollector sync --local — do not edit by hand; edit records via recollector (word, note, item, procedure) and re-run recollector sync --local. -->';

function renderProceduresView(procedures, viewCfg) {
  const canonicalSections = viewCfg.sections || [], sorted = [...procedures].sort((a, b) => a.order - b.order || a.id.localeCompare(b.id));
  const lines = [GENERATED_COMMENT, `# ${viewCfg.title}`, '', `> Generated view of procedures (${sorted.length} procedures). Do not edit by hand: edit under \`records/procedures/\` (or via \`recollector decide --procedure\`) and run \`recollector sync --local\`.`, '', ...(viewCfg.intro ? [viewCfg.intro, ''] : [])];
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
  const lines = [GENERATED_COMMENT, `# ${viewCfg.title}`, '', `> Generated view of live work items (${live.length} live items). Do not edit by hand: edit with \`recollector item\` and run \`recollector sync --local\`.`, '', ...(viewCfg.intro ? [viewCfg.intro, ''] : [])];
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
  if (!id) fail('usage: recollector board <id> [--goal <cite>] [--drop-goal <cite>] [--name ...] [--holder ...] [--match <regex>]');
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
  handedAlready,
  formatReminders: ctx => formatFocusedReminders({...ctx, sharedStatusFn: sharedZipStatuses}),
};

const boardHooks = (first = null) => ({
  boardHeadLines: (root, cfg, ctx = {}) => (first ??= [...unfinishedLines(root, cfg, {wordsData: ctx.wordsData, work: ctx.work, lane: ctx.lane, max: ctx.full ? Infinity : 5}), ...branchLines(root), ...jobBoardTop(root, cfg, {max: ctx.full ? Infinity : 5}), ...pluginLines(root, cfg, 'board')]),
  boardTopLines: (root, cfg, ctx = {}) => {
    const cache = ctx.cache || null;
    const unsaved = cache?.unsaved ?? shippedUnsaved(root, cfg);
    if (cache) cache.unsaved = unsaved;
    return [
      ...shippedLines(unsaved, ctx.compact ? 4 : 8),
      ...packetBoardLines(root, cfg, ctx.lane || null, ctx),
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

const claudeHookOpts = () => ({
  nudge,
  recordHanded,
  handedAlready,
  pluginLines: (root, cfg, when, input) => [...(when === 'command' ? [] : jobHook(root, when)), ...pluginLines(root, cfg, when, input)],
  ruleLines: recollectorRuleLines,
  printFundamentals,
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
  unmovedLines: (root, cfg, o = {}) => unmovedLines(root, cfg, {...o, rec: freshReconcile(root, cfg, {background: true})}),
  topLines: root => sameFailureLines(root),
  noteFailure,
  sameFailure: root => sameFailureLines(root),
  jobGap: noteJobGap,
  typedWithUpload,
});


const RENAMED = {
  word: 'save', note: 'save --note', brief: 'about', history: 'about', spec: 'about --spec', settled: 'about --settled', parked: 'about --parked',
  owed: 'about --owed', orders: 'about --orders', procedures: 'about', procedure: 'decide --procedure',
  park: 'item park', unpark: 'item unpark', lane: 'board', now: 'board', today: 'board', shipped: 'ship', 'deploy-notes': 'ship --notes',
  before: 'check <draft>', push: 'sync', render: 'sync --local', tidy: 'sync --tidy', 'session-start': 'watch start',
};

const HELP = `
  save "<their words>" [--tags a,b] [--context TEXT]    keep the person's words
  save --from <transcript>                      put back every typed message of a transcript
  save --note <cite> "<what it decides>" [--supersedes CITE]

  about <topic> [--full] [--all]                words, decisions, procedures, open work and history on it
  about [--spec P | --parked | --owed | --orders | --lost | --settled FILE]

  decide "<the decision in one line>" --words CITES [--into PROCEDURE[:STEP]|charter] [--topics a,b] [--area AREA]
         [--supersedes ID] [--beside [ID]] [--pin] [--spec PRODUCT [--test TEST]]
  decide --chose TEXT [--not "B|C"] [--open "D"] --words CITE [--question ITEM]
  decide --procedure --title "<the job>" --body "1. ..." --when "<words that bring it up>" --on "<commands that bring it up>" [--owner WHO]
  decide --procedure update <id> [--body TEXT] [--when TEXT] [--on TEXT]

  item open "<what>" [--words CITES] [--holder WHO] [--next TEXT] [--due WHEN] [--project ID] [--tags a,b] [--status TEXT]
  item update <id> [--next TEXT] [--holder WHO] [--status TEXT] [--note TEXT] [--words CITES] [--ask QUESTION [--options "A|B"]]
  item done <id> --outcome TEXT --proof commit:<sha>@<branch>|run:<log>|mail:<commit>
  item decline <id> --because TEXT | item merge <id> --into <id>
  item idea "<what>" --words CITES [--project ID]             something for later: nobody begins it before the person says so
  item park "<topic>" --match RE --words CITES | item unpark <id> --words CITES

  project start "<what it is called>" [--name ID] [--names "other names"] [--words CITES] [--holder WHO] [--body TEXT]
  project <id> [--full]                         all of it on one page: open, for later, what they said, what went out
  projects                                      each in one line. item update <id> --project <id> moves an item

  job start "<what>" --to WHO [--body TEXT|-] [--words CITES] [--by WHEN] [--after JOBS] [--done-when TEXT] [--from REF] [--branch NAME]
            [--wake ADDRESS] [--account NAME] [--name ID] [--project ID] [--item ID] [--with STARTER]     prints what to hand over, to any agent anywhere
  job give <job> --to WHO [the same options]    the same job to somebody else, or with something new in it
  job take <job>                                the worker's first command: prints the job and marks it taken
  job tell <job>[,<job>]|all "<words>" [--by WHEN] | job answer <job> "<words>"
  job say "<line>" | --needs "<question>" | --waits "<run>" --until WHEN | --done "<result>" [--replaces COMMIT]
                                                [--commit SHA|none] [--job JOB]
  job say --yes COMMIT | --no COMMIT "<why>"    a second reader's word on somebody else's commit
  jobs [<job>|<commit>] [--wait]                where each stands, what needs you first. --wait ends when one needs you
  jobs pause <job>...|all [--until WHEN] | resume [<job>...] | close <job> ["<why>"]

  board [<lane>|all] [--holder WHO] [--full]    one screen, what nobody finished first
  board <lane> --mine [--holds WHO] [--match RE] [--goal CITE]

  ship "<what>" --commit SHA --home BRANCH      what went out, and from which commit
  ship "<what>" --to-person                     what the person was handed: nobody asks them about it again
  ship --list | ship --notes PRODUCT

  check                                         the records
  check <file>|-|"<text>" [--kind KIND] [--ok WHY]    a draft, before it goes out. KIND is owner or message (to the
                                                person), mail, brief or packet (to an agent), or public. Found by itself when left out

  sync [--message TEXT]                         write the views, commit, merge and push the records
  sync --local | --tidy                         only write the views | drop closed items, archive spent decisions

  watch add <name> --at HH:MM [--every 1d | --on YYYY-MM-DD] --do "<duty>"
  watch add <name> --branch B | --mail DIR | --run ID    wait for a push, a mail or a run
  watch <name>... | list | remove <name> | start         wait: it ends when one is due, which wakes the agent

  init [--mail] [--claude-code] [--starter] [--with PLUGINS] [--billing-guard]`;

function usage(command) {
  const lines = HELP.split('\n'), own = [];
  for (const l of lines) { if (/^  \S/.test(l)) own.push(l.startsWith(`  ${command} `) || l === `  ${command}`); else own.push(Boolean(l.trim()) && own.at(-1)); }
  if (command && own.some(Boolean)) console.log(`${lines.filter((_, i) => own[i]).join('\n')}${command === 'save' ? '\n\nKeep the exact words you need and use ... where you cut text. Use -- before a quote that starts with a flag.' : ''}`);
  else console.log(`recollector: plain Markdown records in Git\n${HELP}\n  plug-ins: hook, install-hooks, billing-guard, mail, packets, return, land, reconcile, incoming, run, runs\n\nUse --root PATH to select the project directory. Use --body - to read Markdown from stdin.`);
}

function shelve(root, cfg) {
  try { const {plan, moved} = tidyShelf(root, cfg, {byCite: loadWords(root, cfg).byCite}); for (const l of shelfLines(plan, moved)) console.log(l); } catch {}
}

function projectRoot(from, harness = '') {
  for (const start of [from, harness].filter(Boolean)) {
    for (let dir = resolve(start); ; dir = dirname(dir)) {
      if (['config.json', 'words', 'work', 'procedures'].some(x => existsSync(join(dir, 'records', x)))) return dir;
      if (dirname(dir) === dir) break;
    }
  }
  for (let dir = resolve(from); ; dir = dirname(dir)) { if (existsSync(join(dir, '.git'))) return dir; if (dirname(dir) === dir) return from; }
}

const OPTIONS = {
  'item open': 'title status holder words due project tags next ask options note outcome proof area name done-when done_when body where priority minutes view section lane order branch evidence quiet',
  'job start': 'to body words by after done-when from branch wake account name project item with as',
  'job give': 'to body words by after done-when from branch wake account with as', 'job take': 'wake as over', 'job tell': 'body by as', 'job answer': 'body as', 'job say': 'needs waits until done replaces yes no job as commit branch',
  'project start': 'title name names words holder body next tags lane order area quiet', project: 'full',
  jobs: 'wait every no-fetch until account as',
  board: 'lane holder full all mine holds match goal excerpt drop-goal name fix apply',
  ship: 'commit home to-person list notes full path procedure',
  check: 'kind ok show stamped render quiet',
  sync: 'local tidy message m',
  init: 'mail claude-code starter with billing-guard config',
};
function refuseUnknown(command, sub, flags) {
  const own = OPTIONS[`${command} ${sub}`] || OPTIONS[command];
  if (!own) return;
  const known = new Set([...own.split(' '), ...TIME_FLAGS, 'root', 'help']), odd = Object.keys(flags).filter(k => !known.has(k));
  if (odd.length) fail(`${command} has no option ${odd.map(k => `--${k}`).join(', ')}${odd.includes('job') ? ' (it is --project since 4.1)' : ''}. Nothing was done. It takes ${own.split(' ').map(k => `--${k}`).join(' ')}`);
}

export async function main(argv = process.argv.slice(2), opts = {}) {
  const {flags, pos} = parseCli(argv);
  const hooks = opts.hooks || null;
  const [command, ...rest] = pos;
  const named = flags.root || process.env.RECOLLECTOR_ROOT || opts.root;
  const root = resolve(posix(named || (command === 'init' ? process.cwd() : projectRoot(process.cwd(), command === 'hook' ? process.env.CLAUDE_PROJECT_DIR : ''))));
  if (!command || command === 'help' || flags.help) { usage(command === 'help' ? rest[0] : command); return; }
  try {
    const config = () => loadConfig(root);
    const locked = fn => withRecordsLock(root, () => fn(config()));
    if (command !== 'save' && command !== 'init') await loadPlugins(root, config());
    refuseUnknown(command, rest[0], flags);
    const bw = briefWorkHooks();
    const briefHooks = {
      ...bw,
      prepareBrief: (r, c, info) => { const ctx = bw.prepareBrief(r, c, info) || {}; ctx.newest = newestLines(r, c, info.query, {wordsData: info.wordsData}); return ctx; },
      beforeDecided: ctx => { for (const l of ctx?.newest || []) console.log(l); bw.beforeDecided(ctx); },
      extraBrief: (r, c, o) => [...loadConfiguredLogs(r, c, o), ...(hooks?.extraBrief?.(r, c, o) || [])],
    };
    const itemHooks = {onOpen: (r, c, text, cites) => printSaid(r, c, text, {cites}), onClose: keepAssessed, onReleaseChange: printReleaseScope};
    switch (command) {
      case 'save': {
        const cfg = config();
        if (flags.note !== undefined && flags.note !== true && /^\d{4}-\d\d-\d\d#/.test(flags.note)) return locked(c => cmdNote(root, c, flags, [String(flags.note), ...rest]));
        if (flags.from !== undefined) {
          const file = resolve(root, optionText(flags.from));
          return saveTranscript(root, cfg, file, optionText(flags.lane)) ?? cmdWord(root, cfg, {...flags, 'from-transcript': file}, rest);
        }
        return cmdWord(root, cfg, flags, rest, {onRecorded: printKnown});
      }
      case 'about': {
        const cfg = config(), text = rest.join(' ').trim();
        if (flags.spec !== undefined) return cmdSpec(root, cfg, flags, [flags.spec, ...rest].filter(x => typeof x === 'string'));
        if (flags.parked) return cmdParked(root, cfg, rest);
        if (flags.owed) return cmdOwed(root, cfg, flags, rest);
        if (flags.orders) return cmdOrders(root, cfg, flags);
        if (flags.lost) return locked(c => cmdProcedures(root, c, flags));
        if (flags.settled) return cmdSettled(root, cfg, {...flags, check: flags.settled === true ? undefined : flags.settled}, rest);
        if (!text) return cmdSpec(root, cfg, flags, []);
        for (const l of briefParkLines(root, cfg, text)) console.log(l);
        for (const l of historyLines(root, cfg, text, {full: Boolean(flags.full), only: {has: () => true}})) console.log(l);
        return cmdBrief(root, cfg, flags, rest, briefHooks);
      }
      case 'decide':
        if (flags.procedure) return locked(cfg => cmdProcedure(root, cfg, flags, rest));
        return locked(cfg => cmdDecide(root, cfg, flags, rest));
      case 'item': {
        const cfg = config(), [sub] = rest;
        if (sub === 'job' || sub === 'jobs') fail(`what holds items is a project since 4.1: recollector projects, project <id>, project start. Work given to somebody is "job start", and "jobs" lists it`);
        if (sub === 'list') fail('recollector board all lists every item, and recollector project <id> those of one project');
        if (sub === 'park') return locked(c => cmdPark(root, c, flags, rest.slice(1)));
        if (sub === 'unpark') return locked(c => cmdUnpark(root, c, flags, rest.slice(1)));
        const opening = ['open', 'add', 'new'].includes(sub) || (!sub && flags.title) || (sub === 'idea' && (Boolean(flags.title) || !findRecord(root, cfg, 'work', rest[1] || '', loadWork)));
        const put = opening ? underProject(root, cfg, flags, `${optionText(flags.title)} ${rest.slice(1).join(' ')}`) : '';
        if (sub === 'idea' && opening && flags.order === undefined) nextLater(root, cfg, flags);
        if (!opening && optionText(flags.project)) moveToProject(root, cfg, flags, rest[1]);
        const seen = flags.seen && flags.seen !== true ? optionText(flags.seen) : '';
        const kept = ['done', 'close'].includes(sub) ? keepOpen(root, cfg, rest[1], {outcome: optionText(flags.outcome), proof: flags.proof, seen, done: sub === 'done'}) : null;
        if (kept) { for (const l of kept) console.log(l); return; }
        if (seen && flags.outcome && flags.outcome !== true) flags.outcome = `${optionText(flags.outcome)}; seen: ${seen}`;
        const order = opening && !flags.words && !/#w-\d{8}-/.test(`${optionText(flags.title)} ${rest.join(' ')} ${optionText(flags.body)}`) ? orderBehind(root, cfg, optionText(flags.title) || rest.slice(1).join(' ')) : null;
        if (order) flags.words = order.cite;
        const id = cmdItem(root, cfg, flags, rest, itemHooks);
        const orders = opening && !order && !flags.words ? matchingOrders(root, cfg, optionText(flags.title) || rest.slice(1).join(' '), {limit: 2}) : [];
        if (orders.length) console.log(`IT HOLDS NONE OF THEIR WORDS. If one of these is the order behind it: recollector item update ${id} --words <cite>\n${orders.map(w => `- "${clip(w.quote.replace(/\s+/g, ' '), 120)}" [${w.cite}]`).join('\n')}`);
        if (order) console.log(`It holds what they asked ${order.time.slice(0, 16)}: "${clip(order.quote.replace(/\s+/g, ' '), 140)}" [${order.cite}]`);
        if (put) console.log(put.replace('<id>', id || '<id>'));
        if (opening && sub !== 'idea') for (const l of laterLines(root, cfg, optionText(flags.title) || rest.slice(1).join(' '))) console.log(l);
        if (id) console.log(`SAVED ${cfg.recordsDir}/work/${id}.md`);
        return;
      }
      case 'project':
        if (rest[0] === 'start') return locked(c => takeIn(root, c, cmdItem(root, c, startFlags(flags, rest.slice(1)), ['open'], itemHooks)));
        return rest[0] ? cmdProject(root, config(), flags, rest) : cmdProjects(root, config());
      case 'projects': return cmdProjects(root, config());
      case 'job': return cmdJobs(root, config(), flags, rest);
      case 'jobs': return cmdJobList(root, config(), flags, rest);
      case 'board': {
        const cfg = config();
        if (['mine', 'goal', 'drop-goal', 'holds', 'match', 'name'].some(k => flags[k] !== undefined)) return locked(c => cmdLane(root, c, {...flags, holder: flags.holds}, rest));
        if (flags.fix || flags.apply !== undefined || (rest[0] === 'sync' && !cfg.raw?.lanes?.sync)) return cmdBoardSync(root, cfg, flags, rest, {onClose: keepAssessed, keepOpen});
        if (!rest[0]) for (const l of await mailAlertLines(root, cfg, {fetch: flags.fetch === true, hasRemote: cfg.mail ? hasGitRemote(root, cfg.mail.remote || 'origin') : false})) console.log(l);
        cmdBoard(root, cfg, flags, rest, boardHooks());
        return;
      }
      case 'ship':
        if (flags.notes !== undefined) return cmdDeployNotes(root, config(), flags, [flags.notes, ...rest].filter(x => typeof x === 'string'));
        return cmdShipped(root, config(), flags, rest);
      case 'check':
        if (rest.length || flags.stamped !== undefined) return cmdBefore(root, flags.stamped !== undefined ? null : config(), flags, rest, beforeHooks);
        if (flags.render) return cmdRender(root, config(), {...flags, check: true}, hooks);
        return cmdCheck(root, config(), flags, hooks);
      case 'sync': {
        const cfg = config();
        const renderViews = () => {
          try { for (const [rel, content] of Object.entries(renderAllViews(root, cfg, hooks))) writeFileAtomic(join(root, rel), content); }
          catch (err) { console.error(`the pages in docs/ were not written: ${err.message}`); }
        };
        if (flags.local) return locked(c => cmdRender(root, c, flags, hooks));
        if (flags.tidy) { shelve(root, cfg); return locked(c => cmdTidy(root, c)); }
        withRecordsLock(root, renderViews);
        return cmdPush(root, cfg, flags, {renderViews});
      }
      case 'init':
        locked(cfg => cmdInit(root, cfg, flags));
        const withClaude = Boolean(flags['claude-code']) || parseList(optionText(flags.with)).includes('claude-code');
        if (withClaude) await askAllow(join(root, '.claude', 'settings.json'));
        return printNext(root, config(), withClaude);
      case 'incoming': return cmdIncoming(root, needPlugin(config(), 'reconcile'), flags);
      case 'reconcile': return cmdReconcile(root, needPlugin(config(), 'reconcile'), flags);
      case 'hook': {
        const cfg = config();
        if (rest[0] === 'start' && !laneConfig(cfg, flags.lane, root)) shelve(root, cfg);
        return await cmdHook(root, cfg, rest[0], flags, claudeHookOpts());
      }
      case 'install-hooks': return await cmdInstallHooks(root, config(), flags, rest, {installBillingGuard: writeBillingGuardHook});
      case 'billing-guard': return cmdBillingGuard(root, config(), flags, rest);
      case 'watch':
        if (rest[0] === 'start') return cmdSessionStart(root, config(), flags);
        return await cmdWatch(root, config(), flags, rest);
      case 'run': return await cmdRun(root, config(), flags, rest);
      case 'runs': return cmdRuns(root, config(), flags, rest);
      case 'return': return cmdReturn(root, needPlugin(config(), 'deliver'), flags, rest);
      case 'land': return cmdLand(root, needPlugin(config(), 'deliver'), flags, rest);
      case 'packets': return locked(cfg => {
        needPlugin(cfg, 'deliver');
        if (rest[0] === 'build' && flags['no-item'] !== true) { const f = {project: flags.project}; underProject(root, cfg, f, rest.slice(1).join(' ')); flags.project = /project:(\S+)/.exec(f.tags || '')?.[1] || flags.project; }
        return cmdPackets(root, cfg, flags, rest);
      });
      case 'mail': return await cmdMail(root, config(), argv.slice(argv.indexOf('mail') + 1));
      default: if (await pluginCommand(root, config(), command, flags, rest)) return; fail(`unknown command "${command}"${Object.hasOwn(RENAMED, command) ? `: since 4.0 it is ${RENAMED[command]}` : ''} (run with --help)`);
    }
  } catch (err) {
    const message = err.stderr?.trim() || err.message;
    if (command === 'check' && !rest.length) console.log(`  WARN: ${message}`);
    else { console.error(`recollector: ${message}`); process.exitCode = 1; }
    return;
  }
}

function isDirectEntry() {
  if (!process.argv[1]) return false;
  try { return realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url)); }
  catch { return false; }
}

if (isDirectEntry()) await main();
