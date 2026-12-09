// held.mjs: what the person asked for stays in sight until something holds it.
//
// Two gaps, one idea. An order the person gave that no work item, decision or note cites is an ORDER NOBODY HOLDS, and it
// is listed every time, never folded into a count as it ages. A product rule no test checks is OWED: it says how the
// product must be, and nothing yet makes it so. Both only print. Nothing refuses.
import {existsSync, readdirSync, readFileSync} from 'node:fs';
import {join} from 'node:path';
import {
  COMMON, clip, extractCitedWordIds, laneLogFile, loadDecisions, loadProcedures, loadWords, loadWork, slugify,
} from './core.mjs';

// The words that open an order, after any opening filler ("ok,", "boom", "please", "pls"): a plain verb, or a need
// stated about a thing ("X needs to have Y"). A project can add its own with `orders.verbs` in records/config.json.
const FILLER = String.raw`(?:(?:ok(?:ay|ie dokie)?|yes|yeah|yep|so|cool|boom|alright|right|well|now|please|pls|plz|and|also|btw|oh|hey|great|nice|sweet|perfect|sure|dude|bro|bruh)[\s,.!]+)*`;
const OPENERS = String.raw`(?:(?:let'?s|can you|could you|will you|would you|please|pls|plz|just|we should|we need to)\s+){0,2}(?:also\s+|pls\s+|plz\s+|please\s+|just\s+)?`;
const VERBS = ['make', 'finalise', 'finalize', 'publish', 'ship', 'build', 'fix', 'add', 'remove', 'put', 'send', 'launch', 'get',
  'run', 'use', 'update', 'change', 'create', 'write', 'check', 'double check', 'test', 'deploy', 'release', 'land', 'merge', 'start', 'stop',
  'delete', 'move', 'keep', 'give', 'show', 'set', 'work on', 'finish', 'redo', 'rebuild', 'turn', 'bring', 'drop', 'cut',
  'switch', 'install', 'redesign', 'rename', 'replace', 'find', 'enable', 'disable', 'link', 'upgrade'];
const NEED = /\b(?:needs? to (?:have|be|include|show|say|mention|use|go|get)|must (?:have|be))\b/i;
const ARCH_SOURCE_RE = /\.(?:md|txt|tsv)(?:#L\d+)?$/i;
const NON_ORDER_CODE_RE = /\{\s*(?:\/\/|"[^"]+"\s*:)|(?:^|\s)[\w-]+\.(?:jsonc?|toml|ya?ml)\b[\s\S]*\{/i;
const NON_ORDER_HEADER_RE = /^(?:his|her|their)\s+words,\s+dictated\b/i;
const NON_ORDER_STATUS_RE = /^(?:test|tests|build|check|deploy|run|merge|push)\s+(?:done|passed|failed|ok|finished|green|complete|ready)[.!]?$/i;
const NON_ORDER_IDIOM_RE = /^get\s+a\s+grip\b/i;
const INTERROGATIVE_RE = /^(?:why|how|what|who|where|when|is|are|was|were|did|does|do)\b/i;
const POLITE_ASK_RE = /^(?:can|could|will|would)\s+you\b/i;
const EPISTEMIC_MUST_RE = /\b(?:you|it|he|she|they|that|this)\s+must\s+be\s+\w+ing\b|\bwhatever\s+must\s+be\b/i;

export function isOrder(quote, extraVerbs = []) {
  const text = String(quote || '').trim();
  if (!text || /^@["\/]/.test(text)) return false;
  if (NON_ORDER_CODE_RE.test(text) || NON_ORDER_HEADER_RE.test(text) || NON_ORDER_STATUS_RE.test(text) || NON_ORDER_IDIOM_RE.test(text)) return false;
  const lead = text.replace(/^(?:(?:dude|bro|bruh|man|wait|hey|oh|so|but|and|no|nope|nah|what the fuck)[\s,.!?]+)+/i, '');
  if (INTERROGATIVE_RE.test(lead) && !POLITE_ASK_RE.test(lead)) return false;
  const verbs = [...VERBS, ...extraVerbs].map(v => v.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s+/g, '\\s+')).join('|');
  if (new RegExp(`^${FILLER}${OPENERS}(?:${verbs})\\b`, 'i').test(text)) return true;
  if (NEED.test(text.slice(0, 180)) && !EPISTEMIC_MUST_RE.test(text)) return true;
  return false;
}

// Every cite any live or archived work item, decision, procedure, backlog or landed row carries.
function heldCites(root, cfg, items, decisions, procedures) {
  const cited = new Set();
  const addText = txt => { for (const c of extractCitedWordIds(txt)) cited.add(c); };
  for (const r of [...items, ...decisions, ...procedures]) addText(r.rawText || `${Object.values(r.meta || {}).join('\n')}\n${r.body || ''}`);
  if (root && cfg) {
    for (const p of [join(root, cfg.recordsDir, 'backlog.md'), laneLogFile(root, cfg)]) {
      if (existsSync(p)) try { addText(readFileSync(p, 'utf8')); } catch {}
    }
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

// The person's orders nobody holds, oldest first, within `orders.days` (7 by default) of now.
export function unheldOrders(root, cfg, {wordsData = null, items = null, decisions = null, procedures = null, now = null} = {}) {
  const words = wordsData || loadWords(root, cfg);
  const cited = heldCites(root, cfg, items || loadWork(root, cfg).items, decisions || loadDecisions(root, cfg).items, procedures || loadProcedures(root, cfg).items);
  const days = Number(cfg.orders?.days ?? 7), extra = Array.isArray(cfg.orders?.verbs) ? cfg.orders.verbs : [];
  const today = (now?.stamp || new Date().toISOString()).slice(0, 10);
  const since = new Date(Date.parse(today + 'T00:00:00Z') - Math.max(0, days - 1) * 86400e3).toISOString().slice(0, 10);
  return words.allEntries
    .filter(w => w.date >= since && !w.note && w.source !== 'relay' && !ARCH_SOURCE_RE.test(String(w.source || '')) && !w.supersededBy && !cited.has(w.cite) && isOrder(w.quote, extra))
    .sort((a, b) => `${a.date} ${a.time}`.localeCompare(`${b.date} ${b.time}`));
}

const ORDER_QUERY_STOP = new Set([...COMMON, 'version', 'versions', 'item', 'items', 'thing', 'things', 'stuff', 'make', 'build', 'work', 'start', 'send', 'give', 'need', 'needs', 'also', 'well', 'then']);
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

// Unheld orders matching a topic query or prompt, newest first.
export function matchingOrders(root, cfg, query, {wordsData = null, items = null, decisions = null, procedures = null, now = null, limit = 3, excludeCite = ''} = {}) {
  const qToks = orderTokens(query);
  if (!qToks.length) return [];
  const orders = unheldOrders(root, cfg, {wordsData, items, decisions, procedures, now});
  const minHits = qToks.length >= 2 ? 2 : 1;
  const scored = [];
  for (const w of orders) {
    if (excludeCite && w.cite === excludeCite) continue;
    const hay = ` ${String(w.quote || '').toLowerCase().replace(/[^a-z0-9.\-]+/g, ' ')} `;
    let hits = 0, rareHits = 0;
    for (const tok of qToks) {
      if (hay.includes(` ${tok}`) || (tok.length >= 5 && hay.includes(tok))) {
        hits++;
        if (tok.length >= 6) rareHits++;
      }
    }
    if (hits >= minHits || (qToks.length <= 3 && rareHits >= 1)) scored.push({w, hits, rareHits});
  }
  scored.sort((a, b) => b.hits - a.hits || b.rareHits - a.rareHits || `${b.w.date} ${b.w.time}`.localeCompare(`${a.w.date} ${a.w.time}`));
  return scored.slice(0, limit).map(x => x.w);
}

const holdHow = '(hold each: item open|update --words <cite>, decide --words <cite>, or note <cite> "<why it needs nothing>")';
export const orderLine = w => `- ${String(w.time || w.date).slice(0, 16)}: "${clip(w.quote.replace(/\s+/g, ' '), 110)}" (${w.cite})`;
export function orderLines(orders, {max = 10} = {}) {
  if (!orders.length) return [];
  const head = Math.min(2, Math.floor(max / 3)), tail = max - head;
  const show = orders.length > max ? [...orders.slice(0, head), ...orders.slice(-tail)] : orders;
  return [`ORDERS NOBODY HOLDS (${orders.length}, oldest first ${holdHow}):`, ...show.map(orderLine),
    ...(orders.length > show.length ? [`  + ${orders.length - show.length} more between them: recollector orders`] : [])];
}
export function cmdOrders(root, cfg, flags) {
  const orders = unheldOrders(root, cfg);
  if (!orders.length) { console.log('Every order of the person in the window is held by an item, a decision or a note.'); return; }
  console.log(`ORDERS NOBODY HOLDS (${orders.length}, oldest first ${holdHow}):`);
  for (const w of orders) console.log(orderLine(w));
}

// A product rule is true only when a test checks it: one with no test is OWED, oldest first.
export function owedRules(decisions, product = '') {
  const id = product ? slugify(product) : '';
  return decisions.filter(d => d.status === 'live' && d.specs.length && !d.test && (!id || d.specs.includes(id)))
    .sort((a, b) => String(a.updated || '').localeCompare(String(b.updated || '')));
}
export const owedHow = id => `recollector decide --name ${id} --test <the test that checks it>`;
const owedRow = d => `- ${String(d.updated || '').slice(0, 10)} ${d.specs.join(',')}: ${d.title}`;
export function owedLines(decisions, {max = 3} = {}) {
  const owed = owedRules(decisions);
  return owed.length ? [`OWED (${owed.length} product rules no test checks yet, oldest first: recollector owed):`, ...owed.slice(0, max).map(d => clip(owedRow(d), 160))] : [];
}
export function cmdOwed(root, cfg, flags, rest) {
  const product = rest.join(' ').trim(), owed = owedRules(loadDecisions(root, cfg).items, product);
  if (!owed.length) { console.log(`No product rule is owed${product ? ` on ${slugify(product)}` : ''}: a test checks every one.`); return; }
  console.log(`OWED (${owed.length} product rules no test checks yet, oldest first. Make each true, write the test that checks it, then: ${owedHow('<id>')}):`);
  const cap = flags.full ? owed.length : 20;
  // The id comes last and is never clipped: a packet names each rule by it (9 Dec: 40 of 47 long rules lost their id).
  for (const d of owed.slice(0, cap)) console.log(`${clip(owedRow(d), 200)} [${d.id}]`);
  if (owed.length > cap) console.log(`  + ${owed.length - cap} more: recollector owed${product ? ` ${product}` : ''} --full`);
}
