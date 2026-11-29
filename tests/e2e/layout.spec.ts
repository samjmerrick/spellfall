import { expect, test } from '@playwright/test';
import { keepHand, openMenu, startMatch, watchErrors } from './helpers';
import { DESKTOP, SMALL_DESKTOP, VIEWPORTS } from './viewports';

for (const vp of VIEWPORTS) {
  test.describe(`${vp.width}x${vp.height}`, () => {
    test.use({ viewport: vp, deviceScaleFactor: 2, hasTouch: true, isMobile: true });

    test('setup and match screens have no horizontal overflow', async ({ page }) => {
      const errors = watchErrors(page);
      const noOverflow = async () => {
        const { scrollWidth, innerWidth } = await page.evaluate(() => ({
          scrollWidth: document.documentElement.scrollWidth,
          innerWidth: window.innerWidth,
        }));
        expect(scrollWidth).toBeLessThanOrEqual(innerWidth);
      };

      await openMenu(page, '?seed=7');
      await noOverflow();
      await page.screenshot({ path: `test-results/screens/menu-${vp.width}x${vp.height}.png` });
      for (const [button, screen] of [
        ['Quick Play', 'Quick Play'],
        ['Decks', 'Decks'],
        ['Collection', 'Collection'],
        ['Settings', 'Settings'],
      ] as const) {
        await page.getByRole('button', { name: button, exact: true }).click();
        await expect(page.getByRole('main', { name: screen })).toBeVisible();
        await noOverflow();
        await page.screenshot({
          path: `test-results/screens/${screen.toLowerCase().replace(' ', '')}-${vp.width}x${vp.height}.png`,
        });
        if (screen === 'Decks') {
          await page.getByRole('button', { name: 'Copy Steam Raiders' }).click();
          await expect(page.getByRole('main', { name: 'Deck builder' })).toBeVisible();
          await noOverflow();
          await page.screenshot({ path: `test-results/screens/builder-${vp.width}x${vp.height}.png` });
          await page.getByRole('button', { name: /Show deck list/ }).click();
          await noOverflow();
          await page.screenshot({ path: `test-results/screens/builder-list-${vp.width}x${vp.height}.png` });
          await page.getByRole('button', { name: 'Back', exact: true }).click();
        }
        await page.getByRole('button', { name: 'Back', exact: true }).click();
      }

      await startMatch(page, { seed: 7 });
      await page.screenshot({ path: `test-results/screens/mulligan-${vp.width}x${vp.height}.png` });
      await keepHand(page);
      await noOverflow();

      // Every zone, including the whole hand, sits inside the viewport.
      await expect(page.locator('.end-turn:enabled')).toBeVisible({ timeout: 30_000 });
      for (const zone of ['opponent-bar', 'opponent-board', 'stack', 'player-board', 'player-bar', 'hand']) {
        const box = await page.locator(`[data-zone="${zone}"]`).boundingBox();
        expect(box, zone).not.toBeNull();
        expect(box!.x).toBeGreaterThanOrEqual(0);
        expect(box!.x + box!.width).toBeLessThanOrEqual(vp.width);
        expect(box!.y + box!.height).toBeLessThanOrEqual(vp.height);
      }
      for (const card of await page.locator('.hand .card').all()) {
        const box = (await card.boundingBox())!;
        expect(box.x).toBeGreaterThanOrEqual(0);
        expect(box.x + box.width).toBeLessThanOrEqual(vp.width);
      }

      const endTurn = (await page.getByRole('button', { name: 'End Turn' }).boundingBox())!;
      expect(endTurn.height).toBeGreaterThanOrEqual(44);
      expect(endTurn.width).toBeGreaterThanOrEqual(44);

      await page.screenshot({ path: `test-results/screens/match-${vp.width}x${vp.height}.png` });
      expect(errors).toEqual([]);
    });
  });
}

for (const vp of [DESKTOP, SMALL_DESKTOP]) {
  test.describe(`desktop ${vp.width}x${vp.height}`, () => {
    test.use({ viewport: vp });

    test('the match fills the window, with the log and keyboard controls', async ({ page }) => {
      const errors = watchErrors(page);
      await startMatch(page, { seed: 7 });
      await keepHand(page);
      const button = page.getByRole('button', { name: 'End Turn' });
      await expect(button).toBeVisible({ timeout: 30_000 });

      const inside = [
        page.locator('[data-zone="opponent-board"]'),
        page.locator('[data-zone="stack"]'),
        page.locator('[data-zone="player-board"]'),
        page.locator('[data-zone="hand"]'),
        page.locator('.hero-slot--opponent'),
        page.locator('.hero-slot--player'),
        button,
        page.getByRole('button', { name: 'Leave match' }),
        page.getByRole('button', { name: 'Match log', exact: true }),
      ];
      for (const part of inside) {
        const box = (await part.boundingBox())!;
        expect(box.x).toBeGreaterThanOrEqual(0);
        expect(box.y).toBeGreaterThanOrEqual(0);
        expect(box.x + box.width).toBeLessThanOrEqual(vp.width);
        expect(box.y + box.height).toBeLessThanOrEqual(vp.height);
      }
      // Heroes sit left of the board and the button right of it.
      const board = (await page.locator('.duel__field').boundingBox())!;
      const hero = (await page.locator('.hero-slot--player').boundingBox())!;
      expect(hero.x + hero.width).toBeLessThanOrEqual(board.x);
      expect((await button.boundingBox())!.x).toBeGreaterThanOrEqual(board.x + board.width);
      await page.screenshot({ path: `test-results/screens/match-${vp.width}x${vp.height}.png` });

      await page.getByRole('button', { name: 'Match log', exact: true }).click();
      const log = page.getByRole('dialog', { name: 'Match log' });
      await expect(log).toContainText('Turn 1');
      await page.keyboard.press('Escape');
      await expect(log).toBeHidden();

      // Space ends the turn.
      const mana = page.getByLabel(/^Mana \d+ of \d+$/);
      await expect(mana).toHaveAttribute('aria-label', 'Mana 1 of 1');
      await page.locator('[data-zone="stack"]').click();
      await page.keyboard.press(' ');
      await expect(button).toBeHidden();
      expect(errors).toEqual([]);
    });
  });
}

test.describe('landscape', () => {
  test.use({ viewport: { width: 844, height: 390 }, hasTouch: true, isMobile: true });

  test('shows the rotate notice', async ({ page }) => {
    await page.goto('./');
    await expect(page.getByText('Rotate your phone')).toBeVisible();
    await expect(page.getByRole('main', { name: 'Main menu' })).toBeHidden();
  });
});
