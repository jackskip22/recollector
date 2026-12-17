import {keepOpen} from './jobs.mjs';
import {existsSync, readFileSync} from 'node:fs';
import {
  CLOSED_STATUSES, COMMON, clip, fail, formatAge, laneConfig, laneGroup, laneLogFile, loadWork,
  nowInZone, optionText, parseList, parseTimestamp, proofsOnBranch, shortStamp, stampMs,
  withRecordsLock, writeItem, yourMoves,
} from './core.mjs';
import {formatRunOneLine, loadRuns} from './run.mjs';
import {
  buildTagCounts, cleanBranchRef, compileTokenMatcher, itemMatchTokens, listMailEntries,
  listReturnEntries, scanGitRefs,
} from './watch.mjs';

const STALE_FLIGHT_MS = 6 * 3600000;
const STALE_WAITING_MS = 24 * 3600000;
const EVENT_PRIORITY = {landed: 0, return: 1, run: 2, branch: 3, mail: 4};

export function staleStatus(w, cfg, nowZ) {
  const ms = stampMs(w.updated, cfg, nowZ);
  const ageMs = ms ? Math.max(0, nowZ.epochMs - ms) : 0;
  const group = laneGroup(w);
  const dueTs = w.due ? parseTimestamp(w.due, nowZ.offsetMs, cfg.timezone) : null;
  const pastDue = Boolean(dueTs && dueTs.epochMs < nowZ.epochMs && !['parked', 'idea'].includes(group));
  const stale = pastDue || Boolean(ms && (group === 'flight' || group === 'waiting') && ageMs > (group === 'waiting' ? STALE_WAITING_MS : STALE_FLIGHT_MS));
  return {stale, pastDue, updatedMs: ms, ageMs, group};
}

const GENERIC_TITLE_WORDS = new Set([
  'lane', 'neon', 'carbon', 'packet', 'effort', 'matched', 'look', 'larger', 'smaller', 'never', 'every',
  'test', 'tests', 'root', 'base', 'build', 'built', 'check', 'checks', 'return', 'returns', 'land',
  'landed', 'commit', 'branch', 'file', 'files', 'work', 'item', 'items', 'pass', 'passes', 'fixed',
  'ruling', 'word', 'words', 'open', 'close', 'closed', 'done', 'ready', 'move', 'moved', 'other',
  'account', 'host', 'hosts', 'lead', 'sync', 'plan', 'code', 'package',
]);

function titleWords(title) {
  return [...new Set((String(title || '').toLowerCase().match(/[a-z0-9][a-z0-9_-]{3,}/g) || []).filter(w => !COMMON.has(w) && !GENERIC_TITLE_WORDS.has(w)))];
}

function buildItemMatcher(w, cfg, tagCounts = null) {
  const tokens = itemMatchTokens(w, cfg, {includeHolder: false, tagCounts});
  const strongOnly = tokens.filter(t => t !== w.id);
  const matchToken = compileTokenMatcher(tokens);
  const fallbackWords = strongOnly.length === 0 ? titleWords(w.title) : [];
  return text => {
    if (matchToken(text)) return true;
    if (fallbackWords.length >= 3) {
      const low = String(text || '').toLowerCase();
      const hits = fallbackWords.filter(word => low.includes(word)).length;
      if (hits >= 3 && hits / fallbackWords.length >= 0.6) return true;
    }
    return false;
  };
}

function extractCommitProof(text) {
  const m = /\bcommit:([0-9a-f]{7,40})@([^\s,)]+)/i.exec(String(text || ''));
  return m ? {proof: `commit:${m[1].toLowerCase()}@${m[2]}`, commit: m[1].toLowerCase(), branch: m[2]} : null;
}

export function nextRemainder(oldNext) {
  const raw = String(oldNext || '').trim();
  if (!raw) return '';
  const waitThen = /^(?:(?:re-?)?sent\b[^,;-]*|wait(?:ing)?\b[^,;-]*|pending\b[^,;-]*|running\b[^,;-]*)(?:,\s*then\s+|;\s*then\s+|\s+then\s+|\s*->\s*)(.+)$/i.exec(raw);
  if (waitThen) return waitThen[1].trim();
  if (/^(?:(?:re-?)?sent\b[^;.]*[;.]\s*)?wait(?:ing)?(?:\s+for\s+(?:return|reply|result|run|build))?\.?$/i.test(raw)) return '';
  return raw;
}

function loadLandedRows(root, cfg, nowZ) {
  const file = laneLogFile(root, cfg);
  if (!existsSync(file)) return [];
  return readFileSync(file, 'utf8').split('\n').filter(Boolean).map(line => {
    const [stamp = '', lane = '', title = '', outcome = '', proof = ''] = line.split('\t');
    return {stamp, lane, title, outcome, proof, epochMs: stampMs(stamp, cfg, nowZ)};
  });
}

export function collectStaleProposals(root, cfg, lane = null) {
  const nowZ = nowInZone(cfg);
  const work = loadWork(root, cfg).items;
  const moveIds = new Set(yourMoves(work, cfg, nowZ, lane).map(w => w.id));
  const staleRows = [];
  for (const w of work) {
    if (lane && (w.meta?.lane || '') !== lane.id) continue;
    if (CLOSED_STATUSES.has(w.status) || moveIds.has(w.id)) continue;
    const st = staleStatus(w, cfg, nowZ);
    if (!st.stale || ['parked', 'idea'].includes(st.group)) continue;
    staleRows.push({item: w, ...st});
  }
  if (!staleRows.length) return [];

  const staleItems = staleRows.map(r => r.item);
  const minSinceMs = Math.min(...staleRows.map(r => r.updatedMs || 0));
  const landedRows = loadLandedRows(root, cfg, nowZ);
  const branchProofs = proofsOnBranch(root, cfg, staleItems);
  const gitRefs = scanGitRefs(root);
  const returnEntries = listReturnEntries(root, cfg, gitRefs);
  const mailEntries = listMailEntries(root, cfg, {includeDone: true, gitRefs});
  const runs = loadRuns(root, cfg, {days: 7});

  const mainBranches = new Set((Array.isArray(cfg.raw?.mainBranches) && cfg.raw.mainBranches.length ? cfg.raw.mainBranches : ['main', 'master']).map(b => cleanBranchRef(b).toLowerCase()));
  const mailBranch = cleanBranchRef(cfg.raw?.mail?.branch || cfg.mail?.branch || 'mail').toLowerCase();

  for (const m of mailEntries) {
    if (m.epochMs > minSinceMs && m._subject === undefined) m._subject = m.readSubject();
  }

  const tagCounts = buildTagCounts(work);
  return staleRows.sort((a, b) => b.ageMs - a.ageMs || a.item.id.localeCompare(b.item.id)).map(row => {
    const w = row.item;
    const sinceMs = row.updatedMs || 0;
    const matches = buildItemMatcher(w, cfg, tagCounts);
    const explicitBranches = new Set(parseList(w.meta?.branches).map(b => cleanBranchRef(b).toLowerCase()));
    const events = [];

    const landedCommits = new Set();
    for (const r of landedRows) {
      if (!(r.epochMs > sinceMs)) continue;
      if (!matches(`${r.title} ${r.outcome} ${r.proof}`)) continue;
      const cp = extractCommitProof(r.proof) || extractCommitProof(r.outcome) || extractCommitProof(r.title);
      if (cp) landedCommits.add(cp.commit.slice(0, 12));
      const detail = [r.title, r.outcome].filter(Boolean).join(': ');
      events.push({
        kind: 'landed', epochMs: r.epochMs, stamp: r.stamp,
        summary: detail || 'landed',
        proof: cp?.proof || (r.proof || '').trim(),
        commit: cp?.commit || '', branch: cp?.branch || '',
      });
    }

    const bp = branchProofs.get(w.id);
    if (bp && !landedCommits.has(bp.sha.slice(0, 12))) {
      events.push({
        kind: 'landed', epochMs: nowZ.epochMs, stamp: nowZ.stamp,
        summary: `landed on ${bp.branch} (${bp.sha})`,
        proof: `commit:${bp.sha}@${bp.branch}`, commit: bp.sha, branch: bp.branch,
      });
    }

    for (const ret of returnEntries) {
      if (!(ret.epochMs > sinceMs)) continue;
      if (!matches(`${ret.name} ${ret.path} ${ret.summary}`)) continue;
      events.push({
        kind: 'return', epochMs: ret.epochMs, stamp: ret.stamp || (ret.epochMs ? nowInZone(cfg, new Date(ret.epochMs)).stamp : ''),
        summary: `return filed (${ret.name})`,
      });
    }

    for (const r of runs) {
      const rMs = r.endMs || r.startMs || 0;
      if (!(rMs > sinceMs)) continue;
      if (!matches(`${r.name} ${r.id} ${r.command || ''} ${(r.branches || []).join(' ')} ${r.lastLine || ''}`)) continue;
      events.push({
        kind: 'run', epochMs: rMs, stamp: r.end || r.start,
        summary: formatRunOneLine(r),
      });
    }

    const seenBranches = new Set();
    for (const ref of gitRefs) {
      if (!(ref.epochMs > sinceMs)) continue;
      const low = ref.shortBranch.toLowerCase();
      if (mainBranches.has(low) || low === mailBranch || /(?:^|[/-])return(?:[/-]|$)/i.test(low)) continue;
      if (seenBranches.has(low)) continue;
      if (!explicitBranches.has(low) && !matches(`${ref.shortBranch} ${ref.subject}`)) continue;
      seenBranches.add(low);
      events.push({
        kind: 'branch', epochMs: ref.epochMs, stamp: nowInZone(cfg, new Date(ref.epochMs)).stamp,
        summary: `branch ${ref.shortBranch} at ${ref.sha.slice(0, 7)}${ref.subject ? ` (${clip(ref.subject, 50)})` : ''}`,
      });
    }

    for (const m of mailEntries) {
      if (!(m.epochMs > sinceMs)) continue;
      const subj = m._subject || '';
      if (!matches(`${m.base} ${m.path} ${subj}`)) continue;
      events.push({
        kind: 'mail', epochMs: m.epochMs, stamp: nowInZone(cfg, new Date(m.epochMs)).stamp,
        summary: subj ? `mail: ${clip(subj, 70)}` : `mail: ${m.base}`,
      });
    }

    events.sort((a, b) => (b.epochMs - a.epochMs) || (EVENT_PRIORITY[a.kind] - EVENT_PRIORITY[b.kind]));

    let proposal = null;
    if (events.length) {
      const landed = events.find(e => e.kind === 'landed');
      if (landed) {
        const outcome = clip(landed.summary, 140);
        const proof = landed.proof || (landed.commit && landed.branch ? `commit:${landed.commit}@${landed.branch}` : '');
        proposal = {
          op: 'done', id: w.id, outcome, proof,
          command: `recollector item done ${w.id} --outcome ${JSON.stringify(outcome)}${proof ? ` --proof ${proof}` : ''}`,
        };
      } else {
        const top = events[0];
        const rem = nextRemainder(w.next);
        const nextText = clip(rem ? `${top.summary}, then ${rem}` : top.summary, 180);
        const clearDue = row.pastDue;
        proposal = {
          op: 'update', id: w.id, next: nextText, clearDue, note: `board sync --fix: ${top.summary}`,
          command: `recollector item update ${w.id} --next ${JSON.stringify(nextText)}${clearDue ? ' --due none' : ''}`,
        };
      }
    }

    return {...row, events, proposal};
  });
}

function resolveLaneForSync(root, cfg, flags, pos) {
  const lanes = cfg.raw?.lanes || {};
  const first = pos[0] || '';
  if (first === 'sync') {
    const second = pos[1] || optionText(flags.lane);
    if (second) return laneConfig(cfg, second, root);
    return laneConfig(cfg, '', root) || (lanes.sync ? laneConfig(cfg, 'sync', root) : null);
  }
  const explicit = first || optionText(flags.lane);
  return laneConfig(cfg, explicit, root);
}

export function cmdBoardSync(root, cfg, flags, pos, opts = {}) {
  const lane = resolveLaneForSync(root, cfg, flags, pos);
  const rows = collectStaleProposals(root, cfg, lane);

  if (flags.apply !== undefined) {
    if (flags.apply === true || !optionText(flags.apply)) {
      fail('--apply requires one or more item ids: recollector board sync --fix --apply <id>[,<id>]');
    }
    const requested = parseList(optionText(flags.apply));
    const selected = [];
    const seen = new Set();
    for (const req of requested) {
      let match = rows.find(r => r.item.id === req);
      if (!match && req.length >= 6) {
        const hits = rows.filter(r => r.item.id.startsWith(req));
        if (hits.length > 1) fail(`ambiguous id prefix "${req}": ${hits.map(h => h.item.id).join(', ')}`);
        match = hits[0];
      }
      if (!match) fail(`no STALE item matching "${req}"`);
      if (!match.proposal) fail(`${match.item.id} has NO NEWS and no proposal to apply`);
      if (!seen.has(match.item.id)) { seen.add(match.item.id); selected.push(match); }
    }

    withRecordsLock(root, () => {
      for (const row of selected) {
        const p = row.proposal;
        const kept = p.op === 'done' ? keepOpen(root, cfg, p.id, {outcome: p.outcome, proof: p.proof}) : null;
        if (kept) { for (const l of kept) console.log(l); continue; }
        if (p.op === 'done') {
          writeItem(root, cfg, 'done', {
            id: p.id, outcome: p.outcome, ...(p.proof ? {proof: p.proof} : {}), onClose: opts.onClose,
          });
          console.log(`applied done ${p.id}: ${p.outcome}${p.proof ? ` (${p.proof})` : ''}`);
        } else {
          writeItem(root, cfg, 'update', {
            id: p.id, next: p.next, ...(p.clearDue ? {due: 'none'} : {}), note: p.note,
          });
          console.log(`applied update ${p.id}: next -> ${p.next}`);
        }
      }
    });
    const remaining = collectStaleProposals(root, cfg, lane).length;
    console.log(`board sync: applied ${selected.length}, ${remaining} STALE remaining.`);
    return;
  }

  if (!rows.length) {
    console.log(`BOARD SYNC${lane ? ` (${lane.id})` : ''}: 0 STALE items.`);
    return;
  }

  console.log(`BOARD SYNC${lane ? ` (${lane.id})` : ''}: ${rows.length} STALE item(s):`);
  for (const row of rows) {
    const w = row.item;
    console.log(`\nSTALE ${w.id}: ${clip(w.title, 90)} (${formatAge(row.ageMs)} ago${w.holder ? `, holder: ${w.holder}` : ''})`);
    if (!row.events.length) {
      console.log(`  NO NEWS: ask its holder${w.holder ? ` (${w.holder})` : ''}`);
      continue;
    }
    for (const ev of row.events.slice(0, 5)) {
      console.log(`  - [${ev.kind.toUpperCase()}] ${shortStamp(ev.stamp)}: ${ev.summary}`);
    }
    if (flags.fix && row.proposal) {
      console.log(`  PROPOSE: ${row.proposal.command}`);
    }
  }
  if (flags.fix && rows.some(r => r.proposal)) {
    console.log('\nApply named proposals after reading them: recollector board sync --fix --apply <id>[,<id>]');
  }
}
