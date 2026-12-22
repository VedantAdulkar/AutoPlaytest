/**
 * Convert tester spreadsheets into case files.
 *   npm run cases:import -- testcases.xlsx [--dry-run] [--overwrite] [--env uat]
 * Existing case files are never overwritten unless --overwrite is given.
 * Imported cases are linted right away; anything missing is marked <TO_CONFIRM: ...>.
 */
import fs from 'node:fs';
import path from 'node:path';
import { ConfigError, parseArgs, resolveEnvironment } from '../core/index.js';
import { loadCases } from '../core/case-parser.js';
import { indexIds, lintCases } from '../core/linter.js';
import { importFile, renderCase } from './importer.js';
import { ROOT } from '../core/paths.js';

const args = parseArgs();
async function main() {
  const file = args.positional[0];
  if (!file) throw new ConfigError('Usage: npm run cases:import -- <file.xlsx|file.csv> [--dry-run] [--overwrite]');
  const imported = await importFile(path.resolve(file));
  const ids = new Map<string, number>();
  imported.forEach((c) => ids.set(c.id, (ids.get(c.id) ?? 0) + 1));

  const written: string[] = [];
  for (const c of imported) {
    const rel = path.relative(ROOT, c.file);
    if ((ids.get(c.id) ?? 0) > 1) c.warnings.push(`ID ${c.id} appears ${ids.get(c.id)} times in the sheet`);
    const exists = fs.existsSync(c.file);
    let action = exists ? (args.has('overwrite') ? 'overwrite' : 'SKIP (exists)') : 'new';
    if (args.has('dry-run')) action = `dry-run (${action})`;
    console.log(`${action.padEnd(20)} ${rel}${c.warnings.length ? `\n    warn ${c.warnings.join('\n    warn ')}` : ''}`);
    if (args.has('dry-run') || (exists && !args.has('overwrite'))) continue;
    fs.mkdirSync(path.dirname(c.file), { recursive: true });
    fs.writeFileSync(c.file, renderCase(c));
    written.push(c.file);
  }
  console.log(`\n${imported.length} cases read, ${written.length} written.`);
  if (!written.length) return;

  const env = resolveEnvironment(args.str('env'));
  const all = loadCases();
  const results = lintCases(
    all.cases.filter((c) => written.includes(path.join(ROOT, c.file))),
    all.failures.filter((f) => written.includes(path.join(ROOT, f.file))),
    env,
    indexIds([...all.cases, ...all.failures]),
  );
  const nc = results.filter((r) => r.status === 'NEEDS_CLARIFICATION');
  console.log(`Lint (env=${env.key}): ${results.length - nc.length} runnable, ${nc.length} NEEDS_CLARIFICATION. Run \`npm run cases:lint\` for details.`);
}
main().catch((e) => {
  console.error((e as Error).message);
  process.exit(e instanceof ConfigError ? 2 : 1);
});
