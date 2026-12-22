import fs from 'node:fs';
import path from 'node:path';
import YAML from 'yaml';
import ExcelJS from 'exceljs';
import { parse as parseCsv } from 'csv-parse/sync';
import { z } from 'zod';
import { CHECK_TYPES } from '../core/case-schema.js';
import { PATHS } from '../core/paths.js';

const MappingSchema = z.object({
  sheet: z.string().nullable().default(null),
  headerRow: z.number().int().positive().default(1),
  mode: z.enum(['auto', 'one-row', 'multi-row']).default('auto'),
  columns: z.record(z.string(), z.array(z.string())),
  defaults: z.object({ suite: z.string(), priority: z.enum(['high', 'medium', 'low']), role: z.string() }),
  priorityMap: z.record(z.string(), z.enum(['high', 'medium', 'low'])).default({}),
  truthy: z.array(z.string()).default(['y', 'yes', 'true', '1']),
});
export type Mapping = z.infer<typeof MappingSchema>;

export function loadMapping(file = PATHS.importMapping): Mapping {
  return MappingSchema.parse(YAML.parse(fs.readFileSync(file, 'utf8')));
}

type Row = Record<string, string>;
const TC = (what: string) => `<TO_CONFIRM: ${what}>`;

async function readRows(file: string, m: Mapping): Promise<Row[]> {
  const ext = path.extname(file).toLowerCase();
  let grid: string[][];
  if (ext === '.csv') {
    grid = parseCsv(fs.readFileSync(file), { bom: true, relax_column_count: true, skip_empty_lines: false }) as string[][];
  } else if (ext === '.xlsx') {
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.readFile(file);
    const ws = m.sheet ? wb.getWorksheet(m.sheet) : wb.worksheets[0];
    if (!ws) throw new Error(`Sheet "${m.sheet}" not found. Sheets: ${wb.worksheets.map((w) => w.name).join(', ')}`);
    grid = [];
    ws.eachRow({ includeEmpty: true }, (row, n) => {
      const cells: string[] = [];
      row.eachCell({ includeEmpty: true }, (cell, col) => {
        cells[col - 1] = cell.text ?? '';
      });
      grid[n - 1] = cells;
    });
    grid = Array.from(grid, (r) => r ?? []);
  } else throw new Error(`Unsupported file type ${ext} (use .xlsx or .csv)`);

  const header = (grid[m.headerRow - 1] ?? []).map((h) => String(h ?? '').trim().toLowerCase());
  const colOf: Record<string, number> = {};
  for (const [field, names] of Object.entries(m.columns)) {
    const idx = header.findIndex((h) => names.some((n) => n.toLowerCase() === h));
    if (idx >= 0) colOf[field] = idx;
  }
  if (colOf.steps === undefined) {
    throw new Error(`No steps column found. Headers seen: ${header.filter(Boolean).join(', ')}. Add the header to config/import-mapping.yaml.`);
  }
  return grid.slice(m.headerRow).map((r) => Object.fromEntries(Object.entries(colOf).map(([f, i]) => [f, String(r[i] ?? '').trim()])));
}

/** Split a multi-line cell into items, dropping "1." / "Step 1:" / "-" prefixes. */
export function splitList(s: string): string[] {
  return s
    .split(/\r?\n|(?<=\S)\s+(?=\d+[.)]\s)/)
    .map((x) => x.replace(/^\s*(step\s*\d+\s*[:.)-]|\d+\s*[.):-]|[-*•])\s*/i, '').trim())
    .filter(Boolean);
}

/**
 * Expected lines: structured "check: target | value" is converted exactly;
 * anything else becomes a custom check carrying the tester's words unchanged.
 * Nothing is invented.
 */
export function parseExpected(lines: string[]) {
  return lines.map((line, i) => {
    const id = `E${i + 1}`;
    const m = line.match(/^([a-z_]+)\s*:\s*(.+)$/);
    if (m && (CHECK_TYPES as readonly string[]).includes(m[1])) {
      const [target, val] = m[2].split('|').map((s) => s.trim());
      const check = m[1];
      if (check === 'url_matches') return { id, check, target };
      if (check === 'matches_reference') return { id, check, target, reference: val ?? TC('reference file#path') };
      if (check === 'loads_within') return { id, check, target, ms: Number(val) || undefined };
      if (check === 'count_equals') return { id, check, target, value: val !== undefined && val !== '' ? Number(val) : TC('expected count') };
      return val !== undefined ? { id, check, target, value: val } : { id, check, target };
    }
    return { id, check: 'custom', target: line };
  });
}

export interface ImportedCase { id: string; suite: string; file: string; frontMatter: Record<string, unknown>; notes: string; warnings: string[] }

export async function importFile(file: string, m = loadMapping()): Promise<ImportedCase[]> {
  const rows = (await readRows(file, m)).filter((r) => Object.values(r).some(Boolean));
  // A row continues the previous case only when it has neither an ID nor a title.
  const isContinuation = (r: Row) => !r.id && !r.title;
  const multi = m.mode === 'multi-row' || (m.mode === 'auto' && rows.some((r) => isContinuation(r) && (r.steps || r.expected)));

  // group rows into cases
  const groups: Row[][] = [];
  for (const r of rows) {
    if (!multi || !isContinuation(r) || !groups.length) groups.push([r]);
    else groups[groups.length - 1].push(r);
  }

  const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'imported';
  const counters: Record<string, number> = {};
  const out: ImportedCase[] = [];
  for (const g of groups) {
    const first = g[0];
    const warnings: string[] = [];
    const suite = first.suite || m.defaults.suite;
    let id = first.id?.replace(/\s+/g, '-');
    if (!id) {
      const prefix = slug(suite).toUpperCase().slice(0, 12);
      counters[prefix] = (counters[prefix] ?? 0) + 1;
      id = `${prefix}-${String(counters[prefix]).padStart(3, '0')}`;
      warnings.push(`no ID in sheet; assigned ${id}`);
    }
    const collect = (f: string) => g.flatMap((r) => (r[f] ? splitList(r[f]) : []));
    const steps = collect('steps');
    const expectedLines = collect('expected');
    const pr = (first.priority || '').toLowerCase();
    const priority = (['high', 'medium', 'low'].includes(pr) ? pr : m.priorityMap[pr]) ?? m.defaults.priority;
    if (pr && !['high', 'medium', 'low'].includes(pr) && !m.priorityMap[pr]) warnings.push(`unknown priority "${first.priority}", used ${m.defaults.priority}`);

    const fm: Record<string, unknown> = {
      id,
      title: first.title || TC('case title'),
      suite: slug(suite),
      tags: (first.tags || '').split(/[,;]/).map((t) => t.trim()).filter(Boolean),
      priority,
      role: first.role || m.defaults.role,
      mutates: m.truthy.includes((first.mutates || '').toLowerCase()),
      automation: 'agent',
      specPath: null,
      preconditions: collect('preconditions'),
      ...(first.data ? { data: first.data } : {}),
      steps: steps.length ? steps : [TC('test steps')],
      expected: expectedLines.length ? parseExpected(expectedLines) : [{ id: 'E1', check: 'custom', target: TC('expected result') }],
      cleanup: [],
    };
    const notes = [`Imported from ${path.basename(file)}.`, ...g.map((r) => r.notes).filter(Boolean)].join('\n\n');
    out.push({ id, suite: fm.suite as string, file: path.join(PATHS.cases, fm.suite as string, `${id}.md`), frontMatter: fm, notes, warnings });
  }
  return out;
}

export function renderCase(c: ImportedCase): string {
  return `---\n${YAML.stringify(c.frontMatter, { lineWidth: 0 }).trimEnd()}\n---\n${c.notes}\n`;
}
