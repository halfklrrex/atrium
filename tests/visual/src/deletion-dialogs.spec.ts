import type { Page, Route } from '@playwright/test';
import { appReady, expect, shoot, test } from './fixtures';
import { IDS } from './seed';

/**
 * Account and workspace deletion dialogs (GDPR-2 G2, PR 6). The deletion callables are switched off
 * in production and need a second account, so their HTTP calls are answered here with Playwright
 * route interception: `deleteAccount` (plan and start) and `deleteWorkspace`. Nothing destructive
 * ever reaches the emulator. Chromium only; the phone width is a resized viewport (390x844).
 */

const PLAN = {
  ownedShared: [
    {
      workspaceId: 'wsFamilyDemo',
      name: 'Family',
      icon: 'F',
      color: '#00c875',
      boardCount: 6,
      otherMembers: [
        { uid: 'u-kim', displayName: 'Kim Lee', email: 'kim.lee@example.com', role: 'admin' },
        {
          uid: 'u-sam',
          displayName: 'Sam Rivera',
          email: 'sam.rivera@example.com',
          role: 'member',
        },
      ],
    },
    {
      // Its only other member is blocked or pending: the server leaves them out, so nobody can be
      // the new owner and only "Delete it" is offered.
      workspaceId: 'wsClubDemo',
      name: 'Book club',
      icon: 'B',
      color: '#a25ddc',
      boardCount: 1,
      otherMembers: [],
    },
  ],
  ownedSolo: [{ workspaceId: 'wsSoloDemo', name: 'Scratchpad' }],
  memberOfCount: 2,
  isLastSiteAdmin: false,
};

type Mode = 'plan' | 'recent-sign-in' | 'unavailable' | 'workspace';

const CORS = (origin: string) => ({
  'access-control-allow-origin': origin,
  'access-control-allow-headers': '*',
  'access-control-allow-methods': 'POST, OPTIONS',
});

/** Answers the deletion callables like the server would; everything else goes to the emulator. */
async function stubDeletionCallables(page: Page, mode: Mode) {
  const handler = async (route: Route) => {
    const request = route.request();
    const origin = request.headers()['origin'] ?? '*';
    const headers = CORS(origin);
    if (request.method() === 'OPTIONS') {
      await route.fulfill({ status: 204, headers });
      return;
    }
    const error = (status: number, code: string, message: string, reason: string) =>
      route.fulfill({
        status,
        headers,
        contentType: 'application/json',
        body: JSON.stringify({ error: { status: code, message, details: { reason } } }),
      });
    if (mode === 'unavailable') {
      await error(503, 'UNAVAILABLE', 'Account deletion is not available yet.', 'kill-switch');
      return;
    }
    const body = JSON.parse(request.postData() ?? '{}') as { data?: { action?: string } };
    if (body.data?.action === 'start') {
      await error(
        400,
        'FAILED_PRECONDITION',
        'Confirm that it is you to continue.',
        'recent-sign-in',
      );
      return;
    }
    await route.fulfill({
      status: 200,
      headers,
      contentType: 'application/json',
      body: JSON.stringify({ result: PLAN }),
    });
  };
  await page.route(/\/deleteAccount$/, handler);
  await page.route(/\/deleteWorkspace$/, handler);
}

async function openPrivacy(page: Page) {
  // Deterministic whatever the browser build offers: hide the push API.
  await page.addInitScript(() => {
    Reflect.deleteProperty(window, 'PushManager');
  });
  await page.goto('/settings/privacy');
  await appReady(page);
  await expect(page.getByRole('heading', { name: 'Danger zone' })).toBeVisible();
}

async function openAccountDialog(page: Page) {
  await page.getByRole('button', { name: 'Delete my account' }).click();
  return page.getByRole('dialog');
}

const SIZES = {
  desktop: null,
  phone: { width: 390, height: 844 },
} as const;

for (const theme of ['light', 'dark'] as const) {
  for (const [size, viewport] of Object.entries(SIZES)) {
    test.describe(`delete account and workspace, ${size}, ${theme} theme`, () => {
      test.use({ theme });
      test.beforeEach(async ({ page }) => {
        if (viewport) await page.setViewportSize(viewport);
      });

      test('step 1: warning', async ({ page }) => {
        await stubDeletionCallables(page, 'plan');
        await openPrivacy(page);
        const dialog = await openAccountDialog(page);
        await expect(dialog.getByText('Step 1 of 3')).toBeVisible();
        await shoot(page, `deletion-step1-${size}-${theme}`);
      });

      test('step 2: workspaces, one with no possible new owner, one solo', async ({ page }) => {
        await stubDeletionCallables(page, 'plan');
        await openPrivacy(page);
        const dialog = await openAccountDialog(page);
        await dialog.getByRole('button', { name: 'Continue' }).click();
        await dialog
          .getByRole('listitem', { name: 'Family' })
          .getByRole('button', { name: 'Transfer to' })
          .click();
        await expect(dialog.getByLabel('New owner')).toBeVisible();
        await expect(dialog.getByRole('listitem', { name: 'Book club' })).toBeVisible();
        await shoot(page, `deletion-step2-${size}-${theme}`);
      });

      test('step 3: type DELETE, with the recent sign-in alert', async ({ page }) => {
        await stubDeletionCallables(page, 'recent-sign-in');
        await openPrivacy(page);
        const dialog = await openAccountDialog(page);
        await dialog.getByRole('button', { name: 'Continue' }).click();
        await dialog
          .getByRole('listitem', { name: 'Family' })
          .getByRole('button', { name: 'Transfer to' })
          .click();
        await dialog
          .getByRole('listitem', { name: 'Book club' })
          .getByRole('button', { name: 'Delete it' })
          .click();
        await dialog.getByRole('button', { name: 'Continue' }).click();
        await dialog.getByLabel('Type DELETE to confirm').fill('DELETE');
        await dialog.getByRole('button', { name: 'Delete my account' }).click();
        await expect(
          dialog.getByRole('button', { name: 'Sign in with Google again' }),
        ).toBeVisible();
        await shoot(page, `deletion-step3-reauth-${size}-${theme}`);
      });

      test('not available yet (the switch is off)', async ({ page }) => {
        await stubDeletionCallables(page, 'unavailable');
        await openPrivacy(page);
        const dialog = await openAccountDialog(page);
        await expect(dialog.getByText(/not available yet/)).toBeVisible();
        await shoot(page, `deletion-unavailable-${size}-${theme}`);
      });

      test('delete workspace', async ({ page }) => {
        await stubDeletionCallables(page, 'workspace');
        await page.goto(`/workspaces/${IDS.personalWorkspace}`);
        await appReady(page);
        await page.getByRole('main').getByRole('button', { name: 'Workspace options' }).click();
        // Vibe menu items only react once the pointer has settled on them.
        const settings = page.getByRole('menuitem', { name: 'Workspace settings' });
        await settings.hover();
        await settings.click({ delay: 100 });
        await expect(page.getByRole('dialog', { name: 'Workspace settings' })).toBeVisible();
        await page.getByRole('button', { name: 'Delete workspace' }).click();
        const dialog = page.getByRole('dialog', { name: /^Delete / });
        await expect(dialog.getByLabel('Type the workspace name to confirm')).toBeVisible();
        await dialog.getByLabel('Type the workspace name to confirm').fill('Ave');
        await shoot(page, `deletion-workspace-${size}-${theme}`);
      });
    });
  }
}
