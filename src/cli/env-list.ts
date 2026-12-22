
import { loadEnvironmentsFile, missingVars, resolveEnvironment, ConfigError } from '../core/index.js';
import { sessionStatus } from '../auth/session.js';

try {
  const cfg = loadEnvironmentsFile();
  const rows = Object.keys(cfg.environments).map((key) => {
    const env = resolveEnvironment(key);
    const roles = Object.keys(env.auth.users);
    const missing = missingVars(env);
    const sessions = roles.map((r) => `${r}:${sessionStatus(env, r).state}`).join(' ');
    return {
      env: key + (key === cfg.defaultEnv ? ' *' : ''),
      name: env.name,
      baseUrl: env.baseUrl,
      auth: env.auth.type,
      roles: roles.join(',') || '-',
      prod: env.isProduction ? 'YES' : 'no',
      mutations: env.allowMutations ? 'allowed' : 'blocked',
      '.env': env.auth.type === 'form' ? (missing.length ? `MISSING ${missing.length}` : 'ok') : 'n/a',
      sessions: sessions || '-',
    };
  });
  console.table(rows);
  console.log('* = defaultEnv. Credential values are never shown.');
} catch (e) {
  console.error((e as Error).message);
  process.exit(e instanceof ConfigError ? 2 : 1);
}
