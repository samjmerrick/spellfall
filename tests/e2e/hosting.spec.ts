import { expect, test } from '@playwright/test';
import {
  back,
  beginRun,
  CLOUD,
  comeBack,
  device,
  local,
  makeDeck,
  openScreen,
  PLAIN,
  changeSetting,
  closeDevices,
  played,
  site,
  slotOf,
  type Site,
} from './site';

// The default build, in a folder nobody would think of, next to other games on the same host.
const FOLDER = '/~someone/my games (old)/spéllfall/';
/** The first visit fetches everything for offline play. */
const slow = { timeout: 20_000 };
let web: Site;
test.describe.configure({ timeout: 90_000 });
test.beforeEach(async () => void (web = await site(PLAIN, FOLDER)));
test.afterEach(async () => {
  await closeDevices();
  web.close();
});

test('plays, saves and starts offline from any folder, and asks for nothing outside it', async ({
  browser,
}) => {
  const { context, asked, errors, open } = await device(browser, web);
  const page = await open();
  await beginRun(page);
  await page.evaluate(() => navigator.serviceWorker.ready);
  await openScreen(page, 'Settings');
  await expect(page.getByTestId('persist-status')).not.toHaveText('Checking…');
  await expect(page.getByRole('main')).not.toContainText(/cloud|sign in|sign out|account/i);
  // Coming back to the page looks for a sign-in only in the other build.
  await comeBack(page);
  await page.evaluate(() => window.dispatchEvent(new Event('online')));
  await expect.poll(async () => (await local(page)).activeRun?.choices).toEqual([]);

  const prefix = new URL(web.url).pathname;
  expect(web.seen.map((r) => r.path).filter((p) => !p.startsWith(prefix) && p !== '/favicon.ico')).toEqual(
    [],
  );
  expect(asked.filter((u) => !u.startsWith(web.url) && !u.startsWith('blob:'))).toEqual([]);

  // Everything is kept for offline, whatever options are in the address.
  await expect.poll(() => page.evaluate(() => !!navigator.serviceWorker.controller), slow).toBe(true);
  await context.setOffline(true);
  await page.goto(`${web.url}?seed=9`);
  await expect(page.getByRole('button', { name: /Continue run/ })).toBeVisible();
  expect(errors).toEqual([]);
});

test('its service worker leaves the rest of the host alone', async ({ browser }) => {
  for (const folder of ['/spellfall/', '/']) {
    const host = await site(PLAIN, folder);
    try {
      const { open } = await device(browser, host);
      const page = await open();
      const scope = await page.evaluate(async () => (await navigator.serviceWorker.ready).scope);
      expect(scope).toBe(host.url);
      await expect.poll(() => page.evaluate(() => !!navigator.serviceWorker.controller), slow).toBe(true);
      if (folder === '/') continue; // the test server has no other game when this one is at the root
      for (const path of ['/crater/', '/auth/sign-in', '/api/health']) {
        await page.goto(host.origin + path);
        await expect(page.locator('body')).toHaveText(`elsewhere: ${path}`);
      }
      const cached = await page.evaluate(async () => {
        const urls = [];
        for (const name of await caches.keys())
          for (const r of await (await caches.open(name)).keys()) urls.push(r.url);
        return urls;
      });
      expect(cached.length).toBeGreaterThan(100);
      expect(cached.filter((u) => !u.startsWith(host.url))).toEqual([]);
    } finally {
      host.close();
    }
  }
});

test('from the root of a host, /api and /auth still go to the server', async ({ browser }) => {
  const host = await site(PLAIN, '/');
  try {
    const { open } = await device(browser, host);
    const page = await open();
    await expect.poll(() => page.evaluate(() => !!navigator.serviceWorker.controller), slow).toBe(true);
    for (const path of ['/auth/sign-in', '/api/health', '/crater/']) {
      host.seen.length = 0;
      const status = (await page.goto(host.origin + path))!.status();
      expect(status, path).toBe(404); // the server's own answer, not the game
      expect(host.seen.map((r) => r.path)).toContain(path);
    }
  } finally {
    host.close();
  }
});

test('a page that was redirected is never kept as the game', async ({ browser }) => {
  const { open } = await device(browser, web);
  web.gate = true;
  let page = await open();
  const worker = () =>
    page.evaluate(async () => {
      const reg = await navigator.serviceWorker.getRegistration();
      return reg?.active ? 'active' : reg?.installing ? 'installing' : 'none';
    });
  await expect.poll(() => web.seen.some((r) => r.path === '/auth/sign-in'), slow).toBe(true);
  await expect.poll(worker, slow).toBe('none');
  // Once the host answers properly again, so does the game.
  web.gate = false;
  await page.close();
  page = await open();
  await expect.poll(worker, slow).toBe('active');
});

test('a save made before this version loads, in both builds', async ({ browser }) => {
  for (const files of [PLAIN, CLOUD]) {
    const host = await site(files, '/spellfall/');
    try {
      const { open, errors } = await device(browser, host, { save: slotOf(played('My old deck', 4), 1000) });
      const page = await open();
      await openScreen(page, 'Decks');
      await expect(page.getByRole('main')).toContainText('My old deck');
      expect(errors).toEqual([]);
    } finally {
      host.close();
    }
  }
});

test('two tabs share one save, and an old one never overwrites it', async ({ browser }) => {
  const { open, errors } = await device(browser, web);
  const a = await open();
  const b = await open();
  await beginRun(b);
  await expect.poll(async () => !!(await local(b)).activeRun).toBe(true);
  // The first tab still shows the menu from before the run. Changing something there loads the run instead.
  await changeSetting(a);
  await expect.poll(async () => !!(await local(a)).activeRun).toBe(true);
  await openScreen(a, 'Decks');
  await back(a);
  await expect(a.getByRole('button', { name: /Continue run/ })).toBeVisible();
  // What the first does next counts, and the second picks that up when someone comes back to it.
  await makeDeck(a, 'From the first tab');
  await comeBack(b);
  await expect.poll(async () => (await local(b)).decks.length).toBe(1);
  await expect(b.getByRole('main', { name: 'Run' })).toBeVisible(); // the same run: nothing to interrupt
  await back(b);
  await openScreen(b, 'Decks');
  await expect(b.getByRole('main')).toContainText('From the first tab');
  expect((await local(b)).activeRun).not.toBeNull();
  expect(errors).toEqual([]);
});

test('two tabs in the same run match: the one left behind goes back to the menu', async ({ browser }) => {
  const { open, errors } = await device(browser, web);
  const a = await open();
  await beginRun(a);
  await a.locator('.map-node--next').first().click();
  await a.getByRole('region', { name: 'Encounter' }).getByRole('button', { name: 'Fight' }).click();
  await expect(a.getByRole('main', { name: 'Match' })).toBeVisible();
  await expect.poll(async () => !!(await local(a)).activeRun?.match).toBe(true);
  const b = await open();
  await b.getByRole('button', { name: /Continue run/ }).click();
  await b.getByRole('button', { name: /Keep hand|Replace/ }).click();
  await expect.poll(async () => (await local(b)).activeRun?.match?.game.phase).toBe('main');
  await comeBack(a);
  await expect(a.getByTestId('save-notice')).toContainText('another tab');
  await a.getByRole('button', { name: /Continue run/ }).click();
  await expect(a.getByRole('dialog', { name: 'Mulligan' })).toBeHidden();
  await expect.poll(async () => (await local(a)).activeRun?.match?.game.phase).toBe('main');
  expect(errors).toEqual([]);
});
