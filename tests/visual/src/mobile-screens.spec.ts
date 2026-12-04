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
