/**
 * Test console: http://localhost:3000
 * Paste test cases + app URL (+ credentials), press Run, watch the live browser.
 */
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { ROOT, PATHS } from '../core/paths.js';
import { loadDotenv, loadEnvironmentsFile } from '../core/env-loader.js';
import { startServer as startToolsServer, setHumanWait } from '../mcp/server.js';
import { BrowserServer, ConsoleRun, type RunRequest } from './orchestrator.js';
import { claudeAuthConfigured } from './agent.js';
import { latestRunId } from '../run/run-files.js';

loadDotenv();
process.env.UTA_MCP_PROJECT_DIR = ROOT; // the browser runs in this container; project is at ROOT
const PORT = Number(process.env.UTA_CONSOLE_PORT ?? 3000);
const browser = new BrowserServer();
let current: ConsoleRun | undefined;

startToolsServer(Number(process.env.UTA_TOOLS_PORT ?? 8932));
setHumanWait(async (a) => {
  if (!current) throw new Error('no console run in progress');
  return current.waitHuman(a);
});

const MIME: Record<string, string> = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png', '.json': 'application/json', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg' };
const send = (res: http.ServerResponse, code: number, body: unknown) =>
  res.writeHead(code, { 'content-type': 'application/json' }).end(JSON.stringify(body));

function serveFile(res: http.ServerResponse, base: string, rel: string) {
  const file = path.resolve(base, '.' + path.posix.normalize('/' + rel));
  if (!file.startsWith(path.resolve(base)) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) return res.writeHead(404).end();
  res.writeHead(200, { 'content-type': MIME[path.extname(file).toLowerCase()] ?? 'application/octet-stream', 'cache-control': 'no-store' });
  fs.createReadStream(file).pipe(res);
}

async function body(req: http.IncomingMessage): Promise<any> {
  let b = '';
  for await (const c of req) b += String(c);
  return b ? JSON.parse(b) : {};
}

function status() {
  let envs: { key: string; name: string; baseUrl: string; isProduction: boolean }[] = [];
  try {
    const cfg = loadEnvironmentsFile();
    envs = Object.entries(cfg.environments).filter(([k]) => k !== 'console').map(([key, e]) => ({ key, name: e.name, baseUrl: e.baseUrl, isProduction: e.isProduction }));
  } catch { /* shown in UI */ }
  const suites = fs.existsSync(PATHS.cases)
    ? fs.readdirSync(PATHS.cases, { withFileTypes: true }).filter((d) => d.isDirectory() && d.name !== 'console').map((d) => `cases/${d.name}`)
    : [];
  return {
    claudeReady: claudeAuthConfigured(),
    envs, suites,
    run: current ? { id: current.id, state: current.state, runId: current.runId } : null,
    lastRunId: latestRunId() ?? null,
  };
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url ?? '/', 'http://x');
  try {
    if (req.method === 'GET' && (url.pathname === '/' || url.pathname === '/index.html')) return serveFile(res, path.join(ROOT, 'src/console/public'), 'index.html');
    if (req.method === 'GET' && url.pathname.startsWith('/static/')) return serveFile(res, path.join(ROOT, 'src/console/public'), url.pathname.slice(8));
    if (req.method === 'GET' && url.pathname.startsWith('/results/')) return serveFile(res, PATHS.results, decodeURIComponent(url.pathname.slice(9)));
    if (req.method === 'GET' && url.pathname === '/api/status') return send(res, 200, status());

    if (req.method === 'POST' && url.pathname === '/api/run') {
      if (current && (current.state === 'running' || current.state === 'waiting-human')) return send(res, 409, { error: 'A run is already in progress' });
      if (!claudeAuthConfigured()) return send(res, 400, { error: 'Claude is not signed in: add CLAUDE_CODE_OAUTH_TOKEN to .env and restart the console (uta console).' });
      const r = (await body(req)) as RunRequest;
      current = new ConsoleRun(r, browser);
      void current.start();
      return send(res, 200, { id: current.id });
    }
    if (req.method === 'POST' && url.pathname === '/api/human') {
      const b = await body(req);
      current?.human(!!b.ok);
      return send(res, 200, { ok: true });
    }
    if (req.method === 'POST' && url.pathname === '/api/stop') {
      current?.stop();
      return send(res, 200, { ok: true });
    }
    if (req.method === 'GET' && url.pathname === '/api/events') {
      res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store', connection: 'keep-alive' });
      const run = current;
      if (!run) {
        res.write(`data: ${JSON.stringify({ type: 'idle' })}\n\n`);
        return;
      }
      for (const e of run.events) res.write(`data: ${JSON.stringify(e)}\n\n`);
      const off = run.on((e) => res.write(`data: ${JSON.stringify(e)}\n\n`));
      const ka = setInterval(() => res.write(': ka\n\n'), 15000);
      req.on('close', () => {
        off();
        clearInterval(ka);
      });
      return;
    }
    res.writeHead(404).end();
  } catch (e) {
    send(res, 500, { error: (e as Error).message });
  }
});

server.listen(PORT, '0.0.0.0', () => console.log(`Test console on http://localhost:${PORT}`));
for (const sig of ['SIGTERM', 'SIGINT'] as const) process.on(sig, async () => {
  await browser.stop();
  process.exit(0);
});
