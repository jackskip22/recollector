import {existsSync, mkdirSync, readFileSync, writeFileSync} from 'node:fs';
import {dirname, join} from 'node:path';
import {fail} from '../core.mjs';

export function mailConfig(cfg) {
  const raw = cfg?.mail || cfg?.raw?.mail;
  if (!raw || typeof raw !== 'object') return null;
  return {
    branch: 'mail', remote: 'origin', folder: 'mail', alarmFraction: 0.25, alarmMaxFiles: 20,
    ...raw, enabled: raw.enabled === true,
  };
}

export function buildMailGuardWorkflow(branch = 'mail') {
  return `name: Recollector mail wipe guard

on:
  push:
    branches:
      - ${branch}

permissions:
  contents: write

jobs:
  mail-guard:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
        with:
          fetch-depth: 0
      - uses: actions/setup-node@v4
        with:
          node-version: 22
      - name: Check mail branch for unrecorded bulk deletions
        run: |
          git config user.name "recollector-mail-guard"
          git config user.email "recollector-mail-guard@users.noreply.github.com"
          npx --yes recollector mail check --write-alerts
`;
}

export function ensureMailGuardWorkflow(root, branch = 'mail') {
  const wfPath = join(root, '.github', 'workflows', 'recollector-mail-guard.yml');
  if (existsSync(wfPath)) return 'kept existing';
  mkdirSync(dirname(wfPath), {recursive: true});
  writeFileSync(wfPath, buildMailGuardWorkflow(branch));
  return 'created';
}

export async function mailAlertLines(root, cfg, {fetch = false, refs = null, hasRemote = false} = {}) {
  const mail = mailConfig(cfg);
  if (!mail?.enabled) return [];
  const mb = mail.branch || 'mail', mr = mail.remote || 'origin';
  if (refs && !refs.has(`refs/heads/${mb}`) && !refs.has(`refs/remotes/${mr}/${mb}`) && !hasRemote) return [];
  try {
    const {checkMailAlerts, formatMailAlerts} = await import('../mail.mjs');
    return formatMailAlerts(checkMailAlerts(root, mail, {fetch}).alerts);
  } catch {
    return [];
  }
}

export async function teamLines(root, cfg, {fetch = false, nowMs = Date.now(), rosterLines = null} = {}) {
  const fromRoster = typeof rosterLines === 'function' ? rosterLines() : null;
  if (fromRoster) return fromRoster;
  const mail = mailConfig(cfg);
  if (!mail?.enabled) return [];
  try {
    const {teamBoxes} = await import('../mail.mjs');
    let roster = null;
    try { roster = JSON.parse(readFileSync(join(root, cfg.recordsDir || 'records', 'workers.json'), 'utf8')).workers.flatMap(w => [w.mail || w.id, ...(w.slots || [])].map(id => String(id).toLowerCase())); } catch {}
    const team = mail.team || roster;
    const rows = teamBoxes(root, team ? {...mail, team} : mail, {nowMs, fetch});
    if (!rows.length) return [];
    const idle = mail.idleHours ?? 2, tz = cfg.timezone || cfg.raw?.timezone || 'UTC';
    const at = ms => ms === null ? 'never' : new Intl.DateTimeFormat('en-GB', {timeZone: tz, day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', hour12: false}).format(ms);
    const lines = [`TEAM (${rows.length} on the mail branch, last 48h${team ? '' : ', list the workers in records/workers.json'}): ${rows.map(r => r.box).join(', ')}`];
    for (const r of rows.filter(r => r.waitingHours >= idle)) {
      lines.push(`- IDLE ${r.box}: reported ${at(r.lastOut)}, no mail to it since ${at(r.lastIn)} (${Math.floor(r.waitingHours)}h). Answer it or give it work: recollector mail send ${r.box}`);
    }
    return lines;
  } catch {
    return [];
  }
}

export async function cmdMail(root, cfg, mailArgs = []) {
  const mail = mailConfig(cfg);
  if (!mail?.enabled) fail('Enable mail with recollector init --mail.');
  const {runMail} = await import('../mail.mjs');
  return runMail(root, mail, mailArgs);
}

export const plugin = {
  name: 'mail',
  commands: {mail: cmdMail},
};
