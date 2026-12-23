import {existsSync} from 'node:fs';
import {dirname, join, resolve} from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const WIRED = new Set(['claude-code', 'billing-guard', 'mail', 'deliver', 'reconcile', 'budgets', 'deploy-notes']);
const loaded = new Map();

const problem = (name, err) => console.error(`plug-in ${name}: ${String(err?.message || err).split('\n')[0]}`);

export async function loadPlugins(root, cfg) {
  for (const name of cfg.plugins) {
    if (WIRED.has(name) || loaded.has(name)) continue;
    const file = /^\.{0,2}\//.test(name) ? resolve(root, name) : join(HERE, 'plugins', `${name}.mjs`);
    loaded.set(name, null);
    if (!existsSync(file)) { problem(name, `no such file: ${file}`); continue; }
    try {
      const {plugin} = await import(pathToFileURL(file).href);
      if (!plugin?.name) throw new Error('it exports no plugin with a name');
      loaded.set(name, plugin);
    } catch (err) { problem(name, err); }
  }
}

export function pluginLines(root, cfg, when, input = {}) {
  const out = [];
  for (const [name, plugin] of loaded) {
    try { out.push(...[plugin?.lines?.[when]?.(root, cfg, input) || []].flat().filter(l => typeof l === 'string' && l.trim())); }
    catch (err) { problem(name, err); }
  }
  return out;
}

export async function pluginCommand(root, cfg, command, flags, words) {
  for (const plugin of loaded.values()) {
    if (!Object.hasOwn(plugin?.commands || {}, command)) continue;
    await plugin.commands[command](root, cfg, flags, words);
    return true;
  }
  return false;
}
