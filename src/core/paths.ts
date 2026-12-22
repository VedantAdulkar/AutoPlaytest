import path from 'node:path';
import { fileURLToPath } from 'node:url';

/** Project root (two levels up from src/core). */
export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
export const p = (...parts: string[]) => path.join(ROOT, ...parts);

/** UI_* overrides exist for self-tests and CI; normal use needs none of them. */
export const PATHS = {
  get environments() { return process.env.UI_ENVIRONMENTS_FILE || p('config', 'environments.yaml'); },
  importMapping: p('config', 'import-mapping.yaml'),
  get consoleEnvironments() { return process.env.UI_CONSOLE_ENVIRONMENTS_FILE || p('config', 'environments.console.yaml'); },
  get dotenv() { return process.env.UI_DOTENV_FILE || p('.env'); },
  get envExample() { return process.env.UI_ENV_EXAMPLE_FILE || p('.env.example'); },
  get authDir() { return process.env.UI_AUTH_DIR || p('.auth'); },
  get cases() { return process.env.UI_CASES_DIR || p('cases'); },
  data: p('data'),
  get results() { return process.env.UI_RESULTS_DIR || p('results'); },
};

export const storageStatePath = (envKey: string, role: string) => path.join(PATHS.authDir, `${envKey}-${role}.json`);
