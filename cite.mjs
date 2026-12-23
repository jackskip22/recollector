import {clip, escRegex, fail, isValidYmd, loadWords, nowInZone, shortStamp, unsureWhy} from './core.mjs';

const FULL_CITE_RE = /\b(\d{4}-\d{2}-\d{2})#(w-[0-9a-z]+(?:-[0-9a-z]+)*)/gi;
const DAY_MONTH_TIME_RE = /\b(\d{1,2})\s+(Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|Jul(?:y)?|Aug(?:ust)?|Sep(?:t(?:ember)?)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)(?:\s+(20\d{2}))?\s+(?:at\s+)?([01]?\d|2[0-3]):([0-5]\d)\b/gi;
const ISO_DATE_TIME_RE = /\b(20\d{2})-(\d{2})-(\d{2})\s+([01]?\d|2[0-3]):([0-5]\d)\b/g;
const TIME_ONLY_RE = /(?<![\d:])\b([01]?\d|2[0-3]):([0-5]\d)\b(?!:\d)/g;
const MONTHS = {
  jan: '01', feb: '02', mar: '03', apr: '04', may: '05', jun: '06',
  jul: '07', aug: '08', sep: '09', sept: '09', oct: '10', nov: '11', dec: '12',
  january: '01', february: '02', march: '03', april: '04', june: '06', july: '07',
  august: '08', september: '09', october: '10', november: '11', december: '12',
};
const SUBJECT_PRONOUNS = new Set(['he', 'she', 'they', 'xe', 'ze', 'ey']);
const POSS_PRONOUNS = new Set(['his', 'her', 'their', 'xyr', 'hir', 'eir']);
const SPEECH_VERBS = 'said|asked|wrote|wants|told|chose|decided|approved|ordered';
const YOU_VERBS = 'said|asked|wrote|told|chose|approved';
const SHORT_CITE_OPT = '(?:(?:\\d{1,2}\\s+(?:Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|Jul(?:y)?|Aug(?:ust)?|Sep(?:t(?:ember)?)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)(?:\\s+20\\d{2})?\\s+)?\\d{1,2}:\\d{2}(?:\\s+[A-Z]{2,5})?\\s+)?';
const NEG_BEFORE_RE = /\b(?:not|never|no|without|didn['’]t|did\s+not|doesn['’]t|does\s+not|hasn['’]t|has\s+not|haven['’]t|have\s+not|isn['’]t|aren['’]t|wasn['’]t|weren['’]t)\s*$/i;
const NEG_AFTER_VERB_RE = /^\s+(?:nothing|none|no\s+words?)\b/i;
const META_WORDS_BEFORE_RE = /\b(?:needs?|requires?|lacks?|missing|checks?|checking|records?|recording|reads?|reading|counts?|counting|keeps?|keeping|stores?|storing|writes?|writing|cites?|citing|indexes?|indexing|searches?|searching|prints?|printing|strips?|stripping|matches?|matching|quotes?|quoting|attributes?|attributing|trusts?|trusting|holds?|holding|carries?|carrying|against|verif(?:y|ies|ied|ying)|compar(?:e|es|ed|ing)|audit(?:s|ed|ing)?)\s*$/i;
const NON_PERSON_TIME_BEFORE_RE = /\b(?:my|our|the\s+lead['’]?s|lead['’]?s|sent|built|pushed|landed|filed|started|ended|stopped|restarted|checked|merged|launched|state|mail)\s+(?:the\s+)?$/i;
const NON_PERSON_TIME_AFTER_RE = /^\s*(?:[A-Z]{2,5}\s+)?(?:mail|message|push|run|build|check|commit|stop|restart|lane|return|zip|packet|upload|log|wake|state)\b/i;
const NON_PERSON_QUOTE_BEFORE_RE = /\b(?:an?\s+agent['’]s|the\s+agent['’]s|agent['’]s|the\s+lead['’]s|lead['’]s|(?:list|mark|label|tag|flag|file|record|report|print|log|emit|output|return|show|name|call|set|treat|classify|categoriz(?:e|ing)|categoris(?:e|ing)|write|writing)(?:\s+(?:it|them|this|that|each|any|the\s+[\w-]+)){0,2}\s+(?:as|to|with|into)|(?:called|named|labeled|labelled|tagged|marked|titled|status|heading|column|field|prefix|suffix|literal|string|placeholder|badge|label))\s*:?\s*$/i;
const BRIDGE_BREAK_RE = /\b(?:if|when|while|where|unless|until|because|since|so|then|but|however|though|although|list|mark|label|tag|flag|file|record|report|print|log|emit|output|return|show|name|call|move|run|check|fix|build|send|open|close|update|add|remove|put|set|treat|classify|worker|lead|agent|script|tool)\b/i;
const SELF_OWNED_RE = /\b(?:the\s+)?lead['’]s\s+(?:aim|call|note|target|plan|choice)\b|\bour\s+(?:call|aim|target|choice)\b/iu;
const WORD_CHAR_RE = /[\p{L}\p{N}]/u;

export function normalizeQuote(text) {
  return String(text || '')
    .normalize('NFC')
    .replace(/[\u201c\u201d]/g, '"')
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/\u2026/g, '...')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
}

function trigramTokens(norm) {
  if (!norm) return [];
  return norm.split(' ').map(t => t.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, '')).filter(Boolean);
}

function parseMinutesFromTimeOrId(timeStr, idStr) {
  const tm = /\b(\d{1,2}):(\d{2})\b/.exec(String(timeStr || ''));
  if (tm) {
    const hh = Number(tm[1]), mm = Number(tm[2]);
    if (hh <= 23 && mm <= 59) return {min: hh * 60 + mm, hhmm: `${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}`};
  }
  const im = /^w-(?:\d{8}-)?(\d{2})(\d{2})/.exec(String(idStr || ''));
  if (im) {
    const hh = Number(im[1]), mm = Number(im[2]);
    if (hh <= 23 && mm <= 59) return {min: hh * 60 + mm, hhmm: `${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}`};
  }
  return {min: null, hhmm: ''};
}

function formatMissingCite(cite, near, citeMin) {
  const day = cite.split('#')[0];
  const sameMin = citeMin !== null ? near.filter(e => parseMinutesFromTimeOrId(e.time, e.id).min === citeMin) : [];
  if (sameMin.length) {
    const list = sameMin.slice(0, 3).map(e => `${e.cite} ("${clip(e.quote.replace(/\s+/g, ' '), 50)}")`).join(', ');
    return `no recorded words have the cite ${cite}. That minute has ${list}`;
  }
  if (near.length) {
    const list = near.slice(0, 3).map(e => {
      const {hhmm} = parseMinutesFromTimeOrId(e.time, e.id);
      return `${e.cite} (${hhmm ? `${hhmm} ` : ''}"${clip(e.quote.replace(/\s+/g, ' '), 40)}")`;
    }).join(', ');
    return `no recorded words have the cite ${cite}. Nearby (${day}): ${list}`;
  }
  return `no recorded words have the cite ${cite}: copy it from records/words/<day>.md (grep -n "## w-")`;
}

export function unquotedFigures(title, quotes = []) {
  const figs = [...String(title || '').matchAll(/[+-]?\d+(?:\.\d+)?%|\$\d+(?:\.\d+)?/g)].map(m => m[0]);
  if (!figs.length) return [];
  const hay = (quotes || []).join('\n').toLowerCase();
  const missing = [];
  for (const fig of figs) {
    const bare = fig.replace(/^[+-]/, '').toLowerCase();
    const num = bare.replace(/[%$]/g, '');
    if (hay.includes(bare) || (bare.endsWith('%') && new RegExp(`\\b${escRegex(num)}\\s*(?:%|percent\\b)`, 'i').test(hay))) continue;
    if (!missing.includes(fig)) missing.push(fig);
  }
  return missing;
}

export function checkCites(root, cfg, text, wordsData = null) {
  const src = String(text || '');
  if (!src.includes('#w-') && !src.includes('#W-')) return [];
  const seen = new Set(), cites = [];
  for (const m of src.matchAll(FULL_CITE_RE)) {
    const cite = `${m[1]}#${m[2]}`;
    if (!seen.has(cite)) { seen.add(cite); cites.push({cite, day: m[1], id: m[2]}); }
  }
  if (!cites.length) return [];
  const dayCache = new Map();
  let fullWords = wordsData;
  const getDayWords = day => {
    if (fullWords) return fullWords;
    if (!dayCache.has(day)) dayCache.set(day, loadWords(root, cfg, day));
    return dayCache.get(day);
  };
  const misses = [];
  for (const {cite, day, id} of cites) {
    let words = getDayWords(day);
    if (words.byCite.has(cite)) continue;
    if (!fullWords && !words.byDay.has(day)) {
      fullWords = loadWords(root, cfg);
      words = fullWords;
      if (words.byCite.has(cite)) continue;
    }
    const {min: citeMin} = parseMinutesFromTimeOrId('', id);
    const dayEntries = (words.byDay.get(day)?.entries || []).filter(e => e.source !== 'relay');
    const near = [];
    if (citeMin !== null) {
      for (const e of dayEntries) {
        const {min: eMin} = parseMinutesFromTimeOrId(e.time, e.id);
        if (eMin !== null && Math.abs(eMin - citeMin) <= 10) near.push({e, diff: Math.abs(eMin - citeMin), eMin});
      }
      near.sort((a, b) => a.diff - b.diff || a.eMin - b.eMin || a.e.cite.localeCompare(b.e.cite));
    }
    const nearEntries = near.map(x => x.e);
    misses.push({cite, near: nearEntries, message: formatMissingCite(cite, nearEntries, citeMin)});
  }
  return misses;
}

export function assertCites(root, cfg, text, wordsData = null) {
  const misses = checkCites(root, cfg, text, wordsData);
  if (misses.length) fail(misses.map(m => m.message).join('\n'));
}

function personMatchers(cfg, kind) {
  const person = cfg?.person || cfg?.raw?.person || null;
  const name = String(person?.name || '').trim();
  const pronouns = Array.isArray(person?.pronouns) && person.pronouns.length
    ? person.pronouns.map(p => String(p).trim().toLowerCase()).filter(Boolean)
    : ['he', 'his', 'him'];
  const subjs = pronouns.filter(p => SUBJECT_PRONOUNS.has(p));
  if (!subjs.length) subjs.push(pronouns[0]);
  const poss = pronouns.filter(p => POSS_PRONOUNS.has(p));
  if (!poss.length) poss.push(pronouns[1] || pronouns[0]);
  const allPron = [...new Set([...pronouns, ...subjs, ...poss, ...(poss.includes('her') ? ['hers'] : []), ...(poss.includes('their') ? ['theirs'] : [])])];

  const possAlt = [...poss.map(escRegex), "the\\s+owner['’]?s", "owner['’]?s", "the\\s+person['’]?s", ...(name ? [`${escRegex(name)}['’]s`] : [])].join('|');
  const subjAlt = [...subjs.map(escRegex), 'the\\s+owner', 'the\\s+person', ...(name ? [escRegex(name)] : [])].join('|');
  const allPronAlt = [...allPron.map(escRegex), 'the\\s+owner', 'the\\s+person', ...(name ? [escRegex(name)] : [])].join('|');

  const positive = [
    new RegExp(`(?<![\\p{L}\\p{N}_])(?:in\\s+)?(?:${possAlt})\\s+(?:own\\s+)?${SHORT_CITE_OPT}words?\\b`, 'giu'),
    new RegExp(`(?<![\\p{L}\\p{N}_])(?:${subjAlt})\\s+(?:(?:already|just|also|earlier|explicitly|specifically)\\s+)?(?:${SPEECH_VERBS})\\b`, 'giu'),
  ];
  if (kind === 'owner') {
    positive.push(new RegExp(`\\byou\\s+(?:(?:already|just|also|earlier|explicitly|specifically)\\s+)?(?:${YOU_VERBS})\\b`, 'gi'));
  }
  const extra = [].concat(cfg?.raw?.cite?.markers || person?.markers || []).filter(Boolean);
  for (const m of extra) {
    try { positive.push(new RegExp(String(m), 'giu')); } catch {}
  }
  const negatedWords = new RegExp(`\\b(?:not|never|no)\\s+(?:${possAlt})\\s+(?:own\\s+)?words?\\b|\\bno\\s+words?\\s+(?:of|from)\\s+(?:${allPronAlt})\\b`, 'iu');
  const headingWords = new RegExp(`^#{1,6}\\s+(?:${possAlt})\\s+words?\\b`, 'iu');
  return {positive, negatedWords, headingWords};
}

function detectDraftDate(text, cfg, explicitDate) {
  if (explicitDate && isValidYmd(explicitDate)) return explicitDate;
  const fallback = nowInZone(cfg || {timezone: 'UTC'});
  const lines = String(text || '').split(/\r?\n/).slice(0, 8);
  for (const line of lines) {
    const hdr = /^(?:Date|Time|Sent):\s*(.+)$/i.exec(line.trim());
    const target = hdr ? hdr[1] : (/^#\s+/.test(line.trim()) ? line.trim() : '');
    if (!target) continue;
    const iso = /\b(20\d{2}-\d{2}-\d{2})\b/.exec(target);
    if (iso && isValidYmd(iso[1])) return iso[1];
    const dm = /\b(\d{1,2})\s+(Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|Jul(?:y)?|Aug(?:ust)?|Sep(?:t(?:ember)?)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)(?:\s+(20\d{2}))?\b/i.exec(target);
    if (dm) {
      const ymd = `${dm[3] || fallback.year}-${MONTHS[dm[2].toLowerCase()]}-${dm[1].padStart(2, '0')}`;
      if (isValidYmd(ymd)) return ymd;
    }
  }
  return fallback.dateStr;
}

function splitSentencesSafe(paragraph) {
  const slots = [];
  const mask = m => (slots.push(m), `__S${slots.length - 1}__`);
  const masked = String(paragraph)
    .replace(/`[^`\n]+`/g, mask)
    .replace(/https?:\/\/\S+/g, mask)
    .replace(/["“][^"”\n]+["”]/g, mask)
    .replace(/^(?:\d+[a-z]?[.)]|[-*+])\s+/, '');
  const parts = masked.split(/(?<=[.!?])\s+(?=[A-Za-z0-9"'“(\[_])|(?<=__S\d+__[.!?])\s+(?=[A-Za-z0-9"'“(\[_])/);
  return parts.map(p => p.replace(/__S(\d+)__/g, (_, i) => slots[Number(i)]).trim()).filter(Boolean);
}

function extractSentenceCites(sentence, draftDate) {
  const cleaned = sentence
    .replace(/["“][^"”\n]+["”]/g, ' ')
    .replace(/`[^`\n]+`/g, ' ')
    .replace(/https?:\/\/\S+/g, ' ');
  const cites = [], seen = new Set(), usedSpans = [];
  const overlaps = (start, end) => usedSpans.some(([a, b]) => start < b && end > a);
  const draftYear = draftDate.slice(0, 4);

  for (const m of cleaned.matchAll(FULL_CITE_RE)) {
    const cite = `${m[1]}#${m[2]}`;
    usedSpans.push([m.index, m.index + m[0].length]);
    if (!seen.has(`f:${cite}`)) { seen.add(`f:${cite}`); cites.push({kind: 'full', cite, raw: cite}); }
  }
  for (const m of cleaned.matchAll(DAY_MONTH_TIME_RE)) {
    if (overlaps(m.index, m.index + m[0].length)) continue;
    const year = m[3] || draftYear, mon = MONTHS[m[2].toLowerCase()], day = m[1].padStart(2, '0');
    const date = `${year}-${mon}-${day}`, time = `${m[4].padStart(2, '0')}:${m[5]}`;
    if (!isValidYmd(date)) continue;
    usedSpans.push([m.index, m.index + m[0].length]);
    const key = `s:${date} ${time}`;
    if (!seen.has(key)) { seen.add(key); cites.push({kind: 'short', date, time, raw: m[0], explicitDate: true, explicitYear: Boolean(m[3])}); }
  }
  for (const m of cleaned.matchAll(ISO_DATE_TIME_RE)) {
    if (overlaps(m.index, m.index + m[0].length)) continue;
    const date = `${m[1]}-${m[2]}-${m[3]}`, time = `${m[4].padStart(2, '0')}:${m[5]}`;
    if (!isValidYmd(date)) continue;
    usedSpans.push([m.index, m.index + m[0].length]);
    const key = `s:${date} ${time}`;
    if (!seen.has(key)) { seen.add(key); cites.push({kind: 'short', date, time, raw: m[0], explicitDate: true, explicitYear: true}); }
  }
  for (const m of cleaned.matchAll(TIME_ONLY_RE)) {
    if (overlaps(m.index, m.index + m[0].length)) continue;
    const before = cleaned.slice(Math.max(0, m.index - 24), m.index);
    const after = cleaned.slice(m.index + m[0].length, m.index + m[0].length + 24);
    if (NON_PERSON_TIME_BEFORE_RE.test(before) || NON_PERSON_TIME_AFTER_RE.test(after)) continue;
    if (/~\s*$/.test(before)) continue;
    const time = `${m[1].padStart(2, '0')}:${m[2]}`;
    const key = `s:${draftDate} ${time}`;
    if (!seen.has(key)) { seen.add(key); cites.push({kind: 'short', date: draftDate, time, raw: m[0], explicitDate: false, explicitYear: false}); }
  }
  return cites;
}

function findPositiveAttributions(sentence, matchers) {
  const masked = sentence
    .replace(/["“][^"”\n]+["”]/g, m => ' '.repeat(m.length))
    .replace(/`[^`\n]+`/g, m => ' '.repeat(m.length));
  const found = [];
  for (let i = 0; i < matchers.positive.length; i++) {
    const re = matchers.positive[i];
    re.lastIndex = 0;
    let m;
    while ((m = re.exec(masked))) {
      const before = masked.slice(Math.max(0, m.index - 28), m.index);
      const clauseBefore = before.split(/[,.;:!?—–]/).at(-1) || '';
      if (NEG_BEFORE_RE.test(clauseBefore)) continue;
      if (i === 0 && META_WORDS_BEFORE_RE.test(clauseBefore)) continue;
      if (i >= 1) {
        const after = masked.slice(m.index + m[0].length, m.index + m[0].length + 20);
        if (NEG_AFTER_VERB_RE.test(after)) continue;
      }
      found.push({start: m.index, end: m.index + m[0].length, idx: i});
    }
  }
  return found;
}

function cleanBridge(raw) {
  return String(raw || '')
    .replace(/^[^()]*\)/, ' ')
    .replace(/\([^)]*\)/g, ' ')
    .replace(/["“][^"”\n]+["”]/g, ' Q ')
    .replace(FULL_CITE_RE, ' ')
    .replace(DAY_MONTH_TIME_RE, ' ')
    .replace(ISO_DATE_TIME_RE, ' ')
    .replace(TIME_ONLY_RE, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function quoteAttributedToPerson(sentence, qStart, qEnd, posMatches, fromHeading) {
  const beforeQ = sentence.slice(Math.max(0, qStart - 48), qStart);
  if (NON_PERSON_QUOTE_BEFORE_RE.test(beforeQ)) return false;
  if (fromHeading) return true;
  for (const m of posMatches) {
    if (m.end <= qStart) {
      const bridge = cleanBridge(sentence.slice(m.end, qStart));
      if (/[;.?!]/.test(bridge)) continue;
      const commaParts = bridge.split(',');
      if (commaParts.length > 1 && commaParts.slice(1).some(p => p.trim() && !/^(?:(?:and|or)\s+)?Q$|^and$|^or$|^saying$|^writing$|^asking$/i.test(p.trim()))) continue;
      const words = bridge.replace(/[^A-Za-z0-9\s]/g, ' ').trim().split(/\s+/).filter(Boolean);
      if (words.length > 4 || BRIDGE_BREAK_RE.test(bridge)) continue;
      return true;
    }
    if (m.start >= qEnd) {
      const after = cleanBridge(sentence.slice(qEnd, m.start));
      if (after.length <= 20 && /^[\s,.:—–\-()]*?(?:in|per|from|by|as)?[\s,.:—–\-()]*$/i.test(after)) return true;
    }
  }
  return false;
}

export function attributions(text, cfg = null, opts = {}) {
  const src = String(text || '');
  if (!src.trim()) return [];
  const kind = opts.kind || cfg?.kind || 'general';
  const matchers = personMatchers(cfg, kind);
  const strippedCode = src.replace(/```[\s\S]*?```/g, '\n');

  let anyCandidate = matchers.headingWords.test(strippedCode);
  if (!anyCandidate) {
    for (const re of matchers.positive) { re.lastIndex = 0; if (re.test(strippedCode)) { anyCandidate = true; break; } }
  }
  if (!anyCandidate) return [];

  const draftDate = detectDraftDate(strippedCode, cfg, opts.date || '');
  const blocks = [];
  let inWordsHeading = false;
  for (const rawLine of strippedCode.split(/\r?\n/)) {
    const t = rawLine.trim();
    if (!t) { blocks.push(null); continue; }
    if (/^#{1,6}\s+/.test(t)) {
      inWordsHeading = matchers.headingWords.test(t);
      blocks.push({text: t, fromHeading: false});
      blocks.push(null);
      continue;
    }
    if (t.startsWith('>')) { blocks.push(null); continue; }
    if (/^(?:[-*+]|\d+[.)])\s+/.test(t) || /^(?:From|To|Date|Time|Subject):/i.test(t) || !blocks.length || !blocks.at(-1)) {
      blocks.push({text: t, fromHeading: inWordsHeading && /^(?:[-*+]|\d+[.)])\s+/.test(t)});
    } else {
      blocks.at(-1).text += ' ' + t;
    }
  }

  const hookSubjects = new Set((cfg?.raw?.hookSubjects || cfg?.hookSubjects || []).map(normalizeQuote));
  const out = [];
  for (const blk of blocks) {
    if (!blk) continue;
    for (const sentence of splitSentencesSafe(blk.text)) {
      if (matchers.negatedWords.test(sentence) || SELF_OWNED_RE.test(sentence)) continue;
      const posMatches = findPositiveAttributions(sentence, matchers);
      if (!blk.fromHeading && !posMatches.length) continue;
      const quotes = [];
      let skippedQuotes = 0, subjectQuotes = 0;
      for (const qm of sentence.matchAll(/["“]([^"”\n]+)["”]/g)) {
        const span = qm[1].trim();
        if (!span) continue;
        if (hookSubjects.has(normalizeQuote(span))) { subjectQuotes++; continue; }
        if (!quoteAttributedToPerson(sentence, qm.index, qm.index + qm[0].length, posMatches, blk.fromHeading)) { skippedQuotes++; continue; }
        quotes.push(span);
      }
      if (!quotes.length && skippedQuotes > 0 && !blk.fromHeading && posMatches.every(m => m.idx === 0)) continue;
      if (!quotes.length && subjectQuotes > 0) continue;
      const cites = extractSentenceCites(sentence, draftDate);
      out.push({sentence, quotes, cites});
    }
  }
  return out;
}

function getDayIndex(words, date) {
  const all = words?.allEntries || [];
  let cache = words._dayIndex;
  if (!cache || cache.size !== all.length) {
    cache = {size: all.length, days: new Map()};
    words._dayIndex = cache;
  }
  let dayIdx = cache.days.get(date);
  if (dayIdx) return dayIdx;
  const byMinute = new Map();
  const sorted = [];
  const entries = words.byDay?.get(date)?.entries || all.filter(e => e.date === date);
  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i];
    if (entry.source === 'relay') continue;
    const {min, hhmm} = parseMinutesFromTimeOrId(entry.time, entry.id);
    if (hhmm) {
      let list = byMinute.get(hhmm);
      if (!list) byMinute.set(hhmm, (list = []));
      list.push(entry);
    }
    if (min !== null) sorted.push({entry, min, hhmm});
  }
  sorted.sort((a, b) => a.min - b.min || a.entry.cite.localeCompare(b.entry.cite));
  dayIdx = {byMinute, sorted};
  cache.days.set(date, dayIdx);
  return dayIdx;
}

function getQuoteCache(words) {
  const all = words?.allEntries || [];
  if (words._quoteCache && words._quoteCache.size === all.length) return words._quoteCache;
  const cache = {size: all.length, all, norm: new Array(all.length)};
  words._quoteCache = cache;
  return cache;
}

function getNormAt(cache, i) {
  let n = cache.norm[i];
  if (n === undefined) {
    n = normalizeQuote(cache.all[i].quote);
    cache.norm[i] = n;
  }
  return n;
}

function findFragment(hay, frag, from) {
  let idx = hay.indexOf(frag, from);
  while (idx >= 0) {
    const leftOk = idx === 0 || !WORD_CHAR_RE.test(frag[0]) || !WORD_CHAR_RE.test(hay[idx - 1]);
    const end = idx + frag.length;
    const rightOk = end === hay.length || !WORD_CHAR_RE.test(frag[frag.length - 1]) || !WORD_CHAR_RE.test(hay[end]);
    if (leftOk && rightOk) return idx;
    idx = hay.indexOf(frag, idx + 1);
  }
  return -1;
}

function matchesFragmentsInOrder(normQuote, frags) {
  let pos = 0;
  for (const frag of frags) {
    const idx = findFragment(normQuote, frag, pos);
    if (idx < 0) return false;
    pos = idx + frag.length;
  }
  return true;
}

function resolveShortDate(c, words) {
  if (words.byDay?.has(c.date)) return c.date;
  if (!c.explicitYear && words.byDay) {
    const suffix = c.date.slice(4);
    for (const day of [...words.byDay.keys()].sort().reverse()) if (day.endsWith(suffix)) return day;
  }
  return c.date;
}

function resolveShortCite(c, words) {
  const date = resolveShortDate(c, words);
  const dayIdx = getDayIndex(words, date);
  const entries = dayIdx.byMinute.get(c.time) || [];
  if (entries.length) return {date, entries, nearest: []};
  const targetMin = Number(c.time.slice(0, 2)) * 60 + Number(c.time.slice(3, 5));
  const nearest = dayIdx.sorted
    .map(x => ({...x, diff: Math.abs(x.min - targetMin)}))
    .sort((a, b) => a.diff - b.diff || a.min - b.min)
    .slice(0, 3);
  return {date, entries: [], nearest};
}

export function quoteFound(span, words, cites = []) {
  const normSpan = normalizeQuote(span).replace(/(?<!\.\.)[.,]$/, '').trim();
  const rawFrags = normSpan.split(/\s*\.{3}\s*/).map(f => f.replace(/(?<!\.\.)[.,]$/, '').trim()).filter(Boolean);
  if (/\.{3}\s*$/.test(normSpan) && rawFrags.length) rawFrags[rawFrags.length - 1] = rawFrags[rawFrags.length - 1].replace(/\s*\S+$/, '');
  const longFrags = rawFrags.filter(f => trigramTokens(f).length >= 3);
  const frags = longFrags.length ? longFrags : rawFrags.filter(f => trigramTokens(f).length >= 2);
  if (!frags.length) return {found: true, skipped: true};

  const citeArr = Array.isArray(cites) ? cites : (cites ? [cites] : []);
  const allowed = new Set();
  let firstCiteLabel = '', hasCiteConstraint = false;
  for (const c of citeArr) {
    const fullCite = typeof c === 'string' ? c : (c?.kind === 'full' ? c.cite : '');
    if (fullCite) {
      if (!firstCiteLabel) firstCiteLabel = fullCite;
      const e = words.byCite?.get(fullCite);
      if (e) {
        hasCiteConstraint = true;
        if (e.source !== 'relay') {
          allowed.add(e);
          const {hhmm} = parseMinutesFromTimeOrId(e.time, e.id);
          if (hhmm) for (const peer of getDayIndex(words, e.date).byMinute.get(hhmm) || []) allowed.add(peer);
        }
      }
    } else if (c?.kind === 'short') {
      if (!firstCiteLabel) firstCiteLabel = c.raw || `${c.date} ${c.time}`;
      const res = resolveShortCite(c, words);
      if (res.entries.length) { hasCiteConstraint = true; for (const e of res.entries) allowed.add(e); }
    }
  }

  if (hasCiteConstraint && allowed.size) {
    for (const e of allowed) {
      if (matchesFragmentsInOrder(normalizeQuote(e.quote), frags)) return {found: true, match: e};
    }
  }

  const cache = getQuoteCache(words);
  const anchors = [];
  for (const f of frags) {
    const toks = [...new Set(trigramTokens(f).filter(t => /^[a-z0-9]{2,}$/.test(t)))].sort((a, b) => b.length - a.length);
    for (const tok of toks.slice(0, 2)) if (!anchors.includes(tok)) anchors.push(tok);
  }
  anchors.sort((a, b) => b.length - a.length);
  const anchorRes = anchors.map(a => new RegExp(escRegex(a), 'i'));

  let firstPerson = null, firstRelay = null;
  outer: for (let i = 0; i < cache.size; i++) {
    const rawQ = cache.all[i].quote || '';
    for (let k = 0; k < anchorRes.length; k++) if (!anchorRes[k].test(rawQ)) continue outer;
    if (!matchesFragmentsInOrder(getNormAt(cache, i), frags)) continue;
    const entry = cache.all[i];
    if (entry.source === 'relay') {
      if (!firstRelay) firstRelay = entry;
    } else {
      if (!hasCiteConstraint) return {found: true, match: entry};
      if (allowed.has(entry)) return {found: true, match: entry};
      if (!firstPerson) firstPerson = entry;
    }
  }

  if (firstPerson) return {found: false, reason: 'wrong-cite', match: firstPerson, cited: firstCiteLabel};
  if (firstRelay) return {found: false, reason: 'relay', match: firstRelay};
  const grepWords = trigramTokens(frags[0] || normSpan).slice(0, 3).join(' ');
  return {found: false, reason: 'missing', grepWords};
}

export function checkDraftCites(root, cfg, text, {kind = 'general', date = '', wordsData = null} = {}) {
  const stops = [], paraphrases = [];
  const misses = checkCites(root, cfg, text, wordsData);
  const missingSet = new Set();
  for (const m of misses) {
    missingSet.add(m.cite);
    stops.push({kind: 'missing-cite', cite: m.cite, message: `STOP: ${m.message}`});
  }

  const recorded = wordsData || loadWords(root, cfg);
  for (const cite of new Set(String(text || '').match(/\b\d{4}-\d{2}-\d{2}#w-[A-Za-z0-9-]+/g) || [])) {
    const w = recorded.byCite.get(cite);
    if (w?.unsure) stops.push({kind: 'unsure-cite', cite, message: `STOP: ${unsureWhy(w)}`});
  }

  const atts = attributions(text, cfg, {kind, date});
  if (!atts.length) return {stops, paraphrases};

  const words = wordsData || loadWords(root, cfg);
  const seenShortMiss = new Set();

  for (const att of atts) {
    const validCites = [];
    for (const c of att.cites) {
      if (c.kind === 'full') {
        if (!missingSet.has(c.cite)) validCites.push(c);
      } else if (c.kind === 'short') {
        const res = resolveShortCite(c, words);
        if (res.entries.length) validCites.push({...c, date: res.date});
        else {
          const key = `${res.date} ${c.time}`;
          if (!seenShortMiss.has(key)) {
            seenShortMiss.add(key);
            const nearStr = res.nearest.length
              ? res.nearest.map(x => `${x.entry.cite} (${x.hhmm})`).join(', ')
              : 'none recorded that day';
            stops.push({
              kind: 'missing-short-cite',
              cite: key,
              message: `STOP: the person wrote nothing at ${shortStamp(`${res.date} ${c.time}`)}. The nearest: ${nearStr}`,
            });
          }
        }
      }
    }

    if (!att.quotes.length) {
      paraphrases.push(`PARAPHRASE: "${clip(att.sentence, 160)}" puts words in the person's mouth. Quote them, or write it as the lead's aim`);
      continue;
    }

    for (const span of att.quotes) {
      const res = quoteFound(span, words, validCites);
      if (res.found) continue;
      if (res.reason === 'missing') {
        stops.push({
          kind: 'missing-quote',
          span,
          message: `STOP: "${span}" is not in the person's recorded words. Quote them exactly (grep -n "${res.grepWords}" records/words/*.md), or say it is the lead's aim`,
        });
      } else if (res.reason === 'relay') {
        stops.push({
          kind: 'relay-quote',
          span,
          cite: res.match.cite,
          message: `STOP: "${span}" is a relay (${res.match.cite}: an upload or a worker's report), not the person's words`,
        });
      } else if (res.reason === 'wrong-cite') {
        stops.push({
          kind: 'wrong-cite',
          span,
          cite: res.match.cite,
          message: `STOP: "${span}" is in ${res.match.cite} (${res.match.time || res.match.date}), not ${res.cited}`,
        });
      }
    }
  }

  return {stops, paraphrases};
}

export function ownWordsOn(matches, full = false) {
  const own = matches.map(m => m.candidate).filter(c => c.kind === 'words' && c.source === 'prompt' && c.quote && !/^(?:@["“]|<cross-session-message\b)/.test(c.quote.trim()))
    .sort((a, b) => b.cite.localeCompare(a.cite)).slice(0, full ? 20 : 6);
  const month = ['', 'Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const when = cite => { const t = cite.match(/w-\d{4}(\d{2})(\d{2})-(\d{2})(\d{2})/); return t ? `${+t[2]} ${month[+t[1]]} ${t[3]}:${t[4]}` : cite; };
  return own.length ? ['THE PERSON\'S OWN WORDS ON THIS (newest first, verbatim; they outrank every decision and item below):',
    ...own.map(w => `- ${when(w.cite)}: "${w.quote.replace(/\s+/g, ' ').slice(0, 700)}${w.quote.length > 700 ? '...' : ''}" (${w.cite})`)] : [];
}
