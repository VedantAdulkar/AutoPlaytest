import type { LaunchOptions } from '@playwright/test';

/**
 * Browser choice for scripts. Default: Playwright's bundled Chromium.
 * Set UI_BROWSER_CHANNEL=msedge or chrome in .env to use an installed browser
 * (handy on corporate machines where the Playwright download is blocked).
 */
export function launchOptions(extra: LaunchOptions = {}): LaunchOptions {
  const channel = process.env.UI_BROWSER_CHANNEL || undefined;
  return { ...(channel ? { channel } : {}), ...extra };
}
