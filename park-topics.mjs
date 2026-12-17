import {existsSync, readdirSync, readFileSync} from 'node:fs';
import {join} from 'node:path';

const regex = s => { try { return s ? new RegExp(s, 'i') : null; } catch { return null; } };
const list = s => String(s || '').split(',').map(x => x.trim()).filter(Boolean);

export function loadParked(root, cfg) {
  const dir = join(root, cfg.recordsDir, 'parked');
  if (!existsSync(dir)) return [];
  return readdirSync(dir).filter(f => f.endsWith('.md')).sort().map(f => {
    const head = /^---\n([\s\S]*?)\n---/.exec(readFileSync(join(dir, f), 'utf8'))?.[1] || '', m = {};
    for (const line of head.split('\n')) { const i = line.indexOf(': '); if (i > 0) m[line.slice(0, i).trim()] = line.slice(i + 2).trim(); }
    const id = m.id || f.slice(0, -3);
    return {id, title: m.title || id, match: m.match || '', except: m.except || '', words: list(m.words), since: m.since || '', re: regex(m.match), exceptRe: regex(m.except)};
  }).filter(t => t.re);
}

export const parkedTopicOf = (topics, text, also = '') => topics.find(t => t.re.test(text) && !t.exceptRe?.test(`${text} ${also}`));

export function parkWork(root, cfg, closed, res) {
  const topics = loadParked(root, cfg);
  if (topics.length) for (const w of res.items) {
    if (closed.has(w.status) || ['parked', 'idea'].includes(w.status) || w.tags.some(t => /^(keep|job)$/i.test(t))) continue;
    const t = parkedTopicOf(topics, `${w.title} ${w.tags.filter(t => !/^job:/i.test(t)).join(' ')} area:${w.area}`, w.tags.join(' '));
    if (t) { w.parkedBy = t.id; w.status = 'parked'; }
  }
  return res;
}
