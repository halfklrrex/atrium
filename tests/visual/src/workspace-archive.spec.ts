import type { Page, Route } from '@playwright/test';
import { appReady, expect, shoot, test } from './fixtures';
import { IDS, createArchivedWorkspaces } from './seed';

/**
 * Archive workspaces (WS-archive-1): the menu entries, the confirm dialog and its error state, the
 * toast, the Archived section, and an archived workspace opened by link. `setWorkspaceArchived` and
 * `deleteWorkspace` are answered with Playwright route interception (like the deletion screens), so
 * nothing destructive reaches the emulator. Chromium only; the phone is a resized viewport.
 */

type Mode = 'ok' | 'fail';

async function stubCallables(page: Page, mode: Mode) {
  const handler = async (route: Route) => {
    const request = route.request();
    const origin = request.headers()['origin'] ?? '*';
    const headers = {
      'access-control-allow-origin': origin,
      'access-control-allow-headers': '*',
      'access-control-allow-methods': 'POST, OPTIONS',
    };
    if (request.method() === 'OPTIONS') {
      await route.fulfill({ status: 204, headers });
      return;
    }
    const isDelete = request.url().endsWith('/deleteWorkspace');
    if (isDelete || mode === 'fail') {
      await route.fulfill({
        status: isDelete ? 503 : 500,
        headers,
        contentType: 'application/json',
        body: JSON.stringify({
          error: isDelete
            ? {
                status: 'UNAVAILABLE',
                message: 'Deleting is not available yet.',
                details: { reason: 'kill-switch' },
              }
            : { status: 'INTERNAL', message: 'internal' },
        }),
      });
      return;
    }
    await route.fulfill({
      status: 200,
      headers,
      contentType: 'application/json',
      body: JSON.stringify({ result: { ok: true, archived: true } }),
    });
  };
  await page.route(/\/(setWorkspaceArchived|deleteWorkspace)$/, handler);
}

const SIZES = {
  desktop: null,
  phone: { width: 390, height: 844 },
} as const;

async function openWorkspaceMenu(page: Page) {
  await page.goto(`/workspaces/${IDS.personalWorkspace}`);
  await appReady(page);
  await page.getByRole('main').getByRole('button', { name: 'Workspace options' }).click();
  await expect(page.getByRole('menuitem', { name: 'Archive workspace' })).toBeVisible();
}

async function chooseItem(page: Page, name: string) {
  // Vibe menu items only react once the pointer has settled on them.
  const item = page.getByRole('menuitem', { name });
  await item.hover();
  await item.click({ delay: 100 });
}

for (const theme of ['light', 'dark'] as const) {
  for (const [size, viewport] of Object.entries(SIZES)) {
    test.describe(`archive workspaces, ${size}, ${theme} theme`, () => {
      test.use({ theme });
      test.beforeEach(async ({ page }) => {
        if (viewport) await page.setViewportSize(viewport);
      });

      test('workspace menu', async ({ page }) => {
        await openWorkspaceMenu(page);
        await expect(page.getByRole('menuitem', { name: 'Delete workspace' })).toBeVisible();
        await shoot(page, `ws-archive-menu-${size}-${theme}`);
      });

      test('archive confirm', async ({ page }) => {
        await stubCallables(page, 'ok');
        await openWorkspaceMenu(page);
        await chooseItem(page, 'Archive workspace');
        await expect(page.getByRole('dialog', { name: /^Archive / })).toBeVisible();
        await shoot(page, `ws-archive-confirm-${size}-${theme}`);
      });

      test('archive confirm, error', async ({ page }) => {
        await stubCallables(page, 'fail');
        await openWorkspaceMenu(page);
        await chooseItem(page, 'Archive workspace');
        const dialog = page.getByRole('dialog', { name: /^Archive / });
        await dialog.getByRole('button', { name: 'Archive', exact: true }).click();
        await expect(dialog.getByText("Couldn't archive this workspace. Try again.")).toBeVisible();
        await shoot(page, `ws-archive-confirm-error-${size}-${theme}`);
      });

      test('delete from the menu (the switch is off)', async ({ page }) => {
        await stubCallables(page, 'ok');
        await openWorkspaceMenu(page);
        await chooseItem(page, 'Delete workspace');
        const dialog = page.getByRole('dialog', { name: /^Delete / });
        // The personal workspace's name comes from the bootstrap, so read it off the dialog title.
        const title = (await dialog.getByRole('heading').first().textContent()) ?? '';
        await dialog
          .getByLabel('Type the workspace name to confirm')
          .fill(title.replace(/^Delete /, '').replace(/\?$/, ''));
        await dialog.getByRole('button', { name: 'Delete workspace' }).click();
        await expect(dialog.getByText(/not available yet/)).toBeVisible();
        await shoot(page, `ws-archive-delete-unavailable-${size}-${theme}`);
      });

      test('after archiving: toast with Undo', async ({ page }) => {
        await stubCallables(page, 'ok');
        await openWorkspaceMenu(page);
        await chooseItem(page, 'Archive workspace');
        await page
          .getByRole('dialog', { name: /^Archive / })
          .getByRole('button', { name: 'Archive', exact: true })
          .click();
        await expect(page.getByRole('button', { name: 'Undo' })).toBeVisible();
        await expect(page.getByRole('heading', { name: 'All workspaces' })).toBeVisible();
        await shoot(page, `ws-archive-toast-${size}-${theme}`);
      });

      test('Archived section: empty', async ({ page }) => {
        await page.goto('/workspaces');
        await appReady(page);
        await expect(page.getByText('Nothing is archived.')).toBeVisible();
        await shoot(page, `ws-archive-section-empty-${size}-${theme}`);
      });

      test('Archived section: rows', async ({ page }) => {
        await createArchivedWorkspaces();
        await page.goto('/workspaces');
        await appReady(page);
        await expect(page.getByRole('link', { name: 'Old Garden Project' })).toBeVisible();
        await expect(page.getByRole('button', { name: 'Restore' })).toHaveCount(1);
        await shoot(page, `ws-archive-section-${size}-${theme}`);
      });

      test('archived workspace opened by link (owner)', async ({ page }) => {
        await createArchivedWorkspaces();
        await page.goto(`/workspaces/${IDS.archivedOwned}`);
        await appReady(page);
        await expect(page.getByText('This workspace is archived and read-only.')).toBeVisible();
        await expect(page.getByRole('button', { name: 'Restore' })).toBeVisible();
        await shoot(page, `ws-archive-banner-${size}-${theme}`);
      });

      test('archived workspace opened by link (member, no Restore)', async ({ page }) => {
        await createArchivedWorkspaces();
        await page.goto(`/workspaces/${IDS.archivedShared}`);
        await appReady(page);
        await expect(page.getByText('This workspace is archived and read-only.')).toBeVisible();
        await expect(page.getByRole('button', { name: 'Restore' })).toHaveCount(0);
        await shoot(page, `ws-archive-banner-member-${size}-${theme}`);
      });

      test('archived workspace: menu', async ({ page }) => {
        await createArchivedWorkspaces();
        await page.goto(`/workspaces/${IDS.archivedOwned}`);
        await appReady(page);
        await page.getByRole('main').getByRole('button', { name: 'Workspace options' }).click();
        await expect(page.getByRole('menuitem', { name: 'Restore workspace' })).toBeVisible();
        await shoot(page, `ws-archive-banner-menu-${size}-${theme}`);
      });
    });
  }
}
