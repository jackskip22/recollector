#!/usr/bin/env node
import {spawnSync} from 'node:child_process';
import {mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync} from 'node:fs';
import {randomUUID} from 'node:crypto';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';

export const MERGE_DRIVER = 'recollector-item';

export function ensureMergeDriver(root) {
  const want = `node ${JSON.stringify(fileURLToPath(import.meta.url))} %O %A %B`;
  const key = `merge.${MERGE_DRIVER}.driver`;
  const got = spawnSync('git', ['-C', root, 'config', '--get', key], {encoding: 'utf8'});
  if (got.status === 0 && got.stdout.trim() === want) return false;
  return spawnSync('git', ['-C', root, 'config', key, want], {encoding: 'utf8'}).status === 0;
}

const split = text => {
  const norm = String(text || '').replace(/^\uFEFF/, '').replace(/\r\n/g, '\n');
  const m = /^---[ \t]*\n([\s\S]*?)\n---[ \t]*\n([\s\S]*)$/.exec(norm);
  if (!m) return null;
  const fields = new Map();
  for (const line of m[1].split('\n')) {
    const i = line.indexOf(':');
    if (i > 0) fields.set(line.slice(0, i), line.slice(i + 1));
  }
  const at = m[2].search(/^## Log\b/m), rest = at < 0 ? '' : m[2].slice(at).replace(/^.*\n?/, ''), next = rest.search(/^## /m);
  const log = (next < 0 ? rest : rest.slice(0, next)).split('\n').filter(l => l.trim());
  return {fields, body: at < 0 ? m[2] : m[2].slice(0, at), log, after: next < 0 ? '' : rest.slice(next)};
};

const pick = (o, a, b, aNewer) => (a === b || b === o ? a : a === o ? b : aNewer ? a : b);

function pickText(o, a, b) {
  if (a === b || b === o) return a;
  if (a === o) return b;
  const dir = mkdtempSync(join(tmpdir(), 'recollector-merge-')), at = [a, o, b].map((t, i) => { const f = join(dir, String(i)); writeFileSync(f, t); return f; });
  try { const res = spawnSync('git', ['merge-file', '-p', '--union', ...at], {encoding: 'utf8'}); return res.status === 0 ? res.stdout : `${a}\n${b}`; }
  finally { rmSync(dir, {recursive: true, force: true}); }
}

const LISTS = new Set(['words', 'tags', 'branches', 'proof', 'options']);
const list = v => String(v ?? '').split(',').map(x => x.trim()).filter(Boolean);
function pickList(o, a, b) {
  const [O, A, B] = [o, a, b].map(list);
  return ` ${[...new Set([...A, ...B])].filter(x => !(O.includes(x) && (!A.includes(x) || !B.includes(x)))).join(', ')}`;
}

export function mergeItem(base, ours, theirs) {
  const [o, a, b] = [base, ours, theirs].map(t => split(t || ''));
  if (!a || !b) return null;
  const O = o || {fields: new Map(), body: '', log: [], after: ''};
  const aNewer = (a.fields.get('updated') || '') >= (b.fields.get('updated') || '');
  const stamp = line => /^- (\d{4}-\d{2}-\d{2} \d{2}:\d{2})/.exec(line)?.[1] || '';
  const log = [...a.log, ...b.log.filter(l => !a.log.includes(l))], older = aNewer ? b : a, lost = [];
  const keys = [...a.fields.keys(), ...[...b.fields.keys()].filter(k => !a.fields.has(k))], fields = [];
  for (const k of keys) {
    const [x, y, z] = [O.fields.get(k), a.fields.get(k), b.fields.get(k)];
    if (LISTS.has(k) && y !== undefined && z !== undefined && y !== z) { fields.push([k, pickList(x, y, z)]); continue; }
    const v = pick(x, y, z, aNewer), other = older.fields.get(k);
    if (v !== undefined) fields.push([k, v]);
    if (k !== 'updated' && other !== undefined && other !== v && other !== x && other.trim() && !log.some(l => l.includes(other.trim().slice(0, 80)))) lost.push(`${k} ${other.trim()}`);
  }
  if (lost.length) log.push(`- ${(older.fields.get('updated') || '').trim()}: written on another machine at the same time: ${lost.join('; ')}`);
  const entries = [];
  for (const l of log) if (stamp(l) || !entries.length) entries.push([l]); else entries.at(-1).push(l);
  const lines = entries.map((e, i) => [e, i]).sort((x, y) => (stamp(x[0][0]) || '0').localeCompare(stamp(y[0][0]) || '0') || x[1] - y[1]).flatMap(([e]) => e);
  const after = pickText(O.after, a.after, b.after);
  return `---\n${fields.map(([k, v]) => `${k}:${v}`).join('\n')}\n---\n${pickText(O.body, a.body, b.body)}${lines.length || /## Log/.test(ours) ? `## Log\n\n${lines.join('\n')}\n` : ''}${after ? `\n${after}` : ''}`;
}

if (import.meta.url === pathToFileURL(process.argv[1] || '').href) {
  const [O, A, B] = process.argv.slice(2);
  const merged = mergeItem(readFileSync(O, 'utf8'), readFileSync(A, 'utf8'), readFileSync(B, 'utf8'));
  if (merged === null) process.exit(1);
  const tmp = `${A}.${randomUUID()}.tmp`;
  try { writeFileSync(tmp, merged, {flag: 'wx'}); renameSync(tmp, A); }
  finally { rmSync(tmp, {force: true}); }
}
