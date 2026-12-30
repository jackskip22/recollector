import {createHash} from 'node:crypto';
import {existsSync, readFileSync} from 'node:fs';
import {join, resolve} from 'node:path';
import {clip, fail, withRecordsLock, writeFileAtomic} from '../core.mjs';

const HOLE = /\{\{?\s*[\w.$-]+\s*\}?\}|%(?:\d+\$)?[-+ 0#]*\d*(?:\.\d+)?(?:l{0,2}[dufsx]|@)|\$\{\w+\}/g;
const IN = ' › ';
const size = text => [...text].length;
const hash = text => createHash('sha256').update(text).digest('hex').slice(0, 12);
const holes = text => (text.match(HOLE) || []).sort().join(' ');

function flat(value, path = [], out = new Map()) {
  for (const [key, next] of Object.entries(value || {})) {
    if (typeof next === 'string') out.set([...path, key].filter(Boolean).join(IN), next);
    else if (next && typeof next === 'object') flat(next, [...path, key], out);
  }
  return out;
}
function readJson(root, file) {
  const path = resolve(root, file);
  if (!existsSync(path)) fail(`texts: no such file: ${file}`);
  try { return JSON.parse(readFileSync(path, 'utf8')); } catch (err) { return fail(`texts: ${file}: ${err.message}`); }
}

function likeness(a, b) {
  const words = text => new Set(text.toLowerCase().match(/[\p{L}\p{N}]+/gu) || []), one = words(a), two = words(b);
  let same = 0;
  for (const word of one) if (two.has(word)) same++;
  return same / Math.max(one.size, two.size, 1);
}

export function readTexts(root, cfg) {
  const set = cfg.raw?.texts;
  if (!set?.languages) fail('texts: name the files in records/config.json: {"texts": {"main": "words/en.json", "languages": {"ko": "words/ko.json"}}}');
  const main = set.main ? flat(readJson(root, set.main)) : set.list ? new Map(readJson(root, set.list).map(text => [text, text])) : null;
  const languages = Object.entries(set.languages).map(([language, file]) => [language, flat(readJson(root, file))]);
  return {main: main || new Map(languages.flatMap(([, texts]) => [...texts.keys()]).map(key => [key.split(IN)[0], key.split(IN)[0]])), languages, keyed: !!set.main, shorter: !!set.shorter};
}

const memoryFile = (root, cfg) => join(root, cfg.recordsDir, 'texts.tsv');
function made(root, cfg, {main, languages}) {
  const file = memoryFile(root, cfg), before = existsSync(file) ? readFileSync(file, 'utf8') : '';
  const known = new Map(before.split('\n').filter(Boolean).map(row => row.split('\t')).map(([language, key, text, said]) => [language + '\t' + key, {text: JSON.parse(text), said}])), rows = [];
  for (const [language, texts] of languages) for (const [key, said] of texts) if (main.has(key)) {
    const at = language + '\t' + key, old = known.get(at);
    if (!old || old.said !== hash(said)) known.set(at, {text: main.get(key), said: hash(said)});
    rows.push([at, JSON.stringify(known.get(at).text), known.get(at).said].join('\t'));
  }
  const after = rows.length ? rows.join('\n') + '\n' : '';
  if (after !== before) withRecordsLock(root, () => writeFileAtomic(file, after));
  return known;
}

export function checkTexts(root, cfg) {
  const read = readTexts(root, cfg), {main, keyed, shorter} = read, known = keyed ? made(root, cfg, read) : null;
  return read.languages.map(([language, texts]) => {
    const found = {language, count: 0, missing: [], changed: [], gone: [], holes: [], longer: []}, held = key => texts.has(key) || (!keyed && [...texts.keys()].some(k => k.startsWith(key + IN)));
    for (const [key, text] of main) if (!held(key)) found.missing.push({key, text});
    for (const [key, said] of texts) {
      const text = main.get(key) ?? (keyed ? undefined : main.get(key.split(IN)[0]));
      if (text === undefined) { found.gone.push({key, said, text: keyed ? '' : key.split(IN)[0]}); continue; }
      found.count++;
      const old = known?.get(language + '\t' + key)?.text;
      if (old !== undefined && old !== text) found.changed.push({key, text, old, said});
      if (holes(text) !== holes(said)) found.holes.push({key, text, said});
      if (shorter && size(said) > size(text)) found.longer.push({key, text, said});
    }
    if (!keyed) for (const lost of [...found.gone]) {
      const [near] = found.missing.map(row => [likeness(lost.text, row.text), row]).filter(([score]) => score >= .5).sort((a, b) => b[0] - a[0]);
      if (!near) continue;
      found.changed.push({...near[1], old: lost.text, said: lost.said});
      found.missing.splice(found.missing.indexOf(near[1]), 1); found.gone.splice(found.gone.indexOf(lost), 1);
    }
    return found;
  });
}

const SAY = {missing: 'missing', changed: 'changed since they were translated', gone: 'no longer in the main version', holes: 'with other placeholders', longer: 'longer than the main text'};
const name = row => (row.key === row.text ? '' : row.key + ': ');
const line = {
  missing: row => `${name(row)}"${row.text}"`,
  changed: row => `${name(row)}"${row.old}" is now "${row.text}", still says "${row.said}"`,
  gone: row => `${row.key}: "${row.said}"`,
  holes: row => `${name(row)}"${row.text}" / "${row.said}"`,
  longer: row => `${name(row)}"${row.text}" (${size(row.text)}) / "${row.said}" (${size(row.said)})`,
};
const cell = text => String(text ?? '').replace(/\|/g, '\\|').replace(/\n/g, ' ');

function cmdTexts(root, cfg, flags, [sub = '', ...rest]) {
  if (sub === 'read') {
    const {main, languages} = readTexts(root, cfg), shown = languages.filter(([language]) => !rest.length || rest.includes(language));
    console.log(`| Text | ${shown.map(([language]) => language).join(' | ')} |\n|${' --- |'.repeat(shown.length + 1)}`);
    for (const [key, text] of main) console.log(`| ${cell(text)} (${size(text)}) | ${shown.map(([, texts]) => (texts.has(key) ? `${cell(texts.get(key))} (${size(texts.get(key))})` : '')).join(' | ')} |`);
    return;
  }
  const all = checkTexts(root, cfg);
  if (sub === 'sheet') {
    const found = all.find(row => row.language === rest[0]) || fail(`usage: recollector texts sheet <${all.map(row => row.language).join('|')}>`);
    console.log(`| Key | Text | Was | Said | ${found.language} |\n| --- | --- | --- | --- | --- |`);
    for (const row of [...found.changed, ...found.missing]) console.log(`| ${cell(row.key)} | ${cell(row.text)} | ${cell(row.old)} | ${cell(row.said)} | |`);
    return;
  }
  if (sub) fail('usage: recollector texts [sheet <lang>|read [<lang>...]] [--full]');
  for (const found of all) {
    const kinds = Object.keys(SAY).filter(kind => found[kind].length);
    console.log(`${found.language}: ${found.count} texts${kinds.length ? '' : ', all level with the main version'}`);
    for (const kind of kinds) {
      console.log(`  ${found[kind].length} ${SAY[kind]}`);
      for (const row of found[kind].slice(0, flags.full ? Infinity : 5)) console.log(`  - ${flags.full ? line[kind](row) : clip(line[kind](row), 200)}`);
      if (!flags.full && found[kind].length > 5) console.log(`    + ${found[kind].length - 5} more: recollector texts --full`);
    }
  }
}

export const plugin = {
  name: 'texts',
  commands: {texts: cmdTexts},
  lines: {
    board: (root, cfg) => (cfg.raw?.texts ? checkTexts(root, cfg).filter(row => row.missing.length + row.changed.length)
      .map(row => `WORDS ${row.language}: ${row.missing.length} missing, ${row.changed.length} changed since they were translated. For a translator: recollector texts sheet ${row.language}`) : []),
  },
};
