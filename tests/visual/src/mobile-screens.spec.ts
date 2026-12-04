import type { Locator } from '@playwright/test';
import { expect, shoot, test } from './fixtures';
import { BASELINE_SCREENS, MOBILE_SCREENS } from './mobile-screens';

/**
 * Light-theme baselines of sixteen key screens on an iPhone 15 (WebKit, touch, 3x). Linux images
 * only, made by the "Update visual baselines" workflow like every other baseline. Files are named
 * `phone-<screen>-light-linux.png`. The device (iPhone 15) comes from the `mobile-webkit` project. WebKit on Linux is not iOS Safari: see docs/visual-testing.md.
 */
for (const screen of MOBILE_SCREENS.filter((s) =>
  (BASELINE_SCREENS as readonly string[]).includes(s.name),
)) {
  test.describe(screen.name, () => {
    test.use(screen.signedOut ? { storageState: { cookies: [], origins: [] } } : {});
    if (screen.seed) test.beforeAll(screen.seed);
    if (screen.cleanup) test.afterAll(screen.cleanup);

    test(screen.title, async ({ page }) => {
      await screen.open(page);
      await shoot(page, `phone-${screen.name}-light`);
      expect(page.url()).toBeTruthy();
    });
  });
}

// MOB-2: after ticking a row on a phone the bulk bar must sit inside the visible screen, not at
// the end of the page content. Geometry only (no screenshot), so it needs no baseline.
test.describe('bulk bar on a phone', () => {
  test('is pinned inside the viewport after selecting a row', async ({ page }) => {
    const screen = MOBILE_SCREENS.find((s) => s.name === 'board-table');
    if (!screen) throw new Error('board-table screen is missing');
    await screen.open(page);
    await page
      .getByRole('checkbox', { name: 'Select Firebase project and emulators', exact: true })
      .click();
    const bar = page.getByRole('region', { name: 'Selected items' });
    await expect(bar).toBeVisible();
    const viewport = page.viewportSize();
    if (!viewport) throw new Error('no viewport');
    await expect
      .poll(async () => {
        const box = await bar.boundingBox();
        if (!box) return false;
        return (
          box.y >= 0 &&
          box.y + box.height <= viewport.height &&
          box.x >= 0 &&
          box.x + box.width <= viewport.width
        );
      })
      .toBe(true);
    const box = await bar.boundingBox();
    // Sits at the bottom edge, not just somewhere on screen.
    expect(box!.y + box!.height).toBeGreaterThan(viewport.height - 4);
    // Every action is a 44 px target.
    for (const name of ['Duplicate', 'Delete', 'Clear selection']) {
      const b = await bar.getByRole('button', { name }).boundingBox();
      expect(b?.width ?? 0).toBeGreaterThanOrEqual(44);
      expect(b?.height ?? 0).toBeGreaterThanOrEqual(44);
    }
  });
});

// MOB-2 chunk 2: the board table's small controls reach a 44 px touch target on a phone. Visible
// boxes are measured directly; controls that keep a small visible box get an invisible ::after hit
// area, which getBoundingClientRect cannot see, so elementFromPoint at the 44 px box corners
// checks that the control itself answers there.
test.describe('tap targets on a phone', () => {
  test('board table controls are at least 44 px', async ({ page }) => {
    const screen = MOBILE_SCREENS.find((s) => s.name === 'board-table');
    if (!screen) throw new Error('board-table screen is missing');
    await screen.open(page);

    const tap = await page.evaluate(() =>
      Number.parseFloat(
        getComputedStyle(document.documentElement).getPropertyValue('--atrium-tap-target'),
      ),
    );
    expect(tap).toBe(44);

    // True when all four corners (inset 3 px, left edge clamped to the screen) of a 44 px box centered on the control hit it.
    const answersCorners = (locator: Locator) =>
      locator.evaluate((el) => {
        const r = el.getBoundingClientRect();
        const cx = r.left + r.width / 2;
        const cy = r.top + r.height / 2;
        const half = 22 - 3;
        return [
          [cx - half, cy - half],
          [cx + half, cy - half],
          [cx - half, cy + half],
          [cx + half, cy + half],
        ].every(([x, y]) => {
          // The group chevron sits 4 px from the screen edge: only the on-screen part can be probed.
          const hit = document.elementFromPoint(Math.max(x!, 1), y!);
          return hit === el || (hit !== null && el.contains(hit));
        });
      });
    const blame = (locator: Locator) =>
      locator.evaluate((el) => {
        const r = el.getBoundingClientRect();
        const hit = document.elementFromPoint(r.left + r.width / 2 - 19, r.top + r.height / 2 - 19);
        return `${el.getAttribute('aria-label')} @${Math.round(r.left)},${Math.round(r.top)} ${r.width}x${r.height} top-left hit: ${hit?.tagName}.${String(hit?.className)}`;
      });

    const row = page.locator('[role="row"]', {
      has: page.getByRole('checkbox', {
        name: 'Select Firebase project and emulators',
        exact: true,
      }),
    });
    await row.first().hover();

    const visible: Locator[] = [
      page.getByRole('button', { name: /^Options for Firebase project and emulators$/ }).first(),
      page.getByRole('button', { name: /^\+ Add item$/ }).first(),
      page.locator('[class*="headerMenu"] button').first(),
      page.getByRole('toolbar', { name: 'Board tools' }).getByRole('button').first(),
      page.getByRole('button', { name: 'Notifications' }).first(),
      page.getByRole('button', { name: /^(Open|Close) navigation$/ }),
    ];
    for (const target of visible) {
      await expect(target).toBeVisible();
      const b = await target.boundingBox();
      const label = await target.getAttribute('aria-label');
      expect(b?.height ?? 0, `${label} height`).toBeGreaterThanOrEqual(44);
      expect(b?.width ?? 0, `${label} width`).toBeGreaterThanOrEqual(44);
    }

    const rowBox = await row.first().boundingBox();
    expect(rowBox?.height ?? 0).toBeGreaterThanOrEqual(44);

    const hitArea: Locator[] = [
      page.getByRole('checkbox', { name: 'Select Firebase project and emulators', exact: true }),
      page.getByRole('button', { name: /^Collapse group / }).first(),
      page.getByRole('button', { name: /^Open Firebase project and emulators$/ }).first(),
    ];
    for (const target of hitArea) {
      await expect(target).toBeVisible();
      expect(await answersCorners(target), await blame(target)).toBe(true);
    }
  });
});

// MOB-2: the phone month shows dots, and tapping a day lists its items under the grid. Geometry
// and roles only (no screenshot), so it needs no baseline.
test.describe('calendar month on a phone', () => {
  const screen = MOBILE_SCREENS.find((s) => s.name === 'calendar');
  if (!screen) throw new Error('calendar screen is missing');
  if (screen.seed) test.beforeAll(screen.seed);
  if (screen.cleanup) test.afterAll(screen.cleanup);

  test('taps a day to list its items, with 44 px day cells', async ({ page }) => {
    await screen.open(page);
    await expect(page.locator('[data-item]')).toHaveCount(0);
    const cells = page.getByRole('gridcell');
    expect(await cells.count()).toBeGreaterThan(27);
    for (const box of await cells.evaluateAll((els) =>
      els.map((el) => el.getBoundingClientRect().height),
    )) {
      expect(box).toBeGreaterThanOrEqual(44);
    }
    const day = page.locator('[data-day]:has([data-dot])').first();
    await day.click();
    await expect(day).toHaveAttribute('aria-selected', 'true');
    const list = page.getByRole('region', { name: /^Items on / });
    await expect(list).toBeVisible();
    await expect(list.getByRole('button').first()).toBeVisible();
    // Tapping the day again closes the list.
    await day.click();
    await expect(list).toHaveCount(0);
  });
});
