import {existsSync, readdirSync, readFileSync, statSync} from 'node:fs';
import {extname, join, relative, resolve} from 'node:path';
import {clip, fail, posix, printProcedure, readRecords} from '../core.mjs';

export const DEFAULT_GATE_PATTERNS = [
  {name: 'pro', re: /\bpro\b/i},
  {name: 'unlock', re: /\bunlock(?:ed|s|ing)?\b/i},
  {name: 'price', re: /\bpric(?:e|es|ing)\b|\$\d+(?:\.\d{2})?/i},
  {name: 'trial', re: /\btrial\b/i},
  {name: 'test-limit', re: /\b(?:test\s+(?:limit|mode|clip|restriction|only)|\d+\s*(?:s|sec|seconds?)\s+(?:limit|test|cap|max))\b/i},
  {name: 'limit', re: /\b(?:limit(?:ed|s)?|paywall|upgrade|subscri(?:be|ption))\b/i},
];

const TEXT_EXTS = new Set(['.html', '.htm', '.js', '.mjs', '.cjs', '.ts', '.tsx', '.jsx', '.css', '.json', '.md', '.txt', '.svg', '.xml']);
const SKIP_DIRS = new Set(['node_modules', '.git', 'dist', '.wrangler', '.next']);

function compilePatterns(cfg) {
  const custom = cfg?.raw?.deployNotes?.gates;
  if (!Array.isArray(custom) || !custom.length) return DEFAULT_GATE_PATTERNS;
  return custom.map(entry => typeof entry === 'string'
    ? {name: entry, re: new RegExp(entry, 'i')}
    : {name: entry.name || entry.pattern, re: new RegExp(entry.pattern, entry.flags || 'i')});
}

function collectFiles(targetPath, out = []) {
  const st = statSync(targetPath);
  if (st.isFile()) { out.push(targetPath); return out; }
  if (!st.isDirectory()) return out;
  for (const entry of readdirSync(targetPath, {withFileTypes: true})) {
    if (entry.isDirectory()) {
      if (!SKIP_DIRS.has(entry.name)) collectFiles(join(targetPath, entry.name), out);
    } else if (entry.isFile() && TEXT_EXTS.has(extname(entry.name).toLowerCase())) {
      out.push(join(targetPath, entry.name));
    }
  }
  return out.sort();
}

export function scanGates(targetPath, {patterns = DEFAULT_GATE_PATTERNS, maxBytes = 2 << 20} = {}) {
  if (!targetPath || !existsSync(targetPath)) fail(`deploy target not found: ${targetPath}`);
  const baseDir = statSync(targetPath).isDirectory() ? targetPath : resolve(targetPath, '..');
  const gates = [];
  for (const file of collectFiles(targetPath)) {
    let buf;
    try {
      if (statSync(file).size > maxBytes) continue;
      buf = readFileSync(file);
    } catch { continue; }
    if (buf.subarray(0, 8192).includes(0)) continue;
    const rel = posix(relative(baseDir, file)) || file;
    const lines = buf.toString('utf8').split(/\r?\n/);
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      if (!line.trim()) continue;
      const norm = line.replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/[_-]+/g, ' ');
      for (const p of patterns) {
        if (p.re.test(line) || p.re.test(norm)) {
          gates.push({file: rel, line: i + 1, gate: p.name, text: clip(line, 160)});
          break;
        }
      }
    }
  }
  return gates;
}

export function deployNotes(root, cfg, {product, targetPath = '', procedureId = '', full = false} = {}) {
  if (!product) fail('usage: recollector deploy-notes <product> [path]');
  const spec = readRecords(root, cfg, 'specs', {product});
  const procs = readRecords(root, cfg, 'procedures').items;
  const deployProc = procedureId
    ? procs.find(p => p.id === procedureId)
    : procs.find(p => /\bdeploy\b/i.test(`${p.id} ${p.title} ${p.when}`));
  const procedureText = deployProc ? printProcedure(deployProc, root, cfg) : '';
  const absTarget = targetPath ? resolve(root, targetPath) : '';
  const gates = absTarget ? scanGates(absTarget, {patterns: compilePatterns(cfg)}) : [];

  const lines = [`DEPLOY NOTES: ${spec.id}`];
  if (procedureText) {
    lines.push('', ...(full ? procedureText.split('\n') : procedureText.split('\n').slice(0, 6)));
  }
  lines.push('', `SPEC ${spec.id} (check every gate below against the person's words before deploying):`);
  if (spec.rules.length) lines.push('RULES AND RULINGS:', ...(full ? spec.rules : spec.rules.slice(0, 12)));
  if (spec.tagged.length) lines.push("THE PERSON'S WORDS ON IT:", ...(full ? spec.tagged : spec.tagged.slice(0, 10)));
  if (!spec.rules.length && !spec.tagged.length) lines.push(`  (no spec recorded for "${spec.id}" yet)`);

  if (absTarget) {
    lines.push('', `GATES FOUND ON ${posix(relative(root, absTarget)) || '.'} (${gates.length}):`);
    if (!gates.length) lines.push('  (none)');
    else {
      const cap = full ? gates.length : 40;
      for (const g of gates.slice(0, cap)) lines.push(`- ${g.file}:${g.line} [${g.gate}]: ${g.text}`);
      if (gates.length > cap) lines.push(`  + ${gates.length - cap} more: rerun with --full`);
      lines.push('Check every gate above against the spec. Remove any gate the owner never asked for before deploying.');
    }
  }
  return {product: spec.id, spec, procedure: deployProc || null, gates, lines};
}

export function cmdDeployNotes(root, cfg, flags, pos) {
  const product = pos[0] || '';
  const targetPath = flags.path || pos[1] || '';
  const res = deployNotes(root, cfg, {product, targetPath, procedureId: typeof flags.procedure === 'string' ? flags.procedure : '', full: Boolean(flags.full)});
  for (const line of res.lines) console.log(line);
}

export const plugin = {
  name: 'deploy-notes',
  commands: {'deploy-notes': cmdDeployNotes},
};
