import {existsSync, mkdirSync, writeFileSync} from 'node:fs';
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
