import fs from 'node:fs';
import crypto from 'node:crypto';
import type { ResolvedEnvironment } from './env-schema.js';
import { ROOT } from './paths.js';
import path from 'node:path';

/**
 * Supported: {{env}} (env key), {{env.baseUrl}} {{env.loginPath}} {{env.name}} {{env.key}},
 * {{data.a.b}} (from the case's data file), {{role}}, {{today}}, {{today+N}}, {{today-N}} (YYYY-MM-DD),
 * {{random}} (same value for the whole case).
 */
export interface PlaceholderContext {
  env: ResolvedEnvironment;
  role: string;
  data?: unknown;
  random?: string;
  now?: Date;
}

const RE = /\{\{\s*([^}]+?)\s*\}\}/g;

export function getPath(obj: unknown, dotted: string): unknown {
  if (!dotted) return obj;
  return dotted.split('.').reduce<unknown>((o, k) => (o && typeof o === 'object' && k in (o as object) ? (o as Record<string, unknown>)[k] : undefined), obj);
}

const isoDate = (d: Date) => d.toISOString().slice(0, 10);

function lookup(expr: string, ctx: PlaceholderContext): string | undefined {
  if (expr === 'env' || expr === 'env.key') return ctx.env.key;
  if (expr.startsWith('env.')) {
    const v = (ctx.env as unknown as Record<string, unknown>)[expr.slice(4)];
    return typeof v === 'string' || typeof v === 'number' ? String(v) : undefined;
  }
  if (expr === 'role') return ctx.role;
  if (expr === 'random') return (ctx.random ??= crypto.randomBytes(3).toString('hex'));
  const m = expr.match(/^today(?:\s*([+-])\s*(\d+))?$/);
  if (m) {
    const d = new Date(ctx.now ?? Date.now());
    if (m[1]) d.setUTCDate(d.getUTCDate() + (m[1] === '+' ? 1 : -1) * Number(m[2]));
    return isoDate(d);
  }
  if (expr.startsWith('data.')) {
    const v = getPath(ctx.data, expr.slice(5));
    return v === undefined || (typeof v === 'object' && v !== null) ? undefined : String(v);
  }
  return undefined;
}

/** Replace placeholders; unknown ones are left in place and reported. */
export function resolveText(text: string, ctx: PlaceholderContext): { text: string; unresolved: string[] } {
  const unresolved: string[] = [];
  const out = text.replace(RE, (whole, expr: string) => {
    const v = lookup(expr, ctx);
    if (v === undefined) {
      unresolved.push(whole);
      return whole;
    }
    return v;
  });
  return { text: out, unresolved };
}

/** Resolve placeholders that only need env (used for data/reference paths). */
export const resolvePath = (p: string, env: ResolvedEnvironment) => resolveText(p, { env, role: 'none' });

/** "data/{{env}}/accounts.json#primary.balance" → { file, pointer } */
export function splitReference(ref: string): { file: string; pointer: string } {
  const i = ref.indexOf('#');
  return i < 0 ? { file: ref, pointer: '' } : { file: ref.slice(0, i), pointer: ref.slice(i + 1) };
}

export function readJsonFile(rel: string): { ok: true; value: unknown } | { ok: false; error: string } {
  const abs = path.resolve(ROOT, rel);
  if (!fs.existsSync(abs)) return { ok: false, error: `file not found: ${rel}` };
  try {
    return { ok: true, value: JSON.parse(fs.readFileSync(abs, 'utf8')) };
  } catch (e) {
    return { ok: false, error: `${rel} is not valid JSON: ${(e as Error).message}` };
  }
}

/** Look up a reference value. Missing file or path → found:false (the check becomes UNVERIFIED, never PASS). */
export function resolveReference(ref: string, env: ResolvedEnvironment): { found: true; value: unknown; file: string } | { found: false; reason: string } {
  const { text } = resolvePath(ref, env);
  const { file, pointer } = splitReference(text);
  const j = readJsonFile(file);
  if (!j.ok) return { found: false, reason: j.error };
  const v = getPath(j.value, pointer);
  if (v === undefined) return { found: false, reason: `path "${pointer}" not found in ${file}` };
  return { found: true, value: v, file };
}
