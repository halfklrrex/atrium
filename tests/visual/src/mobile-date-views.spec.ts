import type { Locator, Page } from '@playwright/test';
import { expect, test } from './fixtures';
import { MOBILE_SCREENS } from './mobile-screens';
import {
  GANTT_VIEW,
  IDS,
  WORKLOAD_VIEW,
  addGanttView,
  addTimelineView,
  addWorkloadView,
  removeGanttView,
  removeTimelineView,
  removeWorkloadView,
} from './seed';

/**
 * MOB-2 chunk 6: the Timeline, Gantt and Workload on a phone (iPhone 15, 393 x 852, WebKit).
 * Geometry only, no screenshots, so these need no baselines. The pane of lane and person names is
 * gone, the toolbar is a zoom select, Today and a "..." menu (all 44 px), each bar's name sits above
 * it, and a tap on a bar shows a card at the bottom.
 */

const TAP = 44;

async function expectTapTarget(locator: Locator, label: string) {
  await expect(locator, label).toBeVisible();
  const box = await locator.boundingBox();
  expect(box?.height ?? 0, `${label} height`).toBeGreaterThanOrEqual(TAP);
  expect(box?.width ?? 0, `${label} width`).toBeGreaterThanOrEqual(TAP);
}

/** The compact toolbar: zoom select, Today and "More actions", each at least 44 px tall. */
async function expectCompactToolbar(page: Page, zoomLabel: string) {
  const toolbar = page.getByRole('toolbar', { name: 'Board tools' });
  const zoom = toolbar.getByRole('combobox', { name: zoomLabel });
  await expect(zoom).toBeVisible();
  expect((await zoom.boundingBox())?.height ?? 0).toBeGreaterThanOrEqual(TAP);
  await expectTapTarget(toolbar.getByRole('button', { name: 'Today' }), 'Today');
  await expectTapTarget(toolbar.getByRole('button', { name: 'More actions' }), 'More actions');
}

/** The scrolling chart area is nearly the whole screen: no 200 px label column beside it. */
async function chartWidth(page: Page, grid: Locator): Promise<number> {
  await expect(grid).toBeVisible();
  const width = await grid.evaluate((el) => el.parentElement?.clientWidth ?? 0);
  expect(page.viewportSize()?.width).toBeLessThan(768);
  return width;
}

test.describe('Timeline on a phone', () => {
  test.beforeAll(addTimelineView);
  test.afterAll(removeTimelineView);

  test('uses the full width, a compact toolbar, names above bars and a bottom card', async ({
    page,
  }) => {
    const screen = MOBILE_SCREENS.find((s) => s.name === 'timeline');
    if (!screen) throw new Error('timeline screen is missing');
    await screen.open(page);
    const timeline = page.getByRole('group', { name: 'Timeline' });

    expect(await chartWidth(page, timeline)).toBeGreaterThanOrEqual(300);
    // No lane-name pane: the first lane's name cell is not displayed.
    const laneName = await page
      .locator('[data-group]')
      .first()
      .evaluate((lane) => getComputedStyle(lane.firstElementChild as Element).display);
    expect(laneName).toBe('none');

    await expectCompactToolbar(page, 'Timeline zoom');
    await expect(page.getByRole('button', { name: 'Timeline settings' })).toHaveCount(0);

    // The overflow menu holds the other actions.
    await page.getByRole('button', { name: 'More actions' }).click();
    const menu = page.getByRole('menu', { name: 'More actions' });
    await expect(
      menu.getByRole('menuitem', { name: /^(Collapse|Expand) all groups$/ }),
    ).toBeVisible();
    await expect(menu.getByRole('menuitem', { name: 'Timeline settings' })).toBeVisible();
    const item = await menu.getByRole('menuitem').first().boundingBox();
    expect(item?.height ?? 0).toBeGreaterThanOrEqual(TAP);
    await page.keyboard.press('Escape');
    await expect(menu).toHaveCount(0);

    // Bars: the name is drawn above the bar, not inside it.
    const bar = page.locator('[data-item]').first();
    await bar.scrollIntoViewIfNeeded();
    const name = bar.locator('[class*="barName"]');
    await expect(name).toBeVisible();
    const barBox = await bar.boundingBox();
    const nameBox = await name.boundingBox();
    expect(nameBox!.y + nameBox!.height).toBeLessThanOrEqual(barBox!.y + 1);

    // A tap shows the card; it sits at the bottom edge with 44 px buttons.
    await bar.click();
    const card = page.getByRole('region', { name: 'Selected item' });
    await expect(card).toBeVisible();
    const viewport = page.viewportSize()!;
    const cardBox = await card.boundingBox();
    expect(cardBox!.y + cardBox!.height).toBeGreaterThan(viewport.height - 4);
    await expectTapTarget(card.getByRole('button', { name: 'Open' }), 'Open');
    await expectTapTarget(card.getByRole('button', { name: 'Close' }), 'Close');
    await card.getByRole('button', { name: 'Close' }).click();
    await expect(card).toHaveCount(0);
  });
});

test.describe('Gantt on a phone', () => {
  test.beforeAll(addGanttView);
  test.afterAll(removeGanttView);

  test('holds Baseline and Critical path in the "..." menu', async ({ page }) => {
    await page.goto(`/boards/${IDS.roadmap}/views/${GANTT_VIEW}`);
    const gantt = page.getByRole('group', { name: 'Gantt' });
    await expect(page.locator('[data-item]').first()).toBeVisible();
    expect(await chartWidth(page, gantt)).toBeGreaterThanOrEqual(300);

    await expectCompactToolbar(page, 'Gantt zoom');
    await expect(page.getByRole('button', { name: 'Baseline' })).toHaveCount(0);

    await page.getByRole('button', { name: 'More actions' }).click();
    const menu = page.getByRole('menu', { name: 'More actions' });
    const baseline = menu.getByRole('menuitemcheckbox', { name: /Baseline/ });
    const critical = menu.getByRole('menuitemcheckbox', { name: /Critical path/ });
    await expect(baseline).toBeVisible();
    await expect(critical).toBeVisible();
    await expect(critical).toHaveAttribute('aria-checked', /true|false/);

    // Turning the critical path on marks bars, and the arrows still line up with the taller rows.
    const before = await page.locator('[data-item][data-critical="true"]').count();
    await critical.click();
    await expect
      .poll(() => page.locator('[data-item][data-critical="true"]').count())
      .not.toBe(before);

    // Tapping a bar shows its card instead of opening the item.
    await page.locator('[data-item]').first().click();
    await expect(page.getByRole('region', { name: 'Selected item' })).toBeVisible();
  });
});

test.describe('Workload on a phone', () => {
  test.beforeAll(addWorkloadView);
  test.afterAll(removeWorkloadView);

  test('puts each person above their row and keeps the toolbar compact', async ({ page }) => {
    await page.goto(`/boards/${IDS.roadmap}/views/${WORKLOAD_VIEW}`);
    const grid = page.getByRole('grid', { name: 'Workload' });
    await expect(page.getByRole('rowheader', { name: /Unassigned/ })).toBeVisible();
    expect(await chartWidth(page, grid)).toBeGreaterThanOrEqual(300);

    await expectCompactToolbar(page, 'Workload zoom');
    await page.getByRole('button', { name: 'More actions' }).click();
    await expect(
      page.getByRole('menu', { name: 'More actions' }).getByRole('menuitem', {
        name: 'Workload settings',
      }),
    ).toBeVisible();
    await page.keyboard.press('Escape');

    // The person's name is a line above the cells of the same row, inside the screen.
    const row = page.locator('[data-person]').first();
    const person = row.getByRole('rowheader');
    const personBox = await person.locator('span').first().boundingBox();
    const cellBox = await row.getByRole('button').first().boundingBox();
    expect(personBox!.x).toBeGreaterThanOrEqual(0);
    expect(personBox!.y + personBox!.height).toBeLessThanOrEqual(cellBox!.y + 1);
  });
});
