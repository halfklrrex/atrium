import { expect, test } from './fixtures';
import { MOBILE_SCREENS } from './mobile-screens';

// MOB-2 chunk 7: the full item view on a phone has a 56 px header, Updates / Files / Activity tabs,
// key fields as rows, a collapsed subitems row and a pinned "Write an update..." bar. Geometry only
// (no screenshot), so it needs no baseline. Runs as an iPhone 15 at 390 x 844.
test.describe('item view on a phone', () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test('collapses subitems and columns, and pins the update bar', async ({ page }) => {
    const screen = MOBILE_SCREENS.find((s) => s.name === 'item-view');
    if (!screen) throw new Error('item-view screen is missing');
    await screen.open(page);
    const view = page.getByRole('dialog', { name: /^Item / });
    const viewport = page.viewportSize();
    if (!viewport) throw new Error('no viewport');

    // Header: Back and the menu are 44 px targets.
    for (const name of ['Back', 'Item actions']) {
      const box = await view.getByRole('button', { name, exact: true }).boundingBox();
      expect(box, name).not.toBeNull();
      expect(box!.width, name).toBeGreaterThanOrEqual(43.5);
      expect(box!.height, name).toBeGreaterThanOrEqual(43.5);
    }

    // Tabs: three, each at least 44 px high.
    const tabs = view.getByRole('tab');
    await expect(tabs).toHaveCount(3);
    await expect(tabs).toHaveText(['Updates', 'Files', 'Activity']);
    for (let i = 0; i < 3; i += 1) {
      const box = await tabs.nth(i).boundingBox();
      expect(box!.height, `tab ${i}`).toBeGreaterThanOrEqual(43.5);
    }

    // Subitems: one collapsed row, three subitems on tap.
    const openButtons = view.getByRole('button', { name: /^Open / });
    const subitemsRow = view.getByRole('button', { name: /^3 subitems/ });
    await expect(subitemsRow).toHaveAttribute('aria-expanded', 'false');
    await expect(openButtons).toHaveCount(0);
    const rowBox = await subitemsRow.boundingBox();
    expect(rowBox!.height).toBeGreaterThanOrEqual(51.5);

    // The updates feed starts above the fold with the subitems still collapsed.
    const firstUpdate = view.getByRole('article', { name: 'Item update' }).first();
    await expect(firstUpdate).toBeVisible();
    const updateBox = await firstUpdate.boundingBox();
    const barTop = (await view
      .getByRole('button', { name: 'Write an update', exact: true })
      .boundingBox())!.y;
    // Top of the first update card is on screen, above the pinned bar, without scrolling.
    expect(updateBox!.y).toBeGreaterThan(0);
    expect(updateBox!.y).toBeLessThan(barTop - 40);

    await subitemsRow.click();
    await expect(subitemsRow).toHaveAttribute('aria-expanded', 'true');
    await expect(openButtons).toHaveCount(3);

    // More columns: collapsed, then expanded.
    const more = view.getByRole('button', { name: /^Show \d+ more columns?$/ });
    await expect(more).toHaveAttribute('aria-expanded', 'false');
    const fieldsBefore = await view
      .getByRole('group')
      .filter({ has: page.locator('dt') })
      .count();
    await more.click();
    await expect(view.getByRole('button', { name: 'Show fewer columns' })).toHaveAttribute(
      'aria-expanded',
      'true',
    );
    expect(
      await view
        .getByRole('group')
        .filter({ has: page.locator('dt') })
        .count(),
    ).toBeGreaterThan(fieldsBefore);

    // The pinned bar sits inside the viewport at the bottom edge, also after scrolling to the end.
    const bar = view.getByRole('button', { name: 'Write an update', exact: true });
    await expect(bar).toBeVisible();
    await page.evaluate(() => {
      for (const el of document.querySelectorAll<HTMLElement>('[role="tabpanel"]'))
        el.scrollTo(0, el.scrollHeight);
    });
    await expect
      .poll(async () => {
        const box = await bar.boundingBox();
        return box ? Math.round(box.y + box.height) : -1;
      })
      .toBeGreaterThan(viewport.height - 16);
    const box = await bar.boundingBox();
    expect(box!.y + box!.height).toBeLessThanOrEqual(viewport.height);
    expect(box!.height).toBeGreaterThanOrEqual(47.5);
    expect(box!.x).toBeGreaterThanOrEqual(0);
    expect(box!.x + box!.width).toBeLessThanOrEqual(viewport.width);

    // Tapping it opens the update editor inside the screen.
    await bar.click();
    const editor = view.getByRole('group', { name: 'New update' });
    await expect(editor).toBeVisible();
    const editorBox = await editor.boundingBox();
    expect(editorBox!.y).toBeGreaterThanOrEqual(0);
    expect(editorBox!.y + editorBox!.height).toBeLessThanOrEqual(viewport.height + 0.5);
    await view.getByRole('button', { name: 'Close update editor' }).click();
    await expect(bar).toBeVisible();
  });
});
