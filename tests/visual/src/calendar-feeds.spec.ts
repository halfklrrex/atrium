import type { Page, Route } from '@playwright/test';
import { appReady, expect, shoot, test } from './fixtures';
import { seedCalendarFeeds } from './seed';

/**
 * Calendar feeds (CAL-1 PR 4): the Settings > Account card, the New feed dialog, the link shown
 * once and the "not available yet" state. The `manageCalendarFeed` callable is switched off in
 * production and its secret URL must never come from a real server in a screenshot, so its HTTP
 * calls are answered here with Playwright route interception. The feed list itself is real data,
 * seeded into the emulator. Chromium only; the phone width is a resized viewport (390x844).
 */

const FEED_URL = 'https://atrium-workboards.web.app/api/calendar/feedDemo.exampleSecretNotReal.ics';

type Mode = 'create' | 'unavailable';

const CORS = (origin: string) => ({
  'access-control-allow-origin': origin,
  'access-control-allow-headers': '*',
  'access-control-allow-methods': 'POST, OPTIONS',
});

/** Answers `manageCalendarFeed` like the server would; everything else goes to the emulator. */
async function stubManageCalendarFeed(page: Page, mode: Mode) {
  await page.route(/\/manageCalendarFeed$/, async (route: Route) => {
    const request = route.request();
    const headers = CORS(request.headers()['origin'] ?? '*');
    if (request.method() === 'OPTIONS') {
      await route.fulfill({ status: 204, headers });
      return;
    }
    if (mode === 'unavailable') {
      await route.fulfill({
        status: 400,
        headers,
        contentType: 'application/json',
        body: JSON.stringify({
          error: {
            status: 'FAILED_PRECONDITION',
            message: 'Calendar feeds are not switched on for this site yet.',
            details: { reason: 'kill-switch' },
          },
        }),
      });
      return;
    }
    await route.fulfill({
      status: 200,
      headers,
      contentType: 'application/json',
      body: JSON.stringify({
        result: {
          feedId: 'feedDemo',
          url: FEED_URL,
          webcalUrl: FEED_URL.replace(/^https:/, 'webcal:'),
        },
      }),
    });
  });
}

async function openAccount(page: Page) {
  // Deterministic whatever the browser build offers: hide the push API.
  await page.addInitScript(() => {
    Reflect.deleteProperty(window, 'PushManager');
  });
  await page.goto('/settings/account');
  await appReady(page);
  const card = page.getByRole('region', { name: 'Calendar feeds' });
  await expect(card).toBeVisible();
  await card.scrollIntoViewIfNeeded();
  return card;
}

const SIZES = {
  desktop: null,
  phone: { width: 390, height: 844 },
} as const;

for (const theme of ['light', 'dark'] as const) {
  for (const [size, viewport] of Object.entries(SIZES)) {
    test.describe(`calendar feeds, ${size}, ${theme} theme`, () => {
      test.use({ theme });
      test.beforeEach(async ({ page }) => {
        if (viewport) await page.setViewportSize(viewport);
      });

      test('card: empty', async ({ page }) => {
        const card = await openAccount(page);
        await expect(card.getByText(/No calendar feeds/)).toBeVisible();
        await shoot(page, `calendar-feeds-empty-${size}-${theme}`);
      });

      test('card: several feeds, one paused', async ({ page }) => {
        await seedCalendarFeeds();
        const card = await openAccount(page);
        await expect(card.getByRole('listitem')).toHaveCount(4);
        await expect(card.getByText('Paused', { exact: true })).toBeVisible();
        await shoot(page, `calendar-feeds-list-${size}-${theme}`);
      });

      test('new feed dialog: one board', async ({ page }) => {
        await stubManageCalendarFeed(page, 'create');
        const card = await openAccount(page);
        await card.getByRole('button', { name: 'New feed', exact: true }).click();
        const dialog = page.getByRole('dialog', { name: 'New calendar feed' });
        await expect(dialog).toBeVisible();
        await dialog.getByText('One board', { exact: true }).click();
        await expect(dialog.getByRole('radio', { name: 'One board' })).toBeChecked();
        await expect(dialog.getByLabel('Board', { exact: true })).toBeVisible();
        await shoot(page, `calendar-feeds-dialog-${size}-${theme}`);
      });

      test('link shown once', async ({ page }) => {
        await stubManageCalendarFeed(page, 'create');
        const card = await openAccount(page);
        await card.getByRole('button', { name: 'New feed', exact: true }).click();
        const dialog = page.getByRole('dialog', { name: 'New calendar feed' });
        await dialog.getByRole('button', { name: 'Create feed' }).click();
        const link = page.getByRole('dialog', { name: 'Your feed is ready' });
        await expect(link.getByLabel('Feed link')).toHaveValue(FEED_URL);
        await shoot(page, `calendar-feeds-link-${size}-${theme}`);
      });

      test('not available yet (the switch is off)', async ({ page }) => {
        await stubManageCalendarFeed(page, 'unavailable');
        const card = await openAccount(page);
        await card.getByRole('button', { name: 'New feed', exact: true }).click();
        const dialog = page.getByRole('dialog', { name: 'New calendar feed' });
        await dialog.getByRole('button', { name: 'Create feed' }).click();
        const notice = page.getByRole('dialog', { name: 'Calendar feeds' });
        await expect(notice.getByText('Calendar feeds are not available yet.')).toBeVisible();
        await shoot(page, `calendar-feeds-unavailable-${size}-${theme}`);
      });
    });
  }
}
