/**
 * Record ONE executed case. The executor writes what it observed to
 * results/<runId>/drafts/<ID>.json; this command computes every check result and the
 * case verdict (the executor never decides PASS/FAIL itself, except for `custom` checks),
 * masks secrets and writes results/<runId>/cases/<ID>.json immediately.
 *
 *   uta run:record -- --run <runId> --case <ID>
 * Exit 0 = recorded, 2 = draft invalid (message says what to fix; nothing written).
 */
import fs from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import { ConfigError, parseArgs, resolveEnvironment } from '../core/index.js';
import { resolveReference } from '../core/placeholders.js';
import { FAILURE_CATEGORIES, type CaseResult, type CheckResult } from '../reporting/result-schema.js';
import { caseStatus, evaluateCheck } from '../reporting/verdict.js';
import { readJson, relToProject, runDir, writeCaseResult } from './run-files.js';
import { ROOT } from '../core/paths.js';
import type { Plan } from './plan.js';

const actual = z.union([z.string(), z.number(), z.boolean(), z.null()]);
export const DraftSchema = z.object({
  id: z.string(),
  startedAt: z.string().optional(),
  durationMs: z.number().nonnegative().default(0),
  override: z.enum(['BLOCKED', 'ERROR']).optional(),
  overrideReason: z.string().optional(),
  steps: z.array(z.object({
    n: z.number().int().positive(), action: z.string().optional(),
    outcome: z.enum(['done', 'failed', 'skipped', 'human']), durationMs: z.number().nonnegative().default(0), note: z.string().optional(),
  })).default([]),
  checks: z.array(z.object({
    id: z.string(), actual: actual.optional(), agentResult: z.enum(['PASS', 'FAIL']).optional(),
    note: z.string().optional(), evidence: z.array(z.string()).default([]),
  })).default([]),
  evidence: z.array(z.string()).default([]),
  consoleErrors: z.array(z.string()).default([]),
  failedRequests: z.array(z.string()).default([]),
  failureCategory: z.enum(FAILURE_CATEGORIES).optional(),
  categoryReason: z.string().optional(),
  humanInterventions: z.array(z.string()).default([]),
  notes: z.string().default(''),
}).strict();
export type Draft = z.infer<typeof DraftSchema>;

/** Accept "/work/results/..." (MCP container path) or project-relative paths. */
const toRel = (p: string) => p.replace(/\\/g, '/').replace(/^\/(work|app)\//, '');

export function buildResult(plan: Plan, draft: Draft, projectRoot = ROOT): { result: CaseResult; problems: string[] } {
  const pc = plan.cases.find((c) => c.id === draft.id);
  if (!pc) throw new ConfigError(`Case ${draft.id} is not in this run's plan`);
  const env = resolveEnvironment(plan.env);
  const problems: string[] = [];

  const checks: CheckResult[] = pc.expected.map((e) => {
    const d = draft.checks.find((x) => x.id === e.id);
    const ref = e.check === 'matches_reference' && e.reference ? resolveReference(e.reference, env) : undefined;
    const ev = draft.override
      ? { result: 'UNVERIFIED' as const, reason: `case ${draft.override}: ${draft.overrideReason ?? ''}`.trim() }
      : evaluateCheck({ check: e.check, target: e.target, value: e.value, ms: e.ms, reference: ref, actual: d?.actual, agentResult: d?.agentResult });
    return {
      id: e.id, check: e.check, description: e.target ?? e.check, expected: e.expected,
      actual: d?.actual ?? null, result: ev.result, reason: [ev.reason, d?.note].filter(Boolean).join(' | ') || undefined,
      evidence: (d?.evidence ?? []).map(toRel),
    };
  });
  for (const d of draft.checks) if (!pc.expected.some((e) => e.id === d.id)) problems.push(`check ${d.id} is not in the case`);

  const status = caseStatus(checks.map((c) => c.result), draft.override);
  const evidence = [...new Set([...draft.evidence, ...draft.checks.flatMap((c) => c.evidence)].map(toRel))];
  const existing = evidence.filter((e) => fs.existsSync(path.join(projectRoot, e)));
  if (status !== 'PASS' && !draft.failureCategory) problems.push(`status is ${status}: set failureCategory (${FAILURE_CATEGORIES.join(' | ')}) and categoryReason`);
  if (status === 'FAIL' && !existing.length) problems.push('status is FAIL but no evidence file exists: take a screenshot into the evidence folder and list it');
  if (draft.override && !draft.overrideReason) problems.push(`override ${draft.override} needs overrideReason`);

  const needsInput = checks.filter((c) => c.result === 'UNVERIFIED').map((c) => ({ field: `expected.${c.id}`, what: c.reason ?? 'not verified' }));
  if (status === 'BLOCKED') needsInput.unshift({ field: 'run', what: draft.overrideReason ?? 'blocked' });

  return {
    problems,
    result: {
      id: pc.id, title: pc.title, suite: pc.suite, tags: pc.tags, priority: pc.priority, role: pc.role, file: pc.file, status,
      checks,
      steps: draft.steps.map((s) => ({ ...s, action: s.action ?? pc.steps.find((x) => x.n === s.n)?.text ?? '' })),
      evidence: existing, consoleErrors: draft.consoleErrors, failedRequests: draft.failedRequests,
      durationMs: draft.durationMs, startedAt: draft.startedAt,
      failureCategory: status === 'PASS' ? null : draft.failureCategory ?? null, categoryReason: draft.categoryReason,
      needsInput, humanInterventions: draft.humanInterventions,
      notes: [draft.notes, evidence.length > existing.length ? `missing evidence files: ${evidence.filter((e) => !existing.includes(e)).join(', ')}` : ''].filter(Boolean).join('\n'),
      mode: 'agent',
    },
  };
}

/** Validate a draft object, compute verdicts, write the case result. Throws ConfigError with what to fix. */
export function recordDraft(runId: string, raw: unknown): { result: CaseResult; lines: string[] } {
  const dir = runDir(runId);
  if (!fs.existsSync(path.join(dir, 'plan.json'))) throw new ConfigError(`Run ${runId} not found`);
  const plan = readJson<Plan>(path.join(dir, 'plan.json'));
  const parsed = DraftSchema.safeParse(raw);
  if (!parsed.success) throw new ConfigError('Draft invalid', parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`));
  const { result, problems } = buildResult(plan, parsed.data);
  if (problems.length) throw new ConfigError(`Not recorded. Fix the draft for ${parsed.data.id}`, problems);
  const file = writeCaseResult(runId, result);
  const lines = [`${result.status} ${result.id}  ${result.checks.map((c) => `${c.id}:${c.result}`).join(' ')}`];
  for (const c of result.checks.filter((c) => c.result !== 'PASS')) lines.push(`  ${c.id} ${c.result}: expected ${c.expected}; actual ${JSON.stringify(c.actual)}${c.reason ? ` (${c.reason})` : ''}`);
  lines.push(`RECORDED ${relToProject(file)}`);
  return { result, lines };
}

function main() {
  const args = parseArgs();
  const runId = args.str('run');
  const id = args.str('case');
  if (!runId || !id) throw new ConfigError('Usage: uta run:record -- --run <runId> --case <ID> [--draft <file>]');
  const draftFile = args.str('draft') ?? path.join(runDir(runId), 'drafts', `${id}.json`);
  if (!fs.existsSync(draftFile)) throw new ConfigError(`Draft not found: ${relToProject(draftFile)}`);
  let raw: unknown;
  try {
    raw = JSON.parse(fs.readFileSync(draftFile, 'utf8'));
  } catch (e) {
    throw new ConfigError(`Draft is not valid JSON: ${(e as Error).message}`);
  }
  console.log(recordDraft(runId, raw).lines.join('\n'));
}

if (process.argv[1]?.endsWith('record.ts')) {
  try {
    main();
  } catch (e) {
    console.error((e as Error).message);
    process.exit(e instanceof ConfigError ? 2 : 1);
  }
}
