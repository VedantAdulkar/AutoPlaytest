/**
 * "uta" MCP server: the framework's commands as MCP tools for the test console's headless
 * Claude agents (no shell needed). Started in-process by the console on 127.0.0.1:8932.
 * Minimal streamable-HTTP JSON-RPC implementation, no extra deps.
 */
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { ConfigError } from '../core/errors.js';
import { loadEnvironmentsFile, missingVars, resolveEnvironment } from '../core/env-loader.js';
import { loadCases } from '../core/case-parser.js';
import { indexIds, lintCases } from '../core/linter.js';
import { sessionStatus } from '../auth/session.js';
import { maskDeep } from '../core/secrets.js';
import { planRun, resumeInfo, type Plan } from '../run/plan.js';
import { recordDraft } from '../run/record.js';
import { finishRun, summarizeRun } from '../run/finish.js';
import { ROOT, PATHS } from '../core/paths.js';
import { latestRunId, readCaseResults, readJson, runDir, writeJsonAtomic } from '../run/run-files.js';

type Json = Record<string, unknown>;
interface Tool { name: string; description: string; inputSchema: Json; run: (a: Json) => Promise<string> | string }

const str = { type: 'string' };
const obj = (properties: Json, required: string[] = []) => ({ type: 'object', properties, required, additionalProperties: false });
const s = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : undefined);
const planOf = (runId: string): Plan => {
  const f = path.join(runDir(runId), 'plan.json');
  if (!fs.existsSync(f)) throw new ConfigError(`Run ${runId} not found`);
  return readJson<Plan>(f);
};

const CONSOLE_FOLDER = /^console\/[a-z0-9][a-z0-9-]*$/;

/** Set by the test console: lets an agent wait for a person without ending its session. */
export type HumanWait = (a: { runId: string; caseId: string; step: number; instruction: string }) => Promise<'done' | 'not_done' | 'still_waiting'>;
let humanWait: HumanWait | undefined;
export function setHumanWait(fn: HumanWait | undefined) {
  humanWait = fn;
}

const waitTool: Tool = {
  name: 'uta_wait_for_human',
  description: 'Pause for a person (OTP, captcha, SSO, a HUMAN: step). The person sees your instruction in the test console and acts in the live browser. Blocks up to ~4 minutes. Returns "done" (continue with the next step; take a fresh browser_snapshot first), "not_done" (the person could not do it: record the case with override BLOCKED), or "still_waiting" (call it again with the same arguments).',
  inputSchema: obj({ runId: str, caseId: str, step: { type: 'number' }, instruction: str }, ['runId', 'caseId', 'step', 'instruction']),
  run: async (a) => {
    if (!humanWait) throw new Error('uta_wait_for_human is only available in the test console; return HUMAN_NEEDED instead.');
    return humanWait({ runId: String(a.runId), caseId: String(a.caseId), step: Number(a.step), instruction: String(a.instruction) });
  },
};
const allTools = () => (humanWait ? [...tools, waitTool] : tools);

const tools: Tool[] = [
  {
    name: 'uta_case_format',
    description: 'Return the test case file format (front matter fields, check types, placeholders, rules). Read it before writing cases.',
    inputSchema: obj({}),
    run: () => fs.readFileSync(path.join(ROOT, 'docs', 'case-format.md'), 'utf8'),
  },
  {
    name: 'uta_save_case',
    description: 'Save ONE test case file (YAML front matter + notes, exactly as docs/case-format.md) into cases/<folder>/<id>.md and lint it. folder must look like "console/<name>". Returns the lint result; fix and save again if it reports schema errors. <TO_CONFIRM: ...> markers are allowed and expected where the source text does not say something.',
    inputSchema: obj({ folder: str, markdown: str, env: str }, ['folder', 'markdown']),
    run: (a) => {
      const folder = String(a.folder);
      if (!CONSOLE_FOLDER.test(folder)) throw new ConfigError('folder must look like "console/<name>" (lowercase letters, digits, -)');
      const md = String(a.markdown);
      const id = md.match(/^id:\s*["']?([A-Za-z][A-Za-z0-9_-]*)/m)?.[1];
      if (!id) throw new ConfigError('front matter needs an id like "LOGIN-001"');
      const dir = path.join(PATHS.cases, folder);
      const file = path.join(dir, `${id}.md`);
      const taken = new Set(loadCases().cases.filter((c) => path.resolve(ROOT, c.file) !== file).map((c) => c.id));
      if (taken.has(id)) {
        let n = 2;
        while (taken.has(`${id}-${n}`)) n++;
        throw new ConfigError(`id ${id} is already used by another case. Use ${id}-${n} instead (change only the id).`);
      }
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(file, md.endsWith('\n') ? md : md + '\n');
      const env = resolveEnvironment(s(a.env) || process.env.UTA_DEFAULT_ENV || undefined);
      const { cases, failures } = loadCases(path.relative(ROOT, file));
      const all = loadCases();
      const [r] = lintCases(cases, failures, env, indexIds([...all.cases, ...all.failures]));
      return [`saved cases/${folder}/${id}.md`, `${r.status} ${r.id}`, ...r.issues.map((i) => `  ${i.level} ${i.field}: ${i.message}`)].join('\n');
    },
  },
  {
    name: 'uta_env_list',
    description: 'List configured test environments (URL, auth type, roles, production flag, session state). Never shows credential values.',
    inputSchema: obj({}),
    run: () => {
      const cfg = loadEnvironmentsFile();
      return Object.keys(cfg.environments).map((k) => {
        const e = resolveEnvironment(k);
        const roles = Object.keys(e.auth.users).map((r) => `${r}:${sessionStatus(e, r).state}`).join(' ') || '-';
        const miss = missingVars(e);
        return `${k}${k === cfg.defaultEnv ? ' (default)' : ''}  ${e.baseUrl}  auth=${e.auth.type}  roles=${roles}  production=${e.isProduction}  mutations=${e.allowMutations}${miss.length ? `  MISSING .env: ${miss.join(',')}` : ''}`;
      }).join('\n');
    },
  },
  {
    name: 'uta_cases_lint',
    description: 'Lint test cases. target: case file | folder | tag:x | ids:A,B | suite:x | empty for all.',
    inputSchema: obj({ env: str, target: str }),
    run: (a) => {
      const env = resolveEnvironment(s(a.env));
      const { cases, failures } = loadCases(s(a.target));
      const all = loadCases();
      const res = lintCases(cases, failures, env, indexIds([...all.cases, ...all.failures]));
      return res.map((r) => [`${r.status} ${r.id} ${r.file}`, ...r.issues.map((i) => `  ${i.level} ${i.field}: ${i.message}`)].join('\n')).join('\n') || 'No cases found.';
    },
  },
  {
    name: 'uta_run_plan',
    description: 'Start an agent-mode run: lints and selects cases, creates results/<runId>/, records NEEDS_CLARIFICATION and NOT_RUN cases, returns RUN_ID and the cases to execute. Set confirmProduction only after the user explicitly approved running on a production environment. Pass resumeRunId to see what is left in an interrupted run.',
    inputSchema: obj({ env: str, target: str, confirmProduction: { type: 'boolean' }, resumeRunId: str }),
    run: (a) => {
      if (s(a.resumeRunId)) return resumeInfo(s(a.resumeRunId)!).lines.join('\n');
      const out = planRun({ env: s(a.env), target: s(a.target), confirmProduction: a.confirmProduction === true });
      return [...out.lines, '', `CASES_TO_RUN ${out.plan.cases.map((c) => c.id).join(',') || '(none)'}`].join('\n');
    },
  },
  {
    name: 'uta_get_case_plan',
    description: 'Get the resolved plan for ONE case of a run: steps (placeholders filled), expected checks, session/storage-state container path, credential variable NAMES, evidence folder (container path), timeouts.',
    inputSchema: obj({ runId: str, caseId: str }, ['runId', 'caseId']),
    run: (a) => {
      const plan = planOf(String(a.runId));
      const c = plan.cases.find((x) => x.id === a.caseId);
      if (!c) throw new ConfigError(`Case ${a.caseId} is not in run ${a.runId}. Cases: ${plan.cases.map((x) => x.id).join(', ')}`);
      const progressFile = path.join(runDir(plan.runId), 'drafts', `${c.id}.progress.json`);
      const progress = fs.existsSync(progressFile) ? readJson(progressFile) : undefined;
      return JSON.stringify({ runId: plan.runId, env: plan.env, baseUrl: plan.baseUrl, authType: plan.authType, timeouts: plan.timeouts, case: c, ...(progress ? { savedProgress: progress } : {}) }, null, 1);
    },
  },
  {
    name: 'uta_save_progress',
    description: 'Save partial observations for a case before pausing for a human step (OTP, captcha, SSO). Returned again by uta_get_case_plan as savedProgress.',
    inputSchema: obj({ runId: str, caseId: str, progress: { type: 'object' } }, ['runId', 'caseId', 'progress']),
    run: (a) => {
      planOf(String(a.runId));
      writeJsonAtomic(path.join(runDir(String(a.runId)), 'drafts', `${a.caseId}.progress.json`), maskDeep(a.progress));
      return 'saved';
    },
  },
  {
    name: 'uta_record_case',
    description: 'Record ONE executed case. Pass the observation draft: {id, startedAt, durationMs, override?: BLOCKED|ERROR, overrideReason, steps:[{n,outcome:done|failed|skipped|human,durationMs,note}], checks:[{id, actual, agentResult? (custom only), evidence:[paths], note}], evidence:[paths], consoleErrors:[], failedRequests:[], failureCategory, categoryReason, humanInterventions:[], notes}. The server computes every check result and the case verdict. If it answers "Not recorded", fix only what it lists and call again; never change an observed actual.',
    inputSchema: obj({ runId: str, draft: { type: 'object' } }, ['runId', 'draft']),
    run: (a) => {
      const { lines, result } = recordDraft(String(a.runId), a.draft);
      const pf = path.join(runDir(String(a.runId)), 'drafts', `${result.id}.progress.json`);
      if (fs.existsSync(pf)) fs.rmSync(pf);
      writeJsonAtomic(path.join(runDir(String(a.runId)), 'drafts', `${result.id}.json`), maskDeep(a.draft));
      return lines.join('\n');
    },
  },
  {
    name: 'uta_run_status',
    description: 'Show which cases of a run are recorded and with what status (default: latest run).',
    inputSchema: obj({ runId: str }),
    run: (a) => {
      const runId = s(a.runId) ?? latestRunId();
      if (!runId) throw new ConfigError('No runs yet');
      const done = readCaseResults(runId);
      const plan = planOf(runId);
      const left = plan.cases.filter((c) => !done.some((d) => d.id === c.id)).map((c) => c.id);
      return [`Run ${runId}`, ...done.map((d) => `${d.status.padEnd(20)} ${d.id}`), `Remaining: ${left.join(', ') || 'none'}`].join('\n');
    },
  },
  {
    name: 'uta_finish_run',
    description: 'Close a run: unexecuted cases become NOT_RUN, results.json is written, and a summary with failed/unverified checks and needed input is returned.',
    inputSchema: obj({ runId: str }, ['runId']),
    run: (a) => summarizeRun(finishRun(String(a.runId))).join('\n'),
  },
];

async function handle(msg: Json): Promise<Json | null> {
  const id = msg.id as number | string | undefined;
  const reply = (result: unknown) => ({ jsonrpc: '2.0', id, result });
  const fail = (code: number, message: string) => ({ jsonrpc: '2.0', id, error: { code, message } });
  if (id === undefined) return null; // notification
  switch (msg.method) {
    case 'initialize':
      return reply({
        protocolVersion: (msg.params as Json)?.protocolVersion ?? '2025-06-18',
        capabilities: { tools: { listChanged: false } },
        serverInfo: { name: 'uta', version: '1.0.0' },
        instructions: 'UI Test Agent tools for the test console agents. Verdicts are computed by uta_record_case, never by the model.',
      });
    case 'ping':
      return reply({});
    case 'tools/list':
      return reply({ tools: allTools().map(({ name, description, inputSchema }) => ({ name, description, inputSchema })) });
    case 'tools/call': {
      const p = msg.params as { name: string; arguments?: Json };
      const t = allTools().find((x) => x.name === p.name);
      if (!t) return fail(-32602, `Unknown tool ${p.name}`);
      try {
        const text = await t.run(p.arguments ?? {});
        return reply({ content: [{ type: 'text', text }] });
      } catch (e) {
        return reply({ content: [{ type: 'text', text: (e as Error).message }], isError: true });
      }
    }
    default:
      return fail(-32601, `Method not found: ${msg.method}`);
  }
}

export function startServer(port = Number(process.env.UTA_TOOLS_PORT ?? 8932)) {
  const server = http.createServer(async (req, res) => {
    if (req.url?.split('?')[0] !== '/mcp') return res.writeHead(404).end();
    if (req.method === 'GET') return res.writeHead(405, { allow: 'POST' }).end(); // no server-initiated stream
    if (req.method === 'DELETE') return res.writeHead(200).end();
    if (req.method !== 'POST') return res.writeHead(405).end();
    let body = '';
    for await (const chunk of req) body += String(chunk);
    let parsed: Json | Json[];
    try {
      parsed = JSON.parse(body);
    } catch {
      return res.writeHead(400, { 'content-type': 'application/json' }).end(JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } }));
    }
    const batch = Array.isArray(parsed);
    const msgs: Json[] = Array.isArray(parsed) ? parsed : [parsed];
    const out = (await Promise.all(msgs.map((m) => handle(m)))).filter(Boolean);
    if (!out.length) return res.writeHead(202).end();
    res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(batch ? out : out[0]));
  });
  server.listen(port, '127.0.0.1', () => {
    if (!process.env.UTA_QUIET) console.log(`uta tools MCP server on :${(server.address() as { port: number }).port}/mcp`);
  });
  return server;
}

if (/[\/]mcp[\/]server.ts$/.test(process.argv[1] ?? '')) startServer();
