#!/usr/bin/env node
import {spawnSync} from 'node:child_process';
import {existsSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync} from 'node:fs';
import {dirname, join, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const RECOLLECTOR = join(HERE, 'recollector.mjs');

function parseArgs(argv) {
  let root = resolve(HERE, '..', 'project');
  let draftsDir = resolve(HERE, '..', 'drafts');
  let verbose = false;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--root' && argv[i + 1]) root = resolve(argv[++i]);
    else if (a.startsWith('--root=')) root = resolve(a.slice(7));
    else if (a === '--verbose' || a === '-v') verbose = true;
    else if (!a.startsWith('-')) draftsDir = resolve(a);
  }
  return {root, draftsDir, verbose};
}

function listDrafts(dir) {
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter(f => !f.startsWith('.') && statSync(join(dir, f)).isFile())
    .sort()
    .map(f => ({name: f, path: join(dir, f), bytes: statSync(join(dir, f)).size}));
}

function runBefore(root, file) {
  const t0 = performance.now();
  const res = spawnSync(process.execPath, [RECOLLECTOR, '--root', root, 'before', file], {
    encoding: 'utf8',
    env: process.env,
  });
  const ms = performance.now() - t0;
  if (res.error) throw res.error;
  if (res.status !== 0 && res.status !== 3) {
    throw new Error(`before failed on ${file} (exit ${res.status}):\n${res.stderr || res.stdout}`);
  }
  return {status: res.status, stdout: res.stdout || '', stderr: res.stderr || '', ms};
}

const {root, draftsDir, verbose} = parseArgs(process.argv.slice(2));
const stampPath = join(root, '.recollector-before.tsv');
const hadStamp = existsSync(stampPath);
const prevStamp = hadStamp ? readFileSync(stampPath, 'utf8') : '';

try {
  const stopDrafts = listDrafts(join(draftsDir, 'stop'));
  const passDrafts = listDrafts(join(draftsDir, 'pass'));
  if (!stopDrafts.length && !passDrafts.length) {
    console.error(`before-eval: no drafts found under ${draftsDir}`);
    process.exitCode = 1;
  } else {
    let recalled = 0;
    let falseStops = 0;
    let largest = {name: '', bytes: -1, ms: 0};

    for (const d of stopDrafts) {
      const r = runBefore(root, d.path);
      const stopped = r.status === 3;
      if (stopped) recalled++;
      if (d.bytes > largest.bytes) largest = {name: `stop/${d.name}`, bytes: d.bytes, ms: r.ms};
      if (verbose || !stopped) console.log(`  stop/${d.name}: ${stopped ? 'STOP' : 'MISS'} (${r.ms.toFixed(0)} ms)`);
    }

    for (const d of passDrafts) {
      const r = runBefore(root, d.path);
      const stopped = r.status === 3;
      if (stopped) falseStops++;
      if (d.bytes > largest.bytes) largest = {name: `pass/${d.name}`, bytes: d.bytes, ms: r.ms};
      if (verbose || stopped) console.log(`  pass/${d.name}: ${stopped ? 'FALSE STOP' : 'PASS'} (${r.ms.toFixed(0)} ms)`);
    }

    console.log(`recall: ${recalled} of ${stopDrafts.length} (stop drafts stopped)`);
    console.log(`false stops: ${falseStops} of ${passDrafts.length} (pass drafts stopped)`);
    if (largest.bytes >= 0) {
      console.log(`largest draft: ${largest.name} (${largest.bytes} B, ${largest.ms.toFixed(0)} ms)`);
    }
  }
} finally {
  if (hadStamp) writeFileSync(stampPath, prevStamp);
  else rmSync(stampPath, {force: true});
}
