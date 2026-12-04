import type { Locator } from '@playwright/test';
import { dashboardReady, expect, shoot, test } from './fixtures';
import { BASELINE_SCREENS, MOBILE_SCREENS } from './mobile-screens';
import { DASHBOARD_ID, addDashboard, removeDashboard } from './seed';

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

    // The column header row is not rendered on a phone (MOB-2 chunk 4), so its menu has no target here.
    const visible: Locator[] = [
      page.getByRole('button', { name: /^Options for Firebase project and emulators$/ }).first(),
      page.getByRole('button', { name: /^\+ Add item$/ }).first(),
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

    // The hover "Open item" button is not rendered on a phone.
    const hitArea: Locator[] = [
      page.getByRole('checkbox', { name: 'Select Firebase project and emulators', exact: true }),
      page.getByRole('button', { name: /^Collapse group / }).first(),
    ];
    for (const target of hitArea) {
      await expect(target).toBeVisible();
      expect(await answersCorners(target), await blame(target)).toBe(true);
    }
  });
});

// MOB-2 chunk 9: the dashboard on a phone. Geometry only (no screenshot), so it needs no baseline.
test.describe('dashboard on a phone', () => {
  test.beforeAll(addDashboard);
  test.afterAll(removeDashboard);

  test('shows the whole title, a legend below the plot and 44 px move buttons', async ({
    page,
  }) => {
    await page.goto(`/dashboards/${DASHBOARD_ID}`);
    await dashboardReady(page);

    // The title is whole: not clipped sideways or vertically, and it spans the row.
    const title = page.getByRole('button', { name: /^Dashboard name: Roadmap overview/ });
    await expect(title).toHaveText('Roadmap overview');
    const clipped = await title.evaluate((el) => ({
      x: el.scrollWidth - el.clientWidth,
      y: el.scrollHeight - el.clientHeight,
    }));
    expect(clipped.x).toBeLessThanOrEqual(1);
    expect(clipped.y).toBeLessThanOrEqual(1);

    // The chart's legend sits below the plot, never over the bars.
    const card = page.locator('[data-widget-id="by-status"]');
    const plot = await card.getByRole('img', { name: /Bar chart/ }).boundingBox();
    const legend = await card.getByRole('list', { name: 'Legend' }).boundingBox();
    expect(plot).not.toBeNull();
    expect(legend).not.toBeNull();
    expect(plot!.height).toBeGreaterThanOrEqual(200);
    expect(legend!.y).toBeGreaterThanOrEqual(plot!.y + plot!.height - 1);

    // Widgets stack in one column; drag and resize handles are gone; the move buttons are 44 px.
    await expect(page.getByRole('button', { name: /arrow keys/ })).toHaveCount(0);
    const up = card.getByRole('button', { name: /^Move .* up$/ });
    const down = card.getByRole('button', { name: /^Move .* down$/ });
    for (const button of [up, down]) {
      const b = await button.boundingBox();
      expect(b?.width ?? 0).toBeGreaterThanOrEqual(44);
      expect(b?.height ?? 0).toBeGreaterThanOrEqual(44);
    }
    const cards = await page.locator('[data-widget-id]').evaluateAll((els) =>
      els.map((el) => {
        const r = el.getBoundingClientRect();
        return { x: r.x, width: r.width };
      }),
    );
    expect(new Set(cards.map((c) => Math.round(c.x))).size).toBe(1);

    // Moving the chart up puts it one place higher.
    const order = () =>
      page
        .locator('[data-widget-id]')
        .evaluateAll((els) => els.map((e) => e.getAttribute('data-widget-id')));
    const before = await order();
    await up.click();
    await expect.poll(order).not.toEqual(before);
    const after = await order();
    expect(after.indexOf('by-status')).toBe(before.indexOf('by-status') - 1);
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
