#!/usr/bin/env node
import {spawnSync} from 'node:child_process';
import {readFileSync, renameSync, rmSync, writeFileSync} from 'node:fs';
import {randomUUID} from 'node:crypto';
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
  const at = m[2].search(/^## Log\b/m);
  const body = at < 0 ? m[2] : m[2].slice(0, at);
  const log = at < 0 ? [] : m[2].slice(at).split('\n').slice(1).filter(l => l.trim());
  return {fields, body, log};
};

const pick = (o, a, b, aNewer) => (a === b || b === o ? a : a === o ? b : aNewer ? a : b);

export function mergeItem(base, ours, theirs) {
  const [o, a, b] = [base, ours, theirs].map(t => split(t || ''));
  if (!a || !b) return null;
  const O = o || {fields: new Map(), body: '', log: []};
  const aNewer = (a.fields.get('updated') || '') >= (b.fields.get('updated') || '');
  const keys = [...a.fields.keys(), ...[...b.fields.keys()].filter(k => !a.fields.has(k))];
  const fields = keys.map(k => [k, pick(O.fields.get(k), a.fields.get(k), b.fields.get(k), aNewer)]).filter(([, v]) => v !== undefined);
  const stamp = line => /^- (\d{4}-\d{2}-\d{2} \d{2}:\d{2})/.exec(line)?.[1] || '';
  const log = [...a.log, ...b.log.filter(l => !a.log.includes(l))].map((l, i) => [l, i])
    .sort((x, y) => (stamp(x[0]) || '0').localeCompare(stamp(y[0]) || '0') || x[1] - y[1]).map(([l]) => l);
  const body = pick(O.body, a.body, b.body, aNewer);
  return `---\n${fields.map(([k, v]) => `${k}:${v}`).join('\n')}\n---\n${body}${log.length || /## Log/.test(ours) ? `## Log\n\n${log.join('\n')}\n` : ''}`;
}

if (import.meta.url === pathToFileURL(process.argv[1] || '').href) {
  const [O, A, B] = process.argv.slice(2);
  const merged = mergeItem(readFileSync(O, 'utf8'), readFileSync(A, 'utf8'), readFileSync(B, 'utf8'));
  if (merged === null) process.exit(1);
  const tmp = `${A}.${randomUUID()}.tmp`;
  try { writeFileSync(tmp, merged, {flag: 'wx'}); renameSync(tmp, A); }
  finally { rmSync(tmp, {force: true}); }
}
