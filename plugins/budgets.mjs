import {existsSync, readdirSync, readFileSync, statSync} from 'node:fs';
import {homedir} from 'node:os';
import {join, resolve} from 'node:path';
import {
  BOARD_BUDGET_BYTES, CLOSED_STATUSES, FUNDAMENTALS_MAX, PROCEDURE_STEPS_MAX,
  beforeStampFile, clip, extractCitedWordIds, gitStateFile, isLiveWork,
  laneBoardFit, laneLine, laneLogFile, nowInZone, proofsOnBranch, readRecords, stampMs,
} from '../core.mjs';

export const HEALTH_LIMITS = {
  boardBytes: BOARD_BUDGET_BYTES,
  pinned: 12,
  fundamentals: FUNDAMENTALS_MAX,
  steps: PROCEDURE_STEPS_MAX,
  uncitedHours: 24,
};

export function beforeTally(root, hours = 24) {
  const file = beforeStampFile(root), since = Date.now() - hours * 3600e3;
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
  const entries = Array.isArray(cfg.raw?.budgets) ? cfg.raw.budgets : [];
  const rows = [];
  for (const b of entries) {
    if (!b || typeof b !== 'object') continue;
    const name = String(b.name || b.path || b.dir || 'budget').trim();
    const fix = String(b.fix || '').trim();
    if (b.path && Number.isFinite(Number(b.maxBytes))) {
      const abs = resolve(root, b.path);
      const value = existsSync(abs) ? statSync(abs).size : 0;
      const limit = Number(b.maxBytes);
      rows.push({measure: `${name} bytes`, value, limit, fix, over: value > limit});
    } else if (b.path && Number.isFinite(Number(b.maxLines))) {
      const abs = resolve(root, b.path);
      const value = existsSync(abs) ? readFileSync(abs, 'utf8').split('\n').length : 0;
      const limit = Number(b.maxLines);
      rows.push({measure: `${name} lines`, value, limit, fix, over: value > limit});
    } else if (b.dir && Number.isFinite(Number(b.maxFiles))) {
      const abs = resolve(root, b.dir);
      const value = existsSync(abs) ? readdirSync(abs).filter(f => !f.startsWith('.')).length : 0;
      const limit = Number(b.maxFiles);
      rows.push({measure: `${name} files`, value, limit, fix, over: value > limit});
    } else if (Number.isFinite(Number(b.value)) && Number.isFinite(Number(b.limit))) {
      const value = Number(b.value), limit = Number(b.limit);
      rows.push({measure: name, value, limit, fix, over: value > limit});
    }
  }
  return rows;
}

export function healthRows(root, cfg, {fetch = false, shippedUnsaved = null, repeatedUnnamed = null, repeatName = null, boardHooks = null, pre = null} = {}) {
  const nowZ = nowInZone(cfg), rows = [];
  const add = (measure, value, limit, fix, over = value > limit) => rows.push({measure, value, limit, fix, over});

  const allDecisions = pre?.decisions || readRecords(root, cfg, 'decisions').items;
  const decisions = allDecisions.filter(d => (d.meta?.status || d.status || 'live') === 'live');
  const procedures = pre?.procs || readRecords(root, cfg, 'procedures').items;
  const fundamentals = readRecords(root, cfg, 'fundamentals');
  const allWork = pre?.work || readRecords(root, cfg, 'work').items;
  const wordsData = pre?.wordsData || readRecords(root, cfg, 'words');
  const {allEntries} = wordsData;

  const procText = procedures.map(p => p.rawText || `${JSON.stringify(p.meta || {})}\n${p.body || ''}`).join('\n');
  const pinned = decisions.filter(d => d.meta?.pin === 'true' || d.pin === true).length;
  add('pinned decisions (shown to every agent at start)', pinned, HEALTH_LIMITS.pinned, 'move each into a playbook it governs, or the charter');
  add('fundamentals', fundamentals.length, HEALTH_LIMITS.fundamentals, 'merge or drop one in records/fundamentals.md');
  const homeless = decisions.filter(d => !(d.meta?.pin === 'true' || d.pin === true) && !d.meta?.home && !procText.includes(d.id)).length;
  add('live rules with no home (a rule nobody reads before acting)', homeless, 0, 'recollector decide --name <id> --into <playbook>:<step>, or supersede it');

  {
    const hookFile = gitStateFile(root, 'recollector-hooks.tsv');
    const stamps = existsSync(hookFile) ? readFileSync(hookFile, 'utf8').split('\n').filter(Boolean).map(l => l.split('\t')) : [];
    const times = stamps.map(([, at]) => Date.parse(at) || 0).filter(Boolean), day = 24 * 3600e3, nowMs = Date.now();
    const lastPrompt = Math.max(0, ...stamps.filter(([s]) => s === 'prompt').map(([, at]) => Date.parse(at) || 0));
    const missing = [...(!times.length || nowMs - Math.max(...times) > day ? ['every hook'] : []),
      ...(times.length && nowMs - Math.min(...times) > day && nowMs - lastPrompt > day ? ['the prompt hook'] : [])];
    add('hooks that have not run on this machine in a day', missing.length, 0, missing.length ? `install them (recollector init --claude-code, or the project's install script, claude-code.md): ${missing.join(', ')}` : '');
  }

  if (cfg.raw.guard) {
    const re = new RegExp(cfg.raw.guard);
    const has = [join(root, '.claude', 'settings.json'), join(homedir(), '.claude', 'settings.json')].some(f => {
      try { return (JSON.parse(readFileSync(f, 'utf8')).hooks?.PreToolUse || []).some(e => re.test(e.matcher || '')); } catch { return false; }
    });
    add('the guard against what bills the owner, missing from settings', has ? 0 : 1, 0, has ? '' : `put back the PreToolUse hook whose matcher matches ${cfg.raw.guard} (.claude/settings.json)`);
  }

  {
    const file = laneLogFile(root, cfg);
    const landed = existsSync(file) ? readFileSync(file, 'utf8').split('\n').filter(Boolean).map(l => l.split('\t'))
      .filter(([stamp]) => nowZ.epochMs - stampMs(stamp, cfg, nowZ) < 24 * 3600000) : [];
    const bare = landed.filter(r => !r[4]);
    add('work done in a day with no proof the tool checked', bare.length, 0, bare.length ? `close with item done <id> --proof commit:<sha>@<branch>|run:<log>|mail:<commit>: ${bare.slice(-3).map(r => clip(r[2], 50)).join(', ')}` : '');
  }

  const longSteps = procedures.filter(p => !p.id.startsWith('product-') && !/^Retired:/.test(p.title || '')
    && [...(p.body || '').matchAll(/^\d+\. /gm)].length > HEALTH_LIMITS.steps).map(p => p.id);
  add('playbooks over twelve steps', longSteps.length, 0, longSteps.length ? `move mechanical steps into the tool: ${longSteps.join(', ')}` : '');

  const toolDirs = cfg.raw?.health?.toolDirs || [];
  const orphans = [];
  for (const dir of toolDirs) {
    const abs = join(root, dir);
    if (!existsSync(abs)) continue;
    for (const f of readdirSync(abs)) if (/\.(sh|mjs|js|py)$/.test(f) && !/\.test\./.test(f) && !procText.includes(f)) orphans.push(`${dir}/${f}`);
  }
  if (toolDirs.length) add('tools no playbook names (a second way to do a job)', orphans.length, 0, orphans.length ? `name it on its playbook's tool: line, or delete it: ${orphans.slice(0, 6).join(', ')}${orphans.length > 6 ? ' ...' : ''}` : '');

  const work = allWork.filter(w => isLiveWork(w, cfg));
  const ideas = allWork.filter(w => w.status === 'idea' && !CLOSED_STATUSES.has(w.status)).length;
  add('idea items among the work', ideas, 0, 'an idea is a backlog line, not an item: recollector item close <id> after writing it to records/backlog.md');

  const unsaved = pre?.unsaved ?? (shippedUnsaved ? shippedUnsaved(root, cfg, {fetch}) : []);
  const lanes = Object.keys(cfg.raw?.lanes || {});
  const citedAll = new Set();
  for (const r of [...allWork, ...allDecisions, ...procedures]) for (const c of extractCitedWordIds(r.rawText || `${Object.values(r.meta || {}).join('\n')}\n${r.body || ''}`)) citedAll.add(c);
  const boardPre = lanes.length ? {
    wordsData, work: allWork, decisions: allDecisions, procs: procedures, cited: citedAll,
    topCache: {unsaved}, proofHits: proofsOnBranch(root, cfg, allWork.filter(w => !CLOSED_STATUSES.has(w.status))),
  } : null;
  for (const id of lanes) {
    const lane = {id, ...cfg.raw.lanes[id]};
    const bytes = Buffer.byteLength(laneBoardFit(root, cfg, lane, HEALTH_LIMITS.boardBytes, boardHooks, boardPre).join('\n'));
    add(`board ${id} bytes`, bytes, HEALTH_LIMITS.boardBytes, 'close finished items, merge duplicates, shorten next lines');
    const stale = allWork.filter(w => (w.meta.lane || '') === lane.id && !CLOSED_STATUSES.has(w.status) && / STALE/.test(laneLine(w, cfg, nowZ))).length;
    add(`board ${id} stale items`, stale, 0, `recollector board ${id}: update or close each STALE line`);
  }

  const cited = new Set();
  for (const r of [...work, ...decisions, ...procedures]) for (const c of extractCitedWordIds(r.rawText || `${Object.values(r.meta || {}).join('\n')}\n${r.body || ''}`)) cited.add(c);
  const backlogPath = join(root, cfg.recordsDir, 'backlog.md');
  if (existsSync(backlogPath)) for (const c of extractCitedWordIds(readFileSync(backlogPath, 'utf8'))) cited.add(c);
  const old = allEntries.filter(w => !w.note && !cited.has(w.cite) && w.source !== 'relay' && w.source !== 'prompt'
    && nowZ.epochMs - (stampMs(w.time || w.date, cfg, nowZ) || nowZ.epochMs) > HEALTH_LIMITS.uncitedHours * 3600e3
    && nowZ.epochMs - (stampMs(w.time || w.date, cfg, nowZ) || 0) < 7 * 24 * 3600e3);
  add("the owner's words no record cites (last 7 days, older than a day)", old.length, 0, old.length ? `item update <id> --note ${old[0].cite}, or decide --words ${old[0].cite}` : '');

  add('NOT SAVED (shipped, not on its home branch)', unsaved.length, 0, 'recollector shipped --list, then merge each into its home today');

  const rep = repeatedUnnamed ? repeatedUnnamed(root, cfg, procText) : [];
  const fmtRep = repeatName || (p => p);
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

export const plugin = {
  name: 'budgets',
  commands: {health: cmdHealth, budgets: cmdHealth},
};
