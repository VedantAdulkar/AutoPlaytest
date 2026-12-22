import fs from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import { PATHS } from '../core/paths.js';
import { CaseResultSchema, type CaseResult } from '../reporting/result-schema.js';
import { maskDeep } from '../core/secrets.js';

export const runDir = (runId: string) => path.join(PATHS.results, runId);
export const relToProject = (abs: string) => path.relative(path.dirname(PATHS.results), abs).split(path.sep).join('/');
/** The project is mounted at /work in the MCP browser container. */
export const mcpPath = (rel: string) => `${process.env.UTA_MCP_PROJECT_DIR ?? '/work'}/${rel}`;

export const RunMetaSchema = z.object({
  runId: z.string(), env: z.string(), baseUrl: z.string(), mode: z.enum(['agent', 'script']),
  startedAt: z.string(), finishedAt: z.string().nullable(), triggeredBy: z.string(), target: z.string().optional(),
});
export type RunMeta = z.infer<typeof RunMetaSchema>;

export function newRunId(envKey: string, d = new Date()) {
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}-${envKey}`;
}

export function writeJsonAtomic(file: string, value: unknown) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(value, null, 2));
  fs.renameSync(tmp, file);
}

export const readJson = <T>(file: string): T => JSON.parse(fs.readFileSync(file, 'utf8')) as T;

/** Validate, mask secrets, and write results/<runId>/cases/<ID>.json immediately. */
export function writeCaseResult(runId: string, r: CaseResult): string {
  const safe = CaseResultSchema.parse(maskDeep(r));
  const file = path.join(runDir(runId), 'cases', `${r.id}.json`);
  writeJsonAtomic(file, safe);
  return file;
}

export function readCaseResults(runId: string): CaseResult[] {
  const dir = path.join(runDir(runId), 'cases');
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir).filter((f) => f.endsWith('.json')).sort().map((f) => CaseResultSchema.parse(readJson(path.join(dir, f))));
}

export function latestRunId(): string | undefined {
  if (!fs.existsSync(PATHS.results)) return undefined;
  return fs.readdirSync(PATHS.results).filter((d) => fs.existsSync(path.join(PATHS.results, d, 'run.json'))).sort().pop();
}
