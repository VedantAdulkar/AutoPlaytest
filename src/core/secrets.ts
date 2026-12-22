import { loadDotenv, loadEnvironmentsFile } from './env-loader.js';

const MIN_LEN = 3; // don't mask 1-2 char values; they would shred normal text

/** All secret VALUES from every configured env (for masking output). */
export function collectSecretValues(): string[] {
  loadDotenv();
  const cfg = loadEnvironmentsFile();
  const names = new Set<string>();
  for (const env of Object.values(cfg.environments)) {
    for (const u of Object.values(env.auth.users)) {
      [u.usernameVar, u.passwordVar, ...(u.extraVars ?? [])].forEach((n) => names.add(n));
    }
  }
  // Anything ending in _PASS/_PASSWORD/_SECRET/_TOKEN/_KEY in .env is also masked.
  for (const k of Object.keys(process.env)) {
    if (/_(PASS|PASSWORD|SECRET|TOKEN|KEY|OTP_SEED)$/.test(k)) names.add(k);
  }
  return [...names]
    .map((n) => process.env[n])
    .filter((v): v is string => !!v && v.length >= MIN_LEN)
    .sort((a, b) => b.length - a.length);
}

export function makeMasker(secrets = collectSecretValues()) {
  if (!secrets.length) return (s: string) => s;
  const esc = secrets.map((s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  const re = new RegExp(esc.join('|'), 'g');
  return (s: string) => s.replace(re, '***MASKED***');
}

/** Deep-mask every string in a JSON-able value. */
export function maskDeep<T>(value: T, mask = makeMasker()): T {
  if (typeof value === 'string') return mask(value) as T;
  if (Array.isArray(value)) return value.map((v) => maskDeep(v, mask)) as T;
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, maskDeep(v, mask)])) as T;
  }
  return value;
}
