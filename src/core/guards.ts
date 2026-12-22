import type { ResolvedEnvironment } from './env-schema.js';
import { ConfigError } from './errors.js';

/**
 * Production safety. Callers pass the CLI flag --confirm-production (or
 * UI_CONFIRM_PRODUCTION=<env key>) only after the human explicitly agreed.
 */
export function assertRunAllowed(env: ResolvedEnvironment, opts: { confirmProduction?: boolean } = {}) {
  if (!env.isProduction) return;
  const confirmed = opts.confirmProduction || process.env.UI_CONFIRM_PRODUCTION === env.key;
  if (!confirmed) {
    throw new ConfigError(
      `"${env.key}" is marked isProduction: true. Re-run with --confirm-production after a human has explicitly approved this run.`,
    );
  }
}

/** Mutating cases never run on production, and only where allowMutations is true. */
export function mutationBlockReason(env: ResolvedEnvironment, mutates: boolean): string | null {
  if (!mutates) return null;
  if (env.isProduction) return `case mutates data and "${env.key}" is production`;
  if (!env.allowMutations) return `case mutates data and "${env.key}" has allowMutations: false`;
  return null;
}
