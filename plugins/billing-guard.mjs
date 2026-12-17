import {existsSync, readFileSync} from 'node:fs';
import {homedir} from 'node:os';
import {join, resolve} from 'node:path';
import {optionText, writeFileAtomic} from '../core.mjs';

export const BILLING_GUARD_MATCHER = 'mcp__claude-code-remote__create_session|mcp__claude-code-remote__update_trigger|mcp__claude-code-remote__create_trigger|Agent';
export const DEFAULT_DENY_MODELS = ['fable'];
export const DEFAULT_DENY_EFFORTS = ['xhigh', 'extrahigh', 'max'];
export const DEFAULT_DENY_REASON = "No agent starts a Fable session or an xhigh or max effort session on the person's subscription. The person starts those directly. Use Opus or Sonnet at high or medium.";

const normalizeEffort = v => String(v || '').trim().toLowerCase().replace(/[\s_-]+/g, '');

function collectFields(obj, out, visited, depth = 0) {
  if (!obj || typeof obj !== 'object' || depth > 6 || visited.has(obj)) return;
  visited.add(obj);
  if (Array.isArray(obj)) {
    for (const item of obj) collectFields(item, out, visited, depth + 1);
    return;
  }
  for (const [k, v] of Object.entries(obj)) {
    if (typeof v === 'string') {
      if (/model/i.test(k)) out.models.push(v);
      if (/effort/i.test(k)) out.efforts.push(v);
    } else if (v && typeof v === 'object') {
      collectFields(v, out, visited, depth + 1);
    }
  }
}

export function checkBillingGuard(input, cfg = null) {
  const custom = cfg?.raw?.billingGuard || {};
  const denyModels = (Array.isArray(custom.denyModels) && custom.denyModels.length ? custom.denyModels : DEFAULT_DENY_MODELS)
    .map(m => String(m || '').trim().toLowerCase()).filter(Boolean);
  const denyEfforts = new Set(
    (Array.isArray(custom.denyEfforts) && custom.denyEfforts.length ? custom.denyEfforts : DEFAULT_DENY_EFFORTS)
      .map(normalizeEffort).filter(Boolean),
  );
  const reason = typeof custom.reason === 'string' && custom.reason.trim() ? custom.reason.trim() : DEFAULT_DENY_REASON;
  const payload = input && typeof input === 'object' ? (input.tool_input ?? input) : {};
  const fields = {models: [], efforts: []};
  collectFields(payload, fields, new WeakSet());

  for (const m of fields.models) {
    const low = m.toLowerCase();
    const hit = denyModels.find(tok => low.includes(tok));
    if (hit) return {allowed: false, reason, matched: `model:${m}`};
  }
  for (const e of fields.efforts) {
    if (denyEfforts.has(normalizeEffort(e))) return {allowed: false, reason, matched: `effort:${e}`};
  }
  return {allowed: true, reason: '', matched: ''};
}

export function billingGuardResponse(input, cfg = null) {
  const verdict = checkBillingGuard(input, cfg);
  if (verdict.allowed) return null;
  return {
    hookSpecificOutput: {
      hookEventName: 'PreToolUse',
      permissionDecision: 'deny',
      permissionDecisionReason: verdict.reason,
    },
  };
}

export function writeBillingGuardHook(root, {settingsPath = '', command = 'npx recollector', matcher = BILLING_GUARD_MATCHER} = {}) {
  const path = settingsPath || join(root, '.claude', 'settings.json');
  let settings = {};
  try { if (existsSync(path)) settings = JSON.parse(readFileSync(path, 'utf8')); } catch { return 'kept existing (not JSON)'; }
  const list = ((settings.hooks ??= {}).PreToolUse ??= []);
  const already = list.some(e => {
    const raw = JSON.stringify(e);
    return raw.includes('billing-guard') || (/create_session/.test(e.matcher || '') && /fable|xhigh/i.test(raw));
  });
  if (already) return 'kept existing';
  list.push({
    matcher,
    hooks: [{
      type: 'command',
      command: `${command} billing-guard`,
      timeout: 10,
      statusMessage: 'Checking for Fable or extra high sessions',
    }],
  });
  writeFileAtomic(path, JSON.stringify(settings, null, 2) + '\n');
  return 'written';
}

export function cmdBillingGuard(root, cfg, flags = {}, pos = []) {
  const sub = pos[0] || '';
  if (sub === 'install' || flags.install) {
    const userMode = Boolean(flags.user);
    const settingsPath = optionText(flags.settings)
      ? resolve(root, optionText(flags.settings))
      : userMode ? join(homedir(), '.claude', 'settings.json') : join(root, '.claude', 'settings.json');
    const command = userMode ? `npx recollector --root ${JSON.stringify(root)}` : 'npx recollector';
    console.log(`${settingsPath}: billing-guard ${writeBillingGuardHook(root, {settingsPath, command})}`);
    return;
  }
  let input = {};
  if (!process.stdin.isTTY) {
    try { input = JSON.parse(readFileSync(0, 'utf8')); } catch { return; }
  }
  const resp = billingGuardResponse(input, cfg);
  if (resp) console.log(JSON.stringify(resp));
}

export const plugin = {
  name: 'billing-guard',
  commands: {'billing-guard': cmdBillingGuard},
};
