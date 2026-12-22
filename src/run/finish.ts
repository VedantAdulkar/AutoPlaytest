/**
 * Close a run: cases that were planned but never recorded become NOT_RUN ("interrupted"),
 * then results/<runId>/results.json is written with the full run.
 *   uta run:finish -- --run <runId>     (default: latest run)
 */
import fs from 'node:fs';
import path from 'node:path';
import { ConfigError, parseArgs } from '../core/index.js';
import { RunSchema, type CaseResult } from '../reporting/result-schema.js';
import { latestRunId, readCaseResults, readJson, relToProject, runDir, writeCaseResult, writeJsonAtomic, type RunMeta } from './run-files.js';
import type { Plan } from './plan.js';

export function finishRun(runId: string, opts: { markMissing?: boolean } = {}) {
  const dir = runDir(runId);
  const meta = readJson<RunMeta>(path.join(dir, 'run.json'));
  const planFile = path.join(dir, 'plan.json');
  if (opts.markMissing !== false && fs.existsSync(planFile)) {
    const done = new Set(readCaseResults(runId).map((c) => c.id));
    for (const pc of readJson<Plan>(planFile).cases.filter((c) => !done.has(c.id))) {
      writeCaseResult(runId, {
        id: pc.id, title: pc.title, suite: pc.suite, tags: pc.tags, priority: pc.priority, role: pc.role, file: pc.file,
        status: 'NOT_RUN', checks: [], steps: [], evidence: [], consoleErrors: [], failedRequests: [], durationMs: 0,
        failureCategory: null, needsInput: [], humanInterventions: [], notes: 'Not executed: the run ended before this case.', mode: meta.mode,
      });
    }
  }
  const cases: CaseResult[] = readCaseResults(runId);
  const run = RunSchema.parse({ ...meta, finishedAt: meta.finishedAt ?? new Date().toISOString(), cases });
  writeJsonAtomic(path.join(dir, 'run.json'), { ...meta, finishedAt: run.finishedAt });
  writeJsonAtomic(path.join(dir, 'results.json'), run);
  return run;
}

export function summarizeRun(run: ReturnType<typeof finishRun>): string[] {
  const counts: Record<string, number> = {};
  run.cases.forEach((c) => (counts[c.status] = (counts[c.status] ?? 0) + 1));
  const lines = [`Run ${run.runId} (${run.env}): ${run.cases.length} cases`, Object.entries(counts).map(([k, v]) => `${k}=${v}`).join('  ')];
  for (const c of run.cases) {
    lines.push(`${c.status.padEnd(20)} ${c.id.padEnd(14)} ${c.title}`);
    for (const k of c.checks.filter((k) => k.result !== 'PASS')) lines.push(`    ${k.id} ${k.result}: expected ${k.expected}; actual ${JSON.stringify(k.actual)}`);
    for (const n of c.needsInput) lines.push(`    needs input: ${n.what}`);
  }
  lines.push(`RESULTS ${relToProject(path.join(runDir(run.runId), 'results.json'))}`);
  return lines;
}

if (process.argv[1]?.endsWith('finish.ts')) {
  try {
    const args = parseArgs();
    const runId = args.str('run') ?? latestRunId();
    if (!runId) throw new ConfigError('No runs found in results/');
    console.log(summarizeRun(finishRun(runId)).join('\n'));
  } catch (e) {
    console.error((e as Error).message);
    process.exit(e instanceof ConfigError ? 2 : 1);
  }
}
