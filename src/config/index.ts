/**
 * INI-style `.git/config` reader/writer.
 *
 * Format overview:
 *   [section]           ← bare section
 *   [section "subsection"]  ← section with quoted subsection
 *       key = value
 *
 * Keys and section names are case-insensitive (lowercased internally).
 * Subsection names are case-sensitive.
 * Values may be quoted strings, booleans, integers, or plain text.
 */

import { readFile, writeFile } from 'node:fs/promises';

// ─── Types ───────────────────────────────────────────────────────────────────

/** A fully qualified config key, e.g. "core.bare" or "remote.origin.url". */
export type ConfigKey = string;

export interface ConfigSection {
  /** Section name (lower-cased), e.g. "core" or "remote". */
  name: string;
  /** Optional subsection (case-sensitive), e.g. "origin". */
  subsection?: string | undefined;
  entries: Map<string, string>;
}

export type Config = ConfigSection[];

// ─── Parse ───────────────────────────────────────────────────────────────────

/**
 * Parse a `.git/config` (or global config) file into sections.
 *
 * Does not error on unknown keys; unknown sections are preserved.
 */
export function parseConfig(text: string): Config {
  const sections: Config = [];
  let current: ConfigSection | null = null;

  for (const rawLine of text.split('\n')) {
    const line = rawLine.trim();

    // Skip empty lines and comments
    if (line === '' || line.startsWith('#') || line.startsWith(';')) continue;

    // Section header: [core], [remote "origin"], [branch "main"]
    const sectionMatch = /^\[([A-Za-z0-9._-]+)(?:\s+"([^"]*)")?\]/.exec(line);
    if (sectionMatch) {
      const secName = sectionMatch[1] ?? '';
      const secSub  = sectionMatch[2];
      current = secSub !== undefined
        ? { name: secName.toLowerCase(), subsection: secSub, entries: new Map() }
        : { name: secName.toLowerCase(), entries: new Map() };
      sections.push(current);
      continue;
    }

    // Key = value (within the current section)
    const eqIdx = line.indexOf('=');
    if (eqIdx !== -1 && current !== null) {
      const key = line.slice(0, eqIdx).trim().toLowerCase();
      const raw = line.slice(eqIdx + 1).trim();
      // Strip optional surrounding quotes
      const value = raw.startsWith('"') && raw.endsWith('"')
        ? raw.slice(1, -1)
        : raw;
      current.entries.set(key, value);
    }
  }

  return sections;
}

// ─── Lookup helpers ──────────────────────────────────────────────────────────

/**
 * Look up a configuration value.
 *
 * @param path  "section.key" or "section.subsection.key"
 * @returns     The string value, or `undefined` if not set.
 */
export function getConfigValue(config: Config, path: string): string | undefined {
  const parts = path.split('.');
  if (parts.length < 2) return undefined;

  let sectionName: string;
  let subsection: string | undefined;
  let key: string;

  if (parts.length === 2) {
    [sectionName, key] = [(parts[0] ?? '').toLowerCase(), (parts[1] ?? '').toLowerCase()];
  } else {
    // section.subsection.key — subsection is the middle part(s)
    sectionName = (parts[0] ?? '').toLowerCase();
    key = (parts[parts.length - 1] ?? '').toLowerCase();
    subsection = parts.slice(1, -1).join('.');
  }

  // Last matching value wins (Git behaviour)
  let result: string | undefined;
  for (const sec of config) {
    if (sec.name !== sectionName) continue;
    if (subsection !== undefined && sec.subsection !== subsection) continue;
    const v = sec.entries.get(key);
    if (v !== undefined) result = v;
  }
  return result;
}

export function getBool(config: Config, path: string, fallback = false): boolean {
  const v = getConfigValue(config, path);
  if (v === undefined) return fallback;
  return v === 'true' || v === '1' || v === 'yes' || v === 'on';
}

export function getInt(config: Config, path: string, fallback = 0): number {
  const v = getConfigValue(config, path);
  if (v === undefined) return fallback;
  const n = parseInt(v, 10);
  return Number.isNaN(n) ? fallback : n;
}

// ─── User identity ───────────────────────────────────────────────────────────

export interface UserIdentity {
  name: string;
  email: string;
}

/**
 * Extract user.name and user.email.  Throws if either is not configured.
 */
export function getUserIdentity(config: Config): UserIdentity {
  const name  = getConfigValue(config, 'user.name');
  const email = getConfigValue(config, 'user.email');
  if (!name)  throw new Error('user.name is not set in git config');
  if (!email) throw new Error('user.email is not set in git config');
  return { name, email };
}

// ─── Remote helpers ──────────────────────────────────────────────────────────

export interface RemoteConfig {
  name: string;
  url: string;
  fetch?: string | undefined;
}

export function getRemote(config: Config, name = 'origin'): RemoteConfig | undefined {
  const url = getConfigValue(config, `remote.${name}.url`);
  if (!url) return undefined;
  return {
    name,
    url,
    fetch: getConfigValue(config, `remote.${name}.fetch`),
  };
}

export function listRemotes(config: Config): RemoteConfig[] {
  const names = new Set<string>();
  for (const sec of config) {
    if (sec.name === 'remote' && sec.subsection) {
      names.add(sec.subsection);
    }
  }
  const result: RemoteConfig[] = [];
  for (const n of names) {
    const r = getRemote(config, n);
    if (r) result.push(r);
  }
  return result;
}

// ─── Write / mutate ──────────────────────────────────────────────────────────

/**
 * Set (or add) a value in a config section.  Mutates the Config array.
 */
export function setConfigValue(
  config: Config,
  path: string,
  value: string,
): void {
  const parts = path.split('.');
  if (parts.length < 2) throw new Error(`Invalid config key: ${path}`);

  let sectionName: string;
  let subsection: string | undefined;
  let key: string;

  if (parts.length === 2) {
    [sectionName, key] = [(parts[0] ?? '').toLowerCase(), (parts[1] ?? '').toLowerCase()];
  } else {
    sectionName = (parts[0] ?? '').toLowerCase();
    key = (parts[parts.length - 1] ?? '').toLowerCase();
    subsection = parts.slice(1, -1).join('.');
  }

  // Find or create a matching section
  let sec: ConfigSection | undefined = config.find(
    s => s.name === sectionName && s.subsection === subsection,
  );
  if (!sec) {
    const newSec: ConfigSection = subsection !== undefined
      ? { name: sectionName, subsection, entries: new Map() }
      : { name: sectionName, entries: new Map() };
    config.push(newSec);
    sec = newSec;
  }
  sec.entries.set(key, value);
}

/**
 * Serialize config sections back to INI text.
 */
export function serializeConfig(config: Config): string {
  const lines: string[] = [];
  for (const sec of config) {
    const header = sec.subsection !== undefined
      ? `[${sec.name} "${sec.subsection}"]`
      : `[${sec.name}]`;
    lines.push(header);
    for (const [k, v] of sec.entries) {
      lines.push(`\t${k} = ${v}`);
    }
  }
  return lines.join('\n') + '\n';
}

// ─── File I/O helpers ─────────────────────────────────────────────────────────

export async function readConfigFile(path: string): Promise<Config> {
  try {
    const text = await readFile(path, 'utf8');
    return parseConfig(text);
  } catch {
    return [];
  }
}

export async function writeConfigFile(path: string, config: Config): Promise<void> {
  await writeFile(path, serializeConfig(config), 'utf8');
}
