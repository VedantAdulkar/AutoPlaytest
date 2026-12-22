import fs from 'node:fs';
import path from 'node:path';
import matter from 'gray-matter';
import { CaseSchema, type TestCase } from './case-schema.js';
import { PATHS, ROOT } from './paths.js';

export interface ParseFailure { file: string; id?: string; title?: string; suite?: string; errors: string[] }
export interface LoadResult { cases: TestCase[]; failures: ParseFailure[] }

export function parseCaseFile(file: string): TestCase | ParseFailure {
  const rel = path.relative(ROOT, file).split(path.sep).join('/');
  let fm: matter.GrayMatterFile<string>;
  try {
    fm = matter(fs.readFileSync(file, 'utf8'));
  } catch (e) {
    return { file: rel, errors: [`front matter is not valid YAML: ${(e as Error).message.split('\n')[0]}`] };
  }
  const raw = fm.data as Record<string, unknown>;
  const r = CaseSchema.safeParse(raw);
  if (!r.success) {
    return {
      file: rel,
      id: typeof raw.id === 'string' ? raw.id : path.basename(file, '.md'),
      title: typeof raw.title === 'string' ? raw.title : undefined,
      suite: typeof raw.suite === 'string' ? raw.suite : undefined,
      errors: r.error.issues.map((i) => `${i.path.join('.') || '(front matter)'}: ${i.message}`),
    };
  }
  return { ...r.data, notes: fm.content.trim(), file: rel };
}

export const isFailure = (x: TestCase | ParseFailure): x is ParseFailure => 'errors' in x;

function walk(dir: string): string[] {
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((d) => {
    const full = path.join(dir, d.name);
    if (d.isDirectory()) return walk(full);
    return d.name.endsWith('.md') && !d.name.startsWith('_') && d.name.toLowerCase() !== 'readme.md' ? [full] : [];
  });
}

/**
 * target: a case file | a folder | tag:<tag>[,<tag>] | ids:A,B,C | suite:<name> | (empty = all cases)
 */
export function loadCases(target?: string, casesDir = PATHS.cases): LoadResult {
  let files: string[];
  let filter: ((c: { id?: string; tags?: string[]; suite?: string }) => boolean) | null = null;
  const t = (target ?? '').trim();
  if (!t || t === 'all') files = walk(casesDir);
  else if (/^(tag|ids|suite):/.test(t)) {
    files = walk(casesDir);
    const [kind, list] = [t.slice(0, t.indexOf(':')), t.slice(t.indexOf(':') + 1).split(',').map((s) => s.trim()).filter(Boolean)];
    filter =
      kind === 'tag' ? (c) => (c.tags ?? []).some((x) => list.includes(x))
      : kind === 'ids' ? (c) => !!c.id && list.includes(c.id)
      : (c) => !!c.suite && list.includes(c.suite);
  } else {
    const abs = path.resolve(ROOT, t);
    if (!fs.existsSync(abs)) throw new Error(`Target not found: ${t}`);
    files = fs.statSync(abs).isDirectory() ? walk(abs) : [abs];
  }
  const cases: TestCase[] = [];
  const failures: ParseFailure[] = [];
  for (const f of files.sort()) {
    const r = parseCaseFile(f);
    if (filter) {
      // For tag/ids filters, a case that failed parsing still matches by id (so it is reported, not silently dropped).
      const probe = isFailure(r) ? { id: r.id, suite: r.suite, tags: [] as string[] } : r;
      if (!filter(probe)) continue;
    }
    if (isFailure(r)) failures.push(r);
    else cases.push(r);
  }
  return { cases, failures };
}
