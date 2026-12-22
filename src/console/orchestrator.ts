/**
 * One console run: environment → (free text → cases) → plan → one headless agent per case
 * (with OTP/human pauses) → finish. Emits events for the web page.
 */
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { spawn, type ChildProcess } from 'node:child_process';
import YAML from 'yaml';
import { PATHS, ROOT } from '../core/paths.js';
import { makeMasker } from '../core/secrets.js';
import { planRun } from '../run/plan.js';
import { recordDraft } from '../run/record.js';
import { finishRun } from '../run/finish.js';
import { readCaseResults, relToProject } from '../run/run-files.js';
import { runAgent } from './agent.js';

export interface RunRequest {
  envKey?: string;          // an environment from config/environments.yaml
  url?: string;             // or an ad-hoc URL (creates env "console")
  username?: string;
  password?: string;
  allowMutations?: boolean;
  isProduction?: boolean;
  casesText?: string;       // free text → Claude writes cases
  caseName?: string;        // optional name used in the case ID: TC{YYMMDD}-{name}
  clientDate?: string;      // YYMMDD on the tester's computer (their time zone)
  target?: string;          // or existing cases (folder / tag:x / ids:A,B)
}
export type ConsoleEvent = { type: string; [k: string]: unknown };

const MCP_PORT = Number(process.env.UTA_BROWSER_PORT ?? 8931);
const TOOLS_URL = process.env.UTA_TOOLS_URL ?? 'http://127.0.0.1:8932/mcp';
const BROWSER_URL = `http://127.0.0.1:${MCP_PORT}/mcp`;

const stripFrontMatter = (s: string) => s.replace(/^---[\s\S]*?\n---\n/, '');
const prompt = (file: string) => stripFrontMatter(fs.readFileSync(path.join(ROOT, 'prompts', file), 'utf8'));

const waitPort = (port: number, ms = 20000) =>
  new Promise<void>((resolve, reject) => {
    const end = Date.now() + ms;
    const tryOnce = () => {
      const s = net.connect(port, '127.0.0.1', () => {
        s.destroy();
        resolve();
      });
      s.on('error', () => (Date.now() > end ? reject(new Error(`port ${port} did not open`)) : setTimeout(tryOnce, 300)));
    };
    tryOnce();
  });

export class ConsoleRun {
  readonly id = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14);
  state: 'running' | 'waiting-human' | 'done' | 'failed' | 'stopped' = 'running';
  events: ConsoleEvent[] = [];
  runId?: string;
  private listeners = new Set<(e: ConsoleEvent) => void>();
  private abort = new AbortController();
  private humanResolve?: (ok: boolean) => void;
  private mask: (s: string) => string = (s) => s;

  constructor(private req: RunRequest, private browser: BrowserServer) {}

  on(fn: (e: ConsoleEvent) => void) {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }
  private emit(e: ConsoleEvent) {
    const safe = JSON.parse(this.mask(JSON.stringify(e)));
    this.events.push(safe);
    for (const l of this.listeners) l(safe);
  }
  human(ok: boolean) {
    this.humanResolve?.(ok);
  }
  private pendingHuman?: { key: string; promise: Promise<boolean> };
  /** Shows the request on the page and resolves when the person presses Done / Can't. */
  private askHuman(caseId: string, step: number, instruction: string): Promise<boolean> {
    const key = `${caseId}#${step}`;
    if (this.pendingHuman?.key === key) return this.pendingHuman.promise;
    this.state = 'waiting-human';
    this.emit({ type: 'human', id: caseId, step, instruction });
    const promise = new Promise<boolean>((res) => (this.humanResolve = res)).then((ok) => {
      this.humanResolve = undefined;
      this.pendingHuman = undefined;
      if (this.state === 'waiting-human') this.state = 'running';
      this.emit({ type: 'human-done', id: caseId, ok });
      return ok;
    });
    this.pendingHuman = { key, promise };
    return promise;
  }
  /** Backs the uta_wait_for_human tool: waits up to ~4 min per call (HTTP clients time out at 5). */
  async waitHuman(a: { runId: string; caseId: string; step: number; instruction: string }): Promise<'done' | 'not_done' | 'still_waiting'> {
    if (a.runId !== this.runId) throw new Error(`run ${a.runId} is not the console's current run`);
    const p = this.askHuman(a.caseId, a.step, a.instruction);
    const limit = Number(process.env.UTA_HUMAN_WAIT_MS ?? 240000);
    const r = await Promise.race([p, new Promise<'t'>((res) => setTimeout(() => res('t'), limit))]);
    if (this.abort.signal.aborted) return 'not_done';
    return r === 't' ? 'still_waiting' : r ? 'done' : 'not_done';
  }
  stop() {
    this.state = 'stopped';
    this.abort.abort();
    this.humanResolve?.(false);
  }

  async start() {
    try {
      await this.execute();
      if (this.state === 'running') this.state = 'done';
    } catch (e) {
      if (this.state !== 'stopped') {
        this.state = 'failed';
        this.emit({ type: 'error', message: (e as Error).message });
      }
    } finally {
      delete process.env.CONSOLE_USER;
      delete process.env.CONSOLE_PASS;
      delete process.env.UTA_DEFAULT_ENV;
      this.emit({ type: 'end', state: this.state, runId: this.runId });
    }
  }

  private envKey(): string {
    const r = this.req;
    if (!r.url) return r.envKey || 'demo';
    let u: URL;
    try {
      u = new URL(r.url);
    } catch {
      throw new Error(`Not a valid URL: ${r.url}`);
    }
    const hasCreds = !!(r.username || r.password);
    const env = {
      name: `Console: ${u.host}`,
      baseUrl: u.hash ? u.toString() : u.toString().replace(/\/+$/, ''),
      loginPath: '/',
      auth: hasCreds
        ? { type: 'form', users: { primary: { usernameVar: 'CONSOLE_USER', passwordVar: 'CONSOLE_PASS' } } }
        : { type: 'none', users: {} },
      allowMutations: !!r.allowMutations && !r.isProduction,
      isProduction: !!r.isProduction,
      timeouts: { navigation: 30000, element: 15000, slowLoad: 60000 },
    };
    fs.writeFileSync(PATHS.consoleEnvironments, YAML.stringify({ environments: { console: env } }));
    if (hasCreds) {
      process.env.CONSOLE_USER = r.username ?? '';
      process.env.CONSOLE_PASS = r.password ?? '';
    }
    return 'console';
  }

  private async execute() {
    const envKey = this.envKey();
    process.env.UTA_DEFAULT_ENV = envKey; // case-writer lint uses this run's environment
    this.mask = makeMasker([this.req.username, this.req.password].filter((v): v is string => !!v && v.length >= 3));
    this.emit({ type: 'phase', text: `Environment: ${envKey}` });

    this.emit({ type: 'phase', text: 'Starting a fresh browser' });
    await this.browser.restart({ CONSOLE_USER: this.req.username, CONSOLE_PASS: this.req.password });
    this.emit({ type: 'browser', ready: true });

    let target = this.req.target;
    if (this.req.casesText?.trim()) {
      const folder = `console/${this.id}`;
      this.emit({ type: 'phase', text: 'Turning your text into test cases' });
      const r = await runAgent({
        prompt: [
          `Folder: ${folder}`, `Environment: ${envKey}`, ...idRules(this.req),
          `Credentials provided: ${this.req.username ? 'yes (role primary)' : 'no'}`,
          '', 'Tester text:', this.req.casesText,
        ].join('\n'),
        systemPrompt: prompt('case-writer.md'),
        servers: { uta: TOOLS_URL },
        onEvent: (e) => this.agentEvent(e, 'writer'),
        signal: this.abort.signal,
        maxTurns: 60,
      });
      if (r.isError) throw new Error(`Could not write cases: ${r.finalText || 'agent failed'}`);
      const dir = path.join(PATHS.cases, folder);
      target = path.relative(ROOT, dir).split(path.sep).join('/');
      if (!fs.existsSync(dir)) throw new Error('No cases were written from the text.');
    }
    if (!target) throw new Error('Give test cases as text, or pick existing cases.');

    const { runId, plan, lines } = planRun({ env: envKey, target, confirmProduction: this.req.isProduction === true });
    this.runId = runId;
    this.emit({ type: 'plan', runId, lines, cases: plan.cases.map((c) => ({ id: c.id, title: c.title })) });
    this.pushResults();

    for (const c of plan.cases) {
      if (this.abort.signal.aborted) break;
      this.emit({ type: 'case-start', id: c.id, title: c.title });
      let resume: string | undefined;
      for (let attempt = 0; attempt < 6; attempt++) {
        const r = await runAgent({
          prompt: `runId=${runId} case=${c.id}${resume ? ` ${resume}` : ''}`,
          systemPrompt: prompt('executor.md'),
          servers: { uta: TOOLS_URL, playwright: BROWSER_URL },
          onEvent: (e) => this.agentEvent(e, c.id),
          signal: this.abort.signal,
        });
        if (this.abort.signal.aborted) break;
        if (r.isError) this.emit({ type: 'stderr', who: c.id, text: `agent stopped: ${r.finalText}`.slice(0, 600) });
        const human = r.finalText.match(/HUMAN_NEEDED\s+\S+\s+step=(\d+):\s*(.*)/s);
        if (human) {
          const step = Number(human[1]);
          const ok = await this.askHuman(c.id, step, human[2].trim());
          if (this.abort.signal.aborted) break;
          resume = ok ? `resumeFromStep=${step + 1} note: step ${step} done by a person` : `resumeFromStep=${step} note: human step not completed`;
          continue;
        }
        break;
      }
      if (!readCaseResults(runId).some((x) => x.id === c.id) && !this.abort.signal.aborted) {
        recordDraft(runId, { id: c.id, override: 'ERROR', overrideReason: 'the agent ended without recording this case', failureCategory: 'automation_issue', categoryReason: 'agent did not record' });
      }
      this.pushResults();
    }
    const run = finishRun(runId);
    this.emit({ type: 'finished', runId, results: run, resultsPath: relToProject(path.join(PATHS.results, runId)) });
  }

  private pushResults() {
    if (this.runId) this.emit({ type: 'results', runId: this.runId, cases: readCaseResults(this.runId) });
  }

  private agentEvent(e: { kind: string; name?: string; input?: unknown; text?: string }, who: string) {
    if (e.kind === 'tool') this.emit({ type: 'tool', who, name: e.name, input: brief(e.input) });
    else if (e.kind === 'text') this.emit({ type: 'say', who, text: e.text });
    else if (e.kind === 'stderr' && e.text) this.emit({ type: 'stderr', who, text: e.text.slice(0, 500) });
  }
}

/** Case IDs look like TC{YYMMDD}-{Name}; Name from the tester, or a short one Claude picks. */
export function caseNameSlug(name: string): string {
  return name.normalize('NFKD').replace(/[^A-Za-z0-9]+/g, ' ').trim().split(/\s+/).filter(Boolean)
    .map((w) => (/^[A-Z0-9]+$/.test(w) ? w : w[0].toUpperCase() + w.slice(1))).join('').slice(0, 40);
}
export function idRules(r: RunRequest): string[] {
  const now = new Date();
  const date = /^\d{6}$/.test(r.clientDate ?? '') ? r.clientDate! : now.toISOString().slice(2, 10).replace(/-/g, '');
  const name = caseNameSlug(r.caseName ?? '');
  return name
    ? [`Case ID: TC${date}-${name} for a single case; if the text holds several cases use TC${date}-${name}-01, TC${date}-${name}-02, ...`]
    : [`Case ID: TC${date}-<Name>, where <Name> is a short PascalCase name of 2-4 words from the case title (e.g. TC${date}-EmptyCartMessage). Letters and digits only.`];
}

function brief(input: unknown): string {
  if (!input || typeof input !== 'object') return '';
  const o = input as Record<string, unknown>;
  const pick = o.url ?? o.element ?? o.text ?? o.filename ?? o.caseId ?? o.function ?? '';
  return String(pick).slice(0, 160);
}

/** The visible Playwright MCP browser, restarted per run so it loads that run's secrets. */
export class BrowserServer {
  private child?: ChildProcess;
  private secretsFile = path.join(PATHS.authDir, 'console-secrets.env');

  async restart(secrets: Record<string, string | undefined>) {
    await this.stop();
    fs.mkdirSync(PATHS.authDir, { recursive: true });
    const lines = Object.entries(secrets).filter(([, v]) => v).map(([k, v]) => `${k}='${String(v).replace(/'/g, '')}'`);
    fs.writeFileSync(this.secretsFile, lines.join('\n') + '\n', { mode: 0o600 });
    const cli = process.env.UTA_PWMCP_CLI ?? '/opt/pwmcp/cli.js';
    this.child = spawn(process.execPath, [
      cli, '--browser', 'chromium', '--no-sandbox', '--port', String(MCP_PORT), '--host', '127.0.0.1',
      '--isolated', '--shared-browser-context', '--caps', 'storage,testing,devtools', '--allow-unrestricted-file-access',
      '--output-dir', path.join(PATHS.results, 'mcp'), '--viewport-size', '1366x768',
      ...(lines.length ? ['--secrets', this.secretsFile] : []),
    ], { env: { ...process.env, DISPLAY: process.env.DISPLAY ?? ':99' }, stdio: 'ignore' });
    await waitPort(MCP_PORT);
    // the browser server has read its secrets; don't leave them on disk
    setTimeout(() => fs.rmSync(this.secretsFile, { force: true }), 2000);
  }

  async stop() {
    if (!this.child) return;
    const c = this.child;
    this.child = undefined;
    await new Promise<void>((r) => {
      c.once('exit', () => r());
      c.kill('SIGTERM');
      setTimeout(r, 3000);
    });
    fs.rmSync(this.secretsFile, { force: true });
  }
}
