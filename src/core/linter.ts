import path from 'node:path';
import { CHECK_REQUIREMENTS, type TestCase } from './case-schema.js';
import type { ParseFailure } from './case-parser.js';
import type { ResolvedEnvironment } from './env-schema.js';
import { readJsonFile, resolvePath, resolveReference, resolveText } from './placeholders.js';
import { ROOT } from './paths.js';

export type LintStatus = 'OK' | 'WARN' | 'NEEDS_CLARIFICATION';
export interface LintIssue { level: 'error' | 'warn'; field: string; message: string }
export interface LintResult { id: string; title: string; suite: string; file: string; status: LintStatus; issues: LintIssue[] }

/** Phrases that state no measurable outcome. */
const VAGUE = [
  /\bworks?\s+(properly|fine|correctly|well|as\s+expected|ok(ay)?)\b/i,
  /\bas\s+expected\b/i,
  /\bshould\s+be\s+(correct|proper|fine|ok(ay)?)\b/i,
  /\bis\s+(correct|proper|fine|ok(ay)?)\b/i,
  /^\s*(correct|ok(ay)?|fine|proper(ly)?|works?|success(ful)?|pass(es)?)\s*\.?\s*$/i,
  /\bload(s|ed)?\s+(fine|properly|correctly|ok(ay)?|successfully|quickly|fast)\b/i,
  /\b(displayed|shown|showing)\s+(properly|correctly|fine)\b/i,
  /\bproperly\b/i,
  /\bappropriate(ly)?\b/i,
  /\bno\s+issues?\b/i,
];
export const isVague = (s: string | undefined) => !!s && VAGUE.some((r) => r.test(s));
const TO_CONFIRM = /<TO_CONFIRM[^>]*>/g;

export function lintCases(
  cases: TestCase[],
  failures: ParseFailure[],
  env: ResolvedEnvironment,
  allIds: Map<string, string[]> = new Map(),
): LintResult[] {
  const results: LintResult[] = failures.map((f) => ({
    id: f.id ?? path.basename(f.file, '.md'),
    title: f.title ?? '(unparseable case)',
    suite: f.suite ?? '?',
    file: f.file,
    status: 'NEEDS_CLARIFICATION' as const,
    issues: f.errors.map((m) => ({ level: 'error' as const, field: 'schema', message: m })),
  }));

  for (const c of cases) {
    const issues: LintIssue[] = [];
    const err = (field: string, message: string) => issues.push({ level: 'error', field, message });
    const warn = (field: string, message: string) => issues.push({ level: 'warn', field, message });

    // duplicates (across the whole cases/ folder)
    const dupFiles = (allIds.get(c.id) ?? []).filter((f) => f !== c.file);
    if (dupFiles.length) err('id', `duplicate id "${c.id}" also in ${dupFiles.join(', ')}`);
    if (path.basename(c.file, '.md') !== c.id) warn('id', `file name ${path.basename(c.file)} does not match id ${c.id}`);

    // TO_CONFIRM anywhere
    const whole = JSON.stringify({ ...c, notes: undefined });
    for (const m of whole.match(TO_CONFIRM) ?? []) err('content', `needs input: ${m}`);

    // role
    if (c.role !== 'none') {
      if (env.auth.type === 'none') warn('role', `role "${c.role}" given but env "${env.key}" has no login (auth: none)`);
      else if (!env.auth.users[c.role]) err('role', `unknown role "${c.role}" for env "${env.key}" (roles: ${Object.keys(env.auth.users).join(', ') || 'none'})`);
    }

    // data file
    let data: unknown;
    if (c.data) {
      const p = resolvePath(c.data, env);
      if (p.unresolved.length) err('data', `unresolved placeholder in data path: ${p.unresolved.join(', ')}`);
      const j = readJsonFile(p.text);
      if (!j.ok) err('data', j.error);
      else data = j.value;
    }

    // placeholders in steps / preconditions / cleanup / expected
    const ctx = { env, role: c.role, data };
    const scan = (field: string, s: string | undefined) => {
      if (!s) return;
      const r = resolveText(s, ctx);
      for (const u of r.unresolved) err(field, `unresolved placeholder ${u}`);
    };
    c.steps.forEach((s, i) => scan(`steps[${i + 1}]`, s));
    c.preconditions.forEach((s, i) => scan(`preconditions[${i + 1}]`, s));
    c.cleanup.forEach((s, i) => scan(`cleanup[${i + 1}]`, s));
    if (c.mutates && !c.cleanup.length) warn('cleanup', 'mutates: true but no cleanup steps');

    // expected checks
    const seen = new Set<string>();
    for (const e of c.expected) {
      const f = `expected.${e.id}`;
      if (seen.has(e.id)) err(f, `duplicate expected id ${e.id}`);
      seen.add(e.id);
      const req = CHECK_REQUIREMENTS[e.check];
      if (req.target && !e.target?.trim()) err(f, `${e.check} needs a target (what to look at)`);
      if (req.value && (e.value === undefined || e.value === '')) err(f, `${e.check} needs a value (the exact expected text/number)`);
      if (req.value === 'number' && e.value !== undefined && !Number.isFinite(Number(e.value))) err(f, `${e.check} value must be a number, got "${e.value}"`);
      if (req.ms && !e.ms) err(f, 'loads_within needs ms (e.g. ms: 3000)');
      if (e.check === 'url_matches' && e.target && isVague(e.target)) err(f, `url_matches target is not a URL or pattern: "${e.target}"`);
      for (const [k, v] of [['target', e.target], ['value', e.value], ['description', e.description]] as const) {
        if (typeof v === 'string') scan(`${f}.${k}`, v);
      }
      // vague wording
      const measurable = e.value !== undefined || !!e.reference || !!e.ms;
      if (isVague(typeof e.value === 'string' ? e.value : undefined)) err(f, `vague expected value "${e.value}": state the exact text, number or state to observe`);
      else if (e.check === 'custom' && (isVague(e.target) || isVague(e.description))) err(f, `vague custom check "${e.target}": say exactly what must be observed`);
      else if (!measurable && (isVague(e.target) || isVague(e.description))) err(f, `vague expectation "${e.target ?? e.description}" with no measurable target`);

      if (e.check === 'matches_reference') {
        if (!e.reference) err(f, 'matches_reference needs reference: <file>#<path>');
        else {
          const r = resolveReference(e.reference, env);
          if (!r.found) warn(f, `reference not available (${r.reason}); this check will be UNVERIFIED → case at best PARTIAL`);
        }
      } else if (e.reference) warn(f, `reference is only used by matches_reference (check is ${e.check})`);
    }

    const status: LintStatus = issues.some((i) => i.level === 'error') ? 'NEEDS_CLARIFICATION' : issues.length ? 'WARN' : 'OK';
    results.push({ id: c.id, title: c.title, suite: c.suite, file: c.file, status, issues });
  }
  return results.sort((a, b) => a.file.localeCompare(b.file));
}

/** id → files, across all cases (used for duplicate detection). */
export function indexIds(all: { id?: string; file: string }[]): Map<string, string[]> {
  const m = new Map<string, string[]>();
  for (const c of all) if (c.id) m.set(c.id, [...(m.get(c.id) ?? []), c.file]);
  return m;
}

export const relToRoot = (abs: string) => path.relative(ROOT, abs).split(path.sep).join('/');
