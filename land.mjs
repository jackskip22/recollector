import {spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {appendFileSync, existsSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join, relative, resolve} from 'node:path';
import {
  clip, fail, nowInZone, optionText, posix, readMyLane, redactKeys, withRecordsLock, writeFileAtomic,
} from './core.mjs';
import {isPidAlive, loadRuns, parseRunOutput, runsDir, upsertRunRecord} from './run.mjs';
import {cleanBranchRef, gitTry, hasGitRemote} from './watch.mjs';

function normalizeLandSteps(cfg) {
  const raw = cfg?.raw?.land?.steps;
  if (!Array.isArray(raw)) return [];
  return raw.map((s, idx) => {
    if (typeof s === 'string') return {name: clip(s, 40) || `step-${idx + 1}`, cmd: s, cwd: '', stopOnFail: false, rerun: true};
    const cmd = s?.cmd ?? s?.command;
    if (!cmd) return null;
    const defName = Array.isArray(cmd) ? cmd.join(' ') : String(cmd);
    return {
      name: String(s.name || clip(defName, 40) || `step-${idx + 1}`).trim(),
      cmd,
      cwd: s.cwd ? String(s.cwd) : '',
      env: s.env && typeof s.env === 'object' ? s.env : null,
      stopOnFail: Boolean(s.stopOnFail),
      rerun: s.rerun !== false,
    };
  }).filter(Boolean);
}

export function hashLandSteps(steps) {
  return createHash('sha256').update(JSON.stringify(steps)).digest('hex').slice(0, 16);
}

function landAllowedPrefixes(cfg) {
  const rec = posix(cfg.recordsDir || 'records').replace(/\/+$/, '') + '/';
  const extra = Array.isArray(cfg?.raw?.land?.allowedDiffPaths)
    ? cfg.raw.land.allowedDiffPaths.map(p => posix(String(p || '')).replace(/^\.\//, '')).filter(Boolean)
    : [];
  return [rec, ...extra];
}

export function isAllowedLandDiffPath(filePath, prefixes) {
  const norm = posix(filePath).replace(/^\.\//, '');
  return prefixes.some(pref => (pref.endsWith('/') ? norm.startsWith(pref) : norm === pref));
}

function acquireLandLock(tree) {
  let real = resolve(tree);
  try { real = realpathSync(real); } catch {}
  const key = createHash('sha256').update(real).digest('hex').slice(0, 16);
  const lockDir = join(tmpdir(), `recollector-land-lock-${key}`);
  const ownerFile = join(lockDir, 'pid');

  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      mkdirSync(lockDir);
      writeFileSync(ownerFile, `${process.pid}\n`);
      return () => { rmSync(lockDir, {recursive: true, force: true}); };
    } catch (err) {
      if (err.code !== 'EEXIST') throw err;
      let holderPid = 0;
      try { holderPid = Number(readFileSync(ownerFile, 'utf8').trim()); } catch {}
      if (holderPid && isPidAlive(holderPid)) {
        fail(`another land check is already running and holds ${tree} (pid ${holderPid})`);
      }
      rmSync(lockDir, {recursive: true, force: true});
    }
  }
  fail(`another land check is already running and holds ${tree}`);
}

function allocateLandLog(root, cfg, dateStr, name) {
  const dir = runsDir(root, cfg);
  mkdirSync(dir, {recursive: true});
  const gi = join(dir, '.gitignore');
  if (!existsSync(gi)) writeFileAtomic(gi, '*.log\n');
  const dayDir = join(dir, dateStr);
  mkdirSync(dayDir, {recursive: true});
  for (let seq = 1; ; seq++) {
    const stem = seq === 1 ? name : `${name}-${seq}`;
    const logAbs = join(dayDir, `${stem}.log`);
    if (existsSync(logAbs)) continue;
    writeFileSync(logAbs, '', {flag: 'wx'});
    return {id: `${dateStr}/${stem}`, logAbs, logRel: posix(relative(root, logAbs))};
  }
}

function runOneStep(tree, step, logAbs, extraEnv) {
  const cwd = step.cwd ? resolve(tree, step.cwd) : tree;
  const env = {...process.env, ...(step.env || {}), ...extraEnv};
  appendFileSync(logAbs, `== ${step.name}\n`);
  const res = Array.isArray(step.cmd)
    ? spawnSync(step.cmd[0], step.cmd.slice(1), {cwd, env, encoding: 'utf8', maxBuffer: 32 << 20, timeout: 7200000})
    : spawnSync('bash', ['-c', String(step.cmd)], {cwd, env, encoding: 'utf8', maxBuffer: 32 << 20, timeout: 7200000});
  const combined = `${res.stdout || ''}${res.stderr || ''}`;
  if (combined) appendFileSync(logAbs, combined + (combined.endsWith('\n') ? '' : '\n'));
  const exit = res.error ? 127 : (res.status ?? 1);
  if (res.error) appendFileSync(logAbs, `error: ${res.error.message}\n`);
  appendFileSync(logAbs, `== ${step.name} exit=${exit}\n`);
  return {exit, ok: exit === 0, output: combined};
}

function dirtyDisallowedFiles(tree, prefixes) {
  const st = gitTry(tree, ['status', '--porcelain', '--untracked-files=no'], 10000);
  if (!st.ok) return [];
  const bad = [];
  for (const raw of st.stdout.split('\n')) {
    if (!raw.trim()) continue;
    const p = raw.slice(3).trim().split(' -> ').at(-1);
    if (p && !isAllowedLandDiffPath(p, prefixes)) bad.push(p);
  }
  return bad;
}

export function findVerifiedCheck(root, cfg, tree, headSha, stepsHash) {
  const runs = loadRuns(root, cfg).filter(r => r.kind === 'land-check' && r.passed === true && (!stepsHash || !r.stepsHash || r.stepsHash === stepsHash));
  const bySha = new Map();
  for (const r of runs) if (r.sha && !bySha.has(r.sha)) bySha.set(r.sha, r);

  if (bySha.has(headSha)) {
    return {ok: true, checkedSha: headSha, run: bySha.get(headSha), diffPaths: []};
  }

  const prefixes = landAllowedPrefixes(cfg);
  const revRes = gitTry(tree, ['rev-list', '-n', '25', headSha], 10000);
  const ancestors = revRes.ok ? revRes.stdout.split('\n').map(s => s.trim()).filter(Boolean) : [];
  let closestBlocked = null;

  for (const anc of ancestors) {
    if (anc === headSha || !bySha.has(anc)) continue;
    const diffRes = gitTry(tree, ['diff', '--name-only', anc, headSha], 10000);
    if (!diffRes.ok) continue;
    const files = diffRes.stdout.split('\n').map(s => s.trim()).filter(Boolean);
    const disallowed = files.filter(f => !isAllowedLandDiffPath(f, prefixes));
    if (!disallowed.length) {
      return {ok: true, checkedSha: anc, run: bySha.get(anc), diffPaths: files};
    }
    if (!closestBlocked) closestBlocked = {checkedSha: anc, disallowed};
  }

  return {ok: false, closestBlocked};
}

function resolveTreeArg(root, arg) {
  if (!arg) return resolve(root);
  const p = [resolve(process.cwd(), arg), resolve(root, arg)].find(c => existsSync(c));
  if (!p) fail(`tree not found: ${arg}`);
  return p;
}

export function cmdLandCheck(root, cfg, flags, tree) {
  const steps = normalizeLandSteps(cfg);
  if (!steps.length) fail('no landing steps configured: add land.steps to records/config.json');
  const headRes = gitTry(tree, ['rev-parse', 'HEAD'], 10000);
  if (!headRes.ok) fail(`not a git working tree: ${tree}`);
  const sha = headRes.stdout.trim();
  const sha12 = sha.slice(0, 12);
  const stepsHash = hashLandSteps(steps);
  const branch = cleanBranchRef(optionText(flags.branch) || cfg.raw?.land?.branch || cfg.raw?.mainBranches?.[0] || 'main');
  const prefixes = landAllowedPrefixes(cfg);

  const releaseLock = acquireLandLock(tree);
  try {
    // Reuse existing passing check for exact HEAD + steps when tree is clean and --force is not set
    if (!flags.force && !dirtyDisallowedFiles(tree, prefixes).length) {
      const prev = loadRuns(root, cfg).find(r => r.kind === 'land-check' && r.sha === sha && r.stepsHash === stepsHash && r.passed === true);
      if (prev) {
        for (const v of prev.verdicts || []) console.log(v);
        console.log(`ALREADY CHECKED ${sha12}: PASS (use --force to rerun)`);
        return;
      }
    }

    const startNow = nowInZone(cfg);
    const runName = `land-check-${sha12}`;
    const lane = optionText(flags.lane) || process.env.RECOLLECTOR_LANE || readMyLane(root) || '';
    const alloc = withRecordsLock(root, () => {
      const a = allocateLandLog(root, cfg, startNow.dateStr, runName);
      upsertRunRecord(root, cfg, startNow.dateStr, {
        id: a.id, name: runName, kind: 'land-check', date: startNow.dateStr, status: 'started',
        pid: process.pid, sha, tree, branch, stepsHash, passed: false,
        command: `recollector land check ${tree}`,
        start: startNow.stamp, startMs: startNow.epochMs, end: null, endMs: null, exit: null,
        log: a.logRel, ...(lane ? {lane} : {}),
        verdicts: [], lastLine: '', commits: [sha12], branches: branch ? [branch] : [], urls: [],
      });
      return a;
    });

    const stepEnv = {RECOLLECTOR_TREE: tree, RECOLLECTOR_HEAD: sha, RECOLLECTOR_BRANCH: branch};
    const results = [];
    const verdicts = [];

    for (const step of steps) {
      const res = runOneStep(tree, step, alloc.logAbs, stepEnv);
      results.push({step, ...res});
      const line = res.ok ? `PASS  ${step.name}` : `FAULT ${step.name} (exit ${res.exit}, ${alloc.logRel})`;
      verdicts.push(line);
      console.log(line);
      if (!res.ok && step.stopOnFail) break;
    }

    const afterSha = gitTry(tree, ['rev-parse', 'HEAD'], 10000).stdout.trim();
    if (afterSha !== sha) {
      const msg = `VOID: ${tree} moved off ${sha12} (now ${afterSha.slice(0, 12)}) during the run, results are void: run land check again`;
      console.log(msg);
      const endNow = nowInZone(cfg);
      withRecordsLock(root, () => upsertRunRecord(root, cfg, startNow.dateStr, {
        id: alloc.id, name: runName, kind: 'land-check', date: startNow.dateStr, status: 'failed',
        pid: process.pid, sha, tree, branch, stepsHash, passed: false, voided: true,
        command: `recollector land check ${tree}`,
        start: startNow.stamp, startMs: startNow.epochMs, end: endNow.stamp, endMs: endNow.epochMs, exit: 3,
        log: alloc.logRel, ...(lane ? {lane} : {}),
        verdicts: [...verdicts, `FAULT ${msg}`], lastLine: msg, commits: [sha12], branches: branch ? [branch] : [], urls: [],
      }));
      process.exitCode = 3;
      return;
    }

    // Lone failing step rerun alone before blaming it
    const failed = results.filter(r => !r.ok);
    if (failed.length === 1 && !flags['no-rerun'] && failed[0].step.rerun !== false && !failed[0].step.stopOnFail) {
      const target = failed[0];
      const rerunMsg = `RERUN ${target.step.name} (lone failing step, rerunning alone before blaming)`;
      console.log(rerunMsg);
      appendFileSync(alloc.logAbs, `${rerunMsg}\n`);
      const retry = runOneStep(tree, target.step, alloc.logAbs, stepEnv);

      const postRetrySha = gitTry(tree, ['rev-parse', 'HEAD'], 10000).stdout.trim();
      if (postRetrySha !== sha) {
        const msg = `VOID: ${tree} moved off ${sha12} (now ${postRetrySha.slice(0, 12)}) during rerun, results are void`;
        console.log(msg);
        const endNow = nowInZone(cfg);
        withRecordsLock(root, () => upsertRunRecord(root, cfg, startNow.dateStr, {
          id: alloc.id, name: runName, kind: 'land-check', date: startNow.dateStr, status: 'failed',
          pid: process.pid, sha, tree, branch, stepsHash, passed: false, voided: true,
          command: `recollector land check ${tree}`,
          start: startNow.stamp, startMs: startNow.epochMs, end: endNow.stamp, endMs: endNow.epochMs, exit: 3,
          log: alloc.logRel, ...(lane ? {lane} : {}),
          verdicts: [...verdicts, `FAULT ${msg}`], lastLine: msg, commits: [sha12], branches: branch ? [branch] : [], urls: [],
        }));
        process.exitCode = 3;
        return;
      }

      if (retry.ok) {
        target.ok = true;
        target.exit = 0;
        target.retried = true;
        const passLine = `PASS  ${target.step.name} (passed on lone rerun)`;
        verdicts.push(passLine);
        console.log(passLine);
      } else {
        const failLine = `FAULT ${target.step.name} (failed again on lone rerun, exit ${retry.exit}, ${alloc.logRel})`;
        verdicts.push(failLine);
        console.log(failLine);
      }
    }

    const stillFailed = results.filter(r => !r.ok);
    const allPassed = stillFailed.length === 0;
    const summaryLine = `check of ${sha12}: ${allPassed ? 'ALL PASS' : `FAULTS (${stillFailed.map(r => r.step.name).join(', ')})`}`;
    console.log(summaryLine);

    const endNow = nowInZone(cfg);
    withRecordsLock(root, () => upsertRunRecord(root, cfg, startNow.dateStr, {
      id: alloc.id, name: runName, kind: 'land-check', date: startNow.dateStr, status: allPassed ? 'passed' : 'failed',
      pid: process.pid, sha, tree, branch, stepsHash, passed: allPassed,
      command: `recollector land check ${tree}`,
      start: startNow.stamp, startMs: startNow.epochMs, end: endNow.stamp, endMs: endNow.epochMs,
      exit: allPassed ? 0 : 1, log: alloc.logRel, ...(lane ? {lane} : {}),
      verdicts: verdicts.map(redactKeys), lastLine: redactKeys(summaryLine),
      commits: [sha12], branches: branch ? [branch] : [], urls: [],
    }));
    if (!allPassed) process.exitCode = 1;
  } finally {
    releaseLock();
  }
}

export function cmdLandPush(root, cfg, flags, tree) {
  const headRes = gitTry(tree, ['rev-parse', 'HEAD'], 10000);
  if (!headRes.ok) fail(`not a git working tree: ${tree}`);
  const sha = headRes.stdout.trim();
  const sha12 = sha.slice(0, 12);
  const steps = normalizeLandSteps(cfg);
  const stepsHash = steps.length ? hashLandSteps(steps) : '';
  const branch = cleanBranchRef(optionText(flags.branch) || cfg.raw?.land?.branch || cfg.raw?.mainBranches?.[0] || 'main');
  const remote = optionText(flags.remote) || cfg.raw?.land?.remote || 'origin';
  const prefixes = landAllowedPrefixes(cfg);

  const dirty = dirtyDisallowedFiles(tree, prefixes);
  if (dirty.length) fail(`uncommitted changes in ${tree}: ${dirty.slice(0, 8).join(', ')}`);

  const verified = findVerifiedCheck(root, cfg, tree, sha, stepsHash);
  if (!verified.ok) {
    if (verified.closestBlocked) {
      const {checkedSha, disallowed} = verified.closestBlocked;
      fail(`no passing land check for ${sha12} (changed outside records/ since checked ${checkedSha.slice(0, 12)}: ${disallowed.slice(0, 8).join(', ')}): run recollector land check ${tree} first`);
    }
    fail(`no passing land check for ${sha12}: run recollector land check ${tree} first`);
  }

  if (!hasGitRemote(tree, remote)) fail(`git remote "${remote}" is not configured in ${tree}`);

  if (!flags['no-fetch']) {
    gitTry(tree, ['fetch', '-q', remote, `+refs/heads/${branch}:refs/remotes/${remote}/${branch}`], 30000);
  }
  const remoteTip = gitTry(tree, ['rev-parse', '--verify', '-q', `refs/remotes/${remote}/${branch}`], 5000);
  if (remoteTip.ok && remoteTip.stdout.trim()) {
    const rSha = remoteTip.stdout.trim();
    const isAnc = gitTry(tree, ['merge-base', '--is-ancestor', rSha, sha], 10000);
    if (!isAnc.ok) {
      fail(`${branch} moved to ${rSha.slice(0, 12)}: merge or rebase it, run land check again, then push`);
    }
  }

  // Optional beforePush steps
  const beforePush = Array.isArray(cfg?.raw?.land?.beforePush) ? cfg.raw.land.beforePush : [];
  for (const raw of beforePush) {
    const cmd = typeof raw === 'string' ? raw : (raw?.cmd ?? raw?.command);
    if (!cmd) continue;
    const r = Array.isArray(cmd)
      ? spawnSync(cmd[0], cmd.slice(1), {cwd: tree, encoding: 'utf8', timeout: 300000})
      : spawnSync('bash', ['-c', String(cmd)], {cwd: tree, encoding: 'utf8', timeout: 300000});
    if (r.status !== 0) fail(`beforePush failed: ${clip(`${r.stdout || ''}\n${r.stderr || ''}`, 240)}`);
  }

  const startNow = nowInZone(cfg);
  const runName = `land-push-${sha12}`;
  const lane = optionText(flags.lane) || process.env.RECOLLECTOR_LANE || readMyLane(root) || '';
  const alloc = withRecordsLock(root, () => allocateLandLog(root, cfg, startNow.dateStr, runName));
  const pushRes = gitTry(tree, ['push', remote, `HEAD:refs/heads/${branch}`], 120000);
  const combined = `${pushRes.stdout || ''}${pushRes.stderr || ''}`;
  if (combined) writeFileSync(alloc.logAbs, combined);
  const parsed = parseRunOutput(combined);
  const endNow = nowInZone(cfg);

  const ok = pushRes.ok;
  const line = ok ? `PASS  pushed ${sha12} to ${branch}` : `FAULT push to ${branch} refused (exit ${pushRes.status}): ${clip(combined, 180)}`;
  withRecordsLock(root, () => upsertRunRecord(root, cfg, startNow.dateStr, {
    id: alloc.id, name: runName, kind: 'land-push', date: startNow.dateStr, status: ok ? 'passed' : 'failed',
    pid: process.pid, sha, checkedSha: verified.checkedSha, tree, branch,
    command: `recollector land push ${tree}`,
    start: startNow.stamp, startMs: startNow.epochMs, end: endNow.stamp, endMs: endNow.epochMs,
    exit: ok ? 0 : (pushRes.status ?? 1), log: alloc.logRel, ...(lane ? {lane} : {}),
    verdicts: [redactKeys(line), ...parsed.verdicts], lastLine: redactKeys(line),
    commits: [sha12], branches: [branch], urls: parsed.urls,
  }));

  if (!ok) fail(`push of ${sha12} to ${branch} refused: ${clip(combined, 240)}`);
  if (verified.checkedSha !== sha) {
    console.log(`checked at ${verified.checkedSha.slice(0, 12)} (differs only under records/: ${verified.diffPaths.length} file(s))`);
  }
  console.log(line);
  console.log(`LANDED: ${branch} is ${sha12}`);
}

export function cmdLand(root, cfg, flags, pos) {
  const sub = pos[0] || '';
  if (sub !== 'check' && sub !== 'push') fail('usage: recollector land <check|push> [<tree>] [--branch BRANCH] [--remote REMOTE] [--force]');
  const tree = resolveTreeArg(root, pos[1] || '');
  if (sub === 'check') return cmdLandCheck(root, cfg, flags, tree);
  return cmdLandPush(root, cfg, flags, tree);
}
