/**
 * Console self-test (runs inside the console container: needs Xvfb on :99 and /opt/pwmcp).
 * Uses a fake agent (src/console/test/fake-agent.ts) instead of Claude, and a tiny local app
 * with a login form, so it checks the whole pipeline without a Claude token or internet.
 */
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { ROOT } from '../core/paths.js';
import { chromium } from '@playwright/test';

// a virtual screen for the headed browser when not started by the console entrypoint
if (!fs.existsSync('/tmp/.X11-unix/X99')) {
  spawn('Xvfb', [':99', '-screen', '0', '1366x800x24', '-nolisten', 'tcp'], { stdio: 'ignore', detached: true }).unref();
  for (let i = 0; i < 50 && !fs.existsSync('/tmp/.X11-unix/X99'); i++) await new Promise((r) => setTimeout(r, 100));
}
process.env.DISPLAY ??= ':99';

const todayYmd = '261221';
const USER = 'tester@example.test';
const PASS = 'Zq9-console-Secret!';
const APP_PORT = 4555;
const CONSOLE = 'http://127.0.0.1:3999';
let passed = 0, failed = 0;
const runIds: string[] = [];
const check = (name: string, ok: boolean, info = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${ok || !info ? '' : `  -> ${info}`}`);
  ok ? passed++ : failed++;
};

// tiny app under test
const app = http.createServer(async (req, res) => {
  if (req.method === 'POST' && req.url === '/login') {
    let b = '';
    for await (const c of req) b += String(c);
    const f = new URLSearchParams(b);
    const ok = f.get('username') === USER && f.get('password') === PASS;
    res.writeHead(302, { location: ok ? '/home' : '/?failed=1', ...(ok ? { 'set-cookie': 's=1; Path=/' } : {}) }).end();
    return;
  }
  res.writeHead(200, { 'content-type': 'text/html' });
  if (req.url === '/home') return res.end('<html><body><h1>Welcome, tester</h1><p>Enter OTP</p></body></html>');
  res.end(`<html><body><h1>${req.url?.includes('failed') ? 'Login failed' : 'Sign in'}</h1>
    <form method="post" action="/login"><label>Username <input name="username"></label>
    <label>Password <input name="password" type="password"></label><button type="submit">Log in</button></form></body></html>`);
});
await new Promise<void>((r) => app.listen(APP_PORT, '127.0.0.1', () => r()));

const resultsDir = fs.mkdtempSync(path.join(ROOT, 'results', '.console-selftest-'));
const casesDir = path.join(resultsDir, 'cases');
fs.mkdirSync(casesDir);
const consoleEnvFile = path.join(resultsDir, 'environments.console.yaml');
const server = spawn(process.execPath, ['--import', 'tsx', 'src/console/server.ts'], {
  cwd: ROOT,
  env: {
    ...process.env, UTA_CONSOLE_PORT: '3999', UTA_TOOLS_PORT: '8942', UTA_TOOLS_URL: 'http://127.0.0.1:8942/mcp',
    UTA_BROWSER_PORT: '8941', UTA_HUMAN_WAIT_MS: '2500', UI_CASES_DIR: casesDir, UI_CONSOLE_ENVIRONMENTS_FILE: consoleEnvFile,
    UTA_AGENT_CMD: path.join(ROOT, 'src/console/test/fake-agent.sh'), CLAUDE_CODE_OAUTH_TOKEN: 'selftest-not-a-token', DISPLAY: process.env.DISPLAY ?? ':99',
  },
  stdio: ['ignore', 'pipe', 'pipe'],
});
let serverLog = '';
server.stdout.on('data', (d) => (serverLog += d));
server.stderr.on('data', (d) => (serverLog += d));

const j = async (p: string, init?: RequestInit) => {
  const r = await fetch(CONSOLE + p, init);
  return { status: r.status, body: await r.json().catch(() => ({})) };
};
const post = (p: string, b: unknown) => j(p, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(b) });

try {
  for (let i = 0; i < 60; i++) {
    try { await fetch(CONSOLE + '/api/status'); break; } catch { await new Promise((r) => setTimeout(r, 500)); }
  }
  const page = await fetch(CONSOLE + '/').then((r) => r.text());
  check('page served', page.includes('UI Test Console') && page.includes('documentPictureInPicture'));
  const st = (await j('/api/status')).body;
  check('status: Claude sign-in detected, envs listed', st.claudeReady === true && st.envs.some((e: any) => e.key === 'demo'), JSON.stringify(st));

  const events: any[] = [];
  const sse = fetch(CONSOLE + '/api/events');
  const run = await post('/api/run', {
    url: `http://127.0.0.1:${APP_PORT}`, username: USER, password: PASS,
    casesText: 'Log in and check the heading says Welcome. Also check the profile page.', clientDate: todayYmd,
  });
  check('run starts', run.status === 200, JSON.stringify(run));
  // read events
  const es = await fetch(CONSOLE + '/api/events');
  const reader = es.body!.getReader();
  const dec = new TextDecoder();
  let buf = '';
  const waitFor = async (type: string, ms = 90000) => {
    const end = Date.now() + ms;
    for (;;) {
      const hit = events.find((e) => e.type === type);
      if (hit) return hit;
      if (Date.now() > end) throw new Error(`timeout waiting for ${type}; got ${events.map((e) => e.type === 'stderr' ? JSON.stringify(e) : e.type).join(',')}\n${serverLog.slice(-2000)}`);
      const { value, done } = await Promise.race([reader.read(), new Promise<any>((r) => setTimeout(() => r({ value: undefined, done: false }), 1000))]);
      if (done) throw new Error('event stream closed');
      if (value) {
        buf += dec.decode(value, { stream: true });
        let i;
        while ((i = buf.indexOf('\n\n')) >= 0) {
          const chunk = buf.slice(0, i); buf = buf.slice(i + 2);
          const line = chunk.split('\n').find((l) => l.startsWith('data: '));
          if (line) {
            const ev = JSON.parse(line.slice(6));
            events.push(ev);
            if (ev.runId) runIds.push(ev.runId);
          }
        }
      }
    }
  };
  void sse;
  const plan = await waitFor('plan');
  check('free text became 2 cases, vague one set aside', plan.cases.length === 1 && plan.lines.join('\n').includes('NEEDS_CLARIFICATION'), JSON.stringify(plan));
  const human = await waitFor('human');
  check('agent paused for a person (OTP step 3)', human.step === 3 && /OTP/.test(human.instruction), JSON.stringify(human));
  check('status shows waiting-human', (await j('/api/status')).body.run?.state === 'waiting-human');
  check('second run refused while busy (409)', (await post('/api/run', { envKey: 'demo', target: 'cases/demo-todo' })).status === 409);
  await new Promise((r) => setTimeout(r, 6000)); // let the agent's wait time out and call again (still_waiting)
  check('one pause shown once, even across repeated waits', events.filter((e) => e.type === 'human').length === 1);
  await post('/api/human', { ok: true });
  await waitFor('human-done');
  const fin = await waitFor('finished');
  await waitFor('end');
  if (process.env.DEBUG_EVENTS) console.log(events.filter((e) => /say|stderr|error|tool/.test(e.type)).map((e) => JSON.stringify(e).slice(0, 400)).join('\n'));
  const byId = Object.fromEntries(fin.results.cases.map((c: any) => [c.id, c]));
  const ids = Object.keys(byId).sort();
  const c1 = byId[ids[0]], c2 = byId[ids[1]];
  check('case IDs are TC{YYMMDD}-{Name}', ids.length === 2 && ids.every((x) => /^TC\d{6}-[A-Za-z0-9]+$/.test(x)) && ids.includes(`TC${todayYmd}-LoginWelcome`), ids.join(','));
  check('result files named by case ID', ids.every((x) => fs.existsSync(path.join(ROOT, 'results', fin.runId, 'cases', `${x}.json`))));
  check('login case PASS (real password reached the app via secrets)', c1?.status === 'PASS' && /Welcome/.test(c1.checks[0].actual), JSON.stringify(c1?.checks));
  check('vague case NEEDS_CLARIFICATION', c2?.status === 'NEEDS_CLARIFICATION', c2?.status);
  check('human step recorded', c1?.steps?.some((s: any) => s.outcome === 'human'));
  check('agent kept its session across the pause (waited, not restarted)', events.some((e) => e.type === 'say' && /wait answered done after [2-9]/.test(e.text)), JSON.stringify(events.filter((e) => e.type === 'say')));
  const shot = c1?.evidence?.find((e: string) => e.endsWith('final.png'));
  const rel = shot ? String(shot).split('/').slice(1).join('/') : '';
  const img = shot ? await fetch(`${CONSOLE}/results/${rel}`) : undefined;
  check('screenshot served to the page', img?.status === 200 && img.headers.get('content-type') === 'image/png', `${shot} ${img?.status}`);

  const blob = JSON.stringify(events);
  const grep = (dir: string): string[] => fs.existsSync(dir) ? fs.readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((d) => d.isFile() && !/\.(png|jpe?g)$/.test(d.name)).map((d) => path.join(d.parentPath, d.name))
    .filter((f) => fs.readFileSync(f, 'utf8').includes(PASS)) : [];
  check('password never in events', !blob.includes(PASS));
  check('password never in results, cases or env file', [...grep(resultsDir), ...grep(casesDir)].length === 0 && !fs.readFileSync(consoleEnvFile, 'utf8').includes(PASS), [...grep(resultsDir), ...grep(casesDir)].join(','));
  check('password not left in process env / secrets file', !fs.existsSync(path.join(ROOT, '.auth', 'console-secrets.env')) || !fs.readFileSync(path.join(ROOT, '.auth', 'console-secrets.env'), 'utf8').includes(PASS));
  check('status idle after run', (await j('/api/status')).body.run?.state === 'done');

  // stop button
  const r2 = await post('/api/run', { url: `http://127.0.0.1:${APP_PORT}`, username: USER, password: PASS, casesText: 'again', caseName: 'login check!', clientDate: todayYmd });
  for (let i = 0; i < 60 && (await j('/api/status')).body.run?.state !== 'waiting-human'; i++) await new Promise((r) => setTimeout(r, 1000));
  await post('/api/stop', {});
  await new Promise((r) => setTimeout(r, 1500));
  const st2 = (await j('/api/status')).body;
  const named = fs.readdirSync(casesDir, { recursive: true }).map(String).filter((f) => f.includes('LoginCheck'));
  check('optional name used: TC{YYMMDD}-LoginCheck-01/-02', named.some((f) => f.endsWith('TC261221-LoginCheck-01.md')) && named.some((f) => f.endsWith('TC261221-LoginCheck-02.md')), named.join(','));
  if (st2.run?.runId) runIds.push(st2.run.runId);
  check('stop ends a run', r2.status === 200 && st2.run?.state === 'stopped');
  reader.cancel().catch(() => {});

  // the page itself: loads without script errors, shows the last run, renders results
  const b = await chromium.launch();
  const pg = await b.newPage();
  const errs: string[] = [];
  pg.on('pageerror', (e) => errs.push(e.message));
  await pg.goto(CONSOLE + '/');
  await pg.getByRole('button', { name: 'Saved environment' }).click();
  const envOpts = await pg.locator('#env option').count();
  await pg.getByRole('button', { name: 'Existing cases' }).click();
  check('page: no script errors, tabs and environment list work', !errs.length && envOpts > 0 && await pg.locator('#suite').isVisible(), errs.join('; '));
  await b.close();
} catch (e) {
  check("console run", false, (e as Error).message + "\n--- server log ---\n" + serverLog.slice(-3000));
} finally {
  server.kill('SIGTERM');
  app.close();
  await new Promise((r) => setTimeout(r, 1500));
  fs.rmSync(resultsDir, { recursive: true, force: true });
  for (const id of new Set(runIds)) fs.rmSync(path.join(ROOT, 'results', id), { recursive: true, force: true });
  fs.rmSync(casesDir, { recursive: true, force: true });
}
console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
