import { writeEnvExample } from '../core/env-example.js';
import { ConfigError } from '../core/errors.js';

try {
  const r = writeEnvExample();
  console.log(r.changed ? `Updated ${r.path}` : `${r.path} already up to date`);
} catch (e) {
  console.error((e as Error).message);
  process.exit(e instanceof ConfigError ? 2 : 1);
}
