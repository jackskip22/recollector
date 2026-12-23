import {existsSync, readdirSync, readFileSync, statSync} from 'node:fs';
import {basename, extname, join, relative, resolve} from 'node:path';
import {COMMON, appendRowAtomic, clip, extractCitedWordIds, fail, gitStateFile, isPersonWords, laneLogFile, loadDecisions, loadProcedures, loadWords, loadWork, nowInZone, onMatchers, posix, printProcedure, readRecords, slugify, stampMs, stems, strongDecisions, withRecordsLock} from './core.mjs';

const DAY = 24 * 3600e3;






const FILLER = String.raw`(?:(?:ok(?:ay|ie dokie)?|yes|yeah|yep|so|cool|boom|alright|right|well|now|please|pls|plz|and|also|btw|oh|hey|great|nice|sweet|perfect|sure|dude|bro|bruh)[\s,.!]+)*`;
const OPENERS = String.raw`(?:(?:let'?s|can you|could you|will you|would you|you can|you may|you should|you could|feel free to|go ahead and|i want you to|i need you to|i'?d like you to|please|pls|plz|just|we should|we need to)\s+){0,2}(?:also\s+|pls\s+|plz\s+|please\s+|just\s+)?`;
const VERBS = ['make', 'finalise', 'finalize', 'publish', 'ship', 'build', 'fix', 'add', 'remove', 'put', 'send', 'launch', 'get',
  'run', 'use', 'update', 'change', 'create', 'write', 'check', 'double check', 'test', 'deploy', 'release', 'land', 'merge', 'start', 'stop',
  'delete', 'move', 'keep', 'give', 'show', 'set', 'work on', 'finish', 'redo', 'rebuild', 'turn', 'bring', 'drop', 'cut',
  'switch', 'install', 'redesign', 'rename', 'replace', 'find', 'enable', 'disable', 'link', 'upgrade'];
const NEED = /\b(?:needs? to (?:have|be|include|show|say|mention|use|go|get)|must (?:have|be))\b/i;
const SHOULD = /\b(?:should|ought to|has to|have to)\s+(?:(?:also|just|only|always|never|not)\s+)?(?:be|have|find|show|say|open|work|look|use|get|go|keep|stay|let|allow|include|support|print|save|sync|load|run|make|do)\b/i;
const NOT_A_THING = /^\s*(?:i|we|you|they|if|what|why|how|when|maybe)\b|\b(?:i|you|we|they)\s+(?:should|have to|ought)\b|\?\s*$/i;
const wantsOf = text => text.length < 400 && text.split(/(?<=[.?!])\s+|\n/).some(s => SHOULD.test(s) && !NOT_A_THING.test(s));
const ARCH_SOURCE_RE = /\.(?:md|txt|tsv)(?:#L\d+)?$/i;
const NON_ORDER_CODE_RE = /\{\s*(?:\/\/|"[^"]+"\s*:)|(?:^|\s)[\w-]+\.(?:jsonc?|toml|ya?ml)\b[\s\S]*\{/i;
const NON_ORDER_HEADER_RE = /^(?:his|her|their)\s+words,\s+dictated\b/i;
const NON_ORDER_STATUS_RE = /^(?:test|tests|build|check|deploy|run|merge|push)\s+(?:done|passed|failed|ok|finished|green|complete|ready)[.!]?$/i;
const NON_ORDER_IDIOM_RE = /^get\s+a\s+grip\b|^you\s+(?:can|may|could)\s+(?:also\s+|just\s+)?(?:use|keep|run|check|test|find|get|stop|start|show|give|send|turn|see)\b/i;
const INTERROGATIVE_RE = /^(?:why|how|what|who|where|when|is|are|was|were|did|does|do)\b/i;
const POLITE_ASK_RE = /^(?:can|could|will|would)\s+you\b/i;
const EPISTEMIC_MUST_RE = /\b(?:you|it|he|she|they|that|this)\s+must\s+be\s+\w+ing\b|\bwhatever\s+must\s+be\b/i;
const ORDER_QUERY_STOP = new Set([...COMMON, 'version', 'versions', 'item', 'items', 'thing', 'things', 'stuff', 'make', 'build', 'work', 'start', 'send', 'give', 'need', 'needs', 'also', 'well', 'then']);

export function isOrder(quote, extraVerbs = []) {
  const text = String(quote || '').trim();
  if (!text || /^@["/]/.test(text) || NON_ORDER_CODE_RE.test(text) || NON_ORDER_HEADER_RE.test(text) || NON_ORDER_STATUS_RE.test(text) || NON_ORDER_IDIOM_RE.test(text)) return false;
  const lead = text.replace(/^(?:(?:dude|bro|bruh|man|wait|hey|oh|so|but|and|no|nope|nah|what the fuck)[\s,.!?]+)+/i, '');
  if (INTERROGATIVE_RE.test(lead) && !POLITE_ASK_RE.test(lead)) return false;
  const verbs = [...VERBS, ...extraVerbs].map(v => v.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s+/g, '\\s+')).join('|');
  return new RegExp(`^${FILLER}${OPENERS}(?:${verbs})\\b`, 'i').test(text) || (NEED.test(text.slice(0, 180)) && !EPISTEMIC_MUST_RE.test(text)) || wantsOf(text);
}

function heldCites(root, cfg, items, decisions, procedures) {
  const cited = new Set(), addText = txt => { for (const c of extractCitedWordIds(txt)) cited.add(c); };
  for (const r of [...items, ...decisions, ...procedures]) addText(r.rawText || `${Object.values(r.meta || {}).join('\n')}\n${r.body || ''}`);
  if (root && cfg) {
    for (const p of [join(root, cfg.recordsDir, 'backlog.md'), laneLogFile(root, cfg)]) if (existsSync(p)) try { addText(readFileSync(p, 'utf8')); } catch {}
    const walkArch = dir => {
      if (!existsSync(dir)) return;
      for (const d of readdirSync(dir, {withFileTypes: true})) {
        const p = join(dir, d.name);
        if (d.isDirectory()) walkArch(p);
        else if (/\.(?:md|tsv)$/.test(d.name)) try { addText(readFileSync(p, 'utf8')); } catch {}
      }
    };
    walkArch(join(root, cfg.recordsDir, 'archive'));
  }
  return cited;
}

const sameSaid = w => String(w.quote).toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

export function unheldOrders(root, cfg, {wordsData = null, items = null, decisions = null, procedures = null, now = null} = {}) {
  const words = wordsData || loadWords(root, cfg);
  const cited = heldCites(root, cfg, items || loadWork(root, cfg).items, decisions || loadDecisions(root, cfg).items, procedures || loadProcedures(root, cfg).items);
  const days = Number(cfg.orders?.days ?? 7), extra = Array.isArray(cfg.orders?.verbs) ? cfg.orders.verbs : [];
  const today = (now?.stamp || new Date().toISOString()).slice(0, 10);
  const since = new Date(Date.parse(`${today}T00:00:00Z`) - Math.max(0, days - 1) * DAY).toISOString().slice(0, 10);
  const held = new Set(words.allEntries.filter(w => cited.has(w.cite)).map(sameSaid)), last = new Map(words.allEntries.map(w => [sameSaid(w), w]));
  return words.allEntries
    .filter(w => w.date >= since && last.get(sameSaid(w)) === w && !held.has(sameSaid(w)) && !w.note && w.source !== 'relay' && !ARCH_SOURCE_RE.test(String(w.source || '')) && !w.supersededBy && !cited.has(w.cite) && isOrder(w.quote, extra))
    .sort((a, b) => `${a.date} ${a.time}`.localeCompare(`${b.date} ${b.time}`));
}

function orderTokens(text) {
  const out = new Set();
  for (const raw of String(text || '').toLowerCase().replace(/[^a-z0-9.\-]+/g, ' ').split(/\s+/)) {
    const tok = raw.replace(/^[.\-]+|[.\-]+$/g, '');
    if (tok.length < 3 || ORDER_QUERY_STOP.has(tok)) continue;
    out.add(tok);
    if (tok.length > 5 && /(?:ing|ed|es|s)$/.test(tok)) out.add(tok.replace(/(?:ing|ed|es|s)$/, ''));
  }
  return [...out];
}

export function orderBehind(root, cfg, title) {
  const want = stems(title), words = loadWords(root, cfg), now = nowInZone(cfg), week = now.epochMs - 7 * DAY;
  const cited = heldCites(root, cfg, loadWork(root, cfg).items, loadDecisions(root, cfg).items, loadProcedures(root, cfg).items);
  const found = words.allEntries.filter(w => isPersonWords(w) && !w.note && !w.supersededBy && !cited.has(w.cite) && !/^@["/]/.test(w.quote) && stampMs(w.time || w.date, cfg, now) >= week).map(w => {
    const own = stems(w.quote), shared = [...want].filter(t => own.has(t)).length;
    return {w, shared, says: shared / Math.max(1, want.size), holds: shared / Math.max(1, own.size)};
  }).filter(x => (x.shared >= 2 && x.says >= 0.6 && x.holds >= 0.1) || (x.shared >= 3 && x.holds >= 0.2)).sort((a, b) => b.says + b.holds - a.says - a.holds);
  return found.length && !(found[1] && found[1].says + found[1].holds === found[0].says + found[0].holds && sameSaid(found[1].w) !== sameSaid(found[0].w)) ? found[0].w : null;
}

export function matchingOrders(root, cfg, query, {wordsData = null, items = null, decisions = null, procedures = null, now = null, limit = 3, excludeCite = '', atLeast = 0} = {}) {
  const qToks = orderTokens(query);
  if (!qToks.length) return [];
  const orders = unheldOrders(root, cfg, {wordsData, items, decisions, procedures, now}), minHits = Math.max(atLeast, qToks.length >= 2 ? 2 : 1), scored = [];
  for (const w of orders) {
    if (excludeCite && w.cite === excludeCite) continue;
    const hay = ` ${String(w.quote || '').toLowerCase().replace(/[^a-z0-9.\-]+/g, ' ')} `;
    let hits = 0, rareHits = 0;
    for (const tok of qToks) if (hay.includes(` ${tok}`) || (tok.length >= 5 && hay.includes(tok))) { hits++; if (tok.length >= 6) rareHits++; }
    if (hits >= minHits || (!atLeast && qToks.length <= 3 && rareHits >= 1)) scored.push({w, hits, rareHits});
  }
  return scored.sort((a, b) => b.hits - a.hits || b.rareHits - a.rareHits || `${b.w.date} ${b.w.time}`.localeCompare(`${a.w.date} ${a.w.time}`)).slice(0, limit).map(x => x.w);
}

const holdHow = '(hold each: item open|update --words <cite>, decide --words <cite>, or save --note <cite> "<why it needs nothing>")';
export const orderLine = w => `- ${String(w.time || w.date).slice(0, 16)}: "${clip(w.quote.replace(/\s+/g, ' '), 110)}" (${w.cite})`;
export function cmdOrders(root, cfg) {
  const orders = unheldOrders(root, cfg);
  if (!orders.length) { console.log('No open order found: every message that reads like one is held by an item, a decision or a note.'); return; }
  console.log(`ORDERS NOBODY HOLDS (${orders.length}, oldest first ${holdHow}):`);
  for (const w of orders) console.log(orderLine(w));
}

export function owedRules(decisions, product = '') {
  const id = product ? slugify(product) : '';
  return decisions.filter(d => d.status === 'live' && d.specs.length && !d.test && (!id || d.specs.includes(id)))
    .sort((a, b) => String(a.updated || '').localeCompare(String(b.updated || '')));
}
export const owedHow = id => `recollector decide --name ${id} --test <the test that checks it>`;
const owedRow = d => `- ${String(d.updated || '').slice(0, 10)} ${d.specs.join(',')}: ${d.title}`;
export function cmdOwed(root, cfg, flags, rest) {
  const product = rest.join(' ').trim(), owed = owedRules(loadDecisions(root, cfg).items, product);
  if (!owed.length) { console.log(`No product rule is owed${product ? ` on ${slugify(product)}` : ''}: a test checks every one.`); return; }
  console.log(`OWED (${owed.length} product rules no test checks yet, oldest first. Make each true, write the test that checks it, then: ${owedHow('<id>')}):`);
  const cap = flags.full ? owed.length : 20;
  for (const d of owed.slice(0, cap)) console.log(`${clip(owedRow(d), 200)} [${d.id}]`);
  if (owed.length > cap) console.log(`  + ${owed.length - cap} more: recollector about --owed${product ? ` ${product}` : ''} --full`);
}


const FAIL_WINDOW_MS = 3 * 3600e3;
export const FAILURES = [
  ['out of disk', /\bNo space left on device\b|\bENOSPC\b|\bdisk (?:is )?full\b|\bnot enough (?:free )?disk\b/i],
  ['out of memory', /\bOut of memory\b|\bENOMEM\b|\bCannot allocate memory\b|\bJavaScript heap out of memory\b|\boom-?kill\w*\b|\bexit (?:code |status )?137\b|(?:^|\n)\s*Killed\s*(?:$|\n)|\bsignal 9\b|\bSIGKILL\b/i],
];
const failuresFile = root => gitStateFile(root, 'recollector-failures.tsv');
const QUOTED_LINE = /^\s*(?:[-*>#|]|\d+[.)]\s|\d{4}-\d\d-\d\d)|["\u201c\u201d]/;
const READS_RECORDS = /\brecords\/|\brecollector\b|\bgit (?:log|show|grep|diff)\b|\b(?:grep|rg|cat|less|head|tail|sed -n)\b[^|;&]*\.(?:md|tsv|jsonl?)\b/;

export const failureKind = output => FAILURES.find(([, re]) => re.test(String(output || '').slice(-200000)))?.[0] || '';
export const errorLines = (stdout, command = '') => (READS_RECORDS.test(String(command)) ? '' : String(stdout || '').slice(-200000).split('\n').filter(l => l.length <= 300 && !QUOTED_LINE.test(l)).join('\n'));

export function noteFailure(root, input) {
  const r = input?.tool_response || {}, command = String(input?.tool_input?.command || '');
  const out = typeof r === 'string' ? errorLines(r, command) : `${errorLines(r.stdout, command)}\n${r.stderr || ''}`;
  const kind = failureKind(out);
  if (!kind) return '';
  const cmd = String(input?.tool_input?.description || command).replace(/\s+/g, ' ');
  try { appendRowAtomic(failuresFile(root), `${new Date().toISOString()}\t${kind}\t${clip(cmd, 120)}`); } catch {}
  return kind;
}

export function sameFailureLines(root, {nowMs = Date.now()} = {}) {
  const f = failuresFile(root);
  if (!existsSync(f)) return [];
  const rows = readFileSync(f, 'utf8').split('\n').map(l => l.split('\t')).filter(r => r.length >= 3 && nowMs - Date.parse(r[0]) <= FAIL_WINDOW_MS);
  const out = [];
  for (const [kind] of FAILURES) {
    const hits = rows.filter(r => r[1] === kind);
    if (hits.length < 2) continue;
    const at = hits.slice(-3).map(r => r[0].slice(11, 16)).join(', ');
    out.push(`SAME FAILURE ${hits.length} TIMES: ${kind} (${at} UTC, last: ${hits.at(-1)[2]}). Retrying as it is fails again. Fix the cause first: measure what the job needs, free that much ${kind === 'out of disk' ? 'disk' : 'memory'} (stop other jobs, delete what you made), then run it alone.`);
  }
  return out;
}


const JOB_WORDS = new Set(['build', 'sign', 'walk', 'release', 'publish', 'assemble', 'apk', 'aab', 'bundle', 'package', 'msix', 'deploy', 'ipa', 'upload']);
const READERS = new Set(['grep', 'rg', 'cat', 'sed', 'awk', 'head', 'tail', 'ls', 'find', 'git', 'echo', 'printf', 'cd', 'test', 'wc', 'diff',
  'jq', 'less', 'sort', 'uniq', 'cut', 'tr', 'stat', 'file', 'sha256sum', 'du', 'mkdir', 'cp', 'mv', 'rm', 'touch', 'which', 'ps', 'kill',
  'true', 'false', 'unzip', 'tar', 'ln', 'chmod', 'cmp', 'xxd', 'tee', 'curl', 'gh', 'date', 'sleep', 'pgrep', 'fold']);
const WRAPPERS = new Set(['timeout', 'nohup', 'env', 'time', 'exec', 'setsid', 'nice', 'sudo', 'xargs']);
const SHELL_WORDS = new Set(['do', 'then', 'else', 'elif', 'if', 'while', 'until', '!', '{', '}', 'done', 'fi', 'esac']);
const gapsFile = (root, cfg) => join(root, cfg.recordsDir, 'lanes', 'gaps.tsv');
const oneLine = s => String(s || '').replace(/[\t\r\n]+/g, ' ').trim();
const readTsvRows = file => (existsSync(file) ? readFileSync(file, 'utf8').split('\n').filter(Boolean).map(l => l.split('\t')) : []);

export function jobWords(command) {
  const text = String(command || '').replace(/<<-?\s*['"]?(\w+)['"]?[^\n]*\n[\s\S]*?\n\s*\1\s*(?:\n|$)/g, '\n')
    .replace(/'[^']*'|"(?:[^"\\]|\\.)*"/g, ' ').replace(/\\[()]/g, ' ');
  if (/\s--test\b|\brecollector(?:\.mjs)?\b/.test(text)) return [];
  const found = new Set();
  for (const seg of text.split(/&&|\|\||[;|\n()]/)) {
    const tokens = seg.trim().split(/\s+/).filter(Boolean);
    while (tokens.length && (/^[A-Za-z_]\w*=/.test(tokens[0]) || WRAPPERS.has(tokens[0]) || SHELL_WORDS.has(tokens[0]) || /^\d+[smh]?$/.test(tokens[0]) || /^-/.test(tokens[0]))) tokens.shift();
    if (!tokens.length || READERS.has(basename(tokens[0])) || tokens[0] === 'for' || tokens[0] === 'case') continue;
    for (const token of tokens) {
      if (token.startsWith('-') || token.startsWith('$')) continue;
      for (const word of basename(token).split(/[^A-Za-z0-9]+|(?<=[a-z])(?=[A-Z])/).map(w => w.toLowerCase())) if (JOB_WORDS.has(word)) found.add(word);
    }
  }
  return [...found];
}

export function coveredBy(procs, command) {
  const scripts = [...String(command).matchAll(/[\w./-]+\.(?:sh|mjs|cjs|js|py)\b/g)].map(m => basename(m[0]));
  return procs.filter(p => onMatchers(p.on).some(m => m.test(command)) || (p.tool && scripts.some(s => p.tool.includes(s))));
}

export function noteJobGap(root, cfg, lane, command, {procs = null} = {}) {
  const words = jobWords(command);
  if (!words.length || coveredBy(procs || loadProcedures(root, cfg).items, command).length) return '';
  return withRecordsLock(root, () => {
    const nowZ = nowInZone(cfg), file = gapsFile(root, cfg), cmd = clip(oneLine(command), 300);
    if (readTsvRows(file).some(([st, , , c]) => c === cmd && nowZ.epochMs - stampMs(st, cfg, nowZ) < 10 * 60000)) return '';
    appendRowAtomic(file, `${nowZ.stamp}\t${lane?.id || ''}\t${words.join(',')}\t${cmd}`);
    return `NO PROCEDURE for this job (${words.join(', ')}): write or extend one this turn, its on: or tool: naming this command. The gap is logged and stays on the board until a procedure covers it.`;
  });
}

export function uncoveredJobs(root, cfg, {lane = null, days = 7, procs = null} = {}) {
  const nowZ = nowInZone(cfg), all = procs || loadProcedures(root, cfg).items, seen = new Set(), out = [];
  for (const [stamp, id, , command] of readTsvRows(gapsFile(root, cfg)).reverse()) {
    if (!command || seen.has(command) || (lane && id && id !== lane.id) || nowZ.epochMs - stampMs(stamp, cfg, nowZ) > days * DAY) continue;
    seen.add(command);
    const now = jobWords(command);
    if (now.length && !coveredBy(all, command).length) out.push({stamp, lane: id, words: now, command});
  }
  return out;
}

export function gapBoardLines(root, cfg, {lane = null, compact = false} = {}) {
  const max = compact ? 3 : 8, jobs = uncoveredJobs(root, cfg, {lane});
  if (!jobs.length) return [];
  return [`JOBS WITHOUT A PROCEDURE (${jobs.length}, write or extend one: its on: or tool: names the command):`,
    ...jobs.slice(0, max).map(j => `- ${j.stamp.slice(5, 16)} ${j.words.join(', ')}: ${clip(j.command, compact ? 90 : 140)}`),
    ...(jobs.length > max ? [`  + ${jobs.length - max} more in ${cfg.recordsDir}/lanes/gaps.tsv`] : [])];
}


export const DEFAULT_GATE_PATTERNS = [
  {name: 'pro', re: /\bpro\b/i},
  {name: 'unlock', re: /\bunlock(?:ed|s|ing)?\b/i},
  {name: 'price', re: /\bpric(?:e|es|ing)\b|\$\d+(?:\.\d{2})?/i},
  {name: 'trial', re: /\btrial\b/i},
  {name: 'test-limit', re: /\b(?:test\s+(?:limit|mode|clip|restriction|only)|\d+\s*(?:s|sec|seconds?)\s+(?:limit|test|cap|max))\b/i},
  {name: 'limit', re: /\b(?:limit(?:ed|s)?|paywall|upgrade|subscri(?:be|ption))\b/i},
];
const TEXT_EXTS = new Set(['.html', '.htm', '.js', '.mjs', '.cjs', '.ts', '.tsx', '.jsx', '.css', '.json', '.md', '.txt', '.svg', '.xml']);
const SKIP_DIRS = new Set(['node_modules', '.git', 'dist', '.wrangler', '.next']);

function compilePatterns(cfg) {
  const custom = cfg?.raw?.deployNotes?.gates;
  if (!Array.isArray(custom) || !custom.length) return DEFAULT_GATE_PATTERNS;
  return custom.map(e => (typeof e === 'string' ? {name: e, re: new RegExp(e, 'i')} : {name: e.name || e.pattern, re: new RegExp(e.pattern, e.flags || 'i')}));
}

function collectFiles(targetPath, out = []) {
  const st = statSync(targetPath);
  if (st.isFile()) { out.push(targetPath); return out; }
  if (!st.isDirectory()) return out;
  for (const e of readdirSync(targetPath, {withFileTypes: true})) {
    if (e.isDirectory()) { if (!SKIP_DIRS.has(e.name)) collectFiles(join(targetPath, e.name), out); }
    else if (e.isFile() && TEXT_EXTS.has(extname(e.name).toLowerCase())) out.push(join(targetPath, e.name));
  }
  return out.sort();
}

export function scanGates(targetPath, {patterns = DEFAULT_GATE_PATTERNS, maxBytes = 2 << 20} = {}) {
  if (!targetPath || !existsSync(targetPath)) fail(`deploy target not found: ${targetPath}`);
  const baseDir = statSync(targetPath).isDirectory() ? targetPath : resolve(targetPath, '..'), gates = [];
  for (const file of collectFiles(targetPath)) {
    let buf;
    try { if (statSync(file).size > maxBytes) continue; buf = readFileSync(file); } catch { continue; }
    if (buf.subarray(0, 8192).includes(0)) continue;
    const rel = posix(relative(baseDir, file)) || file, lines = buf.toString('utf8').split(/\r?\n/);
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      if (!line.trim()) continue;
      const norm = line.replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/[_-]+/g, ' ');
      for (const p of patterns) if (p.re.test(line) || p.re.test(norm)) { gates.push({file: rel, line: i + 1, gate: p.name, text: clip(line, 160)}); break; }
    }
  }
  return gates;
}

export function deployNotes(root, cfg, {product, targetPath = '', procedureId = '', full = false} = {}) {
  if (!product) fail('usage: recollector ship --notes <product> [path]');
  const spec = readRecords(root, cfg, 'specs', {product}), procs = readRecords(root, cfg, 'procedures').items;
  const deployProc = procedureId ? procs.find(p => p.id === procedureId) : procs.find(p => /\bdeploy\b/i.test(`${p.id} ${p.title} ${p.when}`));
  const procedureText = deployProc ? printProcedure(deployProc, root, cfg) : '';
  const absTarget = targetPath ? resolve(root, targetPath) : '';
  const gates = absTarget ? scanGates(absTarget, {patterns: compilePatterns(cfg)}) : [];
  const lines = [`DEPLOY NOTES: ${spec.id}`];
  if (procedureText) lines.push('', ...(full ? procedureText.split('\n') : procedureText.split('\n').slice(0, 6)));
  lines.push('', `SPEC ${spec.id} (check every gate below against the person's words before deploying):`);
  if (spec.rules.length) lines.push('RULES AND RULINGS:', ...(full ? spec.rules : spec.rules.slice(0, 12)));
  if (spec.tagged.length) lines.push("THE PERSON'S WORDS ON IT:", ...(full ? spec.tagged : spec.tagged.slice(0, 10)));
  if (!spec.rules.length && !spec.tagged.length) lines.push(`  (no spec recorded for "${spec.id}" yet)`);
  if (absTarget) {
    lines.push('', `GATES FOUND ON ${posix(relative(root, absTarget)) || '.'} (${gates.length}):`);
    if (!gates.length) lines.push('  (none)');
    else {
      const cap = full ? gates.length : 40;
      for (const g of gates.slice(0, cap)) lines.push(`- ${g.file}:${g.line} [${g.gate}]: ${g.text}`);
      if (gates.length > cap) lines.push(`  + ${gates.length - cap} more: rerun with --full`);
      lines.push('Check every gate above against the spec. Remove any gate the owner never asked for before deploying.');
    }
  }
  return {product: spec.id, spec, procedure: deployProc || null, gates, lines};
}

export function cmdDeployNotes(root, cfg, flags, pos) {
  const product = pos[0] || '', targetPath = flags.path || pos[1] || '';
  const res = deployNotes(root, cfg, {product, targetPath, procedureId: typeof flags.procedure === 'string' ? flags.procedure : '', full: Boolean(flags.full)});
  for (const line of res.lines) console.log(line);
}

export function decisionsBehind(root, cfg) {
  const now = nowInZone(cfg), {allEntries, byCite} = loadWords(root, cfg), {items} = loadDecisions(root, cfg), at = w => stampMs(w?.time || w?.date, cfg, now), behind = new Map();
  const newest = allEntries.filter(w => isPersonWords(w) && !w.supersededBy && now.epochMs - at(w) < 7 * DAY).sort((a, b) => at(b) - at(a));
  for (const w of newest) for (const d of strongDecisions(cfg, w.quote, items)) {
    if (!behind.has(d.id) && !d.words.includes(w.cite) && !d.words.some(c => at(byCite.get(c)) >= at(w))) behind.set(d.id, `decision ${d.id}: they spoke of it again and it does not cite it (${w.cite}). Read the words, then decide again with --words`);
  }
  return [...behind.values()];
}
