/**
 * Phase 2 self-test: case parser, placeholders, linter, importer.
 *   npm run selftest:phase2
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import ExcelJS from 'exceljs';
import { ROOT } from '../core/paths.js';
import { resolveEnvironment } from '../core/env-loader.js';
import { resolveText, resolveReference } from '../core/placeholders.js';
import { loadCases } from '../core/case-parser.js';
import { indexIds, lintCases } from '../core/linter.js';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'uta-p2-'));
let passed = 0, failed = 0;
const check = (name: string, ok: boolean, detail: unknown = '') => {
  ok ? passed++ : failed++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${!ok ? `\n      ${typeof detail === 'string' ? detail : JSON.stringify(detail, null, 1)}`.replace(/\n/g, '\n      ') : ''}`);
};
const run = (script: string, args: string[], env: Record<string, string> = {}) =>
  new Promise<{ code: number | null; out: string }>((resolve) => {
    const c = spawn(process.execPath, ['--import', 'tsx', path.join(ROOT, script), ...args], { cwd: ROOT, env: { ...process.env, ...env } });
    let out = '';
    c.stdout.on('data', (d) => (out += d));
    c.stderr.on('data', (d) => (out += d));
    c.on('close', (code) => resolve({ code, out }));
  });
const write = (rel: string, text: string) => {
  const f = path.join(tmp, rel);
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(f, text);
  return f;
};
const caseMd = (fm: string, body = '') => `---\n${fm.trim()}\n---\n${body}\n`;
const base = (id: string, extra = '', expected = '  - { id: E1, check: url_matches, target: "/x" }') => caseMd(`
id: ${id}
title: t ${id}
suite: s
${extra}
steps:
  - "Open {{env.baseUrl}}"
expected:
${expected}`);

async function main() {
  const demo = resolveEnvironment('demo');
  const uat = resolveEnvironment('uat');

  // 1. demo self-test cases
  const d = loadCases('cases/demo-todo');
  const lr = lintCases(d.cases, d.failures, demo, indexIds([...d.cases, ...d.failures]));
  const st = Object.fromEntries(lr.map((r) => [r.id, r.status]));
  check('demo cases parse (4)', d.cases.length === 4 && !d.failures.length, d.failures);
  check('TODO-001 (should pass) lints OK', st['TODO-001'] === 'OK', lr);
  check('TODO-002 (wrong value) lints OK: wrongness only shows at run time', st['TODO-002'] === 'OK', lr);
  check('TODO-003 (vague) is NEEDS_CLARIFICATION', st['TODO-003'] === 'NEEDS_CLARIFICATION', lr);
  check('TODO-004 (missing reference) lints WARN, not blocked', st['TODO-004'] === 'WARN', lr);
  check('tag filter finds smoke case only', loadCases('tag:smoke').cases.map((c) => c.id).join() === 'TODO-001');
  check('ids filter', loadCases('ids:TODO-002,TODO-004').cases.map((c) => c.id).join() === 'TODO-002,TODO-004');

  // 2. placeholders
  const now = new Date('2026-03-30T10:00:00Z');
  const ctx = { env: demo, role: 'primary', data: { a: { b: 7 } }, now };
  const r1 = resolveText('{{env.baseUrl}}|{{env}}|{{role}}|{{data.a.b}}|{{today}}|{{today+3}}|{{today-30}}', ctx);
  check('placeholders resolve', r1.text === 'https://demo.playwright.dev/todomvc|demo|primary|7|2026-03-30|2026-04-02|2026-02-28' && !r1.unresolved.length, r1);
  const r2 = resolveText('{{random}}-{{random}} {{data.nope}} {{foo}}', ctx);
  const [x, y] = r2.text.split(' ')[0].split('-');
  check('{{random}} stable within a case; unknown placeholders reported', x === y && x.length === 6 && r2.unresolved.join() === '{{data.nope}},{{foo}}', r2);
  check('reference found', (resolveReference('data/{{env}}/todos.json#counter.oneItem', demo) as { value?: unknown }).value === '1 item left');
  check('reference missing path → not found', !resolveReference('data/{{env}}/todos.json#counter.zzz', demo).found);
  check('reference missing file → not found', !resolveReference('data/{{env}}/nope.json#a', demo).found);

  // 3. linter rules
  const L = path.join(tmp, 'lint');
  fs.mkdirSync(L);
  const files = {
    dup1: write('lint/a/DUP-1.md', base('DUP-1')),
    dup2: write('lint/b/DUP-1.md', base('DUP-1')),
    role: write('lint/ROLE-1.md', base('ROLE-1', 'role: admin')),
    tc: write('lint/TC-1.md', base('TC-1', '', '  - { id: E1, check: text_equals, target: "header", value: "<TO_CONFIRM: welcome text>" }')),
    data: write('lint/DATA-1.md', base('DATA-1', 'data: data/{{env}}/missing.json')),
    ph: write('lint/PH-1.md', base('PH-1', '', '  - { id: E1, check: text_equals, target: "x", value: "{{data.foo}}" }')),
    noval: write('lint/NOVAL-1.md', base('NOVAL-1', '', '  - { id: E1, check: text_equals, target: "header" }')),
    count: write('lint/CNT-1.md', base('CNT-1', '', '  - { id: E1, check: count_equals, target: "rows", value: "many" }')),
    vague: write('lint/VAGUE-1.md', base('VAGUE-1', '', '  - { id: E1, check: visible, target: "dashboard loads fine" }')),
    vague2: write('lint/VAGUE-2.md', base('VAGUE-2', '', '  - { id: E1, check: text_equals, target: "balance", value: "correct" }')),
    good: write('lint/GOOD-1.md', base('GOOD-1', 'role: primary', '  - { id: E1, check: text_contains, target: "header", value: "Welcome" }\n  - { id: E2, check: custom, target: "an error banner reads \\"Invalid password\\"" }')),
    schema: write('lint/BAD-1.md', caseMd('id: BAD-1\ntitle: no steps\nsuite: s\nexpected: []')),
    yaml: write('lint/BAD-2.md', '---\nid: [oops\n---\n'),
    name: write('lint/WRONGNAME.md', base('NAME-1')),
    mut: write('lint/MUT-1.md', base('MUT-1', 'mutates: true')),
  };
  const lc = loadCases(L, L);
  const res = lintCases(lc.cases, lc.failures, uat, indexIds([...lc.cases, ...lc.failures]));
  const by = (f: string) => res.find((r) => r.file.endsWith(path.relative(L, f).split(path.sep).join('/')))!;
  const has = (f: string, re: RegExp, status = 'NEEDS_CLARIFICATION') => {
    const r = by(f);
    return !!r && r.status === status && r.issues.some((i) => re.test(i.message));
  };
  check('duplicate ids', has(files.dup1, /duplicate id "DUP-1"/) && has(files.dup2, /duplicate id/), res.filter((r) => r.id === 'DUP-1'));
  check('unknown role', has(files.role, /unknown role "admin"/), by(files.role));
  check('<TO_CONFIRM> blocks', has(files.tc, /needs input: <TO_CONFIRM: welcome text>/), by(files.tc));
  check('missing data file', has(files.data, /file not found: data\/uat\/missing\.json/), by(files.data));
  check('unresolved placeholder', has(files.ph, /unresolved placeholder \{\{data\.foo\}\}/), by(files.ph));
  check('text_equals without value', has(files.noval, /needs a value/), by(files.noval));
  check('count_equals non-number', has(files.count, /must be a number/), by(files.count));
  check('vague "loads fine" with no measurable target', has(files.vague, /vague expectation/), by(files.vague));
  check('vague value "correct"', has(files.vague2, /vague expected value/), by(files.vague2));
  check('specific case (incl. specific custom) is OK', by(files.good)?.status === 'OK', by(files.good));
  check('schema error → NEEDS_CLARIFICATION', has(files.schema, /steps/), by(files.schema));
  check('bad YAML → NEEDS_CLARIFICATION', has(files.yaml, /not valid YAML/), by(files.yaml));
  check('file name mismatch warns', has(files.name, /does not match id/, 'WARN'), by(files.name));
  check('mutating case without cleanup warns', has(files.mut, /no cleanup/, 'WARN'), by(files.mut));

  // 4. importer: CSV one-row-per-case
  const casesDir = path.join(tmp, 'cases');
  const env = { UI_CASES_DIR: casesDir };
  const csv = write('in/cases.csv', [
    'TC ID,Test Scenario,Module,Priority,Tags,Test Steps,Expected Result,Remarks',
    'LOGIN-001,Valid login,Authentication,P1,"smoke, critical","1. Open login page\n2. Enter valid user\n3. Click Login","url_matches: /dashboard\ntext_contains: page header | Welcome","from sheet"',
    'LOGIN-002,Invalid password,Authentication,Minor,,"Open login page 2. Enter wrong password 3. Click Login","Error banner reads ""Invalid credentials""",',
    ',Forgot password link,Authentication,,,"Click Forgot password",,',
  ].join('\n'));
  let r = await run('src/import/cli.ts', [csv, '--env', 'demo'], env);
  const l1 = fs.readFileSync(path.join(casesDir, 'authentication', 'LOGIN-001.md'), 'utf8');
  const l2 = fs.readFileSync(path.join(casesDir, 'authentication', 'LOGIN-002.md'), 'utf8');
  const gen = path.join(casesDir, 'authentication', 'AUTHENTICATI-001.md');
  check('CSV import writes 3 cases', r.code === 0 && /3 cases read, 3 written/.test(r.out), r.out);
  check('structured expected parsed exactly', /check: url_matches\n\s+target: \/dashboard/.test(l1) && /check: text_contains\n\s+target: page header\n\s+value: Welcome/.test(l1), l1);
  check('numbered steps split, priority mapped, tags split', /- Open login page\n\s*- Enter valid user\n\s*- Click Login/.test(l1) && /priority: high/.test(l1) && /- smoke\n\s*- critical/.test(l1), l1);
  check('inline-numbered steps split; plain expected → custom with tester words', /- Enter wrong password/.test(l2) && /check: custom\n\s+target: Error banner reads "Invalid credentials"/.test(l2) && /priority: low/.test(l2), l2);
  const g = fs.existsSync(gen) ? fs.readFileSync(gen, 'utf8') : '';
  check('missing ID generated; missing expected → <TO_CONFIRM>', /<TO_CONFIRM: expected result>/.test(g) && /no ID in sheet/.test(r.out), r.out + g);
  check('import reports lint summary', /1 NEEDS_CLARIFICATION/.test(r.out), r.out);
  fs.appendFileSync(path.join(casesDir, 'authentication', 'LOGIN-001.md'), '\nhand edit\n');
  r = await run('src/import/cli.ts', [csv], env);
  check('re-import never overwrites without --overwrite', /SKIP \(exists\)/.test(r.out) && fs.readFileSync(path.join(casesDir, 'authentication', 'LOGIN-001.md'), 'utf8').includes('hand edit'), r.out);

  // 5. importer: XLSX multi-row
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet('Cases');
  ws.addRow(['ID', 'Title', 'Module', 'Step', 'Expected']);
  ws.addRow(['SRCH-001', 'Search by name', 'Search', 'Open search page', '']);
  ws.addRow(['', '', '', 'Type "Acme" in the search box', '']);
  ws.addRow(['', '', '', 'Press Enter', 'count_equals: result rows | 3']);
  ws.addRow(['SRCH-002', 'Empty search', 'Search', 'Press Enter on empty box', 'visible: message "Enter a search term"']);
  const xlsx = path.join(tmp, 'in', 'cases.xlsx');
  await wb.xlsx.writeFile(xlsx);
  r = await run('src/import/cli.ts', [xlsx, '--dry-run'], env);
  check('XLSX dry-run writes nothing', /2 cases read, 0 written/.test(r.out) && !fs.existsSync(path.join(casesDir, 'search')), r.out);
  r = await run('src/import/cli.ts', [xlsx], env);
  const s1 = fs.readFileSync(path.join(casesDir, 'search', 'SRCH-001.md'), 'utf8');
  check('XLSX multi-row groups steps into one case', /- Open search page\n\s*- Type "Acme" in the search box\n\s*- Press Enter/.test(s1) && /check: count_equals\n\s+target: result rows\n\s+value: 3/.test(s1), s1);

  r = await run('src/import/cli.ts', [write('in/bad.csv', 'Foo,Bar\n1,2\n')], env);
  check('missing steps column → clear error', r.code !== 0 && /No steps column found/.test(r.out), r.out);

  // 6. cases:lint CLI exit codes
  r = await run('src/cli/cases-lint.ts', ['cases/demo-todo']);
  check('cases:lint exits 1 when a case needs clarification', r.code === 1 && /2 OK, 1 WARN, 1 NEEDS_CLARIFICATION/.test(r.out), r.out);
  r = await run('src/cli/cases-lint.ts', ['ids:TODO-001']);
  check('cases:lint exits 0 when all runnable', r.code === 0, r.out);

  fs.rmSync(tmp, { recursive: true, force: true });
  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
}
main().catch((e) => {
  console.error(e);
  process.exit(1);
});
