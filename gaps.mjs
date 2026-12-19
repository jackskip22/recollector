import {appendFileSync, existsSync, mkdirSync, readFileSync} from 'node:fs';
import {execFileSync} from 'node:child_process';
import {basename, dirname, join} from 'node:path';
import {clip, loadProcedures, nowInZone, onMatchers, stampMs} from './core.mjs';

const JOB_WORDS = new Map([['build', ''], ['sign', ''], ['walk', ''], ['release', ''], ['publish', ''], ['assemble', 'apk'], ['apk', 'apk'],
  ['aab', 'bundle'], ['bundle', 'bundle'], ['package', 'package'], ['msix', 'package'], ['deploy', 'deploy'], ['testflight', 'testflight'],
  ['ipa', 'testflight'], ['upload', 'upload']]);
const DELIVERED = new Map([['apk', 'apk'], ['apks', 'apk'], ['aab', 'bundle'], ['bundle', 'bundle'], ['bundles', 'bundle'], ['zip', 'package'],
  ['package', 'package'], ['packages', 'package'], ['msix', 'package'], ['deploy', 'deploy'], ['deployed', 'deploy'], ['testflight', 'testflight'],
  ['ipa', 'testflight'], ['upload', 'upload'], ['uploaded', 'upload']]);
const READERS = new Set(['grep', 'rg', 'cat', 'sed', 'awk', 'head', 'tail', 'ls', 'find', 'git', 'echo', 'printf', 'cd', 'test', 'wc', 'diff',
  'jq', 'less', 'sort', 'uniq', 'cut', 'tr', 'stat', 'file', 'sha256sum', 'du', 'mkdir', 'cp', 'mv', 'rm', 'touch', 'which', 'ps', 'kill',
  'true', 'false', 'unzip', 'tar', 'ln', 'chmod', 'cmp', 'xxd', 'tee', 'curl', 'gh', 'date', 'sleep', 'pgrep', 'fold']);
const WRAPPERS = new Set(['timeout', 'nohup', 'env', 'time', 'exec', 'setsid', 'nice', 'sudo', 'xargs']);
const DELIVER_KINDS = new Set(['message', 'owner', 'general', 'mail']);
const SHOW_AGAIN_MS = 10 * 60 * 1000;
const JOB_DAYS = 7;
const gapsFile = (root, cfg) => join(root, cfg.recordsDir, 'lanes', 'gaps.tsv');
const rewritesFile = (root, cfg) => join(root, cfg.recordsDir, 'lanes', 'rewrites.tsv');
const one = s => String(s || '').replace(/[\t\r\n]+/g, ' ').trim();

const SHELL_WORDS = new Set(['do', 'then', 'else', 'elif', 'if', 'while', 'until', '!', '{', '}', 'done', 'fi', 'esac']);
export function jobWords(command) {
  const text = String(command || '').replace(/<<-?\s*['"]?(\w+)['"]?[^\n]*\n[\s\S]*?\n\s*\1\s*(?:\n|$)/g, '\n')
    .replace(/'[^']*'|"(?:[^"\\]|\\.)*"/g, ' ').replace(/\\[()]/g, ' ');
  if (/\s--test\b|\brecollector(?:\.mjs)?\b/.test(text)) return [];
  const found = new Set();
  for (const seg of text.split(/&&|\|\||[;|\n()]/)) {
    const tokens = seg.trim().split(/\s+/).filter(Boolean);
    while (tokens.length && (/^[A-Za-z_]\w*=/.test(tokens[0]) || WRAPPERS.has(tokens[0]) || SHELL_WORDS.has(tokens[0]) || /^\d+[smh]?$/.test(tokens[0]) || /^-/.test(tokens[0]))) tokens.shift();
    if (!tokens.length || READERS.has(basename(tokens[0])) || tokens[0] === 'for' || tokens[0] === 'case') continue;
    for (const token of tokens) {
      if (token.startsWith('-') || token.startsWith('$')) continue;
      for (const word of basename(token).split(/[^A-Za-z0-9]+|(?<=[a-z])(?=[A-Z])/).map(w => w.toLowerCase())) if (JOB_WORDS.has(word)) found.add(word);
    }
  }
  return [...found];
}

const scriptNames = command => [...String(command).matchAll(/[\w./-]+\.(?:sh|mjs|cjs|js|py)\b/g)].map(m => basename(m[0]));
export function coveredBy(procs, command) {
  const scripts = scriptNames(command);
  return procs.filter(p => onMatchers(p.on).some(m => m.test(command)) || (p.tool && scripts.some(s => p.tool.includes(s))));
}

function rows(file) {
  return existsSync(file) ? readFileSync(file, 'utf8').split('\n').filter(Boolean).map(l => l.split('\t')) : [];
}

export function noteJobGap(root, cfg, lane, command, {procs = null} = {}) {
  const words = jobWords(command);
  if (!words.length || coveredBy(procs || loadProcedures(root, cfg).items, command).length) return '';
  const nowZ = nowInZone(cfg), file = gapsFile(root, cfg), cmd = clip(one(command), 300);
  if (rows(file).some(([st, , , c]) => c === cmd && nowZ.epochMs - stampMs(st, cfg, nowZ) < SHOW_AGAIN_MS)) return '';
  mkdirSync(dirname(file), {recursive: true});
  appendFileSync(file, `${nowZ.stamp}\t${lane?.id || ''}\t${words.join(',')}\t${cmd}\n`);
  return `NO PROCEDURE for this job (${words.join(', ')}): write or extend one this turn, its on: or tool: naming this command. The gap is logged and stays on the board until a procedure covers it.`;
}

export function uncoveredJobs(root, cfg, {lane = null, days = JOB_DAYS, procs = null} = {}) {
  const nowZ = nowInZone(cfg), all = procs || loadProcedures(root, cfg).items, seen = new Set(), out = [];
  for (const [stamp, id, words, command] of rows(gapsFile(root, cfg)).reverse()) {
    if (!command || seen.has(command) || (lane && id && id !== lane.id) || nowZ.epochMs - stampMs(stamp, cfg, nowZ) > days * 86400000) continue;
    seen.add(command);
    const now = jobWords(command);
    if (now.length && !coveredBy(all, command).length) out.push({stamp, lane: id, words: now, command});
  }
  return out;
}

export function openRewrite(root, cfg, lane, cite, procIds = []) {
  const nowZ = nowInZone(cfg), file = rewritesFile(root, cfg);
  mkdirSync(dirname(file), {recursive: true});
  appendFileSync(file, `${nowZ.stamp}\t${lane?.id || ''}\t${one(cite)}\t${procIds.join(',')}\t${nowZ.epochMs}\n`);
  return `PROCEDURE REWRITE OPEN for ${cite || 'this correction'}: ${procIds.length ? procIds.join(', ') : 'no procedure matched, so write the one this job needs'}. Commit the rewrite to ${cfg.recordsDir}/procedures this turn: the board holds it until that commit lands.`;
}

function lastCommitMs(root, paths) {
  try {
    const out = execFileSync('git', ['log', '-1', '--format=%ct', '--', ...paths], {cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore']}).trim();
    return out ? Number(out) * 1000 : 0;
  } catch { return 0; }
}

export function owedRewrites(root, cfg, {lane = null} = {}) {
  const nowZ = nowInZone(cfg), dir = `${cfg.recordsDir}/procedures`, out = [];
  for (const [stamp, id, cite, ids, ms] of rows(rewritesFile(root, cfg))) {
    if (lane && id && id !== lane.id) continue;
    const named = (ids || '').split(',').filter(Boolean), at = Math.floor((Number(ms) || stampMs(stamp, cfg, nowZ)) / 1000) * 1000;
    const landed = lastCommitMs(root, named.length ? named.map(p => `${dir}/${p}.md`) : [dir]);
    if (landed <= at) out.push({stamp, lane: id, cite, procs: named});
  }
  return out;
}

export function gapBoardLines(root, cfg, {lane = null, compact = false} = {}) {
  const max = compact ? 3 : 8, out = [], jobs = uncoveredJobs(root, cfg, {lane});
  if (jobs.length) {
    out.push(`JOBS WITHOUT A PROCEDURE (${jobs.length}, write or extend one: its on: or tool: names the command):`);
    for (const j of jobs.slice(0, max)) out.push(`- ${j.stamp.slice(5, 16)} ${j.words.join(', ')}: ${clip(j.command, compact ? 90 : 140)}`);
    if (jobs.length > max) out.push(`  + ${jobs.length - max} more in ${cfg.recordsDir}/lanes/gaps.tsv`);
  }
  return out;
}

export function deliveryGapHits({root, cfg, rawText, draftKind, procs = null}) {
  if (!DELIVER_KINDS.has(draftKind)) return [];
  const prose = String(rawText).replace(/`[^`\n]*`/g, ' ').replace(/\S*\/\S*/g, ' ').replace(/[\w.-]*\w\.[a-z0-9]{1,5}\b/gi, ' ').replace(/\w*_\w*/g, ' ');
  const delivered = new Set([...prose.toLowerCase().matchAll(/[a-z]+/g)].map(m => DELIVERED.get(m[0])).filter(Boolean));
  if (!delivered.size) return [];
  const jobs = uncoveredJobs(root, cfg, {days: 2, procs}).filter(j => j.words.some(w => delivered.has(JOB_WORDS.get(w))));
  if (!jobs.length) return [];
  const j = jobs[0], what = j.words.map(w => JOB_WORDS.get(w)).filter(w => delivered.has(w))[0];
  return [{p: {id: 'procedure-gap', file: `${cfg.recordsDir}/lanes/gaps.tsv`}, line: `It delivers ${what === 'deploy' ? 'a deploy' : `the ${what}`} that a job with no procedure built (${clip(j.command, 120)}). Write or extend that job's procedure first, then send.`, distinct: [what], rule: true, score: 22, hard: true, noOk: true}];
}
