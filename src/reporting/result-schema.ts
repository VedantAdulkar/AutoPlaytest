import { z } from 'zod';

export const CASE_STATUSES = ['PASS', 'FAIL', 'PARTIAL', 'BLOCKED', 'NEEDS_CLARIFICATION', 'ERROR', 'NOT_RUN'] as const;
export const CHECK_RESULTS = ['PASS', 'FAIL', 'UNVERIFIED'] as const;
export const FAILURE_CATEGORIES = ['app_defect', 'test_data', 'environment', 'case_ambiguity', 'automation_issue'] as const;

export type CaseStatus = (typeof CASE_STATUSES)[number];
export type CheckResultValue = (typeof CHECK_RESULTS)[number];

const actual = z.union([z.string(), z.number(), z.boolean(), z.null()]);

export const CheckResultSchema = z.object({
  id: z.string(),
  check: z.string(),
  description: z.string(),
  expected: z.string(),
  actual: actual,
  result: z.enum(CHECK_RESULTS),
  reason: z.string().optional(),
  evidence: z.array(z.string()).default([]),
});

export const StepResultSchema = z.object({
  n: z.number().int().positive(),
  action: z.string(),
  outcome: z.enum(['done', 'failed', 'skipped', 'human']),
  durationMs: z.number().nonnegative().default(0),
  note: z.string().optional(),
});

export const NeedsInputSchema = z.object({ what: z.string(), field: z.string().optional() });

export const CaseResultSchema = z.object({
  id: z.string(),
  title: z.string(),
  suite: z.string(),
  tags: z.array(z.string()),
  priority: z.string(),
  role: z.string().default('none'),
  file: z.string().optional(),
  status: z.enum(CASE_STATUSES),
  checks: z.array(CheckResultSchema),
  steps: z.array(StepResultSchema),
  evidence: z.array(z.string()),
  consoleErrors: z.array(z.string()),
  failedRequests: z.array(z.string()),
  durationMs: z.number().nonnegative(),
  startedAt: z.string().optional(),
  failureCategory: z.enum(FAILURE_CATEGORIES).nullable(),
  categoryReason: z.string().optional(),
  needsInput: z.array(NeedsInputSchema).default([]),
  humanInterventions: z.array(z.string()).default([]),
  notes: z.string().default(''),
  mode: z.enum(['agent', 'script']),
});

export const RunSchema = z.object({
  runId: z.string(),
  env: z.string(),
  baseUrl: z.string(),
  mode: z.enum(['agent', 'script']),
  startedAt: z.string(),
  finishedAt: z.string().nullable(),
  triggeredBy: z.string(),
  target: z.string().optional(),
  cases: z.array(CaseResultSchema),
});

export type CheckResult = z.infer<typeof CheckResultSchema>;
export type StepResult = z.infer<typeof StepResultSchema>;
export type CaseResult = z.infer<typeof CaseResultSchema>;
export type RunResult = z.infer<typeof RunSchema>;
