import {execFileSync} from 'node:child_process';
import {existsSync, readdirSync, readFileSync} from 'node:fs';
import {join, resolve} from 'node:path';
import {
  CLOSED_STATUSES, clip, escRegex, fail, latestItemTimestamp, nowInZone, optionBody, optionText,
  parseFrontMatter, parseTimestamp, printProcedure, readRecords, settledKeys, shortStamp,
  standingWords, touches, writeFileAtomic, writeItem,
} from '../core.mjs';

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
    if (workById) {
      for (const tok of text.matchAll(/[a-z0-9][a-z0-9-]*/gi)) {
        if (workById.has(tok[0].toLowerCase()) || workById.has(tok[0])) { hasItem = true; break; }
      }
    }
    const valid = checked && (hasBuilt || hasDeclined || hasItem);
    items.push({checked, valid, invalidTick: checked && !valid, text});
  }
  return {total: items.length, openCount: items.length === 0 ? 1 : items.filter(f => !f.valid).length, items};
}

export function keepAssessed(root, cfg, texts) {
  const inputs = Array.isArray(cfg.raw?.inputs) ? cfg.raw.inputs.filter(i => i && (typeof i === 'string' || i.dir)) : [];
  const found = new Set();
  for (const input of inputs) {
    const dir = String(input.dir || input).replace(/\/+$/, '');
    const re = new RegExp(escRegex(dir) + '/([A-Za-z0-9._-]+)', 'g');
    for (const t of texts) for (const m of t.matchAll(re)) found.add(`${dir}/${m[1]}`);
  }
  if (!found.size) return;
  const path = join(root, cfg.recordsDir, 'assessed.txt');
  const have = existsSync(path) ? new Set(readFileSync(path, 'utf8').split('\n').map(l => l.trim()).filter(Boolean)) : new Set();
  for (const f of found) have.add(f);
  writeFileAtomic(path, [...have].sort().join('\n') + '\n');
}

export function checkPacketInputs(root, cfg, now, allRecordTexts, workById, gitState) {
  const inputs = Array.isArray(cfg.raw?.inputs) ? cfg.raw.inputs.filter(i => i && (typeof i === 'string' || i.dir)) : [];
  if (!inputs.length) return [];
  const out = [], days = Number(cfg.raw?.inputsWithinDays ?? 3);
  const dayNumber = s => Date.UTC(Number(s.slice(0, 4)), Number(s.slice(4, 6)) - 1, Number(s.slice(6, 8))) / 86400000;
  const today = dayNumber(now.compactDate), gitInputNames = new Map();
  if (gitState?.isRepo) {
    const dirs = inputs.map(i => `${String(i.dir || i).replace(/\/+$/, '')}/`);
    try {
      const listed = execFileSync('git', ['-C', root, 'ls-tree', '--name-only', 'HEAD', '--', ...dirs], {encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore']});
      for (const line of listed.split('\n')) {
        const clean = line.trim();
        if (!clean) continue;
        const idx = clean.lastIndexOf('/');
        if (idx > 0) {
          const dKey = clean.slice(0, idx);
          if (!gitInputNames.has(dKey)) gitInputNames.set(dKey, new Set());
          gitInputNames.get(dKey).add(clean.slice(idx + 1));
        }
      }
    } catch {}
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
      if (!citing.length) {
        out.push({kind: 'unassessed', epochMs, returnPath: `${dir}/${name}`, text: `unassessed ${label}: ${dir}/${name}: recollector item open "<title>" --note "from ${dir}/${name}"`});
        continue;
      }
      const withFindings = citing.map(c => ({...c, findings: inspectFindingsSection(c.record.body || parseFrontMatter(c.fullText).body, workById)})).filter(c => c.findings !== null);
      if (withFindings.length) {
        const incomplete = withFindings.find(c => c.findings.openCount > 0);
        if (incomplete && !withFindings.some(c => c.findings.openCount === 0 && c.findings.total > 0)) {
          const f = incomplete.findings;
          const detail = f.total === 0 ? 'empty Findings list' : `${f.openCount}/${f.total} finding(s) unticked`;
          out.push({kind: 'unassessed', epochMs, citingRecord: incomplete.record, citingKind: incomplete.kind, returnPath: `${dir}/${name}`, text: `open ${label}: ${dir}/${name} (${detail} in ${incomplete.record.id}): recollector item update ${incomplete.record.id} --body -`});
        }
      }
    }
  }
  return out;
}

export function cmdSettled(root, cfg, flags, rest = []) {
  const decisions = readRecords(root, cfg, 'decisions').items;
  const wordsData = readRecords(root, cfg, 'words');
  const facts = standingWords(root, cfg, decisions, wordsData);
  const check = flags.check === true && rest[0] ? rest[0] : flags.check;
  if (check === undefined) {
    const fundamentals = readRecords(root, cfg, 'fundamentals');
    if (fundamentals.length) {
      console.log('FUNDAMENTALS (this project):');
      fundamentals.forEach((line, i) => console.log(`${i + 1}. ${line}`));
    }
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
    for (const {f, keys} of keyed) {
      if (touches(keys, have)) { hits++; console.log(`line ${i + 1} touches settled "${f.title}": ${clip(line.trim(), 140)}`); }
    }
  });
  console.log(hits ? `${hits} line(s) touch settled facts: state each as settled or drop it, never relay a doubt.` : 'no line touches a settled fact.');
}

export function buildPacket(root, cfg, {name, title = '', product = '', body = '', base = '', outFile = '', holder = 'outside-worker', lane = '', procedureId = '', openItem = true} = {}) {
  if (!name) fail('packet name is required');
  const fundamentals = readRecords(root, cfg, 'fundamentals');
  const decisions = readRecords(root, cfg, 'decisions').items;
  const wordsData = readRecords(root, cfg, 'words');
  const facts = standingWords(root, cfg, decisions, wordsData);
  const parts = [`# Packet ${name}`];
  if (base) parts.push('', `Base: ${base}`);
  if (fundamentals.length) parts.push('', 'FUNDAMENTALS (this project):', ...fundamentals.map((l, i) => `${i + 1}. ${l}`));
  if (facts.length) parts.push('', 'SETTLED (state as facts, never doubt):', ...facts.map(f => `- ${f.title}`));
  if (product) {
    const spec = readRecords(root, cfg, 'specs', {product, wordsData, decisions});
    if (spec.rules.length || spec.tagged.length) {
      parts.push('', `## Spec: ${spec.id}`, ...spec.rules, ...spec.tagged);
    }
  }
  if (procedureId) {
    const procText = printProcedure(procedureId, root, cfg);
    if (procText) parts.push('', '## Procedure', '', procText);
  }
  if (body) parts.push('', '## Do', '', body.trim());
  const content = parts.join('\n') + '\n';
  if (outFile) writeFileAtomic(resolve(root, outFile), content);
  let item = null;
  if (openItem) {
    item = writeItem(root, cfg, 'open', {
      title: title || `Packet ${name}`, status: 'running', holder, lane: lane || undefined,
      tags: ['packet', name.toLowerCase()], next: `Sent${base ? ` on ${base}` : ''}; waiting for return`,
    });
  }
  return {name, content, outFile: outFile ? resolve(root, outFile) : '', item};
}

export function fileReturn(root, cfg, {name, itemId = '', summary = '', findings = '', proof, done = false} = {}) {
  if (!name && !itemId) fail('packet name or --item <id> is required');
  const work = readRecords(root, cfg, 'work');
  const needle = String(name || '').toLowerCase();
  const target = itemId
    ? work.byId.get(itemId)
    : work.items.find(w => w.tags.some(t => t.toLowerCase() === needle) || w.title.toLowerCase().includes(needle));
  if (!target) fail(`no open packet work item found for "${itemId || name}"`);
  const findingsCheck = findings ? inspectFindingsSection(findings, work.byId) : null;
  if (findingsCheck && findingsCheck.openCount > 0) {
    fail(`return findings incomplete: ${findingsCheck.openCount}/${findingsCheck.total} finding(s) need built <where>, an item id, or declined: <reason>`);
  }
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
    if (!w.time) continue;
    if (minDate && w.date && w.date < minDate) continue;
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
  const isPkt = (w.tags || []).some(t => t.toLowerCase() === 'packet') || /^(?:carbon\s+)?packet\b/i.test(w.title || '');
  if (!isPkt) return false;
  const next = (w.next || '').trim();
  if (/^(?:return(?:[- ]\d+)?|filed\b)/i.test(next)) return false;
  return Boolean(w.meta?.sent) || /^(?:re-?)?sent\b/i.test(next) || /^sent\b/i.test(st);
}

export function packetLabel(w) {
  const m = /(?:^|\b)packet\s+([A-Z0-9][A-Z0-9_-]{1,})/i.exec(w.title || '');
  if (m) return m[1];
  const tag = (w.tags || []).find(t => t.toLowerCase() !== 'packet');
  return tag || clip(w.title || w.id, 50);
}

export function packetLaunchState(sentMs, wordTimesMs, nowMs, {launchDelayMs = PACKET_LAUNCH_DELAY_MS, returnWindowMs = PACKET_RETURN_WINDOW_MS} = {}) {
  if (!sentMs) return {state: 'waiting', sentMs: 0, nextWordMs: null, launchMs: null, dueMs: null};
  const nextWordMs = wordTimesMs.find(t => t > sentMs) ?? null;
  if (nextWordMs === null) return {state: 'waiting', sentMs, nextWordMs: null, launchMs: null, dueMs: null};
  const launchMs = nextWordMs + launchDelayMs;
  const dueMs = launchMs + returnWindowMs;
  if (nowMs < launchMs) return {state: 'waiting', sentMs, nextWordMs, launchMs, dueMs};
  if (nowMs < dueMs) return {state: 'launched', sentMs, nextWordMs, launchMs, dueMs};
  return {state: 'due', sentMs, nextWordMs, launchMs, dueMs};
}

export function sentPacketStatuses(root, cfg, {lane = null, now = null, wordsData = null, work = null} = {}) {
  const items = work || readRecords(root, cfg, 'work').items;
  const sent = items.filter(w => (!lane || (w.meta?.lane || '') === lane.id) && isSentPacket(w));
  if (!sent.length) return [];
  const nowZ = now ? nowInZone(cfg, now instanceof Date ? now : new Date(now)) : nowInZone(cfg);
  const wData = wordsData || readRecords(root, cfg, 'words');
  const withSent = sent.map(w => {
    const sentTs = w.meta?.sent ? parseTimestamp(w.meta.sent, nowZ.offsetMs, cfg.timezone) : latestItemTimestamp(w, nowZ, cfg);
    return {w, sentMs: sentTs?.epochMs ?? 0};
  });
  const positiveSent = withSent.map(x => x.sentMs).filter(Boolean);
  const minDate = positiveSent.length ? nowInZone(cfg, new Date(Math.min(...positiveSent) - 86400000)).dateStr : '';
  const times = wordWriteTimes(wData, cfg, nowZ, {minDate});
  const retHours = Number(cfg?.raw?.packets?.returnHours);
  const returnWindowMs = Number.isFinite(retHours) && retHours > 0 ? retHours * 3600000 : PACKET_RETURN_WINDOW_MS;
  const order = {due: 0, launched: 1, waiting: 2};
  return withSent
    .map(({w, sentMs}) => ({item: w, name: packetLabel(w), ...packetLaunchState(sentMs, times, nowZ.epochMs, {returnWindowMs})}))
    .sort((a, b) => order[a.state] - order[b.state] || (a.dueMs ?? a.sentMs) - (b.dueMs ?? b.sentMs) || a.item.id.localeCompare(b.item.id));
}

export function formatPacketBoardLine(entry, cfg, {compact = false} = {}) {
  const fmt = ms => shortStamp(nowInZone(cfg, new Date(ms)).stamp);
  const idTail = compact ? '' : ` [${entry.item.id.slice(0, 40)}]`;
  if (entry.state === 'waiting') {
    const detail = entry.launchMs ? `launches ${fmt(entry.launchMs)}` : `sent ${entry.sentMs ? fmt(entry.sentMs) : 'no time'}`;
    return `- ${entry.name}: waiting for owner (${detail})${idTail}`;
  }
  if (entry.state === 'launched') {
    return `- ${entry.name}: launched ${fmt(entry.launchMs)}, due back ${fmt(entry.dueMs)}${idTail}`;
  }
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
  const out = [`PACKETS (${list.length}):`];
  for (const entry of list.slice(0, max)) out.push(formatPacketBoardLine(entry, cfg, {compact}));
  if (list.length > max) out.push(`  + ${list.length - max} more: recollector board${lane ? ` ${lane.id}` : ''}`);
  return out;
}

export function defaultSharedSentPath(root, cfg, override = '') {
  if (override) return resolve(root, override);
  if (cfg?.raw?.packets?.sharedSent) return resolve(root, cfg.raw.packets.sharedSent);
  return join(root, cfg.recordsDir, 'shared-sent.txt');
}

export function parseSharedSent(text) {
  const out = [];
  for (const rawLine of String(text || '').split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const cols = line.split(/\s+/);
    if (cols.length < 4) continue;
    const [sha256, name, epochRaw, ...pktParts] = cols;
    const num = Number(epochRaw);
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
  const epSec = num >= 1e12 ? Math.floor(num / 1000) : Math.floor(num);
  const path = defaultSharedSentPath(root, cfg, filePath);
  const existing = existsSync(path) ? readFileSync(path, 'utf8') : '';
  const row = `${sha256} ${name} ${epSec} ${packet}`;
  let lines = existing ? existing.replace(/\r\n/g, '\n').split('\n').filter(Boolean) : [];
  // Rebuilding an unlaunched packet replaces its own unconfirmed rows logged since the person's newest word.
  const hasSamePkt = lines.some(l => { const cols = l.trim().split(/\s+/); return cols.length >= 4 && cols.slice(3).join(' ') === packet; });
  if (hasSamePkt) {
    const nowZ = now ? nowInZone(cfg, now instanceof Date ? now : new Date(now)) : nowInZone(cfg);
    const times = wordWriteTimes(wordsData || readRecords(root, cfg, 'words'), cfg, nowZ);
    const newestWordMs = times.length ? times[times.length - 1] : 0;
    lines = lines.filter(l => {
      const parsed = parseSharedSent(l)[0];
      if (!parsed || parsed.packet !== packet) return true;
      return newestWordMs > 0 && parsed.sentMs < newestWordMs;
    });
  }
  if (!lines.includes(row)) lines.push(row);
  writeFileAtomic(path, lines.join('\n') + '\n');
  return {path, sha256, name, epoch: epSec, sentMs: epSec * 1000, packet};
}

export function sharedZipStatuses(root, cfg, {filePath = '', wordsData = null, now = null} = {}) {
  const path = defaultSharedSentPath(root, cfg, filePath);
  const rawEntries = existsSync(path) ? parseSharedSent(readFileSync(path, 'utf8')) : [];
  const nowZ = now ? nowInZone(cfg, now instanceof Date ? now : new Date(now)) : nowInZone(cfg);
  const wData = wordsData || readRecords(root, cfg, 'words');
  const times = wordWriteTimes(wData, cfg, nowZ);
  const newestWordMs = times.length ? times[times.length - 1] : null;
  const entries = rawEntries.map(e => {
    const confirmedAtMs = times.find(t => t > e.sentMs) ?? null;
    return {...e, onMachine: confirmedAtMs !== null, confirmedAtMs};
  });
  const confirmedShas = new Set(entries.filter(e => e.onMachine).map(e => e.sha256));
  return {
    path,
    newestWordMs,
    entries,
    onMachine: entries.filter(e => e.onMachine),
    pending: entries.filter(e => !e.onMachine && !confirmedShas.has(e.sha256)),
  };
}

export function sharedZipAction(root, cfg, nameOrSha, {forPacket = '', filePath = '', wordsData = null, now = null} = {}) {
  const needle = String(nameOrSha || '').trim();
  if (!needle) return {state: 'attach', entry: null};
  const st = sharedZipStatuses(root, cfg, {filePath, wordsData, now});
  const confirmed = st.onMachine.find(e => e.sha256 === needle || e.name === needle);
  if (confirmed) return {state: 'on-machine', entry: confirmed};
  const pendingOther = st.pending.find(e => (e.sha256 === needle || e.name === needle) && (!forPacket || e.packet !== forPacket));
  if (pendingOther) return {state: 'goes-with-other', entry: pendingOther};
  return {state: 'attach', entry: null};
}

export function isSharedZipOnMachine(root, cfg, nameOrSha, opts = {}) {
  const needle = String(nameOrSha || '').trim();
  if (!needle) return false;
  return sharedZipStatuses(root, cfg, opts).onMachine.some(e => e.sha256 === needle || e.name === needle);
}

export function cmdPackets(root, cfg, flags, pos) {
  const sub = pos[0] || '';
  if (sub === 'settled') return cmdSettled(root, cfg, flags, pos.slice(1));
  if (sub === 'status') {
    const laneId = optionText(flags.lane);
    const lane = laneId ? {id: laneId} : null;
    const lines = packetBoardLines(root, cfg, lane);
    if (!lines.length) { console.log('PACKETS (0): none'); return; }
    for (const line of lines) console.log(line);
    return;
  }
  if (sub === 'shared') {
    const action = pos[1] || '';
    const filePath = optionText(flags.file);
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
    for (const e of st.entries) {
      console.log(`- ${e.name} [${e.sha256.slice(0, 12)}] (${e.packet}): ${e.onMachine ? 'on machine' : 'pending (waiting for owner)'}`);
    }
    return;
  }
  if (sub === 'build') {
    const name = pos[1] || optionText(flags.name);
    const res = buildPacket(root, cfg, {
      name, title: optionText(flags.title), product: optionText(flags.product),
      body: flags.body !== undefined ? optionBody(flags.body) : '', base: optionText(flags.base),
      outFile: optionText(flags.out), holder: optionText(flags.holder) || 'outside-worker',
      lane: optionText(flags.lane), procedureId: optionText(flags.procedure), openItem: flags['no-item'] !== true,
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

export const plugin = {
  name: 'packets',
  commands: {packets: cmdPackets, settled: cmdSettled},
};
