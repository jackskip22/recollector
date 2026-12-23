import {existsSync, readFileSync} from 'node:fs';
import {join} from 'node:path';
import {appendRowAtomic, clip, gitStateFile, nowInZone, readRecords, withRecordsLock, unionMerge} from '../core.mjs';

const HOST = /\bhttps?:\/\/(?:[^\s/@'"]*@)?((?:[a-z0-9-]+\.)+[a-z]{2,})\b/gi;
const REFUSED = /HTTP Error (403|407|429)\b|\bHTTP\/[\d.]+ (403|407|429)\b|CONNECT tunnel failed, response (\d{3})|\b(403) Forbidden\b|\b(429) Too Many Requests\b/i;
const saysNo = name => new RegExp(`\\b${name}\\b[^.!?]{0,40}\\b(?:block|refuse|reject|den(?:y|ies)|turn)(?:s|ed)?\\b[^.!?]{0,30}\\b(?:us|you|our|machines?|servers?|agents?|bots?|workers?|requests?|downloads?)\\b`, 'i');
const SECOND = new Set(['co', 'com', 'org', 'net', 'ac', 'gov', 'or', 'ne', 'go']);

export const hostsIn = text => [...new Set([...String(text || '').matchAll(HOST)].map(m => m[1].toLowerCase()))];

export function siteOf(host) {
  const parts = host.split('.'), last = parts.length - 2;
  const at = last > 0 && SECOND.has(parts[last]) && parts.at(-1).length === 2 ? last - 1 : last;
  return {domain: parts.slice(at).join('.'), name: parts[at]};
}

const wallsFile = (root, cfg) => join(root, cfg.recordsDir, 'walls.tsv');
const rows = file => (existsSync(file) ? readFileSync(file, 'utf8').split('\n').filter(Boolean).map(l => l.split('\t')) : []);

export function noteWall(root, cfg, input) {
  const response = input?.tool_response, out = typeof response === 'string' ? response : `${response?.stdout || ''}\n${response?.stderr || ''}`;
  const said = REFUSED.exec(out), hosts = hostsIn(input?.tool_input?.command), sites = new Set(hosts.map(h => siteOf(h).domain));
  if (!said || sites.size !== 1) return;
  const file = wallsFile(root, cfg), now = nowInZone(cfg);
  if (!existsSync(file)) unionMerge(root, `${cfg.recordsDir}/walls.tsv`);
  withRecordsLock(root, () => appendRowAtomic(file, [now.stamp, [...sites][0], said.slice(1).find(Boolean)].join('\t')));
}

export function wallLines(root, cfg, text) {
  const hosts = hostsIn(text);
  if (!hosts.length) return '';
  const lines = [], refused = rows(wallsFile(root, cfg));
  for (const {domain, name} of new Map(hosts.map(h => [siteOf(h).domain, siteOf(h)])).values()) {
    const shown = gitStateFile(root, 'recollector-walls-shown.tsv');
    if (rows(shown).some(([at, d]) => d === domain && Date.now() - Date.parse(at) < 3600000)) continue;
    const no = saysNo(name.replace(/[^a-z0-9-]/g, '')), found = [];
    for (const kind of ['procedures', 'decisions']) for (const item of readRecords(root, cfg, kind).items)
      for (const row of `${item.title || ''}\n${item.body || ''}`.split('\n'))
        if (no.test(row)) found.push(`${clip(row.trim().replace(/^\d+\.\s*/, ''), 320)} (${item.file})`);
    const times = refused.filter(r => r[1] === domain);
    if (times.length > 1) found.push(`${domain} refused our machines ${times.length} times, last ${times.at(-1)[0]} (${times.at(-1)[2]}). Don't try again: use another source, or give the person the links.`);
    if (!found.length) continue;
    appendRowAtomic(shown, `${new Date().toISOString()}\t${domain}`);
    lines.push(`REFUSES US, KNOWN: ${[...new Set(found)].slice(0, 2).join('\n  ')}`);
  }
  return lines.join('\n');
}

const askedOf = input => Object.values(input?.tool_input || {}).filter(v => typeof v === 'string').join('\n');

export const plugin = {
  name: 'walls',
  lines: {
    command: (root, cfg, input) => wallLines(root, cfg, askedOf(input)),
    result: (root, cfg, input) => { noteWall(root, cfg, input); },
  },
};
