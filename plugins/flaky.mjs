import {existsSync, readFileSync} from 'node:fs';
import {basename, join, resolve} from 'node:path';
import {appendRowAtomic, clip, fail, gitStateFile, nowInZone, optionText, withRecordsLock, writeFileAtomic, unionMerge} from '../core.mjs';

const GUARDS = /\b(?:auto ?sav(?:e|es|ed|ing)|sav(?:e|es|ed|ing)|unsaved|back ?ups?|conflicts?|drafts?|log ?ins?|sign ?ins?|migrat\w*|payments?|permissions?|privacy|recover\w*|restor\w*|security|syncs?|synced|syncing|undo|undone|undoes|redo|delet\w*|eras(?:e|es|ed|ing)|overwrit\w*|persist\w*|corrupt\w*|los(?:e|es|t|s|ing))\b/;
const RED = [/^\s*not ok \d+ - (.+?)(?: # .*)?$/, /^\s*✖ (?!failing tests|\d+ problems?\b)(.+?)(?: \([\d.]+m?s\))?$/, /^\s*(?:FAILED|ERROR)\s+(\S+(?:::[\w.[\]-]+)+)/, /^\s*FAULT\s+([\w./@-]+)/,
  /^\s*--- FAIL: (\S+)/, /^test (\S+) \.\.\. FAILED$/, /^\s*(\S+ > .+?) FAILED$/];
const JEST = /^\s*FAIL\s+(\S+\.\w{1,5})(?:\s+>\s+(.+?))?\s*(?:\([\d.]+ m?s\))?$/, INNER = /^\s*● (.+ › .+)$/;
const SHOWS = /^(?:cat|bat|tail|head|less|more|cd|git|gh|docker|podman|kubectl|journalctl|grep|rg|sed|awk|echo|printf|ls|find|curl|jq|diff|sort|uniq|wc|tee|eslint|prettier|stylelint|biome|tsc|webpack)$/;
const TESTS = /(?:^|[^a-z])(?:tests?|specs?|e2e|jest|vitest|pytest|mocha|ava|tap|playwright|cypress|cargo|gradlew?|mvn|tox|nox|unittest|phpunit|rspec|ctest|npm t)(?![a-z])/i;
const COUNTED = /^(?:# (?:tests|fail) \d+|ℹ (?:tests|fail) \d+|1\.\.\d+|\s*(?:Tests|Test Suites|Test Files):? .*\d+ (?:failed|passed)|=+ .*\d+ (?:failed|passed).* =+|test result: |\d+ tests completed, \d+ failed|(?:FAIL|ok)\t\S+)/m;
const PREFIX = /^(?:sudo|env|time|nice|command|npx|bunx|exec|nohup)$/;
export function runsTests(command, out = '') {
  const text = String(command || '').replace(/\b(?:ba|z|da)?sh\s+-l?c\s+(["'])([\s\S]*?)\1/g, '$2');
  const parts = text.split(/[;\n]|&&|\|\|?/).map(part => {
    const words = part.trim().split(/\s+/).filter(Boolean);
    while (words.length && (/^\w+=/.test(words[0]) || PREFIX.test(words[0]) || words[0] === 'timeout')) if (words.shift() === 'timeout') while (/^(?:-|\d)/.test(words[0] || '')) words.shift();
    return words;
  }).filter(words => words.length && !SHOWS.test(basename(words[0])));
  return parts.length > 0 && (parts.some(words => TESTS.test(words.join(' '))) || COUNTED.test(out));
}

const file = (root, cfg) => join(root, cfg.recordsDir, 'flaky.tsv');
const rows = path => (existsSync(path) ? readFileSync(path, 'utf8').split('\n').filter(Boolean).map(l => l.split('\t')) : []);
export const nameOf = text => (/^\S+\.\w{1,5}$/.test(text.trim()) ? basename(text.trim()).replace(/([._-](test|spec))?\.\w{1,5}$/, '') : text.trim().replace(/\s+/g, ' '));
const pathIn = text => (/^\S+\/\S+\.\w{1,5}$/.test(text.trim()) ? text.trim().replace(/^\.\//, '') : '');
export function redsIn(out) {
  const found = new Map(), add = (test, path = '') => found.has(test) || found.set(test, path);
  let file = '', path = '', inner = false;
  for (const line of String(out || '').split('\n')) {
    if (/ # (?:TODO|SKIP)\b/i.test(line)) continue;
    const jest = JEST.exec(line), deep = INNER.exec(line);
    if (jest) {
      if (file && !inner) add(file, path);
      path = jest[1]; file = jest[2] ? '' : nameOf(path); inner = false;
      if (jest[2]) add(`${nameOf(path)} > ${jest[2]}`, path);
    } else if (deep && file) { inner = true; add(`${file} > ${deep[1].replace(/ › /g, ' > ')}`, path); }
    else {
      const red = RED.map(re => re.exec(line)?.[1]).find(Boolean);
      if (red) add(nameOf(red), pathIn(red));
    }
  }
  if (file && !inner) add(file, path);
  return found;
}
export const redIn = out => [...redsIn(out).keys()];
export const guards = (cfg, name) => {
  const plain = name.replace(/([a-z0-9])([A-Z])/g, '$1 $2').toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
  return GUARDS.test(plain.join(' ')) || [cfg.raw?.flaky?.guards || []].flat().map(g => String(g).toLowerCase()).some(g => plain.some(p => p.startsWith(g)));
};
function all(root, cfg) {
  const list = new Map();
  for (const [test, count, holder, since, seen = '', at = since, path = ''] of rows(file(root, cfg))) if (!list.has(test) || list.get(test).at < at) list.set(test, {count, holder, since, seen, at, path});
  return list;
}
const flaky = (root, cfg) => new Map([...all(root, cfg)].filter(([, row]) => row.count !== 'gone'));
const change = (root, cfg, test, row) => withRecordsLock(root, () => {
  unionMerge(root, `${cfg.recordsDir}/flaky.tsv`);
  const list = all(root, cfg).set(test, {...row, at: new Date().toISOString()}), old = new Date(Date.now() - 90 * 86400000).toISOString();
  writeFileAtomic(file(root, cfg), [...list].filter(([, r]) => r.count !== 'gone' || r.at > old).map(([name, r]) => `${[name, r.count, r.holder, r.since, r.seen, r.at, r.path].join('\t')}\n`).join(''));
});
const elsewhere = (a, b) => Boolean(a && b) && a !== b && !a.endsWith(`/${b}`) && !b.endsWith(`/${a}`);
const alwaysRed = (root, cfg) => new Map([cfg.raw?.flaky?.known || []].flat().flatMap(path => rows(resolve(root, String(path)))).map(([test, holder, why]) => [nameOf(test), {holder, why}]));
const age = since => Math.floor((Date.now() - Date.parse(since)) / 86400000);

export function answer(root, cfg, test, path = '') {
  const red = alwaysRed(root, cfg).get(test), listed = flaky(root, cfg).get(test), row = listed && !elsewhere(listed.path, path) ? listed : null;
  if (red) return `ALWAYS RED: ${test}. ${red.holder} has it. Go on, don't play it again.${red.why ? ` ${clip(red.why, 160)}` : ''}`;
  if (row) return `FLAKY, red ${row.count.replace('/', ' of ')}: ${test}. ${row.holder} has it. Go on, don't play it again. ${row.seen}`;
  if (guards(cfg, test)) return `RED, AND IT GUARDS SOMEBODY'S DATA: ${test}. Find out from its log what happened in this one play. It is never put down as flaky.`;
  return `RED AND NEW: ${test}. Play it once more, alone, on the same code. Red again: it is real. Green: recollector flaky ${/^[\w.-]+$/.test(test) ? test : JSON.stringify(test)} --red 1/2 --holder <who> "<what its log said>", then go on. No rounds with and without your change.`;
}

function cmdFlaky(root, cfg, flags, words) {
  const test = nameOf(optionText(words[0])), list = flaky(root, cfg);
  if (!test) {
    if (!list.size) return console.log('no flaky test on the list');
    return [...list].sort((a, b) => a[1].since.localeCompare(b[1].since)).forEach(([name, row]) => console.log(`- ${name}: red ${row.count.replace('/', ' of ')} | ${row.holder} | since ${row.since} | ${row.seen}`));
  }
  if (flags.gone !== undefined) {
    if (!list.has(test)) fail(`${test} is not on the list (recollector flaky shows it)`);
    change(root, cfg, test, {...list.get(test), count: 'gone'});
    return console.log(`${test} is off the list`);
  }
  if (flags.red === undefined) return console.log(answer(root, cfg, test));
  const count = /^(\d+)\/(\d+)$/.exec(optionText(flags.red)), holder = clip(optionText(flags.holder), 60), seen = clip(words.slice(1).join(' '), 240);
  if (!count || !holder || !seen) fail('usage: recollector flaky <test> --red 1/2 --holder <who> "<what its log said>"');
  if (Number(count[1]) < 1 || Number(count[1]) >= Number(count[2])) fail(`red ${count[1]} of ${count[2]} is not flaky: flaky is red once and green once on the same code`);
  if (guards(cfg, test)) fail(`${test} guards somebody's data: its red play is a find, not a flaky test. Give its log to whoever holds that code.`);
  change(root, cfg, test, {count: count[0], holder, since: list.get(test)?.since || nowInZone(cfg).dateStr, seen, path: pathIn(optionText(words[0]))});
  console.log(answer(root, cfg, test));
}

function redLines(root, cfg, input) {
  const response = input?.tool_response, printed = typeof response === 'string' ? response : `${response?.stdout || ''}\n${response?.stderr || ''}`;
  const red = runsTests(input?.tool_input?.command, printed) ? redsIn(printed) : new Map();
  if (!red.size) return [];
  const shown = gitStateFile(root, 'recollector-flaky-shown.tsv'), lately = new Set(rows(shown).filter(([at]) => Date.now() - Date.parse(at) < 3600000).map(r => r[1]));
  const said = [...red].filter(([test]) => !lately.has(test)).map(([test, path]) => ({test, line: answer(root, cfg, test, path)}));
  const known = said.filter(s => /^(ALWAYS RED|FLAKY)/.test(s.line)), fresh = said.filter(s => !known.includes(s));
  const heavy = fresh.filter(x => /^RED, AND IT GUARDS/.test(x.line)), light = fresh.filter(x => !heavy.includes(x));
  const out = [...known.slice(0, 5), ...heavy.slice(0, 3), ...(fresh.length > 5 ? [{test: `${fresh.length} at once`, line: `${fresh.length} RED TESTS AT ONCE that are on no list: most likely one cause. The first: ${fresh[0].test}`}] : light.slice(0, 2))];
  for (const {test} of out) appendRowAtomic(shown, `${new Date().toISOString()}\t${test}`);
  return out.map(s => s.line);
}

export const plugin = {
  name: 'flaky',
  commands: {flaky: cmdFlaky},
  lines: {
    result: redLines,
    board: (root, cfg) => [...flaky(root, cfg)].filter(([, row]) => age(row.since) >= (cfg.raw?.flaky?.days || 7))
      .map(([test, row]) => `FLAKY FOR ${age(row.since)} DAYS: ${test} (${row.holder}). Cure the test or take it out.`),
  },
};
