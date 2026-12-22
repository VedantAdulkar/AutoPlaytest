import fs from 'node:fs';
import type { ResolvedEnvironment } from '../core/env-schema.js';
import { storageStatePath } from '../core/paths.js';

export type SessionState = 'not-needed' | 'missing' | 'stale' | 'fresh' | 'invalid';

export function sessionStatus(env: ResolvedEnvironment, role: string): { state: SessionState; path: string; ageHours?: number } {
  const path = storageStatePath(env.key, role);
  if (env.auth.type === 'none') return { state: 'not-needed', path };
  if (!fs.existsSync(path)) return { state: 'missing', path };
  try {
    const j = JSON.parse(fs.readFileSync(path, 'utf8'));
    if (!Array.isArray(j.cookies) || !Array.isArray(j.origins)) return { state: 'invalid', path };
  } catch {
    return { state: 'invalid', path };
  }
  const ageHours = (Date.now() - fs.statSync(path).mtimeMs) / 3_600_000;
  // storage-state files are supplied by a human; we only warn about age, never mark them stale
  if (env.auth.type !== 'storage-state' && ageHours > env.auth.sessionMaxAgeHours) return { state: 'stale', path, ageHours };
  return { state: 'fresh', path, ageHours };
}

/** Path to pass to browser.newContext({ storageState }) / MCP --storage-state, or undefined for auth none / role none. */
export function storageStateFor(env: ResolvedEnvironment, role: string | undefined): string | undefined {
  if (env.auth.type === 'none' || !role || role === 'none') return undefined;
  const s = sessionStatus(env, role);
  if (s.state !== 'fresh') {
    throw new Error(
      `No usable session for ${env.key}/${role} (${s.state}). Run: npm run auth:setup -- --env ${env.key} --role ${role}`,
    );
  }
  return s.path;
}
