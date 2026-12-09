import {existsSync, readFileSync} from 'node:fs';
import {join} from 'node:path';
import {
  CLOSED_STATUSES, COMMON, escRegex, formatAge, laneGroup, laneLogFile, latestItemTimestamp,
  parseTimestamp, shortStamp, stampMs,
} from './core.mjs';
import {loadRuns} from './run.mjs';
import {cleanBranchRef} from './watch.mjs';
import {matchingOrders, orderLine} from './held.mjs';

const BRIEF_STALE_MS = 6 * 3600000;
const FILE_EXT_RE = /\.(?:mjs|cjs|js|ts|tsx|jsx|json|md|txt|sh|py|html|css|yml|yaml|toml|xml|svg|png|jpg|jpeg|webp|zip|tgz|gz|pdf|kt|kts|swift|java|c|cpp|h|rs|go|lock|log|tsv|jsonl)$/i;
const GENERIC_UPPER = new Set([
  'UTC', 'AWST', 'AEST', 'AEDT', 'NZST', 'GMT', 'BST', 'IST', 'JST', 'KST', 'EST', 'EDT', 'CST', 'CDT',
  'MST', 'MDT', 'PST', 'PDT', 'CET', 'CEST', 'EET', 'SGT', 'HKT',
  'HTTP', 'HTTPS', 'HTML', 'JSON', 'YAML', 'XML', 'CSS', 'SQL', 'TSV', 'CSV', 'SVG', 'PNG', 'JPG', 'JPEG',
  'WEBP', 'AVIF', 'GIF', 'PDF', 'MP4', 'JXL', 'MSIX', 'APK', 'IPA', 'WASM', 'WGSL', 'CPU', 'GPU', 'DOM',
  'MCP', 'UI', 'UX', 'CI', 'CD', 'OS', 'IOS', 'HDR', 'RGB', 'SRGB', 'ICC', 'EXIF', 'MIT', 'BSD', 'NPM',
  'SDK', 'PID', 'RSS', 'RAM', 'API', 'CLI', 'UUID', 'SHA', 'URL', 'VIP', 'BPP',
  'TODO', 'WIP', 'NOTE', 'NEXT', 'PASS', 'FAIL', 'FAULT', 'STALE', 'HEAD', 'README', 'CHANGELOG', 'REPORT',
  'OVERDUE', 'OPEN', 'DONE', 'OK', 'NO', 'YES', 'FINISHED', 'LANDED', 'ACTIVITY', 'WAITING', 'BLOCKED',
  'RUNNING', 'QUEUED', 'PARKED', 'DRAFT', 'SENT', 'FILED', 'MERGED', 'PUSHED', 'GREEN', 'RED', 'NONE',
  'TRUE', 'FALSE', 'NULL', 'BASE', 'ROOT', 'MAIN', 'TIP', 'FIX', 'LANE', 'LANES', 'PACKET', 'CARBON', 'BRIEF',
  'BUILD', 'TEST', 'TESTS', 'MISSION', 'BOARD', 'RETURN', 'RELEASE', 'PRO',
]);
const GENERIC_HYPHEN = new Set([
  'follow-up', 'end-to-end', 'step-by-step', 'self-check', 're-run', 'non-blocking', 'well-known',
  'built-in', 'one-line', 'two-way', 'dry-run', 'read-only', 'real-time', 'up-to-date', 'check-in',
  'sign-off', 'hand-off', 'roll-back', 'work-tree', 'out-of-date', 'in-flight', 'short-term', 'long-term',
]);
const GENERIC_SERIES_SLUG_RE = /^(?:return|step|part|round|row|item|wave|phase|pass|check|test|stage|tier|attempt|try|run|batch|copy|draft|v|r)-\d+$/i;
const WAIT_FILLER = new Set([
  'this', 'that', 'it', 'its', 'the', 'our', 'their', 'his', 'her', 'him', 'them', 'he', 'she', 'they',
  'my', 'your', 'we', 'person', 'owner', 'user', 'review', 'approval', 'testing', 'checking', 'building',
  'merging', 'landing', 'shipping', 'next', 'done', 'all', 'any', 'both', 'each', 'some', 'more', 'final',
  'first', 'new', 'old', 'current', 'latest', 'upstream', 'signed', 'signing', 'everything', 'nothing',
  'branch', 'tip', 'tips', 'only', 'pictures', 'picture', 'words', 'word', 'time', 'now', 'then', 'night',
  'today', 'tomorrow', 'tonight', 'week', 'day', 'days', 'hours', 'minutes', 'return', 'returns', 'launch',
  'send', 'sent', 'candidate', 'candidates',
]);

export function formatEventTime(stamp, nowZ) {
  const s = String(stamp || '').trim();
  if (!s) return 'unknown time';
  const m = /^(\d{4}-\d{2}-\d{2})\s+~?(\d{2}:\d{2})/.exec(s);
  if (m && nowZ?.dateStr && m[1] === nowZ.dateStr) return m[2];
  return shortStamp(s) || s;
}

export function loadBriefLogs(root, cfg, nowZ) {
  const landed = [];
  const landedPath = laneLogFile(root, cfg);
  if (existsSync(landedPath)) {
    for (const line of readFileSync(landedPath, 'utf8').split('\n')) {
      if (!line.trim()) continue;
      const [stamp = '', lane = '', title = '', outcome = '', proof = ''] = line.split('\t');
      landed.push({
        stamp, lane, title, outcome, proof,
        text: `${title} ${outcome} ${proof}`,
        epochMs: stampMs(stamp, cfg, nowZ),
      });
    }
    landed.sort((a, b) => b.epochMs - a.epochMs);
  }

  const activity = [];
  const journalPath = join(root, cfg.recordsDir, 'lanes', 'journal.tsv');
  if (existsSync(journalPath)) {
    for (const line of readFileSync(journalPath, 'utf8').split('\n')) {
      if (!line.trim()) continue;
      const [stamp = '', lane = '', what = ''] = line.split('\t');
      activity.push({
        stamp, lane, what,
        text: what,
        verb: /\b(?:landed|merged|pushed)\b/i.test(what) ? 'landed' : 'happened',
        epochMs: stampMs(stamp, cfg, nowZ),
      });
    }
  }
  for (const r of loadRuns(root, cfg, {days: 14})) {
    if (!r.end || r.exit !== 0) continue;
    const text = `${r.name} ${r.id} ${r.command || ''} ${(r.branches || []).join(' ')} ${(r.commits || []).join(' ')} ${r.lastLine || ''}`;
    activity.push({
      stamp: r.end || r.start || '',
      lane: r.lane || '',
      what: r.name,
      text,
      verb: /\b(?:landed|merged|pushed)\b/i.test(`${r.name} ${r.command || ''}`) ? 'landed' : 'finished',
      epochMs: r.endMs || r.startMs || 0,
    });
  }
  activity.sort((a, b) => b.epochMs - a.epochMs);
  return {landed, activity};
}

export function extractNextTargets(nextText, cfg = null) {
  const raw = String(nextText || '')
    .replace(/https?:\/\/\S+/g, ' ')
    .replace(/\b\d{4}-\d{2}-\d{2}#w-[0-9a-z-]+\b/gi, ' ');
  if (!raw.trim()) return [];
  const mainSet = new Set(
    ['main', 'master', ...(Array.isArray(cfg?.raw?.mainBranches) ? cfg.raw.mainBranches : [])]
      .map(b => cleanBranchRef(b).toLowerCase()),
  );
  const out = [];
  const seen = new Set();
  const add = (tok, kind) => {
    const clean = String(tok || '').trim().replace(/^[`'"]+|[`'",.;:!?)]+$/g, '');
    if (!clean || clean.length < 3) return;
    const low = clean.toLowerCase();
    if (seen.has(low) || mainSet.has(low) || FILE_EXT_RE.test(clean)) return;
    seen.add(low);
    out.push({token: clean, kind});
  };

  // 1. 7-40 hex commits (12+ hex or mixed digits + a-f; skip 8-digit dates and already-landed/base commits)
  for (const m of raw.matchAll(/(?<![A-Za-z0-9_#-])([0-9a-f]{7,40})(?![A-Za-z0-9_-])/g)) {
    const t = m[1];
    if (/^\d{8}$/.test(t)) continue;
    const before = raw.slice(Math.max(0, m.index - 28), m.index);
    const after = raw.slice(m.index + t.length, m.index + t.length + 16);
    if (/\b(?:(?:on|at|in)\s+(?:[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+|main|master|root)|base|from|built\s+on)\s+$/i.test(before)) continue;
    if (/^\s+carries\b/i.test(after)) continue;
    if (t.length >= 12 || (/[0-9]/.test(t) && /[a-f]/.test(t))) add(t, 'commit');
  }

  // 2. Slash-containing branch names
  for (const m of raw.matchAll(/(?<![A-Za-z0-9_/.:-])([A-Za-z0-9][A-Za-z0-9._-]*(?:\/[A-Za-z0-9._-]+)+)(?![A-Za-z0-9_/-])/g)) {
    add(m[1], 'branch');
  }

  // 3. Explicit `branch <name>`
  for (const m of raw.matchAll(/\bbranch\s+[`'"]?([A-Za-z0-9][A-Za-z0-9._/-]{1,})[`'"]?/gi)) {
    if (!WAIT_FILLER.has(m[1].toLowerCase())) add(m[1], 'branch');
  }

  // 4. Explicit wait/dependency subject (`after X lands`, `once X finishes`, `waiting on X`)
  for (const m of raw.matchAll(/(?<!\bbefore\s+and\s+)\b(?:after|once|when|until|wait(?:s|ing)?\s+(?:for|on)|blocked\s+(?:by|on)|depends?\s+on)\s+(?:the\s+)?(?:(branch|packet|lane|pr|commit|run)\s+)?[`'"]?([A-Za-z0-9][A-Za-z0-9._/-]{1,})[`'"]?/gi)) {
    const explicitKind = Boolean(m[1]);
    const t = m[2].replace(/[.,;:!?)]+$/, '');
    const low = t.toLowerCase();
    if (WAIT_FILLER.has(low)) continue;
    // A bare version (9.0, v1.3.0) names a release, and any log line that mentions the number would match it.
    if (/^v?\d+(?:\.\d+)+$/i.test(t)) continue;
    if (!explicitKind && !/[A-Z0-9/_-]/.test(t)) continue;
    if (COMMON.has(low) && !/[0-9/_-]|^[A-Z]{2,}|[a-z][A-Z]/.test(t)) continue;
    add(t, 'name');
  }

  // 5. All-caps codes / acronyms / packet IDs (DSVG, SYI1, CODE-FAULTS-860)
  for (const m of raw.matchAll(/\b([A-Z][A-Z0-9]{2,}(?:-[A-Z0-9]+)*|[A-Z]{2,}\d[A-Z0-9-]*)\b/g)) {
    const code = m[1];
    if (GENERIC_UPPER.has(code) || /^[A-Z]{2}\d$/.test(code)) continue;
    add(code, 'code');
  }

  // 6. Hyphenated slugs (dsvg-trace, extension-smoke)
  for (const m of raw.matchAll(/\b([A-Za-z0-9]+(?:-[A-Za-z0-9]+)+)\b/g)) {
    const t = m[1];
    if (/^\d{4}-\d{2}-\d{2}$/.test(t) || GENERIC_HYPHEN.has(t.toLowerCase()) || GENERIC_SERIES_SLUG_RE.test(t)) continue;
    add(t, 'slug');
  }

  // 7. Backticked names
  for (const m of raw.matchAll(/`([A-Za-z0-9][A-Za-z0-9._/-]{2,})`/g)) {
    if (!WAIT_FILLER.has(m[1].toLowerCase())) add(m[1], 'name');
  }

  return out;
}

function textMatchesTarget(text, target) {
  const s = String(text || '');
  if (!s) return false;
  if (target.kind === 'commit') {
    const needle = target.token.toLowerCase();
    for (const m of s.matchAll(/\b[0-9a-f]{7,40}\b/gi)) {
      const h = m[0].toLowerCase();
      if (h.startsWith(needle) || needle.startsWith(h)) {
        const before = s.slice(Math.max(0, m.index - 10), m.index);
        if (/\bbase\s+$/i.test(before)) continue;
        return true;
      }
    }
    return false;
  }
  const re = new RegExp(`(?:^|[^A-Za-z0-9])${escRegex(target.token)}(?=$|[^A-Za-z0-9])`, 'i');
  return re.test(s);
}

export function findNextDoneEvent(w, cfg, nowZ, logs) {
  if (!w?.next || CLOSED_STATUSES.has(w.status)) return null;
  const targets = extractNextTargets(w.next, cfg);
  if (!targets.length) return null;
  const itemMs = latestItemTimestamp(w, nowZ, cfg)?.epochMs || 0;

  for (const row of logs.landed) {
    if (itemMs && row.epochMs && row.epochMs <= itemMs) continue;
    for (const target of targets) {
      const hay = target.kind === 'slug' ? `${row.title} ${row.proof}` : row.text;
      if (textMatchesTarget(hay, target)) {
        return {
          token: target.token,
          verb: 'landed',
          when: formatEventTime(row.stamp, nowZ),
          source: 'LANDED log',
          stamp: row.stamp,
        };
      }
    }
  }

  for (const ev of logs.activity) {
    if (itemMs && ev.epochMs && ev.epochMs <= itemMs) continue;
    for (const target of targets) {
      if (textMatchesTarget(ev.text, target)) {
        return {
          token: target.token,
          verb: ev.verb,
          when: formatEventTime(ev.stamp, nowZ),
          source: 'ACTIVITY log',
          stamp: ev.stamp,
        };
      }
    }
  }

  return null;
}

export function newestItemNote(w) {
  const raw = String(w.rawBody ?? w.body ?? '').replace(/\r\n/g, '\n');
  const [beforeLog = '', logPart = ''] = raw.split(/^## Log\b.*$/m);
  const logEntries = [];
  for (const line of logPart.split('\n')) {
    if (/^- /.test(line)) logEntries.push(line.slice(2).trim());
    else if (logEntries.length && /^\s+\S/.test(line)) logEntries[logEntries.length - 1] += ' ' + line.trim();
  }
  const prose = beforeLog.replace(/\s+/g, ' ').trim();
  let note = logEntries.length ? logEntries.at(-1).replace(/\s+/g, ' ').trim() : prose;
  if (logEntries.length === 1 && /^\d{4}-\d{2}-\d{2}[^:]*:\s*Opened\s*\(/i.test(note) && prose) {
    note = prose;
  }
  if (w.agent_note && !note.includes(w.agent_note)) {
    note = note ? `${note} | agent note: ${w.agent_note}` : `agent note: ${w.agent_note}`;
  }
  return note;
}

export function isWaitingOnPerson(w, cfg = null) {
  if (!w || CLOSED_STATUSES.has(w.status)) return false;
  const group = laneGroup(w);
  if (group === 'parked' || group === 'idea') return false;
  if (w.question) return true;
  const st = String(w.status || '').trim().toLowerCase();
  if (st === 'waiting on the owner' || st === 'waiting on the person') return true;
  if ((w.tags || []).some(t => String(t).toLowerCase() === 'owner')) return true;
  const people = new Set([
    'owner', 'the owner', 'person', 'the person',
    ...(Array.isArray(cfg?.raw?.holders?.people) ? cfg.raw.holders.people : []),
    ...(cfg?.person?.name ? [cfg.person.name] : []),
  ].map(s => String(s).trim().toLowerCase()));
  if (w.holder && people.has(String(w.holder).trim().toLowerCase())) return true;
  if (/\bwait(?:s|ing)?\s+(?:on|for)\s+(?:the\s+)?(?:person|owner)\b/i.test(w.next || '')) return true;
  return false;
}

export function workItemAgeState(w, cfg, nowZ) {
  const ts = latestItemTimestamp(w, nowZ, cfg);
  const ageMs = ts ? Math.max(0, nowZ.epochMs - ts.epochMs) : null;
  const ageStr = ageMs !== null ? `${formatAge(ageMs)} ago` : 'no time';
  const group = laneGroup(w);
  const active = !CLOSED_STATUSES.has(w.status) && group !== 'parked' && group !== 'idea';
  const dueTs = w.due ? parseTimestamp(w.due, nowZ.offsetMs, cfg.timezone) : null;
  const pastDue = Boolean(active && dueTs && dueTs.epochMs < nowZ.epochMs);
  const stale = Boolean(active && (pastDue || (ageMs !== null && ageMs > BRIEF_STALE_MS)));
  return {ts, ageMs, ageStr, pastDue, stale};
}

export function prepareBriefWork(root, cfg, {query = '', matches = null, ranked, shown, now, wordsData = null}) {
  // Never let exact-match filtering on multi-word queries starve live work items that match the query's main topic.
  if (Array.isArray(shown) && Array.isArray(matches) && !shown.some(c => c.kind === 'work')) {
    const rescued = matches
      .filter(m => m.candidate.kind === 'work' && !CLOSED_STATUSES.has(m.candidate.status) && (m.matched >= 2 || m.score >= 4))
      .sort((a, b) => b.matched - a.matched || b.score - a.score || (b.candidate.updated || '').localeCompare(a.candidate.updated || ''))
      .slice(0, 5)
      .map(m => m.candidate);
    for (const w of rescued) if (!shown.some(c => c.kind === 'work' && c.id === w.id)) shown.push(w);
  }
  const pool = shown || (ranked || []).map(m => m.candidate);
  const workCandidates = pool.filter(c => c.kind === 'work');
  const logs = workCandidates.length ? loadBriefLogs(root, cfg, now) : {landed: [], activity: []};
  const doneHits = new Map();
  for (const w of workCandidates) {
    const hit = findNextDoneEvent(w, cfg, now, logs);
    if (hit) doneHits.set(w.id, hit);
  }
  const waiting = workCandidates
    .filter(w => isWaitingOnPerson(w, cfg))
    .sort((a, b) => (stampMs(a.asked || a.updated, cfg, now) || Infinity) - (stampMs(b.asked || b.updated, cfg, now) || Infinity) || a.id.localeCompare(b.id));

  const actionable = workCandidates
    .filter(w => {
      if (CLOSED_STATUSES.has(w.status)) return false;
      const g = laneGroup(w);
      if (g === 'parked' || g === 'idea') return false;
      if (isWaitingOnPerson(w, cfg)) return false;
      if (String(w.status || '').toLowerCase() === 'blocked' && !doneHits.has(w.id)) return false;
      return true;
    })
    .sort((a, b) => (latestItemTimestamp(a, now, cfg)?.epochMs ?? Infinity) - (latestItemTimestamp(b, now, cfg)?.epochMs ?? Infinity) || a.id.localeCompare(b.id));

  const unheld = query ? matchingOrders(root, cfg, query, {wordsData, now, limit: 3}) : [];
  return {cfg, now, workCandidates, doneHits, waiting, unheld, doNext: actionable[0] || null};
}

export function formatUnheldOrderLines(ctx) {
  if (!ctx?.unheld?.length) return [];
  return [
    `ORDERS NOBODY HOLDS ON THIS (${ctx.unheld.length}; hold with item open|update --words <cite>, decide --words <cite>, or note <cite>):`,
    ...ctx.unheld.map(orderLine),
  ];
}

export function formatWaitingLines(ctx) {
  if (!ctx?.waiting?.length) return [];
  const {cfg, now, waiting} = ctx;
  const out = [`WAITING ON THE PERSON (${waiting.length}):`];
  for (const w of waiting) {
    if (w.question) {
      const optsPart = w.options?.length ? ` [options: ${w.options.join(' | ')}]` : '';
      out.push(`- ${w.question}${optsPart} (asked ${formatEventTime(w.asked || w.updated, now)}) [${w.id}]`);
    } else {
      const nextPart = w.next ? ` — ${w.next}` : '';
      out.push(`- ${w.title}${nextPart} (waiting since ${formatEventTime(w.updated, now)}) [${w.id}]`);
    }
  }
  return out;
}

export function formatBriefWorkLines(w, {full = false, ctx}) {
  const {cfg, now, doneHits} = ctx;
  const {ageStr, pastDue, stale} = workItemAgeState(w, cfg, now);
  const doneHit = doneHits.get(w.id);
  const note = newestItemNote(w);
  const duePart = w.due ? `, due ${shortStamp(w.due)}${pastDue ? ' OVERDUE' : ''}` : '';
  const heading = `[${w.label}] ${w.id}${w.date ? ` (${w.date})` : ''}: ${w.title}${w.holder ? ` [${w.holder}]` : ''}${full && w.file ? ` — ${w.file}` : ''}`;
  const doneFlag = doneHit
    ? ` — next names ${doneHit.token}, which ${doneHit.verb} ${doneHit.when} (${doneHit.source}): this item's next is done`
    : '';
  const nextLine = `  next: ${w.next || '(none)'}${doneFlag}`;
  const noteLine = `  note: ${note || '(none)'} | ${ageStr}${duePart}${stale ? ' STALE' : ''}`;
  const lines = [heading, nextLine, noteLine];
  if (full && w.rawBody?.trim()) {
    const extra = w.rawBody.trim().split('\n').map(l => `  ${l}`);
    lines.push(...extra);
  }
  return lines;
}

export function formatDoNextLine(ctx) {
  const w = ctx?.doNext;
  if (!w) return '';
  const {cfg, now, doneHits} = ctx;
  const {ageStr, stale} = workItemAgeState(w, cfg, now);
  const doneHit = doneHits.get(w.id);
  const nextPart = w.next ? ` | next: ${w.next}` : '';
  const donePart = doneHit ? ` (next done: ${doneHit.token} ${doneHit.verb} ${doneHit.when})` : '';
  return `DO NEXT: ${w.id} — ${w.title}${nextPart}${donePart} (${ageStr}${stale ? ' STALE' : ''})`;
}

export function briefWorkHooks() {
  return {
    prepareBrief: (root, cfg, info) => prepareBriefWork(root, cfg, info),
    beforeDecided: ctx => {
      for (const line of formatUnheldOrderLines(ctx)) console.log(line);
      for (const line of formatWaitingLines(ctx)) console.log(line);
    },
    formatWork: (w, opts) => {
      for (const line of formatBriefWorkLines(w, opts)) console.log(line);
    },
    afterBrief: ctx => {
      const line = formatDoNextLine(ctx);
      if (line) console.log(line);
    },
  };
}
