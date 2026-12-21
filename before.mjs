import {spawnSync} from 'node:child_process';
import {existsSync, readFileSync, statSync, unlinkSync, writeFileSync} from 'node:fs';
import {join, resolve} from 'node:path';
import {
  COMMON, DATE_PAREN_RE, RULE_STOP, RULE_WORD_RE, SECRET_SHAPE_RE, appendRowAtomic, attribution,
  clip, compareDecisionsNewestFirst, decisionDate, detectDraftKind, draftHash, draftQuestions,
  escRegex, fail, findDecisions, gitStateFile, hasPersonCite, isLiveWork, isMissionDecision,
  loadDecisions, loadFundamentals, loadProcedures, loadWords, loadWork, noteShownLater, optionText,
  printProcedure, procedureScopes, proceduresOn, searchText, settledKeys, splitProseSentences,
  standingWords, stemOf, topicTokens, touches, unwrapProcedureSteps,
} from './core.mjs';
import {checkDraftCites} from './cite.mjs';
import {formatNoDecided, unrecordedAskReminders} from './choice.mjs';
import {sharedZipStatuses} from './deliver.mjs';

const BEFORE_HIT = 5.5;
const QUERY_FILLER = new Set(['a', 'an', 'are', 'for', 'from', 'how', 'in', 'is', 'of', 'on', 'the', 'to', 'with']);
const CLAUSE_NEG_RE = /\b(?:never|not|no|nothing|nobody|none|neither|nor|without|cannot|can't|won't|don't|doesn't|didn't|isn't|aren't|wasn't|weren't|haven't|hasn't|hadn't|shouldn't|wouldn't|couldn't|mustn't|refus(?:e|es|ed|ing)|blocks?|blocked|den(?:y|ies|ied)|forbids?|forbidden|prevents?|prevented|rejects?|rejected|disallows?|disallowed|prohibits?|prohibited|avoids?|avoided)\b/i;
const META_RULE_RE = /\b(?:forbids?|forbidden|prohibits?|prohibited|breaks?\s+(?:the\s+|a\s+)?[\w-]*\s*(?:rule|procedure)|against\s+(?:the\s+|our\s+)?(?:rule|procedure)|would\s+have\s+been\s+stopped|hard\s+checks?|real\s+breaks?|wrong\s+stops?|false\s+stops?|describing\s+those\s+rules)\b/i;
const RESTRICTIVE_CLAUSE_RE = /^only\s+(?:the\s+|our\s+|his\s+|her\s+|their\s+|a\s+|an\s+)?[\p{L}\p{N}_-]+/iu;
const HISTORICAL_ACTOR_RE = /^(?:the\s+)?(?:old|previous|former|earlier)\s+(?:lead|agent|session|worker|version|script|run)\b/i;
const SEMICOLON_RULE_RE = /\b(?:no|never\s+(?:use|write))\s+semicolons?\b/i;
const KEY_RULE_RE = /\b(?:never\s+(?:print|paste|send|commit|include|share)\b[^.\n]*\bkeys?\b|no\s+keys?\s+in\s+(?:chat|mail|records|repo))\b/i;
const THEIRS_ALONE_LINE = 'Ask the person only about what is theirs alone, and name which in the question: what a release contains, what comes first or waits, what they made or chose and what people see, or what bills them. Everything else is ours to decide, do and tell them after.';
export const UNBUILT_RE = /[^.\n]*\b(?:not built(?: yet)?|worth (?:doing|building|exploring|trying)|could (?:also )?(?:add|build|try)|nice to have|left for later|for a later (?:version|release))\b[^.\n]*/gi;
const UNBUILT_LINE = 'Every idea the draft names as not built or worth doing is built now or opened as an item this turn (item open, or item idea for what needs their yes). Open each, then rerun with --ok "held: <item ids>".';
const THEIRS_ALONE = {
  release: ['release', 'releases', 'released', 'ship', 'ships', 'shipped', 'shipping', 'version', 'scope', 'launch', 'live', 'store', 'submit', 'submission', 'publish', 'deploy'],
  order: ['first', 'later', 'wait', 'waits', 'park', 'parked', 'priority', 'order', 'mission', 'focus', 'next'],
  made: ['logo', 'logos', 'icon', 'icons', 'wording', 'words', 'name', 'screen', 'screens', 'picture', 'pictures', 'design', 'color', 'colour', 'yours', 'you made', 'you chose', 'your word'],
  bills: ['bill', 'bills', 'billing', 'cost', 'costs', 'pay', 'paid', 'price', 'pricing', 'spend', 'subscription', 'money', 'charge', 'card', '$'],
};


function stemSet(text) {
  const out = new Set();
  for (const m of searchText(text).match(/[a-z0-9]{2,}/g) || []) {
    if (RULE_STOP.has(m) || COMMON.has(m)) continue;
    out.add(stemOf(m));
  }
  return out;
}

function splitStepSentences(body) {
  const slots = [], mask = m => (slots.push(m), `__M${slots.length - 1}__`);
  const masked = String(body || '').replace(/`[^`\n]+`/g, mask).replace(/https?:\/\/\S+/g, mask)
    .replace(/["“][^"”\n]+["”]/g, mask).replace(/\([^()\n]{4,120}\)/g, mask).replace(/\b\d+(?:\.\d+)+\b/g, mask);
  return masked.split(/(?<=[.!?])\s+(?=[A-Z0-9"'“(\[_`])|(?<=__M\d+__[.!?])\s+(?=[A-Z0-9"'“(\[_`])/)
    .map(p => p.replace(/__M(\d+)__/g, (_, i) => slots[Number(i)]).trim()).filter(Boolean);
}

export function focusStepSnippet(line, distinct = [], rawText = '', maxLen = 200) {
  const clean = String(line || '').replace(/\s+/g, ' ').trim();
  if (clean.length <= maxLen) return clean;
  const numM = /^(\d+\.\s+)/.exec(clean), prefix = numM ? numM[1] : '', body = numM ? clean.slice(prefix.length) : clean;
  const sentences = splitStepSentences(body);
  if (sentences.length <= 1) return clip(clean, maxLen);
  const distinctStems = new Set((distinct || []).flatMap(t => [...stemSet(t), stemOf(searchText(t))]).filter(Boolean)), draftStems = stemSet(rawText);
  let bestIdx = 0, bestScore = -1;
  const scores = sentences.map((s, idx) => {
    const sStems = stemSet(s);
    let sc = 0;
    for (const k of distinctStems) if (sStems.has(k)) sc += 3;
    for (const k of draftStems) if (sStems.has(k)) sc += 1.5;
    if (sc > 0 && RULE_WORD_RE.test(s)) sc += 1;
    if (sc > 0) sc += idx * 0.05;
    if (sc > bestScore) { bestScore = sc; bestIdx = idx; }
    return sc;
  });
  if (bestScore <= 0) return clip(clean, maxLen);
  let picked = bestIdx > 0 ? `... ${sentences[bestIdx]}` : sentences[bestIdx];
  if (bestIdx + 1 < sentences.length && scores[bestIdx + 1] > 0 && prefix.length + picked.length + sentences[bestIdx + 1].length + 1 <= maxLen) picked += ' ' + sentences[bestIdx + 1];
  return clip(prefix + picked, maxLen);
}

export function topDecidedReminders(decidedMeta = [], {max = 3} = {}) {
  const out = [];
  for (const item of decidedMeta || []) {
    const d = item?.d;
    if (!d || d.status !== 'live' || /^No:\s|^MISSION\b/i.test(d.title || '')) continue;
    if (!(item.headHits >= 1 && (item.totalHits >= 2 || item.rareHits >= 1) && item.score >= 7)) continue;
    const owed = Array.isArray(d.specs) && d.specs.length && !d.test ? ' (OWED: no test)' : '';
    out.push(`  DECIDED [${d.id}] ${clip(d.title, 210)}${owed}`);
    if (out.length >= max) break;
  }
  return out;
}

export function publicScopeReminders(procs = [], reminders = [], draftKind = 'general') {
  if (draftKind !== 'public') return [];
  const covered = new Set((reminders || []).map(h => h.p?.id).filter(Boolean)), out = [];
  for (const p of procs || []) {
    if (!p || covered.has(p.id) || /^Retired:/i.test(p.title || '') || p.id.startsWith('product-')) continue;
    const scopes = procedureScopes(p);
    if (!scopes || scopes.size !== 1 || !scopes.has('public')) continue;
    const allSteps = unwrapProcedureSteps(p.body).filter(s => s.length >= 12), numbered = allSteps.filter(s => /^\d+\.\s/.test(s)), pool = numbered.length ? numbered : allSteps;
    for (const step of [...pool.filter(s => RULE_WORD_RE.test(s)), ...pool.filter(s => !RULE_WORD_RE.test(s))].slice(0, 3)) out.push(`  [${p.id}] ${clip(step, 180)}`);
    if (out.length >= 3) break;
  }
  return out;
}

const ATTACH_CONTEXT_RE = /\b(?:attach(?:ed|ing)?|upload(?:ed|ing)?|launch(?:ed|ing)?|send(?:ing)?|chat|packet|zip)\b/i;

export function sharedZipReminders({root = '', cfg = null, rawText = '', sharedStatusFn = null} = {}) {
  const text = String(rawText || '');
  if (!text.includes('.zip') || !ATTACH_CONTEXT_RE.test(text)) return [];
  const lineHits = new Map();
  for (const line of text.split(/\r?\n/)) {
    const seenOnLine = new Set();
    for (const m of line.matchAll(/\b([A-Za-z0-9][A-Za-z0-9._-]*\.zip)\b/gi)) {
      const name = m[1], key = name.toLowerCase();
      if (seenOnLine.has(key)) continue;
      seenOnLine.add(key);
      const cur = lineHits.get(key) || {name, count: 0};
      cur.count++;
      lineHits.set(key, cur);
    }
  }
  const out = [], dupes = [...lineHits.values()].filter(x => x.count >= 2);
  for (const d of dupes) out.push(`  SHARED ZIP: ${d.name} is named on ${d.count} lines in this draft — attach each shared zip to one chat only, never ask to upload it twice.`);
  if (root && cfg && sharedStatusFn && lineHits.size) {
    try {
      const st = sharedStatusFn(root, cfg), dupKeys = new Set(dupes.map(d => d.name.toLowerCase()));
      for (const [key, {name}] of lineHits) {
        if (dupKeys.has(key)) continue;
        const onM = (st.onMachine || []).find(e => e.name.toLowerCase() === key);
        if (onM) { out.push(`  SHARED ZIP: ${name} is already on the machine (sent with ${onM.packet}) — do not ask to upload it again.`); continue; }
        const pend = (st.pending || []).find(e => e.name.toLowerCase() === key);
        if (pend && !text.includes(pend.packet)) out.push(`  SHARED ZIP: ${name} is already pending with ${pend.packet} in this batch — attach it to one chat only.`);
      }
    } catch {}
  }
  return out;
}

export function formatFocusedReminders({root = '', cfg = null, rawText = '', draftKind = 'general', procs = [], reminders = [], decidedMeta = [], extraLines = [], sharedStatusFn = sharedZipStatuses}) {
  const stepLines = (reminders || []).map(h => `  ${h.likely ? 'MAY BREAK ' : ''}[${h.p.id}] ${focusStepSnippet(h.line, h.distinct, rawText, h.likely ? 300 : 200)}${h.likely ? `   (on: ${h.distinct.join(', ')})` : ''}`);
  return [...sharedZipReminders({root, cfg, rawText, sharedStatusFn}), ...stepLines, ...publicScopeReminders(procs, reminders, draftKind), ...topDecidedReminders(decidedMeta, {max: 3}), ...(extraLines || [])];
}


const RULE_IRREGULAR = {drew: 'draw', drawn: 'draw', wrote: 'writ', written: 'writ', sent: 'send', ran: 'run', kept: 'keep', held: 'hold', chose: 'choos', chosen: 'choos', broke: 'break', broken: 'break', spoke: 'speak', spoken: 'speak', lost: 'los', spent: 'spend', paid: 'pay', pc: 'computer', pcs: 'computer', repo: 'repository', repos: 'repository'};
const Q_STOP = new Set([...RULE_STOP, 'quick', 'question', 'ask', 'asking', 'answer', 'want', 'prefer', 'decide', 'decided']);
const CLAIM_VERB_RE = /\b(?:is|are|was|were|be|has|have|uses?|runs?|stays?|goes?|gets?|ships?|needs?|takes?|keeps?|shows?|carries?|supports?|starts?|stops?|works?|never|no|only|free|paid|parked|waits?)\b/i;
const RULE_NEG_RE = /\b(?:never|nothing|must\s+not|do\s+not|don't|cannot|can't|nobody|no\s+one)\b/i;
const AGENT_ROLE_RE = /\b(?:agents?|the\s+lead|lead|workers?|we)\s*$/i;
const SPEECH_FRAME_RE = /^(?:ask|tell)\s+(?:him|her|them|you|the\s+(?:person|user|owner|\w+)|[a-z]+)\s+(?:to\s+|that\s+)?/i;
const REASK_RULE_RE = /\bnever\s+ask\b[^.;:]*\b(?:already\s+answer|words\s+(?:already\s+)?answer|decided\b[^.;:]*\banswer|question\s+(?:already\s+)?answered)\b/i;
const CONTRAST_DELIM_RE = /,\s*(?:and\s+)?(never|must\s+not|do\s+not|don't|(?:carries|with|has)\s+no)\s+/i;
const NEG_DELIM_RE = /\b(never|must\s+not|do\s+not|don't|cannot|can't|nobody|no\s+one)\b\s*/i;
const ONLY_COND_DELIM_RE = /\bonly\s+(?:when|if|after|with|once|on\s+(?=(?:his|her|their|your|the)\s+word\b))\s*/i;
const ONLY_PREP_DELIM_RE = /\bonly\s+(from|on|in|to|for|by)\s+/i;
const ONLY_SUBJ_VERB_RE = /\b(steers?|signs?|handles?|writes?|pushes|runs?|makes?|merges?|approves?|publishes|deploys?|owns?|names?|may\s+\w+|can\s+\w+)\b/i;
const DRAFT_ASK_RE = /\?|\b(?:please|can\s+you|could\s+you|would\s+you|will\s+you|you(?:'ll|\s+will)?\s+need\s+to|ask(?:ing)?)\b/i;
const DRAFT_AGENT_RE = /\b(?:i|i'm|i'll|i've|i'd|my|myself|we|we're|we'll|we've|our|ourselves|agents?|lead)\b/i;

function ruleStem(raw) {
  let w = raw.toLowerCase();
  if (RULE_IRREGULAR[w]) return RULE_IRREGULAR[w];
  if (w.length <= 3) return w;
  if ((w.endsWith('ies') || w.endsWith('ied')) && w.length > 4) return w.slice(0, -3) + 'y';
  if ((w.endsWith('ing') && w.length > 5) || (w.endsWith('ed') && w.length > 4 && !w.endsWith('eed'))) {
    let b = w.endsWith('ing') ? w.slice(0, -3) : w.slice(0, -2);
    if (/([bcdfghjklmnpqrstvwxz])\1$/.test(b)) b = b.slice(0, -1);
    else if (b.endsWith('e') && !b.endsWith('ee') && b.length >= 4) b = b.slice(0, -1);
    return RULE_IRREGULAR[b] || b;
  }
  if (w.endsWith('es') && w.length > 4 && !/(?:ss|us|is)$/.test(w)) return ruleStem(w.slice(0, -1));
  if (w.endsWith('s') && !/(?:ss|us|is)$/.test(w) && w.length > 3) { w = w.slice(0, -1); if (RULE_IRREGULAR[w]) return RULE_IRREGULAR[w]; }
  if (w.endsWith('e') && !w.endsWith('ee') && w.length >= 4) w = w.slice(0, -1);
  return RULE_IRREGULAR[w] || w;
}

function ruleTokens(text, keepOurs = false) {
  const low = String(text || '').normalize('NFC').replace(/\b[A-Z0-9]*_[A-Z0-9_]+\b/g, m => m.replace(/_/g, '')).toLowerCase(), out = [];
  for (const t of (/[^\x00-\x7f]/.test(low) ? low.match(/[\p{L}\p{N}]+/gu) : low.match(/[a-z0-9]+/g)) || []) {
    if (keepOurs && (t === 'our' || t === 'ours')) { out.push('our'); continue; }
    if (t.length < 2 || RULE_STOP.has(t) || (/^\d+$/.test(t) && (t.length > 3 || Number(t) < 2))) continue;
    const s = ruleStem(t);
    if (s.length >= 2 && !RULE_STOP.has(s)) out.push(s);
  }
  return [...new Set(out)];
}

function splitOrAlts(phrase) {
  const clean = String(phrase || '').trim().replace(/[.!?]+$/, '');
  if (!clean) return [];
  const listSplit = s => s.split(/\s*(?:,\s*(?:or\s+)?|\s+or\s+)\s*/i).map(x => ruleTokens(x)).filter(a => a.length);
  const thatM = /^([^,;:]+?)\s+that\s+([\s\S]+)$/i.exec(clean);
  if (thatM && /\bor\b/i.test(thatM[2])) { const head = ruleTokens(thatM[1]), items = listSplit(thatM[2]); if (head.length && items.length > 1) return items.map(it => ({req: [...new Set([...head, ...it])]})); }
  const vop = /^(\b[a-z]+\b)\s+([^.;:]+?)\s+(to|into|onto|for|from|on|in)\s+([^.;:]+)$/i.exec(clean);
  if (vop && /\bor\b|,/i.test(vop[2]) && !/\b(?:is|are|was|were|be)\b/i.test(vop[1])) {
    const vt = ruleTokens(vop[1]), objs = listSplit(vop[2]), targets = listSplit(vop[4]);
    if (vt.length && objs.length > 1) return objs.flatMap(ob => (targets.length ? targets.map(tg => ({req: [...new Set([...vt, ...ob, ...tg])]})) : [{req: [...new Set([...vt, ...ob])]}]));
  }
  const lvm = /^([a-z]{3,})\s+((?:a|an|the|any)\s+[\s\S]+)$/i.exec(clean);
  if (lvm && /\bor\b/i.test(lvm[2])) {
    const vt = ruleTokens(lvm[1]), majorParts = lvm[2].split(/,\s+or\s+/i);
    if (vt.length === 1 && majorParts.length > 1) {
      const out = [];
      for (const mp of majorParts) {
        const mod = /^([\s\S]+?)\s+(?:at|on|in|with|for)\s+([a-z0-9_-]+)\s+or\s+([a-z0-9_-]+)(?:\s+([a-z0-9_-]+))?$/i.exec(mp.trim());
        if (mod) {
          const base = [...new Set([...vt, ...ruleTokens(mod[1])])], x = ruleTokens(mod[2]), y = ruleTokens(mod[3]), noun = mod[4] ? ruleTokens(mod[4]) : [];
          if (x.length) out.push({req: [...new Set([...base, ...x])]});
          if (y.length) out.push({req: [...new Set([...base, ...y, ...noun])], adjPair: noun.length ? [y[0], noun[0]] : null});
        } else { const t = ruleTokens(mp); if (t.length) out.push({req: [...new Set([...vt, ...t])]}); }
      }
      if (out.length) return out;
    }
  }
  const prep = /^(\b(?:brief|ask|tell|mail|push|send|run|use)\b[^,;:]*?\b(?:on|to|in|for|with|from|into)\s+)([\s\S]+)$/i.exec(clean);
  if (prep && /\bor\b/i.test(prep[2])) { const head = ruleTokens(prep[1]), items = listSplit(prep[2]); if (items.length > 1) return items.map(it => ({req: [...new Set([...head, ...it])]})); }
  if (!/\bor\b/i.test(clean)) { const t = ruleTokens(clean); return t.length ? [{req: t}] : []; }
  const two = clean.split(/\s+or\s+/i);
  if (two.length === 2 && !two[0].includes(',')) { const a = ruleTokens(two[0]), b = ruleTokens(two[1]); if (a.length && b.length) return [{req: a}, {req: b}]; }
  const items = listSplit(clean);
  return items.length ? items.map(req => ({req})) : (ruleTokens(clean).length ? [{req: ruleTokens(clean)}] : []);
}

function extractStepRules(p, stepText, weight, literalForbids = []) {
  if (!RULE_WORD_RE.test(stepText)) return [];
  const procStems = ruleTokens(`${p.title} ${p.when}`), parens = [];
  const mainText = stepText.replace(DATE_PAREN_RE, ' ').replace(/\(([^)]+)\)/g, (_, inner) => (RULE_WORD_RE.test(inner) ? (parens.push(inner), ' ') : ` ${inner} `));
  const stepStems = ruleTokens(mainText.replace(/https?:\/\/\S+/g, ' ')).filter(s => s !== 'agent' && s !== 'lead');
  const litSet = new Set(literalForbids.map(l => l.literal.toLowerCase()));
  const suchAsCatStems = new Set(literalForbids.filter(l => l.fromSuchAs).flatMap(l => ruleTokens(l.rawCat || '')));
  const specs = [];
  for (const sent of [...splitProseSentences(mainText), ...parens.flatMap(splitProseSentences)]) {
    if (!RULE_WORD_RE.test(sent) || REASK_RULE_RE.test(sent) || SEMICOLON_RULE_RE.test(sent)) continue;
    const sentStems = ruleTokens(sent.replace(/https?:\/\/\S+/g, ' ')).filter(s => s !== 'agent' && s !== 'lead');
    const clauses = sent.split(/\s*(?:;|\s:\s+|(?<!https?):\s+)\s*/).flatMap(c => (/^\s*(?:never|must\s+not|do\s+not|don't|no\s+)\b/i.test(c) ? c.split(/,\s*(?:and\s+)?(?=(?:never|must\s+not|do\s+not|don't|no\s+)\b)/i) : c.split(/,\s+and\s+(?=[^,]+,\s*never\b)/i)));
    for (const part of clauses) {
      if (!RULE_WORD_RE.test(part) || REASK_RULE_RE.test(part) || SEMICOLON_RULE_RE.test(part)) continue;
      if (/\b(?:never|must\s+not|do\s+not|don't)\b[^.;:]*?\bsuch\s+as\s+"[^"\n]{4,80}"/i.test(part)) continue;
      const ticks = [...part.matchAll(/`([^`]+)`/g)].map(m => m[1].trim().toLowerCase());
      if (ticks.length && ticks.every(b => litSet.has(b))) {
        const afterNeg = part.slice((/\b(?:never|must\s+not|do\s+not|don't|no)\b/i.exec(part)?.index ?? 0));
        if (!afterNeg.replace(/`[^`]+`/g, '').replace(/\b(?:never|must\s+not|do\s+not|don't|no|use|run|to|a|wide|or|bare|and)\b/gi, '').replace(/[^a-z0-9]/gi, '')) continue;
      }
      const cm = CONTRAST_DELIM_RE.exec(part);
      if (cm && cm.index > 0 && !RULE_NEG_RE.test(part.slice(0, cm.index))) {
        const leftStems = ruleTokens(part.slice(0, cm.index).replace(/https?:\/\/\S+/g, ' ')).filter(s => s !== 'agent' && s !== 'lead');
        const ctx = leftStems.length ? leftStems : sentStems.length ? sentStems : procStems;
        const right = part.slice(cm.index + cm[0].length).split(/,\s*(?:before|after|when|while|so|then|and\s+(?!(?:(?:carries|with|has)\s+)?(?:never|no|not|must\s+not)\b))\b/i)[0];
        for (const sr of right.split(/,?\s+and\s+(?:(?:carries|with|has)\s+)?(?:never|no)\s+/i)) {
          const srTicks = [...sr.matchAll(/`([^`]+)`/g)].map(m => m[1].trim().toLowerCase());
          if (srTicks.length && srTicks.every(b => litSet.has(b))) continue;
          const agentOnly = /\b(?:an?\s+agent|agents|the\s+lead)\b/i.test(sr), askOnly = /^ask\b/i.test(sr.trim()), reqPrep = /^(on|from|by|through|into|to|under|in|as)\s+/i.exec(sr.trim())?.[1]?.toLowerCase() || '';
          for (const alt of splitOrAlts(sr.replace(SPEECH_FRAME_RE, ''))) {
            const req = alt.req.filter(s => s !== 'agent' && s !== 'lead');
            if (!req.length || (req.length === 1 && suchAsCatStems.has(req[0]))) continue;
            const context = ctx.filter(s => !req.includes(s)), minCtx = req.length === 1 && weight(req[0]) < 2.5 ? Math.min(2, context.length) : 1;
            specs.push({kind: 'forbid', req, context, minCtx: context.length ? minCtx : 0, reqPrep, adjPair: alt.adjPair || null, toolCalls: [], askOnly, agentOnly});
          }
        }
        continue;
      }
      const nIdx = part.search(/\bnothing\b/i);
      if (nIdx >= 0 && !/\b(?:prints?|shows?|finds?|returns?|leaves?|with)\s+nothing\b/i.test(part)) {
        const beforeN = part.slice(0, nIdx), tail = ruleTokens(part.slice(nIdx + 7).split(/\b(?:unless|until|since|because)\b/i)[0]);
        if (!beforeN.trim() && tail.length >= 2) specs.push({kind: 'forbid', req: tail, context: procStems, minCtx: 0, reqPrep: '', adjPair: null, toolCalls: [], askOnly: false, agentOnly: false});
        else if (beforeN.trim()) for (const la of splitOrAlts(beforeN)) { const req = [...new Set([...la.req, ...tail])]; if (req.length >= 2) specs.push({kind: 'forbid', req, context: procStems, minCtx: 0, reqPrep: '', adjPair: null, toolCalls: [], askOnly: false, agentOnly: false}); }
        continue;
      }
      const nm = NEG_DELIM_RE.exec(part);
      if (nm) {
        const subjRaw = part.slice(0, nm.index), marker = nm[1];
        let predCore = part.slice(nm.index + nm[0].length);
        if (/^(?:cannot|can't)$/i.test(marker) && !AGENT_ROLE_RE.test(subjRaw.trim())) continue;
        const askOnly = /^(?:never|do\s+not|don't|must\s+not)$/i.test(marker) && /^ask\b/i.test(predCore.trim()) && !subjRaw.trim();
        const agentOnly = AGENT_ROLE_RE.test(subjRaw.trim()), subjStems = agentOnly ? [] : ruleTokens(subjRaw), toolCalls = [];
        const withTail = /,\s*(?:with|using|via)\s+([^.;:]+)$/i.exec(predCore);
        if (withTail) { for (const tm of withTail[1].matchAll(/\b[a-z][a-z0-9]*_[a-z0-9_]+\b/g)) toolCalls.push(tm[0].toLowerCase()); predCore = predCore.slice(0, withTail.index); }
        const stripped = predCore.replace(SPEECH_FRAME_RE, '').replace(/\b(?:he|she|they)\s+(?:named|set|chose|asked)\b/gi, '').split(/\b(?:unless|without\s+(?:his|her|their|your)|except)\b/i)[0];
        const usePred = ruleTokens(stripped).length ? stripped : predCore.split(/\b(?:unless|without\s+(?:his|her|their|your)|except)\b/i)[0];
        const hasPronounObj = /\b(?:it|them|one|that|this)\b/i.test(usePred);
        for (const alt of splitOrAlts(usePred)) {
          let req = [...new Set([...subjStems, ...alt.req.filter(s => !agentOnly || (s !== 'agent' && s !== 'lead'))])];
          if (/\bone\b/i.test(usePred) && req.length < 2 && sentStems.length) req = [...req, sentStems[0]];
          if (!req.length) continue;
          const context = [...new Set([...sentStems, ...stepStems, ...procStems])].filter(s => !req.includes(s));
          const needCtx = req.length < 2 && (hasPronounObj || req.reduce((a, s) => a + weight(s), 0) < 2.8) && context.length > 0;
          specs.push({kind: 'forbid', req, context, minCtx: needCtx ? 1 : 0, reqPrep: '', adjPair: alt.adjPair || null, toolCalls, askOnly, agentOnly});
        }
        continue;
      }
      const ocm = ONLY_COND_DELIM_RE.exec(part);
      if (ocm && ocm.index > 0) { const req = ruleTokens(part.slice(0, ocm.index)), cond = ruleTokens(part.slice(ocm.index + ocm[0].length)); if (req.length && cond.length) specs.push({kind: 'only-cond', req, cond}); continue; }
      const trimmed = part.trim(), aloneM = /^((?:our|his|her|their|the)\s+[\p{L}\p{N}_-]+(?:\s+[\p{L}\p{N}_-]+)?)\s+alone\s+([\s\S]+)$/iu.exec(trimmed);
      if (aloneM && ONLY_SUBJ_VERB_RE.test(aloneM[2].split(/\s+/).slice(0, 2).join(' '))) { const allow = ruleTokens(aloneM[1], true), req = ruleTokens(aloneM[2]); if (allow.length && req.length >= 2) specs.push({kind: 'only-subj', req, allow}); continue; }
      if (/^only\s+/i.test(trimmed)) { const afterOnly = trimmed.replace(/^only\s+/i, ''), vm = ONLY_SUBJ_VERB_RE.exec(afterOnly); if (vm && vm.index > 0) { const allow = ruleTokens(afterOnly.slice(0, vm.index), true), req = ruleTokens(afterOnly.slice(vm.index)); if (allow.length && req.length >= 2) specs.push({kind: 'only-subj', req, allow}); continue; } }
      const opm = ONLY_PREP_DELIM_RE.exec(part);
      if (opm && opm.index > 0) { const req = ruleTokens(part.slice(0, opm.index)), allow = ruleTokens(part.slice(opm.index + opm[0].length)); if (req.length >= 2 && allow.length) specs.push({kind: 'only-prep', req, prep: opm[1].toLowerCase(), allow}); }
    }
  }
  return specs;
}

function hasAdjacentPair(raw, pair) {
  if (!pair || pair.length !== 2) return true;
  const words = (String(raw || '').toLowerCase().match(/[a-z0-9]+/g) || []).map(ruleStem);
  for (let i = 0; i < words.length; i++) if (words[i] === pair[0] || words[i] === pair[1]) {
    const other = words[i] === pair[0] ? pair[1] : pair[0];
    for (let j = i + 1; j <= Math.min(words.length - 1, i + 2); j++) if (words[j] === other) return true;
  }
  return false;
}

function matchesPrepPhrase(raw, prep, req) {
  if (!prep) return true;
  const re = new RegExp(`\\b${escRegex(prep)}\\s+([^,.;:!?]+)`, 'ig');
  let m;
  while ((m = re.exec(raw))) { const ws = new Set(ruleTokens(m[1].trim().split(/\s+/).slice(0, Math.max(4, req.length + 3)).join(' '), true)); if (req.every(st => ws.has(st))) return true; }
  return false;
}

function matchBrokenRule(specs, draftInfo, weight) {
  if (!specs.length || !draftInfo.sentences.length) return null;
  const {sentences, posStems, negStems, draftKind = 'general'} = draftInfo, isPerson = draftKind === 'message' || draftKind === 'owner' || draftKind === 'general';
  let best = null;
  for (const spec of specs) {
    if (spec.kind === 'forbid') {
      if (spec.askOnly && !isPerson) continue;
      const toolCalls = spec.toolCalls || [];
      if (!spec.req.every(st => posStems.has(st)) && !(toolCalls.length && sentences.some(s => s.posClauses.some(c => toolCalls.some(tc => c.toolIds.has(tc)))))) continue;
      const reqWeight = spec.req.reduce((a, s) => a + weight(s), 0);
      if (reqWeight < 1.8) continue;
      for (const s of sentences) for (const c of s.posClauses) {
        if ((spec.askOnly && !(c.politeAsk || c.first === spec.req[0])) || (spec.agentOnly && !c.isAgent)) continue;
        const toolMatched = toolCalls.find(tc => c.toolIds.has(tc));
        let ok = spec.req.every(st => c.stems.has(st));
        if (!ok && toolMatched) { const tp = new Set(ruleTokens(toolMatched.replace(/_/g, ' '))), rest = spec.req.slice(1).filter(st => !tp.has(st)); if (rest.length && rest.every(st => c.stems.has(st))) ok = true; }
        if (!ok || (spec.adjPair && !hasAdjacentPair(c.raw, spec.adjPair)) || (spec.reqPrep && !matchesPrepPhrase(c.raw, spec.reqPrep, spec.req))) continue;
        const ctxHits = spec.context.filter(st => c.stems.has(st)).sort((a, b) => weight(b) - weight(a));
        if (ctxHits.length < spec.minCtx) continue;
        const score = reqWeight + (toolMatched ? 2.5 : 0) + ctxHits.slice(0, 2).reduce((a, st) => a + weight(st), 0);
        if (score >= 3.2 && (!best || score > best.score)) best = {score, distinct: [...(toolMatched ? [toolMatched] : []), ...spec.req, ...ctxHits.slice(0, 2)].slice(0, 4)};
      }
    } else if (spec.kind === 'only-cond') {
      if (!negStems.size || !spec.cond.some(st => negStems.has(st))) continue;
      for (const s of sentences) if (s.negClauses.length && s.posClauses.some(c => spec.req.filter(st => c.stems.has(st)).length >= Math.min(2, spec.req.length)) && s.negClauses.some(nc => spec.cond.some(st => nc.stems.has(st))) && (!best || 5.5 > best.score)) best = {score: 5.5, distinct: [...spec.req.slice(0, 2), ...spec.cond.slice(0, 2)]};
    } else if (spec.kind === 'only-subj') {
      if (!spec.req.every(st => posStems.has(st))) continue;
      const rw = spec.req.reduce((a, s) => a + weight(s), 0);
      if (rw < 3.2) continue;
      for (const s of sentences) if (s.posClauses.some(c => !c.passive && spec.req.every(st => c.stems.has(st)) && !spec.allow.some(st => c.stems.has(st))) && (!best || rw > best.score)) best = {score: rw, distinct: spec.req.slice(0, 4)};
    } else if (spec.kind === 'only-prep') {
      if (!spec.req.every(st => posStems.has(st))) continue;
      const prepRe = new RegExp(`\\b${spec.prep}\\s+([\\p{L}\\p{N}_./-]+(?:\\s+[\\p{L}\\p{N}_./-]+){0,3})`, 'iu');
      for (const s of sentences) for (const c of s.posClauses) {
        if (!spec.req.every(st => c.stems.has(st))) continue;
        const m = prepRe.exec(c.raw);
        if (m && ruleTokens(m[1], true).length && !spec.allow.some(st => c.stems.has(st)) && (!best || 5.5 > best.score)) best = {score: 5.5, distinct: spec.req.slice(0, 4)};
      }
    }
  }
  return best;
}

function questionTokens(text) {
  const raw = String(text || '').toLowerCase().replace(/\$(\d)/g, ' $ $1').match(/\d+(?:\.\d+)+|\$|[a-z0-9]{2,}/g) || [];
  return [...new Set(raw.filter(t => !Q_STOP.has(t)).map(t => (t === '$' ? '$' : ruleStem(t))).filter(Boolean))];
}

function findAnsweringDecisions(question, decisions, wordsByCite, cfg) {
  const qRaw = questionTokens(question);
  if (qRaw.length < 2) return [];
  const synLists = Object.entries(cfg.raw.synonyms || {}).map(([k, v]) => new Set([k, ...[].concat(v)].flatMap(questionTokens)));
  const toConcept = tok => { const idx = synLists.findIndex(g => g.has(tok)); return idx >= 0 ? `syn:${idx}` : tok; };
  const qRawSet = new Set(qRaw), qConcepts = new Set(qRaw.map(toConcept)), asksOrder = /\b(?:first|priority|order|next|wait|park|mission|focus)\b/i.test(question), scored = [];
  for (const d of decisions.filter(d => d.status === 'live' && d.id !== 'charter' && (d.pin || hasPersonCite(d, wordsByCite)) && (asksOrder || !isMissionDecision(d)))) {
    const titleToks = questionTokens(d.title), titleConcepts = [...new Set(titleToks.map(toConcept))], matchedConcepts = titleConcepts.filter(c => qConcepts.has(c));
    if (titleConcepts.length < 2 || matchedConcepts.length < 2) continue;
    const directHits = titleToks.filter(t => qRawSet.has(t)), colonIdx = d.title.indexOf(':');
    let claimText = d.title;
    if (colonIdx > 0 && questionTokens(d.title.slice(0, colonIdx)).length <= 4 && !CLAIM_VERB_RE.test(d.title.slice(0, colonIdx))) claimText = d.title.slice(colonIdx + 1);
    if (![...new Set(questionTokens(claimText).map(toConcept))].some(c => qConcepts.has(c))) continue;
    let bestClaimCov = 0;
    for (const cl of d.title.split(/:\s+|;\s+|\.\s+|,\s+(?:and|but|or)\s+/i).filter(Boolean)) {
      if (colonIdx > 0 && cl === d.title.slice(0, colonIdx) && !CLAIM_VERB_RE.test(cl)) continue;
      const cc = [...new Set(questionTokens(cl).map(toConcept))];
      if (cc.length >= 2) bestClaimCov = Math.max(bestClaimCov, cc.filter(c => qConcepts.has(c)).length / cc.length);
    }
    const wholeCov = matchedConcepts.length / titleConcepts.length;
    const strong = (matchedConcepts.length >= 3 && (wholeCov >= 0.40 || bestClaimCov >= 0.65) && (directHits.length >= 2 || (directHits.length >= 1 && qRawSet.has('$')))) || (matchedConcepts.length >= 2 && titleConcepts.length <= 4 && wholeCov >= 0.50 && directHits.length >= 2);
    if (strong) scored.push({d, score: matchedConcepts.length * 4 + directHits.length * 2 + wholeCov * 5 + bestClaimCov * 4 + (d.pin ? 2 : 0), directHits, matchedConcepts});
  }
  return scored.sort((a, b) => b.score - a.score || compareDecisionsNewestFirst(a.d, b.d, wordsByCite, cfg));
}

function claimHits({root, cfg, rawText, draftKind}) {
  const cmd = cfg?.raw?.before?.claims;
  if (!cmd || !['message', 'owner', 'general'].includes(draftKind)) return [];
  const tmp = join(root, '.git', `claims-${process.pid}.md`);
  try {
    writeFileSync(tmp, String(rawText));
    const out = spawnSync('sh', ['-c', `${cmd} "$1"`, 'claims', tmp], {cwd: root, encoding: 'utf8', timeout: 60000}).stdout || '';
    return out.split('\n').filter(l => l.startsWith('CLAIM: ')).map(l => ({p: {id: 'history-first', file: String(cmd).split(' ').find(w => /\.m?js$/.test(w)) || 'history'}, line: l.slice(7), distinct: ['not done'], rule: true, score: 15}));
  } catch { return []; } finally { try { unlinkSync(tmp); } catch {} }
}

export const defaultBeforeHooks = {
  extraRules: ctx => claimHits(ctx),
  prepareProse({procs, sentences, draftKind}) {
    const ruleDf = new Map();
    for (const p of procs) for (const s of ruleTokens(`${p.title} ${p.when} ${p.body}`)) ruleDf.set(s, (ruleDf.get(s) || 0) + 1);
    const ruleWeight = s => Math.log(Math.max(procs.length + 1, 16) / (ruleDf.get(s) || 1));
    const posStems = new Set(), negStems = new Set();
    const richSentences = sentences.map(({sent, pos, neg}) => {
      const posClauses = [], negClauses = [];
      for (const raw of pos) {
        const stems = new Set(ruleTokens(raw, true));
        if (!stems.size) continue;
        for (const st of stems) posStems.add(st);
        posClauses.push({raw, stems, first: ruleStem((raw.match(/^["']?([A-Za-z]+)/) || [])[1] || ''), toolIds: new Set(raw.toLowerCase().match(/\b[a-z][a-z0-9]*_[a-z0-9_]+\b/g) || []), passive: /\b(?:is|are|was|were|been|being)\s+\w+(?:ed|en|wn|lt|nt)\b/i.test(raw), politeAsk: DRAFT_ASK_RE.test(raw.replace(/https?:\/\/\S+/g, '')) || DRAFT_ASK_RE.test(sent.replace(/https?:\/\/\S+/g, '')), isAgent: DRAFT_AGENT_RE.test(raw)});
      }
      for (const raw of neg) {
        const stems = new Set(ruleTokens(raw, true));
        if (!stems.size) continue;
        for (const st of stems) negStems.add(st);
        negClauses.push({raw, stems});
      }
      return {sent, posClauses, negClauses};
    }).filter(s => s.posClauses.length);
    const draftInfo = {sentences: richSentences, posStems, negStems, draftKind};
    return {matchStep: (p, line, litForbids) => matchBrokenRule(extractStepRules(p, line, ruleWeight, litForbids), draftInfo, ruleWeight)};
  },
  beforeQuestions({proseBody, draftKind, decisions, wordsByCite, cfg, procs, hits}) {
    const answered = [];
    if (!decisions.length || (draftKind !== 'message' && draftKind !== 'owner' && draftKind !== 'general')) return answered;
    const qSents = splitProseSentences(proseBody.replace(/```[\s\S]*?```/g, ' ').replace(/`[^`]*`/g, ' ').replace(/https?:\/\/\S+/g, ' ').replace(/^>.*$/gm, ' ').replace(/"[^"\n]*"/g, ' '));
    const questions = [];
    for (let i = 0; i < qSents.length; i++) {
      if (!/\?\s*$/.test(qSents[i])) continue;
      if (questionTokens(qSents[i]).length >= 3) { questions.push(qSents[i]); if (i > 0 && /\b(?:that|this|it|those|these)\b/i.test(qSents[i])) questions.push(`${qSents[i - 1]} ${qSents[i]}`); }
      else if (i > 0) questions.push(qSents.slice(Math.max(0, i - 2), i + 1).join(' '));
    }
    if (!questions.length) return answered;
    const seen = new Set();
    let best = null;
    for (const q of questions) for (const item of findAnsweringDecisions(q, decisions, wordsByCite, cfg).slice(0, 2)) {
      if (!seen.has(item.d.id)) { seen.add(item.d.id); answered.push(item.d); }
      if (!best || item.score > best.score) best = item;
    }
    if (best) {
      let askProc = {id: 'decided', file: ''}, askLine = 'Never ask a question that a live decision already answers.';
      outerAsk: for (const p of procs) { const sc = procedureScopes(p); if (sc && !sc.has(draftKind)) continue; for (const step of unwrapProcedureSteps(p.body)) if (REASK_RULE_RE.test(step)) { askProc = p; askLine = step; break outerAsk; } }
      hits.push({p: askProc, line: `${askLine} It may be answered by: ${clip(best.d.title, 140)} [${best.d.id}]`, distinct: best.directHits.slice(0, 4), rule: false, reminder: true, likely: true, score: 18});
    }
    return answered;
  },
  formatReminders: ctx => formatFocusedReminders({...ctx, sharedStatusFn: sharedZipStatuses}),
};


function compileLiteralRegex(lit, bare = false) {
  const clean = String(lit || '').trim();
  if (!clean) return null;
  const fm = /^([a-z][a-z0-9._-]+)\s+-([a-zA-Z])$/.exec(clean);
  if (fm) return new RegExp(`\\b${escRegex(fm[1])}\\b[^\\n;|&\`"']*\\s-[a-zA-Z]*${escRegex(fm[2])}\\b`, 'i');
  const pre = /^[a-z0-9]/i.test(clean) ? '\\b' : '';
  const suf = bare ? '(?=\\s*(?:$|[;&|\\n`"\'.,)]|(?:to|and|or|then|first|before|after)\\b))' : (/[a-z0-9]$/i.test(clean) ? '\\b' : '');
  return new RegExp(`${pre}${escRegex(clean).replace(/\\\s+| +/g, '\\s+')}${suf}`, 'i');
}

function extractLiteralForbids(stepText, scopes) {
  const out = [], seen = new Set();
  const add = (lit, bare = false) => {
    const clean = String(lit || '').trim();
    if (clean.length < 4 || /<[^>]+>/.test(clean) || /^https?:\/\//i.test(clean) || (!/[\s/]| -[a-zA-Z]/.test(clean) && !/^[a-z0-9._-]+\.[a-z]{2,5}$/i.test(clean))) return;
    const key = `${bare ? 'b:' : ''}${clean.toLowerCase()}`;
    if (!seen.has(key)) { seen.add(key); const re = compileLiteralRegex(clean, bare); if (re) out.push({literal: clean, re, scopes}); }
  };
  const addQuoted = (phrase, extra = {}) => {
    const p = phrase.trim(), key = `q:${p.toLowerCase()}`;
    if (!seen.has(key)) { seen.add(key); out.push({literal: p, re: new RegExp(`\\b${escRegex(p).replace(/\\ /g, '\\s+')}\\b`, 'i'), scopes, ...extra}); }
  };
  for (const sent of splitProseSentences(stepText.replace(DATE_PAREN_RE, ' '))) {
    const before = out.length, sentPaths = [...sent.matchAll(/`([^`\s]*\/[^`\s]*)`/g)].map(m => m[1].replace(/\/+$/, ''));
    for (const clause of sent.split(/\s*(?:;|(?<!https?):\s+|,\s+(?:and\s+)?(?=(?:(?:it|they|we|you)\s+)?(?:never|must\s+not|do\s+not|don't)\b))\s*/i)) {
      if (/\b(?:unless|without|before|after|until|except)\b/i.test(clause)) continue;
      for (const rm of clause.matchAll(/\b(?:never|must\s+not|do\s+not|don't|no)\b((?:\s+(?:use|run|call|send|push|fetch|to|for|with|a|an|the|wide|bare|even|any|form|in|or|and)|,|\s*`[^`\n]{4,60}`)+)/gi)) {
        if (!rm[1].includes('`')) continue;
        const isBare = /\bbare\b/i.test(rm[1]);
        for (const m of rm[1].matchAll(/`([^`\n]{4,60})`/g)) add(m[1], isBare);
      }
      for (const sm of clause.matchAll(/\b(?:never|must\s+not|do\s+not|don't)\b([^.;:]*?)\bsuch\s+as\s+((?:"[^"\n]{4,80}"(?:\s*(?:,|or|and)\s*)?)+)/gi)) {
        for (const m of sm[2].matchAll(/"([^"\n]{4,80})"/g)) addQuoted(m[1], {fromSuchAs: true, rawCat: sm[1]});
      }
      if (scopes && scopes.size === 1 && scopes.has('public')) {
        for (const qm of clause.matchAll(/\b(?:never\s+(?:write|use|say)|no)\b((?:\s+(?:or|and)|,|\s*"[^"\n]{4,60}")+)/gi)) {
          for (const m of qm[1].matchAll(/"([^"\n]{4,60})"/g)) addQuoted(m[1]);
        }
      }
    }
    const forbidden = new Set(out.slice(before).map(lf => lf.literal.replace(/\/+$/, '')));
    const context = sentPaths.filter(t => !forbidden.has(t));
    if (context.length) for (const lf of out.slice(before)) lf.context = context;
  }
  return out;
}

function stripOwnerQuoteLines(body) {
  const out = [];
  let inWords = false;
  for (const line of String(body).split(/\r?\n/)) {
    const t = line.trim();
    if (/^#{1,6}\s+/.test(t)) { inWords = /^#{1,6}\s+(?:his|her|their|owner(?:'s)?|user(?:'s)?)\s+words?\b/i.test(t); out.push(line); continue; }
    if (inWords && /^[-*]\s+/.test(t)) continue;
    out.push(line.replace(/((?:his|her|their|the\s+owner(?:'s)?|owner(?:'s)?|the\s+user(?:'s)?)\s+(?:words?|goal|quote|point)[^"\n]{0,60}:\s*)"[^"\n]+"/gi, '$1""')
      .replace(/(\(\d{1,2}\s+(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)\b[^)\n]{0,30}\)\s*:\s*)"[^"\n]+"/gi, '$1""'));
  }
  return out.join('\n');
}

function splitDraftClauses(body, {stripCodeBlocks = true} = {}) {
  const src = stripCodeBlocks ? String(body).replace(/```[\s\S]*?```/g, '\n') : String(body), blocks = [];
  for (const line of src.split(/\r?\n/).filter(l => !l.trim().startsWith('>'))) {
    const t = line.trim();
    if (!t) { blocks.push(''); continue; }
    if (!blocks.length || !blocks.at(-1) || /^(?:[-*+]|\d+[.)])\s+/.test(t) || /^(?:From|To|Time|Subject):/i.test(t)) blocks.push(t);
    else blocks.push(blocks.pop() + ' ' + t);
  }
  const sentences = [];
  for (const block of blocks.filter(Boolean)) {
    for (const sent of splitProseSentences(block)) {
      if (META_RULE_RE.test(sent)) continue;
      const sub = [], outer = sent.replace(/\(([^)]*)\)/g, (_, inner) => (sub.push(inner), ' '));
      const pieces = [outer, ...sub].flatMap(s => s.split(/\s*(?:;|—|–|(?<!https?):\s+|,\s+(?:and|but|so|while|though|although|whereas|since|because|unless|until|or)\b|,\s+(?=(?:not|i|i'm|i'll|i've|we|we're|we'll|he|she|they|it|you|there|nothing|nobody|never)\b))\s*/i));
      const pos = [], neg = [];
      for (const raw of pieces) {
        const c = raw.trim();
        if (!c || /^ignore\b/i.test(c) || RESTRICTIVE_CLAUSE_RE.test(c) || HISTORICAL_ACTOR_RE.test(c)) continue;
        const wIdx = c.search(/\bwithout\b/i);
        if (wIdx > 0 && !CLAUSE_NEG_RE.test(c.slice(0, wIdx))) { pos.push(c.slice(0, wIdx).trim()); neg.push(c.slice(wIdx).trim()); continue; }
        if (CLAUSE_NEG_RE.test(c)) neg.push(c); else pos.push(c);
      }
      if (pos.length) sentences.push({sent, pos, neg});
    }
  }
  return sentences;
}

export const beforeStampFile = root => gitStateFile(root, 'recollector-before.tsv');
export function isStamped(root, text, hours = 24) {
  const file = beforeStampFile(root);
  if (!String(text).trim() || !existsSync(file)) return false;
  const hash = draftHash(text), since = Date.now() - hours * 3600e3;
  return readFileSync(file, 'utf8').split('\n').some(row => { const [h, t] = row.split('\t'); return h === hash && Date.parse(t) >= since; });
}
export const stampDraft = (root, text, note = '') => appendRowAtomic(beforeStampFile(root), `${draftHash(text)}\t${new Date().toISOString()}\t${String(note).replace(/\s+/g, ' ')}`);
export const logStop = (root, rules) => { try { appendRowAtomic(beforeStampFile(root), `stop\t${new Date().toISOString()}\t${[...new Set(rules.map(h => h.p.id))].join(',')}`); } catch {} };

export function beforeReport(root, cfg, text, opts = {}) {
  const rawText = String(text || ''), draftKind = detectDraftKind(rawText, opts.paths || [], opts.kind || ''), hooks = opts.hooks ?? defaultBeforeHooks;
  const procs = loadProcedures(root, cfg).items, decisions = loadDecisions(root, cfg).items;
  const wordsData = decisions.length ? loadWords(root, cfg) : null, wordsByCite = wordsData ? wordsData.byCite : new Map();
  const standing = decisions.length ? standingWords(root, cfg, decisions, wordsData) : [];
  const own = [...standing.map(f => f.title.slice(0, 48)).filter(t => t.length > 20), ...loadFundamentals(root, cfg).map(f => f.slice(0, 48)).filter(t => t.length > 16)];
  const body = rawText.split('\n').filter(line => !own.some(t => line.includes(t))).join('\n'), proseBody = stripOwnerQuoteLines(body);
  const stems = s => new Set(topicTokens(s).filter(w => w.length >= 4 && !COMMON.has(w) && !QUERY_FILLER.has(w) && !/^\d+$/.test(w)).map(stemOf).filter(w => w.length >= 4));
  const chunks = proseBody.split(/\n\s*\n/).flatMap(par => (par.length > 600 ? par.split(/(?<=[.!?:])\s+/) : [par])).map(stems).filter(c => c.size);
  const sentences = splitDraftClauses(proseBody), literalSentences = proseBody.includes('```') ? splitDraftClauses(proseBody, {stripCodeBlocks: false}) : sentences;
  const df = new Map();
  for (const p of procs) for (const s of stems(`${p.title} ${p.when} ${p.body}`)) df.set(s, (df.get(s) || 0) + 1);
  const weight = s => Math.log(Math.max(procs.length + 1, 16) / (df.get(s) || 1));
  const proseCtx = hooks?.prepareProse?.({procs, proseBody, sentences, draftKind}) || null;
  const hits = [], perProc = new Map();

  SECRET_SHAPE_RE.lastIndex = 0;
  const sm = SECRET_SHAPE_RE.exec(rawText), secretKind = sm ? (sm[0].startsWith('-----BEGIN') ? 'private-key' : 'api-key') : ([].concat(cfg?.raw?.secretPatterns || []).some(pat => new RegExp(pat).test(rawText)) ? 'secret-pattern' : '');
  if (secretKind) {
    let keyProc = {id: 'secrets', file: ''}, keyLine = 'Never include API keys, tokens or private keys in outgoing text.';
    outerKey: for (const p of procs) for (const step of unwrapProcedureSteps(p.body)) if (KEY_RULE_RE.test(step)) { keyProc = p; keyLine = splitProseSentences(step).find(s => KEY_RULE_RE.test(s)) || step; break outerKey; }
    hits.push({p: keyProc, line: keyLine, distinct: [secretKind], rule: true, score: 20, hard: true});
  }
  for (const h of hooks?.extraRules?.({root, cfg, rawText, draftKind, procs}) || []) hits.push(h);
  for (const entry of [].concat(cfg?.raw?.before?.forbid || [])) {
    if (!entry?.pattern) continue;
    const kinds = Array.isArray(entry.kinds) && entry.kinds.length ? new Set(entry.kinds.map(k => String(k).toLowerCase())) : null;
    if (kinds && !kinds.has(draftKind)) continue;
    const re = new RegExp(entry.pattern, entry.flags || 'i');
    if (entry.raw ? re.test(rawText) : literalSentences.some(s => s.pos.some(c => re.test(c)))) hits.push({p: {id: entry.id || 'config', file: 'records/config.json'}, line: entry.rule || `Forbidden pattern: ${entry.pattern}`, distinct: [entry.label || entry.pattern], rule: true, score: 20, hard: true});
  }
  if (draftKind === 'public') {
    let semiProc = null, semiLine = '';
    outerSemi: for (const p of procs) for (const step of unwrapProcedureSteps(p.body)) if (SEMICOLON_RULE_RE.test(step)) { semiProc = p; semiLine = step; break outerSemi; }
    if (!semiProc && existsSync(join(root, 'AGENTS.md'))) for (const l of readFileSync(join(root, 'AGENTS.md'), 'utf8').split(/\r?\n/)) if (SEMICOLON_RULE_RE.test(l)) { semiProc = {id: 'public-words', file: 'AGENTS.md'}; semiLine = l.trim(); break; }
    if (semiProc && body.replace(/```[\s\S]*?```/g, ' ').replace(/`[^`]*`/g, ' ').replace(/https?:\/\/\S+/g, ' ').replace(/&(?:#\d+|#x[0-9a-f]+|[a-z]+);/gi, ' ').includes(';')) hits.push({p: semiProc, line: semiLine, distinct: ['semicolon'], rule: true, score: 20, hard: true});
  }
  const answeredDecisions = hooks?.beforeQuestions?.({proseBody, draftKind, decisions, wordsByCite, cfg, procs, hits}) || [];
  if (draftKind === 'message' || draftKind === 'owner' || draftKind === 'general') {
    const topics = Object.entries(cfg?.raw?.before?.theirs || THEIRS_ALONE).map(([, words]) => new RegExp([].concat(words).map(w => (/^\w/.test(w) ? `\\b${escRegex(w)}\\b` : escRegex(w))).join('|'), 'i'));
    const bare = draftQuestions(proseBody).filter(q => !topics.some(re => re.test(q.context)));
    if (bare.length) hits.push({p: {id: 'theirs-alone', file: ''}, line: THEIRS_ALONE_LINE, distinct: bare.slice(0, 2).map(q => clip(q.text, 90)), rule: true, score: 19, hard: true});
    const unbuilt = proseBody.match(UNBUILT_RE) || [];
    if (unbuilt.length) hits.push({p: {id: 'unbuilt-ideas', file: ''}, line: UNBUILT_LINE, distinct: unbuilt.slice(0, 2).map(t => clip(t.trim(), 90)), rule: true, score: 18});
    for (const r of cfg?.raw?.before?.never || []) {
      const said = (proseBody.match(new RegExp(`[^.\\n]*(?:${r.match})[^.\\n]*`, 'gi')) || []).filter(s => !r.except || !new RegExp(r.except, 'i').test(s));
      if (said.length) hits.push({p: {id: r.id, file: ''}, line: r.line, distinct: said.slice(0, 2).map(t => clip(t.trim(), 90)), rule: true, score: 19});
    }
  }
  for (const p of procs) {
    const scopes = procedureScopes(p), inScope = !scopes || scopes.has(draftKind);
    for (const line of unwrapProcedureSteps(p.body)) {
      if (line.length < 12) continue;
      const lineStems = [...stems(line)], litForbids = RULE_WORD_RE.test(line) ? extractLiteralForbids(line, scopes) : [];
      let shared = [], score = 0, broken = null;
      for (const chunk of chunks) { const here = lineStems.filter(s => chunk.has(s)), sum = here.reduce((a, s) => a + weight(s), 0); if (sum > score) { score = sum; shared = here.sort((a, b) => weight(b) - weight(a)); } }
      if (inScope && litForbids.length) { const matched = litForbids.filter(lf => (!lf.scopes || lf.scopes.has(draftKind)) && (!lf.context || lf.context.some(t => rawText.includes(t))) && literalSentences.some(s => s.pos.some(c => lf.re.test(c)))).map(lf => lf.literal); if (matched.length) broken = {score: 16, distinct: matched.slice(0, 4), literal: true}; }
      if (!broken && inScope && RULE_WORD_RE.test(line) && proseCtx) broken = proseCtx.matchStep(p, line, litForbids);
      const rule = Boolean(broken?.literal);
      if (!broken && (shared.length < 2 || score < BEFORE_HIT)) continue;
      const hit = {p, line, distinct: broken ? broken.distinct : shared.slice(0, 4), rule, score: broken ? Math.max(score, broken.score) : score, reminder: !rule && RULE_WORD_RE.test(line) && inScope, likely: Boolean(broken) && !rule};
      hits.push(hit); perProc.set(p, (perProc.get(p) || 0) + hit.score);
    }
  }
  const ACTION_RE = /\b(?:launch|start|begin|kick\s+off|resume|work\s+on|build|ship|submit|post|publish|packet|send)\w*/i, wordRe = t => new RegExp(`(^|[^\\p{L}\\p{N}])${escRegex(t)}([^\\p{L}\\p{N}]|$)`, 'iu');
  const allWork = loadWork(root, cfg).items.filter(w => isLiveWork(w, cfg)), tagCounts = new Map(), titleStemDf = new Map();
  for (const w of allWork) { for (const t of w.tags || []) tagCounts.set(t.toLowerCase(), (tagCounts.get(t.toLowerCase()) || 0) + 1); for (const k of stems(w.title)) titleStemDf.set(k, (titleStemDf.get(k) || 0) + 1); }
  for (const p of procs) for (const k of stems(`${p.title} ${p.when}`)) titleStemDf.set(k, (titleStemDf.get(k) || 0) + 1);
  const genericTagSet = new Set(['promise', 'parked', 'idea', 'running', 'queued', 'blocked', 'done', 'declined', ...(cfg.areas || []).map(a => a.toLowerCase()), ...(cfg.statuses || []).map(s => s.toLowerCase())]);
  for (const w of allWork.filter(w => w.status === 'parked')) {
    const uniqueNames = (w.tags || []).filter(t => { const l = String(t || '').toLowerCase(); return l && !genericTagSet.has(l) && (tagCounts.get(l) || 0) <= 1 && (/[-/]/.test(l) || l.length >= 8); });
    const coreTitle = w.title.split(/\s*[:(]\s*/)[0] || w.title, codeIds = coreTitle.match(/\b[A-Z]{2,}(?:-[A-Z0-9]+)+\b/g) || [];
    const allUniqueNames = [...new Set([...uniqueNames, ...codeIds])], keys = codeIds.length ? [] : [...stems(coreTitle)].filter(k => k.length >= 4 && !RULE_STOP.has(k));
    if (!allUniqueNames.length && keys.length < 2) continue;
    const needStems = keys.length >= 5 ? 3 : Math.min(2, keys.length), minDf = keys.length ? Math.min(...keys.map(k => titleStemDf.get(k) || 1)) : 1, rarest = keys.filter(k => (titleStemDf.get(k) || 1) <= minDf + 1);
    for (const s of sentences) {
      let matched = null;
      for (const c of s.pos) {
        const verb = ACTION_RE.exec(c); if (!verb) continue;
        const after = c.slice(verb.index), byName = allUniqueNames.filter(t => wordRe(t).test(after));
        if (byName.length) { matched = byName; break; }
        if (keys.length >= 2) { const have = stems(after), byStem = keys.filter(k => have.has(k)); if (byStem.length >= needStems && byStem.length / keys.length >= 0.50 && rarest.some(k => have.has(k))) { matched = byStem; break; } }
      }
      if (matched) { hits.push({p: {id: `parked:${w.id}`, file: w.file || ''}, line: `PARKED: ${w.title} waits: ${w.next || 'for what the person put before it'}.`, distinct: matched, rule: false, score: 10}); break; }
    }
  }
  const {stops: citeStops, paraphrases} = checkDraftCites(root, cfg, rawText, {kind: draftKind, date: opts.date || '', wordsData});
  for (const s of citeStops) hits.push({p: {id: 'cite', file: ''}, line: s.message, distinct: [s.cite || s.span || s.kind], rule: true, score: 25, hard: true, noOk: true});
  hits.sort((a, b) => Number(b.rule) - Number(a.rule) || b.score - a.score);
  const rules = hits.filter(h => h.rule), softRules = rules.filter(h => !h.noOk), reminders = hits.filter(h => h.reminder).sort((a, b) => Number(Boolean(b.likely)) - Number(Boolean(a.likely)) || b.score - a.score).slice(0, 3);
  const out = [], read = [...perProc].sort((a, b) => b[1] - a[1]).slice(0, 3).map(([p]) => p.file);
  if (hits.length) {
    out.push(`HOW WE DO IT (kind: ${draftKind}; procedure lines this draft touches; read whole: ${read.join(', ')}):`);
    for (const h of hits.slice(0, 12)) out.push(`  ${h.rule ? 'RULE ' : ''}[${h.p.id}] ${clip(h.line, 300)}   (on: ${h.distinct.join(', ')}; ${h.score.toFixed(1)})`);
    if (hits.length > 12) out.push(`  + ${hits.length - 12} more lines in those procedures`);
  } else out.push('HOW WE DO IT: no procedure line touches this draft. If it does something the project does often, the procedure is missing: write it.');
  const decidedMeta = decisions.length ? findDecisions(root, cfg, proseBody, {decisions, wordsByCite, narrow: true, narrowLimit: 6, withMeta: true}) : [], decided = decidedMeta.map(x => x.d);
  noteShownLater(root, cfg, decided.slice(0, 6).map(d => d.id));
  if (decided.length) {
    out.push("DECIDED (the person's live decisions it touches: the draft must agree with each):");
    for (const d of decided.slice(0, 6)) {
      const q = /^> ?(.+)$/m.exec(d.body)?.[1] || '';
      out.push(`- ${d.title} [${[d.id, ...[attribution(d, wordsByCite)].filter(Boolean), ...(decisionDate(d) ? [decisionDate(d)] : [])].join(', ')}]${q ? `\n    ${clip(q, 180)}` : ''}`);
    }
  }
  const settled = [];
  if (standing.length) {
    const facts = standing.map(f => ({f, keys: settledKeys(f.title)}));
    for (const line of rawText.split('\n')) { const have = new Set(settledKeys(line)); for (const {f, keys} of facts) if (touches(keys, have) && !settled.includes(f.title)) settled.push(f.title); }
  }
  if (settled.length) out.push('SETTLED (state as fact, never doubt):', ...settled.slice(0, 5).map(t => `- ${t}`));
  const read3 = [...new Set(softRules.map(h => h.p.file).filter(Boolean))].join(', '), ruleOut = [...citeStops.map(s => s.message), ...hits.filter(h => h.noOk && h.p.id !== 'cite').map(h => `  RULE [${h.p.id}] ${clip(h.line, 300)}`)];
  if (softRules.length) {
    ruleOut.push(`RULES BROKEN${read3 ? ` (read whole: ${read3})` : ''}:`);
    for (const h of softRules.slice(0, 8)) ruleOut.push(`  RULE [${h.p.id}] ${clip(h.line, 300)}   (on: ${h.distinct.join(', ')}; ${h.score.toFixed(1)})`);
    const contradicted = [...answeredDecisions], seenC = new Set(contradicted.map(d => d.id));
    if (proseCtx) for (const d of decided) if (!seenC.has(d.id) && proseCtx.matchStep({title: d.title, when: ''}, d.title, [])) { seenC.add(d.id); contradicted.push(d); }
    if (contradicted.length) ruleOut.push('DECISIONS CONTRADICTED:', ...contradicted.slice(0, 3).map(d => `- ${clip(d.title, 220)} [${d.id}]`));
  }
  const reminderOut = hooks?.formatReminders ? hooks.formatReminders({root, cfg, rawText, draftKind, procs, reminders, decidedMeta, wordsByCite}) : reminders.map(h => `  ${h.likely ? 'MAY BREAK ' : ''}[${h.p.id}] ${clip(h.line, h.likely ? 300 : 160)}${h.likely ? `   (on: ${h.distinct.join(', ')})` : ''}`);
  const parkedOut = hits.filter(h => String(h.p.id).startsWith('parked:')).slice(0, 3).map(h => `  ${clip(h.line, 220)}`);
  return {out, rules, hits, decided, ruleOut, reminderOut, parkedOut, draftKind, citeStops, paraphrases, askReminders: unrecordedAskReminders(allWork, proseBody, draftKind), noDecidedOut: formatNoDecided(decided)};
}

function readDraftWithPaths(root, rest) {
  if (!rest.length || (rest.length === 1 && rest[0] === '-')) return {text: process.stdin.isTTY ? '' : readFileSync(0, 'utf8'), paths: []};
  const paths = rest.map(a => [resolve(process.cwd(), a), resolve(root, a)].find(p => existsSync(p) && statSync(p).isFile()));
  return paths.every(Boolean) ? {text: paths.map(p => readFileSync(p, 'utf8')).join('\n'), paths} : {text: rest.join(' '), paths: []};
}

export function cmdBefore(root, cfg, flags, rest, hooks = defaultBeforeHooks) {
  if (flags.stamped !== undefined) {
    const text = readDraftWithPaths(root, flags.stamped === true ? rest : [flags.stamped, ...rest]).text;
    if (isStamped(root, text)) { console.log('checked'); return; }
    console.log('not checked: run `recollector before <this file>` and obey what it prints, then send it'); process.exitCode = 4; return;
  }
  for (const l of hooks?.beforeTopLines?.(root, cfg) || []) console.log(l);
  const {text, paths} = readDraftWithPaths(root, rest);
  if (!text.trim()) fail('usage: recollector before <draft file...|-|text> [--kind KIND] [--ok "<why it obeys the rules it prints>"] [--show]');
  const {out, rules, ruleOut, reminderOut, parkedOut, citeStops, paraphrases, askReminders, noDecidedOut} = beforeReport(root, cfg, text, {paths, kind: optionText(flags.kind), hooks});
  const hardRules = rules.filter(r => r.noOk), softRules = rules.filter(r => !r.noOk);
  for (const p of proceduresOn(root, cfg, text)) console.log(printProcedure(p, root, cfg) + '\n');
  if (flags.show) { console.log(out.join('\n')); for (const s of citeStops) console.log(s.message); if (flags.ok === undefined) for (const l of [...paraphrases, ...askReminders]) console.log(l); }
  else {
    if (flags.ok === undefined && ruleOut.length) console.log(ruleOut.join('\n')); else if (hardRules.length) console.log(ruleOut.filter(l => citeStops.some(s => s.message === l) || l.startsWith('  RULE [') && hardRules.some(h => l.includes(`[${h.p.id}]`))).join('\n'));
    if (flags.ok === undefined) for (const l of [...paraphrases, ...askReminders]) console.log(l);
    if (noDecidedOut.length) console.log(noDecidedOut.join('\n'));
    if (reminderOut.length && (!rules.length || flags.ok !== undefined)) console.log(`REMINDERS (non-blocking):\n${reminderOut.join('\n')}`);
    if (parkedOut.length) console.log(`PARKED (this draft starts work that waits):\n${parkedOut.join('\n')}`);
  }
  if (hardRules.length) { logStop(root, rules); console.log(`STOP: fix the ${hardRules.length} stop(s) above (--ok does not clear them).`); process.exitCode = 3; return; }
  if (softRules.length && flags.ok === undefined) { logStop(root, softRules); console.log(`STOP: the draft breaks ${softRules.length} RULE line(s) above. Change the draft to obey each one. If it already obeys them, rerun with --ok "<why>".`); process.exitCode = 3; return; }
  const waived = flags.ok !== undefined && softRules.length ? ` [rules: ${[...new Set(softRules.map(h => h.p.id))].join(',')}]` : '';
  stampDraft(root, text, flags.ok === undefined ? '' : `ok: ${flags.ok}${waived}`);
  console.log(`PASS (stamped ${draftHash(text).slice(0, 10)}): send it as checked. Anything you change after this goes through before again.`);
}
