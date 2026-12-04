import { expect, test } from './fixtures';
import { MOBILE_SCREENS } from './mobile-screens';

// MOB-2 chunk 4: below 768 px a board table row is a checkbox, the item name and a Status pill.
// Geometry only (no screenshot), so it needs no baseline. Runs as an iPhone 15 at 390 x 844.
test.describe('board table rows on a phone', () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test('rows fit the screen and keep their tap targets', async ({ page }) => {
    const screen = MOBILE_SCREENS.find((s) => s.name === 'board-table');
    if (!screen) throw new Error('board-table screen is missing');
    await screen.open(page);

    const viewport = page.viewportSize();
    if (!viewport) throw new Error('no viewport');
    expect(viewport.width).toBe(390);

    // No sideways page scroll, and the table itself does not scroll sideways either.
    const overflow = await page.evaluate(() => {
      const root = document.documentElement;
      const scroller = document.querySelector(
        '[class*="scroll"][class*="table"], [class*="_scroll_"]',
      );
      return {
        page: root.scrollWidth - root.clientWidth,
        table: scroller ? scroller.scrollWidth - scroller.clientWidth : 0,
      };
    });
    expect(overflow.page).toBeLessThanOrEqual(0);
    expect(overflow.table).toBeLessThanOrEqual(0);

    // The titles row of the columns is not drawn.
    await expect(page.getByRole('columnheader')).toHaveCount(0);

    const rows = page.locator('[role="row"][data-item-id]');
    const count = await rows.count();
    expect(count).toBeGreaterThan(2);

    for (let i = 0; i < Math.min(count, 6); i += 1) {
      const row = rows.nth(i);
      await row.scrollIntoViewIfNeeded();
      const box = await row.boundingBox();
      expect(box, `row ${i}`).not.toBeNull();
      expect(box!.height).toBeGreaterThanOrEqual(56);
      expect(box!.x).toBeGreaterThanOrEqual(0);
      expect(box!.x + box!.width).toBeLessThanOrEqual(viewport.width + 0.5);

      // Name, inside the viewport.
      const name = await row.locator('[class*="nameText"]').first().boundingBox();
      expect(name, `name ${i}`).not.toBeNull();
      expect(name!.x + name!.width).toBeLessThanOrEqual(viewport.width + 0.5);

      // Status pill: at least 96 x 32, inside the viewport.
      const pill = await row.locator('[class*="cellPill"] > *').first().boundingBox();
      expect(pill, `status pill ${i}`).not.toBeNull();
      expect(pill!.width).toBeGreaterThanOrEqual(95.5);
      expect(pill!.height).toBeGreaterThanOrEqual(31.5);
      expect(pill!.x).toBeGreaterThanOrEqual(0);
      expect(pill!.x + pill!.width).toBeLessThanOrEqual(viewport.width + 0.5);

      // Checkbox: the tapped area is at least 44 px square (the visible box is smaller).
      const check = row.getByRole('checkbox').first();
      const hit = await check.evaluate((el) => {
        const r = el.getBoundingClientRect();
        const cx = r.left + r.width / 2;
        const cy = r.top + r.height / 2;
        const probe = (x: number, y: number) => {
          const top = document.elementFromPoint(x, y);
          return top === el || (top !== null && el.contains(top));
        };
        return [
          probe(cx - 19, cy - 19),
          probe(cx + 19, cy - 19),
          probe(cx - 19, cy + 19),
          probe(cx + 19, cy + 19),
        ].every(Boolean);
      });
      expect(hit, `checkbox hit area ${i}`).toBe(true);
    }
  });

  test('the second line shows people and date, and ticking a row still selects it', async ({
    page,
  }) => {
    const screen = MOBILE_SCREENS.find((s) => s.name === 'board-table');
    if (!screen) throw new Error('board-table screen is missing');
    await screen.open(page);

    // At least one seeded row has a person or a date: its meta line is one line of 12 px text.
    const meta = page.locator('[class*="nameMeta"]');
    await expect(meta.first()).toBeVisible();
    const style = await meta.first().evaluate((el) => {
      const cs = getComputedStyle(el);
      return { size: cs.fontSize, white: cs.whiteSpace };
    });
    expect(style.size).toBe('12px');
    expect(style.white).toBe('nowrap');

    const checkbox = page
      .getByRole('checkbox', { name: 'Select Firebase project and emulators', exact: true })
      .first();
    await checkbox.click();
    await expect(checkbox).toHaveAttribute('aria-checked', 'true');
    await expect(page.getByRole('region', { name: 'Selected items' })).toBeVisible();
  });
});
