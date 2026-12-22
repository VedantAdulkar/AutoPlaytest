/**
 * Verdict rules shared by agent mode and script mode. The executor only reports what it
 * OBSERVED; PASS/FAIL is computed here so a verdict is never assumed.
 */
import type { CaseStatus, CheckResultValue } from './result-schema.js';

export type Observed = string | number | boolean | null | undefined;

export interface CheckInput {
  check: string;
  target?: string;
  value?: string | number | boolean;
  ms?: number;
  /** matches_reference only: the reference lookup */
  reference?: { found: true; value: unknown } | { found: false; reason: string };
  actual: Observed;
  /** custom checks only: the executor's judgement, accepted only with a concrete `actual` */
  agentResult?: 'PASS' | 'FAIL';
}

export const norm = (s: unknown) => String(s ?? '').replace(/\s+/g, ' ').trim();
const empty = (a: Observed) => a === null || a === undefined || (typeof a === 'string' && a.trim() === '');
const truthyState = (a: Observed, yes: string[]) => a === true || (typeof a === 'string' && yes.includes(a.trim().toLowerCase()));

/** "₹ 1,23,456.50" -> 123456.5 ; returns NaN if not numeric */
export function toNumber(v: unknown): number {
  if (typeof v === 'number') return v;
  const s = String(v ?? '').trim();
  if (!/\d/.test(s)) return NaN;
  const cleaned = s.replace(/[^\d.\-]/g, '');
  return cleaned && /^-?\d*\.?\d+$/.test(cleaned) ? Number(cleaned) : NaN;
}

function urlMatches(url: string, pattern: string): boolean {
  const m = pattern.match(/^\/(.+)\/([a-z]*)$/);
  if (m) {
    try {
      return new RegExp(m[1], m[2]).test(url);
    } catch {
      return false;
    }
  }
  return url.includes(pattern);
}

export function evaluateCheck(c: CheckInput): { result: CheckResultValue; reason?: string } {
  if (c.check === 'matches_reference' && c.reference && !c.reference.found) {
    return { result: 'UNVERIFIED', reason: `reference unavailable: ${c.reference.reason}` };
  }
  if (empty(c.actual)) return { result: 'UNVERIFIED', reason: 'nothing was observed for this check' };
  const a = c.actual;
  const ok = (b: boolean, why?: string) => (b ? { result: 'PASS' as const } : { result: 'FAIL' as const, reason: why });
  switch (c.check) {
    case 'text_equals':
    case 'value_equals':
      return ok(norm(a) === norm(c.value), `expected "${norm(c.value)}", saw "${norm(a)}"`);
    case 'text_contains':
      return ok(norm(a).includes(norm(c.value)), `"${norm(a)}" does not contain "${norm(c.value)}"`);
    case 'count_equals': {
      const n = toNumber(a);
      if (Number.isNaN(n)) return { result: 'UNVERIFIED', reason: `observed count "${a}" is not a number` };
      return ok(n === Number(c.value), `expected ${c.value}, counted ${n}`);
    }
    case 'url_matches':
      return ok(urlMatches(String(a), String(c.target)), `URL ${a} does not match ${c.target}`);
    case 'visible':
      return ok(truthyState(a, ['visible', 'yes', 'shown', 'true']), `element state: ${a}`);
    case 'not_visible':
      return ok(a === false || truthyState(a, ['not visible', 'hidden', 'absent', 'not present', 'no', 'false']), `element state: ${a}`);
    case 'enabled':
      return ok(truthyState(a, ['enabled', 'yes', 'true']), `element state: ${a}`);
    case 'disabled':
      return ok(truthyState(a, ['disabled', 'yes', 'true']), `element state: ${a}`);
    case 'checked':
      return ok(truthyState(a, ['checked', 'yes', 'true']), `element state: ${a}`);
    case 'unchecked':
      return ok(a === false || truthyState(a, ['unchecked', 'not checked', 'no', 'false']), `element state: ${a}`);
    case 'dialog_appears':
    case 'download_succeeds':
      if (a === false) return { result: 'FAIL', reason: c.check === 'dialog_appears' ? 'no dialog appeared' : 'no download happened' };
      return ok(c.value === undefined || norm(a).includes(norm(c.value)), `"${a}" does not include "${c.value}"`);
    case 'loads_within': {
      const n = toNumber(a);
      if (Number.isNaN(n)) return { result: 'UNVERIFIED', reason: `load time "${a}" is not a number of ms` };
      return ok(n <= Number(c.ms), `took ${n}ms, limit ${c.ms}ms`);
    }
    case 'matches_reference': {
      const ref = (c.reference as { value: unknown }).value;
      if (ref !== null && typeof ref === 'object') return { result: 'UNVERIFIED', reason: 'reference points at an object, not a single value' };
      const rn = toNumber(ref);
      const an = toNumber(a);
      if (typeof ref === 'number' || (!Number.isNaN(rn) && !Number.isNaN(an) && /^[\s\d.,\-₹$€£%]+$/.test(String(a)))) {
        return ok(Math.abs(an - rn) < 1e-9, `expected ${ref} (reference), saw ${a}`);
      }
      return ok(norm(a) === norm(ref), `expected "${norm(ref)}" (reference), saw "${norm(a)}"`);
    }
    case 'custom':
      if (!c.agentResult) return { result: 'UNVERIFIED', reason: 'custom check has no PASS/FAIL judgement' };
      return { result: c.agentResult, reason: c.agentResult === 'FAIL' ? `observed: ${a}` : undefined };
    default:
      return { result: 'UNVERIFIED', reason: `unknown check type ${c.check}` };
  }
}

/** PASS only when every check was observed and matched. */
export function caseStatus(results: CheckResultValue[], override?: 'BLOCKED' | 'ERROR' | 'NOT_RUN'): CaseStatus {
  if (override) return override;
  if (!results.length) return 'ERROR';
  if (results.includes('FAIL')) return 'FAIL';
  if (results.includes('UNVERIFIED')) return 'PARTIAL';
  return 'PASS';
}

export function describeExpected(c: { check: string; target?: string; value?: unknown; ms?: number; reference?: string }): string {
  switch (c.check) {
    case 'matches_reference': return `${c.target} = value at ${c.reference}`;
    case 'loads_within': return `${c.target} within ${c.ms}ms`;
    case 'url_matches': return `URL matches ${c.target}`;
    default: return c.value !== undefined ? `${c.target}: ${c.check} "${c.value}"` : `${c.target}: ${c.check}`;
  }
}
