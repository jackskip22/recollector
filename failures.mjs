import {appendFileSync, existsSync, readFileSync} from 'node:fs';
import {clip, gitStateFile} from './core.mjs';

const WINDOW_MS = 3 * 3600e3;
export const FAILURES = [
  ['out of disk', /\bNo space left on device\b|\bENOSPC\b|\bdisk (?:is )?full\b|\bnot enough (?:free )?disk\b/i],
  ['out of memory', /\bOut of memory\b|\bENOMEM\b|\bCannot allocate memory\b|\bJavaScript heap out of memory\b|\boom-?kill\w*\b|\bexit (?:code |status )?137\b|(?:^|\n)\s*Killed\s*(?:$|\n)|\bsignal 9\b|\bSIGKILL\b/i],
];
const file = root => gitStateFile(root, 'recollector-failures.tsv');

export function failureKind(output) {
  const text = String(output || '').slice(-200000);
  return FAILURES.find(([, re]) => re.test(text))?.[0] || '';
}

const QUOTED_LINE = /^\s*(?:[-*>#|]|\d+[.)]\s|\d{4}-\d\d-\d\d)|["\u201c\u201d]/;
const READS_RECORDS = /\brecords\/|\brecollector\b|\bgit (?:log|show|grep|diff)\b|\b(?:grep|rg|cat|less|head|tail|sed -n)\b[^|;&]*\.(?:md|tsv|jsonl?)\b/;
export function errorLines(stdout, command = '') {
  if (READS_RECORDS.test(String(command))) return '';
  return String(stdout || '').slice(-200000).split('\n').filter(l => l.length <= 300 && !QUOTED_LINE.test(l)).join('\n');
}

export function noteFailure(root, input) {
  const r = input?.tool_response || {}, command = String(input?.tool_input?.command || '');
  const out = typeof r === 'string' ? errorLines(r, command) : `${errorLines(r.stdout, command)}\n${r.stderr || ''}`;
  const kind = failureKind(out);
  if (!kind) return '';
  const cmd = String(input?.tool_input?.description || command).replace(/\s+/g, ' ');
  try { appendFileSync(file(root), `${new Date().toISOString()}\t${kind}\t${clip(cmd, 120)}\n`); } catch {}
  return kind;
}

export function sameFailureLines(root, {nowMs = Date.now()} = {}) {
  if (!existsSync(file(root))) return [];
  const rows = readFileSync(file(root), 'utf8').split('\n').map(l => l.split('\t')).filter(r => r.length >= 3 && nowMs - Date.parse(r[0]) <= WINDOW_MS);
  const out = [];
  for (const [kind] of FAILURES) {
    const hits = rows.filter(r => r[1] === kind);
    if (hits.length < 2) continue;
    const at = hits.slice(-3).map(r => r[0].slice(11, 16)).join(', ');
    out.push(`SAME FAILURE ${hits.length} TIMES: ${kind} (${at} UTC, last: ${hits.at(-1)[2]}). Retrying as it is fails again. Fix the cause first: measure what the job needs, free that much ${kind === 'out of disk' ? 'disk' : 'memory'} (stop other jobs, delete what you made), then run it alone.`);
  }
  return out;
}
