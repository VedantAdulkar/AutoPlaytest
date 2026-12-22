import type { Locator, Page } from '@playwright/test';

/**
 * Resolve a selector string from environments.yaml (auth.form.*):
 *   label=User ID            -> getByLabel
 *   placeholder=Email        -> getByPlaceholder
 *   testid=login-btn         -> getByTestId
 *   role=button[name=Login]  -> getByRole
 *   anything else            -> page.locator (CSS)
 */
export function locate(page: Page, sel: string): Locator {
  const m = sel.match(/^(label|placeholder|testid|role)=(.*)$/s);
  if (!m) return page.locator(sel);
  const [, kind, rest] = m;
  if (kind === 'label') return page.getByLabel(rest, { exact: false });
  if (kind === 'placeholder') return page.getByPlaceholder(rest);
  if (kind === 'testid') return page.getByTestId(rest);
  const r = rest.match(/^([a-z]+)(?:\[name=["']?(.*?)["']?\])?$/);
  if (!r) throw new Error(`Bad role selector "${sel}" (use role=button[name=Login])`);
  return page.getByRole(r[1] as Parameters<Page['getByRole']>[0], r[2] ? { name: r[2] } : {});
}

/** Generic fallbacks when no selectors are configured. First visible match wins. */
export async function firstVisible(cands: Locator[], timeoutMs: number): Promise<Locator> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    for (const c of cands) {
      const f = c.first();
      if (await f.isVisible().catch(() => false)) return f;
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error('no matching visible element');
}

export const defaultUsername = (page: Page) => [
  page.getByLabel(/user ?name|user ?id|login ?id|email|e-mail/i),
  page.getByPlaceholder(/user ?name|user ?id|login ?id|email|e-mail/i),
  page.locator('input[autocomplete="username"]'),
  page.locator('input[type="email"]'),
  page.locator('form input[type="text"]'),
];
export const defaultPassword = (page: Page) => [page.locator('input[type="password"]')];
export const defaultSubmit = (page: Page) => [
  page.getByRole('button', { name: /^\s*(log ?in|sign ?in|submit|continue|next)\s*$/i }),
  page.locator('button[type="submit"], input[type="submit"]'),
];
