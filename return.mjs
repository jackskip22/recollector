import {spawnSync} from 'node:child_process';
import {existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {basename, dirname, join, relative, resolve, sep} from 'node:path';
import {inflateRawSync} from 'node:zlib';
import {
  COMMON, RULE_STOP, clip, detectDraftKind, escRegex, fail, findRecord, loadDecisions,
  loadProcedures, loadWork, nowInZone, optionText, posix, slugify, withRecordsLock, writeItem,
} from './core.mjs';
import {parseRunOutput} from './run.mjs';
import {gitTry, hasGitRemote, packetCodeOf} from './watch.mjs';

const GENERIC_WORDING_TERMS = new Set([
  'readme', 'tagline', 'headline', 'copy', 'wording', 'exact', 'line', 'lines', 'public', 'text',
  'title', 'subtitle', 'description', 'blurb', 'use', 'must', 'say', 'says', 'keep', 'write', 'store',
  'listing', 'page', 'product', 'docs', 'doc', 'heading', 'banner', 'footer', 'header', 'button',
  'label', 'message', 'phrase', 'sentence', 'quote', 'quoted', 'verbatim', 'file', 'note', 'rule',
  'privacy', 'marketing', 'changelog', 'release', 'notes', 'exact-wording',
]);
const PUBLIC_PATH_RE = /(?:^|\/)(?:docs\/.*\.md|welcome\.md|llms\.txt|site\/.*|.*\.html?)$/i;
const TEST_OR_INTERNAL_RE = /(?:^|\/)(?:records\/|__tests__\/|tests\/)|\.test\.[^/]+$/i;

function isZipBuffer(buf) {
  return buf.length >= 4 && buf[0] === 0x50 && buf[1] === 0x4b && (buf[2] === 0x03 || buf[2] === 0x05) && (buf[3] === 0x04 || buf[3] === 0x06);
}

function safeDestPath(destDir, entryName) {
  const clean = posix(entryName).replace(/^\/+/, '');
  if (!clean || clean.includes('\0') || /^[A-Za-z]:/.test(clean) || clean.split('/').some(s => s === '..')) {
    fail(`unsafe path in archive: ${entryName}`);
  }
  const destAbs = resolve(destDir);
  const outAbs = resolve(destAbs, clean);
  if (outAbs !== destAbs && !outAbs.startsWith(destAbs + sep)) fail(`archive path escapes directory: ${entryName}`);
  return outAbs;
}

export function extractZip(zipPath, destDir) {
  const buf = readFileSync(zipPath);
  let eocd = -1;
  const minPos = Math.max(0, buf.length - 65557);
  for (let i = buf.length - 22; i >= minPos; i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) fail(`not a valid zip archive: ${zipPath}`);
  const cdCount = buf.readUInt16LE(eocd + 10);
  const cdOffset = buf.readUInt32LE(eocd + 16);
  let pos = cdOffset;
  let unsupportedMethod = false;

  for (let i = 0; i < cdCount; i++) {
    if (pos + 46 > buf.length || buf.readUInt32LE(pos) !== 0x02014b50) fail(`corrupt zip central directory: ${zipPath}`);
    const method = buf.readUInt16LE(pos + 10);
    const compSize = buf.readUInt32LE(pos + 20);
    const nameLen = buf.readUInt16LE(pos + 28);
    const extraLen = buf.readUInt16LE(pos + 30);
    const commentLen = buf.readUInt16LE(pos + 32);
    const localOffset = buf.readUInt32LE(pos + 42);
    const name = buf.subarray(pos + 46, pos + 46 + nameLen).toString('utf8');
    pos += 46 + nameLen + extraLen + commentLen;

    const outAbs = safeDestPath(destDir, name);
    if (name.endsWith('/')) { mkdirSync(outAbs, {recursive: true}); continue; }
    if (method !== 0 && method !== 8) { unsupportedMethod = true; break; }
    if (localOffset + 30 > buf.length || buf.readUInt32LE(localOffset) !== 0x04034b50) fail(`corrupt zip local header for ${name}`);
    const lNameLen = buf.readUInt16LE(localOffset + 26);
    const lExtraLen = buf.readUInt16LE(localOffset + 28);
    const dataStart = localOffset + 30 + lNameLen + lExtraLen;
    const compData = buf.subarray(dataStart, dataStart + compSize);
    const raw = method === 0 ? compData : inflateRawSync(compData);
    mkdirSync(dirname(outAbs), {recursive: true});
    writeFileSync(outAbs, raw);
  }

  if (unsupportedMethod) {
    const r = spawnSync('unzip', ['-q', '-o', zipPath, '-d', destDir], {encoding: 'utf8', timeout: 30000});
    if (r.status !== 0) fail(`failed to unzip ${zipPath}: ${r.stderr || r.error?.message || `exit ${r.status}`}`);
  }
}

export function extractTextPatches(text, destDir) {
  const norm = String(text || '').replace(/\r\n/g, '\n');
  const patches = [];
  let cur = null;
  let fresh = false;
  const flush = () => {
    if (cur && cur.length) patches.push(cur.join('\n') + '\n');
    cur = null;
  };
  for (const line of norm.split('\n')) {
    if (/^From [0-9a-f]{40} /.test(line)) {
      flush();
      cur = [line];
      fresh = true;
      continue;
    }
    if (/^From: /.test(line) && !fresh) {
      flush();
      cur = [line];
      fresh = false;
      continue;
    }
    if (/^(?:diff --git |--- (?:a\/|\/dev\/null))/.test(line) && !cur) {
      cur = [line];
      fresh = false;
      continue;
    }
    fresh = false;
    if (cur && /^```/.test(line)) {
      flush();
      continue;
    }
    if (cur) cur.push(line);
  }
  flush();

  const files = [];
  patches.forEach((content, idx) => {
    const out = join(destDir, `${String(idx + 1).padStart(4, '0')}-text.patch`);
    writeFileSync(out, content);
    files.push(out);
  });
  return files;
}

function walkFiles(dir) {
  if (!existsSync(dir)) return [];
  const out = [];
  for (const d of readdirSync(dir, {withFileTypes: true})) {
    const abs = join(dir, d.name);
    if (d.isDirectory()) out.push(...walkFiles(abs));
    else if (d.isFile()) out.push(abs);
  }
  return out.sort();
}

export function patchPaths(patchFiles) {
  const paths = new Set();
  for (const f of patchFiles) {
    const text = readFileSync(f, 'utf8').replace(/\r\n/g, '\n');
    for (const line of text.split('\n')) {
      let m = /^diff --git a\/(.+?) b\/(.+)$/.exec(line);
      if (m) {
        if (m[1] !== '/dev/null') paths.add(m[1].trim());
        if (m[2] !== '/dev/null') paths.add(m[2].trim());
        continue;
      }
      m = /^(?:--- a\/|\+\+\+ b\/)(.+)$/.exec(line);
      if (m) {
        const clean = m[1].split('\t')[0].trim();
        if (clean && clean !== '/dev/null') paths.add(clean);
      }
    }
  }
  return [...paths].sort();
}

function validatePaths(paths, cfg) {
  if (!paths.length) fail('no file paths found in return patches');
  for (const p of paths) {
    const norm = posix(p);
    if (norm.startsWith('/') || /^[A-Za-z]:/.test(norm) || norm.split('/').some(s => s === '..' || s === '.git')) {
      fail(`unsafe path in return patch: ${p}`);
    }
  }
  const allowed = Array.isArray(cfg?.raw?.returns?.allowedPaths) ? cfg.raw.returns.allowedPaths.map(s => posix(String(s || ''))) : [];
  if (allowed.length) {
    const bad = paths.filter(p => !allowed.some(pref => (pref.endsWith('/') ? posix(p).startsWith(pref) : posix(p) === pref)));
    if (bad.length) fail(`paths outside allowedPaths (${allowed.join(', ')}): ${bad.join(', ')}`);
  }
}

export function findPacketItem(root, cfg, name, explicitItemId = '') {
  if (explicitItemId) {
    const item = findRecord(root, cfg, 'work', explicitItemId, loadWork);
    if (!item) fail(`work item not found: ${explicitItemId}`);
    return item;
  }
  const items = loadWork(root, cfg).items;
  const low = String(name || '').trim().toLowerCase();
  const slug = slugify(name || '');
  const tokRe = new RegExp(`(?:^|[^A-Za-z0-9])${escRegex(name)}(?=$|[^A-Za-z0-9])`, 'i');
  return items.find(w => (w.tags || []).some(t => t.toLowerCase() === low || t.toLowerCase() === slug))
    || items.find(w => packetCodeOf(w).toLowerCase() === low)
    || items.find(w => w.id === slug || w.id === `packet-${slug}` || w.id.startsWith(`packet-${slug}-`))
    || items.find(w => tokRe.test(w.title || ''))
    || null;
}

export function extractRecordedBase(root, cfg, item, name) {
  if (item?.meta?.base) return String(item.meta.base).trim();
  const fields = [item?.next, item?.where, item?.title, item?.body].filter(Boolean);
  for (const src of fields) {
    const bm = /^Base:\s*([A-Za-z0-9._/-]+)\b/im.exec(src);
    if (bm) return bm[1].trim();
    const sm = /\b(?:sent\s+on|base(?:\s+commit)?[:=\s]+)\s*([0-9a-f]{7,40}|[A-Za-z0-9._/-]+)(?=[;\s,)]|$)/i.exec(src);
    if (sm && !/^(?:the|a|an|this|that|branch|commit)$/i.test(sm[1])) return sm[1].trim();
  }
  const pktDirs = [
    ...(cfg?.raw?.returns?.packetsDir ? [cfg.raw.returns.packetsDir] : []),
    join(cfg.recordsDir, 'packets'),
  ];
  for (const dir of pktDirs) {
    for (const candidate of [`${name}.md`, `${slugify(name)}.md`]) {
      const p = resolve(root, dir, candidate);
      if (!existsSync(p)) continue;
      const bm = /^Base:\s*([A-Za-z0-9._/-]+)\b/im.exec(readFileSync(p, 'utf8'));
      if (bm) return bm[1].trim();
    }
  }
  return '';
}

function resolveBaseCommit(root, ref, remote = 'origin') {
  const tryParse = () => gitTry(root, ['rev-parse', '--verify', '-q', `${ref}^{commit}`], 10000);
  let r = tryParse();
  if (r.ok) return r.stdout.trim();
  if (hasGitRemote(root, remote)) {
    gitTry(root, ['fetch', '-q', remote, ref], 30000);
    r = tryParse();
    if (r.ok) return r.stdout.trim();
  }
  fail(`base commit "${ref}" not found in repository`);
}

function applyPatchFile(wtDir, patchPath, scratchDir) {
  const first = gitTry(wtDir, ['apply', '--index', '--3way', patchPath], 30000);
  if (first.ok) return {ok: true, note: ''};

  // Fallback for hand-written diffs with slightly off hunk counts or trailing context
  const raw = readFileSync(patchPath, 'utf8').replace(/\r\n/g, '\n');
  const splitDir = join(scratchDir, 'split');
  rmSync(splitDir, {recursive: true, force: true});
  mkdirSync(splitDir, {recursive: true});
  const chunks = [];
  let cur = null;
  for (const line of raw.split('\n')) {
    if (/^--- (?:a\/|\/dev\/null)/.test(line)) {
      if (cur) chunks.push(cur.join('\n') + '\n');
      cur = [line];
    } else if (cur) {
      cur.push(line);
    }
  }
  if (cur) chunks.push(cur.join('\n') + '\n');
  if (!chunks.length) return {ok: false, error: first.stderr.trim()};

  const chunkFiles = chunks.map((c, idx) => {
    const p = join(splitDir, `${String(idx + 1).padStart(3, '0')}.diff`);
    writeFileSync(p, c);
    return p;
  });
  for (const cf of chunkFiles) {
    if (!gitTry(wtDir, ['apply', '--check', '--recount', cf]).ok && !gitTry(wtDir, ['apply', '--check', '--recount', '-C1', cf]).ok) {
      return {ok: false, error: first.stderr.trim()};
    }
  }
  for (const cf of chunkFiles) {
    if (!gitTry(wtDir, ['apply', '--index', '--recount', cf]).ok) {
      const c1 = gitTry(wtDir, ['apply', '--index', '--recount', '-C1', cf]);
      if (!c1.ok) return {ok: false, error: c1.stderr.trim() || first.stderr.trim()};
    }
  }
  return {ok: true, note: 'applied file by file with recounted hunks'};
}

function parsePatchMetadata(patchPath, name, idx) {
  const text = readFileSync(patchPath, 'utf8').replace(/\r\n/g, '\n');
  const lines = text.split('\n');
  let subject = '';
  const bodyLines = [];
  let inBody = false;
  for (const line of lines) {
    if (!subject && /^Subject:\s*/.test(line)) {
      subject = line.replace(/^Subject:\s*(?:\[PATCH[^\]]*\]\s*)?/, '').trim();
      inBody = true;
      continue;
    }
    if (inBody) {
      if (/^---$/.test(line) || /^diff --git /.test(line)) break;
      bodyLines.push(line);
    }
  }
  while (bodyLines.length && !bodyLines[0].trim()) bodyLines.shift();
  while (bodyLines.length && !bodyLines.at(-1).trim()) bodyLines.pop();
  if (!subject) subject = `${name} patch ${idx}`;
  return {subject, body: bodyLines.join('\n')};
}

function commitIdentity(root, cfg) {
  const cfgAuthor = cfg?.raw?.returns?.author;
  if (cfgAuthor?.name && cfgAuthor?.email) return {name: cfgAuthor.name, email: cfgAuthor.email};
  const gName = gitTry(root, ['config', 'user.name']).stdout.trim();
  const gEmail = gitTry(root, ['config', 'user.email']).stdout.trim();
  return {name: gName || 'recollector', email: gEmail || 'noreply@recollector.local'};
}

function filterChangedFiles(changedFiles, matcher) {
  if (!matcher) return changedFiles;
  const list = Array.isArray(matcher) ? matcher : [matcher];
  return changedFiles.filter(f => {
    const norm = posix(f);
    return list.some(m => {
      const s = String(m || '').trim();
      if (!s) return false;
      const reM = /^\/(.+)\/([a-z]*)$/.exec(s);
      if (reM) { try { return new RegExp(reM[1], reM[2] || 'i').test(norm); } catch { return false; } }
      return norm.startsWith(posix(s)) || norm === posix(s);
    });
  });
}

function findChangedPackages(wtDir, files) {
  const dirs = new Set();
  for (const f of files) {
    let cur = dirname(join(wtDir, f));
    const top = resolve(wtDir);
    while (cur.startsWith(top)) {
      if (existsSync(join(cur, 'package.json'))) {
        dirs.add(posix(relative(top, cur)) || '.');
        break;
      }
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
  const results = [];
  const baseEnv = {
    ...process.env,
    RECOLLECTOR_TREE: wtDir,
    RECOLLECTOR_BASE: baseSha,
    RECOLLECTOR_TIP: tipSha,
    RECOLLECTOR_RETURN_NAME: name,
    RECOLLECTOR_CHANGED_FILES: changedFiles.join('\n'),
  };

  for (let i = 0; i < rawChecks.length; i++) {
    const raw = rawChecks[i];
    const spec = typeof raw === 'string'
      ? {name: clip(raw, 40), cmd: raw}
      : {
        name: raw?.name || clip(Array.isArray(raw?.cmd || raw?.command) ? (raw.cmd || raw.command).join(' ') : String(raw?.cmd || raw?.command || `check-${i + 1}`), 40),
        cmd: raw?.cmd ?? raw?.command,
        cwd: raw?.cwd || '',
        match: raw?.match ?? raw?.paths ?? raw?.when ?? null,
        perPackage: Boolean(raw?.perPackage),
      };
    if (!spec.cmd) continue;
    const relevant = filterChangedFiles(changedFiles, spec.match);
    if (spec.match && !relevant.length) continue;

    const dirs = spec.perPackage
      ? findChangedPackages(wtDir, relevant)
      : [spec.cwd || '.'];
    if (spec.perPackage && !dirs.length) continue;

    for (const relDir of dirs) {
      const label = spec.perPackage && relDir !== '.' ? `${spec.name} (${relDir})` : spec.name;
      const runCwd = resolve(wtDir, relDir);
      const env = {...baseEnv, RECOLLECTOR_PACKAGE_DIR: relDir};
      const res = Array.isArray(spec.cmd)
        ? spawnSync(spec.cmd[0], spec.cmd.slice(1), {cwd: runCwd, env, encoding: 'utf8', maxBuffer: 16 << 20, timeout: 300000})
        : spawnSync('bash', ['-c', String(spec.cmd)], {cwd: runCwd, env, encoding: 'utf8', maxBuffer: 16 << 20, timeout: 300000});
      const combined = `${res.stdout || ''}\n${res.stderr || ''}`.trim();
      const parsed = parseRunOutput(combined);
      const exit = res.error ? 127 : (res.status ?? 1);
      const summary = parsed.verdicts.at(-1) || parsed.lastLine || (res.error ? res.error.message : `exit ${exit}`);
      results.push({name: label, ok: exit === 0, exit, summary: clip(summary, 140), verdicts: parsed.verdicts});
    }
  }
  return results;
}

export function isPublicFilePath(relPath, cfg = null) {
  const norm = posix(relPath);
  if (TEST_OR_INTERNAL_RE.test(norm)) return false;
  if (detectDraftKind('', [norm]) === 'public' || PUBLIC_PATH_RE.test(norm)) return true;
  const extra = Array.isArray(cfg?.raw?.returns?.publicFiles) ? cfg.raw.returns.publicFiles : [];
  return extra.some(pat => {
    const s = String(pat || '').trim();
    if (!s) return false;
    const reM = /^\/(.+)\/([a-z]*)$/.exec(s);
    if (reM) { try { return new RegExp(reM[1], reM[2] || 'i').test(norm); } catch { return false; } }
    return norm.startsWith(posix(s)) || norm === posix(s);
  });
}

function subjectTokens(text) {
  return [...new Set(
    (String(text || '').toLowerCase().match(/[a-z0-9][a-z0-9_-]{2,}/g) || [])
      .filter(w => !COMMON.has(w) && !RULE_STOP.has(w) && !GENERIC_WORDING_TERMS.has(w) && !/^\d+$/.test(w)),
  )];
}

function phraseInText(phrase, hay) {
  const p = String(phrase || '').trim();
  if (!p || p.length < 2) return false;
  const pat = escRegex(p).replace(/[-_\s]+/g, '[-_\\s]+');
  return new RegExp(`(?<![A-Za-z0-9])${pat}(?![A-Za-z0-9])`, 'i').test(hay);
}

export function extractExactWordingRules(root, cfg) {
  const decisions = loadDecisions(root, cfg).items.filter(d => d.status === 'live' && d.id !== 'charter' && !/^No:\s+/i.test(d.title));
  const procs = loadProcedures(root, cfg).items;
  const specNames = new Map();
  for (const p of procs) {
    if (!p.spec) continue;
    const list = specNames.get(p.spec) || [];
    for (const n of p.names || []) if (n && !list.includes(n)) list.push(n);
    specNames.set(p.spec, list);
  }

  const rules = [];
  for (const d of decisions) {
    const lines = [];
    const seenLine = new Set();
    const pushLine = raw => {
      const clean = String(raw || '').trim();
      if (clean.length >= 6 && !seenLine.has(clean)) { seenLine.add(clean); lines.push(clean); }
    };

    // 1. Decision title holds a quoted line
    for (const m of String(d.title || '').matchAll(/["“]([^"”\n]{6,})["”]/g)) pushLine(m[1]);

    // 2. --spec lines marked exact
    const isSpecExact = d.specs.length > 0 && (
      /\bexact\b/i.test(d.title || '')
      || (d.topics || []).some(t => /^exact(?:-wording)?$/i.test(t))
      || Boolean(d.meta?.exact)
      || /^(?:[-*]\s*)?exact\s*:/im.test(d.body || '')
    );
    if (isSpecExact) {
      for (const m of String(d.body || '').matchAll(/^(?:[-*]\s*)?exact\s*:\s*["“]?([^"”\n]+?)["”]?\s*$/gim)) {
        pushLine(m[1]);
      }
      if (!lines.length) {
        const qm = /^>\s*["“]([^"”\n]{6,})["”]/m.exec(d.body || '');
        if (qm) pushLine(qm[1]);
      }
    }

    if (!lines.length) continue;

    const phrases = [];
    for (const sp of d.specs || []) {
      phrases.push(sp);
      for (const n of specNames.get(sp) || []) phrases.push(n);
    }
    for (const t of d.topics || []) {
      if (!GENERIC_WORDING_TERMS.has(t.toLowerCase()) && !COMMON.has(t.toLowerCase())) phrases.push(t);
    }
    const unquotedTitle = String(d.title || '').replace(/["“][^"”\n]*["”]/g, ' ');
    const titleToks = subjectTokens(unquotedTitle);
    const readmeOnly = !phrases.length && !titleToks.length && /\breadme\b/i.test(`${d.title} ${(d.topics || []).join(' ')}`);

    for (const line of lines) {
      rules.push({line, decisionId: d.id, decisionTitle: d.title, phrases, titleToks, readmeOnly});
    }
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
    const content = readFileSync(join(wtDir, rel), 'utf8');
    const normContent = normWs(content);
    const hay = `${rel}\n${content}`;
    for (const r of rules) {
      let namesSubject = false;
      if (r.phrases.some(p => phraseInText(p, hay))) namesSubject = true;
      else if (r.titleToks.length > 0) {
        const hits = r.titleToks.filter(t => phraseInText(t, hay)).length;
        if (r.titleToks.length <= 2 ? hits === r.titleToks.length : (hits >= 2 && hits / r.titleToks.length >= 0.5)) namesSubject = true;
      } else if (r.readmeOnly && /^readme\b/i.test(basename(rel))) {
        namesSubject = true;
      }
      if (!namesSubject) continue;
      if (content.includes(r.line) || normContent.includes(normWs(r.line))) continue;
      warnings.push({
        line: r.line,
        decisionId: r.decisionId,
        file: rel,
        message: `DECIDED LINE NOT USED: ${r.line} (${r.decisionId}) [${rel}]`,
      });
    }
  }
  return warnings;
}

export function extractReportSections(reportText) {
  const lines = String(reportText || '').replace(/\r\n/g, '\n').split('\n');
  const unrun = [];
  const worthSharing = [];
  let mode = '';
  for (const raw of lines) {
    const t = raw.trim();
    if (/^#{1,6}\s+/.test(t)) {
      if (/^#{1,6}\s+.*(?:could not|not run|not checked|unrun|skipped)/i.test(t)) { mode = 'unrun'; continue; }
      if (/^#{1,6}\s+.*worth sharing/i.test(t)) { mode = 'worth'; continue; }
      mode = '';
      continue;
    }
    if (/^(?:\*\*)?worth sharing(?:\*\*)?\s*:?\s*/i.test(t)) {
      mode = 'worth';
      const rest = t.replace(/^(?:\*\*)?worth sharing(?:\*\*)?\s*:?\s*/i, '').trim();
      if (rest) worthSharing.push(clip(rest, 240));
      continue;
    }
    if (!t) continue;
    if (mode === 'unrun' && unrun.length < 12) unrun.push(clip(t, 240));
    else if (mode === 'worth' && worthSharing.length < 12) worthSharing.push(clip(t, 240));
  }
  if (!unrun.length) {
    for (const raw of lines) {
      const t = raw.trim();
      if (/^[-*]\s+.*\b(?:not run|not checked|NOT PROVEN|unrun)\b/i.test(t) && unrun.length < 8) unrun.push(clip(t, 240));
    }
  }
  return {unrun, worthSharing};
}

function chooseReturnBranch(root, baseBranch, tipSha, remote, push) {
  for (let k = 1; k < 100; k++) {
    const candidate = k === 1 ? baseBranch : `${baseBranch}-${k}`;
    let existing = '';
    if (push) {
      const ls = gitTry(root, ['ls-remote', remote, `refs/heads/${candidate}`], 15000);
      if (ls.ok && ls.stdout.trim()) existing = ls.stdout.trim().split(/\s+/)[0];
    } else {
      const loc = gitTry(root, ['rev-parse', '--verify', '-q', `refs/heads/${candidate}`], 5000);
      if (loc.ok) existing = loc.stdout.trim();
    }
    if (!existing || existing === tipSha) return candidate;
  }
  fail(`could not find a free return branch starting with ${baseBranch}`);
}

export function cmdReturn(root, cfg, flags, pos) {
  const inputArg = pos[0] || '';
  const name = pos[1] || optionText(flags.name);
  if (!inputArg || !name) fail('usage: recollector return <zip|text> <name> [--base REF] [--repo PATH] [--item ID] [--worker NAME] [--branch BRANCH] [--remote REMOTE] [--no-push]');

  let inputAbs = '';
  let stdinText = null;
  if (inputArg === '-') {
    stdinText = readFileSync(0, 'utf8');
  } else {
    inputAbs = [resolve(process.cwd(), inputArg), resolve(root, inputArg)].find(p => existsSync(p)) || '';
    if (!inputAbs) fail(`return input not found: ${inputArg}`);
  }

  const remote = optionText(flags.remote) || cfg.raw?.returns?.remote || 'origin';
  const rawRepo = optionText(flags.repo) || cfg.raw?.returns?.repo || '';
  const repoDir = rawRepo ? resolve(root, rawRepo) : root;
  const item = findPacketItem(root, cfg, name, optionText(flags.item));
  const explicitBase = optionText(flags.base);
  const recordedBase = extractRecordedBase(root, cfg, item, name);
  const rawBase = explicitBase || recordedBase;
  if (!rawBase) fail(`cannot determine base commit for "${name}": record the base on the packet item or pass --base <ref>`);
  const baseSha = resolveBaseCommit(repoDir, rawBase, remote);

  const tmpDir = mkdtempSync(join(tmpdir(), 'recollector-return-'));
  const extractDir = join(tmpDir, 'in');
  const wtDir = join(tmpDir, 'wt');
  mkdirSync(extractDir, {recursive: true});

  try {
    let patchFiles = [];
    let reportText = '';

    if (stdinText !== null) {
      writeFileSync(join(extractDir, 'REPORT.md'), stdinText);
      reportText = stdinText;
      patchFiles = extractTextPatches(stdinText, extractDir);
    } else {
      const buf = readFileSync(inputAbs);
      if (inputAbs.toLowerCase().endsWith('.zip') || isZipBuffer(buf)) {
        extractZip(inputAbs, extractDir);
        const all = walkFiles(extractDir);
        patchFiles = all.filter(f => f.toLowerCase().endsWith('.patch'));
        if (!patchFiles.length) patchFiles = all.filter(f => f.toLowerCase().endsWith('.diff'));
        const rep = all.find(f => basename(f).toLowerCase() === 'report.md')
          || all.find(f => /^report.*\.md$/i.test(basename(f)));
        if (rep) reportText = readFileSync(rep, 'utf8');
      } else {
        const text = buf.toString('utf8');
        if (!/\.(?:patch|diff)$/i.test(inputAbs)) {
          writeFileSync(join(extractDir, 'REPORT.md'), text);
          reportText = text;
        }
        patchFiles = extractTextPatches(text, extractDir);
      }
    }

    if (!patchFiles.length) fail(`no patches found in ${inputArg}`);

    const reportBaseM = /^Base:\s*([0-9a-f]{7,40}|[A-Za-z0-9._/-]+)\b/im.exec(reportText);
    if (reportBaseM) {
      const rb = reportBaseM[1].trim();
      if (!baseSha.startsWith(rb.toLowerCase()) && rb !== rawBase) {
        console.log(`note: report names base ${rb}; using recorded base ${baseSha.slice(0, 12)}`);
      }
    }

    const touched = patchPaths(patchFiles);
    validatePaths(touched, cfg);

    const wtAdd = gitTry(repoDir, ['worktree', 'add', '-q', '--detach', wtDir, baseSha], 30000);
    if (!wtAdd.ok) fail(`failed to create worktree at ${baseSha.slice(0, 12)}: ${wtAdd.stderr.trim()}`);

    const worker = optionText(flags.worker)
      || (item?.holder && !/^(?:lead|the lead|unassigned|none)$/i.test(item.holder) ? item.holder : '')
      || cfg.raw?.returns?.worker
      || 'worker';
    const id = commitIdentity(repoDir, cfg);

    let commitCount = 0;
    for (let i = 0; i < patchFiles.length; i++) {
      const p = patchFiles[i];
      const applied = applyPatchFile(wtDir, p, tmpDir);
      if (!applied.ok) fail(`patch ${i + 1} (${basename(p)}) does not apply on ${baseSha.slice(0, 12)}: ${clip(applied.error, 200)}`);
      if (applied.note) console.log(`  ${basename(p)}: ${applied.note}`);
      const {subject, body} = parsePatchMetadata(p, name, i + 1);
      const trailer = `Return: ${name} patch ${i + 1}, built by ${worker}`;
      const msg = [subject, body, trailer].filter(Boolean).join('\n\n') + '\n';
      const msgFile = join(tmpDir, `commit-${i + 1}.msg`);
      writeFileSync(msgFile, msg);
      const cRes = gitTry(wtDir, [
        '-c', `user.name=${id.name}`,
        '-c', `user.email=${id.email}`,
        'commit', '-q', '-F', msgFile,
      ], 30000);
      if (!cRes.ok) fail(`failed to commit patch ${i + 1} (${basename(p)}): ${cRes.stderr.trim()}`);
      commitCount++;
    }

    const tipSha = gitTry(wtDir, ['rev-parse', 'HEAD'], 10000).stdout.trim();
    const diffRes = gitTry(wtDir, ['diff', '--name-only', baseSha, tipSha], 10000);
    const changedFiles = diffRes.ok ? diffRes.stdout.split('\n').map(s => s.trim()).filter(Boolean) : touched;

    // Run project config.returns.checks (never abort filing on failure)
    const checks = runReturnChecks(wtDir, cfg, {changedFiles, baseSha, tipSha, name});
    for (const c of checks) {
      console.log(c.ok ? `CHECK PASS ${c.name}` : `CHECK FAIL ${c.name} (exit ${c.exit}): ${c.summary}`);
    }

    // Check changed public files for decided exact wording
    const decidedWarnings = checkDecidedPublicLines(root, cfg, wtDir, changedFiles);
    for (const w of decidedWarnings) console.log(w.message);

    // Push return branch
    const now = nowInZone(cfg);
    const prefix = cfg.raw?.returns?.branchPrefix || 'carbon';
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

    // Update packet work item
    const failedChecks = checks.filter(c => !c.ok);
    if (item) {
      const checkPart = checks.length
        ? (failedChecks.length
          ? `CHECKS FAILED: ${failedChecks.map(c => `${c.name} (exit ${c.exit})`).join(', ')}`
          : `checks passed (${checks.length}/${checks.length})`)
        : '';
      const decidedPart = decidedWarnings.length
        ? `${decidedWarnings.length} decided line(s) not used`
        : '';
      const nextText = [`Return filed on ${branch} (${tipSha.slice(0, 12)})`, checkPart, decidedPart].filter(Boolean).join('; ');
      const noteParts = [
        `Return filed (${name}): ${branch} at ${tipSha.slice(0, 12)} (${commitCount} commit(s), base ${baseSha})`,
        ...checks.map(c => c.ok ? `check ${c.name}: PASS` : `check ${c.name}: FAIL (exit ${c.exit}: ${c.summary})`),
        ...decidedWarnings.map(w => w.message),
      ];
      withRecordsLock(root, () => {
        writeItem(root, cfg, 'update', {
          id: item.id,
          branch,
          next: nextText,
          note: noteParts.join(' | '),
        });
      });
    } else {
      console.log(`note: no open work item found for "${name}"`);
    }

    console.log(`filed ${branch} at ${tipSha.slice(0, 12)} (${commitCount} commit(s) on ${baseSha.slice(0, 12)})`);
    if (reportText) {
      const {unrun, worthSharing} = extractReportSections(reportText);
      if (unrun.length) {
        console.log('not run, by the report:');
        for (const l of unrun) console.log(`  ${l}`);
      }
      if (worthSharing.length) {
        console.log('worth sharing:');
        for (const l of worthSharing) console.log(`  ${l}`);
      }
    }
  } finally {
    gitTry(repoDir, ['worktree', 'remove', '--force', wtDir], 15000);
    rmSync(tmpDir, {recursive: true, force: true});
  }
}
