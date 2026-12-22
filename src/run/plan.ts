/**
 * Prepare an agent-mode run: lint + select cases, create results/<runId>/, write
 * run.json and plan.json, and record NEEDS_CLARIFICATION / NOT_RUN cases right away.
 *
 *   uta run:plan -- --env demo cases/demo-todo
 *   uta run:plan -- --env uat tag:smoke --confirm-production
 *   uta run:plan -- --resume 20261221-140102-demo        (cases still without a result)
 */
import fs from 'node:fs';
import path from 'node:path';
import { ConfigError, assertRunAllowed, mutationBlockReason, parseArgs, resolveEnvironment } from '../core/index.js';
import { loadCases } from '../core/case-parser.js';
import { indexIds, lintCases } from '../core/linter.js';
import { readJsonFile, resolvePath, resolveReference, resolveText } from '../core/placeholders.js';
import { describeExpected } from '../reporting/verdict.js';
import { sessionStatus } from '../auth/session.js';
import { storageStatePath } from '../core/paths.js';
import { mcpPath, newRunId, readJson, relToProject, runDir, writeCaseResult, writeJsonAtomic, type RunMeta } from './run-files.js';
import type { TestCase } from '../core/case-schema.js';
import type { ResolvedEnvironment } from '../core/env-schema.js';

export interface PlannedCheck { id: string; check: string; target?: string; value?: string | number | boolean; ms?: number; reference?: string; referenceAvailable?: boolean; expected: string }
export interface PlannedCase {
  id: string; title: string; suite: string; tags: string[]; priority: string; role: string; mutates: boolean; file: string;
  preconditions: string[]; steps: { n: number; text: string; human: boolean }[]; cleanup: string[]; expected: PlannedCheck[];
  session: { needed: boolean; state: string; storageState?: string; mcpStorageState?: string };
  credentials?: { usernameSecret: string; passwordSecret: string };
  evidenceDir: string; mcpEvidenceDir: string; notes: string;
}
export interface Plan { runId: string; env: string; baseUrl: string; authType: string; timeouts: ResolvedEnvironment['timeouts']; cases: PlannedCase[] }

function planCase(c: TestCase, env: ResolvedEnvironment, runId: string): PlannedCase {
  let data: unknown;
  if (c.data) {
    const j = readJsonFile(resolvePath(c.data, env).text);
    if (j.ok) data = j.value;
  }
  const ctx = { env, role: c.role, data };
  const r = (s: string) => resolveText(s, ctx).text;
  const needsSession = env.auth.type !== 'none' && c.role !== 'none';
  const st = needsSession ? sessionStatus(env, c.role) : undefined;
  const user = needsSession ? env.auth.users[c.role] : undefined;
  const evidence = path.join(runDir(runId), 'evidence', c.id);
  return {
    id: c.id, title: c.title, suite: c.suite, tags: c.tags, priority: c.priority, role: c.role, mutates: c.mutates, file: c.file,
    preconditions: c.preconditions.map(r),
    steps: c.steps.map((s, i) => ({ n: i + 1, text: r(s).replace(/^HUMAN:\s*/i, ''), human: /^HUMAN:/i.test(s) })),
    cleanup: c.cleanup.map(r),
    expected: c.expected.map((e) => {
      const value = typeof e.value === 'string' ? r(e.value) : e.value;
      const target = e.target ? r(e.target) : undefined;
      const ref = e.reference ? resolvePath(e.reference, env).text : undefined;
      return {
        id: e.id, check: e.check, target, value, ms: e.ms, reference: ref,
        ...(e.check === 'matches_reference' ? { referenceAvailable: !!e.reference && resolveReference(e.reference, env).found } : {}),
        expected: describeExpected({ check: e.check, target, value, ms: e.ms, reference: ref }),
      };
    }),
    session: {
      needed: needsSession,
      state: st?.state ?? 'not-needed',
      ...(needsSession ? { storageState: relToProject(storageStatePath(env.key, c.role)), mcpStorageState: mcpPath(relToProject(storageStatePath(env.key, c.role))) } : {}),
    },
    ...(user ? { credentials: { usernameSecret: user.usernameVar, passwordSecret: user.passwordVar } } : {}),
    evidenceDir: relToProject(evidence), mcpEvidenceDir: mcpPath(relToProject(evidence)), notes: c.notes,
  };
}

function baseResult(c: { id: string; title: string; suite: string; tags?: string[]; priority?: string; role?: string; file: string }) {
  return {
    id: c.id, title: c.title, suite: c.suite, tags: c.tags ?? [], priority: c.priority ?? 'medium', role: c.role ?? 'none', file: c.file,
    checks: [], steps: [], evidence: [], consoleErrors: [], failedRequests: [], durationMs: 0, humanInterventions: [], needsInput: [] as { what: string; field?: string }[], mode: 'agent' as const,
  };
}

export function resumeInfo(runId: string) {
  const planFile = path.join(runDir(runId), 'plan.json');
  if (!fs.existsSync(planFile)) throw new ConfigError(`Run ${runId} not found (no ${relToProject(planFile)})`);
  const plan = readJson<Plan>(planFile);
  const done = new Set(fs.readdirSync(path.join(runDir(runId), 'cases')).map((f) => f.replace(/\.json$/, '')));
  const left = plan.cases.filter((c) => !done.has(c.id)).map((c) => c.id);
  const lines = [
    `Run ${runId}: ${plan.cases.length - left.length} of ${plan.cases.length} runnable cases recorded.`,
    left.length ? `Remaining: ${left.join(', ')}` : `Nothing left to run. Next: finish run ${runId}`,
    `PLAN ${relToProject(planFile)}`,
  ];
  return { runId, remaining: left, lines };
}

export interface PlanOptions { env?: string; target?: string; confirmProduction?: boolean; by?: string; runId?: string }

export function planRun(o: PlanOptions) {
  const env = resolveEnvironment(o.env);
  assertRunAllowed(env, { confirmProduction: o.confirmProduction });
  const target = o.target;
  const { cases, failures } = loadCases(target);
  if (!cases.length && !failures.length) throw new ConfigError(`No cases match "${target ?? 'all'}"`);
  const all = loadCases();
  const lint = lintCases(cases, failures, env, indexIds([...all.cases, ...all.failures]));

  const runId = o.runId ?? newRunId(env.key);
  fs.mkdirSync(path.join(runDir(runId), 'cases'), { recursive: true });
  fs.mkdirSync(path.join(runDir(runId), 'drafts'), { recursive: true });
  const meta: RunMeta = {
    runId, env: env.key, baseUrl: env.baseUrl, mode: 'agent', startedAt: new Date().toISOString(), finishedAt: null,
    triggeredBy: o.by ?? process.env.UTA_USER ?? process.env.USERNAME ?? process.env.USER ?? 'unknown', target: target ?? 'all',
  };
  writeJsonAtomic(path.join(runDir(runId), 'run.json'), meta);

  const runnable: PlannedCase[] = [];
  const lines: string[] = [];
  for (const l of lint) {
    const c = cases.find((x) => x.file === l.file);
    if (l.status === 'NEEDS_CLARIFICATION' || !c) {
      writeCaseResult(runId, {
        ...baseResult({ ...l, ...(c ?? {}) }), status: 'NEEDS_CLARIFICATION', failureCategory: 'case_ambiguity',
        categoryReason: 'case failed lint and was not executed',
        needsInput: l.issues.filter((i) => i.level === 'error').map((i) => ({ field: i.field, what: i.message })),
        notes: 'Not executed: fix the case and re-run.',
      });
      lines.push(`NEEDS_CLARIFICATION ${l.id}`);
      continue;
    }
    const block = mutationBlockReason(env, c.mutates);
    if (block) {
      writeCaseResult(runId, { ...baseResult(c), status: 'NOT_RUN', failureCategory: null, notes: `Skipped: ${block}` });
      lines.push(`NOT_RUN             ${c.id} (${block})`);
      continue;
    }
    const p = planCase(c, env, runId);
    runnable.push(p);
    const sess = p.session.needed ? ` session:${p.session.state}` : '';
    const warns = l.issues.filter((i) => i.level === 'warn').map((i) => i.message);
    lines.push(`RUN                 ${c.id}${sess}${warns.length ? `  (warn: ${warns.join('; ')})` : ''}`);
  }
  const plan: Plan = { runId, env: env.key, baseUrl: env.baseUrl, authType: env.auth.type, timeouts: env.timeouts, cases: runnable };
  writeJsonAtomic(path.join(runDir(runId), 'plan.json'), plan);

  const missingSessions = [...new Set(runnable.filter((p) => p.session.needed && p.session.state !== 'fresh').map((p) => p.role))];
  if (missingSessions.length) {
    lines.push('', `SESSIONS NOT READY for role(s): ${missingSessions.join(', ')} (auth: ${env.auth.type}).`);
    lines.push(env.auth.type === 'form'
      ? `Run in a terminal: uta auth:setup -- --env ${env.key} --all --if-needed  (or the executor logs in live with the credential names)`
      : 'The executor will log in live; a person completes OTP/SSO in the visible browser.');
  }
  lines.push('', `RUN_ID ${runId}`, `PLAN ${relToProject(path.join(runDir(runId), 'plan.json'))}`);
  lines.push(`${runnable.length} to execute, ${lint.length - runnable.length} recorded without execution.`);
  return { runId, plan, lines };
}

if (process.argv[1]?.endsWith('plan.ts')) {
  const args = parseArgs();
  try {
    const out = args.str('resume')
      ? resumeInfo(args.str('resume')!)
      : planRun({ env: args.str('env'), target: args.str('target') ?? args.positional[0], confirmProduction: args.has('confirm-production'), by: args.str('by'), runId: args.str('run-id') });
    console.log(out.lines.join('\n'));
  } catch (e) {
    console.error((e as Error).message);
    process.exit(e instanceof ConfigError ? 2 : 1);
  }
}
