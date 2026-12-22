/**
 * Phase 1 self-test. Runs the real CLIs against temporary configs and a local
 * login page, then checks results. No network needed except a local browser.
 *   npm run selftest:phase1
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { spawn, spawnSync } from 'node:child_process';
import { ROOT } from '../core/paths.js';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'uta-p1-'));
const SECRET_PASS = 'S3cr3t-Pa55-xyz';
let passed = 0;
let failed = 0;
const check = (name: string, ok: boolean, detail = '') => {
  ok ? passed++ : failed++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${!ok && detail ? `\n      ${detail.replace(/\n/g, '\n      ')}` : ''}`);
};

async function run(script: string, args: string[], files: { yaml: string; env?: string }) {
  const yamlPath = path.join(tmp, `env-${Math.random().toString(36).slice(2)}.yaml`);
  fs.writeFileSync(yamlPath, files.yaml);
  const envPath = path.join(tmp, '.env');
  fs.writeFileSync(envPath, files.env ?? '');
  // async spawn: the local login server lives in this process and must keep serving
  const child = spawn(process.execPath, ['--import', 'tsx', path.join(ROOT, script), ...args], {
    cwd: ROOT,
    env: {
      ...process.env,
      UI_ENVIRONMENTS_FILE: yamlPath,
      UI_DOTENV_FILE: envPath,
      UI_ENV_EXAMPLE_FILE: path.join(tmp, '.env.example'),
      UI_AUTH_DIR: path.join(tmp, 'auth'),
    },
  });
  let out = '';
  child.stdout.on('data', (d) => (out += d));
  child.stderr.on('data', (d) => (out += d));
  return new Promise<{ code: number | null; out: string }>((resolve) => child.on('close', (code) => resolve({ code, out })));
}

// --- local login app: /login form -> /dashboard with session cookie ---
const server = http.createServer((req, res) => {
  if (req.method === 'GET' && req.url === '/login') {
    res.setHeader('content-type', 'text/html');
    return res.end(`<form method="post" action="/login">
      <label>User ID <input name="u"></label>
      <label>Password <input name="p" type="password"></label>
      <button type="submit">Login</button></form>`);
  }
  if (req.method === 'POST' && req.url === '/login') {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      const q = new URLSearchParams(body);
      if (q.get('u') === 'tester1' && q.get('p') === SECRET_PASS) {
        res.writeHead(302, { 'set-cookie': 'sid=abc123; Path=/; HttpOnly', location: '/dashboard' });
      } else res.writeHead(302, { location: '/login' });
      res.end();
    });
    return;
  }
  if (req.url === '/dashboard') {
    const ok = /sid=abc123/.test(req.headers.cookie ?? '');
    res.writeHead(ok ? 200 : 302, ok ? { 'content-type': 'text/html' } : { location: '/login' });
    return res.end(ok ? '<h1>Welcome</h1>' : '');
  }
  res.writeHead(404).end();
});

const yamlFor = (port: number, extra = '') => `defaultEnv: local
environments:
  local:
    name: Local login app
    baseUrl: http://127.0.0.1:${port}/
    loginPath: /login
    auth:
      type: form
      users:
        primary: { usernameVar: LOCAL_PRIMARY_USER, passwordVar: LOCAL_PRIMARY_PASS }
${extra}
    allowMutations: true
    isProduction: false
    timeouts: { navigation: 10000, element: 5000, slowLoad: 10000 }
  prod:
    name: Prod
    baseUrl: http://127.0.0.1:${port}
    auth: { type: form, users: { primary: { usernameVar: LOCAL_PRIMARY_USER, passwordVar: LOCAL_PRIMARY_PASS } } }
    isProduction: true
`;

async function main() {
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const port = (server.address() as { port: number }).port;
  const goodEnv = `LOCAL_PRIMARY_USER=tester1\nLOCAL_PRIMARY_PASS=${SECRET_PASS}\n`;

  // 1. real project config is valid
  const real = spawnSync(process.execPath, ['--import', 'tsx', 'src/cli/env-check.ts', '--env', 'demo'], { cwd: ROOT, encoding: 'utf8' });
  check('config/environments.yaml is valid (demo env)', real.status === 0, real.stdout + real.stderr);

  // 2. validation errors are clear
  let r = await run('src/cli/env-check.ts', [], { yaml: 'defaultEnv: nope\nenvironments:\n  a:\n    name: A\n    baseUrl: not-a-url\n    auth: { type: form, users: {} }\n' });
  check('bad URL reported', r.code === 2 && /baseUrl: must be a full http\(s\) URL/.test(r.out), r.out);
  check('unknown defaultEnv reported', /defaultEnv "nope" is not defined/.test(r.out), r.out);
  check('form auth without users reported', /needs at least one user role/.test(r.out), r.out);
  r = await run('src/cli/env-check.ts', [], { yaml: yamlFor(port).replace('LOCAL_PRIMARY_PASS }', 'local_pass }') });
  check('lower-case var name rejected', r.code === 2 && /UPPER_SNAKE_CASE/.test(r.out), r.out);
  r = await run('src/cli/env-check.ts', ['--env', 'missing'], { yaml: yamlFor(port), env: goodEnv });
  check('unknown --env reported', r.code === 2 && /Unknown environment "missing"/.test(r.out), r.out);
  r = await run('src/auth/setup.ts', ['--env', 'local', '--role', 'admin'], { yaml: yamlFor(port), env: goodEnv });
  check('unknown role reported', r.code === 2 && /Unknown role "admin".*primary/.test(r.out), r.out);

  // 3. missing .env vars: names only
  r = await run('src/cli/env-check.ts', ['--env', 'local'], { yaml: yamlFor(port), env: 'LOCAL_PRIMARY_USER=tester1\n' });
  check('missing var named, exit 3', r.code === 3 && /MISSING in \.env: LOCAL_PRIMARY_PASS/.test(r.out), r.out);

  // 4. .env.example has names, no values
  r = await run('src/cli/env-example.ts', [], { yaml: yamlFor(port), env: goodEnv });
  const ex = fs.readFileSync(path.join(tmp, '.env.example'), 'utf8');
  check('.env.example lists names only', /^LOCAL_PRIMARY_PASS=$/m.test(ex) && !ex.includes(SECRET_PASS) && !ex.includes('tester1'), ex);

  // 5. form login saves a session; no secret in output or state file
  r = await run('src/auth/setup.ts', ['--env', 'local', '--role', 'primary'], { yaml: yamlFor(port), env: goodEnv });
  const state = path.join(tmp, 'auth', 'local-primary.json');
  const stateText = fs.existsSync(state) ? fs.readFileSync(state, 'utf8') : '';
  check('form login (auto-detected fields) saves storage state', r.code === 0 && /"sid"/.test(stateText), r.out);
  check('password not in output or state file', !r.out.includes(SECRET_PASS) && !stateText.includes(SECRET_PASS));

  r = await run('src/auth/setup.ts', ['--env', 'local', '--status'], { yaml: yamlFor(port), env: goodEnv });
  check('--status shows fresh session', /local\/primary: fresh/.test(r.out), r.out);
  r = await run('src/auth/setup.ts', ['--env', 'local', '--all', '--if-needed'], { yaml: yamlFor(port), env: goodEnv });
  check('--if-needed skips fresh session', /session fresh, skipped/.test(r.out), r.out);

  // 6. configured selectors + successUrl
  const sel = '      form: { username: "label=User ID", password: "#nope", submit: "role=button[name=Login]", successUrl: "/dashboard" }';
  r = await run('src/auth/setup.ts', ['--env', 'local'], { yaml: yamlFor(port, sel.replace('"#nope"', '"input[name=p]"')), env: goodEnv });
  check('form login with configured selectors', r.code === 0, r.out);

  // 7. wrong password fails cleanly, masked
  r = await run('src/auth/setup.ts', ['--env', 'local'], { yaml: yamlFor(port), env: `LOCAL_PRIMARY_USER=tester1\nLOCAL_PRIMARY_PASS=wrong-pass-999\n` });
  check('wrong password fails with exit 4', r.code === 4 && /Login did not complete/.test(r.out), r.out);
  check('wrong password value not printed', !r.out.includes('wrong-pass-999'), r.out);

  // 8. production guard
  r = await run('src/auth/setup.ts', ['--env', 'prod'], { yaml: yamlFor(port), env: goodEnv });
  check('production run refused without --confirm-production', r.code === 2 && /isProduction: true/.test(r.out), r.out);

  // 9. env:list never shows values
  r = await run('src/cli/env-list.ts', [], { yaml: yamlFor(port), env: goodEnv });
  check('env:list shows envs without secrets', /local/.test(r.out) && !r.out.includes(SECRET_PASS) && !r.out.includes('tester1'), r.out);

  server.close();
  fs.rmSync(tmp, { recursive: true, force: true });
  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
}
main().catch((e) => {
  console.error(e);
  server.close();
  process.exit(1);
});
