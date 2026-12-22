/**
 * Phase 3 self-test: verdict rules, run planning, per-case recording, masking, interrupted runs,
 * and (when the MCP browser is up) the container path + secrets wiring end to end.
 *   uta selftest:phase3
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { ROOT } from '../core/paths.js';
import { caseStatus, evaluateCheck } from '../reporting/verdict.js';
import { McpClient } from '../core/mcp-client.js';
import { startServer } from '../mcp/server.js';

let passed = 0, failed = 0, skipped = 0;
const check = (name: string, ok: boolean, detail: unknown = '') => {
  ok ? passed++ : failed++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${!ok ? `\n      ${typeof detail === 'string' ? detail : JSON.stringify(detail)}`.replace(/\n/g, '\n      ') : ''}`);
};
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'uta-p3-'));
const results = path.join(tmp, 'results');
const baseEnv = { UI_RESULTS_DIR: results };
const run = (script: string, args: string[], env: Record<string, string> = {}) =>
  new Promise<{ code: number | null; out: string }>((resolve) => {
    const c = spawn(process.execPath, ['--import', 'tsx', path.join(ROOT, script), ...args], { cwd: ROOT, env: { ...process.env, ...baseEnv, ...env } });
    let out = '';
    c.stdout.on('data', (d) => (out += d));
    c.stderr.on('data', (d) => (out += d));
    c.on('close', (code) => resolve({ code, out }));
  });
const J = (f: string) => JSON.parse(fs.readFileSync(f, 'utf8'));
const runIdOf = (out: string) => out.match(/RUN_ID (\S+)/)?.[1] ?? '';
const draft = (runId: string, id: string, d: object) => {
  const f = path.join(results, runId, 'drafts', `${id}.json`);
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(f, JSON.stringify({ id, ...d }));
};

async function main() {
  // A. verdict rules
  const E = (c: Parameters<typeof evaluateCheck>[0]) => evaluateCheck(c).result;
  check('text_equals PASS/FAIL, whitespace-normalised', E({ check: 'text_equals', value: '1 item left', actual: ' 1  item left ' }) === 'PASS' && E({ check: 'text_equals', value: '2 items left', actual: '1 item left' }) === 'FAIL');
  check('nothing observed → UNVERIFIED (never PASS)', E({ check: 'text_equals', value: 'x', actual: null }) === 'UNVERIFIED' && E({ check: 'visible', actual: '' }) === 'UNVERIFIED');
  check('count_equals numeric', E({ check: 'count_equals', value: 3, actual: '3' }) === 'PASS' && E({ check: 'count_equals', value: 3, actual: 2 }) === 'FAIL');
  check('url_matches substring and /regex/', E({ check: 'url_matches', target: '/dashboard', actual: 'https://a/dashboard?x' }) === 'PASS' && E({ check: 'url_matches', target: '/\\/acc\\/\\d+$/', actual: 'https://a/acc/12' }) === 'PASS' && E({ check: 'url_matches', target: '/dashboard', actual: 'https://a/login' }) === 'FAIL');
  check('state checks', E({ check: 'checked', actual: 'checked' }) === 'PASS' && E({ check: 'not_visible', actual: 'visible' }) === 'FAIL' && E({ check: 'disabled', actual: 'enabled' }) === 'FAIL');
  check('loads_within', E({ check: 'loads_within', ms: 3000, actual: 1200 }) === 'PASS' && E({ check: 'loads_within', ms: 3000, actual: 4100 }) === 'FAIL');
  check('matches_reference: missing reference → UNVERIFIED even if a value was seen', E({ check: 'matches_reference', reference: { found: false, reason: 'x' }, actual: '1 item left' }) === 'UNVERIFIED');
  check('matches_reference: formatted number vs reference number', E({ check: 'matches_reference', reference: { found: true, value: 123456.5 }, actual: '₹ 1,23,456.50' }) === 'PASS' && E({ check: 'matches_reference', reference: { found: true, value: 100 }, actual: '₹ 99.00' }) === 'FAIL');
  check('custom needs a judgement and an observation', E({ check: 'custom', actual: 'banner says X' }) === 'UNVERIFIED' && E({ check: 'custom', actual: 'banner says X', agentResult: 'PASS' }) === 'PASS' && E({ check: 'custom', actual: null, agentResult: 'PASS' }) === 'UNVERIFIED');
  check('case status rules', caseStatus(['PASS', 'PASS']) === 'PASS' && caseStatus(['PASS', 'UNVERIFIED']) === 'PARTIAL' && caseStatus(['FAIL', 'UNVERIFIED']) === 'FAIL' && caseStatus(['PASS'], 'BLOCKED') === 'BLOCKED' && caseStatus([]) === 'ERROR');

  // B. plan the demo suite
  let r = await run('src/run/plan.ts', ['--env', 'demo', 'cases/demo-todo', '--by', 'selftest']);
  const runId = runIdOf(r.out);
  const dir = path.join(results, runId);
  check('run:plan creates run folder, run.json and plan.json', r.code === 0 && fs.existsSync(path.join(dir, 'run.json')) && fs.existsSync(path.join(dir, 'plan.json')), r.out);
  const plan = J(path.join(dir, 'plan.json'));
  check('3 runnable cases planned (vague one excluded)', plan.cases.map((c: { id: string }) => c.id).join() === 'TODO-001,TODO-002,TODO-004', plan.cases.map((c: { id: string }) => c.id));
  const nc = J(path.join(dir, 'cases', 'TODO-003.json'));
  check('NEEDS_CLARIFICATION recorded immediately with what is needed', nc.status === 'NEEDS_CLARIFICATION' && /vague/.test(nc.needsInput[0]?.what), nc);
  const t2 = plan.cases.find((c: { id: string }) => c.id === 'TODO-002');
  check('placeholders resolved in plan (data + env)', t2.expected[0].value === '2 items left' && t2.steps[0].text === 'Open https://demo.playwright.dev/todomvc', t2);
  check('plan gives container evidence path', t2.mcpEvidenceDir === `/work/results/${runId}/evidence/TODO-002` || t2.mcpEvidenceDir.endsWith(`/evidence/TODO-002`), t2.mcpEvidenceDir);
  check('missing reference flagged in plan', plan.cases.find((c: { id: string }) => c.id === 'TODO-004').expected[1].referenceAvailable === false);
  check('run.json records env, baseUrl, triggeredBy', J(path.join(dir, 'run.json')).triggeredBy === 'selftest' && J(path.join(dir, 'run.json')).baseUrl.includes('todomvc'));

  // C. record observations
  draft(runId, 'TODO-001', { durationMs: 2100, steps: [{ n: 1, outcome: 'done' }, { n: 2, outcome: 'done' }], checks: [{ id: 'E1', actual: 1 }, { id: 'E2', actual: 'Buy milk' }, { id: 'E3', actual: '1 item left' }, { id: 'E4', actual: 'https://demo.playwright.dev/todomvc/#/' }] });
  r = await run('src/run/record.ts', ['--run', runId, '--case', 'TODO-001']);
  check('correct observations → PASS', r.code === 0 && /^PASS TODO-001/m.test(r.out) && J(path.join(dir, 'cases', 'TODO-001.json')).status === 'PASS', r.out);

  draft(runId, 'TODO-002', { checks: [{ id: 'E1', actual: '1 item left' }, { id: 'E2', actual: 1 }], failureCategory: 'case_ambiguity', categoryReason: 'expected value wrong in case' });
  r = await run('src/run/record.ts', ['--run', runId, '--case', 'TODO-002']);
  check('FAIL without a screenshot is rejected', r.code === 2 && /no evidence file exists/.test(r.out) && !fs.existsSync(path.join(dir, 'cases', 'TODO-002.json')), r.out);
  const shot = path.join(dir, 'evidence', 'TODO-002', 'E1.png');
  fs.mkdirSync(path.dirname(shot), { recursive: true });
  fs.writeFileSync(shot, 'png');
  draft(runId, 'TODO-002', { checks: [{ id: 'E1', actual: '1 item left', evidence: [`/work/${path.relative(ROOT, shot).split(path.sep).join('/')}`] }, { id: 'E2', actual: 1 }], failureCategory: 'case_ambiguity', categoryReason: 'expected value wrong in case' });
  r = await run('src/run/record.ts', ['--run', runId, '--case', 'TODO-002']);
  const t2r = fs.existsSync(path.join(dir, 'cases', 'TODO-002.json')) ? J(path.join(dir, 'cases', 'TODO-002.json')) : {};
  check('wrong expected value → FAIL with expected vs actual + evidence', t2r.status === 'FAIL' && t2r.checks?.[0].expected.includes('2 items left') && t2r.checks?.[0].actual === '1 item left' && t2r.evidence?.length === 1, r.out + JSON.stringify(t2r));

  draft(runId, 'TODO-004', { checks: [{ id: 'E1', actual: 'checked' }, { id: 'E2', actual: '1 item left' }] });
  r = await run('src/run/record.ts', ['--run', runId, '--case', 'TODO-004']);
  check('non-PASS without failureCategory is rejected', r.code === 2 && /set failureCategory/.test(r.out), r.out);
  draft(runId, 'TODO-004', { checks: [{ id: 'E1', actual: 'checked' }, { id: 'E2', actual: '1 item left' }], failureCategory: 'test_data', categoryReason: 'reference counter.afterCompletingOne missing' });
  r = await run('src/run/record.ts', ['--run', runId, '--case', 'TODO-004']);
  const t4 = J(path.join(dir, 'cases', 'TODO-004.json'));
  check('missing reference → PARTIAL (never PASS), needs input listed', t4.status === 'PARTIAL' && t4.checks[1].result === 'UNVERIFIED' && /reference unavailable/.test(t4.needsInput[0]?.what), t4);

  draft(runId, 'TODO-001', { checks: [{ id: 'E1', actual: 1 }], override: 'BLOCKED' });
  r = await run('src/run/record.ts', ['--run', runId, '--case', 'TODO-001']);
  check('BLOCKED needs a reason', r.code === 2 && /overrideReason/.test(r.out), r.out);
  draft(runId, 'TODO-001', { checks: [{ id: 'E9', actual: 1 }], bogus: 1 });
  r = await run('src/run/record.ts', ['--run', runId, '--case', 'TODO-001']);
  check('malformed draft rejected with field names', r.code === 2 && /bogus/.test(r.out), r.out);

  r = await run('src/run/finish.ts', ['--run', runId]);
  const res = J(path.join(dir, 'results.json'));
  const st = Object.fromEntries(res.cases.map((c: { id: string; status: string }) => [c.id, c.status]));
  check('run:finish writes results.json with all 4 demo verdicts', st['TODO-001'] === 'PASS' && st['TODO-002'] === 'FAIL' && st['TODO-003'] === 'NEEDS_CLARIFICATION' && st['TODO-004'] === 'PARTIAL' && !!res.finishedAt, st);

  // D. interrupted run keeps completed results; the rest become NOT_RUN
  r = await run('src/run/plan.ts', ['--env', 'demo', 'cases/demo-todo']);
  const run2 = runIdOf(r.out);
  draft(run2, 'TODO-001', { checks: [{ id: 'E1', actual: 1 }, { id: 'E2', actual: 'Buy milk' }, { id: 'E3', actual: '1 item left' }, { id: 'E4', actual: 'https://demo.playwright.dev/todomvc/' }] });
  await run('src/run/record.ts', ['--run', run2, '--case', 'TODO-001']);
  r = await run('src/run/plan.ts', ['--resume', run2]);
  check('resume lists remaining cases', /Remaining: TODO-002, TODO-004/.test(r.out), r.out);
  await run('src/run/finish.ts', ['--run', run2]);
  const res2 = J(path.join(results, run2, 'results.json'));
  const s2 = Object.fromEntries(res2.cases.map((c: { id: string; status: string }) => [c.id, c.status]));
  check('interrupted run: completed case kept, unexecuted → NOT_RUN', s2['TODO-001'] === 'PASS' && s2['TODO-002'] === 'NOT_RUN' && s2['TODO-004'] === 'NOT_RUN', s2);

  // E. production + mutation guards, secret masking (temporary config)
  const yaml = path.join(tmp, 'env.yaml');
  fs.writeFileSync(yaml, `defaultEnv: t\nenvironments:\n  t:\n    name: T\n    baseUrl: https://t.example\n    auth: { type: form, users: { primary: { usernameVar: T_USER, passwordVar: T_PASS } } }\n    allowMutations: false\n  p:\n    name: P\n    baseUrl: https://p.example\n    auth: { type: none }\n    isProduction: true\n`);
  const dotenv = path.join(tmp, '.env');
  fs.writeFileSync(dotenv, 'T_USER=alice.tester\nT_PASS=Pa55-w0rd-XYZ\n');
  const cdir = path.join(tmp, 'cases', 's');
  fs.mkdirSync(cdir, { recursive: true });
  fs.writeFileSync(path.join(cdir, 'M-1.md'), '---\nid: M-1\ntitle: mutating\nsuite: s\nmutates: true\nrole: primary\nsteps: ["Delete a record"]\nexpected: [{ id: E1, check: visible, target: "toast" }]\ncleanup: ["restore it"]\n---\n');
  fs.writeFileSync(path.join(cdir, 'R-1.md'), '---\nid: R-1\ntitle: read only\nsuite: s\nrole: primary\nsteps: ["Open {{env.baseUrl}}"]\nexpected: [{ id: E1, check: text_equals, target: "user name", value: "x" }]\n---\n');
  const tenv = { UI_ENVIRONMENTS_FILE: yaml, UI_DOTENV_FILE: dotenv, UI_CASES_DIR: path.join(tmp, 'cases'), UI_AUTH_DIR: path.join(tmp, 'auth') };
  r = await run('src/run/plan.ts', ['--env', 'p'], tenv);
  check('production run refused without --confirm-production', r.code === 2 && /isProduction/.test(r.out), r.out);
  r = await run('src/run/plan.ts', ['--env', 't'], tenv);
  const run3 = runIdOf(r.out);
  check('mutating case on allowMutations:false → NOT_RUN', J(path.join(results, run3, 'cases', 'M-1.json')).status === 'NOT_RUN', r.out);
  check('missing session reported with the fix', /SESSIONS NOT READY.*primary/s.test(r.out) && /auth:setup/.test(r.out), r.out);
  const p3 = J(path.join(results, run3, 'plan.json'));
  check('plan gives credential NAMES only', p3.cases[0].credentials.passwordSecret === 'T_PASS' && !JSON.stringify(p3).includes('Pa55-w0rd-XYZ'));
  draft(run3, 'R-1', { checks: [{ id: 'E1', actual: 'alice.tester', note: 'typed Pa55-w0rd-XYZ' }], failureCategory: 'app_defect', categoryReason: 'x', notes: 'pw Pa55-w0rd-XYZ', evidence: [] });
  fs.mkdirSync(path.join(results, run3, 'evidence', 'R-1'), { recursive: true });
  fs.writeFileSync(path.join(results, run3, 'evidence', 'R-1', 'final.png'), 'x');
  draft(run3, 'R-1', { checks: [{ id: 'E1', actual: 'alice.tester', note: 'typed Pa55-w0rd-XYZ' }], failureCategory: 'app_defect', categoryReason: 'x', notes: 'pw Pa55-w0rd-XYZ', evidence: [path.relative(ROOT, path.join(results, run3, 'evidence', 'R-1', 'final.png'))] });
  r = await run('src/run/record.ts', ['--run', run3, '--case', 'R-1'], tenv);
  const raw = fs.readFileSync(path.join(results, run3, 'cases', 'R-1.json'), 'utf8');
  check('secret values masked in recorded results', !raw.includes('Pa55-w0rd-XYZ') && !raw.includes('alice.tester') && raw.includes('***MASKED***'), r.out + raw);

  // F. the whole run over the "uta" MCP tools server (no shell)
  process.env.UI_RESULTS_DIR = results;
  process.env.UTA_QUIET = '1';
  const srv = startServer(0);
  await new Promise((r) => srv.once('listening', r));
  const tc = await new McpClient(`http://127.0.0.1:${(srv.address() as { port: number }).port}/mcp`).connect();
  const tl = await tc.tools();
  check('uta MCP server lists its tools', ['uta_run_plan', 'uta_get_case_plan', 'uta_record_case', 'uta_finish_run', 'uta_save_progress'].every((t) => tl.includes(t)), tl);
  let t = await tc.call('uta_env_list');
  check('uta_env_list', !t.isError && /demo \(default\)/.test(t.text), t.text);
  t = await tc.call('uta_run_plan', { env: 'demo', target: 'cases/demo-todo' });
  const mrun = t.text.match(/RUN_ID (\S+)/)?.[1] ?? '';
  check('uta_run_plan returns RUN_ID and CASES_TO_RUN', !t.isError && /CASES_TO_RUN TODO-001,TODO-002,TODO-004/.test(t.text), t.text);
  t = await tc.call('uta_get_case_plan', { runId: mrun, caseId: 'TODO-002' });
  const cp = JSON.parse(t.text);
  check('uta_get_case_plan gives resolved case + container evidence path', cp.case.expected[0].value === '2 items left' && cp.case.mcpEvidenceDir.startsWith('/work/'), t.text.slice(0, 300));
  t = await tc.call('uta_save_progress', { runId: mrun, caseId: 'TODO-001', progress: { steps: [{ n: 1, outcome: 'done' }] } });
  t = await tc.call('uta_get_case_plan', { runId: mrun, caseId: 'TODO-001' });
  check('saved progress comes back for resume', JSON.parse(t.text).savedProgress?.steps?.[0]?.n === 1, t.text.slice(-200));
  t = await tc.call('uta_record_case', { runId: mrun, draft: { id: 'TODO-001', checks: [{ id: 'E1', actual: 1 }, { id: 'E2', actual: 'Buy milk' }, { id: 'E3', actual: '1 item left' }, { id: 'E4', actual: 'https://demo.playwright.dev/todomvc/#/' }] } });
  check('uta_record_case computes PASS', !t.isError && /^PASS TODO-001/.test(t.text), t.text);
  t = await tc.call('uta_record_case', { runId: mrun, draft: { id: 'TODO-002', checks: [{ id: 'E1', actual: '1 item left' }, { id: 'E2', actual: 1 }] } });
  check('uta_record_case refuses incomplete FAIL and says what to fix', t.isError && /failureCategory/.test(t.text) && /no evidence file/.test(t.text), t.text);
  t = await tc.call('uta_run_status', { runId: mrun });
  check('uta_run_status lists remaining', /Remaining: TODO-002, TODO-004/.test(t.text), t.text);
  t = await tc.call('uta_finish_run', { runId: mrun });
  check('uta_finish_run summarises with expected vs actual + needs input', !t.isError && /PASS\s+TODO-001/.test(t.text) && /NOT_RUN\s+TODO-002/.test(t.text) && /needs input: .*vague/.test(t.text), t.text);
  t = await tc.call('uta_run_plan', { env: 'nope' });
  check('tool errors come back as isError, server keeps running', t.isError && /Unknown environment/.test(t.text) && !(await tc.call('uta_env_list')).isError);
  srv.close();

  // (the live browser is covered by selftest:console)

  fs.rmSync(tmp, { recursive: true, force: true });
  console.log(`\n${passed} passed, ${failed} failed${skipped ? `, ${skipped} skipped` : ''}`);
  process.exit(failed ? 1 : 0);
}
main().catch((e) => {
  console.error(e);
  process.exit(1);
});
