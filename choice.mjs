import {existsSync, readFileSync} from 'node:fs';
import {CLOSED_STATUSES, COMMON, RULE_STOP, WORK_KEY_ORDER, citedWords, clip, draftQuestions, escRegex, fail, findRecord, formatAge, formatList, getClockParts, gitStateFile, isRelayPrompt, loadDecisions, loadWords, loadWork, nowInZone, optionBody, optionText, parseList, parseTimestamp, serializeFrontMatter, slugify, stampMs, withRecordsLock, writeFileAtomic, writeItem, withLog} from './core.mjs';
import {assertCites} from './cite.mjs';

const WAIT_RE = /\b(?:after|later|once|waits?|waiting|park(?:ed|ing)?|defer(?:red|ring)?|hold(?:ing)?|postpone[ds]?|pause[ds]?|until|put\s+off|not\s+yet|not\s+now|next\s+release|for\s+now|back\s*burner|save\s+for|leave\s+[\w\s]{0,20}for\s+later|come\s+back\s+to)\b/i;
const CHOICE_STOP = new Set([
  'should', 'build', 'want', 'pick', 'choose', 'chose', 'option', 'options',
  'which', 'between', 'skip', 'only', 'also', 'both', 'else', 'more', 'please',
  'next', 'first', 'instead', 'make', 'ship', 'use', 'with', 'that', 'this',
]);
const NO_DECISION_RE = /^No:\s+(.+?)(?:\s+\(the person (?:chose|declined)\b|$)/i;

export const parsePipeList = val => (val ? String(val).split('|').map(s => s.trim()).filter(Boolean) : []);
const normOpt = s => String(s || '').trim().toLowerCase().replace(/\s+/g, ' ');
const stemWord = w => (w.length > 3 ? w.replace(/(?:ing|ed|es|s|e)$/, '') : w);

export function choiceStems(text) {
  const tokens = String(text || '').normalize('NFC').toLowerCase().match(/[\p{L}\p{N}]{3,}/gu) || [];
  const out = new Set();
  for (const t of tokens) {
    if (COMMON.has(t) || RULE_STOP.has(t) || CHOICE_STOP.has(t) || /^\d+$/.test(t)) continue;
    const s = stemWord(t);
    if (s.length >= 3 && !COMMON.has(s) && !RULE_STOP.has(s) && !CHOICE_STOP.has(s)) out.add(s);
  }
  return out;
}

export const quoteHoldsWait = text => WAIT_RE.test(String(text || ''));

export function hasPersonWaitWords(root, cfg, cites, wordsData = null) {
  if (!cites || !cites.length) return false;
  const byCite = (wordsData || loadWords(root, cfg)).byCite;
  return cites.some(c => {
    const w = byCite.get(c);
    return Boolean(w && w.source !== 'relay' && !isRelayPrompt(w.quote) && quoteHoldsWait(w.quote));
  });
}

export const formatNoDecided = decided => {
  const list = (decided || []).filter(d => /^No:\s+/i.test(d.title));
  return list.length ? ["DECIDED (the person's live decisions it touches):", ...list.slice(0, 6).map(d => `- ${d.title} [${d.id}]`)] : [];
};

export function resolveParkStatus(root, cfg, rawNewStatus, prevStatus, opts, addedWords, addedMap) {
  const parkRejected = rawNewStatus === 'parked' && prevStatus !== 'parked' && !hasPersonWaitWords(root, cfg, addedWords, addedMap ? {byCite: addedMap} : null);
  return {parkRejected, newStatus: parkRejected ? prevStatus : rawNewStatus, agentNote: parkRejected ? String(opts.next || opts.note || '').trim() : ''};
}

export function applyAskFields(meta, opts, now, cfg, changes = []) {
  if (opts.ask !== undefined) {
    const ask = String(opts.ask === true ? '' : opts.ask).trim();
    if (!ask || /^(?:none|clear|-)$/i.test(ask)) {
      delete meta.question; delete meta.options; delete meta.asked;
      changes.push('question cleared');
    } else {
      const p = getClockParts(new Date(now.epochMs), cfg.timezone);
      meta.question = ask;
      meta.asked = `${now.dateStr} ${p.hour}:${p.minute}:${p.second} ${now.tzLabel}`;
      delete meta.answered;
      changes.push('question set');
    }
  }
  if (opts.options !== undefined) {
    const list = parsePipeList(opts.options === true ? '' : opts.options);
    if (list.length) { meta.options = list.join('|'); changes.push(`options -> ${meta.options}`); }
    else { delete meta.options; changes.push('options cleared'); }
  }
}

function optionCovered(opt, namedEntries) {
  const target = normOpt(opt);
  if (!target) return true;
  return namedEntries.some(raw => {
    const n = normOpt(raw);
    if (n === target) return true;
    if (target.length >= 3) return new RegExp(`(?:^|[^a-z0-9])${escRegex(target)}(?=$|[^a-z0-9])`, 'i').test(n);
    return false;
  });
}

export function matchNoDecisions(decisions, text) {
  const body = String(text || '').split(/\r?\n/).filter(l => !l.trim().startsWith('>')).join('\n');
  const hits = [];
  for (const d of decisions || []) {
    if (d.status !== 'live') continue;
    const m = NO_DECISION_RE.exec(d.title || '');
    if (!m) continue;
    const opt = m[1].trim();
    if (!opt) continue;
    let matched = false;
    if (opt.length === 1) {
      const re = opt === 'A'
        ? new RegExp(`(?<![A-Za-z0-9])A(?![A-Za-z0-9])(?!\\s+[a-z])`)
        : new RegExp(`(?<![A-Za-z0-9])${escRegex(opt)}(?![A-Za-z0-9])`);
      matched = re.test(body);
    } else {
      const re = new RegExp(`(?<![\\p{L}\\p{N}])${escRegex(opt).replace(/\s+/g, '\\s+')}(?![\\p{L}\\p{N}])`, 'iu');
      matched = re.test(body);
    }
    if (matched) hits.push(d);
  }
  return hits;
}

export function unrecordedAskReminders(workItems, proseBody, draftKind) {
  if (draftKind !== 'owner') return [];
  const qs = draftQuestions(proseBody);
  if (!qs.length) return [];
  const asked = (workItems || []).filter(w => !CLOSED_STATUSES.has(w.status) && Boolean(w.question));
  const askedData = asked.map(w => ({
    norm: normOpt(w.question),
    stems: choiceStems(`${w.title} ${w.question} ${(w.options || []).join(' ')}`),
  }));
  const out = [];
  for (const q of qs) {
    const qNorm = normOpt(q.text), qStems = choiceStems(q.text);
    const covered = askedData.some(a => {
      if (a.norm === qNorm || (a.norm.length >= 12 && (a.norm.includes(qNorm) || qNorm.includes(a.norm)))) return true;
      let shared = 0;
      for (const s of qStems) if (a.stems.has(s)) shared++;
      return shared >= 2;
    });
    if (!covered) out.push(`ASK: record it with item update <id> --ask ("${clip(q.text, 90)}")`);
    if (out.length >= 3) break;
  }
  return out;
}

export function cmdDecideChoice(root, cfg, flags, pos, writeSingleDecision) {
  const now = nowInZone(cfg);
  const chose = optionText(flags.chose);
  const notList = parsePipeList(flags.not === true ? '' : flags.not);
  const openList = parsePipeList(flags.open === true ? '' : flags.open);
  const questionId = optionText(flags.question);
  if (!chose && !notList.length) fail('usage: recollector decide --chose "<choice>" [--not "b|c"] [--open "d"] --words CITE [--question ITEM] [--done]');

  const cites = parseList(optionText(flags.words));
  const wordsData = loadWords(root, cfg);
  const byCite = citedWords(root, cfg, cites);
  const extraBody = flags.body !== undefined ? optionBody(flags.body) : '';
  assertCites(root, cfg, [chose, ...notList, ...openList, extraBody].filter(Boolean).join('\n'), wordsData);

  const personCites = [];
  for (const c of cites) {
    if (byCite.get(c)?.source === 'relay') { console.warn(`Warning: ${c} is a relay (source: relay), not the person's words — not quoted`); continue; }
    personCites.push(c);
  }
  if (openList.length && !personCites.length) fail('--open requires --words <cite> from the person\'s words showing they left it open');

  let item = null, matchedByTopic = false;
  if (questionId === 'none') {
  } else if (questionId) {
    item = findRecord(root, cfg, 'work', questionId, loadWork);
    if (!item) fail(`work item not found: ${questionId}`);
  } else {
    const spoken = personCites.map(c => String(byCite.get(c)?.time || '').slice(0, 16)).sort().pop() || '';
    const asked = loadWork(root, cfg).items.filter(w => !CLOSED_STATUSES.has(w.status) && Boolean(w.question) && !(spoken && String(w.meta.asked || '').slice(0, 16) > spoken));
    const citedText = personCites.map(c => byCite.get(c)?.quote || '').join(' ');
    const queryStems = choiceStems(citedText || [chose, ...notList, ...openList].join(' '));
    const matches = [];
    for (const w of asked) {
      const iStems = choiceStems(`${w.title} ${w.question} ${(w.options || []).join(' ')} ${(w.tags || []).join(' ')}`);
      const shared = [...queryStems].filter(s => iStems.has(s));
      if (shared.length >= 3) matches.push({w, shared: shared.length});
    }
    if (matches.length === 1) { item = matches[0].w; matchedByTopic = true; }
    else if (matches.length > 1) {
      const list = matches.map(m => `${m.w.id} ("${clip(m.w.question, 60)}")`).join(', ');
      fail(`multiple asked items match these words: ${list}. Name one with --question <id>`);
    }
  }

  if (item) {
    const itemOpts = parsePipeList(item.meta.options);
    if (itemOpts.length) {
      const named = [...parsePipeList(chose), ...(chose ? [chose] : []), ...notList, ...openList];
      const missing = itemOpts.filter(o => !optionCovered(o, named));
      if (missing.length) fail(`options left open: ${missing.join(', ')} (--not ${missing.join('|')}, or --open ${missing.join('|')} with their words)`);
    }
  }

  const specs = [];
  if (chose) specs.push({title: chose, id: slugify(optionText(flags.name) || chose), isChose: true});
  for (const opt of notList) {
    const noTitle = chose ? `No: ${opt} (the person chose ${chose} instead)` : `No: ${opt} (the person declined)`;
    specs.push({title: noTitle, id: slugify(noTitle), isChose: false});
  }
  const allIds = specs.map(s => s.id);
  const baseTopics = optionText(flags.topics);

  for (const spec of specs) {
    const siblingIds = allIds.filter(id => id !== spec.id);
    const extraBeside = spec.isChose && flags.beside !== undefined && flags.beside !== true ? parseList(optionText(flags.beside)) : [];
    const subFlags = {
      ...(spec.isChose ? flags : {area: flags.area, spec: flags.spec, words: flags.words, topics: baseTopics}),
      name: spec.id,
      beside: formatList([...extraBeside, ...siblingIds]) || (spec.isChose ? flags.beside : undefined),
      body: spec.isChose && flags.body !== undefined ? extraBody : undefined,
    };
    delete subFlags.chose; delete subFlags.not; delete subFlags.open; delete subFlags.question; delete subFlags.done;
    writeSingleDecision(root, cfg, subFlags, [spec.title], {skipLesson: !spec.isChose});
  }

  if (!item) {
    console.log('no asked item matched; no item was closed.');
    return;
  }

  const answerCite = personCites[0] || cites[0] || now.stamp;
  const summaryParts = [
    chose ? `chose ${chose}` : '',
    notList.length ? `not ${notList.join(', ')}` : '',
    openList.length ? `open ${openList.join(', ')}` : '',
  ].filter(Boolean).join('; ');

  if (flags.done) {
    writeItem(root, cfg, 'done', {id: item.meta.id, words: personCites, outcome: `answered (${answerCite}): ${summaryParts}`});
    console.log(`closed question on ${item.meta.id}${matchedByTopic ? ' (matched by topic)' : ''} (done)`);
    return;
  }

  withRecordsLock(root, () => {
    const meta = {...item.meta};
    delete meta.question;
    delete meta.options;
    delete meta.agent_note;
    meta.answered = answerCite;
    meta.words = formatList([...parseList(meta.words), ...personCites]);
    meta.next = chose ? (openList.length ? `${chose} (left open: ${openList.join(', ')})` : chose) : `declined: ${notList.join(', ')}`;
    if (meta.status === 'waiting on the owner') meta.status = 'running';
    meta.updated = now.stamp;
    const logLine = `- ${now.stamp}: answered (${answerCite}): ${summaryParts}`;
    const rawBody = (item.body || '').trim();
    const body = withLog(rawBody, logLine);
    writeFileAtomic(item.absPath, serializeFrontMatter(meta, body, WORK_KEY_ORDER));
    console.log(`closed question on ${meta.id}${matchedByTopic ? ' (matched by topic)' : ''} (answered ${answerCite})`);
  });
}

function wordEpochMs(w, cfg, nowZ) {
  const stamp = w.time || w.date || '';
  if (/\d{2}:\d{2}:\d{2}/.test(stamp)) return stampMs(stamp, cfg, nowZ);
  const tm = /^(\d{4}-\d{2}-\d{2})\s+(\d{2}:\d{2})(.*)$/.exec(stamp.trim());
  const im = /^w-\d{8}-(\d{2})(\d{2})(\d{2})/.exec(w.id || '');
  if (tm && im && tm[2] === `${im[1]}:${im[2]}`) {
    return parseTimestamp(`${tm[1]} ${tm[2]}:${im[3]}${tm[3]}`, nowZ.offsetMs, cfg.timezone)?.epochMs ?? stampMs(stamp, cfg, nowZ);
  }
  return stampMs(stamp, cfg, nowZ);
}

function extractCandidateOptions(w) {
  const sources = [w.title || ''];
  const log = (w.body || '').split(/^## Log\b/m)[1] || '';
  for (const line of log.split('\n')) {
    if (/\b(?:options?|ask|question)\b|\bor\b|\bvs\.?\b|\|/i.test(line)) sources.push(line.replace(/^- [^:]+:\s*/, ''));
  }
  const found = [], seen = new Set();
  const pushOpt = raw => {
    const clean = String(raw || '').replace(/^(?:should\s+we\s+)?(?:build|ship|pick|choose|use|make|want)\s+(?:the\s+)?/i, '').replace(/[?!.,;]+$/, '').trim();
    if (clean.length < 2 || clean.length > 80) return;
    const key = clean.toLowerCase();
    if (!seen.has(key)) { seen.add(key); found.push(clean); }
  };
  for (const src of sources) {
    const core = src.includes(': ') ? src.slice(src.indexOf(': ') + 2) : src;
    if (/\s+(?:or|vs\.?)\s+|\|/i.test(core)) {
      for (const part of core.split(/\s+(?:or|vs\.?)\s+|\|/i)) pushOpt(part);
    }
  }
  return found;
}

export function choiceBoardLines(root, cfg, workItems, wordsData, decisions, lane, nowZ, compact = false, L = null, recordLeftOpen = true) {
  const out = [];
  const laneWork = (workItems || []).filter(w => (!lane || (w.meta?.lane || '') === lane.id) && !CLOSED_STATUSES.has(w.status));
  const asked = laneWork.filter(w => Boolean(w.question)).sort((a, b) => stampMs(a.asked || a.updated, cfg, nowZ) - stampMs(b.asked || b.updated, cfg, nowZ));
  const askedIds = new Set(asked.map(w => w.id));

  if (asked.length) {
    out.push(`WAITING ON THE PERSON (${asked.length}):`);
    for (const w of asked.slice(0, compact ? 4 : Infinity)) {
      const ms = stampMs(w.asked || w.updated, cfg, nowZ), age = ms ? formatAge(Math.max(0, nowZ.epochMs - ms)) : 'no time';
      const optsPart = w.options?.length && !compact ? ` | options: ${w.options.join(' | ')}` : '';
      out.push(`- ${clip(w.title, L ? L.title : 90)} | ask: ${clip(w.question, L ? (L.next || 50) : 110)}${optsPart} (${age} ago) [${w.id.slice(0, 40)}]`);
    }
    if (compact && asked.length > 4) out.push(`  + ${asked.length - 4} more: recollector board${lane ? ` ${lane.id}` : ''}`);
  }

  for (const w of asked) {
    const askedMs = stampMs(w.asked || w.updated, cfg, nowZ);
    const qStems = choiceStems(`${w.question} ${(w.options || []).join(' ')}`);
    if (qStems.size < 3) continue;
    let best = null;
    for (const e of wordsData?.allEntries || []) {
      if (e.source === 'relay' || isRelayPrompt(e.quote)) continue;
      const eMs = wordEpochMs(e, cfg, nowZ);
      if (!eMs || eMs <= askedMs) continue;
      const eStems = choiceStems(e.quote);
      let shared = 0;
      for (const s of qStems) if (eStems.has(s)) shared++;
      if (shared >= 3 && (!best || eMs > best.eMs || (eMs === best.eMs && shared > best.shared))) best = {e, eMs, shared};
    }
    if (best) {
      out.push(`ANSWERED? ${w.id}: ${best.e.cite} "${clip(best.e.quote.replace(/\s+/g, ' '), 100)}" may answer "${clip(w.question, 80)}": decide --chose ... --question ${w.id}`);
    }
  }

  const answered = laneWork.filter(w => Boolean(w.answered) && !w.question);
  if (answered.length) {
    const stateFile = gitStateFile(root, 'recollector-left-open.json');
    let shown = {};
    try { if (existsSync(stateFile)) shown = JSON.parse(readFileSync(stateFile, 'utf8')) || {}; } catch {}
    let dirty = false;
    const allDecs = decisions || loadDecisions(root, cfg).items;
    for (const w of answered) {
      const key = `${w.id}:${w.answered}`;
      if (shown[key]) continue;
      const citeDecs = allDecs.filter(d => d.status === 'live' && d.words.includes(w.answered));
      if (!citeDecs.length || citeDecs.some(d => /^No:\s+/i.test(d.title))) continue;
      const chosenText = `${citeDecs.map(d => d.title).join(' ')} ${w.next || ''}`.toLowerCase();
      const logOpen = /answered\b[^\n]*\bopen\s+([^\n]+)/i.exec(w.body || '')?.[1]?.toLowerCase() || '';
      const missing = extractCandidateOptions(w).filter(opt => {
        const low = opt.toLowerCase();
        if (chosenText.includes(low) || logOpen.includes(low)) return false;
        const oStems = [...choiceStems(opt)];
        if (oStems.length && oStems.every(s => chosenText.includes(s) || logOpen.includes(s))) return false;
        return true;
      });
      if (missing.length) {
        out.push(`OPTION LEFT OPEN: ${w.id} names "${missing[0]}" not in the chosen decision (${w.answered}): decide --not "${missing[0]}" --words ${w.answered} (or --open "${missing[0]}")`);
        shown[key] = true;
        dirty = true;
      }
    }
    if (dirty && recordLeftOpen) { try { writeFileAtomic(stateFile, JSON.stringify(shown)); } catch {} }
  }

  return {lines: out, askedIds};
}

export function markLeftOpenShown(root, cfg, workItems, decisions, lane) {
  choiceBoardLines(root, cfg, workItems, null, decisions, lane, nowInZone(cfg), true, null, true);
}

const ASK_STOP = new Set('a an and any are as at be been but by can could did do does for from had has have he her his how i if in into is it its just me my not now of on one or our out quick she should so still that the their them then there these they thing this those to too up us was we were what when where which who why will with would yes yet you your'.split(' '));
export const askTokens = text => [...new Set((String(text).toLowerCase().replace(/['’]s\b/g, '').match(/[a-z0-9]{2,}/g) || []).filter(t => !ASK_STOP.has(t)).map(t => t.replace(/(?:ing|ed|es|s)$/, m => (t.length - m.length >= 3 ? '' : m))))];

export function questionsIn(text) {
  const flat = String(text || '').replace(/```[\s\S]*?```/g, ' ').replace(/^>.*$/gm, ' ').replace(/https?:\/\/\S+/g, ' ').replace(/[*_`]/g, '');
  return flat.split(/(?<=[.!?:])\s+|\n+/).map(s => s.trim()).filter(s => /\?["')\]]*$/.test(s));
}

export function answeredAlready(root, cfg, text, {days = 14, today = new Date().toISOString().slice(0, 10)} = {}) {
  const asked = questionsIn(text).map(question => ({question, have: askTokens(question)})).filter(q => q.have.length >= 3);
  if (!asked.length) return [];
  const since = new Date(Date.parse(today) - days * 86400000).toISOString().slice(0, 10), found = [];
  const words = loadWords(root, cfg).allEntries.filter(w => w.date >= since && w.quote && w.context.startsWith('answering:')).reverse();
  for (const {question, have} of asked) for (const word of words) {
    const before = questionsIn(word.context.slice(10)).find(c => {
      const theirs = askTokens(c), both = have.filter(t => theirs.includes(t)).length;
      return both >= 3 && both / Math.min(have.length, theirs.length) >= 0.75;
    });
    if (before) { found.push({question, asked: before, word}); break; }
  }
  return found;
}

export const answeredLines = found => found.map(({question, word}) => `ALREADY ANSWERED "${question.slice(-160)}": ${word.time || word.date}, "${word.quote.replace(/\s+/g, ' ').slice(0, 260)}" [${word.cite}]`);
