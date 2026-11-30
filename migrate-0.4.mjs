#!/usr/bin/env node
// migrate-0.4.mjs [root] [--write] [--max-standing N]
// Folds records/intent/**/*.md into header lines on the words each record cites, then deletes records/intent.
import {existsSync, readdirSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';

const args = process.argv.slice(2);
const capAt = args.indexOf('--max-standing');
const maxStanding = capAt >= 0 ? Number(args[capAt + 1]) : 20;
const root = args.find((a, i) => !a.startsWith('--') && (capAt < 0 || i !== capAt + 1)) || '.';
const write = args.includes('--write');
let recordsDir = 'records';
try { recordsDir = (JSON.parse(readFileSync(join(root, 'records', 'config.json'), 'utf8')).recordsDir || 'records').replace(/\\/g, '/'); } catch { /* no config */ }
const intentDir = join(root, recordsDir, 'intent');
const walk = dir => existsSync(dir) ? readdirSync(dir, {withFileTypes: true}).flatMap(e =>
  e.isDirectory() ? walk(join(dir, e.name)) : e.name.endsWith('.md') ? [join(dir, e.name)] : []) : [];

const days = new Map();
function dayFile(day) {
  if (!days.has(day)) {
    const path = join(root, recordsDir, 'words', `${day}.md`);
    days.set(day, existsSync(path) ? {path, lines: readFileSync(path, 'utf8').replace(/\r\n/g, '\n').split('\n'), changed: false} : null);
  }
  return days.get(day);
}
// The header lines of a word run from its heading to the blank line or the quote. New lines go above the quote.
function header(cite) {
  const [day, id] = cite.split('#');
  const file = id ? dayFile(day) : null;
  if (!file) return null;
  const at = file.lines.indexOf(`## ${id}`);
  if (at < 0) return null;
  let end = at + 1;
  while (end < file.lines.length && file.lines[end].trim() && !file.lines[end].startsWith('>') && !file.lines[end].startsWith('## ')) end++;
  return {
    has: key => file.lines.slice(at + 1, end).some(line => line.startsWith(`${key}:`)),
    add: (key, value) => { file.lines.splice(end++, 0, `${key}: ${value}`); file.changed = true; },
  };
}

const rank = {principle: 0, declined: 1};
const records = walk(intentDir).sort().map(file => {
  const text = readFileSync(file, 'utf8').replace(/^\uFEFF/, '').replace(/\r\n/g, '\n');
  const head = /^---\n([\s\S]*?)\n---/.exec(text)?.[1] || '';
  const meta = Object.fromEntries(head.split('\n').filter(l => l.includes(':')).map(l => [l.slice(0, l.indexOf(':')).trim(), l.slice(l.indexOf(':') + 1).trim()]));
  return {file, kind: meta.kind || 'intent', live: !['superseded', 'expired'].includes(meta.status),
    title: (meta.title || '').replace(/\s+/g, ' ').trim(), cites: (meta.words || '').split(',').map(s => s.trim()).filter(Boolean)};
}).sort((a, b) => (rank[a.kind] ?? 2) - (rank[b.kind] ?? 2));

let noted = 0, standing = 0, dead = 0;
const unplaced = [], declinedWork = [];
for (const r of records) {
  if (!r.live) { dead++; continue; }
  const note = (r.kind === 'declined' && !/^declined\b/i.test(r.title) ? 'declined: ' : '') + r.title;
  const found = r.cites.map(header).filter(Boolean);
  const free = found.find(h => !h.has('note'));
  if (!r.title || !free) {
    const why = !found.length ? 'cites no word found' : !r.title ? 'no title' : 'its words are already noted';
    // A live decline that cites none of the person's words is the team's own ruling, not their intent: it becomes a declined
    // work item, so open work still answers "was this tried and declined".
    // A live decision with no cited word (most predate the words files) becomes a done work item, findable by brief, never
    // a word of theirs.
    if (r.title && !found.length) { declinedWork.push(r); continue; }
    unplaced.push(`${r.file}\t${r.kind}\t${why}\t${r.title}`);
    continue;
  }
  free.add('note', note);
  noted++;
  // Only settled principles stand. A decline keeps its note and is found by brief and ask: standing words head every packet,
  // so a heading like "declined: From Argon's return" must never stand.
  if (r.kind === 'principle') {
    if (standing < maxStanding) { free.add('standing', 'true'); standing++; }
    else unplaced.push(`${r.file}\t${r.kind}\tnoted, not standing (over ${maxStanding})\t${r.title}`);
  }
}

console.log(`${records.length} intent records: ${noted} notes, ${standing} standing, ${declinedWork.length} work items (declined or decided, no word cited), ${dead} superseded or expired (Git history keeps them), ${unplaced.length} not placed`);
if (!write) {
  for (const line of unplaced.slice(0, 40)) console.log(`  ${line}`);
  if (unplaced.length > 40) console.log(`  ... ${unplaced.length - 40} more`);
  console.log('Dry run: nothing changed. Run again with --write.');
} else {
  for (const file of days.values()) if (file?.changed) writeFileSync(file.path, file.lines.join('\n'));
  const workDir = join(root, recordsDir, 'work');
  for (const r of declinedWork) {
    const id = r.file.split('/').pop().replace(/\.md$/, '');
    const path = join(workDir, `${id}.md`);
    if (existsSync(path)) continue;
    const body = readFileSync(r.file, 'utf8').replace(/^---\n[\s\S]*?\n---\n?/, '').trim();
    writeFileSync(path, `---\nid: ${id}\ntitle: ${r.title.replace(/\n/g, ' ')}\nstatus: ${r.kind === 'declined' ? 'declined' : 'done'}\nholder: the lead\nnext: ${r.kind === 'declined' ? 'Declined' : 'Decided'}\ndone_when: ${r.kind === 'declined' ? 'declined' : 'decided'}\n---\n${body ? body + '\n\n' : ''}## Log\n\n- Moved from the intent records by migrate-0.4.\n`);
  }
  if (unplaced.length) writeFileSync(join(root, 'intent-unplaced.tsv'), unplaced.join('\n') + '\n');
  rmSync(intentDir, {recursive: true, force: true});
  console.log(`Wrote the notes, deleted ${recordsDir}/intent${unplaced.length ? ', listed the rest in intent-unplaced.tsv' : ''}.`);
  console.log('Then remove any view of type "intent" from records/config.json, delete docs/intent.md, and run recollector check.');
}
