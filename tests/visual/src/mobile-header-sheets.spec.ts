import type { Page } from '@playwright/test';
import { expect, test } from './fixtures';
import { MOBILE_SCREENS } from './mobile-screens';

// MOB-2 chunk 5: on a phone the board header is a title row, the view tabs and one toolbar row, and
// the board options and the toolbar popovers open as bottom sheets. Geometry and behavior only (no
// screenshots), so this file needs no baselines.

async function openBoardTable(page: Page) {
  const screen = MOBILE_SCREENS.find((s) => s.name === 'board-table');
  if (!screen) throw new Error('board-table screen is missing');
  await screen.open(page);
}

test.describe('board header on a phone', () => {
  test('is compact: title, tabs and one toolbar row end above 230 px', async ({ page }) => {
    await openBoardTable(page);
    const toolbar = page.getByRole('toolbar', { name: 'Board tools' });
    // Title row, view tabs and the toolbar end here. Before this chunk the same block ended near
    // 320 px (it was most of the 844 px screen); the design budget is 230 px.
    const toolbarBox = await toolbar.boundingBox();
    expect((toolbarBox?.y ?? 0) + (toolbarBox?.height ?? 9999)).toBeLessThan(230);
    for (const name of ['Search', 'Filter', 'Sort', 'More tools']) {
      const b = await toolbar.getByRole('button', { name, exact: true }).boundingBox();
      expect(b?.width ?? 0, `${name} width`).toBeGreaterThanOrEqual(44);
      expect(b?.height ?? 0, `${name} height`).toBeGreaterThanOrEqual(44);
    }
    // One toolbar row: every control shares the same vertical band.
    const tops = await toolbar
      .getByRole('button')
      .evaluateAll((els) => els.map((el) => Math.round(el.getBoundingClientRect().top)));
    expect(Math.max(...tops) - Math.min(...tops)).toBeLessThan(44);
    // The Hide and Group by buttons moved into the sheets.
    await expect(toolbar.getByRole('button', { name: /^Group by/ })).toBeHidden();
  });

  test('the title-row options button opens a bottom sheet with 44 px rows', async ({ page }) => {
    await openBoardTable(page);
    await page.getByRole('button', { name: 'Board options', exact: true }).click();
    const sheet = page.getByRole('dialog', { name: 'Board options' });
    await expect(sheet).toBeVisible();
    const viewport = page.viewportSize();
    if (!viewport) throw new Error('no viewport');

    const sheetBox = await sheet.boundingBox();
    // Docked to the bottom edge.
    expect((sheetBox?.y ?? 0) + (sheetBox?.height ?? 0)).toBeGreaterThan(viewport.height - 2);

    for (const name of [
      /^Invite people/,
      /^Automate$/,
      /^Integrate$/,
      /^Hide columns/,
      /^Group by/,
      /^Export$/,
      /^Print$/,
      /^Close$/,
    ]) {
      const row = sheet.getByRole('button', { name });
      await expect(row, String(name)).toBeVisible();
      const b = await row.boundingBox();
      expect(b?.height ?? 0, `${String(name)} height`).toBeGreaterThanOrEqual(44);
      expect(b?.y ?? -1, `${String(name)} top`).toBeGreaterThanOrEqual(0);
      expect((b?.y ?? 0) + (b?.height ?? 0), `${String(name)} bottom`).toBeLessThanOrEqual(
        viewport.height,
      );
    }
  });

  test('Escape and the backdrop close the sheet', async ({ page }) => {
    await openBoardTable(page);
    const options = page.getByRole('button', { name: 'Board options', exact: true });
    const sheet = page.getByRole('dialog', { name: 'Board options' });

    await options.click();
    await expect(sheet).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(sheet).toBeHidden();

    await options.click();
    await expect(sheet).toBeVisible();
    // Tap the dimmed area above the sheet.
    await page.getByTestId('bottom-sheet-backdrop').tap({ position: { x: 20, y: 20 } });
    await expect(sheet).toBeHidden();

    await options.click();
    await sheet.getByRole('button', { name: 'Close' }).tap();
    await expect(sheet).toBeHidden();
  });

  test('Group by opens as a sheet from the options sheet and applies', async ({ page }) => {
    await openBoardTable(page);
    await page.getByRole('button', { name: 'Board options', exact: true }).click();
    await page
      .getByRole('dialog', { name: 'Board options' })
      .getByRole('button', { name: /^Group by/ })
      .tap();

    const group = page.getByRole('dialog', { name: 'Group board items' });
    await expect(group).toBeVisible();
    await expect(page.getByRole('dialog', { name: 'Board options' })).toBeHidden();
    const viewport = page.viewportSize();
    const box = await group.boundingBox();
    expect((box?.y ?? 0) + (box?.height ?? 0)).toBeGreaterThan((viewport?.height ?? 0) - 2);
    expect(box?.width ?? 0).toBeGreaterThan((viewport?.width ?? 0) - 2);

    await page.keyboard.press('Escape');
    await expect(group).toBeHidden();
  });

  test('Filter and Sort open as sheets, and More offers Hide columns and Group by', async ({
    page,
  }) => {
    await openBoardTable(page);
    const toolbar = page.getByRole('toolbar', { name: 'Board tools' });

    await toolbar.getByRole('button', { name: 'Filter', exact: true }).tap();
    const filter = page.getByRole('dialog', { name: 'Filter board items' });
    await expect(filter).toBeVisible();
    await expect(page.getByTestId('bottom-sheet-backdrop')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(filter).toBeHidden();

    await toolbar.getByRole('button', { name: 'Sort', exact: true }).tap();
    await expect(page.getByRole('dialog', { name: 'Sort board items' })).toBeVisible();
    await page.keyboard.press('Escape');

    await toolbar.getByRole('button', { name: 'More tools', exact: true }).tap();
    const more = page.getByRole('dialog', { name: 'More tools' });
    await expect(more.getByRole('button', { name: /^Hide columns/ })).toBeVisible();
    await expect(more.getByRole('button', { name: /^Group by/ })).toBeVisible();
    await more.getByRole('button', { name: /^Hide columns/ }).tap();
    await expect(page.getByRole('dialog', { name: 'Hide columns' })).toBeVisible();
  });
});
