import {spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {appendFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {basename, dirname, join, relative, resolve, sep} from 'node:path';
import {inflateRawSync} from 'node:zlib';
import {
  CLOSED_STATUSES, COMMON, RULE_STOP, cleanBranchRef, clip, detectDraftKind, escRegex, fail,
  findRecord, gitOut, gitTry, hasGitRemote, latestItemTimestamp, loadDecisions, loadProcedures,
  loadWork, nowInZone, optionBody, optionText, parseFrontMatter, parseTimestamp, posix,
  printProcedure, readMyLane, readRecords, redactKeys, settledKeys, shortStamp, slugify,
  standingWords, touches, withRecordsLock, writeFileAtomic, writeItem,
} from './core.mjs';
import {isPidAlive, loadRuns, packetCodeOf, parseRunOutput, runsDir, upsertRunRecord} from './watch.mjs';


export const PACKET_LAUNCH_DELAY_MS = 5 * 60 * 1000;
export const PACKET_RETURN_WINDOW_MS = 6 * 3600 * 1000;

export function inspectFindingsSection(body, workById) {
  if (!body) return null;
  const lines = String(body).replace(/\r\n/g, '\n').split('\n');
  const headIdx = lines.findIndex(l => /^(?:#{1,6}\s+Findings\b.*|(?:\*\*|__)?Findings(?:\*\*|__)?\s*:)$/i.test(l.trim()));
  if (headIdx < 0) return null;
  const items = [];
  for (let i = headIdx + 1; i < lines.length; i++) {
    const line = lines[i];
    if (/^#{1,6}\s+\S/.test(line)) break;
    const m = /^\s*[-*]\s*\[([ xX])\]\s+(.*)$/.exec(line);
    if (!m) continue;
    const checked = m[1].toLowerCase() === 'x', text = m[2].trim();
    const hasBuilt = /\bbuilt(?::|\s+in|\s+on|\s+at)?\s+\S+/i.test(text);
    const hasDeclined = /\bdeclined\s*:\s*\S+/i.test(text);
    let hasItem = false;
    if (workById) for (const tok of text.matchAll(/[a-z0-9][a-z0-9-]*/gi)) if (workById.has(tok[0].toLowerCase()) || workById.has(tok[0])) { hasItem = true; break; }
    const valid = checked && (hasBuilt || hasDeclined || hasItem);
    items.push({checked, valid, invalidTick: checked && !valid, text});
  }
  return {total: items.length, openCount: items.length === 0 ? 1 : items.filter(f => !f.valid).length, items};
}

export function keepAssessed(root, cfg, texts) {
  const inputs = Array.isArray(cfg.raw?.inputs) ? cfg.raw.inputs.filter(i => i && (typeof i === 'string' || i.dir)) : [];
  const found = new Set();
  for (const input of inputs) {
    const dir = String(input.dir || input).replace(/\/+$/, ''), re = new RegExp(escRegex(dir) + '/([A-Za-z0-9._-]+)', 'g');
    for (const t of texts) for (const m of t.matchAll(re)) found.add(`${dir}/${m[1]}`);
  }
  if (!found.size) return;
  withRecordsLock(root, () => {
    const path = join(root, cfg.recordsDir, 'assessed.txt');
    const have = existsSync(path) ? new Set(readFileSync(path, 'utf8').split('\n').map(l => l.trim()).filter(Boolean)) : new Set();
    for (const f of found) have.add(f);
    writeFileAtomic(path, [...have].sort().join('\n') + '\n');
  });
}

export function checkPacketInputs(root, cfg, now, allRecordTexts, workById, gitState) {
  const inputs = Array.isArray(cfg.raw?.inputs) ? cfg.raw.inputs.filter(i => i && (typeof i === 'string' || i.dir)) : [];
  if (!inputs.length) return [];
  const out = [], days = Number(cfg.raw?.inputsWithinDays ?? 3);
  const dayNumber = s => Date.UTC(Number(s.slice(0, 4)), Number(s.slice(4, 6)) - 1, Number(s.slice(6, 8))) / 86400000;
  const today = dayNumber(now.compactDate), gitInputNames = new Map();
  if (gitState?.isRepo) {
    const dirs = inputs.map(i => `${String(i.dir || i).replace(/\/+$/, '')}/`);
    for (const line of gitOut(root, ['ls-tree', '--name-only', 'HEAD', '--', ...dirs], 10000).split('\n')) {
      const clean = line.trim(), idx = clean.lastIndexOf('/');
      if (idx > 0) { const dKey = clean.slice(0, idx); if (!gitInputNames.has(dKey)) gitInputNames.set(dKey, new Set()); gitInputNames.get(dKey).add(clean.slice(idx + 1)); }
    }
  }
  const assessedPath = join(root, cfg.recordsDir, 'assessed.txt');
  const assessed = existsSync(assessedPath) ? new Set(readFileSync(assessedPath, 'utf8').split('\n').map(l => l.trim()).filter(Boolean)) : new Set();
  for (const input of inputs) {
    const dir = String(input.dir || input).replace(/\/+$/, ''), label = input.label || 'input';
    const names = new Set([...(gitInputNames.get(dir) || [])].filter(n => !assessed.has(`${dir}/${n}`)));
    if (existsSync(join(root, dir))) for (const d of readdirSync(join(root, dir), {withFileTypes: true})) if (d.isDirectory()) names.add(d.name);
    for (const name of [...names].sort()) {
      if (assessed.has(`${dir}/${name}`)) continue;
      const m = /(20\d{6})(?!.*20\d{6})/.exec(name);
      if (!m || today - dayNumber(m[1]) > days) continue;
      const epochMs = dayNumber(m[1]) * 86400000;
      const citing = allRecordTexts.filter(r => r.kind === 'work' && r.fullText.includes(name));
      if (!citing.length) { out.push({kind: 'unassessed', epochMs, returnPath: `${dir}/${name}`, text: `unassessed ${label}: ${dir}/${name}: recollector item open "<title>" --note "from ${dir}/${name}"`}); continue; }
      const withFindings = citing.map(c => ({...c, findings: inspectFindingsSection(c.record.body || parseFrontMatter(c.fullText).body, workById)})).filter(c => c.findings !== null);
      if (withFindings.length) {
        const incomplete = withFindings.find(c => c.findings.openCount > 0);
        if (incomplete && !withFindings.some(c => c.findings.openCount === 0 && c.findings.total > 0)) {
          const f = incomplete.findings, detail = f.total === 0 ? 'empty Findings list' : `${f.openCount}/${f.total} finding(s) unticked`;
          out.push({kind: 'unassessed', epochMs, citingRecord: incomplete.record, citingKind: incomplete.kind, returnPath: `${dir}/${name}`, text: `open ${label}: ${dir}/${name} (${detail} in ${incomplete.record.id}): recollector item update ${incomplete.record.id} --body -`});
        }
      }
    }
  }
  return out;
}

export function cmdSettled(root, cfg, flags, rest = []) {
  const decisions = readRecords(root, cfg, 'decisions').items, wordsData = readRecords(root, cfg, 'words');
  const facts = standingWords(root, cfg, decisions, wordsData);
  const check = flags.check === true && rest[0] ? rest[0] : flags.check;
  if (check === undefined) {
    const fundamentals = readRecords(root, cfg, 'fundamentals');
    if (fundamentals.length) { console.log('FUNDAMENTALS (this project):'); fundamentals.forEach((line, i) => console.log(`${i + 1}. ${line}`)); }
    console.log('SETTLED (state as facts, never doubt):');
    if (!facts.length) console.log('  (none: settle one with decide "<the fact>" --words <cite> --pin)');
    for (const f of facts) console.log(`- ${f.title}`);
    return;
  }
  const text = check === true || check === '-' ? readFileSync(0, 'utf8') : readFileSync(resolve(root, check), 'utf8');
  const keyed = facts.map(f => ({f, keys: settledKeys(f.title)}));
  let hits = 0;
  text.split('\n').forEach((line, i) => {
    const have = new Set(settledKeys(line));
    for (const {f, keys} of keyed) if (touches(keys, have)) { hits++; console.log(`line ${i + 1} touches settled "${f.title}": ${clip(line.trim(), 140)}`); }
  });
  console.log(hits ? `${hits} line(s) touch settled facts: state each as settled or drop it, never relay a doubt.` : 'no line touches a settled fact.');
}

export function buildPacket(root, cfg, {name, title = '', product = '', body = '', base = '', outFile = '', holder = 'outside-worker', lane = '', procedureId = '', openItem = true, job = ''} = {}) {
  if (!name) fail('packet name is required');
  const fundamentals = readRecords(root, cfg, 'fundamentals'), decisions = readRecords(root, cfg, 'decisions').items, wordsData = readRecords(root, cfg, 'words');
  const facts = standingWords(root, cfg, decisions, wordsData), parts = [`# Packet ${name}`];
  if (base) parts.push('', `Base: ${base}`);
  if (fundamentals.length) parts.push('', 'FUNDAMENTALS (this project):', ...fundamentals.map((l, i) => `${i + 1}. ${l}`));
  if (facts.length) parts.push('', 'SETTLED (state as facts, never doubt):', ...facts.map(f => `- ${f.title}`));
  if (product) {
    const spec = readRecords(root, cfg, 'specs', {product, wordsData, decisions});
    if (spec.rules.length || spec.tagged.length) parts.push('', `## Spec: ${spec.id}`, ...spec.rules, ...spec.tagged);
  }
  if (procedureId) { const procText = printProcedure(procedureId, root, cfg); if (procText) parts.push('', '## Procedure', '', procText); }
  if (body) parts.push('', '## Do', '', body.trim());
  const content = parts.join('\n') + '\n';
  if (outFile) writeFileAtomic(resolve(root, outFile), content);
  const item = openItem ? writeItem(root, cfg, 'open', {
    title: title || `Packet ${name}`, status: 'running', holder, lane: lane || undefined,
    tags: ['packet', name.toLowerCase(), ...(job ? [`job:${job}`] : [])], next: `Sent${base ? ` on ${base}` : ''}; waiting for return`,
  }) : null;
  return {name, content, outFile: outFile ? resolve(root, outFile) : '', item};
}

export function fileReturn(root, cfg, {name, itemId = '', summary = '', findings = '', proof, done = false} = {}) {
  if (!name && !itemId) fail('packet name or --item <id> is required');
  const work = readRecords(root, cfg, 'work'), needle = String(name || '').toLowerCase();
  const target = itemId ? work.byId.get(itemId) : work.items.find(w => w.tags.some(t => t.toLowerCase() === needle) || w.title.toLowerCase().includes(needle));
  if (!target) fail(`no open packet work item found for "${itemId || name}"`);
  const findingsCheck = findings ? inspectFindingsSection(findings, work.byId) : null;
  if (findingsCheck && findingsCheck.openCount > 0) fail(`return findings incomplete: ${findingsCheck.openCount}/${findingsCheck.total} finding(s) need built <where>, an item id, or declined: <reason>`);
  const result = writeItem(root, cfg, done ? 'done' : 'update', {
    id: target.id, next: summary || `Return filed for ${name || target.id}`, outcome: done ? (summary || `Return filed for ${name || target.id}`) : undefined,
    proof, note: `Return filed${name ? ` (${name})` : ''}${summary ? `: ${summary}` : ''}`, body: findings || undefined, onClose: keepAssessed,
  });
  return {itemId: target.id, findingsCheck, result};
}

export function wordWriteTimes(wordsData, cfg, nowZ, {minDate = ''} = {}) {
  const all = wordsData?.allEntries || [];
  if (!minDate) {
    const key = `${cfg.timezone || 'UTC'}:${all.length}`;
    if (wordsData?._writeTimes?.key === key) return wordsData._writeTimes.times;
  }
  const out = [];
  for (const w of all) {
    if (!w.time || (minDate && w.date && w.date < minDate)) continue;
    const ts = parseTimestamp(w.time, nowZ.offsetMs, cfg.timezone);
    if (ts?.hasTime) out.push(ts.epochMs);
  }
  out.sort((a, b) => a - b);
  if (!minDate && wordsData) wordsData._writeTimes = {key: `${cfg.timezone || 'UTC'}:${all.length}`, times: out};
  return out;
}

export function isSentPacket(w) {
  if (!w) return false;
  const st = (w.status || '').toLowerCase();
  if (CLOSED_STATUSES.has(w.status) || st === 'parked' || st === 'idea' || st === 'returned') return false;
  if (!((w.tags || []).some(t => t.toLowerCase() === 'packet') || /^(?:[A-Za-z]+\s+)?packet\b/i.test(w.title || ''))) return false;
  const next = (w.next || '').trim();
  if (/^(?:return(?:[- ]\d+)?|filed\b)/i.test(next)) return false;
  return Boolean(w.meta?.sent) || /^(?:re-?)?sent\b/i.test(next) || /^sent\b/i.test(st);
}

export function packetLabel(w) {
  const m = /(?:^|\b)packet\s+([A-Z0-9][A-Z0-9_-]{1,})/i.exec(w.title || '');
  return m ? m[1] : ((w.tags || []).find(t => t.toLowerCase() !== 'packet') || clip(w.title || w.id, 50));
}

export function packetLaunchState(sentMs, wordTimesMs, nowMs, {launchDelayMs = PACKET_LAUNCH_DELAY_MS, returnWindowMs = PACKET_RETURN_WINDOW_MS} = {}) {
  if (!sentMs) return {state: 'waiting', sentMs: 0, nextWordMs: null, launchMs: null, dueMs: null};
  const nextWordMs = wordTimesMs.find(t => t > sentMs) ?? null;
  if (nextWordMs === null) return {state: 'waiting', sentMs, nextWordMs: null, launchMs: null, dueMs: null};
  const launchMs = nextWordMs + launchDelayMs, dueMs = launchMs + returnWindowMs;
  return {state: nowMs < launchMs ? 'waiting' : nowMs < dueMs ? 'launched' : 'due', sentMs, nextWordMs, launchMs, dueMs};
}

export function sentPacketStatuses(root, cfg, {lane = null, now = null, wordsData = null, work = null} = {}) {
  const items = work || readRecords(root, cfg, 'work').items;
  const sent = items.filter(w => (!lane || (w.meta?.lane || '') === lane.id) && isSentPacket(w));
  if (!sent.length) return [];
  const nowZ = now ? nowInZone(cfg, now instanceof Date ? now : new Date(now)) : nowInZone(cfg);
  const wData = wordsData || readRecords(root, cfg, 'words');
  const withSent = sent.map(w => ({w, sentMs: (w.meta?.sent ? parseTimestamp(w.meta.sent, nowZ.offsetMs, cfg.timezone) : latestItemTimestamp(w, nowZ, cfg))?.epochMs ?? 0}));
  const positiveSent = withSent.map(x => x.sentMs).filter(Boolean);
  const minDate = positiveSent.length ? nowInZone(cfg, new Date(Math.min(...positiveSent) - 86400000)).dateStr : '';
  const times = wordWriteTimes(wData, cfg, nowZ, {minDate});
  const retHours = Number(cfg?.raw?.packets?.returnHours), returnWindowMs = Number.isFinite(retHours) && retHours > 0 ? retHours * 3600000 : PACKET_RETURN_WINDOW_MS;
  const order = {due: 0, launched: 1, waiting: 2};
  return withSent.map(({w, sentMs}) => ({item: w, name: packetLabel(w), ...packetLaunchState(sentMs, times, nowZ.epochMs, {returnWindowMs})}))
    .sort((a, b) => order[a.state] - order[b.state] || (a.dueMs ?? a.sentMs) - (b.dueMs ?? b.sentMs) || a.item.id.localeCompare(b.item.id));
}

export function formatPacketBoardLine(entry, cfg, {compact = false} = {}) {
  const fmt = ms => shortStamp(nowInZone(cfg, new Date(ms)).stamp), idTail = compact ? '' : ` [${entry.item.id.slice(0, 40)}]`;
  if (entry.state === 'waiting') return `- ${entry.name}: waiting for owner (${entry.launchMs ? `launches ${fmt(entry.launchMs)}` : `sent ${entry.sentMs ? fmt(entry.sentMs) : 'no time'}`})${idTail}`;
  if (entry.state === 'launched') return `- ${entry.name}: launched ${fmt(entry.launchMs)}, due back ${fmt(entry.dueMs)}${idTail}`;
  return `- ${entry.name}: due back ${fmt(entry.dueMs)} (launched ${fmt(entry.launchMs)})${idTail}`;
}

export function packetBoardLines(root, cfg, lane = null, {compact = false, level = 0, now = null, nowZ = null, wordsData = null, work = null, cache = null} = {}) {
  const laneKey = lane ? lane.id : '*';
  let list = cache?.packetsByLane?.get(laneKey);
  if (!list) {
    list = sentPacketStatuses(root, cfg, {lane, now: now || (nowZ ? new Date(nowZ.epochMs) : null), wordsData, work});
    if (cache) (cache.packetsByLane ??= new Map()).set(laneKey, list);
  }
  if (!list.length) return [];
  const max = compact ? (level >= 2 ? 2 : 3) : Infinity;
  return [`PACKETS (${list.length}):`, ...list.slice(0, max).map(e => formatPacketBoardLine(e, cfg, {compact})),
    ...(list.length > max ? [`  + ${list.length - max} more: recollector board${lane ? ` ${lane.id}` : ''}`] : [])];
}

export const defaultSharedSentPath = (root, cfg, override = '') => (override ? resolve(root, override) : cfg?.raw?.packets?.sharedSent ? resolve(root, cfg.raw.packets.sharedSent) : join(root, cfg.recordsDir, 'shared-sent.txt'));

export function parseSharedSent(text) {
  const out = [];
  for (const rawLine of String(text || '').split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const cols = line.split(/\s+/);
    if (cols.length < 4) continue;
    const [sha256, name, epochRaw, ...pktParts] = cols, num = Number(epochRaw);
    const sentMs = Number.isFinite(num) && num > 0 ? (num >= 1e12 ? num : num * 1000) : (Date.parse(epochRaw) || 0);
    if (!sentMs) continue;
    const epoch = Number.isFinite(num) && num > 0 ? (num >= 1e12 ? Math.floor(num / 1000) : Math.floor(num)) : Math.floor(sentMs / 1000);
    out.push({sha256, name, epoch, sentMs, packet: pktParts.join(' ')});
  }
  return out;
}

export function recordSharedSent(root, cfg, {sha256, name, packet, epoch = null, filePath = '', wordsData = null, now = null} = {}) {
  if (!sha256 || !name || !packet) fail('usage: recollector packets shared add <sha256> <name> <packet> [--epoch N] [--file PATH]');
  const num = epoch !== null && epoch !== undefined && epoch !== '' ? Number(epoch) : Math.floor(Date.now() / 1000);
  if (!Number.isFinite(num) || num <= 0) fail(`invalid epoch: ${epoch}`);
  const epSec = num >= 1e12 ? Math.floor(num / 1000) : Math.floor(num), path = defaultSharedSentPath(root, cfg, filePath);
  return withRecordsLock(root, () => {
    const existing = existsSync(path) ? readFileSync(path, 'utf8') : '', row = `${sha256} ${name} ${epSec} ${packet}`;
    let lines = existing ? existing.replace(/\r\n/g, '\n').split('\n').filter(Boolean) : [];
    if (lines.some(l => { const c = l.trim().split(/\s+/); return c.length >= 4 && c.slice(3).join(' ') === packet; })) {
      const nowZ = now ? nowInZone(cfg, now instanceof Date ? now : new Date(now)) : nowInZone(cfg);
      const times = wordWriteTimes(wordsData || readRecords(root, cfg, 'words'), cfg, nowZ);
      const newestWordMs = times.length ? times.at(-1) : 0;
      lines = lines.filter(l => { const p = parseSharedSent(l)[0]; return !p || p.packet !== packet || (newestWordMs > 0 && p.sentMs < newestWordMs); });
    }
    if (!lines.includes(row)) lines.push(row);
    writeFileAtomic(path, lines.join('\n') + '\n');
    return {path, sha256, name, epoch: epSec, sentMs: epSec * 1000, packet};
  });
}

export function sharedZipStatuses(root, cfg, {filePath = '', wordsData = null, now = null} = {}) {
  const path = defaultSharedSentPath(root, cfg, filePath), rawEntries = existsSync(path) ? parseSharedSent(readFileSync(path, 'utf8')) : [];
  const nowZ = now ? nowInZone(cfg, now instanceof Date ? now : new Date(now)) : nowInZone(cfg);
  const times = wordWriteTimes(wordsData || readRecords(root, cfg, 'words'), cfg, nowZ);
  const newestWordMs = times.length ? times.at(-1) : null;
  const entries = rawEntries.map(e => { const confirmedAtMs = times.find(t => t > e.sentMs) ?? null; return {...e, onMachine: confirmedAtMs !== null, confirmedAtMs}; });
  const confirmedShas = new Set(entries.filter(e => e.onMachine).map(e => e.sha256));
  return {path, newestWordMs, entries, onMachine: entries.filter(e => e.onMachine), pending: entries.filter(e => !e.onMachine && !confirmedShas.has(e.sha256))};
}

export function sharedZipAction(root, cfg, nameOrSha, {forPacket = '', filePath = '', wordsData = null, now = null} = {}) {
  const needle = String(nameOrSha || '').trim();
  if (!needle) return {state: 'attach', entry: null};
  const st = sharedZipStatuses(root, cfg, {filePath, wordsData, now});
  const confirmed = st.onMachine.find(e => e.sha256 === needle || e.name === needle);
  if (confirmed) return {state: 'on-machine', entry: confirmed};
  const pendingOther = st.pending.find(e => (e.sha256 === needle || e.name === needle) && (!forPacket || e.packet !== forPacket));
  return pendingOther ? {state: 'goes-with-other', entry: pendingOther} : {state: 'attach', entry: null};
}

export const isSharedZipOnMachine = (root, cfg, nameOrSha, opts = {}) => Boolean(String(nameOrSha || '').trim() && sharedZipStatuses(root, cfg, opts).onMachine.some(e => e.sha256 === String(nameOrSha).trim() || e.name === String(nameOrSha).trim()));

export function cmdPackets(root, cfg, flags, pos) {
  const sub = pos[0] || '';
  if (sub === 'settled') return cmdSettled(root, cfg, flags, pos.slice(1));
  if (sub === 'status') {
    const laneId = optionText(flags.lane), lines = packetBoardLines(root, cfg, laneId ? {id: laneId} : null);
    for (const line of lines.length ? lines : ['PACKETS (0): none']) console.log(line);
    return;
  }
  if (sub === 'shared') {
    const action = pos[1] || '', filePath = optionText(flags.file);
    if (action === 'add') {
      const rec = recordSharedSent(root, cfg, {sha256: pos[2], name: pos[3], packet: pos.slice(4).join(' ').trim(), epoch: flags.epoch, filePath});
      console.log(`recorded shared zip ${rec.name} (${rec.sha256.slice(0, 12)}) for ${rec.packet}`);
      return;
    }
    if (action === 'check') {
      const target = pos[2] || '', forPacket = optionText(flags.for);
      if (!target) fail('usage: recollector packets shared check <name-or-sha256> [--for PACKET] [--file PATH]');
      if (forPacket) {
        const res = sharedZipAction(root, cfg, target, {forPacket, filePath});
        if (res.state === 'on-machine') console.log(`${target}: on machine`);
        else if (res.state === 'goes-with-other') console.log(`${target}: goes with ${res.entry.packet} in this batch (do not attach twice)`);
        else { console.log(`${target}: attach (not on machine or in this batch)`); process.exitCode = 1; }
        return;
      }
      const ok = isSharedZipOnMachine(root, cfg, target, {filePath});
      console.log(ok ? `${target}: on machine` : `${target}: not confirmed on machine`);
      if (!ok) process.exitCode = 1;
      return;
    }
    const st = sharedZipStatuses(root, cfg, {filePath});
    if (!st.entries.length) { console.log('SHARED ZIPS (0): none'); return; }
    console.log(`SHARED ZIPS (${st.onMachine.length} on machine, ${st.pending.length} pending):`);
    for (const e of st.entries) console.log(`- ${e.name} [${e.sha256.slice(0, 12)}] (${e.packet}): ${e.onMachine ? 'on machine' : 'pending (waiting for owner)'}`);
    return;
  }
  if (sub === 'build') {
    const res = buildPacket(root, cfg, {
      name: pos[1] || optionText(flags.name), title: optionText(flags.title), product: optionText(flags.product),
      body: flags.body !== undefined ? optionBody(flags.body) : '', base: optionText(flags.base),
      outFile: optionText(flags.out), holder: optionText(flags.holder) || 'outside-worker',
      lane: optionText(flags.lane), procedureId: optionText(flags.procedure), openItem: flags['no-item'] !== true, job: optionText(flags.job),
    });
    if (res.outFile) console.log(`packet ${res.name} written to ${res.outFile}${res.item ? ` (item ${res.item.id})` : ''}`);
    else process.stdout.write(res.content);
    return;
  }
  if (sub === 'file') {
    const res = fileReturn(root, cfg, {
      name: pos[1] || optionText(flags.name), itemId: optionText(flags.item),
      summary: optionText(flags.summary) || optionText(flags.outcome) || pos.slice(2).join(' ').trim(),
      findings: flags.findings !== undefined ? optionBody(flags.findings) : '',
      proof: flags.proof !== undefined ? optionText(flags.proof) : undefined, done: Boolean(flags.done),
    });
    console.log(`filed return on ${res.itemId} (${res.result.closed ? res.result.newStatus : 'updated'})`);
    return;
  }
  fail('usage: recollector packets <build|file|status|shared|settled> ...');
}


const GENERIC_WORDING_TERMS = new Set(['readme', 'tagline', 'headline', 'copy', 'wording', 'exact', 'line', 'lines', 'public', 'text',
  'title', 'subtitle', 'description', 'blurb', 'use', 'must', 'say', 'says', 'keep', 'write', 'store', 'listing', 'page', 'product',
  'docs', 'doc', 'heading', 'banner', 'footer', 'header', 'button', 'label', 'message', 'phrase', 'sentence', 'quote', 'quoted',
  'verbatim', 'file', 'note', 'rule', 'privacy', 'marketing', 'changelog', 'release', 'notes', 'exact-wording']);
const PUBLIC_PATH_RE = /(?:^|\/)(?:docs\/.*\.md|welcome\.md|llms\.txt|site\/.*|.*\.html?)$/i;
const TEST_OR_INTERNAL_RE = /(?:^|\/)(?:records\/|__tests__\/|tests\/)|\.test\.[^/]+$/i;
const isZipBuffer = buf => buf.length >= 4 && buf[0] === 0x50 && buf[1] === 0x4b && (buf[2] === 0x03 || buf[2] === 0x05) && (buf[3] === 0x04 || buf[3] === 0x06);

function safeDestPath(destDir, entryName) {
  const clean = posix(entryName).replace(/^\/+/, '');
  if (!clean || clean.includes('\0') || /^[A-Za-z]:/.test(clean) || clean.split('/').some(s => s === '..')) fail(`unsafe path in archive: ${entryName}`);
  const destAbs = resolve(destDir), outAbs = resolve(destAbs, clean);
  if (outAbs !== destAbs && !outAbs.startsWith(destAbs + sep)) fail(`archive path escapes directory: ${entryName}`);
  return outAbs;
}

export function extractZip(zipPath, destDir) {
  const buf = readFileSync(zipPath), minPos = Math.max(0, buf.length - 65557);
  let eocd = -1;
  for (let i = buf.length - 22; i >= minPos; i--) if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  if (eocd < 0) fail(`not a valid zip archive: ${zipPath}`);
  const cdCount = buf.readUInt16LE(eocd + 10);
  let pos = buf.readUInt32LE(eocd + 16), unsupportedMethod = false;
  for (let i = 0; i < cdCount; i++) {
    if (pos + 46 > buf.length || buf.readUInt32LE(pos) !== 0x02014b50) fail(`corrupt zip central directory: ${zipPath}`);
    const method = buf.readUInt16LE(pos + 10), compSize = buf.readUInt32LE(pos + 20);
    const nameLen = buf.readUInt16LE(pos + 28), extraLen = buf.readUInt16LE(pos + 30), commentLen = buf.readUInt16LE(pos + 32), localOffset = buf.readUInt32LE(pos + 42);
    const name = buf.subarray(pos + 46, pos + 46 + nameLen).toString('utf8');
    pos += 46 + nameLen + extraLen + commentLen;
    const outAbs = safeDestPath(destDir, name);
    if (name.endsWith('/')) { mkdirSync(outAbs, {recursive: true}); continue; }
    if (method !== 0 && method !== 8) { unsupportedMethod = true; break; }
    if (localOffset + 30 > buf.length || buf.readUInt32LE(localOffset) !== 0x04034b50) fail(`corrupt zip local header for ${name}`);
    const dataStart = localOffset + 30 + buf.readUInt16LE(localOffset + 26) + buf.readUInt16LE(localOffset + 28);
    const compData = buf.subarray(dataStart, dataStart + compSize);
    mkdirSync(dirname(outAbs), {recursive: true});
    writeFileSync(outAbs, method === 0 ? compData : inflateRawSync(compData));
  }
  if (unsupportedMethod) {
    const r = spawnSync('unzip', ['-q', '-o', zipPath, '-d', destDir], {encoding: 'utf8', timeout: 30000});
    if (r.status !== 0) fail(`failed to unzip ${zipPath}: ${r.stderr || r.error?.message || `exit ${r.status}`}`);
  }
}

export function extractTextPatches(text, destDir) {
  const patches = [];
  let cur = null, fresh = false;
  const flush = () => { if (cur?.length) patches.push(cur.join('\n') + '\n'); cur = null; };
  for (const line of String(text || '').replace(/\r\n/g, '\n').split('\n')) {
    if (/^From [0-9a-f]{40} /.test(line)) { flush(); cur = [line]; fresh = true; continue; }
    if (/^From: /.test(line) && !fresh) { flush(); cur = [line]; fresh = false; continue; }
    if (/^(?:diff --git |--- (?:a\/|\/dev\/null))/.test(line) && !cur) { cur = [line]; fresh = false; continue; }
    fresh = false;
    if (cur && /^```/.test(line)) { flush(); continue; }
    if (cur) cur.push(line);
  }
  flush();
  return patches.map((content, idx) => { const out = join(destDir, `${String(idx + 1).padStart(4, '0')}-text.patch`); writeFileSync(out, content); return out; });
}

function walkFiles(dir) {
  if (!existsSync(dir)) return [];
  const out = [];
  for (const d of readdirSync(dir, {withFileTypes: true})) { const abs = join(dir, d.name); if (d.isDirectory()) out.push(...walkFiles(abs)); else if (d.isFile()) out.push(abs); }
  return out.sort();
}

export function patchPaths(patchFiles) {
  const paths = new Set();
  for (const f of patchFiles) {
    for (const line of readFileSync(f, 'utf8').replace(/\r\n/g, '\n').split('\n')) {
      let m = /^diff --git a\/(.+?) b\/(.+)$/.exec(line);
      if (m) { if (m[1] !== '/dev/null') paths.add(m[1].trim()); if (m[2] !== '/dev/null') paths.add(m[2].trim()); continue; }
      m = /^(?:--- a\/|\+\+\+ b\/)(.+)$/.exec(line);
      if (m) { const clean = m[1].split('\t')[0].trim(); if (clean && clean !== '/dev/null') paths.add(clean); }
    }
  }
  return [...paths].sort();
}

function validatePaths(paths, cfg) {
  if (!paths.length) fail('no file paths found in return patches');
  for (const p of paths) {
    const norm = posix(p);
    if (norm.startsWith('/') || /^[A-Za-z]:/.test(norm) || norm.split('/').some(s => s === '..' || s === '.git')) fail(`unsafe path in return patch: ${p}`);
  }
  const allowed = Array.isArray(cfg?.raw?.returns?.allowedPaths) ? cfg.raw.returns.allowedPaths.map(s => posix(String(s || ''))) : [];
  if (allowed.length) {
    const bad = paths.filter(p => !allowed.some(pref => (pref.endsWith('/') ? posix(p).startsWith(pref) : posix(p) === pref)));
    if (bad.length) fail(`paths outside allowedPaths (${allowed.join(', ')}): ${bad.join(', ')}`);
  }
}

export function findPacketItem(root, cfg, name, explicitItemId = '') {
  if (explicitItemId) { const item = findRecord(root, cfg, 'work', explicitItemId, loadWork); if (!item) fail(`work item not found: ${explicitItemId}`); return item; }
  const items = loadWork(root, cfg).items, low = String(name || '').trim().toLowerCase(), slug = slugify(name || '');
  const tokRe = new RegExp(`(?:^|[^A-Za-z0-9])${escRegex(name)}(?=$|[^A-Za-z0-9])`, 'i');
  return items.find(w => (w.tags || []).some(t => t.toLowerCase() === low || t.toLowerCase() === slug))
    || items.find(w => packetCodeOf(w).toLowerCase() === low)
    || items.find(w => w.id === slug || w.id === `packet-${slug}` || w.id.startsWith(`packet-${slug}-`))
    || items.find(w => tokRe.test(w.title || '')) || null;
}

export function extractRecordedBase(root, cfg, item, name) {
  if (item?.meta?.base) return String(item.meta.base).trim();
  for (const src of [item?.next, item?.where, item?.title, item?.body].filter(Boolean)) {
    const bm = /^Base:\s*([A-Za-z0-9._/-]+)\b/im.exec(src);
    if (bm) return bm[1].trim();
    const sm = /\b(?:sent\s+on|base(?:\s+commit)?[:=\s]+)\s*([0-9a-f]{7,40}|[A-Za-z0-9._/-]+)(?=[;\s,)]|$)/i.exec(src);
    if (sm && !/^(?:the|a|an|this|that|branch|commit)$/i.test(sm[1])) return sm[1].trim();
  }
  for (const dir of [...(cfg?.raw?.returns?.packetsDir ? [cfg.raw.returns.packetsDir] : []), join(cfg.recordsDir, 'packets')]) {
    for (const candidate of [`${name}.md`, `${slugify(name)}.md`]) {
      const p = resolve(root, dir, candidate);
      if (existsSync(p)) { const bm = /^Base:\s*([A-Za-z0-9._/-]+)\b/im.exec(readFileSync(p, 'utf8')); if (bm) return bm[1].trim(); }
    }
  }
  return '';
}

function resolveBaseCommit(root, ref, remote = 'origin') {
  const tryParse = () => gitTry(root, ['rev-parse', '--verify', '-q', `${ref}^{commit}`], 10000);
  let r = tryParse();
  if (r.ok) return r.stdout.trim();
  if (hasGitRemote(root, remote)) { gitTry(root, ['fetch', '-q', remote, ref], 30000); r = tryParse(); if (r.ok) return r.stdout.trim(); }
  fail(`base commit "${ref}" not found in repository`);
}

function applyPatchFile(wtDir, patchPath, scratchDir) {
  const first = gitTry(wtDir, ['apply', '--index', '--3way', patchPath], 30000);
  if (first.ok) return {ok: true, note: ''};
  const splitDir = join(scratchDir, 'split');
  rmSync(splitDir, {recursive: true, force: true});
  mkdirSync(splitDir, {recursive: true});
  const chunks = [];
  let cur = null;
  for (const line of readFileSync(patchPath, 'utf8').replace(/\r\n/g, '\n').split('\n')) {
    if (/^--- (?:a\/|\/dev\/null)/.test(line)) { if (cur) chunks.push(cur.join('\n') + '\n'); cur = [line]; }
    else if (cur) cur.push(line);
  }
  if (cur) chunks.push(cur.join('\n') + '\n');
  if (!chunks.length) return {ok: false, error: first.stderr.trim()};
  const chunkFiles = chunks.map((c, idx) => { const p = join(splitDir, `${String(idx + 1).padStart(3, '0')}.diff`); writeFileSync(p, c); return p; });
  for (const cf of chunkFiles) if (!gitTry(wtDir, ['apply', '--check', '--recount', cf]).ok && !gitTry(wtDir, ['apply', '--check', '--recount', '-C1', cf]).ok) return {ok: false, error: first.stderr.trim()};
  for (const cf of chunkFiles) {
    if (!gitTry(wtDir, ['apply', '--index', '--recount', cf]).ok) {
      const c1 = gitTry(wtDir, ['apply', '--index', '--recount', '-C1', cf]);
      if (!c1.ok) return {ok: false, error: c1.stderr.trim() || first.stderr.trim()};
    }
  }
  return {ok: true, note: 'applied file by file with recounted hunks'};
}

function parsePatchMetadata(patchPath, name, idx) {
  let subject = '', inBody = false;
  const bodyLines = [];
  for (const line of readFileSync(patchPath, 'utf8').replace(/\r\n/g, '\n').split('\n')) {
    if (!subject && /^Subject:\s*/.test(line)) { subject = line.replace(/^Subject:\s*(?:\[PATCH[^\]]*\]\s*)?/, '').trim(); inBody = true; continue; }
    if (inBody) { if (/^---$/.test(line) || /^diff --git /.test(line)) break; bodyLines.push(line); }
  }
  while (bodyLines.length && !bodyLines[0].trim()) bodyLines.shift();
  while (bodyLines.length && !bodyLines.at(-1).trim()) bodyLines.pop();
  return {subject: subject || `${name} patch ${idx}`, body: bodyLines.join('\n')};
}

function commitIdentity(root, cfg) {
  const cfgAuthor = cfg?.raw?.returns?.author;
  if (cfgAuthor?.name && cfgAuthor?.email) return {name: cfgAuthor.name, email: cfgAuthor.email};
  return {name: gitTry(root, ['config', 'user.name']).stdout.trim() || 'recollector', email: gitTry(root, ['config', 'user.email']).stdout.trim() || 'noreply@recollector.local'};
}

function filterChangedFiles(changedFiles, matcher) {
  if (!matcher) return changedFiles;
  const list = Array.isArray(matcher) ? matcher : [matcher];
  return changedFiles.filter(f => {
    const norm = posix(f);
    return list.some(m => { const s = String(m || '').trim(); if (!s) return false; const reM = /^\/(.+)\/([a-z]*)$/.exec(s); if (reM) { try { return new RegExp(reM[1], reM[2] || 'i').test(norm); } catch { return false; } } return norm.startsWith(posix(s)) || norm === posix(s); });
  });
}

function findChangedPackages(wtDir, files) {
  const dirs = new Set(), top = resolve(wtDir);
  for (const f of files) {
    let cur = dirname(join(wtDir, f));
    while (cur.startsWith(top)) {
      if (existsSync(join(cur, 'package.json'))) { dirs.add(posix(relative(top, cur)) || '.'); break; }
      const parent = dirname(cur);
      if (parent === cur) break;
      cur = parent;
    }
  }
  return [...dirs].sort();
}

export function runReturnChecks(wtDir, cfg, {changedFiles, baseSha, tipSha, name}) {
  const rawChecks = Array.isArray(cfg?.raw?.returns?.checks) ? cfg.raw.returns.checks : [];
  if (!rawChecks.length) return [];
  const results = [], baseEnv = {...process.env, RECOLLECTOR_TREE: wtDir, RECOLLECTOR_BASE: baseSha, RECOLLECTOR_TIP: tipSha, RECOLLECTOR_RETURN_NAME: name, RECOLLECTOR_CHANGED_FILES: changedFiles.join('\n')};
  for (let i = 0; i < rawChecks.length; i++) {
    const raw = rawChecks[i];
    const spec = typeof raw === 'string' ? {name: clip(raw, 40), cmd: raw} : {
      name: raw?.name || clip(Array.isArray(raw?.cmd || raw?.command) ? (raw.cmd || raw.command).join(' ') : String(raw?.cmd || raw?.command || `check-${i + 1}`), 40),
      cmd: raw?.cmd ?? raw?.command, cwd: raw?.cwd || '', match: raw?.match ?? raw?.paths ?? raw?.when ?? null, perPackage: Boolean(raw?.perPackage),
    };
    if (!spec.cmd) continue;
    const relevant = filterChangedFiles(changedFiles, spec.match);
    if (spec.match && !relevant.length) continue;
    const dirs = spec.perPackage ? findChangedPackages(wtDir, relevant) : [spec.cwd || '.'];
    for (const relDir of dirs) {
      const label = spec.perPackage && relDir !== '.' ? `${spec.name} (${relDir})` : spec.name;
      const runCwd = resolve(wtDir, relDir), env = {...baseEnv, RECOLLECTOR_PACKAGE_DIR: relDir};
      const res = Array.isArray(spec.cmd) ? spawnSync(spec.cmd[0], spec.cmd.slice(1), {cwd: runCwd, env, encoding: 'utf8', maxBuffer: 16 << 20, timeout: 300000})
        : spawnSync('bash', ['-c', String(spec.cmd)], {cwd: runCwd, env, encoding: 'utf8', maxBuffer: 16 << 20, timeout: 300000});
      const parsed = parseRunOutput(`${res.stdout || ''}\n${res.stderr || ''}`.trim()), exit = res.error ? 127 : (res.status ?? 1);
      results.push({name: label, ok: exit === 0, exit, summary: clip(parsed.verdicts.at(-1) || parsed.lastLine || (res.error ? res.error.message : `exit ${exit}`), 140), verdicts: parsed.verdicts});
    }
  }
  return results;
}

export function isPublicFilePath(relPath, cfg = null) {
  const norm = posix(relPath);
  if (TEST_OR_INTERNAL_RE.test(norm)) return false;
  if (detectDraftKind('', [norm]) === 'public' || PUBLIC_PATH_RE.test(norm)) return true;
  return (Array.isArray(cfg?.raw?.returns?.publicFiles) ? cfg.raw.returns.publicFiles : []).some(pat => {
    const s = String(pat || '').trim();
    if (!s) return false;
    const reM = /^\/(.+)\/([a-z]*)$/.exec(s);
    if (reM) { try { return new RegExp(reM[1], reM[2] || 'i').test(norm); } catch { return false; } }
    return norm.startsWith(posix(s)) || norm === posix(s);
  });
}

const subjectTokens = text => [...new Set((String(text || '').toLowerCase().match(/[a-z0-9][a-z0-9_-]{2,}/g) || []).filter(w => !COMMON.has(w) && !RULE_STOP.has(w) && !GENERIC_WORDING_TERMS.has(w) && !/^\d+$/.test(w)))];
const phraseInText = (phrase, hay) => { const p = String(phrase || '').trim(); return p.length >= 2 && new RegExp(`(?<![A-Za-z0-9])${escRegex(p).replace(/[-_\s]+/g, '[-_\\s]+')}(?![A-Za-z0-9])`, 'i').test(hay); };

export function extractExactWordingRules(root, cfg) {
  const decisions = loadDecisions(root, cfg).items.filter(d => d.status === 'live' && d.id !== 'charter' && !/^No:\s+/i.test(d.title));
  const specNames = new Map();
  for (const p of loadProcedures(root, cfg).items) {
    if (!p.spec) continue;
    const list = specNames.get(p.spec) || [];
    for (const n of p.names || []) if (n && !list.includes(n)) list.push(n);
    specNames.set(p.spec, list);
  }
  const rules = [];
  for (const d of decisions) {
    const lines = [], seenLine = new Set();
    const pushLine = raw => { const clean = String(raw || '').trim(); if (clean.length >= 6 && !seenLine.has(clean)) { seenLine.add(clean); lines.push(clean); } };
    for (const m of String(d.title || '').matchAll(/["“]([^"”\n]{6,})["”]/g)) pushLine(m[1]);
    const isSpecExact = d.specs.length > 0 && (/\bexact\b/i.test(d.title || '') || (d.topics || []).some(t => /^exact(?:-wording)?$/i.test(t)) || Boolean(d.meta?.exact) || /^(?:[-*]\s*)?exact\s*:/im.test(d.body || ''));
    if (isSpecExact) {
      for (const m of String(d.body || '').matchAll(/^(?:[-*]\s*)?exact\s*:\s*["“]?([^"”\n]+?)["”]?\s*$/gim)) pushLine(m[1]);
      if (!lines.length) { const qm = /^>\s*["“]([^"”\n]{6,})["”]/m.exec(d.body || ''); if (qm) pushLine(qm[1]); }
    }
    if (!lines.length) continue;
    const phrases = [...(d.specs || []).flatMap(sp => [sp, ...(specNames.get(sp) || [])]), ...(d.topics || []).filter(t => !GENERIC_WORDING_TERMS.has(t.toLowerCase()) && !COMMON.has(t.toLowerCase()))];
    const titleToks = subjectTokens(String(d.title || '').replace(/["“][^"”\n]*["”]/g, ' '));
    const readmeOnly = !phrases.length && !titleToks.length && /\breadme\b/i.test(`${d.title} ${(d.topics || []).join(' ')}`);
    for (const line of lines) rules.push({line, decisionId: d.id, decisionTitle: d.title, phrases, titleToks, readmeOnly});
  }
  return rules;
}

export function checkDecidedPublicLines(root, cfg, wtDir, changedFiles) {
  const pubFiles = changedFiles.filter(f => isPublicFilePath(f, cfg) && existsSync(join(wtDir, f)) && statSync(join(wtDir, f)).isFile());
  if (!pubFiles.length) return [];
  const rules = extractExactWordingRules(root, cfg);
  if (!rules.length) return [];
  const normWs = s => String(s || '').replace(/[\u2018\u2019]/g, "'").replace(/[\u201c\u201d]/g, '"').replace(/\s+/g, ' ').trim();
  const warnings = [];
  for (const rel of pubFiles) {
    const content = readFileSync(join(wtDir, rel), 'utf8'), normContent = normWs(content), hay = `${rel}\n${content}`;
    for (const r of rules) {
      let namesSubject = r.phrases.some(p => phraseInText(p, hay));
      if (!namesSubject && r.titleToks.length) {
        const hits = r.titleToks.filter(t => phraseInText(t, hay)).length;
        namesSubject = r.titleToks.length <= 2 ? hits === r.titleToks.length : (hits >= 2 && hits / r.titleToks.length >= 0.5);
      } else if (!namesSubject && r.readmeOnly && /^readme\b/i.test(basename(rel))) namesSubject = true;
      if (!namesSubject || content.includes(r.line) || normContent.includes(normWs(r.line))) continue;
      warnings.push({line: r.line, decisionId: r.decisionId, file: rel, message: `DECIDED LINE NOT USED: ${r.line} (${r.decisionId}) [${rel}]`});
    }
  }
  return warnings;
}

export function extractReportSections(reportText) {
  const unrun = [], worthSharing = [];
  let mode = '';
  for (const raw of String(reportText || '').replace(/\r\n/g, '\n').split('\n')) {
    const t = raw.trim();
    if (/^#{1,6}\s+/.test(t)) { mode = /^#{1,6}\s+.*(?:could not|not run|not checked|unrun|skipped)/i.test(t) ? 'unrun' : /^#{1,6}\s+.*worth sharing/i.test(t) ? 'worth' : ''; continue; }
    if (/^(?:\*\*)?worth sharing(?:\*\*)?\s*:?\s*/i.test(t)) { mode = 'worth'; const rest = t.replace(/^(?:\*\*)?worth sharing(?:\*\*)?\s*:?\s*/i, '').trim(); if (rest) worthSharing.push(clip(rest, 240)); continue; }
    if (!t) continue;
    if (mode === 'unrun' && unrun.length < 12) unrun.push(clip(t, 240));
    else if (mode === 'worth' && worthSharing.length < 12) worthSharing.push(clip(t, 240));
  }
  if (!unrun.length) for (const raw of String(reportText || '').split('\n')) { const t = raw.trim(); if (/^[-*]\s+.*\b(?:not run|not checked|NOT PROVEN|unrun)\b/i.test(t) && unrun.length < 8) unrun.push(clip(t, 240)); }
  return {unrun, worthSharing};
}

function chooseReturnBranch(root, baseBranch, tipSha, remote, push) {
  for (let k = 1; k < 100; k++) {
    const candidate = k === 1 ? baseBranch : `${baseBranch}-${k}`;
    let existing = '';
    if (push) { const ls = gitTry(root, ['ls-remote', remote, `refs/heads/${candidate}`], 15000); if (ls.ok && ls.stdout.trim()) existing = ls.stdout.trim().split(/\s+/)[0]; }
    else { const loc = gitTry(root, ['rev-parse', '--verify', '-q', `refs/heads/${candidate}`], 5000); if (loc.ok) existing = loc.stdout.trim(); }
    if (!existing || existing === tipSha) return candidate;
  }
  fail(`could not find a free return branch starting with ${baseBranch}`);
}

export function cmdReturn(root, cfg, flags, pos) {
  const inputArg = pos[0] || '', name = pos[1] || optionText(flags.name);
  if (!inputArg || !name) fail('usage: recollector return <zip|text> <name> [--base REF] [--repo PATH] [--item ID] [--worker NAME] [--branch BRANCH] [--remote REMOTE] [--no-push]');
  let inputAbs = '', stdinText = null;
  if (inputArg === '-') stdinText = readFileSync(0, 'utf8');
  else { inputAbs = [resolve(process.cwd(), inputArg), resolve(root, inputArg)].find(p => existsSync(p)) || ''; if (!inputAbs) fail(`return input not found: ${inputArg}`); }
  const remote = optionText(flags.remote) || cfg.raw?.returns?.remote || 'origin';
  const rawRepo = optionText(flags.repo) || cfg.raw?.returns?.repo || '', repoDir = rawRepo ? resolve(root, rawRepo) : root;
  const item = findPacketItem(root, cfg, name, optionText(flags.item));
  const rawBase = optionText(flags.base) || extractRecordedBase(root, cfg, item, name);
  if (!rawBase) fail(`cannot determine base commit for "${name}": record the base on the packet item or pass --base <ref>`);
  const baseSha = resolveBaseCommit(repoDir, rawBase, remote);
  const tmpDir = mkdtempSync(join(tmpdir(), 'recollector-return-')), extractDir = join(tmpDir, 'in'), wtDir = join(tmpDir, 'wt');
  mkdirSync(extractDir, {recursive: true});
  try {
    let patchFiles = [], reportText = '';
    if (stdinText !== null) { writeFileSync(join(extractDir, 'REPORT.md'), stdinText); reportText = stdinText; patchFiles = extractTextPatches(stdinText, extractDir); }
    else {
      const buf = readFileSync(inputAbs);
      if (inputAbs.toLowerCase().endsWith('.zip') || isZipBuffer(buf)) {
        extractZip(inputAbs, extractDir);
        const all = walkFiles(extractDir);
        patchFiles = all.filter(f => f.toLowerCase().endsWith('.patch'));
        if (!patchFiles.length) patchFiles = all.filter(f => f.toLowerCase().endsWith('.diff'));
        const rep = all.find(f => basename(f).toLowerCase() === 'report.md') || all.find(f => /^report.*\.md$/i.test(basename(f)));
        if (rep) reportText = readFileSync(rep, 'utf8');
      } else {
        const text = buf.toString('utf8');
        if (!/\.(?:patch|diff)$/i.test(inputAbs)) { writeFileSync(join(extractDir, 'REPORT.md'), text); reportText = text; }
        patchFiles = extractTextPatches(text, extractDir);
      }
    }
    if (!patchFiles.length) fail(`no patches found in ${inputArg}`);
    const reportBaseM = /^Base:\s*([0-9a-f]{7,40}|[A-Za-z0-9._/-]+)\b/im.exec(reportText);
    if (reportBaseM && !baseSha.startsWith(reportBaseM[1].trim().toLowerCase()) && reportBaseM[1].trim() !== rawBase) console.log(`note: report names base ${reportBaseM[1].trim()}; using recorded base ${baseSha.slice(0, 12)}`);
    const touched = patchPaths(patchFiles);
    validatePaths(touched, cfg);
    const wtAdd = gitTry(repoDir, ['worktree', 'add', '-q', '--detach', wtDir, baseSha], 30000);
    if (!wtAdd.ok) fail(`failed to create worktree at ${baseSha.slice(0, 12)}: ${wtAdd.stderr.trim()}`);
    const worker = optionText(flags.worker) || (item?.holder && !/^(?:lead|the lead|unassigned|none)$/i.test(item.holder) ? item.holder : '') || cfg.raw?.returns?.worker || 'worker';
    const id = commitIdentity(repoDir, cfg);
    let commitCount = 0;
    for (let i = 0; i < patchFiles.length; i++) {
      const p = patchFiles[i], applied = applyPatchFile(wtDir, p, tmpDir);
      if (!applied.ok) fail(`patch ${i + 1} (${basename(p)}) does not apply on ${baseSha.slice(0, 12)}: ${clip(applied.error, 200)}`);
      if (applied.note) console.log(`  ${basename(p)}: ${applied.note}`);
      const {subject, body} = parsePatchMetadata(p, name, i + 1), msgFile = join(tmpDir, `commit-${i + 1}.msg`);
      writeFileSync(msgFile, [subject, body, `Return: ${name} patch ${i + 1}, built by ${worker}`].filter(Boolean).join('\n\n') + '\n');
      const cRes = gitTry(wtDir, ['-c', `user.name=${id.name}`, '-c', `user.email=${id.email}`, 'commit', '-q', '-F', msgFile], 30000);
      if (!cRes.ok) fail(`failed to commit patch ${i + 1} (${basename(p)}): ${cRes.stderr.trim()}`);
      commitCount++;
    }
    const tipSha = gitTry(wtDir, ['rev-parse', 'HEAD'], 10000).stdout.trim();
    const diffRes = gitTry(wtDir, ['diff', '--name-only', baseSha, tipSha], 10000);
    const changedFiles = diffRes.ok ? diffRes.stdout.split('\n').map(s => s.trim()).filter(Boolean) : touched;
    const checks = runReturnChecks(wtDir, cfg, {changedFiles, baseSha, tipSha, name});
    for (const c of checks) console.log(c.ok ? `CHECK PASS ${c.name}` : `CHECK FAIL ${c.name} (exit ${c.exit}): ${c.summary}`);
    const decidedWarnings = checkDecidedPublicLines(root, cfg, wtDir, changedFiles);
    for (const w of decidedWarnings) console.log(w.message);
    const now = nowInZone(cfg), prefix = cfg.raw?.returns?.branchPrefix || 'returns';
    const baseBranch = optionText(flags.branch) || `${prefix}/${slugify(name, 48)}-return-${now.compactDate}`;
    const shouldPush = !flags['no-push'] && hasGitRemote(repoDir, remote);
    const branch = chooseReturnBranch(repoDir, baseBranch, tipSha, remote, shouldPush);
    gitTry(repoDir, ['update-ref', `refs/heads/${branch}`, tipSha], 10000);
    if (shouldPush) {
      const pushRes = gitTry(repoDir, ['push', '-q', remote, `${tipSha}:refs/heads/${branch}`], 60000);
      if (!pushRes.ok) fail(`push of ${branch} failed: ${pushRes.stderr.trim()}`);
      const verify = gitTry(repoDir, ['ls-remote', remote, `refs/heads/${branch}`], 15000);
      const remoteSha = verify.ok ? verify.stdout.trim().split(/\s+/)[0] : '';
      if (remoteSha !== tipSha) fail(`push of ${branch} did not land on ${remote}: expected ${tipSha.slice(0, 12)}, got ${remoteSha.slice(0, 12) || 'none'}`);
    }
    const failedChecks = checks.filter(c => !c.ok);
    if (item) {
      const checkPart = checks.length ? (failedChecks.length ? `CHECKS FAILED: ${failedChecks.map(c => `${c.name} (exit ${c.exit})`).join(', ')}` : `checks passed (${checks.length}/${checks.length})`) : '';
      const decidedPart = decidedWarnings.length ? `${decidedWarnings.length} decided line(s) not used` : '';
      writeItem(root, cfg, 'update', {
        id: item.id, branch, next: [`Return filed on ${branch} (${tipSha.slice(0, 12)})`, checkPart, decidedPart].filter(Boolean).join('; '),
        note: [`Return filed (${name}): ${branch} at ${tipSha.slice(0, 12)} (${commitCount} commit(s), base ${baseSha})`, ...checks.map(c => (c.ok ? `check ${c.name}: PASS` : `check ${c.name}: FAIL (exit ${c.exit}: ${c.summary})`)), ...decidedWarnings.map(w => w.message)].join(' | '),
      });
    } else console.log(`note: no open work item found for "${name}"`);
    console.log(`filed ${branch} at ${tipSha.slice(0, 12)} (${commitCount} commit(s) on ${baseSha.slice(0, 12)})`);
    if (reportText) {
      const {unrun, worthSharing} = extractReportSections(reportText);
      if (unrun.length) { console.log('not run, by the report:'); for (const l of unrun) console.log(`  ${l}`); }
      if (worthSharing.length) { console.log('worth sharing:'); for (const l of worthSharing) console.log(`  ${l}`); }
    }
  } finally {
    gitTry(repoDir, ['worktree', 'remove', '--force', wtDir], 15000);
    rmSync(tmpDir, {recursive: true, force: true});
  }
}


function normalizeLandSteps(cfg) {
  const raw = cfg?.raw?.land?.steps;
  if (!Array.isArray(raw)) return [];
  return raw.map((s, idx) => {
    if (typeof s === 'string') return {name: clip(s, 40) || `step-${idx + 1}`, cmd: s, cwd: '', stopOnFail: false, rerun: true};
    const cmd = s?.cmd ?? s?.command;
    if (!cmd) return null;
    const defName = Array.isArray(cmd) ? cmd.join(' ') : String(cmd);
    return {name: String(s.name || clip(defName, 40) || `step-${idx + 1}`).trim(), cmd, cwd: s.cwd ? String(s.cwd) : '', env: s.env && typeof s.env === 'object' ? s.env : null, stopOnFail: Boolean(s.stopOnFail), rerun: s.rerun !== false};
  }).filter(Boolean);
}

export const hashLandSteps = steps => createHash('sha256').update(JSON.stringify(steps)).digest('hex').slice(0, 16);

function landAllowedPrefixes(cfg) {
  const rec = posix(cfg.recordsDir || 'records').replace(/\/+$/, '') + '/';
  const extra = Array.isArray(cfg?.raw?.land?.allowedDiffPaths) ? cfg.raw.land.allowedDiffPaths.map(p => posix(String(p || '')).replace(/^\.\//, '')).filter(Boolean) : [];
  return [rec, ...extra];
}

export function isAllowedLandDiffPath(filePath, prefixes) {
  const norm = posix(filePath).replace(/^\.\//, '');
  return prefixes.some(pref => (pref.endsWith('/') ? norm.startsWith(pref) : norm === pref));
}

function acquireLandLock(tree) {
  let real = resolve(tree);
  try { real = realpathSync(real); } catch {}
  const lockDir = join(tmpdir(), `recollector-land-lock-${createHash('sha256').update(real).digest('hex').slice(0, 16)}`), ownerFile = join(lockDir, 'pid');
  for (let attempt = 0; attempt < 2; attempt++) {
    try { mkdirSync(lockDir); writeFileSync(ownerFile, `${process.pid}\n`); return () => { rmSync(lockDir, {recursive: true, force: true}); }; }
    catch (err) {
      if (err.code !== 'EEXIST') throw err;
      let holderPid = 0;
      try { holderPid = Number(readFileSync(ownerFile, 'utf8').trim()); } catch {}
      if (holderPid && isPidAlive(holderPid)) fail(`another land check is already running and holds ${tree} (pid ${holderPid})`);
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
    const stem = seq === 1 ? name : `${name}-${seq}`, logAbs = join(dayDir, `${stem}.log`);
    if (existsSync(logAbs)) continue;
    writeFileSync(logAbs, '', {flag: 'wx'});
    return {id: `${dateStr}/${stem}`, logAbs, logRel: posix(relative(root, logAbs))};
  }
}

function runOneStep(tree, step, logAbs, extraEnv) {
  const cwd = step.cwd ? resolve(tree, step.cwd) : tree, env = {...process.env, ...(step.env || {}), ...extraEnv};
  appendFileSync(logAbs, `== ${step.name}\n`);
  const res = Array.isArray(step.cmd) ? spawnSync(step.cmd[0], step.cmd.slice(1), {cwd, env, encoding: 'utf8', maxBuffer: 32 << 20, timeout: 7200000})
    : spawnSync('bash', ['-c', String(step.cmd)], {cwd, env, encoding: 'utf8', maxBuffer: 32 << 20, timeout: 7200000});
  const combined = `${res.stdout || ''}${res.stderr || ''}`, exit = res.error ? 127 : (res.status ?? 1);
  if (combined) appendFileSync(logAbs, combined + (combined.endsWith('\n') ? '' : '\n'));
  if (res.error) appendFileSync(logAbs, `error: ${res.error.message}\n`);
  appendFileSync(logAbs, `== ${step.name} exit=${exit}\n`);
  return {exit, ok: exit === 0, output: combined};
}

function dirtyDisallowedFiles(tree, prefixes) {
  const st = gitTry(tree, ['status', '--porcelain', '--untracked-files=no'], 10000);
  if (!st.ok) return [];
  return st.stdout.split('\n').filter(l => l.trim()).map(l => l.slice(3).trim().split(' -> ').at(-1)).filter(p => p && !isAllowedLandDiffPath(p, prefixes));
}

export function findVerifiedCheck(root, cfg, tree, headSha, stepsHash) {
  const runs = loadRuns(root, cfg).filter(r => r.kind === 'land-check' && r.passed === true && (!stepsHash || !r.stepsHash || r.stepsHash === stepsHash));
  const bySha = new Map();
  for (const r of runs) if (r.sha && !bySha.has(r.sha)) bySha.set(r.sha, r);
  if (bySha.has(headSha)) return {ok: true, checkedSha: headSha, run: bySha.get(headSha), diffPaths: []};
  const prefixes = landAllowedPrefixes(cfg), revRes = gitTry(tree, ['rev-list', '-n', '25', headSha], 10000);
  const ancestors = revRes.ok ? revRes.stdout.split('\n').map(s => s.trim()).filter(Boolean) : [];
  let closestBlocked = null;
  for (const anc of ancestors) {
    if (anc === headSha || !bySha.has(anc)) continue;
    const diffRes = gitTry(tree, ['diff', '--name-only', anc, headSha], 10000);
    if (!diffRes.ok) continue;
    const files = diffRes.stdout.split('\n').map(s => s.trim()).filter(Boolean), disallowed = files.filter(f => !isAllowedLandDiffPath(f, prefixes));
    if (!disallowed.length) return {ok: true, checkedSha: anc, run: bySha.get(anc), diffPaths: files};
    closestBlocked ||= {checkedSha: anc, disallowed};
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
  const sha = headRes.stdout.trim(), sha12 = sha.slice(0, 12), stepsHash = hashLandSteps(steps);
  const branch = cleanBranchRef(optionText(flags.branch) || cfg.raw?.land?.branch || cfg.raw?.mainBranches?.[0] || 'main'), prefixes = landAllowedPrefixes(cfg);
  const releaseLock = acquireLandLock(tree);
  try {
    if (!flags.force && !dirtyDisallowedFiles(tree, prefixes).length) {
      const prev = loadRuns(root, cfg).find(r => r.kind === 'land-check' && r.sha === sha && r.stepsHash === stepsHash && r.passed === true);
      if (prev) { for (const v of prev.verdicts || []) console.log(v); console.log(`ALREADY CHECKED ${sha12}: PASS (use --force to rerun)`); return; }
    }
    const startNow = nowInZone(cfg), runName = `land-check-${sha12}`, lane = optionText(flags.lane) || process.env.RECOLLECTOR_LANE || readMyLane(root) || '';
    const saveRec = (alloc, extra) => withRecordsLock(root, () => upsertRunRecord(root, cfg, startNow.dateStr, {
      id: alloc.id, name: runName, kind: 'land-check', date: startNow.dateStr, pid: process.pid, sha, tree, branch, stepsHash,
      command: `recollector land check ${tree}`, start: startNow.stamp, startMs: startNow.epochMs, log: alloc.logRel,
      ...(lane ? {lane} : {}), commits: [sha12], branches: branch ? [branch] : [], urls: [], ...extra,
    }));
    const alloc = withRecordsLock(root, () => {
      const a = allocateLandLog(root, cfg, startNow.dateStr, runName);
      saveRec(a, {status: 'started', passed: false, end: null, endMs: null, exit: null, verdicts: [], lastLine: ''});
      return a;
    });
    const stepEnv = {RECOLLECTOR_TREE: tree, RECOLLECTOR_HEAD: sha, RECOLLECTOR_BRANCH: branch}, results = [], verdicts = [];
    const voidIfMoved = phase => {
      const curSha = gitTry(tree, ['rev-parse', 'HEAD'], 10000).stdout.trim();
      if (curSha === sha) return false;
      const msg = `VOID: ${tree} moved off ${sha12} (now ${curSha.slice(0, 12)}) during ${phase}, results are void${phase === 'the run' ? ': run land check again' : ''}`;
      console.log(msg);
      const endNow = nowInZone(cfg);
      saveRec(alloc, {status: 'failed', passed: false, voided: true, end: endNow.stamp, endMs: endNow.epochMs, exit: 3, verdicts: [...verdicts, `FAULT ${msg}`], lastLine: msg});
      process.exitCode = 3;
      return true;
    };
    for (const step of steps) {
      const res = runOneStep(tree, step, alloc.logAbs, stepEnv);
      results.push({step, ...res});
      const line = res.ok ? `PASS  ${step.name}` : `FAULT ${step.name} (exit ${res.exit}, ${alloc.logRel})`;
      verdicts.push(line);
      console.log(line);
      if (!res.ok && step.stopOnFail) break;
    }
    if (voidIfMoved('the run')) return;
    const failed = results.filter(r => !r.ok);
    if (failed.length === 1 && !flags['no-rerun'] && failed[0].step.rerun !== false && !failed[0].step.stopOnFail) {
      const target = failed[0], rerunMsg = `RERUN ${target.step.name} (lone failing step, rerunning alone before blaming)`;
      console.log(rerunMsg);
      appendFileSync(alloc.logAbs, `${rerunMsg}\n`);
      const retry = runOneStep(tree, target.step, alloc.logAbs, stepEnv);
      if (voidIfMoved('rerun')) return;
      if (retry.ok) { target.ok = true; target.exit = 0; target.retried = true; verdicts.push(`PASS  ${target.step.name} (passed on lone rerun)`); console.log(verdicts.at(-1)); }
      else { verdicts.push(`FAULT ${target.step.name} (failed again on lone rerun, exit ${retry.exit}, ${alloc.logRel})`); console.log(verdicts.at(-1)); }
    }
    const stillFailed = results.filter(r => !r.ok), allPassed = !stillFailed.length;
    const summaryLine = `check of ${sha12}: ${allPassed ? 'ALL PASS' : `FAULTS (${stillFailed.map(r => r.step.name).join(', ')})`}`;
    console.log(summaryLine);
    const endNow = nowInZone(cfg);
    saveRec(alloc, {status: allPassed ? 'passed' : 'failed', passed: allPassed, end: endNow.stamp, endMs: endNow.epochMs, exit: allPassed ? 0 : 1, verdicts: verdicts.map(redactKeys), lastLine: redactKeys(summaryLine)});
    if (!allPassed) process.exitCode = 1;
  } finally { releaseLock(); }
}

export function cmdLandPush(root, cfg, flags, tree) {
  const headRes = gitTry(tree, ['rev-parse', 'HEAD'], 10000);
  if (!headRes.ok) fail(`not a git working tree: ${tree}`);
  const sha = headRes.stdout.trim(), sha12 = sha.slice(0, 12), steps = normalizeLandSteps(cfg), stepsHash = steps.length ? hashLandSteps(steps) : '';
  const branch = cleanBranchRef(optionText(flags.branch) || cfg.raw?.land?.branch || cfg.raw?.mainBranches?.[0] || 'main');
  const remote = optionText(flags.remote) || cfg.raw?.land?.remote || 'origin', prefixes = landAllowedPrefixes(cfg);
  const dirty = dirtyDisallowedFiles(tree, prefixes);
  if (dirty.length) fail(`uncommitted changes in ${tree}: ${dirty.slice(0, 8).join(', ')}`);
  const verified = findVerifiedCheck(root, cfg, tree, sha, stepsHash);
  if (!verified.ok) {
    if (verified.closestBlocked) fail(`no passing land check for ${sha12} (changed outside records/ since checked ${verified.closestBlocked.checkedSha.slice(0, 12)}: ${verified.closestBlocked.disallowed.slice(0, 8).join(', ')}): run recollector land check ${tree} first`);
    fail(`no passing land check for ${sha12}: run recollector land check ${tree} first`);
  }
  if (!hasGitRemote(tree, remote)) fail(`git remote "${remote}" is not configured in ${tree}`);
  if (!flags['no-fetch']) gitTry(tree, ['fetch', '-q', remote, `+refs/heads/${branch}:refs/remotes/${remote}/${branch}`], 30000);
  const remoteTip = gitTry(tree, ['rev-parse', '--verify', '-q', `refs/remotes/${remote}/${branch}`], 5000);
  if (remoteTip.ok && remoteTip.stdout.trim() && !gitTry(tree, ['merge-base', '--is-ancestor', remoteTip.stdout.trim(), sha], 10000).ok) {
    fail(`${branch} moved to ${remoteTip.stdout.trim().slice(0, 12)}: merge or rebase it, run land check again, then push`);
  }
  for (const raw of Array.isArray(cfg?.raw?.land?.beforePush) ? cfg.raw.land.beforePush : []) {
    const cmd = typeof raw === 'string' ? raw : (raw?.cmd ?? raw?.command);
    if (!cmd) continue;
    const r = Array.isArray(cmd) ? spawnSync(cmd[0], cmd.slice(1), {cwd: tree, encoding: 'utf8', timeout: 300000}) : spawnSync('bash', ['-c', String(cmd)], {cwd: tree, encoding: 'utf8', timeout: 300000});
    if (r.status !== 0) fail(`beforePush failed: ${clip(`${r.stdout || ''}\n${r.stderr || ''}`, 240)}`);
  }
  const startNow = nowInZone(cfg), runName = `land-push-${sha12}`, lane = optionText(flags.lane) || process.env.RECOLLECTOR_LANE || readMyLane(root) || '';
  const alloc = withRecordsLock(root, () => allocateLandLog(root, cfg, startNow.dateStr, runName));
  const pushRes = gitTry(tree, ['push', remote, `HEAD:refs/heads/${branch}`], 120000), combined = `${pushRes.stdout || ''}${pushRes.stderr || ''}`;
  if (combined) writeFileSync(alloc.logAbs, combined);
  const parsed = parseRunOutput(combined), endNow = nowInZone(cfg), ok = pushRes.ok;
  const line = ok ? `PASS  pushed ${sha12} to ${branch}` : `FAULT push to ${branch} refused (exit ${pushRes.status}): ${clip(combined, 180)}`;
  withRecordsLock(root, () => upsertRunRecord(root, cfg, startNow.dateStr, {
    id: alloc.id, name: runName, kind: 'land-push', date: startNow.dateStr, status: ok ? 'passed' : 'failed',
    pid: process.pid, sha, checkedSha: verified.checkedSha, tree, branch, command: `recollector land push ${tree}`,
    start: startNow.stamp, startMs: startNow.epochMs, end: endNow.stamp, endMs: endNow.epochMs,
    exit: ok ? 0 : (pushRes.status ?? 1), log: alloc.logRel, ...(lane ? {lane} : {}),
    verdicts: [redactKeys(line), ...parsed.verdicts], lastLine: redactKeys(line), commits: [sha12], branches: [branch], urls: parsed.urls,
  }));
  if (!ok) fail(`push of ${sha12} to ${branch} refused: ${clip(combined, 240)}`);
  if (verified.checkedSha !== sha) console.log(`checked at ${verified.checkedSha.slice(0, 12)} (differs only under records/: ${verified.diffPaths.length} file(s))`);
  console.log(line);
  console.log(`LANDED: ${branch} is ${sha12}`);
}

export function cmdLand(root, cfg, flags, pos) {
  const sub = pos[0] || '';
  if (sub !== 'check' && sub !== 'push') fail('usage: recollector land <check|push> [<tree>] [--branch BRANCH] [--remote REMOTE] [--force]');
  const tree = resolveTreeArg(root, pos[1] || '');
  return sub === 'check' ? cmdLandCheck(root, cfg, flags, tree) : cmdLandPush(root, cfg, flags, tree);
}
