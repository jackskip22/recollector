// before-focus.mjs: keep non-blocking `before` reminders focused on the exact matching rule,
// high-confidence live decisions, and public-only style procedures when checking public text.
import {
  COMMON, RULE_STOP, RULE_WORD_RE, clip, procedureScopes, searchText, unwrapProcedureSteps,
} from './core.mjs';

const stem = w => (w.length > 3 ? w.replace(/(?:ing|ed|es|s|e)$/, '') : w);
function stemSet(text) {
  const out = new Set();
  for (const m of searchText(text).match(/[a-z0-9]{2,}/g) || []) {
    if (RULE_STOP.has(m) || COMMON.has(m)) continue;
    out.add(stem(m));
  }
  return out;
}

function splitStepSentences(body) {
  const slots = [];
  const mask = m => (slots.push(m), `__M${slots.length - 1}__`);
  const masked = String(body || '')
    .replace(/`[^`\n]+`/g, mask)
    .replace(/https?:\/\/\S+/g, mask)
    .replace(/["“][^"”\n]+["”]/g, mask)
    .replace(/\([^()\n]{4,120}\)/g, mask)
    .replace(/\b\d+(?:\.\d+)+\b/g, mask);
  const parts = masked.split(/(?<=[.!?])\s+(?=[A-Z0-9"'“(\[_`])|(?<=__M\d+__[.!?])\s+(?=[A-Z0-9"'“(\[_`])/);
  return parts.map(p => p.replace(/__M(\d+)__/g, (_, i) => slots[Number(i)]).trim()).filter(Boolean);
}

// Pick the sentence(s) inside a long procedure step that actually matched the draft,
// so newer rules appended to the end of a step are never clipped off at char 160.
export function focusStepSnippet(line, distinct = [], rawText = '', maxLen = 200) {
  const clean = String(line || '').replace(/\s+/g, ' ').trim();
  if (clean.length <= maxLen) return clean;
  const numM = /^(\d+\.\s+)/.exec(clean);
  const prefix = numM ? numM[1] : '';
  const body = numM ? clean.slice(prefix.length) : clean;
  const sentences = splitStepSentences(body);
  if (sentences.length <= 1) return clip(clean, maxLen);

  const distinctStems = new Set((distinct || []).flatMap(t => [...stemSet(t), stem(searchText(t))]).filter(Boolean));
  const draftStems = stemSet(rawText);
  let bestIdx = 0, bestScore = -1;
  const scores = sentences.map((s, idx) => {
    const sStems = stemSet(s);
    let sc = 0;
    for (const k of distinctStems) if (sStems.has(k)) sc += 3;
    for (const k of draftStems) if (sStems.has(k)) sc += 1.5;
    if (sc > 0 && RULE_WORD_RE.test(s)) sc += 1;
    // Slight preference for later sentences when tied (newer appended rules sit at the end).
    if (sc > 0) sc += idx * 0.05;
    if (sc > bestScore) { bestScore = sc; bestIdx = idx; }
    return sc;
  });

  if (bestScore <= 0) return clip(clean, maxLen);
  let picked = bestIdx > 0 ? `... ${sentences[bestIdx]}` : sentences[bestIdx];
  if (bestIdx + 1 < sentences.length && scores[bestIdx + 1] > 0 && prefix.length + picked.length + sentences[bestIdx + 1].length + 1 <= maxLen) {
    picked += ' ' + sentences[bestIdx + 1];
  }
  return clip(prefix + picked, maxLen);
}

// High-confidence live decisions touched by a draft, shown non-blocking in default `before`.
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

// When checking public text (--kind public), remind of public-only scoped procedures even when keywords do not overlap.
export function publicScopeReminders(procs = [], reminders = [], draftKind = 'general') {
  if (draftKind !== 'public') return [];
  const covered = new Set((reminders || []).map(h => h.p?.id).filter(Boolean));
  const out = [];
  for (const p of procs || []) {
    if (!p || covered.has(p.id) || /^Retired:/i.test(p.title || '') || p.id.startsWith('product-')) continue;
    const scopes = procedureScopes(p);
    if (!scopes || scopes.size !== 1 || !scopes.has('public')) continue;
    const allSteps = unwrapProcedureSteps(p.body).filter(s => s.length >= 12);
    const numbered = allSteps.filter(s => /^\d+\.\s/.test(s));
    const pool = numbered.length ? numbered : allSteps;
    const picked = [...pool.filter(s => RULE_WORD_RE.test(s)), ...pool.filter(s => !RULE_WORD_RE.test(s))].slice(0, 3);
    for (const step of picked) out.push(`  [${p.id}] ${clip(step, 180)}`);
    if (out.length >= 3) break;
  }
  return out;
}

const ATTACH_CONTEXT_RE = /\b(?:attach(?:ed|ing)?|upload(?:ed|ing)?|launch(?:ed|ing)?|send(?:ing)?|chat|packet|zip)\b/i;

// Non-blocking reminder when a launch/upload draft asks to attach the same .zip twice, or one already recorded as sent.
export function sharedZipReminders({root = '', cfg = null, rawText = '', sharedStatusFn = null} = {}) {
  const text = String(rawText || '');
  if (!text.includes('.zip') || !ATTACH_CONTEXT_RE.test(text)) return [];
  const lines = text.split(/\r?\n/);
  const lineHits = new Map();
  for (let i = 0; i < lines.length; i++) {
    const seenOnLine = new Set();
    for (const m of lines[i].matchAll(/\b([A-Za-z0-9][A-Za-z0-9._-]*\.zip)\b/gi)) {
      const name = m[1];
      if (!seenOnLine.has(name.toLowerCase())) {
        seenOnLine.add(name.toLowerCase());
        const key = name.toLowerCase();
        const cur = lineHits.get(key) || {name, count: 0};
        cur.count++;
        lineHits.set(key, cur);
      }
    }
  }
  const out = [];
  const dupes = [...lineHits.values()].filter(x => x.count >= 2);
  for (const d of dupes) {
    out.push(`  SHARED ZIP: ${d.name} is named on ${d.count} lines in this draft — attach each shared zip to one chat only, never ask to upload it twice.`);
  }
  if (root && cfg && sharedStatusFn && lineHits.size) {
    try {
      const st = sharedStatusFn(root, cfg);
      const dupKeys = new Set(dupes.map(d => d.name.toLowerCase()));
      for (const [key, {name}] of lineHits) {
        if (dupKeys.has(key)) continue;
        const onM = (st.onMachine || []).find(e => e.name.toLowerCase() === key);
        if (onM) {
          out.push(`  SHARED ZIP: ${name} is already on the machine (sent with ${onM.packet}) — do not ask to upload it again.`);
          continue;
        }
        const pend = (st.pending || []).find(e => e.name.toLowerCase() === key);
        if (pend && !text.includes(pend.packet)) {
          out.push(`  SHARED ZIP: ${name} is already pending with ${pend.packet} in this batch — attach it to one chat only.`);
        }
      }
    } catch {}
  }
  return out;
}

export function formatFocusedReminders({root = '', cfg = null, rawText = '', draftKind = 'general', procs = [], reminders = [], decidedMeta = [], extraLines = [], sharedStatusFn = null}) {
  const stepLines = (reminders || []).map(h => {
    const maxLen = h.likely ? 300 : 200;
    const snippet = focusStepSnippet(h.line, h.distinct, rawText, maxLen);
    return `  ${h.likely ? 'MAY BREAK ' : ''}[${h.p.id}] ${snippet}${h.likely ? `   (on: ${h.distinct.join(', ')})` : ''}`;
  });
  return [
    ...sharedZipReminders({root, cfg, rawText, sharedStatusFn}),
    ...stepLines,
    ...publicScopeReminders(procs, reminders, draftKind),
    ...topDecidedReminders(decidedMeta, {max: 3}),
    ...(extraLines || []),
  ];
}
