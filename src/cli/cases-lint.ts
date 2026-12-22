/**
 * Lint test cases.
 *   npm run cases:lint                      all cases, default env
 *   npm run cases:lint -- --env uat cases/authentication
 *   npm run cases:lint -- tag:smoke --json results/lint.json
 * Exit 0 = all runnable, 1 = some cases NEEDS_CLARIFICATION, 2 = config error.
 */
import fs from 'node:fs';
import path from 'node:path';
import { ConfigError, parseArgs, resolveEnvironment } from '../core/index.js';
import { loadCases } from '../core/case-parser.js';
import { indexIds, lintCases } from '../core/linter.js';

const args = parseArgs();
try {
  const env = resolveEnvironment(args.str('env'));
  const target = args.positional[0];
  const { cases, failures } = loadCases(target);
  const all = loadCases();
  const ids = indexIds([...all.cases, ...all.failures]);
  const results = lintCases(cases, failures, env, ids);

  if (!results.length) console.log(`No cases found for target "${target ?? 'all'}".`);
  for (const r of results) {
    console.log(`${r.status.padEnd(20)} ${r.id.padEnd(16)} ${r.file}`);
    for (const i of r.issues) console.log(`    ${i.level === 'error' ? 'ERROR' : 'warn '} ${i.field}: ${i.message}`);
  }
  const count = (s: string) => results.filter((r) => r.status === s).length;
  console.log(`\nenv=${env.key}  ${results.length} cases: ${count('OK')} OK, ${count('WARN')} WARN, ${count('NEEDS_CLARIFICATION')} NEEDS_CLARIFICATION`);
  const out = args.str('json');
  if (out) {
    fs.mkdirSync(path.dirname(path.resolve(out)), { recursive: true });
    fs.writeFileSync(out, JSON.stringify({ env: env.key, results }, null, 2));
  }
  process.exit(count('NEEDS_CLARIFICATION') && !args.has('no-fail') ? 1 : 0);
} catch (e) {
  console.error((e as Error).message);
  process.exit(e instanceof ConfigError ? 2 : 1);
}
