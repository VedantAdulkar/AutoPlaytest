/**
 * Create / refresh saved browser sessions so the model never sees credentials.
 *
 *   npm run auth:setup -- --env uat --role primary
 *   npm run auth:setup -- --env uat --all          (every role)
 *   npm run auth:setup -- --env uat --all --if-needed   (skip fresh sessions)
 *   npm run auth:setup -- --env uat --status       (show session state only)
 *   add --headed to watch a form login
 *
 * Output: .auth/<env>-<role>.json (git-ignored). Passwords are read from .env
 * inside this process only and are never printed; errors are masked.
 */
import fs from 'node:fs';
import readline from 'node:readline/promises';
import { chromium, type Page } from '@playwright/test';
import { ConfigError, assertRunAllowed, loadDotenv, makeMasker, parseArgs, readCredential, resolveEnvironment, storageStatePath, PATHS } from '../core/index.js';
import type { ResolvedEnvironment } from '../core/env-schema.js';
import { sessionStatus } from './session.js';
import { launchOptions } from '../core/browser.js';
import { defaultPassword, defaultSubmit, defaultUsername, firstVisible, locate } from './locate.js';

const args = parseArgs();
loadDotenv();
const mask = makeMasker();

async function formLogin(env: ResolvedEnvironment, role: string, headed: boolean) {
  const { username, password } = readCredential(env, role);
  const f = env.auth.form ?? {};
  const t = env.timeouts;
  const browser = await chromium.launch(launchOptions({ headless: !headed }));
  try {
    const context = await browser.newContext();
    const page = await context.newPage();
    page.setDefaultTimeout(t.element);
    const loginUrl = env.baseUrl + env.loginPath;
    await page.goto(loginUrl, { timeout: t.navigation, waitUntil: 'domcontentloaded' });

    const user = f.username ? locate(page, f.username) : await firstVisible(defaultUsername(page), t.element);
    await user.fill(username);

    let pass = f.password ? locate(page, f.password) : null;
    if (!pass) {
      // Two-step logins (username → Next → password) are handled by clicking submit once.
      const visible = await defaultPassword(page)[0].first().isVisible().catch(() => false);
      if (!visible) await (f.submit ? locate(page, f.submit) : await firstVisible(defaultSubmit(page), t.element)).click();
      pass = await firstVisible(defaultPassword(page), t.element);
    }
    await pass.fill(password);
    const submit = f.submit ? locate(page, f.submit) : await firstVisible(defaultSubmit(page), t.element);
    await submit.click();

    await waitForLoggedIn(page, env);
    await context.storageState({ path: storageStatePath(env.key, role) });
  } finally {
    await browser.close();
  }
}

async function waitForLoggedIn(page: Page, env: ResolvedEnvironment) {
  const t = env.timeouts.slowLoad;
  const success = env.auth.form?.successUrl;
  if (success) {
    await page.waitForURL((u) => u.toString().includes(success), { timeout: t });
    return;
  }
  // Without successUrl: logged in = password field gone and URL no longer the login path.
  const loginPath = new URL(env.baseUrl + env.loginPath).pathname;
  await page.waitForFunction(
    (lp) => !document.querySelector('input[type="password"]') && location.pathname !== lp,
    loginPath,
    { timeout: t },
  ).catch(() => {
    throw new Error(
      `Login did not complete within ${t}ms (still on login page or password field visible). ` +
        'Check credentials in .env, or set auth.form.successUrl / selectors in environments.yaml.',
    );
  });
}

async function manualLogin(env: ResolvedEnvironment, role: string) {
  const browser = await chromium.launch(launchOptions({ headless: false, args: ['--start-maximized'] }));
  try {
    const context = await browser.newContext({ viewport: null });
    const page = await context.newPage();
    await page.goto(env.baseUrl + env.loginPath, { timeout: env.timeouts.navigation });
    console.log(`\nA browser window is open for ${env.key} / role "${role}".`);
    console.log('Log in by hand (OTP / SSO / captcha). When you see the app home page, come back here.');
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    await rl.question('Press Enter to save the session (Ctrl+C to cancel)... ');
    rl.close();
    await context.storageState({ path: storageStatePath(env.key, role) });
  } finally {
    await browser.close();
  }
}

async function main() {
  const env = resolveEnvironment(args.str('env'));
  const roles = args.has('all') ? Object.keys(env.auth.users) : [args.str('role') ?? 'primary'];

  if (args.has('status')) {
    for (const r of Object.keys(env.auth.users)) {
      const s = sessionStatus(env, r);
      console.log(`${env.key}/${r}: ${s.state}${s.ageHours !== undefined ? ` (${s.ageHours.toFixed(1)}h old)` : ''}`);
    }
    return;
  }
  if (env.auth.type === 'none') {
    console.log(`${env.key}: auth.type is none, nothing to do.`);
    return;
  }
  assertRunAllowed(env, { confirmProduction: args.has('confirm-production') });
  fs.mkdirSync(PATHS.authDir, { recursive: true });

  let failed = 0;
  for (const role of roles) {
    if (!env.auth.users[role]) throw new ConfigError(`Unknown role "${role}" for ${env.key}. Roles: ${Object.keys(env.auth.users).join(', ')}`);
    const before = sessionStatus(env, role);
    if (args.has('if-needed') && before.state === 'fresh') {
      console.log(`${env.key}/${role}: session fresh, skipped`);
      continue;
    }
    try {
      if (env.auth.type === 'form') await formLogin(env, role, args.has('headed'));
      else if (env.auth.type === 'manual-sso') await manualLogin(env, role);
      else if (env.auth.type === 'storage-state') {
        if (before.state !== 'fresh') {
          throw new Error(`Expected a session file at ${before.path} (state: ${before.state}). Place an exported Playwright storage state there.`);
        }
      }
      console.log(`${env.key}/${role}: session saved -> ${storageStatePath(env.key, role)}`);
    } catch (e) {
      failed++;
      console.error(`${env.key}/${role}: FAILED - ${mask((e as Error).message.split('\n')[0])}`);
    }
  }
  if (failed) process.exit(4);
}

main().catch((e) => {
  console.error(mask((e as Error).message));
  process.exit(e instanceof ConfigError ? 2 : 1);
});
