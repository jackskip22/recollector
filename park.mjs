import {existsSync, unlinkSync} from 'node:fs';
import {join} from 'node:path';
import {clip, extractCitedWordIds, fail, loadWords, loadWork, isLiveWork, nowInZone, optionText, serializeFrontMatter, slugify, writeFileAtomic} from './core.mjs';
import {loadParked, parkedTopicOf} from './park-topics.mjs';

const cites = (root, cfg, flags) => {
  const ids = [...extractCitedWordIds(optionText(flags.words))];
  if (!ids.length) fail('park and unpark take the person\'s words: --words <date>#w-<id>');
  const byCite = loadWords(root, cfg).byCite;
  for (const id of ids) if (!byCite.has(id)) fail(`no such words: ${id}`);
  return ids;
};

export function cmdPark(root, cfg, flags, pos) {
  const title = optionText(pos.join(' ')) || fail('usage: recollector park "<topic>" --match "<regex>" [--except "<regex>"] --words <cite>');
  const match = optionText(flags.match) || fail('park needs --match "<regex>" over an item\'s title, tags and area');
  const except = optionText(flags.except);
  for (const r of [match, except]) if (r) try { new RegExp(r, 'i'); } catch (e) { fail(`bad regex ${r}: ${e.message}`); }
  const words = cites(root, cfg, flags), id = slugify(title), file = join(root, cfg.recordsDir, 'parked', `${id}.md`);
  writeFileAtomic(file, serializeFrontMatter({id, title, match, except, words: words.join(', '), since: nowInZone(cfg).stamp}, '', ['id', 'title', 'match', 'except', 'words', 'since']));
  const hits = loadWork(root, cfg).items.filter(w => isLiveWork(w, cfg) && w.parkedBy === id);
  console.log(`parked ${id}: ${hits.length} live item${hits.length === 1 ? '' : 's'} now read as parked (recollector parked ${id} lists them)`);
}

export function cmdUnpark(root, cfg, flags, pos) {
  const id = optionText(pos[0]) || fail('usage: recollector unpark <topic-id> --words <cite>');
  const file = join(root, cfg.recordsDir, 'parked', `${id}.md`);
  if (!existsSync(file)) fail(`no parked topic ${id} (recollector parked lists them)`);
  cites(root, cfg, flags);
  unlinkSync(file);
  console.log(`unparked ${id}: its items are live work again (Git keeps the topic)`);
}

export function cmdParked(root, cfg, pos) {
  const topics = loadParked(root, cfg), items = loadWork(root, cfg).items.filter(w => isLiveWork(w, cfg) && w.status === 'parked');
  const one = optionText(pos[0]);
  for (const t of topics.filter(t => !one || t.id === one)) {
    const mine = items.filter(w => w.parkedBy === t.id);
    console.log(`PARKED ${t.title} [${t.id}] since ${t.since} (${t.words.join(', ')}): ${mine.length} items. match /${t.match}/${t.except ? ` except /${t.except}/` : ''}`);
    if (one) for (const w of mine) console.log(`- ${clip(w.title, 120)} [${w.id}]`);
  }
  if (!one) console.log(`PARKED ONE BY ONE: ${items.filter(w => !w.parkedBy).length} items (recollector now --full lists them)`);
}

export function parkedTopicsLine(root, cfg, workItems) {
  const topics = loadParked(root, cfg);
  if (!topics.length) return '';
  const n = id => workItems.filter(w => w.parkedBy === id && isLiveWork(w, cfg)).length;
  return `PARKED BY THE PERSON'S WORDS (nobody works on these; only their words unpark): ${topics.map(t => `${t.title} (${n(t.id)})`).join(', ')}. recollector parked`;
}

export function briefParkLines(root, cfg, task) {
  const t = parkedTopicOf(loadParked(root, cfg), task);
  return t ? [`PARKED: "${task}" falls under ${t.title}, parked by the person's words ${t.words.join(', ')} since ${t.since}. Do not start it. Only their newer words unpark it (recollector unpark ${t.id} --words <cite>).`] : [];
}
