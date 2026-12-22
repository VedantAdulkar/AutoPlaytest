import { loadEnvironmentsFile, missingVars, parseArgs, resolveEnvironment, ConfigError } from '../core/index.js';
import { buildEnvExample } from '../core/env-example.js';
import fs from 'node:fs';
import { PATHS } from '../core/paths.js';

/**
 * Validate config/environments.yaml, report missing .env variables (names only),
 * and warn if .env.example is out of date. Exit 0 = ok, 2 = config error, 3 = missing vars.
 *   npm run env:check [-- --env uat]
 */
const args = parseArgs();
try {
  const cfg = loadEnvironmentsFile();
  const keys = args.str('env') ? [resolveEnvironment(args.str('env')).key] : Object.keys(cfg.environments);
  let missingTotal = 0;
  for (const key of keys) {
    const env = resolveEnvironment(key);
    const missing = missingVars(env);
    missingTotal += missing.length;
    const tag = missing.length ? `MISSING in .env: ${missing.join(', ')}` : 'ok';
    console.log(`${key.padEnd(12)} ${env.auth.type.padEnd(14)} ${env.baseUrl}  ${tag}`);
  }
  const current = fs.existsSync(PATHS.envExample) ? fs.readFileSync(PATHS.envExample, 'utf8') : '';
  if (current !== buildEnvExample()) console.log('WARN .env.example is out of date: run `npm run env:example`');
  console.log('config/environments.yaml is valid.');
  process.exit(missingTotal ? 3 : 0);
} catch (e) {
  console.error((e as Error).message);
  process.exit(e instanceof ConfigError ? 2 : 1);
}
